import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { signOut } from '@/app/actions'
import Link from 'next/link'
import ComentarioForm from './ComentarioForm'
import MensajeForm from './MensajeForm'
import InstallPwa from '@/app/InstallPwa'
import NotificacionesBtn from './NotificacionesBtn'
import SolicitarRutinaBtn from './SolicitarRutinaBtn'
import { getGymContext } from '@/lib/gym-context'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const gym = await getGymContext()
  const adminSupabase = createAdminClient()

  const hoyAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const hoyDate = new Date(hoyAR + 'T00:00:00')

  const [yearStr, monthStr] = hoyAR.split('-')
  const inicioMes = `${yearStr}-${monthStr}-01`
  const nextMonthNum = parseInt(monthStr) + 1
  const finMes = nextMonthNum > 12
    ? `${parseInt(yearStr) + 1}-01-01`
    : `${yearStr}-${String(nextMonthNum).padStart(2, '0')}-01`
  const diaSemana = hoyDate.getDay()
  const diasDesdeElLunes = diaSemana === 0 ? 6 : diaSemana - 1
  const lunesDate = new Date(hoyDate)
  lunesDate.setDate(hoyDate.getDate() - diasDesdeElLunes)
  const lunesStr = lunesDate.toISOString().split('T')[0]

  // Auto-marcar confirmadas pasadas como asistidas (TABA y Fullbody)
  if (gym.slug === 'taba' || gym.slug === 'fullbody') {
    await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'asistida' })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .eq('estado', 'confirmada')
      .lt('fecha_ocurrencia', hoyAR)
  }

  const [
    { data: alumno },
    { data: comunicados },
    { data: misMensajes },
    { data: mensajesDelProfe },
    { data: config },
    { data: asistencias },
    { count: clasesCount },
    { count: clasesUsadasMes },
  ] = await Promise.all([
    adminSupabase.from('alumnos').select('*').eq('id', user.id).single(),
    adminSupabase
      .from('comunicados')
      .select('id, titulo, cuerpo, created_at, comentarios(id, cuerpo, created_at, alumno_id, alumnos(nombre_completo))')
      .eq('gimnasio_id', gym.id)
      .order('created_at', { ascending: false })
      .limit(3),
    adminSupabase
      .from('mensajes')
      .select('id, cuerpo, created_at, respuesta, respondido_at')
      .eq('alumno_id', user.id)
      .order('created_at', { ascending: false })
      .limit(5),
    adminSupabase
      .from('mensajes_admin')
      .select('id, cuerpo, created_at, leido')
      .eq('alumno_id', user.id)
      .order('created_at', { ascending: false })
      .limit(5),
    adminSupabase.from('configuracion').select('*').eq('gimnasio_id', gym.id).maybeSingle(),
    adminSupabase
      .from('asistencias')
      .select('fecha, checked_in_at')
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .order('fecha', { ascending: false })
      .limit(30),
    adminSupabase
      .from('clases_series')
      .select('id', { count: 'exact', head: true })
      .eq('gimnasio_id', gym.id)
      .eq('activa', true),
    adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', gym.slug === 'taba' ? ['asistida'] : ['confirmada', 'asistida', 'ausente'])
      .gte('fecha_ocurrencia', inicioMes)
      .lt('fecha_ocurrencia', finMes),
  ])

  // Para TABA: recalcular clases usadas por período de membresía (no mes calendario)
  let clasesUsadasBar = clasesUsadasMes ?? 0
  if (gym.slug === 'taba' && alumno?.fecha_vencimiento) {
    const vencDate = new Date(alumno.fecha_vencimiento + 'T12:00:00Z')
    vencDate.setUTCDate(vencDate.getUTCDate() - 31)
    const inicioMembresia = vencDate.toISOString().split('T')[0]!
    const { count: countMembresia } = await adminSupabase
      .from('clases_reservas')
      .select('id', { count: 'exact', head: true })
      .eq('alumno_id', user.id)
      .eq('gimnasio_id', gym.id)
      .in('estado', ['asistida'])
      .gte('fecha_ocurrencia', inicioMembresia)
      .lte('fecha_ocurrencia', alumno.fecha_vencimiento)
    clasesUsadasBar = countMembresia ?? 0
  }

  // Redirect if admin forced a password reset
  if ((alumno as (typeof alumno & { must_change_password?: boolean }) | null)?.must_change_password) {
    redirect('/cambiar-password')
  }

  // Mark admin messages as read (capture unread before update for novedades)
  const unread = (mensajesDelProfe ?? []).filter((m) => !m.leido).map((m) => m.id)
  if (unread.length > 0) {
    await adminSupabase.from('mensajes_admin').update({ leido: true }).in('id', unread)
  }

  // ─── Novedades ────────────────────────────────────────
  // Referencia: último acceso del alumno; si nunca entró, últimos 7 días
  const hace7dDate = new Date(hoyDate)
  hace7dDate.setDate(hoyDate.getDate() - 7)

  // Las columnas de novedades aún no están en los tipos generados → cast seguro
  type AlumnoExtra = { ultimo_acceso?: string | null; rutina_url_at?: string | null; rutina_venc_at?: string | null; membresia_at?: string | null; clases_por_mes?: number | null }
  const al = alumno as (typeof alumno & AlumnoExtra) | null

  const ref = al?.ultimo_acceso ? new Date(al.ultimo_acceso) : hace7dDate

  function isNew(ts: string | null | undefined): boolean {
    if (!ts) return false
    return new Date(ts) > ref
  }

  const novedades: { icon: string; text: string }[] = []

  // Cambios del admin en rutina y membresía
  if (isNew(al?.rutina_url_at))
    novedades.push({ icon: '📋', text: 'Tu profe actualizó tu rutina' })
  if (isNew(al?.rutina_venc_at))
    novedades.push({ icon: '📅', text: 'Tu profe actualizó el vencimiento de tu rutina' })
  if (isNew(al?.membresia_at)) {
    const hasta = alumno?.fecha_vencimiento
      ? new Date(alumno.fecha_vencimiento + 'T00:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: 'long' })
      : null
    novedades.push({ icon: '💳', text: hasta ? `Tu membresía fue renovada hasta el ${hasta}` : 'Tu membresía fue actualizada' })
  }

  // Comunicados y mensajes
  const comunicadosNuevos = (comunicados ?? []).filter(c => new Date(c.created_at) > ref)
  if (comunicadosNuevos.length > 0)
    novedades.push({ icon: '📢', text: comunicadosNuevos.length === 1 ? 'Hay un comunicado nuevo' : `Hay ${comunicadosNuevos.length} comunicados nuevos` })
  if (unread.length > 0)
    novedades.push({ icon: '📩', text: unread.length === 1 ? 'Tu profe te escribió' : `Tu profe te envió ${unread.length} mensajes` })
  const respuestasNuevas = (misMensajes ?? []).filter(m => m.respuesta && m.respondido_at && new Date(m.respondido_at) > ref)
  if (respuestasNuevas.length > 0)
    novedades.push({ icon: '💬', text: 'Tu profe respondió tu mensaje' })

  // Actualizar último acceso (después de computar novedades)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (adminSupabase.from('alumnos') as any).update({ ultimo_acceso: new Date().toISOString() }).eq('id', user.id)

  // ─── Historial de asistencias ─────────────────────────
  const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
  const ayerDate = new Date(hoyDate)
  ayerDate.setDate(hoyDate.getDate() - 1)
  const ayerStr = ayerDate.toISOString().split('T')[0]

  function fmtAsistencia(a: { fecha: string; checked_in_at: string }): { dia: string; hora: string } {
    const hora = new Date(a.checked_in_at).toLocaleTimeString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
    if (a.fecha === hoyAR) return { dia: 'Hoy', hora }
    if (a.fecha === ayerStr) return { dia: 'Ayer', hora }
    const d = new Date(a.fecha + 'T12:00:00Z')
    return { dia: DIAS_CORTOS[d.getUTCDay()], hora }
  }

  const historialAsistencias = (asistencias ?? []).slice(0, 5).map(fmtAsistencia)

  const firstName = alumno?.nombre_completo?.split(' ')[0] ?? 'Alumno'

  // Smart greeting based on attendance
  const ultimaAsistencia = asistencias?.[0]?.fecha ?? null
  const asistenciasEstaSemana = (asistencias ?? []).filter((a) => a.fecha >= lunesStr).length

  function buildGreeting(): string {
    if (!ultimaAsistencia) return '¡Te esperamos para tu primer entrenamiento! 💪'
    if (ultimaAsistencia === hoyAR) {
      return asistenciasEstaSemana > 1
        ? `¡Ya entrenaste ${asistenciasEstaSemana} veces esta semana! 🔥`
        : '¡Ya entrenaste hoy! Seguí así 💪'
    }
    if (asistenciasEstaSemana > 0) {
      return `Esta semana entrenaste ${asistenciasEstaSemana} ${asistenciasEstaSemana === 1 ? 'vez' : 'veces'} 💪`
    }
    const diasSin = Math.ceil(
      (hoyDate.getTime() - new Date(ultimaAsistencia + 'T00:00:00').getTime()) / 86400000
    )
    if (diasSin === 1) return 'Última asistencia: ayer ✅'
    return `Hace ${diasSin} días que no entrenás 💪`
  }

  const saludoContextual = buildGreeting()

  // Membership dates
  function calcDias(fecha: string | null) {
    if (!fecha) return null
    const d = new Date(fecha + 'T00:00:00')
    return Math.ceil((d.getTime() - hoyDate.getTime()) / 86400000)
  }

  const diasMembresia = calcDias(alumno?.fecha_vencimiento ?? null)
  const diasRutina = calcDias(alumno?.rutina_fecha_vencimiento ?? null)

  function diasLabel(dias: number | null) {
    if (dias === null) return null
    if (dias < 0) return { text: 'Vencida', cn: 'text-red-500' }
    if (dias === 0) return { text: 'Vence hoy', cn: 'text-orange' }
    return {
      text: `${dias} día${dias !== 1 ? 's' : ''} restante${dias !== 1 ? 's' : ''}`,
      cn: dias <= 7 ? 'text-orange' : 'text-navy',
    }
  }

  const labelMembresia = diasLabel(diasMembresia)
  const labelRutina = diasLabel(diasRutina)

  // Membership progress bar (assumes 30-day period)
  const barFill = alumno?.fecha_vencimiento
    ? Math.max(0, Math.min(100, ((30 - (diasMembresia ?? 0)) / 30) * 100))
    : 0
  const barGradient =
    !diasMembresia || diasMembresia <= 0
      ? 'linear-gradient(90deg, #dc2626, #ef4444)'
      : diasMembresia <= 7
      ? 'linear-gradient(90deg, #f87171, #ef4444)'
      : diasMembresia <= 15
      ? 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 80%, #ef4444))'
      : 'linear-gradient(90deg, #16a34a, #22c55e)'
  const barGlow =
    !diasMembresia || diasMembresia <= 0
      ? '0 0 8px rgba(220,38,38,0.5)'
      : diasMembresia <= 7
      ? '0 0 8px rgba(248,113,113,0.4)'
      : diasMembresia <= 15
      ? '0 0 8px color-mix(in srgb, var(--color-orange) 40%, transparent)'
      : '0 0 8px rgba(34,197,94,0.4)'

  const membresiaCritica = diasMembresia !== null && diasMembresia <= 7 && diasMembresia > 0

  return (
    <div className="min-h-screen" style={{ background: 'linear-gradient(175deg, var(--color-cream) 0%, color-mix(in srgb, var(--color-cream) 96%, var(--color-orange)) 100%)' }}>

      {/* ── Header ── */}
      <header
        className="bg-navy text-white px-4 py-4 relative overflow-hidden"
        style={{ boxShadow: '0 4px 28px color-mix(in srgb, var(--color-navy) 55%, transparent)' }}
      >
        {/* Orange radial bloom — bottom right */}
        <div className="absolute bottom-0 right-0 w-48 h-20 pointer-events-none"
          style={{ background: 'radial-gradient(ellipse at bottom right, color-mix(in srgb, var(--color-orange) 24%, transparent), transparent 70%)' }}
        />
        {/* Gradient bottom line */}
        <div className="absolute bottom-0 left-0 right-0"
          style={{ height: '2px', background: 'linear-gradient(90deg, transparent 0%, var(--color-orange) 35%, color-mix(in srgb, var(--color-orange) 25%, transparent) 100%)' }}
        />
        <div className="max-w-lg mx-auto flex items-center justify-between relative">
          <div>
            <p className="text-[10px] font-body text-white/40 font-semibold tracking-[0.2em] uppercase mb-1.5">Solo en movimiento evolucionamos</p>
            {(gym.logo_header_url || gym.logo_url) ? (
              <img src={gym.logo_header_url ?? gym.logo_url!} alt={gym.nombre} className="h-14 object-contain" />
            ) : (
              <p className="text-xl font-heading font-extrabold bg-clip-text text-transparent"
                style={{ backgroundImage: 'linear-gradient(160deg, #ffffff 40%, var(--color-orange) 100%)' }}
              >
                {gym.nombre}
              </p>
            )}
          </div>
          <form action={signOut}>
            <button type="submit" className="text-sm font-body text-white/50 hover:text-white transition-colors">
              Salir
            </button>
          </form>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-6 space-y-4">
        <InstallPwa gymNombre={gym.nombre} />
        <NotificacionesBtn userId={user.id} />

        {/* ── Welcome ── */}
        <div className="rounded-2xl overflow-hidden animate-fade-in"
          style={{
            boxShadow: '0 2px 10px color-mix(in srgb, var(--color-navy) 10%, transparent), 0 14px 36px color-mix(in srgb, var(--color-navy) 7%, transparent)',
            animationDelay: '40ms',
          }}
        >
          <div style={{ height: '4px', background: 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 18%, transparent))' }} />
          <div className="bg-white px-5 py-5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-navy/40 font-body font-semibold tracking-widest uppercase">Bienvenido/a</p>
              <h2 className="text-2xl font-heading font-extrabold text-navy mt-1">{firstName}</h2>
              <p className="text-sm text-navy/55 font-body mt-1.5 leading-snug">{saludoContextual}</p>
            </div>
            <Link href="/perfil" className="text-xs font-body font-semibold text-orange hover:underline shrink-0 mt-1">
              Mi perfil →
            </Link>
          </div>
        </div>

        {/* ── Novedades ── */}
        {novedades.length > 0 && (
          <div className="rounded-2xl overflow-hidden animate-fade-in"
            style={{
              background: 'linear-gradient(135deg, var(--color-navy) 0%, color-mix(in srgb, var(--color-navy) 88%, var(--color-orange)) 100%)',
              boxShadow: '0 4px 20px color-mix(in srgb, var(--color-navy) 50%, transparent)',
              animationDelay: '80ms',
            }}
          >
            <div style={{ height: '3px', background: 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 10%, transparent))' }} />
            <div className="px-5 py-4">
              <p className="section-label text-xs font-body font-semibold tracking-widest text-white/50 uppercase mb-3">Novedades</p>
              <ul className="space-y-2.5">
                {novedades.map((n) => (
                  <li key={n.text} className="flex items-center gap-3 text-sm font-body text-white">
                    <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-sm leading-none"
                      style={{
                        background: 'color-mix(in srgb, var(--color-orange) 16%, transparent)',
                        border: '1px solid color-mix(in srgb, var(--color-orange) 30%, transparent)',
                      }}
                    >
                      {n.icon}
                    </span>
                    <span className="leading-snug">{n.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {/* ── Check-in ── */}
        <Link
          href="/checkin"
          className="btn-shine flex items-center justify-between text-white rounded-2xl px-5 py-5 transition-all active:scale-[0.98] animate-fade-in"
          style={{
            background: 'linear-gradient(135deg, var(--color-navy) 0%, color-mix(in srgb, var(--color-navy) 84%, var(--color-orange)) 100%)',
            boxShadow: '0 4px 20px color-mix(in srgb, var(--color-orange) 28%, transparent), 0 8px 36px color-mix(in srgb, var(--color-navy) 35%, transparent)',
            animationDelay: '100ms',
          }}
        >
          <div>
            <p className="text-xs font-body text-white/60 uppercase tracking-widest mb-0.5">Estoy en el gym</p>
            <p className="font-heading font-bold text-lg">Registrar asistencia →</p>
          </div>
          <div className="w-14 h-14 rounded-xl bg-orange flex items-center justify-center shrink-0"
            style={{ boxShadow: '0 0 22px color-mix(in srgb, var(--color-orange) 65%, transparent)' }}
          >
            <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
        </Link>

        {/* ── Clases ── */}
        {(clasesCount ?? 0) > 0 && (
          <Link
            href="/clases"
            className="flex items-center justify-between bg-white rounded-2xl px-5 py-4 transition-all active:scale-[0.98] animate-fade-in"
            style={{
              boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 8px 24px color-mix(in srgb, var(--color-navy) 6%, transparent)',
              animationDelay: '120ms',
            }}
          >
            <div>
              <p className="text-xs font-body text-navy/50 uppercase tracking-widest mb-0.5">Turnos y clases</p>
              <p className="font-heading font-bold text-lg text-navy">Ver clases →</p>
            </div>
            <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: 'color-mix(in srgb, var(--color-orange) 12%, transparent)' }}
            >
              <svg className="w-6 h-6 text-orange" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          </Link>
        )}

        {/* ── Cuota de clases del mes ── */}
        {(clasesCount ?? 0) > 0 && (al?.clases_por_mes ?? null) !== null && (() => {
          const cuota = al!.clases_por_mes!
          const usadas = clasesUsadasBar
          const restantes = Math.max(0, cuota - usadas)
          const pct = Math.min(100, (usadas / cuota) * 100)
          const agotada = restantes === 0
          const gradient = agotada
            ? 'linear-gradient(90deg, #dc2626, #ef4444)'
            : restantes <= 2
            ? 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 80%, #ef4444))'
            : 'linear-gradient(90deg, #16a34a, #22c55e)'
          const glow = agotada
            ? '0 0 8px rgba(220,38,38,0.5)'
            : restantes <= 2
            ? '0 0 8px color-mix(in srgb, var(--color-orange) 40%, transparent)'
            : '0 0 8px rgba(34,197,94,0.4)'
          return (
            <Link
              href="/clases"
              className="block rounded-2xl px-5 py-5 animate-fade-in"
              style={{
                background: agotada ? 'color-mix(in srgb, #ef4444 6%, white)' : 'white',
                boxShadow: agotada
                  ? '0 4px 20px rgba(220,38,38,0.15), 0 0 0 1.5px rgba(220,38,38,0.2)'
                  : '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
                animationDelay: '130ms',
              }}
            >
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs font-body font-semibold tracking-widest text-orange uppercase">Clases este mes</p>
                <p className="text-xs font-body text-navy/40 tabular-nums">{usadas}/{cuota}</p>
              </div>
              <div className="rounded-full overflow-hidden mb-3"
                style={{ height: '8px', background: 'color-mix(in srgb, var(--color-navy) 7%, transparent)' }}
              >
                <div className="h-full rounded-full transition-all"
                  style={{ width: `${pct}%`, background: gradient, boxShadow: glow }}
                />
              </div>
              <p className={`text-base font-heading font-bold ${agotada ? 'text-red-500' : restantes <= 2 ? 'text-orange' : 'text-navy'}`}>
                {agotada ? 'Cuota agotada este mes' : `${restantes} clase${restantes !== 1 ? 's' : ''} disponible${restantes !== 1 ? 's' : ''}`}
              </p>
            </Link>
          )
        })()}

        {/* ── Membresía ── */}
        <div className="rounded-2xl px-5 py-5 animate-fade-in"
          style={{
            background: membresiaCritica
              ? 'color-mix(in srgb, var(--color-orange) 7%, white)'
              : 'white',
            boxShadow: membresiaCritica
              ? '0 4px 20px color-mix(in srgb, var(--color-orange) 22%, transparent), 0 0 0 1.5px color-mix(in srgb, var(--color-orange) 32%, transparent)'
              : '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
            animationDelay: '140ms',
          }}
        >
          <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-3">Membresía</p>
          {alumno?.fecha_vencimiento ? (
            <>
              <div className="rounded-full overflow-hidden mb-3"
                style={{ height: '10px', background: 'color-mix(in srgb, var(--color-navy) 7%, transparent)' }}
              >
                <div className="h-full rounded-full transition-all"
                  style={{ width: `${barFill}%`, background: barGradient, boxShadow: barGlow }}
                />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                {labelMembresia && (
                  <p className={`text-lg font-heading font-bold ${labelMembresia.cn}`}>{labelMembresia.text}</p>
                )}
                <p className="text-xs text-navy/40 font-body tabular-nums shrink-0">
                  {new Date(alumno.fecha_vencimiento + 'T00:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: 'long' })}
                </p>
              </div>
              {membresiaCritica && (
                <p className="mt-2 text-sm font-semibold text-orange font-body">
                  Pasate por el gimnasio o contactá a tu profe para renovar.
                </p>
              )}
            </>
          ) : (
            <p className="text-navy/40 font-body text-sm">Sin fecha de vencimiento registrada.</p>
          )}
        </div>

        {/* ── Rutina ── */}
        <div className="bg-white rounded-2xl px-5 py-5 animate-fade-in"
          style={{
            boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
            animationDelay: '160ms',
          }}
        >
          <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-3">Tu rutina</p>
          {alumno?.rutina_url ? (
            <a
              href={alumno.rutina_url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-shine inline-flex items-center gap-2 bg-navy text-white font-semibold font-body px-4 py-2.5 rounded-xl hover:bg-navy/90 transition-colors text-sm"
              style={{ boxShadow: '0 2px 10px color-mix(in srgb, var(--color-navy) 30%, transparent)' }}
            >
              <svg viewBox="0 0 16 16" fill="none" className="w-4 h-4 shrink-0">
                <rect x="2" y="1" width="10" height="13" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5 5h6M5 8h6M5 11h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <span>Ver mi rutina</span>
            </a>
          ) : (
            <p className="text-navy/40 font-body text-sm">Tu profe todavía no cargó tu rutina.</p>
          )}
          {labelRutina && (
            <p className={`text-sm font-heading font-semibold mt-2 ${labelRutina.cn}`}>
              Rutina: {labelRutina.text}
            </p>
          )}
          {diasRutina !== null && diasRutina < 0 && <SolicitarRutinaBtn />}
        </div>

        {/* ── Historial de asistencias ── */}
        {historialAsistencias.length > 0 && (
          <div className="bg-white rounded-2xl px-5 py-5 animate-fade-in"
            style={{
              boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
              animationDelay: '180ms',
            }}
          >
            <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-4">
              Tus últimas asistencias
            </p>
            <ul className="space-y-3">
              {historialAsistencias.map((a, i) => (
                <li key={i} className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                      style={{
                        background: 'color-mix(in srgb, var(--color-orange) 12%, transparent)',
                        border: '1.5px solid color-mix(in srgb, var(--color-orange) 32%, transparent)',
                      }}
                    >
                      <svg className="w-4 h-4 text-orange" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                      </svg>
                    </span>
                    <span className="text-sm font-body font-semibold text-navy">{a.dia}</span>
                  </div>
                  <span className="text-sm font-body text-navy/40 tabular-nums">{a.hora}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* ── Mensajes del profe ── */}
        {(mensajesDelProfe ?? []).length > 0 && (
          <div className="bg-white rounded-2xl px-5 py-5 animate-fade-in"
            style={{
              boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
              animationDelay: '200ms',
            }}
          >
            <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-3">
              Mensajes del profe
            </p>
            <div className="space-y-3">
              {mensajesDelProfe!.map((m) => (
                <div key={m.id} className="rounded-xl px-4 py-3"
                  style={{
                    background: 'color-mix(in srgb, var(--color-navy) 5%, transparent)',
                    borderLeft: '3px solid color-mix(in srgb, var(--color-orange) 45%, transparent)',
                  }}
                >
                  <p className="text-sm text-navy font-body">{m.cuerpo}</p>
                  <p className="text-xs text-navy/40 font-body mt-1 tabular-nums">
                    {new Date(m.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Comunicados ── */}
        <div className="animate-fade-in" style={{ animationDelay: '220ms' }}>
          <div className="flex items-center justify-between mb-3 px-1">
            <h3 className="text-lg font-heading font-bold text-navy">Comunicados</h3>
            {comunicados && comunicados.length > 1 && (
              <a href="#todos-comunicados" className="text-xs font-body font-semibold text-orange hover:underline">
                Ver todos ({comunicados.length}) ↓
              </a>
            )}
          </div>

          {!comunicados || comunicados.length === 0 ? (
            <div className="bg-white rounded-2xl px-5 py-8 text-center"
              style={{ boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent)' }}
            >
              <p className="text-3xl mb-2">📢</p>
              <p className="text-navy/40 font-body text-sm">No hay novedades por ahora.</p>
            </div>
          ) : (() => {
            const [ultimo, ...resto] = comunicados
            const comentariosUltimo = Array.isArray(ultimo.comentarios) ? ultimo.comentarios : []
            return (
              <div className="space-y-4">
                {/* Último comunicado destacado */}
                <div className="rounded-2xl overflow-hidden"
                  style={{
                    borderLeft: '4px solid var(--color-orange)',
                    boxShadow: '0 2px 10px color-mix(in srgb, var(--color-navy) 10%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 7%, transparent)',
                  }}
                >
                  <div className="bg-white px-5 py-5">
                    <p className="text-xs text-navy/40 font-body mb-1 tabular-nums">
                      {new Date(ultimo.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                    </p>
                    <h4 className="font-heading font-semibold text-navy mb-1">{ultimo.titulo}</h4>
                    <p className="text-sm text-navy/70 font-body whitespace-pre-wrap">{ultimo.cuerpo}</p>
                    {comentariosUltimo.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-gray-100 space-y-2">
                        {comentariosUltimo.map((cm) => {
                          const cmAlumno = Array.isArray(cm.alumnos) ? cm.alumnos[0] : cm.alumnos
                          return (
                            <div key={cm.id} className="flex gap-2">
                              <div className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                                style={{ background: 'color-mix(in srgb, var(--color-orange) 18%, transparent)' }}
                              >
                                <span className="text-xs font-bold text-orange">{(cmAlumno?.nombre_completo ?? 'A')[0]}</span>
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-navy font-body">{cmAlumno?.nombre_completo?.split(' ')[0] ?? 'Alumno'}</p>
                                <p className="text-sm text-navy/70 font-body">{cm.cuerpo}</p>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                    <ComentarioForm comunicadoId={ultimo.id} />
                  </div>
                </div>

                {/* Resto de comunicados */}
                {resto.length > 0 && (
                  <div id="todos-comunicados" className="space-y-4">
                    {resto.map((c) => {
                      const comentariosArr = Array.isArray(c.comentarios) ? c.comentarios : []
                      return (
                        <div key={c.id} className="bg-white rounded-2xl px-5 py-5"
                          style={{ boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent)' }}
                        >
                          <p className="text-xs text-navy/40 font-body mb-1 tabular-nums">
                            {new Date(c.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                          </p>
                          <h4 className="font-heading font-semibold text-navy mb-1">{c.titulo}</h4>
                          <p className="text-sm text-navy/70 font-body whitespace-pre-wrap">{c.cuerpo}</p>
                          {comentariosArr.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-gray-100 space-y-2">
                              {comentariosArr.map((cm) => {
                                const cmAlumno = Array.isArray(cm.alumnos) ? cm.alumnos[0] : cm.alumnos
                                return (
                                  <div key={cm.id} className="flex gap-2">
                                    <div className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                                      style={{ background: 'color-mix(in srgb, var(--color-orange) 18%, transparent)' }}
                                    >
                                      <span className="text-xs font-bold text-orange">{(cmAlumno?.nombre_completo ?? 'A')[0]}</span>
                                    </div>
                                    <div>
                                      <p className="text-xs font-semibold text-navy font-body">{cmAlumno?.nombre_completo?.split(' ')[0] ?? 'Alumno'}</p>
                                      <p className="text-sm text-navy/70 font-body">{cm.cuerpo}</p>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          )}
                          <ComentarioForm comunicadoId={c.id} />
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}
        </div>

        {/* ── Mis mensajes + respuestas ── */}
        <div className="rounded-2xl overflow-hidden animate-fade-in"
          style={{
            boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent), 0 12px 32px color-mix(in srgb, var(--color-navy) 6%, transparent)',
            animationDelay: '240ms',
          }}
        >
          <div style={{ height: '3px', background: 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 18%, transparent))' }} />
          <div className="bg-white px-5 py-5">
            <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-3">
              Enviar mensaje al profe
            </p>
            <MensajeForm />
            {(misMensajes ?? []).length > 0 && (
              <div className="mt-4 pt-4 border-t border-gray-100 space-y-3">
                {misMensajes!.map((m) => (
                  <div key={m.id} className="space-y-1">
                    <div className="rounded-xl px-4 py-3"
                      style={{ background: 'color-mix(in srgb, var(--color-navy) 5%, transparent)' }}
                    >
                      <p className="text-sm text-navy font-body">{m.cuerpo}</p>
                      <p className="text-xs text-navy/40 font-body mt-1 tabular-nums">
                        {new Date(m.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                      </p>
                    </div>
                    {m.respuesta && (
                      <div className="ml-4 rounded-xl px-4 py-3"
                        style={{
                          background: 'color-mix(in srgb, var(--color-orange) 8%, white)',
                          borderLeft: '3px solid color-mix(in srgb, var(--color-orange) 50%, transparent)',
                        }}
                      >
                        <p className="text-xs font-semibold text-orange font-body mb-0.5">Respuesta del profe</p>
                        <p className="text-sm text-navy font-body">{m.respuesta}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── Redes sociales ── */}
        {(config?.facebook_url || config?.instagram_url || config?.instagram_suplementos_url) && (
          <div className="bg-white rounded-2xl px-5 py-5 animate-fade-in"
            style={{
              boxShadow: '0 2px 8px color-mix(in srgb, var(--color-navy) 8%, transparent)',
              animationDelay: '260ms',
            }}
          >
            <p className="section-label text-xs font-body font-semibold tracking-widest text-orange uppercase mb-3">
              Seguinos
            </p>
            <div className="flex flex-col gap-2">
              {config.facebook_url && (
                <a href={config.facebook_url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-3 text-navy font-body font-medium hover:text-orange transition-colors text-sm"
                >
                  <span className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white text-xs font-bold shrink-0">f</span>
                  Facebook
                </a>
              )}
              {config.instagram_url && (
                <a href={config.instagram_url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-3 text-navy font-body font-medium hover:text-orange transition-colors text-sm"
                >
                  <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-500 via-pink-500 to-orange flex items-center justify-center text-white text-xs font-bold shrink-0">ig</span>
                  Instagram
                </a>
              )}
              {config.instagram_suplementos_url && (
                <a href={config.instagram_suplementos_url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-3 text-navy font-body font-medium hover:text-orange transition-colors text-sm"
                >
                  <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-500 via-pink-500 to-orange flex items-center justify-center text-white text-xs font-bold shrink-0">ig</span>
                  Link secundario
                </a>
              )}
            </div>
          </div>
        )}

        <div className="h-4" />
      </div>
    </div>
  )
}
