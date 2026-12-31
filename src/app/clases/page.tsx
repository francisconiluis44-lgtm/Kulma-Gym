import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getGymContext } from '@/lib/gym-context'
import { getTerminologiaClase } from '@/lib/terminologia'
import { addDays, getISODow, getTodayAR, getMondayOfDate } from '@/app/admin/(panel)/clases/dateUtils'
import type { ClaseOcurrencia } from '@/app/admin/(panel)/clases/types'
import type { SemanaGroup, DiaGroup } from './clases-types'
import ClasesView from './ClasesView'

export const dynamic = 'force-dynamic'

type OcurrenciaAlumno = ClaseOcurrencia & { yaReservada: boolean }

// Fullbody: auto-renew turno fijo reservations that expired (ran out of 8-week window)
async function renovarTurnoFijosExpirados(
  adminSupabase: ReturnType<typeof createAdminClient>,
  gimnasioId: string,
  alumnoId: string,
  hoy: string,
): Promise<void> {
  // Find serie_ids where this student had es_turno_fijo=true reservations in the past
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: pasadoFijo } = await (adminSupabase.from('clases_reservas') as any)
    .select('serie_id')
    .eq('alumno_id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
    .eq('es_turno_fijo', true)
    .lt('fecha_ocurrencia', hoy)

  if (!pasadoFijo?.length) return

  const seriesConFijo: string[] = [...new Set<string>(
    (pasadoFijo as { serie_id: string }[]).map(r => r.serie_id).filter(Boolean)
  )]
  if (!seriesConFijo.length) return

  // Check which of those have NO future reservations at all (intentional stops have cancelada_alumno rows)
  const { data: futuro } = await adminSupabase
    .from('clases_reservas')
    .select('serie_id')
    .eq('alumno_id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
    .in('serie_id', seriesConFijo as never[])
    .gte('fecha_ocurrencia', hoy)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seriesConFuturoArr: string[] = (futuro ?? []).map((r: any) => r.serie_id as string | null).filter(Boolean) as string[]
  const seriesConFuturo = new Set<string>(seriesConFuturoArr)
  const seriesExpiradas = seriesConFijo.filter(s => !seriesConFuturo.has(s))
  if (!seriesExpiradas.length) return

  for (const serieId of seriesExpiradas) {
    // Get the most recent past turno_fijo reservation to infer the weekly cadence
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: lastRows } = await (adminSupabase.from('clases_reservas') as any)
      .select('fecha_ocurrencia')
      .eq('alumno_id', alumnoId)
      .eq('gimnasio_id', gimnasioId)
      .eq('serie_id', serieId)
      .eq('es_turno_fijo', true)
      .lt('fecha_ocurrencia', hoy)
      .order('fecha_ocurrencia', { ascending: false })
      .limit(1)

    const lastFecha: string | null = (lastRows as { fecha_ocurrencia: string }[] | null)?.[0]?.fecha_ocurrencia ?? null
    if (!lastFecha) continue

    // Find the next occurrence on the same day of week, starting from today
    let nextFecha = lastFecha
    while (nextFecha < hoy) {
      nextFecha = addDays(nextFecha, 7)
    }

    // Create next 8 weekly occurrences
    const fechasFuturas = Array.from({ length: 8 }, (_, i) => addDays(nextFecha, i * 7))
    const toInsert = fechasFuturas.map(fecha => ({
      gimnasio_id: gimnasioId,
      serie_id: serieId,
      alumno_id: alumnoId,
      fecha_ocurrencia: fecha,
      estado: 'confirmada',
      es_turno_fijo: true,
    }))

    for (const row of toInsert) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (adminSupabase.from('clases_reservas') as any).insert(row)
      // 23505 = already exists for that date — safe to skip
      if (error && error.code !== '23505') {
        console.error('Auto-renew turno fijo error:', error.message)
        break
      }
    }
  }
}

// Monday of the ISO week containing dateStr
function getMondayOf(dateStr: string): string {
  const dow = getISODow(dateStr) // 1=Lun … 7=Dom
  return addDays(dateStr, 1 - dow)
}

