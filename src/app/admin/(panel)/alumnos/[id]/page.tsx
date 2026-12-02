import { notFound } from 'next/navigation'
import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminSession } from '@/lib/admin-auth'
import { getGymContext } from '@/lib/gym-context'
import EditarForm from './EditarForm'
import RegistrarPagoForm from './RegistrarPagoForm'
import AnularCobroModal from '../../cobros/AnularCobroModal'
import ContactosSection from './ContactosSection'
import RestablecerPasswordBtn from './RestablecerPasswordBtn'
import EliminarAlumnoBtn from './EliminarAlumnoBtn'
import ArchivarAlumnoBtn from './ArchivarAlumnoBtn'

export default async function EditarAlumnoPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [{ gimnasioId, rol }, gym] = await Promise.all([getAdminSession(), getGymContext()])
  const esOwner = rol === 'owner'
  const conClasesPorMes = gym.slug === 'estudio-pronoia' || gym.slug === 'taba'
  const conClasesPorSemana = false
  const isTaba = gym.slug === 'taba'
  const adminSupabase = createAdminClient()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adminSupabaseAny = adminSupabase as any

  const hoyStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const [yearStr, monthStr] = hoyStr.split('-')
  const inicioMes = `${yearStr}-${monthStr}-01`
  const nextM = parseInt(monthStr) + 1
  const finMes = nextM > 12 ? `${parseInt(yearStr) + 1}-01-01` : `${yearStr}-${String(nextM).padStart(2, '0')}-01`

  // Semana actual (lunes a domingo) para cuota semanal TABA
  const dowHoy = new Date(hoyStr + 'T12:00:00Z').getUTCDay()
  const daysToMonday = dowHoy === 0 ? -6 : 1 - dowHoy
  const mondayDate = new Date(hoyStr + 'T12:00:00Z')
  mondayDate.setUTCDate(mondayDate.getUTCDate() + daysToMonday)
  const inicioSemana = mondayDate.toISOString().split('T')[0]!
  const sundayDate = new Date(mondayDate)
  sundayDate.setUTCDate(mondayDate.getUTCDate() + 6)
  const finSemana = sundayDate.toISOString().split('T')[0]!

  // Auto-marcar confirmadas pasadas como asistidas (TABA y Fullbody)
  if (isTaba || gym.slug === 'fullbody') {
    await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'asistida' })
      .eq('alumno_id', id)
      .eq('gimnasio_id', gimnasioId)
      .eq('estado', 'confirmada')
      .lt('fecha_ocurrencia', hoyStr)
  }

  const cobrosQuery = esOwner
    ? adminSupabase
        .from('cobros')
        .select('id, monto, fecha, metodo, notas, estado')
        .eq('alumno_id', id)
        .eq('gimnasio_id', gimnasioId)
        .order('fecha', { ascending: false })
        .limit(10)
    : Promise.resolve({ data: null })

  // Fase 1: obtener alumno para calcular el rango de membresía
  const { data: alumno } = await adminSupabase
    .from('alumnos')
    .select('*')
    .eq('id', id)
    .eq('gimnasio_id', gimnasioId)
    .single()

  if (!alumno) notFound()

  // Para TABA: stats sobre el período de membresía; resto: mes calendario
  const alumnoFechaVenc = (alumno as { fecha_vencimiento?: string | null }).fecha_vencimiento ?? null
  const inicioStats = (isTaba && alumnoFechaVenc)
    ? new Date(new Date(alumnoFechaVenc + 'T12:00:00Z').getTime() - 31 * 86400000).toISOString().split('T')[0]!
    : inicioMes
  const finStats = (isTaba && alumnoFechaVenc) ? alumnoFechaVenc : null

  const realizadasQ = (() => {
    const q = adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', id)
      .eq('gimnasio_id', gimnasioId)
      .in('estado', ['asistida', 'ausente'])
      .gte('fecha_ocurrencia', inicioStats)
    return finStats ? q.lte('fecha_ocurrencia', finStats) : q.lt('fecha_ocurrencia', finMes)
  })()

  const reservadasQ = (() => {
    const q = adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', id)
      .eq('gimnasio_id', gimnasioId)
      .eq('estado', 'confirmada')
      .gte('fecha_ocurrencia', hoyStr)
    return finStats ? q.lte('fecha_ocurrencia', finStats) : q.lt('fecha_ocurrencia', finMes)
  })()

  // Fase 2: resto de queries en paralelo
  const [{ data: cobros }, { data: contactosRaw }, { count: clasesRealizadas }, { count: clasesReservadas }, { data: reservasClasesRaw }] = await Promise.all([
    cobrosQuery,
    adminSupabaseAny
      .from('contactos_alumnos')
      .select('id, motivo, canal, fecha_contacto, resultado, observacion')
      .eq('alumno_id', id)
      .eq('gimnasio_id', gimnasioId)
      .order('fecha_contacto', { ascending: false })
      .limit(20),
    realizadasQ,
    reservadasQ,
    adminSupabaseAny
      .from('clases_reservas')
      .select('id, fecha_ocurrencia, estado, clases_series(nombre), clases_excepciones(nombre)')
      .eq('alumno_id', id)
      .eq('gimnasio_id', gimnasioId)
      .order('fecha_ocurrencia', { ascending: false })
      .limit(60),
  ])

  const reservasClases = (reservasClasesRaw ?? []) as {
    id: string
    fecha_ocurrencia: string
    estado: string
    clases_series: { nombre: string } | null
    clases_excepciones: { nombre: string | null } | null
  }[]

  const turnosRealizadosSemana = 0
  const turnosReservadosSemana = 0

  const contactos = (contactosRaw ?? []) as {
    id: string; motivo: string; canal: string; fecha_contacto: string; resultado: string; observacion: string | null
  }[]

  const hoy = new Date(hoyStr + 'T00:00:00')

  function calcBadge(fecha: string | null) {
    if (!fecha) return null
    const dias = Math.ceil((new Date(fecha + 'T00:00:00').getTime() - hoy.getTime()) / 86400000)
    if (dias < 0) return { text: 'Vencida', cn: 'bg-red-100 text-red-600' }
    if (dias === 0) return { text: 'Vence hoy', cn: 'bg-orange/20 text-orange' }
    if (dias <= 7) return { text: `${dias}d`, cn: 'bg-orange/20 text-orange' }
    return { text: `${dias}d`, cn: 'bg-green-100 text-green-700' }
  }

  const membresiaBadge = calcBadge(alumno.fecha_vencimiento)
  const rutinaBadge = calcBadge(alumno.rutina_fecha_vencimiento)

  function buildWaUrl() {
    if (!alumno || !alumno.whatsapp) return null
    const digits = alumno.whatsapp.replace(/\D/g, '')
    const normalized = digits.startsWith('0') ? digits.slice(1) : digits
    const phone = normalized.startsWith('54') ? normalized : `54${normalized}`
    const firstName = alumno.nombre_completo?.split(' ')[0] ?? 'Alumno'
    let texto: string
    if (alumno.fecha_vencimiento) {
      const dias = Math.ceil((new Date(alumno.fecha_vencimiento + 'T00:00:00').getTime() - hoy.getTime()) / 86400000)
      if (dias < 0) {
        texto = `Hola ${firstName}! 👋 Te escribimos desde Kulma Gym 🏋️\nTu membresía está vencida ⏳\nPasate a renovar así te tenemos un mes más con nosotros! 💪\n_(Mensaje automático)_`
      } else if (dias === 0) {
        texto = `Hola ${firstName}! 👋 Te escribimos desde Kulma Gym 🏋️\nTu membresía vence hoy ⏳\nPasate a renovar así te tenemos un mes más con nosotros! 💪\n_(Mensaje automático)_`
      } else if (dias <= 7) {
        texto = `Hola ${firstName}! 👋 Te escribimos desde Kulma Gym 🏋️\nTu membresía vence en ${dias} día${dias !== 1 ? 's' : ''} ⏳\nPasate a renovar así te tenemos un mes más con nosotros! 💪\n_(Mensaje automático)_`
      } else {
        texto = `Hola ${firstName}! 👋 Te escribimos desde Kulma Gym 🏋️\n¿Todo bien con el entrenamiento? 💪\n_(Mensaje automático)_`
      }
    } else {
      texto = `Hola ${firstName}! 👋 Te escribimos desde Kulma Gym 🏋️\n¿Todo bien con el entrenamiento? 💪\n_(Mensaje automático)_`
    }
    return `https://wa.me/${phone}?text=${encodeURIComponent(texto)}`
  }

  const waUrl = buildWaUrl()

  const OBJETIVO_LABELS: Record<string, string> = {
    perder_peso: 'Perder peso',
    ganar_musculo: 'Ganar músculo',
    mantenerme: 'Mantenerme',
    deportivo: 'Deportivo',
    otro: 'Otro',
  }

  return (
    <>
      <div className="mb-6">
        <Link
          href="/admin/alumnos"
          className="text-sm text-navy/50 hover:text-navy font-body transition-colors"
        >
          ← Volver a alumnos
        </Link>
      </div>

      <div className="bg-white rounded-2xl shadow-sm px-6 py-6 max-w-lg">
        <h2 className="text-xl font-heading font-bold text-navy mb-1">
          {alumno.nombre_completo}
        </h2>
        <p className="text-sm text-navy/50 font-body mb-3">
          DNI {alumno.dni} · WhatsApp {alumno.whatsapp}
        </p>
        <div className="flex gap-2 mb-4">
          <span className="text-xs font-body text-navy/50">Membresía:</span>
          {membresiaBadge ? (
            <span className={`text-xs font-semibold font-body px-2 py-0.5 rounded-full ${membresiaBadge.cn}`}>
              {membresiaBadge.text}
            </span>
          ) : (
            <span className="text-xs text-navy/30 font-body">sin fecha</span>
          )}
          <span className="text-xs font-body text-navy/50 ml-2">Rutina:</span>
          {rutinaBadge ? (
            <span className={`text-xs font-semibold font-body px-2 py-0.5 rounded-full ${rutinaBadge.cn}`}>
              {rutinaBadge.text}
            </span>
          ) : (
            <span className="text-xs text-navy/30 font-body">sin fecha</span>
          )}
        </div>

        {waUrl ? (
          <a
            href={waUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 mb-6 px-4 py-2 bg-green-500 hover:bg-green-600 text-white text-sm font-semibold font-body rounded-xl transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
              <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
              <path d="M12 0C5.373 0 0 5.373 0 12c0 2.126.554 4.123 1.522 5.862L.057 23.486a.75.75 0 00.918.938l5.86-1.517A11.953 11.953 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 22c-1.907 0-3.694-.525-5.222-1.438l-.374-.22-3.88 1.004 1.028-3.758-.242-.388A9.953 9.953 0 012 12C2 6.477 6.477 2 12 2s10 4.477 10 10-4.477 10-10 10z"/>
            </svg>
            Enviar mensaje por WhatsApp
          </a>
        ) : (
          <p className="text-xs text-navy/30 font-body mb-6">Sin número de WhatsApp cargado.</p>
        )}

        {(alumno.peso || alumno.altura || alumno.lesiones || alumno.objetivo || alumno.fecha_nacimiento) && (
          <div className="mb-6 pt-5 border-t border-gray-100">
            <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
              Datos del alumno
            </p>
            <dl className="space-y-2">
              {alumno.fecha_nacimiento && (
                <div className="flex gap-3">
                  <dt className="text-xs text-navy/50 font-body w-24 shrink-0">Nacimiento</dt>
                  <dd className="text-xs font-body text-navy">
                    {new Date(alumno.fecha_nacimiento + 'T00:00:00').toLocaleDateString('es-AR', {
                      day: '2-digit', month: 'long', year: 'numeric',
                    })}
                  </dd>
                </div>
              )}
              {alumno.peso && (
                <div className="flex gap-3">
                  <dt className="text-xs text-navy/50 font-body w-24 shrink-0">Peso</dt>
                  <dd className="text-xs font-body text-navy">{alumno.peso} kg</dd>
                </div>
              )}
              {alumno.altura && (
                <div className="flex gap-3">
                  <dt className="text-xs text-navy/50 font-body w-24 shrink-0">Altura</dt>
                  <dd className="text-xs font-body text-navy">{alumno.altura} cm</dd>
                </div>
              )}
              {alumno.objetivo && (
                <div className="flex gap-3">
                  <dt className="text-xs text-navy/50 font-body w-24 shrink-0">Objetivo</dt>
                  <dd className="text-xs font-body text-navy">
                    {OBJETIVO_LABELS[alumno.objetivo] ?? alumno.objetivo}
                  </dd>
                </div>
              )}
              {alumno.lesiones && (
                <div className="flex gap-3">
                  <dt className="text-xs text-navy/50 font-body w-24 shrink-0">Lesiones</dt>
                  <dd className="text-xs font-body text-navy">{alumno.lesiones}</dd>
                </div>
              )}
            </dl>
          </div>
        )}

        <EditarForm
          alumnoId={alumno.id}
          rutina_url={alumno.rutina_url}
          fecha_vencimiento={alumno.fecha_vencimiento}
          rutina_fecha_vencimiento={alumno.rutina_fecha_vencimiento}
          clases_por_mes={conClasesPorMes ? ((alumno as { clases_por_mes?: number | null }).clases_por_mes ?? null) : undefined}
          clases_por_semana={isTaba ? ((alumno as { clases_por_semana?: number | null }).clases_por_semana ?? null) : undefined}
          opcionesClasesPorMes={isTaba ? [12] : undefined}
          opcionesClasesPorSemana={isTaba ? [2] : undefined}
        />

        {/* Turnos esta semana — solo TABA */}
        {conClasesPorSemana && (() => {
          const cuota = (alumno as { clases_por_semana?: number | null }).clases_por_semana ?? null
          if (cuota === null) return null
          const realizados = turnosRealizadosSemana ?? 0
          const reservados = turnosReservadosSemana ?? 0
          const usados = realizados + reservados
          const disponibles = Math.max(0, cuota - usados)
          const pct = Math.min(100, (usados / cuota) * 100)
          const agotada = usados >= cuota
          return (
            <div className="mt-6 pt-6 border-t border-gray-100">
              <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
                Turnos esta semana
              </p>
              <div className="rounded-xl border border-gray-100 px-4 py-3 space-y-3">
                <div className="flex items-center justify-between text-xs font-body">
                  <span className="text-navy/50">Membresía</span>
                  <span className="font-semibold text-navy tabular-nums">{cuota} veces por semana</span>
                </div>
                <div className="rounded-full overflow-hidden" style={{ height: '5px', background: 'color-mix(in srgb, var(--color-navy) 8%, transparent)' }}>
                  <div className="h-full rounded-full transition-all" style={{
                    width: `${pct}%`,
                    background: agotada
                      ? 'linear-gradient(90deg,#dc2626,#ef4444)'
                      : disponibles <= 1
                      ? 'linear-gradient(90deg,var(--color-orange),color-mix(in srgb,var(--color-orange) 80%,#ef4444))'
                      : 'linear-gradient(90deg,#16a34a,#22c55e)',
                  }} />
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="text-base font-heading font-extrabold text-navy tabular-nums">{realizados}</p>
                    <p className="text-xs font-body text-navy/40">realizados</p>
                  </div>
                  <div>
                    <p className="text-base font-heading font-extrabold text-navy tabular-nums">{reservados}</p>
                    <p className="text-xs font-body text-navy/40">reservados</p>
                  </div>
                  <div>
                    <p className={`text-base font-heading font-extrabold tabular-nums ${agotada ? 'text-red-500' : disponibles <= 1 ? 'text-orange' : 'text-green-600'}`}>{disponibles}</p>
                    <p className="text-xs font-body text-navy/40">disponibles</p>
                  </div>
                </div>
                {agotada && (
                  <p className="text-xs font-body font-semibold text-red-500 text-center">Turnos agotados esta semana</p>
                )}
              </div>
            </div>
          )
        })()}

        {/* Clases / Turnos del mes — estudio-pronoia y taba */}
        {conClasesPorMes && (() => {
          const cuota = (alumno as { clases_por_mes?: number | null }).clases_por_mes ?? null
          if (cuota === null) return null
          const realizadas = clasesRealizadas ?? 0
          const reservadas = clasesReservadas ?? 0
          const usadas = realizadas + reservadas
          const disponibles = Math.max(0, cuota - usadas)
          const pct = Math.min(100, (usadas / cuota) * 100)
          const agotada = usadas >= cuota
          return (
            <div className="mt-6 pt-6 border-t border-gray-100">
              <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
                {isTaba ? 'Turnos en esta membresía' : 'Clases este mes'}
              </p>
              <div className="rounded-xl border border-gray-100 px-4 py-3 space-y-3">
                <div className="flex items-center justify-between text-xs font-body">
                  <span className="text-navy/50">Cuota</span>
                  <span className="font-semibold text-navy tabular-nums">{cuota} {isTaba ? 'turnos en esta membresía' : 'clases/mes'}</span>
                </div>
                <div className="rounded-full overflow-hidden" style={{ height: '5px', background: 'color-mix(in srgb, var(--color-navy) 8%, transparent)' }}>
                  <div className="h-full rounded-full transition-all" style={{
                    width: `${pct}%`,
                    background: agotada
                      ? 'linear-gradient(90deg,#dc2626,#ef4444)'
                      : disponibles <= 2
                      ? 'linear-gradient(90deg,var(--color-orange),color-mix(in srgb,var(--color-orange) 80%,#ef4444))'
                      : 'linear-gradient(90deg,#16a34a,#22c55e)',
                  }} />
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="text-base font-heading font-extrabold text-navy tabular-nums">{realizadas}</p>
                    <p className="text-xs font-body text-navy/40">realizados</p>
                  </div>
                  <div>
                    <p className="text-base font-heading font-extrabold text-navy tabular-nums">{reservadas}</p>
                    <p className="text-xs font-body text-navy/40">reservados</p>
                  </div>
                  <div>
                    <p className={`text-base font-heading font-extrabold tabular-nums ${agotada ? 'text-red-500' : disponibles <= 2 ? 'text-orange' : 'text-green-600'}`}>{disponibles}</p>
                    <p className="text-xs font-body text-navy/40">disponibles</p>
                  </div>
                </div>
                {agotada && (
                  <p className="text-xs font-body font-semibold text-red-500 text-center">{isTaba ? 'Turnos agotados este mes' : 'Cuota agotada este mes'}</p>
                )}
              </div>
            </div>
          )
        })()}

        {/* Cobros */}
        <div className="mt-6 pt-6 border-t border-gray-100">
          <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-4">
            Cobros
          </p>
          <RegistrarPagoForm
            alumnoId={alumno.id}
            fechaVencimientoActual={alumno.fecha_vencimiento}
            autoVencimiento={isTaba}
          />
          {esOwner && cobros && cobros.length > 0 && (
            <ul className="mt-4 space-y-2">
              {cobros.map((c) => {
                const anulado = c.estado === 'anulado'
                return (
                  <li key={c.id} className={`flex items-start justify-between gap-2 py-2 border-b border-gray-50 last:border-0 ${anulado ? 'opacity-50' : ''}`}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className={`text-sm font-heading font-bold ${anulado ? 'line-through text-navy/40' : 'text-navy'}`}>
                          ${c.monto.toLocaleString('es-AR')}
                        </p>
                        {anulado && (
                          <span className="text-xs font-body bg-red-50 text-red-500 px-1.5 py-0.5 rounded-full">
                            Anulado
                          </span>
                        )}
                      </div>
                      {c.notas && (
                        <p className="text-xs text-navy/40 font-body">{c.notas}</p>
                      )}
                    </div>
                    <div className="text-right shrink-0 flex flex-col items-end gap-1">
                      <p className="text-xs text-navy/50 font-body tabular-nums">
                        {new Date(c.fecha + 'T00:00:00').toLocaleDateString('es-AR', {
                          day: '2-digit', month: '2-digit', year: 'numeric',
                        })}
                      </p>
                      <span className="text-xs font-body bg-navy/5 text-navy/50 px-2 py-0.5 rounded-full capitalize">
                        {c.metodo}
                      </span>
                      {!anulado && (
                        <AnularCobroModal
                          cobroId={c.id}
                          monto={c.monto}
                          alumnoNombre={alumno.nombre_completo}
                        />
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* Historial de turnos */}
        {reservasClases.length > 0 && (
          <div className="mt-6 pt-6 border-t border-gray-100">
            <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
              Historial de turnos
            </p>
            <ul className="space-y-0">
              {reservasClases.map((r) => {
                const nombre = r.clases_series?.nombre ?? r.clases_excepciones?.nombre ?? 'Clase especial'
                const badge = (
                  r.estado === 'confirmada' ? { text: 'Reservada', cn: 'bg-blue-50 text-blue-600' } :
                  r.estado === 'asistida'   ? { text: 'Asistió',   cn: 'bg-green-50 text-green-700' } :
                  r.estado === 'ausente'    ? { text: 'Ausente',   cn: 'bg-red-50 text-red-500' } :
                  r.estado === 'cancelada_alumno' ? { text: 'Canceló', cn: 'bg-gray-100 text-gray-400' } :
                  { text: r.estado, cn: 'bg-gray-100 text-gray-400' }
                )
                return (
                  <li key={r.id} className="flex items-center justify-between gap-2 py-2 border-b border-gray-50 last:border-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <p className="text-xs font-body text-navy/40 tabular-nums shrink-0 w-10">
                        {new Date(r.fecha_ocurrencia + 'T00:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })}
                      </p>
                      <p className="text-sm font-body text-navy truncate">{nombre}</p>
                    </div>
                    <span className={`text-xs font-body font-semibold px-2 py-0.5 rounded-full shrink-0 ${badge.cn}`}>
                      {badge.text}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        <ContactosSection alumnoId={alumno.id} contactosIniciales={contactos} />

        <div className="mt-6 pt-6 border-t border-gray-100">
          <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
            Acceso
          </p>
          <RestablecerPasswordBtn alumnoId={alumno.id} alumnoNombre={alumno.nombre_completo} />
        </div>

        <div className="mt-6 pt-6 border-t border-gray-100">
          <p className="section-label text-xs font-semibold font-body text-navy/40 uppercase tracking-widest mb-3">
            Archivar alumno
          </p>
          <div className="bg-gray-50 border border-gray-100 rounded-xl px-4 py-4">
            <p className="text-xs font-body text-navy/60 mb-3">
              {(alumno as { archivado?: boolean }).archivado
                ? 'Este alumno está archivado. No aparece en el dashboard ni en las estadísticas.'
                : 'Archivá al alumno para que no aparezca en el dashboard ni en las estadísticas. Se desarchiva automáticamente cuando registra asistencia o se le cobra una cuota.'}
            </p>
            <ArchivarAlumnoBtn
              alumnoId={alumno.id}
              alumnoNombre={alumno.nombre_completo}
              archivado={(alumno as { archivado?: boolean }).archivado ?? false}
            />
          </div>
        </div>

        <div className="mt-6 pt-6 border-t border-red-100">
          <p className="section-label text-xs font-semibold font-body text-red-400 uppercase tracking-widest mb-3">
            Zona de peligro
          </p>
          <div className="bg-red-50 border border-red-100 rounded-xl px-4 py-4">
            <p className="text-xs font-body text-navy/60 mb-3">
              Eliminá al alumno del sistema de forma permanente. Se borrarán todas sus asistencias, cobros, reservas y mensajes.
            </p>
            <EliminarAlumnoBtn alumnoId={alumno.id} alumnoNombre={alumno.nombre_completo} />
          </div>
        </div>
      </div>
    </>
  )
}
