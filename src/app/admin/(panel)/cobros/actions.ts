'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminSession } from '@/lib/admin-auth'
import { revalidatePath } from 'next/cache'

export async function registrarCobro(params: {
  alumnoId: string
  monto: number
  fecha: string
  metodo: string
  notas?: string
  nuevaFechaVencimiento?: string
}): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId } = await getAdminSession()
  const adminSupabase = createAdminClient()

  const { alumnoId, monto, fecha, metodo, notas, nuevaFechaVencimiento } = params

  const { data: alumno } = await adminSupabase
    .from('alumnos')
    .select('id')
    .eq('id', alumnoId)
    .eq('gimnasio_id', gimnasioId)
    .single()

  if (!alumno) return { error: 'Alumno no encontrado.' }

  const { error } = await adminSupabase
    .from('cobros')
    .insert({ alumno_id: alumnoId, gimnasio_id: gimnasioId, monto, fecha, metodo, notas: notas || null })

  if (error) return { error: 'Error al registrar el cobro.' }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await adminSupabase
    .from('alumnos')
    .update({
      ...(nuevaFechaVencimiento ? { fecha_vencimiento: nuevaFechaVencimiento } : {}),
      archivado: false,
    } as any)
    .eq('id', alumnoId)
    .eq('gimnasio_id', gimnasioId)

  revalidatePath(`/admin/alumnos/${alumnoId}`)
  revalidatePath('/admin/cobros')
  return { ok: true }
}

export async function crearGasto(params: {
  monto: number
  descripcion: string
  fecha: string
}): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId, rol } = await getAdminSession()
  if (rol !== 'owner') return { error: 'Sin permisos.' }
  const adminSupabase = createAdminClient()

  const { monto, descripcion, fecha } = params
  if (!descripcion.trim()) return { error: 'La descripción es obligatoria.' }
  if (monto <= 0) return { error: 'El monto debe ser mayor a 0.' }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (adminSupabase as any)
    .from('gastos')
    .insert({ gimnasio_id: gimnasioId, monto, descripcion: descripcion.trim(), fecha })

  if (error) return { error: 'Error al registrar el gasto.' }
  revalidatePath('/admin/cobros')
  return { ok: true }
}

export async function eliminarGasto(
  id: string
): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId, rol } = await getAdminSession()
  if (rol !== 'owner') return { error: 'Sin permisos.' }
  const adminSupabase = createAdminClient()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (adminSupabase as any)
    .from('gastos')
    .delete()
    .eq('id', id)
    .eq('gimnasio_id', gimnasioId)

  if (error) return { error: 'Error al eliminar el gasto.' }
  revalidatePath('/admin/cobros')
  return { ok: true }
}

export async function anularCobro(
  id: string,
  motivo: string
): Promise<{ ok: true } | { error: string }> {
  const { gimnasioId, userId, rol } = await getAdminSession()
  if (rol !== 'owner') return { error: 'Sin permisos.' }
  const adminSupabase = createAdminClient()

  const { data: cobro } = await adminSupabase
    .from('cobros')
    .select('id, estado, alumno_id')
    .eq('id', id)
    .eq('gimnasio_id', gimnasioId)
    .single()

  if (!cobro) return { error: 'Cobro no encontrado.' }
  if (cobro.estado === 'anulado') return { error: 'Este cobro ya está anulado.' }

  const { error } = await adminSupabase
    .from('cobros')
    .update({
      estado: 'anulado',
      motivo_anulacion: motivo.trim() || null,
      anulado_por: userId,
      anulado_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('gimnasio_id', gimnasioId)

  if (error) return { error: 'Error al anular el cobro.' }

  revalidatePath(`/admin/alumnos/${cobro.alumno_id}`)
  revalidatePath('/admin/cobros')
  return { ok: true }
}
