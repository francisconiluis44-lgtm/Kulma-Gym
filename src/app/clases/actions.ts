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

export async function reservarClase(params: ReservaParams): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado.' }

  const gym = await getGymContext()
  const adminSupabase = createAdminClient()

  // Cupo físico de la clase (internos + externos)
  if (params.cupoMaximo > 0) {
    const { count: internalCount } = await adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('gimnasio_id', gym.id)
      .eq('estado', 'confirmada')
      .eq('fecha_ocurrencia', params.fechaOcurrencia)
      .eq(
        params.excepcionId ? 'excepcion_id' : 'serie_id',
        params.excepcionId ?? params.serieId ?? '',
      )

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { count: externalCount } = await (adminSupabase as any)
      .from('clases_reservas_externas')
      .select('id', { count: 'exact', head: true })
      .eq('gimnasio_id', gym.id)
      .eq('fecha_ocurrencia', params.fechaOcurrencia)
      .eq(
        params.excepcionId ? 'excepcion_id' : 'serie_id',
        params.excepcionId ?? params.serieId ?? '',
      )

    if ((internalCount ?? 0) + (externalCount ?? 0) >= params.cupoMaximo) {
      return { error: 'No hay cupo disponible.' }
    }
  }

  // Cuota mensual/semanal + vencimiento de membresía
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: alumnoData } = await (adminSupabase.from('alumnos') as any)
    .select('clases_por_mes, clases_por_semana, fecha_vencimiento')
    .eq('id', user.id)
    .single()

  const alumnoQ = alumnoData as { clases_por_mes?: number | null; clases_por_semana?: number | null; fecha_vencimiento?: string | null } | null

  // Bloquear si la clase es después del vencimiento de la membresía (no aplica a Fullbody)
  if (gym.slug !== 'fullbody' && alumnoQ?.fecha_vencimiento && params.fechaOcurrencia > alumnoQ.fecha_vencimiento) {
    return { error: 'No podés reservar turnos después del vencimiento de tu membresía.' }
  }

  // TABA: máximo una clase por día
  if (gym.slug === 'taba') {
    const { count: clasesHoy } = await adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', ['confirmada', 'asistida', 'ausente'])
      .eq('fecha_ocurrencia', params.fechaOcurrencia)

    if ((clasesHoy ?? 0) >= 1) {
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
        const inicioMembresia = addDays(alumnoQ.fecha_vencimiento!, -31)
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
  let reactivateQuery = adminSupabase
    .from('clases_reservas')
    .update({ estado: 'confirmada' })
    .eq('alumno_id', user.id)
    .eq('gimnasio_id', gym.id)
    .eq('fecha_ocurrencia', params.fechaOcurrencia)
    .eq('estado', 'cancelada_alumno')

  reactivateQuery = params.excepcionId
    ? reactivateQuery.eq('excepcion_id', params.excepcionId)
    : reactivateQuery.eq('serie_id', params.serieId ?? '')

  const { data: reactivadas, error: reactivateError } = await reactivateQuery.select('id')

  if (reactivateError) return { error: 'Error al reservar. Intentá de nuevo.' }

  if (reactivadas && reactivadas.length > 0) {
    revalidatePath('/clases')
    return { ok: true }
  }

  // Si no había reserva cancelada, insertar nueva
  const { error } = await adminSupabase
    .from('clases_reservas')
    .insert({
      gimnasio_id: gym.id,
      serie_id: params.serieId,
      excepcion_id: params.excepcionId,
      alumno_id: user.id,
      fecha_ocurrencia: params.fechaOcurrencia,
      estado: 'confirmada',
    })

  if (error) {
    if (error.code === '23505') return { error: 'Ya tenés una reserva para esta clase.' }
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

  let findQuery = adminSupabase
    .from('clases_reservas')
    .select('id')
    .eq('alumno_id', user.id)
    .eq('gimnasio_id', gym.id)
    .eq('estado', 'confirmada')
    .eq('fecha_ocurrencia', params.fechaOcurrencia)

  if (params.excepcionId) {
    findQuery = findQuery.eq('excepcion_id', params.excepcionId)
  } else {
    findQuery = findQuery.eq('serie_id', params.serieId!)
  }

  const { data: rows, error: findError } = await findQuery

  if (findError) return { error: findError.message }
  if (!rows || rows.length === 0) return { error: 'Reserva no encontrada.' }

  const ids = rows.map(r => r.id)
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

  const fechasFuturas = Array.from({ length: 8 }, (_, i) =>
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

  // Reactivar canceladas
  const toReactivate = fechasFuturas.filter(f => existingMap.get(f) === 'cancelada_alumno')
  if (toReactivate.length > 0) {
    await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'confirmada' })
      .eq('alumno_id', user.id)
      .eq('serie_id', params.serieId)
      .eq('gimnasio_id', gym.id)
      .in('fecha_ocurrencia', toReactivate)
  }

  // Insertar fechas nuevas
  const toInsert = fechasFuturas
    .filter(f => !existingMap.has(f))
    .map(fecha => ({
      gimnasio_id: gym.id,
      serie_id: params.serieId,
      excepcion_id: null,
      alumno_id: user.id,
      fecha_ocurrencia: fecha,
      estado: 'confirmada',
    }))

  if (toInsert.length > 0) {
    const { error } = await adminSupabase
      .from('clases_reservas')
      .insert(toInsert)
    if (error && error.code !== '23505') {
      return { error: 'Error al marcar turno fijo.' }
    }
  }

  revalidatePath('/clases')
  return { ok: true }
}
