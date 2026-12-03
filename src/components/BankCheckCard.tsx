import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useData } from '../lib/data'
import type { Account } from '../lib/db'
import { dayLabel, money } from '../lib/format'
import { bankCheck, type BankCheck } from '../lib/reconcile'
import { reconcileToBank } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { useQuickAdd } from './QuickAdd'
import { openReview } from '../lib/openReview'

/** "Ahora no": cuenta → diferencia descartada (en este teléfono). Si la diferencia cambia, vuelve a salir. */
const DISMISS_KEY = 'racha_bankcheck_dismiss'

function readDismissed(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DISMISS_KEY)
    const v = raw ? (JSON.parse(raw) as unknown) : null
    return v && typeof v === 'object' ? (v as Record<string, number>) : {}
  } catch {
    return {}
  }
}

function writeDismissed(v: Record<string, number>) {
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(v))
  } catch {
    /* modo privado / sin espacio: solo dura esta sesión */
  }
}

/** "hoy 20:25", "ayer", "mié, 26 nov 09:10" */
const whenLabel = (at: BankCheck['at']) => `${dayLabel(at.date).toLowerCase()}${at.time ? ` ${at.time}` : ''}`

/**
 * Inicio, debajo de los saldos: compara cada cuenta con el último saldo que mandó el banco por SMS.
 * Si no cuadra, explica la diferencia y ofrece ajustarla; si cuadra, un chip discreto.
 */
export function BankCheckCard() {
  const { userId, accounts, txs, checkpoints, balances, pendingSms } = useData()
  const quickAdd = useQuickAdd()
  const [dismissed, setDismissed] = useState(readDismissed)
  const [busy, setBusy] = useState<string | null>(null)

  const checks = useMemo(
    () =>
      accounts
        .filter((a) => !a.archived)
        .map((acc) => ({ acc, check: bankCheck(acc, txs, checkpoints, balances.get(acc.id)) }))
        .filter((x): x is { acc: Account; check: BankCheck } => !!x.check),
    [accounts, txs, checkpoints, balances],
  )
  if (!checks.length) return null

  const many = checks.length > 1
  const off = checks.filter((x) => !x.check.matches && dismissed[x.acc.id] !== x.check.diff)
  const fine = checks.filter((x) => x.check.matches)

  const dismiss = (acc: Account, check: BankCheck) => {
    const next = { ...dismissed, [acc.id]: check.diff }
    setDismissed(next)
    writeDismissed(next)
  }

  const adjust = async (acc: Account, check: BankCheck) => {
    if (busy) return
    setBusy(acc.id)
    try {
      await reconcileToBank(userId, acc, check)
      celebrate.emit({ kind: 'info', text: `✓ ${acc.name} cuadra con tu banco` })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <AnimatePresence initial={false}>
        {off.map(({ acc, check }) => {
          const cur = { currency: acc.currency }
          const more = check.diff > 0
          // SMS "por revisar" de esta cuenta hasta la fecha del saldo: si se confirman, la diferencia cambia.
          // Ajustar antes los dejaría contados dos veces (en el ajuste y al confirmarlos).
          const waiting = pendingSms.filter((t) => (t.accountId === acc.id || t.toAccountId === acc.id) && t.date <= check.at.date).length
          return (
            <motion.div
              key={acc.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0, marginTop: 0 }}
              className="mt-4 overflow-hidden rounded-3xl border border-accent/30 bg-card p-4"
            >
              <p className="text-sm">
                🏦 {many && <b>{acc.name}: </b>}Tu banco dice <b>{money(check.bank, cur)}</b> · Racha tenía <b>{money(check.racha, cur)}</b> ese día. Hay{' '}
                <b className={more ? 'text-good' : 'text-bad'}>{money(Math.abs(check.diff), cur)}</b> de diferencia.
              </p>
              <p className="mt-1 text-xs text-muted">
                Según el SMS del banco de {whenLabel(check.at)}. {more ? 'Puede ser plata que ya tenías antes de usar Racha.' : 'Puede ser un gasto que no anotaste.'}
              </p>
              {waiting > 0 && (
                <p className="mt-2 rounded-2xl bg-warn/15 p-3 text-xs text-warn">
                  Revisa primero {waiting === 1 ? 'el SMS que está por revisar: al confirmarlo' : `los ${waiting} SMS que están por revisar: al confirmarlos`}, la diferencia
                  cambia.{' '}
                  <button type="button" onClick={openReview} className="font-extrabold underline">
                    Revisar ahora
                  </button>
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy === acc.id || waiting > 0}
                  onClick={() => void adjust(acc, check)}
                  className="grad rounded-xl px-4 py-2 text-sm font-extrabold text-white disabled:opacity-50"
                >
                  {more ? 'Ya lo tenía de antes → Ajustar' : 'Ajustar a lo del banco'}
                </button>
                <button
                  type="button"
                  onClick={() => quickAdd({ mode: more ? 'ingreso' : 'gasto', amount: Math.abs(check.diff), fromId: acc.id, date: check.at.date })}
                  className="rounded-xl bg-card2 px-4 py-2 text-sm font-extrabold"
                >
                  Me faltó un movimiento
                </button>
                <button type="button" onClick={() => dismiss(acc, check)} className="rounded-xl px-3 py-2 text-sm font-bold text-muted">
                  Ahora no
                </button>
              </div>
            </motion.div>
          )
        })}
      </AnimatePresence>
      {fine.length > 0 && (
        <div className="mt-3 flex flex-wrap justify-center gap-1.5">
          {fine.map(({ acc, check }) => (
            <span key={acc.id} className="rounded-full bg-good/15 px-3 py-1 text-xs font-bold text-good">
              ✓ {many ? `${acc.name} cuadra` : 'Cuadra'} con tu banco ({whenLabel(check.at)})
            </span>
          ))}
        </div>
      )}
    </>
  )
}
