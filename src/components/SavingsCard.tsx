import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useData } from '../lib/data'
import { decideSaving } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { payPeriod, pctSaving, savingsDecision, type Period } from '../lib/finance'
import { money, parseAmount, parseDate, todayStr } from '../lib/format'

/** "2026-11-25" → "25 nov" */
const shortDate = (s: string) => parseDate(s).toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '')
/** "25 nov – 24 dic" */
export const periodLabel = (p: Period) => `${shortDate(p.start)} – ${shortDate(p.end)}`

/** Periodo de pago de hoy (cambia solo al pasar la fecha de pago) */
export function useCurrentPeriod() {
  const { profile } = useData()
  const today = todayStr()
  return useMemo(() => payPeriod(profile.payday, today), [profile.payday, today])
}

/**
 * Las tres opciones para el ahorro de un periodo: "Sí, apartar" (el %), "Otro monto" o "Este mes no".
 * Guarda la decisión del periodo (reemplaza la anterior si ya había una).
 */
export function SavingsChooser({ period, onDone }: { period: Period; onDone?: () => void }) {
  const { profile, userId } = useData()
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const suggested = Math.round(pctSaving(profile) * 100) / 100
  const customN = parseAmount(value.replace(',', '.'))

  const decide = async (amount: number) => {
    setBusy(true)
    await decideSaving(userId, period, amount)
    setBusy(false)
    navigator.vibrate?.(10)
    celebrate.emit({ kind: 'info', text: amount > 0 ? `🐷 Apartaste ${money(amount)} para tu ahorro` : 'Este mes no apartas ahorro: tu límite diario sube' })
    onDone?.()
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {suggested > 0 && (
          <button type="button" disabled={busy} onClick={() => decide(suggested)} className="grad rounded-xl px-4 py-2 font-extrabold text-white disabled:opacity-50">
            Sí, apartar
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setCustom((c) => !c)}
          className={`rounded-xl px-4 py-2 font-bold disabled:opacity-50 ${custom ? 'bg-accent/20 text-accent' : 'bg-card2 text-ink'}`}
        >
          Otro monto
        </button>
        <button type="button" disabled={busy} onClick={() => decide(0)} className="rounded-xl px-4 py-2 font-bold text-muted disabled:opacity-50">
          Este mes no
        </button>
      </div>
      <AnimatePresence initial={false}>
        {custom && (
          <motion.form
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
            onSubmit={(e) => {
              e.preventDefault()
              if (customN > 0) void decide(customN)
            }}
          >
            <div className="mt-3 flex gap-2">
              <input
                autoFocus
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value.replace(/[^\d.,]/g, ''))}
                placeholder={suggested > 0 ? String(Math.floor(suggested)) : '0'}
                aria-label="Monto a apartar"
                className="min-w-0 flex-1 rounded-xl border border-line bg-card2 px-3 py-2 text-lg font-extrabold tabular-nums"
              />
              <button type="submit" disabled={busy || customN <= 0} className="grad shrink-0 rounded-xl px-4 py-2 font-extrabold text-white disabled:opacity-40">
                Apartar
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  )
}

/**
 * Inicio: mientras no decidas el ahorro del periodo actual, pregunta si lo apartas.
 * Hasta que decidas, el límite diario reserva el % completo (lo conservador).
 */
export function SavingsAskCard() {
  const { profile } = useData()
  const period = useCurrentPeriod()
  const pct = profile.savingsPct ?? 0
  if (!profile.monthlyIncome || pct <= 0 || savingsDecision(profile.savings, period.start)) return null

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      data-testid="savings-ask"
      className="mt-4 rounded-3xl border border-good/30 bg-good/10 p-4"
    >
      <p className="font-black">🐷 ¿Apartas tu ahorro este mes?</p>
      <p className="mt-1 text-sm text-muted">
        {pct}% = <b className="text-ink">{money(pctSaving(profile))}</b> · {periodLabel(period)}
      </p>
      <p className="mt-1 mb-3 text-xs text-muted">El dinero se queda en tus cuentas: Racha lo separa en tu bolsillo de ahorro. Si no apartas, tu límite diario sube.</p>
      <SavingsChooser period={period} />
    </motion.div>
  )
}
