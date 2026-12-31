'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getGymContext } from '@/lib/gym-context'
import { revalidatePath } from 'next/cache'

function getMesRange(): { inicioMes: string; finMes: string } {
  const hoyAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const [yearStr, monthStr] = hoyAR.split('-')
  const nextMonthNum = parseInt(monthStr) + 1
  const finMes = nextMonthNum > 12
    ? `${parseInt(yearStr) + 1}-01-01`
    : `${yearStr}-${String(nextMonthNum).padStart(2, '0')}-01`
  return { inicioMes: `${yearStr}-${monthStr}-01`, finMes }
}

function getMondayOfDate(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00Z')
  const dow = d.getUTCDay()
  const daysToMonday = dow === 0 ? -6 : 1 - dow
  d.setUTCDate(d.getUTCDate() + daysToMonday)
  return d.toISOString().split('T')[0]!
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().split('T')[0]!
}

interface ReservaParams {
  serieId: string | null
  excepcionId: string | null
  fechaOcurrencia: string
  cupoMaximo: number
}

export async function reservarClase(params: ReservaParams): Promise<{ ok: true; alreadyReserved?: boolean } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado.' }

  const gym = await getGymContext()
  const adminSupabase = createAdminClient()

  // Cupo físico de la clase (internos + externos)
  // Exception-based bookings have fecha_ocurrencia IS NULL (per DB constraint), so we can't
  // filter by fecha_ocurrencia for them — query by excepcion_id directly instead.
  if (params.cupoMaximo > 0) {
    let ocupadas = 0

    if (params.excepcionId) {
      // Bookings made via this exception (excepcion_id NOT NULL, fecha_ocurrencia IS NULL)
      const { count: c1 } = await adminSupabase
        .from('clases_reservas')
        .select('id', { count: 'exact', head: true })
        .eq('gimnasio_id', gym.id)
        .eq('estado', 'confirmada')
        .eq('excepcion_id', params.excepcionId)

      // Bookings made via serie before the exception existed (excepcion_id IS NULL)
      const { count: c2 } = params.serieId
        ? await adminSupabase
            .from('clases_reservas')
            .select('id', { count: 'exact', head: true })
            .eq('gimnasio_id', gym.id)
            .eq('estado', 'confirmada')
            .eq('serie_id', params.serieId)
            .eq('fecha_ocurrencia', params.fechaOcurrencia)
            .is('excepcion_id', null)
        : { count: 0 }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { count: e1 } = await (adminSupabase as any)
        .from('clases_reservas_externas')
        .select('id', { count: 'exact', head: true })
        .eq('gimnasio_id', gym.id)
        .eq('excepcion_id', params.excepcionId)

      const { count: e2 } = params.serieId
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ? await (adminSupabase as any)
            .from('clases_reservas_externas')
            .select('id', { count: 'exact', head: true })
            .eq('gimnasio_id', gym.id)
            .eq('serie_id', params.serieId)
            .eq('fecha_ocurrencia', params.fechaOcurrencia)
            .is('excepcion_id', null)
        : { count: 0 }

      ocupadas = (c1 ?? 0) + (c2 ?? 0) + (e1 ?? 0) + (e2 ?? 0)
    } else {
      const { count: internalCount } = await adminSupabase
        .from('clases_reservas')
        .select('id', { count: 'exact', head: true })
        .eq('gimnasio_id', gym.id)
        .eq('estado', 'confirmada')
        .eq('fecha_ocurrencia', params.fechaOcurrencia)
        .eq('serie_id', params.serieId ?? '')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { count: externalCount } = await (adminSupabase as any)
        .from('clases_reservas_externas')
        .select('id', { count: 'exact', head: true })
        .eq('gimnasio_id', gym.id)
        .eq('fecha_ocurrencia', params.fechaOcurrencia)
        .eq('serie_id', params.serieId ?? '')

      ocupadas = (internalCount ?? 0) + (externalCount ?? 0)
    }

    if (ocupadas >= params.cupoMaximo) {
      return { error: 'No hay cupo disponible.' }
    }
  }

  // Cuota mensual/semanal + vencimiento de membresía
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: alumnoData } = await (adminSupabase.from('alumnos') as any)
    .select('clases_por_mes, clases_por_semana, fecha_vencimiento, membresia_at')
    .eq('id', user.id)
    .single()

  const alumnoQ = alumnoData as { clases_por_mes?: number | null; clases_por_semana?: number | null; fecha_vencimiento?: string | null; membresia_at?: string | null } | null

  // Bloquear si la clase es después del vencimiento de la membresía (no aplica a Fullbody)
  if (gym.slug !== 'fullbody' && alumnoQ?.fecha_vencimiento && params.fechaOcurrencia > alumnoQ.fecha_vencimiento) {
    return { error: 'No podés reservar turnos después del vencimiento de tu membresía.' }
  }

  // TABA: máximo una clase por día
  if (gym.slug === 'taba') {
    // Count serie-based bookings for this date
    const { count: serieHoy } = await adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', ['confirmada', 'asistida', 'ausente'])
      .eq('fecha_ocurrencia', params.fechaOcurrencia)

    // Count exception-based bookings for this date (fetch exception IDs for the date first)
    let excepcionHoy = 0
    const { data: excHoy } = await adminSupabase
      .from('clases_excepciones')
      .select('id')
      .eq('gimnasio_id', gym.id)
      .eq('fecha', params.fechaOcurrencia)
      .neq('tipo', 'cancelacion')
    if (excHoy && excHoy.length > 0) {
      const { count: ec } = await adminSupabase
        .from('clases_reservas')
        .select('id', { count: 'exact', head: true })
        .eq('alumno_id', user.id)
        .eq('gimnasio_id', gym.id)
        .in('estado', ['confirmada', 'asistida', 'ausente'])
        .in('excepcion_id', excHoy.map((e: { id: string }) => e.id))
      excepcionHoy = ec ?? 0
    }

    if ((serieHoy ?? 0) + excepcionHoy >= 1) {
      return { error: 'Ya tenés un turno reservado para ese día.' }
    }
  }

  // Límites de cuota por mes/semana (no aplica a Fullbody)
  if (gym.slug !== 'fullbody') {
    const cuotaMes = alumnoQ?.clases_por_mes ?? null
    const cuotaSemana = alumnoQ?.clases_por_semana ?? null

    if (cuotaSemana !== null) {
      const monday = getMondayOfDate(params.fechaOcurrencia)
      const sunday = addDays(monday, 6)
      const { count: usadasSemana } = await adminSupabase
        .from('clases_reservas')
        .select('id', { count: 'exact', head: true })
        .eq('alumno_id', user.id)
        .eq('gimnasio_id', gym.id)
        .in('estado', ['confirmada', 'asistida', 'ausente'])
        .gte('fecha_ocurrencia', monday)
        .lte('fecha_ocurrencia', sunday)

      if ((usadasSemana ?? 0) >= cuotaSemana) {
        return { error: `Alcanzaste el límite de ${cuotaSemana} turnos para esta semana.` }
      }
    } else if (cuotaMes !== null) {
      // TABA: el límite es por período de membresía (no por mes calendario)
      const usaTabaMembresia = gym.slug === 'taba' && alumnoQ?.fecha_vencimiento

      let countQuery
      if (usaTabaMembresia) {
        const inicioMembresia = alumnoQ.membresia_at
          ? new Date(alumnoQ.membresia_at).toISOString().split('T')[0]!
          : addDays(alumnoQ.fecha_vencimiento!, -31)
        countQuery = adminSupabase
          .from('clases_reservas')
          .select('id', { count: 'exact', head: true })
          .eq('alumno_id', user.id)
          .eq('gimnasio_id', gym.id)
          .in('estado', ['confirmada', 'asistida', 'ausente'])
          .gte('fecha_ocurrencia', inicioMembresia)
          .lte('fecha_ocurrencia', alumnoQ.fecha_vencimiento!)
      } else {
        const { inicioMes, finMes } = getMesRange()
        countQuery = adminSupabase
          .from('clases_reservas')
          .select('id', { count: 'exact', head: true })
          .eq('alumno_id', user.id)
          .eq('gimnasio_id', gym.id)
          .in('estado', ['confirmada', 'asistida', 'ausente'])
          .gte('fecha_ocurrencia', inicioMes)
          .lt('fecha_ocurrencia', finMes)
      }

      const { count: usadas } = await countQuery

      if ((usadas ?? 0) >= cuotaMes) {
        return {
          error: usaTabaMembresia
            ? `Alcanzaste el límite de ${cuotaMes} turnos para esta membresía. Cancelá uno para poder reservar.`
            : `Alcanzaste el límite de ${cuotaMes} clases para este mes.`,
        }
      }
    }
  }

  // Intentar reactivar una reserva cancelada previamente
  if (params.excepcionId) {
    // Try reactivate via exception_id (booking made after exception existed)
    const { data: d1, error: e1 } = await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'confirmada' })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .eq('excepcion_id', params.excepcionId)
      .eq('estado', 'cancelada_alumno')
      .select('id')
    if (e1) return { error: 'Error al reservar. Intentá de nuevo.' }
    if (d1 && d1.length > 0) { revalidatePath('/clases'); return { ok: true } }

    // Try reactivate via serie (booking made before exception existed)
    if (params.serieId) {
      const { data: d2, error: e2 } = await adminSupabase
        .from('clases_reservas')
        .update({ estado: 'confirmada' })
        .eq('alumno_id', user.id)
        .eq('gimnasio_id', gym.id)
        .eq('serie_id', params.serieId)
        .eq('fecha_ocurrencia', params.fechaOcurrencia)
        .is('excepcion_id', null)
        .eq('estado', 'cancelada_alumno')
        .select('id')
      if (e2) return { error: 'Error al reservar. Intentá de nuevo.' }
      if (d2 && d2.length > 0) { revalidatePath('/clases'); return { ok: true } }
    }
  } else {
    const { data: reactivadas, error: reactivateError } = await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'confirmada' })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .eq('fecha_ocurrencia', params.fechaOcurrencia)
      .eq('serie_id', params.serieId ?? '')
      .eq('estado', 'cancelada_alumno')
      .select('id')
    if (reactivateError) return { error: 'Error al reservar. Intentá de nuevo.' }
    if (reactivadas && reactivadas.length > 0) { revalidatePath('/clases'); return { ok: true } }
  }

  // Sin reserva cancelada previa — insertar nueva.
  // DB constraint: excepcion_id IS NOT NULL → serie_id/fecha_ocurrencia deben ser null.
  const { error } = await adminSupabase
    .from('clases_reservas')
    .insert({
      gimnasio_id: gym.id,
      serie_id: params.excepcionId ? null : params.serieId,
      excepcion_id: params.excepcionId,
      alumno_id: user.id,
      fecha_ocurrencia: params.excepcionId ? null : params.fechaOcurrencia,
      estado: 'confirmada',
    })

  if (error) {
    if (error.code === '23505') {
      if (params.serieId && !params.excepcionId) {
        const { data: bloqueante } = await adminSupabase
          .from('clases_reservas')
          .select('id, estado')
          .eq('alumno_id', user.id)
          .eq('gimnasio_id', gym.id)
          .eq('serie_id', params.serieId)
          .eq('fecha_ocurrencia', params.fechaOcurrencia)
          .maybeSingle()
        if (bloqueante) {
          if (bloqueante.estado === 'cancelada_alumno') {
            await adminSupabase
              .from('clases_reservas')
              .update({ estado: 'confirmada' })
              .eq('id', bloqueante.id)
            revalidatePath('/clases')
            return { ok: true }
          }
          if (bloqueante.estado === 'confirmada') {
            revalidatePath('/clases')
            return { ok: true, alreadyReserved: true }
          }
          // cancelada_gimnasio: el alumno no puede autogestionarlo
          return { error: 'Esta inscripción fue cancelada por el gimnasio. Contactate con la profesora.' }
        }
      }
      return { error: 'Ya tenés una reserva para esta clase.' }
    }
    return { error: 'Error al reservar. Intentá de nuevo.' }
  }

  revalidatePath('/clases')
  return { ok: true }
}

