import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminSession } from '@/lib/admin-auth'

const METODO_LABELS: Record<string, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  otro: 'Otro',
}

function csvCell(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '""'
  const s = String(val).replace(/"/g, '""')
  return `"${s}"`
}

function detectConcepto(notas: string | null): string {
  if (!notas) return 'Cuota'
  const lower = notas.toLowerCase()
  if (lower.includes('nscripci')) return 'Inscripción'
  return 'Cuota'
}

export async function GET(request: NextRequest) {
  try {
    const { gimnasioId, rol } = await getAdminSession()
    if (rol !== 'owner') return new NextResponse('Forbidden', { status: 403 })

    const { searchParams } = new URL(request.url)
    const desde = searchParams.get('desde')
    const hasta = searchParams.get('hasta')

    if (!desde || !hasta || !/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
      return new NextResponse('Parámetros inválidos', { status: 400 })
    }

    const adminSupabase = createAdminClient()

    const [{ data: cobros }, { data: cobrosExt }, { data: alumnos }] = await Promise.all([
      adminSupabase
        .from('cobros')
        .select('id, alumno_id, monto, fecha, metodo, notas, estado')
        .eq('gimnasio_id', gimnasioId)
        .gte('fecha', desde)
        .lte('fecha', hasta)
        .order('fecha', { ascending: true }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (adminSupabase as any)
        .from('cobros_externos')
        .select('id, monto, fecha, metodo, notas, alumnos_externos(nombre_completo)')
        .eq('gimnasio_id', gimnasioId)
        .gte('fecha', desde)
        .lte('fecha', hasta)
        .order('fecha', { ascending: true }),
      adminSupabase
        .from('alumnos')
        .select('id, nombre_completo')
        .eq('gimnasio_id', gimnasioId),
    ])

    const nombreMap = new Map((alumnos ?? []).map((a) => [a.id, a.nombre_completo]))

    const rows: string[] = [
      'Fecha,Alumno,Concepto,Importe,Medio de pago,Observaciones,Anulado',
    ]

    for (const c of cobros ?? []) {
      const nombre = nombreMap.get(c.alumno_id) ?? ''
      const fecha = new Date(c.fecha + 'T00:00:00').toLocaleDateString('es-AR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
      })
      rows.push([
        csvCell(fecha),
        csvCell(nombre),
        csvCell(detectConcepto(c.notas)),
        c.monto,
        csvCell(METODO_LABELS[c.metodo] ?? c.metodo),
        csvCell(c.notas),
        csvCell(c.estado === 'anulado' ? 'Sí' : 'No'),
      ].join(','))
    }

    for (const c of (cobrosExt ?? []) as Array<{
      id: string; monto: number; fecha: string; metodo: string; notas: string | null
      alumnos_externos: { nombre_completo: string } | null
    }>) {
      const nombre = c.alumnos_externos?.nombre_completo ?? ''
      const fecha = new Date(c.fecha + 'T00:00:00').toLocaleDateString('es-AR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
      })
      rows.push([
        csvCell(fecha),
        csvCell(nombre),
        csvCell(detectConcepto(c.notas)),
        c.monto,
        csvCell(METODO_LABELS[c.metodo] ?? c.metodo),
        csvCell(c.notas),
        csvCell('No'),
      ].join(','))
    }

    const csv = '﻿' + rows.join('\r\n') // BOM para Excel
    const filename = `cobros_${desde}_${hasta}.csv`

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch {
    return new NextResponse('Error interno', { status: 500 })
  }
}
