'use client'

import { useState } from 'react'
import ReservarBtn from './ReservarBtn'
import type { SemanaGroup, ClaseInfo } from './clases-types'
import type { TerminologiaClase } from '@/lib/terminologia'

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`w-4 h-4 text-navy/40 shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
      fill="none" stroke="currentColor" viewBox="0 0 24 24"
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
    </svg>
  )
}

function ClaseRow({ oc, quotaAgotada, cancelacionMismoDia, gymSlug, seriesConTurnoFijo }: { oc: ClaseInfo; quotaAgotada: boolean; cancelacionMismoDia?: boolean; gymSlug?: string; seriesConTurnoFijo?: Set<string> }) {
  const hora = oc.hora_inicio.slice(0, 5)
  const sinCupo = !oc.yaReservada && !oc.cancelada && oc.cupo_maximo > 0 && oc.confirmadas >= oc.cupo_maximo

  return (
    <div
      className="flex items-center gap-3 px-4 py-3.5 border-t border-gray-100 first:border-0"
      style={oc.yaReservada && !oc.cancelada ? {
        borderLeft: '3px solid #16a34a',
        paddingLeft: '13px',
      } : {}}
    >
      <div className="shrink-0 w-12 text-center">
        <p className="text-sm font-heading font-extrabold text-navy tabular-nums">{hora}</p>
        <p className="text-xs font-body text-navy/40">{oc.duracion_minutos}′</p>
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <p className="font-body font-semibold text-sm text-navy">{oc.nombre}</p>
          {oc.es_especial && (
            <span className="text-xs font-body font-semibold text-orange bg-orange/10 px-1.5 py-0.5 rounded-full">
              Especial
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          {oc.instructor && oc.instructor !== 'A confirmar' && (
            <span className="text-xs font-body text-navy/50">{oc.instructor}</span>
          )}
          {!oc.cancelada && oc.cupo_maximo > 0 && !sinCupo && (
            <span className="text-xs font-body text-navy/30">
              {oc.confirmadas}/{oc.cupo_maximo} lugares
            </span>
          )}
          {sinCupo && (
            <span className="text-xs font-body text-red-400">Sin cupo</span>
          )}
        </div>
        {oc.descripcion && (
          <p className="text-xs font-body text-navy/40 mt-0.5 line-clamp-2">{oc.descripcion}</p>
        )}
      </div>
      <div className="shrink-0">
        <ReservarBtn
          serieId={oc.serie_id}
          excepcionId={oc.excepcion_id}
          fechaOcurrencia={oc.fecha}
          horaInicio={oc.hora_inicio}
          cupoMaximo={oc.cupo_maximo}
          confirmadas={oc.confirmadas}
          yaReservada={oc.yaReservada}
          cancelada={oc.cancelada}
          quotaAgotada={quotaAgotada}
          cancelacionMismoDia={cancelacionMismoDia}
          gymSlug={gymSlug}
          esTurnoFijo={oc.serie_id != null && (seriesConTurnoFijo?.has(oc.serie_id) ?? false)}
        />
      </div>
    </div>
  )
}

interface QuotaInfo {
  tipo: 'mes' | 'semana'
  limite: number
  usadasActual: number
  usadasPorSemana?: Record<string, number>
}

function quotaAgotadaParaSemana(quotaInfo: QuotaInfo | null | undefined, monday: string): boolean {
  if (!quotaInfo) return false
  if (quotaInfo.tipo === 'semana') {
    return (quotaInfo.usadasPorSemana?.[monday] ?? 0) >= quotaInfo.limite
  }
  return quotaInfo.usadasActual >= quotaInfo.limite
}

export default function ClasesView({
  semanas,
  quotaInfo,
  termino,
  cancelacionMismoDia,
  gymSlug,
  seriesConTurnoFijo,
}: {
  semanas: SemanaGroup[]
  quotaInfo?: QuotaInfo | null
  termino: TerminologiaClase
  cancelacionMismoDia?: boolean
  gymSlug?: string
  seriesConTurnoFijo?: Set<string>
}) {
  const [openWeek, setOpenWeek] = useState<string | null>(null)
  const [openDay, setOpenDay] = useState<string | null>(null)

  const currentSemana = semanas.find(s => s.esActual)
  const futureSemanas = semanas.filter(s => !s.esActual)

  const totalClases = semanas.reduce(
    (a, s) => a + s.dias.reduce((b, d) => b + d.clases.length, 0),
    0,
  )

  const quotaAgotada = quotaInfo
    ? (quotaInfo.tipo === 'semana'
      ? (quotaInfo.usadasPorSemana?.[currentSemana?.monday ?? ''] ?? quotaInfo.usadasActual) >= quotaInfo.limite
      : quotaInfo.usadasActual >= quotaInfo.limite)
    : false

  if (totalClases === 0) {
    return (
      <div className="bg-white rounded-2xl shadow-sm px-6 py-8 text-center">
        <p className="text-navy/40 font-body text-sm">No hay {termino.plural} programados por el momento.</p>
      </div>
    )
  }

  function toggleWeek(monday: string) {
    if (openWeek === monday) {
      setOpenWeek(null)
      setOpenDay(null)
    } else {
      setOpenWeek(monday)
      setOpenDay(null)
    }
  }

  function toggleDay(fecha: string) {
    setOpenDay(prev => (prev === fecha ? null : fecha))
  }

  return (
    <div className="space-y-4">

      {/* ── Banner de cuota mensual/semanal ── */}
      {quotaInfo && (() => {
        const { tipo, limite, usadasActual } = quotaInfo
        const restantes = Math.max(0, limite - usadasActual)
        const pct = Math.min(100, (usadasActual / limite) * 100)
        const gradient = quotaAgotada
          ? 'linear-gradient(90deg, #dc2626, #ef4444)'
          : restantes <= 2
          ? 'linear-gradient(90deg, var(--color-orange), color-mix(in srgb, var(--color-orange) 80%, #ef4444))'
          : 'linear-gradient(90deg, #16a34a, #22c55e)'

        const numberColor = quotaAgotada
          ? '#dc2626'
          : restantes <= 2
          ? 'var(--color-orange)'
          : 'var(--color-navy)'

        const periodoLabel = tipo === 'semana' ? 'esta semana' : 'este mes'
        const bannerLabel = tipo === 'semana' ? 'Cuota semanal' : 'Cuota mensual'

        return (
          <div
            className="rounded-2xl px-5 py-5"
            style={{
              background: quotaAgotada
                ? 'color-mix(in srgb, #ef4444 5%, white)'
                : 'white',
              boxShadow: quotaAgotada
                ? '0 2px 14px rgba(220,38,38,0.14), 0 0 0 1.5px rgba(220,38,38,0.18)'
                : '0 2px 10px color-mix(in srgb, var(--color-navy) 9%, transparent)',
            }}
          >
            <p className="text-[10px] font-body font-semibold tracking-widest text-navy/40 uppercase mb-3">
              {bannerLabel}
            </p>

            <div className="flex items-end justify-between mb-3">
              <div className="flex items-baseline gap-1.5">
                <span
                  className="text-4xl font-heading font-extrabold tabular-nums leading-none"
                  style={{ color: numberColor }}
                >
                  {quotaAgotada ? '0' : restantes}
                </span>
                <span className="text-sm font-body font-medium text-navy/50 pb-0.5">
                  {restantes === 1 ? `${termino.singular} disponible` : `${termino.plural} disponibles`}
                </span>
              </div>
              <p className="text-xs font-body text-navy/30 tabular-nums pb-0.5">
                {usadasActual}/{limite}
              </p>
            </div>

            <div
              className="rounded-full overflow-hidden mb-3"
              style={{ height: '10px', background: 'color-mix(in srgb, var(--color-navy) 7%, transparent)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${pct}%`, background: gradient }}
              />
            </div>

            {quotaAgotada ? (
              <p className="text-xs font-body font-semibold text-red-500">
                Cuota agotada — hablá con el gym para renovar
              </p>
            ) : restantes <= 2 ? (
              <p className="text-xs font-body font-semibold text-orange">
                ¡Quedan pocos {termino.plural} {periodoLabel}!
              </p>
            ) : (
              <p className="text-xs font-body text-navy/40">
                {usadasActual} de {limite} {termino.plural} usados {periodoLabel}
              </p>
            )}
          </div>
        )
      })()}

      {/* ── Semana actual (siempre expandida) ── */}
      {currentSemana && (
        <div>
          <p className="text-xs font-body font-semibold tracking-widest text-navy/50 uppercase mb-2">
            Semana actual · {currentSemana.label}
          </p>
          {currentSemana.dias.length === 0 ? (
            <div className="bg-white rounded-2xl shadow-sm px-5 py-5 text-center">
              <p className="text-navy/40 font-body text-sm">Sin {termino.plural} para el resto de esta semana.</p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
              {currentSemana.dias.map((dia, i) => (
                <div key={dia.fecha} className={i > 0 ? 'border-t border-gray-100' : ''}>
                  <div className="px-4 py-2.5 bg-navy/[0.03]">
                    <p className="font-body font-semibold text-xs text-navy/60 uppercase tracking-wide">
                      {dia.label}
                    </p>
                  </div>
                  {dia.clases.map(oc => (
                    <ClaseRow
                      key={oc.excepcion_id ?? `${oc.serie_id}|${oc.fecha}`}
                      oc={oc}
                      quotaAgotada={quotaAgotada}
                      cancelacionMismoDia={cancelacionMismoDia}
                      gymSlug={gymSlug}
                      seriesConTurnoFijo={seriesConTurnoFijo}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Semanas futuras (acordeón) ── */}
      {futureSemanas.length > 0 && (
        <div className="space-y-2">
          {futureSemanas.map(semana => {
            const isWeekOpen = openWeek === semana.monday
            const totalSemana = semana.dias.reduce((a, d) => a + d.clases.length, 0)

            return (
              <div key={semana.monday} className="bg-white rounded-2xl shadow-sm overflow-hidden">

                {/* Cabecera de semana */}
                <button
                  onClick={() => toggleWeek(semana.monday)}
                  className="w-full flex items-center justify-between px-4 py-4 text-left"
                >
                  <div>
                    <p className="font-body font-semibold text-sm text-navy">
                      Semana del {semana.label}
                    </p>
                    <p className="text-xs font-body text-navy/40 mt-0.5">
                      {totalSemana} {totalSemana !== 1 ? termino.plural : termino.singular}
                    </p>
                  </div>
                  <ChevronIcon open={isWeekOpen} />
                </button>

                {/* Días de la semana */}
                <div
                  className={`overflow-hidden transition-all duration-300 ease-in-out ${
                    isWeekOpen ? 'max-h-[5000px]' : 'max-h-0'
                  }`}
                >
                  <div className="border-t border-gray-100">
                    {semana.dias.map((dia, i) => {
                      const isDayOpen = openDay === dia.fecha
                      const quotaAgotadaSemana = quotaAgotadaParaSemana(quotaInfo, semana.monday)

                      return (
                        <div
                          key={dia.fecha}
                          className={i > 0 ? 'border-t border-gray-100' : ''}
                        >
                          {/* Cabecera de día */}
                          <button
                            onClick={() => toggleDay(dia.fecha)}
                            className="w-full flex items-center justify-between px-5 py-3.5 text-left"
                          >
                            <p className="font-body font-semibold text-sm text-navy">{dia.label}</p>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-body text-navy/40">
                                {dia.clases.length} {dia.clases.length !== 1 ? termino.plural : termino.singular}
                              </span>
                              <ChevronIcon open={isDayOpen} />
                            </div>
                          </button>

                          {/* Clases del día */}
                          <div
                            className={`overflow-hidden transition-all duration-300 ease-in-out ${
                              isDayOpen ? 'max-h-[2000px]' : 'max-h-0'
                            }`}
                          >
                            <div className="bg-gray-50/60 border-t border-gray-100">
                              {dia.clases.map(oc => (
                                <ClaseRow
                                  key={oc.excepcion_id ?? `${oc.serie_id}|${oc.fecha}`}
                                  oc={oc}
                                  quotaAgotada={quotaAgotadaSemana}
                                  cancelacionMismoDia={cancelacionMismoDia}
                                  gymSlug={gymSlug}
                                  seriesConTurnoFijo={seriesConTurnoFijo}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