interface CancelarParams {
  serieId: string | null
  excepcionId: string | null
  fechaOcurrencia: string
}

export async function cancelarReserva(params: CancelarParams): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado.' }

  const gym = await getGymContext()

  // Bloqueo de cancelación el mismo día (TABA y Fullbody permiten cancelar en cualquier momento)
  if (gym.slug !== 'taba' && gym.slug !== 'fullbody') {
    const hoyAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
    if (params.fechaOcurrencia === hoyAR) {
      return { error: 'No podés cancelar una clase el mismo día.' }
    }
  }

  if (!params.serieId && !params.excepcionId) {
    return { error: 'Datos de reserva inválidos.' }
  }
  const adminSupabase = createAdminClient()

  let ids: string[] = []

  if (params.excepcionId) {
    // Find booking via exception_id (booking made after exception existed)
    const { data: r1, error: e1 } = await adminSupabase
      .from('clases_reservas')
      .select('id')
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .eq('estado', 'confirmada')
      .eq('excepcion_id', params.excepcionId)
    if (e1) return { error: e1.message }
    ids = (r1 ?? []).map((r: { id: string }) => r.id)

    // If not found, also look for serie-based booking (made before exception existed)
    if (ids.length === 0 && params.serieId) {
      const { data: r2, error: e2 } = await adminSupabase
        .from('clases_reservas')
        .select('id')
        .eq('alumno_id', user.id)
        .eq('gimnasio_id', gym.id)
        .eq('estado', 'confirmada')
        .eq('serie_id', params.serieId)
        .eq('fecha_ocurrencia', params.fechaOcurrencia)
        .is('excepcion_id', null)
      if (e2) return { error: e2.message }
      ids = (r2 ?? []).map((r: { id: string }) => r.id)
    }
  } else {
    const { data: rows, error: findError } = await adminSupabase
      .from('clases_reservas')
      .select('id')
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .eq('estado', 'confirmada')
      .eq('fecha_ocurrencia', params.fechaOcurrencia)
      .eq('serie_id', params.serieId!)
    if (findError) return { error: findError.message }
    ids = (rows ?? []).map((r: { id: string }) => r.id)
  }

  if (ids.length === 0) return { error: 'Reserva no encontrada.' }

  const { error: updateError } = await adminSupabase
    .from('clases_reservas')
    .update({ estado: 'cancelada_alumno' })
    .in('id', ids)

  if (updateError) return { error: updateError.message }

  revalidatePath('/clases')
  return { ok: true }
}

