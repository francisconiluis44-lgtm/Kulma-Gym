'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminSession } from '@/lib/admin-auth'
import { revalidatePath } from 'next/cache'

export async function archivarAlumno(alumnoId: string): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()
  const { error } = await adminSupabase
    .from('alumnos')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ archivado: true } as any)
    .eq('id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
  if (error) return { error: 'Error al archivar el alumno.' }

  // Cancelar reservas futuras confirmadas
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })

  // Reservas de clases recurrentes (fecha_ocurrencia conocida)
  await adminSupabase
    .from('clases_reservas')
    .update({ estado: 'cancelada_gimnasio' })
    .eq('alumno_id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
    .eq('estado', 'confirmada')
    .gte('fecha_ocurrencia', hoy)

  // Reservas de clases especiales (fecha_ocurrencia es NULL, fecha está en clases_excepciones)
  const { data: excFuturas } = await adminSupabase
    .from('clases_excepciones')
    .select('id')
    .eq('gimnasio_id', gimnasioId)
    .gte('fecha', hoy)
  const excIds = (excFuturas ?? []).map(e => e.id)
  if (excIds.length > 0) {
    await adminSupabase
      .from('clases_reservas')
      .update({ estado: 'cancelada_gimnasio' })
      .eq('alumno_id', alumnoId)
      .eq('gimnasio_id', gimnasioId)
      .eq('estado', 'confirmada')
      .in('excepcion_id', excIds)
  }

  revalidatePath(`/admin/alumnos/${alumnoId}`)
  revalidatePath('/admin/alumnos')
  return { ok: true }
}

export async function desarchivarAlumno(alumnoId: string): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()
  const { error } = await adminSupabase
    .from('alumnos')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ archivado: false } as any)
    .eq('id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
  if (error) return { error: 'Error al desarchivar el alumno.' }
  revalidatePath(`/admin/alumnos/${alumnoId}`)
  revalidatePath('/admin/alumnos')
  return { ok: true }
}

export async function archivarAlumnoExterno(externoId: string): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()
  const { error } = await adminSupabase
    .from('alumnos_externos')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ archivado: true } as any)
    .eq('id', externoId)
    .eq('gimnasio_id', gimnasioId)
  if (error) return { error: 'Error al archivar el alumno.' }

  // Eliminar reservas futuras (turno fijo y manuales)
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  await (adminSupabase as any)
    .from('clases_reservas_externas')
    .delete()
    .eq('alumno_externo_id', externoId)
    .eq('gimnasio_id', gimnasioId)
    .gte('fecha_ocurrencia', hoy)

  revalidatePath('/admin/alumnos')
  return { ok: true }
}

export async function desarchivarAlumnoExterno(externoId: string): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()
  const { error } = await adminSupabase
    .from('alumnos_externos')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ archivado: false } as any)
    .eq('id', externoId)
    .eq('gimnasio_id', gimnasioId)
  if (error) return { error: 'Error al desarchivar el alumno.' }
  revalidatePath('/admin/alumnos')
  return { ok: true }
}

export async function eliminarAlumnoExterno(externoId: string): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()

  // Eliminar todas sus reservas antes de borrar el alumno
  await (adminSupabase as any)
    .from('clases_reservas_externas')
    .delete()
    .eq('alumno_externo_id', externoId)
    .eq('gimnasio_id', gimnasioId)

  const { error } = await adminSupabase
    .from('alumnos_externos')
    .delete()
    .eq('id', externoId)
    .eq('gimnasio_id', gimnasioId)
  if (error) return { error: 'Error al eliminar el alumno.' }
  revalidatePath('/admin/alumnos')
  return { ok: true }
}

export async function agregarAlumnoExterno(data: {
  nombre_completo: string
  whatsapp?: string
  email?: string
}): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()

  const nombre = data.nombre_completo.trim()
  if (!nombre) return { error: 'El nombre es obligatorio.' }

  const { error } = await adminSupabase
    .from('alumnos_externos')
    .insert({
      gimnasio_id: gimnasioId,
      nombre_completo: nombre,
      whatsapp: data.whatsapp?.trim() || null,
      email: data.email?.trim() || null,
    })

  if (error) return { error: 'Error al agregar el alumno.' }

  revalidatePath('/admin/alumnos')
  return { ok: true }
}
