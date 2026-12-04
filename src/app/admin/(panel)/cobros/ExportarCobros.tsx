'use client'

import { useState } from 'react'

export default function ExportarCobros() {
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')

  function handleDescargar() {
    if (!desde || !hasta) return
    window.location.href = `/api/admin/cobros-export?desde=${desde}&hasta=${hasta}`
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm px-6 py-5">
      <p className="text-xs font-body font-semibold tracking-widest text-navy/40 uppercase mb-4">
        Exportar cobros
      </p>
      <div className="flex gap-3 items-end flex-wrap">
        <div className="flex-1 min-w-[130px]">
          <label className="block text-xs font-body text-navy/50 mb-1.5">Desde</label>
          <input
            type="date"
            value={desde}
            onChange={(e) => setDesde(e.target.value)}
            className="w-full border border-navy/15 rounded-xl px-3 py-2 text-sm font-body text-navy bg-white focus:outline-none focus:ring-2 focus:ring-orange/30"
          />
        </div>
        <div className="flex-1 min-w-[130px]">
          <label className="block text-xs font-body text-navy/50 mb-1.5">Hasta</label>
          <input
            type="date"
            value={hasta}
            onChange={(e) => setHasta(e.target.value)}
            className="w-full border border-navy/15 rounded-xl px-3 py-2 text-sm font-body text-navy bg-white focus:outline-none focus:ring-2 focus:ring-orange/30"
          />
        </div>
        <button
          onClick={handleDescargar}
          disabled={!desde || !hasta}
          className="flex items-center gap-2 px-4 py-2.5 bg-navy text-white text-sm font-body font-semibold rounded-xl disabled:opacity-40 disabled:cursor-not-allowed hover:bg-navy/90 active:scale-[0.98] transition-all"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
            <path d="M10.75 2.75a.75.75 0 00-1.5 0v8.614L6.295 8.235a.75.75 0 10-1.09 1.03l4.25 4.5a.75.75 0 001.09 0l4.25-4.5a.75.75 0 00-1.09-1.03l-2.955 3.129V2.75z" />
            <path d="M3.5 12.75a.75.75 0 00-1.5 0v2.5A2.75 2.75 0 004.75 18h10.5A2.75 2.75 0 0018 15.25v-2.5a.75.75 0 00-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5z" />
          </svg>
          Descargar CSV
        </button>
      </div>
      <p className="text-[11px] font-body text-navy/30 mt-3">
        Incluye cobros registrados y cobros importados del período seleccionado.
      </p>
    </div>
  )
}