function labelSemana(monday: string): string {
  const sunday = addDays(monday, 6)
  const mDate = new Date(monday + 'T12:00:00Z')
  const sDate = new Date(sunday + 'T12:00:00Z')
  const mDay = mDate.getUTCDate()
  const sDay = sDate.getUTCDate()
  const mMonth = mDate.toLocaleDateString('es-AR', { month: 'long', timeZone: 'UTC' })
  const sMonth = sDate.toLocaleDateString('es-AR', { month: 'long', timeZone: 'UTC' })
  if (mDate.getUTCMonth() === sDate.getUTCMonth()) {
    return `${mDay} al ${sDay} de ${sMonth}`
  }
  return `${mDay} de ${mMonth} al ${sDay} de ${sMonth}`
}

function labelDia(dateStr: string, hoy: string): string {
  const raw = new Date(dateStr + 'T12:00:00Z').toLocaleDateString('es-AR', {
    weekday: 'long', day: 'numeric', timeZone: 'UTC',
  })
  const cap = raw.charAt(0).toUpperCase() + raw.slice(1)
  return dateStr === hoy ? `${cap} · hoy` : cap
}

export default async function ClasesAlumnoPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const gym = await getGymContext()
  const termino = getTerminologiaClase(gym.slug)
  const adminSupabase = createAdminClient()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: alumnoRaw } = await (adminSupabase.from('alumnos') as any)
    .select('id, nombre_completo, clases_por_mes, clases_por_semana, fecha_vencimiento, membresia_at')
    .eq('id', user.id)
    .eq('gimnasio_id', gym.id)
    .single()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const alumno = alumnoRaw as { id: string; nombre_completo: string; clases_por_mes?: number | null; clases_por_semana?: number | null; fecha_vencimiento?: string | null; membresia_at?: string | null } | null

  const hoy = getTodayAR()
  const hasta = addDays(hoy, 41)

  // Current time in Argentina to filter out past classes today
  const ahoraHora = new Date()
    .toLocaleTimeString('en-GB', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
    .slice(0, 5)

  // Cuota mensual
  const cuotaMes = alumno?.clases_por_mes ?? null
  let clasesUsadasMes = 0
  if (cuotaMes !== null && alumno) {
    let inicioMes: string
    let finMes: string | null = null

    if (gym.slug === 'taba' && alumno.fecha_vencimiento) {
      // Para TABA: contar por período de membresía (no mes calendario)
      // El período inicia en la fecha de renovación (membresia_at) o en vencimiento - 31 días
      if (alumno.membresia_at) {
        inicioMes = new Date(alumno.membresia_at).toISOString().split('T')[0]
      } else {
        const vencDate = new Date(alumno.fecha_vencimiento + 'T12:00:00Z')
        vencDate.setUTCDate(vencDate.getUTCDate() - 31)
        inicioMes = vencDate.toISOString().split('T')[0]
      }
      finMes = alumno.fecha_vencimiento
    } else {
      const [yearStr, monthStr] = hoy.split('-')
      inicioMes = `${yearStr}-${monthStr}-01`
      const nextMonthNum = parseInt(monthStr) + 1
      finMes = nextMonthNum > 12
        ? `${parseInt(yearStr) + 1}-01-01`
        : `${yearStr}-${String(nextMonthNum).padStart(2, '0')}-01`
    }

    const query = adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', alumno.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', ['confirmada', 'asistida', 'ausente'])
      .gte('fecha_ocurrencia', inicioMes)
    const { count } = finMes
      ? await query.lte('fecha_ocurrencia', finMes)
      : await query
    clasesUsadasMes = count ?? 0
  }
  const cuotaSemana = alumno?.clases_por_semana ?? null
  let quotaInfo: { tipo: 'mes' | 'semana'; limite: number; usadasActual: number; usadasPorSemana?: Record<string, number> } | null = null

  if (cuotaSemana !== null && alumno) {
    const { data: misReservasSemana } = await adminSupabase
      .from('clases_reservas')
      .select('fecha_ocurrencia')
      .eq('alumno_id', alumno.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', ['confirmada', 'asistida', 'ausente'])
      .gte('fecha_ocurrencia', hoy)
      .lte('fecha_ocurrencia', hasta)
    const usadasPorSemana: Record<string, number> = {}
    for (const r of misReservasSemana ?? []) {
      if (!r.fecha_ocurrencia) continue
      const monday = getMondayOfDate(r.fecha_ocurrencia)
      usadasPorSemana[monday] = (usadasPorSemana[monday] ?? 0) + 1
    }
    const mondayHoy = getMondayOfDate(hoy)
    quotaInfo = { tipo: 'semana', limite: cuotaSemana, usadasActual: usadasPorSemana[mondayHoy] ?? 0, usadasPorSemana }
  } else if (cuotaMes !== null) {
    quotaInfo = { tipo: 'mes', limite: cuotaMes, usadasActual: clasesUsadasMes }
  }

  // Fullbody: auto-renew turno fijo reservations that expired after 8 weeks
  if (gym.slug === 'fullbody' && alumno) {
    await renovarTurnoFijosExpirados(adminSupabase, gym.id, alumno.id, hoy)
  }

  const [
    { data: versiones },
    { data: excepciones },
    { data: alumnoReservas },
    { data: classCounts },
  ] = await Promise.all([
    adminSupabase
      .from('clases_versiones')
      .select(`
        id, serie_id, dia_semana, hora_inicio, duracion_minutos,
        cupo_maximo, instructor, descripcion, fecha_desde, fecha_hasta,
        clases_series!inner ( id, nombre, activa, gimnasio_id )
      `)
      .eq('clases_series.gimnasio_id', gym.id)
      .eq('clases_series.activa', true)
      .lte('fecha_desde', hasta)
      .or(`fecha_hasta.is.null,fecha_hasta.gte.${hoy}`),
    adminSupabase
      .from('clases_excepciones')
      .select('*')
      .eq('gimnasio_id', gym.id)
      .gte('fecha', hoy)
      .lte('fecha', hasta),
    // Query A — solo reservas del alumno autenticado.
    // Retorna máx ~42 filas (una por día del período) sin importar el volumen del gimnasio.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    alumno
      ? (adminSupabase as any)
          .from('clases_reservas')
          .select('serie_id, fecha_ocurrencia, es_turno_fijo')
          .eq('alumno_id', alumno.id)
          .eq('gimnasio_id', gym.id)
          .eq('estado', 'confirmada')
          .gte('fecha_ocurrencia', hoy)
          .lte('fecha_ocurrencia', hasta)
      : Promise.resolve({ data: [] as Array<{ serie_id: string; fecha_ocurrencia: string; es_turno_fijo: boolean | null }> }),
    // Query B — conteo agregado por ocurrencia vía RPC.
    // Retorna una fila por (serie_id, fecha_ocurrencia), no una por alumno.
    // Escala ilimitado: ~42 días × series activas = <300 filas siempre.
    adminSupabase.rpc('get_class_counts', {
      p_gimnasio_id: gym.id,
      p_desde: hoy,
      p_hasta: hasta,
    }),
  ])

  // Exception-based bookings have fecha_ocurrencia IS NULL (per DB constraint) so they are
  // excluded from the date-range query above. Fetch them separately by exception ID.
  const excIds = (excepciones ?? []).map((e: { id: string }) => e.id)
  let excepcionReservas: Array<{ serie_id: string | null; excepcion_id: string | null; fecha_ocurrencia: string | null; alumno_id: string }> = []
  if (excIds.length > 0) {
    const { data } = await adminSupabase
      .from('clases_reservas')
      .select('serie_id, excepcion_id, fecha_ocurrencia, alumno_id')
      .eq('gimnasio_id', gym.id)
      .eq('estado', 'confirmada')
      .in('excepcion_id', excIds)
    excepcionReservas = data ?? []
  }

  // Build count maps and student's reservation keys
  const cntSerie: Record<string, number> = {}
  const cntExcep: Record<string, number> = {}
  const misReservas = new Set<string>()
  const seriesConTurnoFijo = new Set<string>()

  // Cupos clases recurrentes: RPC retorna una fila por ocurrencia, no una por alumno.
  // Nunca se trunca a 1,000 independientemente del volumen de inscriptos.
  for (const row of (classCounts ?? []) as Array<{ serie_id: string; fecha_ocurrencia: string; confirmadas: number }>) {
    if (row.serie_id && row.fecha_ocurrencia) {
      cntSerie[`${row.serie_id}|${row.fecha_ocurrencia}`] = Number(row.confirmadas)
    }
  }

  // Cupos y estado alumno en clases especiales: excepcionReservas ya está filtrado por
  // excepcion_id específicos de la semana visible — no hay riesgo de truncamiento.
  for (const r of excepcionReservas) {
    if (r.excepcion_id) {
      cntExcep[r.excepcion_id] = (cntExcep[r.excepcion_id] ?? 0) + 1
      if (r.alumno_id === alumno?.id) misReservas.add(`ex:${r.excepcion_id}`)
    }
  }

  // Estado del alumno en clases recurrentes: alumnoReservas está filtrado por alumno_id.
  // Siempre exacto — el alumno tiene a lo sumo ~42 reservas en el período.
  for (const r of (alumnoReservas ?? []) as Array<{ serie_id: string | null; fecha_ocurrencia: string | null; es_turno_fijo: boolean | null }>) {
    if (r.serie_id && r.fecha_ocurrencia) {
      misReservas.add(`s:${r.serie_id}|${r.fecha_ocurrencia}`)
      if (r.es_turno_fijo) seriesConTurnoFijo.add(r.serie_id)
    }
  }

  // Index exceptions
  type ExRow = NonNullable<typeof excepciones>[number]
  const excBySerieYFecha: Record<string, ExRow> = {}
  const excEspeciales: ExRow[] = []
  for (const ex of excepciones ?? []) {
    if (ex.tipo === 'clase_especial') {
      excEspeciales.push(ex)
    } else if (ex.serie_id) {
      excBySerieYFecha[`${ex.serie_id}|${ex.fecha}`] = ex
    }
  }

  // Build occurrences for 42 days
  const fechas = Array.from({ length: 42 }, (_, i) => addDays(hoy, i))
  const ocurrencias: OcurrenciaAlumno[] = []

  for (const fecha of fechas) {
    const dow = getISODow(fecha)
    const esHoy = fecha === hoy

    for (const v of versiones ?? []) {
      if (v.dia_semana !== dow) continue
      if (v.fecha_desde > fecha) continue
      if (v.fecha_hasta && v.fecha_hasta < fecha) continue

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const serieNombre = (v.clases_series as any).nombre as string
      const ex = excBySerieYFecha[`${v.serie_id}|${fecha}`]
      const hora_inicio = ex?.hora_inicio ?? v.hora_inicio

      if (esHoy && hora_inicio.slice(0, 5) < ahoraHora) continue

      if (ex?.tipo === 'cancelacion') {
        const confirmadas = (cntExcep[ex.id] ?? 0) + (cntSerie[`${v.serie_id}|${fecha}`] ?? 0)
        const yaReservada = misReservas.has(`ex:${ex.id}`) || misReservas.has(`s:${v.serie_id}|${fecha}`)
        ocurrencias.push({
          serie_id: v.serie_id,
          excepcion_id: ex.id,
          version_id: v.id,
          dia_semana: v.dia_semana,
          fecha,
          nombre: serieNombre,
          hora_inicio: v.hora_inicio,
          duracion_minutos: v.duracion_minutos,
          cupo_maximo: v.cupo_maximo,
          instructor: v.instructor,
          descripcion: v.descripcion,
          cancelada: true,
          es_especial: false,
          confirmadas,
          yaReservada,
        })
      } else {
        const nombre = ex?.nombre ?? serieNombre
        const duracion_minutos = ex?.duracion_minutos ?? v.duracion_minutos
        const cupo_maximo = ex?.cupo_maximo ?? v.cupo_maximo
        const instructor = ex?.instructor ?? v.instructor
        const descripcion = ex?.descripcion ?? v.descripcion
        const confirmadas = ex
          ? (cntExcep[ex.id] ?? 0) + (cntSerie[`${v.serie_id}|${fecha}`] ?? 0)
          : (cntSerie[`${v.serie_id}|${fecha}`] ?? 0)
        const yaReservada = ex
          ? misReservas.has(`ex:${ex.id}`) || misReservas.has(`s:${v.serie_id}|${fecha}`)
          : misReservas.has(`s:${v.serie_id}|${fecha}`)

        ocurrencias.push({
          serie_id: v.serie_id,
          excepcion_id: ex?.id ?? null,
          version_id: v.id,
          dia_semana: v.dia_semana,
          fecha,
          nombre,
          hora_inicio,
          duracion_minutos,
          cupo_maximo,
          instructor,
          descripcion,
          cancelada: false,
          es_especial: false,
          confirmadas,
          yaReservada,
        })
      }
    }

    // Special classes
    for (const ex of excEspeciales) {
      if (ex.fecha !== fecha) continue
      const hora_inicio = ex.hora_inicio ?? '00:00'
      if (esHoy && hora_inicio.slice(0, 5) < ahoraHora) continue

      ocurrencias.push({
        serie_id: null,
        excepcion_id: ex.id,
        version_id: null,
        dia_semana: dow,
        fecha,
        nombre: ex.nombre ?? 'Clase especial',
        hora_inicio,
        duracion_minutos: ex.duracion_minutos ?? 60,
        cupo_maximo: ex.cupo_maximo ?? 0,
        instructor: ex.instructor ?? '',
        descripcion: ex.descripcion ?? null,
        cancelada: false,
        es_especial: true,
        confirmadas: cntExcep[ex.id] ?? 0,
        yaReservada: misReservas.has(`ex:${ex.id}`),
      })
    }
  }

  ocurrencias.sort((a, b) =>
    a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.hora_inicio.localeCompare(b.hora_inicio),
  )

  // ── Group by week ───────────────────────────────────────────────────────────────
  const currentMonday = getMondayOf(hoy)
  const semanasMap = new Map<string, SemanaGroup>()

  for (const oc of ocurrencias) {
    const monday = getMondayOf(oc.fecha)
    if (!semanasMap.has(monday)) {
      semanasMap.set(monday, {
        monday,
        label: labelSemana(monday),
        esActual: monday === currentMonday,
        dias: [],
      })
    }
    const semana = semanasMap.get(monday)!
    let dia = semana.dias.find(d => d.fecha === oc.fecha)
    if (!dia) {
      dia = { fecha: oc.fecha, label: labelDia(oc.fecha, hoy), clases: [] } satisfies DiaGroup
      semana.dias.push(dia)
    }
    dia.clases.push({
      serie_id: oc.serie_id,
      excepcion_id: oc.excepcion_id,
      fecha: oc.fecha,
      nombre: oc.nombre,
      hora_inicio: oc.hora_inicio,
      duracion_minutos: oc.duracion_minutos,
      cupo_maximo: oc.cupo_maximo,
      instructor: oc.instructor,
      descripcion: oc.descripcion,
      cancelada: oc.cancelada,
      es_especial: oc.es_especial,
      confirmadas: oc.confirmadas,
      yaReservada: oc.yaReservada,
    })
  }

  const semanas = Array.from(semanasMap.values())

  return (
    <div className="min-h-screen bg-cream">
      <div className="max-w-sm mx-auto px-4 py-8 space-y-6">

        {/* Header */}
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <a
              href="/"
              className="shrink-0 w-9 h-9 flex items-center justify-center rounded-full bg-navy/[0.06] text-navy/60 hover:bg-navy/10 active:scale-[0.85] active:bg-navy/[0.13] transition-all touch-manipulation"
              aria-label="Volver"
            >
              <svg width="16" height="16" fill="none" viewBox="0 0 24 24">
                <path d="M15 19l-7-7 7-7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </a>
            <div className="flex-1 text-center">
              {(gym.logo_header_url || gym.logo_url) ? (
                <img
                  src={gym.logo_header_url ?? gym.logo_url!}
                  alt={gym.nombre}
                  className="h-10 object-contain mx-auto"
                />
              ) : (
                <h1 className="text-lg font-heading font-extrabold text-navy">{gym.nombre}</h1>
              )}
            </div>
            <div className="w-9 shrink-0" />
          </div>
          <p className="text-navy/50 font-body text-sm text-center">{termino.Plural}</p>
          {alumno && (
            <p className="text-navy/30 font-body text-xs mt-0.5 text-center">
              Hola, {alumno.nombre_completo.split(' ')[0]}
            </p>
          )}
        </div>

        {!alumno ? (
          <div className="bg-white rounded-2xl shadow-sm px-6 py-8 text-center">
            <p className="text-navy font-body text-sm">No estás registrado como alumno de este gimnasio.</p>
          </div>
        ) : (
          <ClasesView semanas={semanas} quotaInfo={quotaInfo} termino={termino} cancelacionMismoDia={gym.slug === 'taba' || gym.slug === 'fullbody'} gymSlug={gym.slug} seriesConTurnoFijo={seriesConTurnoFijo} />
        )}
      </div>
    </div>
  )
}
