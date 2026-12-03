'use client'

import { useState, useTransition } from 'react'
import { crearGasto, eliminarGasto } from './actions'

type Gasto = {
  id: string
  monto: number
  descripcion: string
  fecha: string
}

export default function GastosTab({
  gastos,
  totalIngresos,
  primerDiaMes,
}: {
  gastos: Gasto[]
  totalIngresos: number
  primerDiaMes: string
}) {
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const [monto, setMonto] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [fecha, setFecha] = useState(hoy)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const totalGastos = gastos.reduce((s, g) => s + g.monto, 0)
  const balance = totalIngresos - totalGastos

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const montoNum = parseInt(monto.replace(/\D/g, ''), 10)
    if (!montoNum || montoNum <= 0) { setError('Ingresá un monto válido.'); return }
    if (!descripcion.trim()) { setError('La descripción es obligatoria.'); return }
    setError(null)
    startTransition(async () => {
      const res = await crearGasto({ monto: montoNum, descripcion, fecha })
      if ('error' in res) { setError(res.error); return }
      setMonto('')
      setDescripcion('')
      setFecha(hoy)
    })
  }

  function handleEliminar(id: string) {
    startTransition(async () => {
      await eliminarGasto(id)
    })
  }

  const mesLabel = new Date(primerDiaMes + 'T00:00:00').toLocaleDateString('es-AR', {
    month: 'long', year: 'numeric',
  })

  return (
    <div className="space-y-5">
      {/* Resumen balance */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl shadow-sm px-4 py-4 border-t-[3px] border-emerald-300/70">
          <p className="text-[10px] font-body font-semibold tracking-widest text-navy/40 uppercase mb-2">Ingresos</p>
          <p className="text-xl font-heading font-extrabold text-emerald-600 leading-none">
            ${totalIngresos.toLocaleString('es-AR')}
          </p>
        </div>
        <div className="bg-white rounded-2xl shadow-sm px-4 py-4 border-t-[3px] border-red-300/70">
          <p className="text-[10px] font-body font-semibold tracking-widest text-navy/40 uppercase mb-2">Egresos</p>
          <p className="text-xl font-heading font-extrabold text-red-500 leading-none">
            ${totalGastos.toLocaleString('es-AR')}
          </p>
        </div>
        <div className={`bg-white rounded-2xl shadow-sm px-4 py-4 border-t-[3px] ${balance >= 0 ? 'border-sky-300/70' : 'border-orange/60'}`}>
          <p className="text-[10px] font-body font-semibold tracking-widest text-navy/40 uppercase mb-2">Balance</p>
          <p className={`text-xl font-heading font-extrabold leading-none ${balance >= 0 ? 'text-sky-600' : 'text-orange'}`}>
            {balance >= 0 ? '+' : ''}{balance.toLocaleString('es-AR')}
          </p>
        </div>
      </div>

      {/* Formulario nuevo gasto */}
      <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
        <p className="text-xs font-body font-semibold tracking-widest text-navy/40 uppercase mb-4">
          Registrar egreso
        </p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-body font-medium text-navy/60 mb-1">Monto ($)</label>
              <input
                type="number"
                min="1"
                placeholder="Ej: 5000"
                value={monto}
                onChange={(e) => setMonto(e.target.value)}
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-body text-navy focus:outline-none focus:border-navy/40"
              />
            </div>
            <div>
              <label className="block text-xs font-body font-medium text-navy/60 mb-1">Fecha</label>
              <input
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-body text-navy focus:outline-none focus:border-navy/40"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-body font-medium text-navy/60 mb-1">Descripción</label>
            <input
              type="text"
              placeholder="Ej: 2 focos de luz para el baño"
              value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-body text-navy focus:outline-none focus:border-navy/40"
            />
          </div>
          {error && <p className="text-xs text-red-500 font-body">{error}</p>}
          <button
            type="submit"
            disabled={isPending}
            className="w-full bg-navy text-white rounded-xl py-2.5 text-sm font-body font-semibold disabled:opacity-50"
          >
            {isPending ? 'Guardando…' : 'Registrar egreso'}
          </button>
        </form>
      </div>

      {/* Historial gastos del mes */}
      <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
        <p className="text-xs font-body font-semibold tracking-widest text-navy/40 uppercase mb-4 capitalize">
          {mesLabel}
        </p>
        {gastos.length === 0 ? (
          <p className="text-sm text-navy/40 font-body">Sin egresos registrados este mes.</p>
        ) : (
          <ul className="space-y-2">
            {gastos.map((g) => (
              <li key={g.id} className="flex items-start justify-between gap-2 py-2 border-b border-gray-50 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-body font-medium text-navy">{g.descripcion}</p>
                  <p className="text-xs text-navy/40 font-body tabular-nums">
                    {new Date(g.fecha + 'T00:00:00').toLocaleDateString('es-AR', {
                      day: '2-digit', month: '2-digit',
                    })}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <p className="text-base font-heading font-bold text-red-500">
                    -${g.monto.toLocaleString('es-AR')}
                  </p>
                  <button
                    onClick={() => handleEliminar(g.id)}
                    disabled={isPending}
                    title="Eliminar"
                    className="flex items-center justify-center w-6 h-6 rounded-full bg-red-50 hover:bg-red-100 text-red-400 hover:text-red-600 transition-colors disabled:opacity-40"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3 h-3">
                      <path fillRule="evenodd" d="M16.5 4.478v.227a48.816 48.816 0 013.878.512.75.75 0 11-.256 1.478l-.209-.035-1.005 13.07a3 3 0 01-2.991 2.77H8.084a3 3 0 01-2.991-2.77L4.087 6.66l-.209.035a.75.75 0 01-.256-1.478A48.567 48.567 0 017.5 4.705v-.227c0-1.564 1.213-2.9 2.816-2.951a52.662 52.662 0 013.369 0c1.603.051 2.815 1.387 2.815 2.951zm-6.136-1.452a51.196 51.196 0 013.273 0C14.39 3.05 15 3.684 15 4.478v.113a49.488 49.488 0 00-6 0v-.113c0-.794.609-1.428 1.364-1.452zm-.355 5.945a.75.75 0 10-1.5.058l.347 9a.75.75 0 101.499-.058l-.346-9zm5.48.058a.75.75 0 10-1.498-.058l-.347 9a.75.75 0 001.5.058l.345-9z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
