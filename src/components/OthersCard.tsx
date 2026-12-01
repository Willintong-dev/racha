import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { ChevronRight } from 'lucide-react'
import { useData } from '../lib/data'
import { setTxCategory } from '../lib/actions'
import { categoriesFor, categoryOf } from '../lib/catalog'
import { addDays, dayLabel, money, todayStr } from '../lib/format'
import type { Transaction } from '../lib/db'
import { categoryFromRules } from '../../supabase/functions/_shared/merchantRules'
import { Sheet, SheetFooter } from './ui'

/** Categoría sugerida para un gasto en "Otros": lo aprendido del comercio y, si no, las reglas por palabra clave */
function suggest(tx: Transaction, learned?: Record<string, string>) {
  const note = tx.note?.trim()
  if (!note) return null
  return learned?.[note.toLowerCase()] ?? categoryFromRules(note)
}

/**
 * "Gastos sin categoría": los gastos de los últimos 60 días que quedaron en "Otros". Se categorizan con un toque
 * (y Racha aprende el comercio para los próximos SMS). Si las reglas reconocen el comercio, lo sugiere.
 */
export function OthersCard() {
  const { txs, profile } = useData()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  // Últimos 60 días (al empezar el mes también se ven los del mes pasado)
  const since = addDays(todayStr(), -60)
  const learned = profile.smsCapture?.merchantCategories
  const others = useMemo(() => txs.filter((t) => t.type === 'gasto' && t.categoryId === 'otros_g' && t.date >= since), [txs, since])
  const withSuggestion = others.filter((t) => suggest(t, learned))
  if (!others.length) return null
  const total = others.reduce((s, t) => s + t.amount, 0)

  const applyAll = async () => {
    if (busy) return
    setBusy(true)
    for (const t of withSuggestion) await setTxCategory(t, suggest(t, learned)!)
    setBusy(false)
  }

  return (
    <>
      <motion.button
        type="button"
        whileTap={{ scale: 0.98 }}
        onClick={() => setOpen(true)}
        className="mt-4 flex w-full items-center gap-3 rounded-3xl bg-card p-4 text-left"
      >
        <span className="text-2xl">📦</span>
        <span className="min-w-0 flex-1 text-sm">
          <b>
            {others.length} {others.length === 1 ? 'gasto' : 'gastos'} sin categoría
          </b>
          <span className="block text-muted">
            {money(total)} en "Otros"
            {withSuggestion.length > 0 ? ` · ${withSuggestion.length} con sugerencia` : ''}
          </span>
        </span>
        <ChevronRight className="text-muted" />
      </motion.button>

      <Sheet open={open && others.length > 0} onClose={() => setOpen(false)} title="Gastos sin categoría">
        <p className="-mt-1 mb-3 text-sm text-muted">Toca la categoría de cada uno. Racha recuerda el comercio y los próximos llegan ya ordenados.</p>
        <div className="flex flex-col gap-3">
          {others.map((t) => (
            <OtherRow key={t.id} tx={t} suggested={suggest(t, learned)} />
          ))}
        </div>
        {withSuggestion.length > 0 && (
          <SheetFooter>
            <button
              type="button"
              disabled={busy}
              onClick={applyAll}
              className="grad w-full rounded-2xl py-3.5 text-lg font-black text-white disabled:opacity-50"
            >
              ✨ Aplicar {withSuggestion.length} {withSuggestion.length === 1 ? 'sugerencia' : 'sugerencias'}
            </button>
          </SheetFooter>
        )}
      </Sheet>
    </>
  )
}

function OtherRow({ tx, suggested }: { tx: Transaction; suggested: string | null }) {
  const { profile, currencyOf } = useData()
  const cats = categoriesFor('gasto', profile.customCategories).filter((c) => c.id !== 'otros_g')
  // La sugerida primero
  const ordered = suggested ? [...cats.filter((c) => c.id === suggested), ...cats.filter((c) => c.id !== suggested)] : cats
  return (
    <div className="rounded-2xl bg-card2 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <b className="truncate">{tx.note || 'Gasto'}</b>
        <span className="shrink-0 font-black text-bad tabular-nums">−{money(tx.amount, { currency: currencyOf(tx.accountId) })}</span>
      </div>
      <p className="text-xs text-muted">{dayLabel(tx.date)}</p>
      <div className="no-scrollbar -mx-3 mt-2 flex gap-1.5 overflow-x-auto px-3">
        {ordered.map((c) => {
          const isSuggested = c.id === suggested
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => void setTxCategory(tx, c.id)}
              className={`flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold ${
                isSuggested ? 'bg-accent text-white' : 'border border-line bg-card'
              }`}
            >
              {isSuggested && '✨ '}
              {categoryOf(c.id, profile.customCategories).emoji} {c.name}
            </button>
          )
        })}
      </div>
    </div>
  )
}
