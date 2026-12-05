'use client'

import { useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import type { ResultadoMatch, ResultadoMatchCobro, ExcelParseado, MappingImport, PersonaCatalogo, TipoImport, FormatoFecha } from '@/services/importar'

type Step = 'tipo' | 'subida' | 'mapeando' | 'revision' | 'importando' | 'listo'

type DecisionManual = { tipo: 'manual'; alumnoId?: string; alumnoExternoId?: string; nombre: string }
type Decision = 'aceptar' | 'nuevo' | DecisionManual

interface Resumen {
  asistenciasImportadas: number
  cobrosImportados: number
  alumnosCreados: number
  aliasGuardados: number
  duplicadosOmitidos: number
}

export default function ImportarExcel({ tipoInicial }: { tipoInicial?: TipoImport }) {
  const router = useRouter()
  const [tipo, setTipo] = useState<TipoImport | null>(tipoInicial ?? null)
  const [step, setStep] = useState<Step>(tipoInicial ? 'subida' : 'tipo')

  const [files, setFiles] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [parsed, setParsed] = useState<ExcelParseado | null>(null)

  const [matches, setMatches] = useState<ResultadoMatch[]>([])
  const [matchesCobros, setMatchesCobros] = useState<ResultadoMatchCobro[]>([])
  const [catalogo, setCatalogo] = useState<PersonaCatalogo[]>([])
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})

  const [resumen, setResumen] = useState<Resumen | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [configCargada, setConfigCargada] = useState(false)

  // Mapping
  const [hoja, setHoja] = useState('')
  const [formato, setFormato] = useState<'filas' | 'matriz'>('filas')
  const [columnaNombre, setColumnaNombre] = useState('')
  const [columnaApellido, setColumnaApellido] = useState('')
  const [dosColumnas, setDosColumnas] = useState(false)
  const [columnaFecha, setColumnaFecha] = useState('')
  const [columnaMonto, setColumnaMonto] = useState('')
  const [columnaMetodo, setColumnaMetodo] = useState('')
  const [columnaNotas, setColumnaNotas] = useState('')
  const [formatoFecha, setFormatoFecha] = useState<FormatoFecha>('auto')
  const [anioMatriz, setAnioMatriz] = useState<number>(new Date().getFullYear())

  const fileInputRef = useRef<HTMLInputElement>(null)

  function setDecision(key: string, d: Decision) {
    setDecisions(prev => ({ ...prev, [key]: d }))
  }

  // ─── Parsear ────────────────────────────────────────────────────────────────

  async function parsear() {
    if (!files.length || !tipo) return
    setLoading(true); setError(null)
    try {
      // Pre-read the file content — catches iOS iCloud / access errors early
      let fileBuffer: ArrayBuffer
      try {
        fileBuffer = await files[0].arrayBuffer()
      } catch {
        throw new Error('No se pudo leer el archivo. Si está en iCloud, descargalo al dispositivo primero.')
      }
      const fd = new FormData()
      fd.append('file', new Blob([fileBuffer], { type: files[0].type || 'application/octet-stream' }), files[0].name)
      const res = await fetch('/api/admin/import/parsear', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Error al leer el archivo')
      setParsed(data)

      const saved = loadSavedMapping(tipo)
      const hojaGuardada = saved?.hoja && data.hojas.includes(saved.hoja) ? saved.hoja : data.hojas[0] ?? ''
      setHoja(hojaGuardada)
      const cols: string[] = data.columnas[hojaGuardada] ?? []

      if (saved) {
        if (saved.formato) setFormato(saved.formato)
        setColumnaNombre(cols.includes(saved.columnaNombre) ? saved.columnaNombre : cols[0] ?? '')
        setDosColumnas(saved.dosColumnas ?? false)
        setColumnaApellido(saved.dosColumnas && cols.includes(saved.columnaApellido) ? saved.columnaApellido : '')
        setColumnaFecha(cols.includes(saved.columnaFecha) ? saved.columnaFecha : cols[1] ?? '')
        setColumnaMonto(cols.includes(saved.columnaMonto) ? saved.columnaMonto : cols[2] ?? '')
        setColumnaMetodo(cols.includes(saved.columnaMetodo) ? saved.columnaMetodo : '')
        setColumnaNotas(cols.includes(saved.columnaNotas) ? saved.columnaNotas : '')
        setFormatoFecha(saved.formatoFecha ?? (saved.swapDiasMes ? 'ydm' : 'auto'))
        if (saved.anioMatriz) setAnioMatriz(saved.anioMatriz)
        setConfigCargada(true)
      } else {
        setColumnaNombre(cols[0] ?? '')
        setColumnaFecha(cols[1] ?? '')
        setColumnaMonto(cols[2] ?? '')
        setConfigCargada(false)
      }

      setStep('mapeando')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Error inesperado')
    } finally { setLoading(false) }
  }

  // ─── Analizar ───────────────────────────────────────────────────────────────

  async function analizar() {
    if (!files.length || !hoja || !columnaNombre || !tipo) return
    if (dosColumnas && !columnaApellido) return
    setLoading(true); setError(null)
    try {
      saveMapping(tipo, { hoja, formato, columnaNombre, columnaApellido, dosColumnas, columnaFecha, columnaMonto, columnaMetodo, columnaNotas, formatoFecha, anioMatriz })
      const esCobrosMatriz = tipo === 'cobros' && formato === 'matriz'
      const mapping: MappingImport = {
        tipo,
        formato,
        hoja,
        columnaNombre,
        ...(dosColumnas && columnaApellido ? { columnaApellido } : {}),
        ...(tipo === 'asistencias' && formato === 'filas' && columnaFecha ? { columnaFecha } : {}),
        ...(tipo === 'cobros' && !esCobrosMatriz ? {
          columnaFecha: columnaFecha || undefined,
          columnaMonto: columnaMonto || undefined,
          columnaMetodo: columnaMetodo || undefined,
          columnaNotas: columnaNotas || undefined,
        } : {}),
        ...(formatoFecha !== 'auto' && !esCobrosMatriz ? { formatoFecha } : {}),
        ...(esCobrosMatriz ? { anioMatriz } : {}),
      }

      const resultados = await Promise.all(
        files.map(async (f) => {
          let buf: ArrayBuffer
          try { buf = await f.arrayBuffer() }
          catch { throw new Error(`No se pudo leer "${f.name}". Si está en iCloud, descargalo primero.`) }
          const fd = new FormData()
          fd.append('file', new Blob([buf], { type: f.type || 'application/octet-stream' }), f.name)
          fd.append('mapping', JSON.stringify(mapping))
          const res = await fetch('/api/admin/import/analizar', { method: 'POST', body: fd })
          const data = await res.json()
          if (!res.ok) throw new Error(data.error ?? `Error al analizar "${f.name}"`)
          return data
        })
      )

      setCatalogo(resultados[0].catalogo ?? [])
      const init: Record<string, Decision> = {}

      if (tipo === 'cobros') {
        const allMatches: ResultadoMatchCobro[] = resultados.flatMap(r => r.matches)
        setMatchesCobros(allMatches)
        for (const m of allMatches) {
          if (m.tipo === 'sugerido') init[m.nombreNormalizado] = 'aceptar'
          if (m.tipo === 'nuevo') init[m.nombreNormalizado] = 'nuevo'
        }
      } else {
        const allMatches: ResultadoMatch[] = resultados.flatMap(r => r.matches)
        const merged = mergearAsistencias(allMatches)
        setMatches(merged)
        for (const m of merged) {
          if (m.tipo === 'sugerido') init[m.nombreNormalizado] = 'aceptar'
          if (m.tipo === 'nuevo') init[m.nombreNormalizado] = 'nuevo'
        }
      }
      setDecisions(init)
      setStep('revision')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Error inesperado')
    } finally { setLoading(false) }
  }

  // ─── Ejecutar ───────────────────────────────────────────────────────────────

  async function ejecutar() {
    if (!tipo) return
    setStep('importando'); setError(null)
    try {
      const aliasNuevos: { alias: string; alumnoExternoId: string }[] = []

      const buildConfirmadosNuevos = <T extends { nombreNormalizado: string; tipo: string; alumnoExternoId?: string; nombre: string }>(
        all: T[]
      ) => {
        const confirmados: T[] = []
        const nuevos: T[] = []

        for (const m of all) {
          if (m.tipo === 'confirmado') { confirmados.push(m); continue }
          const d = decisions[m.nombreNormalizado]

          if (typeof d === 'object' && d.tipo === 'manual') {
            const patched = { ...m, alumnoId: d.alumnoId, alumnoExternoId: d.alumnoExternoId }
            confirmados.push(patched as T)
            if (d.alumnoExternoId) aliasNuevos.push({ alias: m.nombre, alumnoExternoId: d.alumnoExternoId })
          } else if (d === 'aceptar' && m.tipo === 'sugerido') {
            confirmados.push(m)
            if (m.alumnoExternoId) aliasNuevos.push({ alias: m.nombre, alumnoExternoId: m.alumnoExternoId })
          } else {
            nuevos.push(m)
          }
        }
        return { confirmados, nuevos }
      }

      const payload =
        tipo === 'cobros'
          ? { tipo, ...buildConfirmadosNuevos(matchesCobros), aliasNuevos }
          : { tipo, ...buildConfirmadosNuevos(matches), aliasNuevos }

      const res = await fetch('/api/admin/import/ejecutar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Error al importar')
      setResumen(data)
      setStep('listo')
      router.refresh()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Error inesperado')
      setStep('revision')
    }
  }

  // ─── Reset ──────────────────────────────────────────────────────────────────

  function reset() {
    setTipo(tipoInicial ?? null)
    setStep(tipoInicial ? 'subida' : 'tipo')
    setFiles([]); setParsed(null)
    setMatches([]); setMatchesCobros([])
    setCatalogo([]); setDecisions({})
    setResumen(null); setError(null); setConfigCargada(false)
    setHoja(''); setFormato('filas')
    setColumnaNombre(''); setColumnaApellido(''); setDosColumnas(false); setColumnaFecha('')
    setColumnaMonto(''); setColumnaMetodo(''); setColumnaNotas(''); setFormatoFecha('auto')
    setAnioMatriz(new Date().getFullYear())
  }

  // ─── Datos derivados ────────────────────────────────────────────────────────

  const currentMatches = tipo === 'cobros' ? matchesCobros : matches
  const confirmados = currentMatches.filter(m => m.tipo === 'confirmado')
  const sugeridos = currentMatches.filter(m => m.tipo === 'sugerido')
  const nuevosBase = currentMatches.filter(m => m.tipo === 'nuevo')

  // Uniquify sugeridos/nuevos by nombreNormalizado for decision UI
  const sugeridosUniq = sugeridos.filter((m, i, arr) => arr.findIndex(x => x.nombreNormalizado === m.nombreNormalizado) === i)
  const nuevosUniq = nuevosBase.filter((m, i, arr) => arr.findIndex(x => x.nombreNormalizado === m.nombreNormalizado) === i)

  // Count effective nuevos (after decisions)
  const nuevosCount = currentMatches.filter(m => {
    const d = decisions[m.nombreNormalizado]
    return d === 'nuevo' || (m.tipo === 'nuevo' && typeof d !== 'object')
  }).length

  const cols = parsed?.columnas[hoja] ?? []

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-2xl font-heading font-extrabold text-navy">Centro de Importación</h2>
        <p className="text-sm text-navy/50 font-body mt-1">
          Importá asistencias, cobros y más desde un Excel.
        </p>
      </div>

      <StepBar step={step} tipoFijo={!!tipoInicial} />

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 font-body">
          {error}
        </div>
      )}

      {/* ── Paso 0: Elegir tipo ── */}
      {step === 'tipo' && (
        <div className="grid grid-cols-2 gap-4">
          {[
            { id: 'asistencias' as const, label: 'Asistencias', desc: 'Registrar presencias desde planillas', icon: '📋' },
            { id: 'cobros' as const, label: 'Cobros', desc: 'Importar pagos y membresías', icon: '💰' },
          ].map(opt => (
            <button
              key={opt.id}
              onClick={() => { setTipo(opt.id); setStep('subida') }}
              className="bg-white rounded-2xl shadow-sm p-6 text-left border-2 border-transparent hover:border-orange transition-colors group"
            >
              <p className="text-3xl mb-3">{opt.icon}</p>
              <p className="font-heading font-extrabold text-navy text-base group-hover:text-orange transition-colors">{opt.label}</p>
              <p className="text-sm font-body text-navy/50 mt-1">{opt.desc}</p>
            </button>
          ))}
        </div>
      )}

      {/* ── Paso 1: Subida ── */}
      {step === 'subida' && (
        <div className="bg-white rounded-2xl shadow-sm p-6 space-y-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault(); setDragging(false)
              const arr = Array.from(e.dataTransfer.files).filter(f => /\.(xlsx|xls|csv)$/i.test(f.name)).slice(0, 5)
              if (arr.length) setFiles(arr)
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors
              ${dragging ? 'border-orange bg-orange/5' : 'border-navy/20 hover:border-orange/50'}`}
          >
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" multiple className="hidden"
              onChange={e => {
                const arr = Array.from(e.target.files ?? []).slice(0, 5)
                if (arr.length) setFiles(arr)
              }} />
            <p className="text-3xl mb-3">📊</p>
            {files.length > 0 ? (
              <div className="space-y-1">
                {files.map((f, i) => (
                  <p key={i} className="font-body text-sm text-navy font-medium">{f.name} <span className="text-navy/40">({(f.size / 1024).toFixed(0)} KB)</span></p>
                ))}
                {files.length > 1 && (
                  <p className="text-xs text-orange font-body font-semibold mt-2">{files.length} archivos seleccionados · mismo mapeo para todos</p>
                )}
              </div>
            ) : (
              <div>
                <p className="font-heading font-bold text-navy">Arrastrá tus archivos acá</p>
                <p className="text-sm text-navy/50 font-body mt-1">o hacé click para seleccionarlos (máximo 5)</p>
                <p className="text-xs text-navy/30 font-body mt-2">.xlsx · .xls · .csv</p>
              </div>
            )}
          </div>
          <div className="flex gap-3">
            {!tipoInicial && (
              <button onClick={() => setStep('tipo')}
                className="px-5 py-3 rounded-xl border border-navy/20 text-navy font-heading font-bold text-sm hover:bg-navy/5 transition-colors">
                ← Atrás
              </button>
            )}
            <button onClick={parsear} disabled={!files.length || loading}
              className="flex-1 py-3 rounded-xl bg-orange text-white font-heading font-bold text-sm disabled:opacity-40 transition-opacity">
              {loading ? 'Leyendo…' : 'Continuar →'}
            </button>
          </div>
        </div>
      )}

      {/* ── Paso 2: Mapeo ── */}
      {step === 'mapeando' && parsed && (
        <div className="bg-white rounded-2xl shadow-sm p-6 space-y-5">
          {configCargada && (
            <div className="flex items-center justify-between bg-green-50 border border-green-200 rounded-xl px-4 py-2.5">
              <p className="text-xs font-body text-green-700">✓ Configuración anterior cargada</p>
              <button
                onClick={() => {
                  const cols: string[] = parsed.columnas[hoja] ?? []
                  setFormato('filas'); setColumnaNombre(cols[0] ?? ''); setColumnaApellido('')
                  setDosColumnas(false); setColumnaFecha(cols[1] ?? ''); setColumnaMonto(cols[2] ?? '')
                  setColumnaMetodo(''); setColumnaNotas(''); setConfigCargada(false)
                }}
                className="text-xs font-body text-green-600 hover:text-green-800 underline"
              >
                Restablecer
              </button>
            </div>
          )}
          {parsed.hojas.length > 1 && (
            <div>
              <label className="block text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">Hoja</label>
              <div className="flex gap-2 flex-wrap">
                {parsed.hojas.map(h => (
                  <button key={h} onClick={() => {
                    setHoja(h)
                    const c = parsed.columnas[h] ?? []
                    setColumnaNombre(c[0] ?? ''); setColumnaFecha(c[1] ?? ''); setColumnaMonto(c[2] ?? '')
                  }}
                    className={`px-4 py-2 rounded-lg text-sm font-body font-semibold transition-colors
                      ${hoja === h ? 'bg-orange text-white' : 'bg-navy/5 text-navy/70 hover:bg-navy/10'}`}>
                    {h}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(tipo === 'asistencias' || tipo === 'cobros') && (
            <div>
              <label className="block text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">Formato</label>
              <div className="grid grid-cols-2 gap-3">
                {(['filas', 'matriz'] as const).map(f => (
                  <button key={f} onClick={() => setFormato(f)}
                    className={`p-3 rounded-xl border text-left transition-colors
                      ${formato === f ? 'border-orange bg-orange/5' : 'border-navy/15 hover:border-navy/30'}`}>
                    <p className={`text-sm font-heading font-bold ${formato === f ? 'text-orange' : 'text-navy'}`}>
                      {f === 'filas' ? 'Por filas' : tipo === 'cobros' ? 'Matriz mensual' : 'Matriz'}
                    </p>
                    <p className="text-xs font-body text-navy/50 mt-0.5">
                      {f === 'filas'
                        ? (tipo === 'cobros' ? 'Un cobro por fila' : 'Una asistencia por fila')
                        : (tipo === 'cobros' ? 'Alumnos en filas, meses en columnas' : 'Fechas como columnas')}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {tipo === 'cobros' && formato === 'matriz' && (
            <div>
              <label className="block text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">Año</label>
              <input
                type="number"
                value={anioMatriz}
                onChange={e => setAnioMatriz(parseInt(e.target.value) || new Date().getFullYear())}
                min={2000} max={2100}
                className="w-32 px-3 py-2.5 rounded-xl border border-navy/20 text-sm font-body text-navy bg-white focus:outline-none focus:border-orange transition-colors"
              />
              <p className="text-xs font-body text-navy/40 mt-1.5">Año al que corresponden los meses detectados en las columnas</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <ColSelect
              label={dosColumnas ? 'Columna de nombre' : 'Columna de nombre completo'}
              value={columnaNombre}
              onChange={setColumnaNombre}
              options={cols}
            />
            {dosColumnas ? (
              <ColSelect label="Columna de apellido" value={columnaApellido} onChange={setColumnaApellido} options={cols} />
            ) : (
              <div />
            )}
            <div className="col-span-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                const siguiente = !dosColumnas
                setDosColumnas(siguiente)
                setColumnaApellido('')
                if (siguiente) {
                  const colApellidoDefault = cols[1] ?? ''
                  if (columnaFecha === colApellidoDefault) {
                    setColumnaFecha(cols[2] ?? cols[1] ?? '')
                  }
                }
              }}
                className={`w-9 h-5 rounded-full transition-colors flex-shrink-0 ${dosColumnas ? 'bg-orange' : 'bg-navy/20'}`}
              >
                <span className={`block w-4 h-4 bg-white rounded-full shadow transition-transform mx-0.5 ${dosColumnas ? 'translate-x-4' : 'translate-x-0'}`} />
              </button>
              <span className="text-xs font-body text-navy/60">El nombre y apellido están en columnas separadas</span>
            </div>
            {!(tipo === 'cobros' && formato === 'matriz') && (
              <>
                <ColSelect label="Columna de fecha" value={columnaFecha} onChange={setColumnaFecha} options={cols}
                  optional={tipo === 'asistencias' && formato === 'matriz'} />
                {(columnaFecha || formato === 'matriz')
                  ? <FormatoFechaSelect value={formatoFecha} onChange={setFormatoFecha} />
                  : <div />
                }
              </>
            )}
            {tipo === 'cobros' && formato !== 'matriz' && (
              <>
                <ColSelect label="Columna de monto" value={columnaMonto} onChange={setColumnaMonto} options={cols} />
                <ColSelect label="Método de pago" value={columnaMetodo} onChange={setColumnaMetodo} options={cols} optional />
                <ColSelect label="Notas" value={columnaNotas} onChange={setColumnaNotas} options={cols} optional />
              </>
            )}
            {tipo === 'cobros' && formato === 'matriz' && (
              <div className="col-span-2 bg-navy/5 rounded-xl px-4 py-3 text-xs font-body text-navy/60">
                Las columnas con nombres de meses (Enero, Feb, Mar…) se detectan automáticamente. Cada celda con un valor numérico se importa como un cobro.
              </div>
            )}
          </div>

          {parsed.preview[hoja]?.length > 0 && (
            <div>
              <p className="text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">Vista previa</p>
              <div className="overflow-x-auto rounded-xl border border-navy/10">
                <table className="w-full text-xs font-body">
                  <thead className="bg-navy/5">
                    <tr>{(parsed.preview[hoja][0] as unknown[]).map((h, i) =>
                      <th key={i} className="px-3 py-2 text-left font-semibold text-navy/60 whitespace-nowrap">{String(h)}</th>
                    )}</tr>
                  </thead>
                  <tbody>
                    {parsed.preview[hoja].slice(1, 5).map((row, ri) =>
                      <tr key={ri} className="border-t border-navy/5">
                        {(row as unknown[]).map((cell, ci) =>
                          <td key={ci} className="px-3 py-2 text-navy/70 whitespace-nowrap">{String(cell)}</td>
                        )}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button onClick={() => setStep('subida')}
              className="px-5 py-3 rounded-xl border border-navy/20 text-navy font-heading font-bold text-sm hover:bg-navy/5 transition-colors">
              ← Atrás
            </button>
            <button onClick={analizar} disabled={!columnaNombre || loading || (dosColumnas && !columnaApellido)}
              className="flex-1 py-3 rounded-xl bg-orange text-white font-heading font-bold text-sm disabled:opacity-40 transition-opacity">
              {loading ? `Analizando${files.length > 1 ? ` ${files.length} archivos` : ''}…` : `Analizar${files.length > 1 ? ` (${files.length} archivos)` : ''} →`}
            </button>
          </div>
        </div>
      )}

      {/* ── Paso 3: Revisión ── */}
      {step === 'revision' && (
        <div className="space-y-4">
          {tipo === 'asistencias' && currentMatches.length > 0 &&
            currentMatches.every(m => 'fechas' in m && (m as ResultadoMatch).fechas.length === 0) && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm font-body text-amber-800">
              <strong>Sin fechas detectadas.</strong> Revisá que la columna de fecha esté correctamente seleccionada y que el formato sea DD/MM/AAAA, AAAA-MM-DD o similar. Si importás igual, se registrarán los alumnos pero sin asistencias.
            </div>
          )}
          {confirmados.length > 0 && (
            <Section color="green" icon="✓"
              title={`${confirmados.length} confirmado${confirmados.length !== 1 ? 's' : ''}`}
              subtitle="Reconocidos automáticamente">
              <ul className="divide-y divide-navy/5">
                {confirmados.map((m, i) => (
                  <li key={i} className="flex items-center justify-between py-2.5">
                    <span className="text-sm font-body text-navy">{m.nombre}</span>
                    <div className="flex items-center gap-3">
                      {m.nombreEnSistema && m.nombreEnSistema !== m.nombre && (
                        <span className="text-xs font-body text-navy/40">→ {m.nombreEnSistema}</span>
                      )}
                      {'fechas' in m
                        ? <FechasChip fechas={(m as ResultadoMatch).fechas} />
                        : <span className="text-xs font-body text-navy/40 tabular-nums">${(m as ResultadoMatchCobro).monto?.toFixed(2) ?? '—'}</span>
                      }
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {sugeridosUniq.length > 0 && (
            <Section color="orange" icon="?"
              title={`${sugeridosUniq.length} nombre${sugeridosUniq.length !== 1 ? 's' : ''} similar${sugeridosUniq.length !== 1 ? 'es' : ''}`}
              subtitle="El sistema encontró una persona parecida — confirmá si es la misma">
              <ul className="divide-y divide-navy/5">
                {sugeridosUniq.map((m) => {
                  const d = decisions[m.nombreNormalizado] ?? 'aceptar'
                  return (
                    <li key={m.nombreNormalizado} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-body text-navy font-semibold">{m.nombre}</p>
                          {m.nombreEnSistema && (
                            <p className="text-xs font-body text-navy/50 mt-0.5">
                              → {m.nombreEnSistema}
                              {m.similitud && <span className="ml-1.5 text-orange font-semibold">{m.similitud}% similitud</span>}
                            </p>
                          )}
                          {'fechas' in m
                            ? <div className="mt-0.5"><FechasChip fechas={(m as ResultadoMatch).fechas} /></div>
                            : <p className="text-xs text-navy/40 font-body">${(m as ResultadoMatchCobro).monto?.toFixed(2) ?? '—'}</p>
                          }
                        </div>
                        <div className="flex gap-2 flex-shrink-0 flex-wrap justify-end">
                          <button onClick={() => setDecision(m.nombreNormalizado, 'aceptar')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-body font-semibold transition-colors
                              ${d === 'aceptar' ? 'bg-green-500 text-white' : 'bg-navy/5 text-navy/60 hover:bg-navy/10'}`}>
                            ✓ Sí es
                          </button>
                          <button onClick={() => setDecision(m.nombreNormalizado, 'nuevo')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-body font-semibold transition-colors
                              ${d === 'nuevo' ? 'bg-navy text-white' : 'bg-navy/5 text-navy/60 hover:bg-navy/10'}`}>
                            + Crear nuevo
                          </button>
                          <button onClick={() => setDecision(m.nombreNormalizado, { tipo: 'manual', nombre: '' })}
                            className={`px-3 py-1.5 rounded-lg text-xs font-body font-semibold transition-colors
                              ${typeof d === 'object' ? 'bg-blue-500 text-white' : 'bg-navy/5 text-navy/60 hover:bg-navy/10'}`}>
                            🔍 Buscar
                          </button>
                        </div>
                      </div>
                      {d === 'aceptar' && m.nombreEnSistema && (
                        <p className="text-xs font-body text-green-600 bg-green-50 rounded-lg px-3 py-1.5">
                          ✓ Se vinculará a <strong>{m.nombreEnSistema}</strong>
                        </p>
                      )}
                      {d === 'nuevo' && (
                        <p className="text-xs font-body text-navy/50 bg-navy/5 rounded-lg px-3 py-1.5">
                          + Se creará como alumno nuevo
                        </p>
                      )}
                      {typeof d === 'object' && (
                        <BuscadorAlumno
                          catalogo={catalogo}
                          seleccionado={d.alumnoId || d.alumnoExternoId ? d : null}
                          onSelect={(p) => setDecision(m.nombreNormalizado, {
                            tipo: 'manual',
                            alumnoId: p.tipo === 'registrado' ? p.id : undefined,
                            alumnoExternoId: p.tipo === 'externo' ? p.id : undefined,
                            nombre: p.nombre,
                          })}
                          onCancel={() => setDecision(m.nombreNormalizado, 'aceptar')}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            </Section>
          )}

          {nuevosUniq.length > 0 && (
            <Section color="navy" icon="+"
              title={`${nuevosCount} nuevo${nuevosCount !== 1 ? 's' : ''}`}
              subtitle="El sistema no los reconoció — se crearán como alumnos externos o podés vincularlos">
              <ul className="divide-y divide-navy/5">
                {nuevosUniq.map((m) => {
                  const d = decisions[m.nombreNormalizado] ?? 'nuevo'
                  return (
                    <li key={m.nombreNormalizado} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-body text-navy">{m.nombre}</p>
                          {'fechas' in m
                            ? <div className="mt-0.5"><FechasChip fechas={(m as ResultadoMatch).fechas} /></div>
                            : <p className="text-xs text-navy/40 font-body">${(m as ResultadoMatchCobro).monto?.toFixed(2) ?? '—'}</p>
                          }
                        </div>
                        <div className="flex gap-2 flex-shrink-0">
                          {typeof d === 'object'
                            ? <span className="text-xs font-body text-green-600 font-semibold bg-green-50 px-2 py-1 rounded-lg">
                                → {d.nombre}
                              </span>
                            : (
                              <button onClick={() => setDecision(m.nombreNormalizado, { tipo: 'manual', nombre: '' })}
                                className="px-3 py-1.5 rounded-lg text-xs font-body font-semibold bg-navy/5 text-navy/60 hover:bg-navy/10 transition-colors">
                                🔍 Vincular a existente
                              </button>
                            )
                          }
                        </div>
                      </div>
                      {typeof d === 'object' && (
                        <BuscadorAlumno
                          catalogo={catalogo}
                          seleccionado={d.alumnoId || d.alumnoExternoId ? d : null}
                          onSelect={(p) => setDecision(m.nombreNormalizado, {
                            tipo: 'manual',
                            alumnoId: p.tipo === 'registrado' ? p.id : undefined,
                            alumnoExternoId: p.tipo === 'externo' ? p.id : undefined,
                            nombre: p.nombre,
                          })}
                          onCancel={() => setDecision(m.nombreNormalizado, 'nuevo')}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            </Section>
          )}

          {currentMatches.length === 0 && (
            <div className="bg-white rounded-2xl shadow-sm p-8 text-center text-navy/50 font-body text-sm">
              No se encontraron filas válidas con el mapeo indicado.
            </div>
          )}

          <div className="flex gap-3">
            <button onClick={() => setStep('mapeando')}
              className="px-5 py-3 rounded-xl border border-navy/20 text-navy font-heading font-bold text-sm hover:bg-navy/5 transition-colors">
              ← Atrás
            </button>
            <button onClick={ejecutar} disabled={currentMatches.length === 0}
              className="flex-1 py-3 rounded-xl bg-orange text-white font-heading font-bold text-sm disabled:opacity-40 transition-opacity">
              Importar →
            </button>
          </div>
        </div>
      )}

      {/* ── Paso 4: Importando ── */}
      {step === 'importando' && (
        <div className="bg-white rounded-2xl shadow-sm p-12 text-center">
          <div className="w-10 h-10 border-4 border-orange border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="font-heading font-bold text-navy">Importando…</p>
          <p className="text-sm font-body text-navy/50 mt-1">Esto puede tardar unos segundos.</p>
        </div>
      )}

      {/* ── Paso 5: Listo ── */}
      {step === 'listo' && resumen && (
        <div className="bg-white rounded-2xl shadow-sm p-6 space-y-5">
          <div className="text-center py-2">
            <p className="text-4xl mb-2">✅</p>
            <h3 className="font-heading font-extrabold text-navy text-xl">¡Importación completada!</h3>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {tipo === 'asistencias'
              ? <StatCard value={resumen.asistenciasImportadas} label="Asistencias importadas" />
              : <StatCard value={resumen.cobrosImportados} label="Cobros importados" />
            }
            <StatCard value={resumen.alumnosCreados} label="Alumnos nuevos" />
            <StatCard value={resumen.aliasGuardados} label="Alias guardados" />
            <StatCard value={resumen.duplicadosOmitidos} label="Omitidos" />
          </div>
          <button onClick={reset}
            className="w-full py-3 rounded-xl border border-navy/20 text-navy font-heading font-bold text-sm hover:bg-navy/5 transition-colors">
            Nueva importación
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Sub-componentes ──────────────────────────────────────────────────────────

function formatearFechasDetectadas(fechas: string[]): string {
  if (!fechas.length) return '0 fechas'
  const fmt = (f: string) => {
    const p = f.split('-')
    return p.length === 3 ? `${p[2]}/${p[1]}` : f
  }
  const primeras = fechas.slice(0, 3).map(fmt).join(', ')
  const extra = fechas.length > 3 ? ` +${fechas.length - 3}` : ''
  return `${primeras}${extra}`
}

function FechasChip({ fechas }: { fechas: string[] }) {
  if (!fechas.length) return <span className="text-xs font-body text-navy/30">sin fechas</span>
  return (
    <span className="text-xs font-body text-navy/50 tabular-nums" title={fechas.join(', ')}>
      {formatearFechasDetectadas(fechas)}
    </span>
  )
}

function StepBar({ step, tipoFijo }: { step: Step; tipoFijo: boolean }) {
  const allSteps: { id: Step; label: string }[] = [
    { id: 'tipo', label: 'Tipo' },
    { id: 'subida', label: 'Archivo' },
    { id: 'mapeando', label: 'Mapeo' },
    { id: 'revision', label: 'Revisión' },
    { id: 'listo', label: 'Listo' },
  ]
  const steps = tipoFijo ? allSteps.slice(1) : allSteps
  const order: Step[] = ['tipo', 'subida', 'mapeando', 'revision', 'importando', 'listo']
  const currentIdx = order.indexOf(step)

  return (
    <div className="flex items-center gap-1">
      {steps.map((s, i) => {
        const sIdx = order.indexOf(s.id)
        const done = sIdx < currentIdx
        const active = sIdx === currentIdx || (s.id === 'listo' && step === 'importando')
        return (
          <div key={s.id} className="flex items-center gap-1 flex-1 last:flex-none">
            <div className={`flex items-center gap-1.5 text-xs font-body font-semibold whitespace-nowrap
              ${done || active ? 'text-orange' : 'text-navy/30'}`}>
              <span className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0
                ${done ? 'bg-orange text-white' : active ? 'border-2 border-orange text-orange' : 'border-2 border-navy/20 text-navy/30'}`}>
                {done ? '✓' : i + 1}
              </span>
              <span className="hidden sm:inline">{s.label}</span>
            </div>
            {i < steps.length - 1 && (
              <div className={`h-px flex-1 mx-1 ${done ? 'bg-orange' : 'bg-navy/15'}`} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function BuscadorAlumno({
  catalogo,
  seleccionado,
  onSelect,
  onCancel,
}: {
  catalogo: PersonaCatalogo[]
  seleccionado: { alumnoId?: string; alumnoExternoId?: string; nombre: string } | null
  onSelect: (p: PersonaCatalogo) => void
  onCancel: () => void
}) {
  const [q, setQ] = useState('')

  const resultados = q.trim().length < 2 ? [] : catalogo.filter(p =>
    p.nombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(
      q.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    )
  ).slice(0, 8)

  if (seleccionado?.nombre) {
    return (
      <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded-xl px-3 py-2">
        <span className="text-xs font-body text-green-700 flex-1">✓ Vinculado a <strong>{seleccionado.nombre}</strong></span>
        <button onClick={onCancel}
          className="text-xs text-navy/40 hover:text-navy/70 font-body">
          Cambiar
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          autoFocus
          type="text"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Buscá por nombre…"
          className="flex-1 px-3 py-2 rounded-xl border border-navy/20 text-sm font-body text-navy placeholder:text-navy/30 focus:outline-none focus:border-orange transition-colors"
        />
        <button onClick={onCancel}
          className="px-3 py-2 rounded-xl border border-navy/20 text-xs font-body text-navy/50 hover:bg-navy/5 transition-colors">
          Cancelar
        </button>
      </div>
      {resultados.length > 0 && (
        <ul className="border border-navy/10 rounded-xl overflow-hidden">
          {resultados.map(p => (
            <li key={p.id}>
              <button onClick={() => onSelect(p)}
                className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-navy/5 transition-colors border-b border-navy/5 last:border-0">
                <span className="text-sm font-body text-navy">{p.nombre}</span>
                <span className={`text-xs font-body px-2 py-0.5 rounded-full font-semibold
                  ${p.tipo === 'registrado' ? 'bg-navy/10 text-navy/60' : 'bg-orange/10 text-orange'}`}>
                  {p.tipo === 'registrado' ? 'App' : 'Externo'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && resultados.length === 0 && (
        <p className="text-xs font-body text-navy/40 px-1">Sin resultados para &ldquo;{q}&rdquo;</p>
      )}
    </div>
  )
}

const FORMATOS_FECHA: { value: FormatoFecha; label: string }[] = [
  { value: 'auto', label: 'Detectar automáticamente' },
  { value: 'dmy', label: 'DD/MM/AAAA — Argentina / Europa' },
  { value: 'mdy', label: 'MM/DD/AAAA — EE.UU.' },
  { value: 'ymd', label: 'AAAA-MM-DD — ISO internacional' },
  { value: 'ydm', label: 'AAAA-DD-MM — variante' },
]

function FormatoFechaSelect({ value, onChange }: { value: FormatoFecha; onChange: (v: FormatoFecha) => void }) {
  return (
    <div>
      <label className="block text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">
        Formato de fecha
      </label>
      <select
        value={value}
        onChange={e => onChange(e.target.value as FormatoFecha)}
        className="w-full px-3 py-2.5 rounded-xl border border-navy/20 text-sm font-body text-navy bg-white focus:outline-none focus:border-orange transition-colors"
      >
        {FORMATOS_FECHA.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
      </select>
    </div>
  )
}

function ColSelect({ label, value, onChange, options, optional }: {
  label: string; value: string; onChange: (v: string) => void; options: string[]; optional?: boolean
}) {
  return (
    <div>
      <label className="block text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">
        {label}{optional && <span className="ml-1 font-normal normal-case tracking-normal">(opcional)</span>}
      </label>
      <select value={value} onChange={e => onChange(e.target.value)}
        className="w-full px-3 py-2.5 rounded-xl border border-navy/20 text-sm font-body text-navy bg-white focus:outline-none focus:border-orange transition-colors">
        {optional && <option value="">— Ninguna —</option>}
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  )
}

function Section({ color, icon, title, subtitle, children }: {
  color: 'green' | 'orange' | 'navy'; icon: string; title: string; subtitle: string; children: React.ReactNode
}) {
  const headerCls = { green: 'bg-green-50 border-green-200 text-green-700', orange: 'bg-orange/5 border-orange/30 text-orange', navy: 'bg-navy/5 border-navy/20 text-navy' }[color]
  return (
    <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div className={`flex items-center gap-3 px-5 py-3 border-b ${headerCls}`}>
        <span className="font-bold">{icon}</span>
        <div>
          <p className="font-heading font-bold text-sm">{title}</p>
          <p className="text-xs opacity-70 font-body">{subtitle}</p>
        </div>
      </div>
      <div className="px-5 py-1">{children}</div>
    </div>
  )
}

function StatCard({ value, label }: { value: number; label: string }) {
  return (
    <div className="bg-navy/5 rounded-xl p-4 text-center">
      <p className="text-2xl font-heading font-extrabold text-navy tabular-nums">{value}</p>
      <p className="text-xs font-body text-navy/60 mt-1">{label}</p>
    </div>
  )
}

// ─── Merge de resultados multi-archivo ───────────────────────────────────────

function mergearAsistencias(matches: ResultadoMatch[]): ResultadoMatch[] {
  const mapa = new Map<string, ResultadoMatch>()
  for (const m of matches) {
    const existing = mapa.get(m.nombreNormalizado)
    if (existing) {
      const fechasSet = new Set([...existing.fechas, ...m.fechas])
      mapa.set(m.nombreNormalizado, { ...existing, fechas: Array.from(fechasSet).sort() })
    } else {
      mapa.set(m.nombreNormalizado, { ...m })
    }
  }
  return Array.from(mapa.values())
}

// ─── Persistencia de configuración de mapeo ───────────────────────────────────

function mappingKey(tipo: TipoImport) { return `simplegym_import_mapping_${tipo}` }

function loadSavedMapping(tipo: TipoImport) {
  try {
    const raw = localStorage.getItem(mappingKey(tipo))
    return raw ? JSON.parse(raw) : null
  } catch { return null }
}

function saveMapping(tipo: TipoImport, mapping: object) {
  try { localStorage.setItem(mappingKey(tipo), JSON.stringify(mapping)) } catch {}
}

