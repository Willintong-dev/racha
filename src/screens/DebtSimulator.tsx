import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useData } from '../lib/data'
import { type DebtStrategy } from '../lib/db'
import { attackOrder, durationLabel, freedExtra, monthsFromNow, planSteps, recommendExtra, simulate, toSimDebts } from '../lib/debts'
import { applyDebtPlan, removeDebtPlan } from '../lib/actions'
import { payPeriod, plannedSaving, savingLabel, sumItems } from '../lib/finance'
import { celebrate } from '../lib/celebrate'
import { formatTyping, money, parseAmount } from '../lib/format'
import { BigButton, Empty, Page } from '../components/ui'

const STRATEGIES: { id: DebtStrategy; emoji: string; name: string; pitch: string }[] = [
  { id: 'bola', emoji: '⛄', name: 'Bola de nieve', pitch: 'Primero la más pequeña. Al terminarla, su cuota se suma a la siguiente.' },
  { id: 'avalancha', emoji: '🏔️', name: 'Avalancha', pitch: 'Primero la de mayor interés. Pagas menos en total.' },
]

export function DebtSimulator() {
  const { debts, convert, profile, userId, main } = useData()
  const navigate = useNavigate()
  const active = useMemo(() => debts.filter((d) => d.balance > 0), [debts])
  const sim = useMemo(() => toSimDebts(active, convert), [active, convert])
  const skipped = active.filter((d) => !sim.some((s) => s.id === d.id))
  const noRate = active.filter((d) => !d.annualRate)

  const totalPayment = sim.reduce((s, d) => s + d.payment, 0)
  // Ahorro de este periodo: lo que decidiste apartar (o el % mientras no decides)
  const saving = plannedSaving(profile, payPeriod(profile.payday).start)
  // Recomendación: lo que sobra del presupuesto mensual (las cuotas del onboarding aún sin completar también cuentan)
  const rec = useMemo(
    () =>
      recommendExtra({
        income: profile.monthlyIncome,
        debtsMonthly: totalPayment + sumItems(profile.debtItems),
        fixed: sumItems(profile.fixedExpenses),
        savingsPct: profile.savingsPct,
        saving: saving.amount,
        dailyLimit: profile.dailyLimit,
      }),
    [profile, totalPayment, saving.amount],
  )
  const [strategy, setStrategy] = useState<DebtStrategy>(profile.debtPlan?.strategy ?? 'bola')
  const [extra, setExtra] = useState(profile.debtPlan?.extra ?? rec?.amount ?? 0)
  const [showHow, setShowHow] = useState(false)

  const maxExtra = Math.max(Math.ceil(totalPayment * 1.5), Math.ceil((rec?.amount ?? 0) * 1.5), extra, 10)
  const step = Math.max(1, Math.round(maxExtra / 100))
  // Cuotas de deudas ya terminadas que decidiste seguir pasando a la siguiente (bola de nieve)
  const freed = freedExtra(debts, profile.debtPlan, convert)

  // Línea base: pagar solo las cuotas, cada deuda por su lado (sin extra ni pasar cuotas liberadas)
  const separate = useMemo(() => simulate(sim, 0, strategy, false), [sim, strategy])
  const results = useMemo(
    () => ({ avalancha: simulate(sim, extra + freed, 'avalancha'), bola: simulate(sim, extra + freed, 'bola') }),
    [sim, extra, freed],
  )
  const r = results[strategy]
  const steps = useMemo(() => (r.feasible ? planSteps(r) : []), [r])
  const monthsSaved = separate.feasible && r.feasible ? separate.months - r.months : undefined
  // Intereses ahorrados solo si la línea base termina (si no, sus intereses no significan nada)
  const interestSaved = separate.feasible ? separate.totalInterest - r.totalInterest : 0
  const allNoRate = sim.every((d) => d.rate === 0)
  const nameOf = (id: string) => active.find((d) => d.id === id)
  const targetId = attackOrder(sim, strategy)[0]?.id

  if (active.length === 0) {
    return (
      <Page>
        <Back onClick={() => navigate('/deudas')} />
        <Empty emoji="🧮" title="No hay deudas para simular" text="Registra tus deudas en la pestaña Deudas y vuelve aquí." />
      </Page>
    )
  }

  return (
    <Page>
      <Back onClick={() => navigate('/deudas')} />
      <h1 className="text-2xl font-black">Simulador</h1>
      <p className="text-sm text-muted">¿Qué deuda pagar primero y cuánto extra poner cada mes?</p>

      {/* Estrategia */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        {STRATEGIES.map((s) => {
          const on = strategy === s.id
          return (
            <motion.button
              key={s.id}
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={() => setStrategy(s.id)}
              animate={{ scale: on ? 1 : 0.97, opacity: on ? 1 : 0.6 }}
              className={`rounded-3xl border-2 p-4 text-left ${on ? 'border-accent bg-accent/15' : 'border-line bg-card'}`}
            >
              <div className="text-3xl">{s.emoji}</div>
              <p className="mt-1 font-black">{s.name}</p>
              <p className="text-xs text-muted">{s.pitch}</p>
            </motion.button>
          )
        })}
      </div>

      {/* Pago extra: la app recomienda, tú ajustas */}
      <div className="mt-5 rounded-3xl bg-card p-4">
        {rec ? (
          <div className="mb-4 rounded-2xl bg-accent/10 p-3">
            {rec.amount > 0 ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm">
                    💡 Te recomendamos <b className="text-accent">+{money(rec.amount)}/mes</b>
                  </p>
                  {extra !== rec.amount && (
                    <button type="button" onClick={() => setExtra(rec.amount)} className="shrink-0 rounded-xl bg-accent px-3 py-1.5 text-xs font-extrabold text-white">
                      Usar
                    </button>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted">Es lo que te sobra cada mes sin tocar tu ahorro ni tu día a día.</p>
              </>
            ) : (
              <>
                <p className="text-sm">💡 Este mes no te sobra dinero para pagos extra.</p>
                {profile.dailyLimit ? (
                  <p className="mt-1 text-xs text-muted">
                    Si bajas tu límite diario un 10% ({money(profile.dailyLimit)} → {money(Math.floor(profile.dailyLimit * 0.9))}) liberas unos{' '}
                    <b className="text-ink">{money(Math.floor(profile.dailyLimit * 3))}/mes</b> para tus deudas.
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Tus cuotas, gastos fijos y ahorro ya usan todo tu ingreso.</p>
                )}
              </>
            )}
            <button type="button" onClick={() => setShowHow((s) => !s)} className="mt-2 text-xs font-bold text-accent">
              {showHow ? '▾' : '▸'} ¿Cómo lo calculo?
            </button>
            <AnimatePresence>
              {showHow && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="mt-2 text-xs tabular-nums">
                    <HowLine label="Ingreso mensual" value={money(profile.monthlyIncome ?? 0)} />
                    <HowLine label="− Cuotas de deudas" value={money(totalPayment + sumItems(profile.debtItems))} />
                    <HowLine label="− Gastos fijos" value={money(sumItems(profile.fixedExpenses))} />
                    <HowLine label={savingLabel(profile, saving)} value={money(rec.saving)} />
                    <HowLine
                      label={rec.basis === 'limite' ? `− Día a día (${money(profile.dailyLimit ?? 0)} × 30)` : '− Día a día (80% de lo libre)'}
                      value={money(rec.dayToDay)}
                    />
                    <div className="my-1 h-px bg-line" />
                    <HowLine label="= Extra para deudas" value={money(rec.amount)} strong />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => navigate('/perfil')}
            className="mb-4 w-full rounded-2xl bg-warn/10 p-3 text-left text-sm"
          >
            💡 Agrega tu ingreso mensual en <b>Perfil</b> y te recomiendo cuánto poner extra →
          </button>
        )}
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="extra" className="font-bold">
            Pago extra al mes
          </label>
          <div className="flex items-center gap-1 rounded-2xl border border-line bg-card2 px-3 py-1.5">
            <span className="text-lg font-black text-accent">+</span>
            <input
              id="extra"
              inputMode="numeric"
              value={extra ? formatTyping(String(extra)) : ''}
              placeholder="0"
              onChange={(e) => setExtra(parseAmount(e.target.value.replace(/[^\d]/g, '')))}
              className="w-28 bg-transparent text-right text-xl font-black text-accent tabular-nums outline-none"
            />
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={maxExtra}
          step={step}
          value={extra}
          onChange={(e) => setExtra(Number(e.target.value))}
          className="mt-3 w-full accent-[#8b5cf6]"
        />
        <p className="mt-1 text-xs text-muted">Además de tus cuotas ({money(totalPayment)}/mes). Cuando liquidas una deuda, su cuota se suma a la siguiente.</p>
        {freed > 0 && <p className="mt-1 text-xs font-bold text-good">⛄ + {money(freed)}/mes de deudas que ya terminaste y siguen en la bola</p>}
      </div>

      {/* Resultado */}
      <AnimatePresence mode="wait">
        <motion.div
          key={`${strategy}-${r.months}`}
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="mt-5 rounded-[28px] bg-gradient-to-br from-accent/30 to-accent2/20 p-5 text-center"
        >
          {r.feasible ? (
            <>
              <p className="text-sm font-bold text-muted">Libre de deudas en</p>
              <p className="text-4xl font-black">{monthsFromNow(r.months)}</p>
              <p className="font-bold text-muted">{durationLabel(r.months)}</p>
              <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-2xl bg-black/20 p-3">
                  <p className="text-muted">Intereses</p>
                  {allNoRate ? (
                    <button type="button" onClick={() => navigate('/deudas')} className="font-black text-warn">
                      Sin tasas →
                    </button>
                  ) : (
                    <p className="font-black text-bad">{money(r.totalInterest)}</p>
                  )}
                </div>
                <div className="rounded-2xl bg-black/20 p-3">
                  <p className="text-muted">vs. solo cuotas</p>
                  <p className="font-black text-good">
                    {!separate.feasible
                      ? '¡Así sí terminas!'
                      : monthsSaved && monthsSaved > 0
                        ? `${durationLabel(monthsSaved)} antes`
                        : 'Igual'}
                  </p>
                  {interestSaved > 0.5 && <p className="text-xs font-bold text-good">ahorras {money(interestSaved)}</p>}
                </div>
              </div>
              <p className="mt-3 text-xs text-muted">
                {separate.feasible
                  ? `Pagando solo las cuotas, cada una por su lado, terminarías en ${durationLabel(separate.months)}.`
                  : 'Pagando solo las cuotas, alguna deuda nunca se termina: los intereses crecen más que su cuota.'}
              </p>
              {allNoRate && (
                <p className="mt-2 text-xs text-warn">Sin tasas de interés no podemos calcular intereses ni cuál deuda te cuesta más. Agrégalas en cada deuda → Editar.</p>
              )}
            </>
          ) : (
            <>
              <p className="text-4xl">⚠️</p>
              <p className="mt-2 font-black">Así no terminas de pagar</p>
              <p className="text-sm text-muted">Los intereses crecen más rápido que tus pagos. Sube el pago extra hasta que aparezca una fecha.</p>
            </>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Comparación */}
      {results.avalancha.feasible && results.bola.feasible && (
        <div className="mt-4 grid grid-cols-2 gap-2 text-center text-sm">
          {STRATEGIES.map((s) => {
            const x = results[s.id]
            const other = results[s.id === 'avalancha' ? 'bola' : 'avalancha']
            const best = x.totalInterest < other.totalInterest - 0.5 || (Math.abs(x.totalInterest - other.totalInterest) <= 0.5 && x.months < other.months)
            return (
              <div key={s.id} className={`rounded-2xl p-3 ${best ? 'bg-good/15 ring-1 ring-good/50' : 'bg-card'}`}>
                <p className="font-black">
                  {s.emoji} {s.name}
                </p>
                <p className="text-muted">{durationLabel(x.months)}</p>
                <p className="font-bold">{money(x.totalInterest)} intereses</p>
                {best && <p className="mt-1 text-xs font-black text-good">Más barata</p>}
              </div>
            )
          })}
        </div>
      )}

      {/* El plan mes a mes: cuánto pagarle a cada deuda y cuándo cambia */}
      {steps.length > 0 && (
        <>
          <h2 className="mt-6 text-lg font-extrabold">Tu plan mes a mes</h2>
          <p className="mb-2 text-xs text-muted">Cada vez que terminas una deuda, lo que le pagabas se suma a la siguiente.</p>
          <div className="flex flex-col gap-2">
            {steps.map((st, i) => (
              <div key={st.from} className="rounded-2xl bg-card p-3">
                <p className="text-xs font-extrabold text-muted">
                  {st.from === st.to ? `MES ${st.from}` : `MESES ${st.from} A ${st.to}`} · {monthsFromNow(st.from)}
                  {st.from !== st.to && ` – ${monthsFromNow(st.to)}`}
                </p>
                <div className="mt-1 flex flex-col gap-0.5">
                  {st.pays.map((p) => {
                    const d = nameOf(p.id)
                    const finishes = r.payoffMonth.get(p.id) === st.to
                    return (
                      <div key={p.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 truncate">
                          {d?.emoji} {d?.name}
                          {finishes && <span className="ml-1 text-xs font-bold text-good">· la terminas ✓</span>}
                        </span>
                        <b className="tabular-nums">{money(p.amount)}</b>
                      </div>
                    )
                  })}
                </div>
                {i === 0 && <p className="mt-1 text-[11px] text-muted">El último mes de cada tramo puede ser menos: es lo que falta para terminar.</p>}
              </div>
            ))}
          </div>
        </>
      )}

      {/* Calendario: en qué mes se liquida cada deuda. La 🎯 es la que recibe el dinero extra hoy
          (no siempre es la primera en liquidarse: una deuda pequeña puede terminar antes con su sola cuota). */}
      {r.feasible && (
        <>
          <h2 className="mt-6 text-lg font-extrabold">Cuándo liquidas cada una</h2>
          <p className="mb-2 text-xs text-muted">🎯 = recibe tu pago extra ahora. Al liquidarla, el extra y su cuota pasan a la siguiente.</p>
          <div className="flex flex-col gap-2">
            {r.order.map((id, i) => {
              const d = nameOf(id)
              if (!d) return null
              const isTarget = id === targetId
              return (
                <motion.div
                  key={id}
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.04 }}
                  className={`flex items-center gap-3 rounded-2xl p-3 ${isTarget ? 'bg-accent/15 ring-1 ring-accent' : 'bg-card'}`}
                >
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-sm font-black">{isTarget ? '🎯' : i + 1}</span>
                  <span className="text-xl">{d.emoji}</span>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{d.name}</b>
                    <span className="text-xs text-muted">
                      {d.annualRate ? `${String(Math.round(d.annualRate * 10) / 10).replace('.', ',')}% · ` : ''}
                      {money(d.balance, { currency: d.currency })}
                    </span>
                  </span>
                  <span className="text-right text-xs font-bold text-good">
                    liquidada
                    <br />
                    {monthsFromNow(r.payoffMonth.get(id) ?? 0)}
                  </span>
                </motion.div>
              )
            })}
          </div>
        </>
      )}

      {(noRate.length > 0 || skipped.length > 0) && (
        <div className="mt-4 rounded-2xl bg-card2 p-3 text-xs text-muted">
          {noRate.length > 0 && <p>ℹ️ Sin tasa de interés ({noRate.map((d) => d.name).join(', ')}): se asume 0%. Agrégala para un cálculo más real.</p>}
          {skipped.length > 0 && (
            <p className="mt-1">⚠️ No incluidas por falta de tasa de cambio a {main}: {skipped.map((d) => d.name).join(', ')}.</p>
          )}
        </div>
      )}

      <div className="mt-6">
        <BigButton
          onClick={async () => {
            await applyDebtPlan(userId, strategy, extra)
            celebrate.emit({ kind: 'info', text: `Plan ${strategy === 'avalancha' ? 'Avalancha' : 'Bola de nieve'} activado 🎯` })
            navigate('/deudas')
          }}
          disabled={!r.feasible}
        >
          Aplicar plan
        </BigButton>
        {profile.debtPlan && (
          <button
            type="button"
            onClick={async () => {
              await removeDebtPlan(userId)
              celebrate.emit({ kind: 'info', text: 'Plan quitado' })
            }}
            className="mt-3 w-full text-center text-sm font-bold text-muted"
          >
            Quitar plan actual
          </button>
        )}
      </div>
    </Page>
  )
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="-ml-2 p-2 text-muted" aria-label="Volver">
      <ArrowLeft />
    </button>
  )
}

function HowLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 py-0.5 ${strong ? 'font-black text-ink' : 'text-muted'}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  )
}