export async function marcarTurnoFijo(params: {
  serieId: string
  fechaOcurrencia: string
}): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado.' }

  const gym = await getGymContext()
  if (gym.slug !== 'fullbody') return { error: 'No disponible.' }

  const adminSupabase = createAdminClient()

  // Marcar la reserva de esta semana como turno fijo
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (adminSupabase.from('clases_reservas') as any)
    .update({ es_turno_fijo: true })
    .eq('alumno_id', user.id)
    .eq('serie_id', params.serieId)
    .eq('gimnasio_id', gym.id)
    .eq('fecha_ocurrencia', params.fechaOcurrencia)
    .eq('estado', 'confirmada')

  const fechasFuturas = Array.from({ length: 52 }, (_, i) =>
    addDays(params.fechaOcurrencia, (i + 1) * 7)
  )

  // Verificar reservas existentes para esas fechas
  const { data: existing } = await adminSupabase
    .from('clases_reservas')
    .select('fecha_ocurrencia, estado')
    .eq('alumno_id', user.id)
    .eq('gimnasio_id', gym.id)
    .eq('serie_id', params.serieId)
    .in('fecha_ocurrencia', fechasFuturas)

  const existingMap = new Map<string, string>()
  for (const r of existing ?? []) {
    if (r.fecha_ocurrencia) existingMap.set(r.fecha_ocurrencia, r.estado)
  }

  // Reactivar canceladas (tanto alumno como admin) y marcarlas como turno fijo
  const toReactivate = fechasFuturas.filter(f => {
    const estado = existingMap.get(f)
    return estado === 'cancelada_alumno' || estado === 'cancelada_gimnasio'
  })
  if (toReactivate.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (adminSupabase.from('clases_reservas') as any)
      .update({ estado: 'confirmada', es_turno_fijo: true })
      .eq('alumno_id', user.id)
      .eq('serie_id', params.serieId)
      .eq('gimnasio_id', gym.id)
      .in('fecha_ocurrencia', toReactivate)
  }

  // Insertar fechas nuevas con marca de turno fijo
  const toInsert = fechasFuturas
    .filter(f => !existingMap.has(f))
    .map(fecha => ({
      gimnasio_id: gym.id,
      serie_id: params.serieId,
      excepcion_id: null,
      alumno_id: user.id,
      fecha_ocurrencia: fecha,
      estado: 'confirmada',
      es_turno_fijo: true,
    }))

  if (toInsert.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (adminSupabase.from('clases_reservas') as any).insert(toInsert)
    if (error && error.code !== '23505') {
      return { error: 'Error al marcar turno fijo.' }
    }
  }

  revalidatePath('/clases')
  return { ok: true }
}

export async function darDeBajaTurnoFijo(params: {
  serieId: string
}): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado.' }

  const gym = await getGymContext()
  if (gym.slug !== 'fullbody') return { error: 'No disponible.' }

  const hoyAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const adminSupabase = createAdminClient()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (adminSupabase.from('clases_reservas') as any)
    .update({ estado: 'cancelada_alumno' })
    .eq('alumno_id', user.id)
    .eq('gimnasio_id', gym.id)
    .eq('serie_id', params.serieId)
    .eq('es_turno_fijo', true)
    .eq('estado', 'confirmada')
    .gte('fecha_ocurrencia', hoyAR)

  if (error) return { error: error.message }
  revalidatePath('/clases')
  return { ok: true }
}
