import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { FEATURES } from '../lib/features'
import { AnimatePresence, motion } from 'framer-motion'
import { useData } from '../lib/data'
import { withdrawSaving } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { pctSaving, savingsBalance, savingsDecision } from '../lib/finance'
import { currencySymbol, dayLabel, formatTyping, money, parseAmount } from '../lib/format'
import { AnimatedMoney, BigButton, Empty, NumPad, Page, Sheet } from '../components/ui'
import { periodLabel, SavingsChooser, useCurrentPeriod } from '../components/SavingsCard'

/**
 * Ahorro: el bolsillo VIRTUAL donde se junta lo que decides apartar cada periodo. El dinero nunca se mueve
 * en el banco: sigue en tus cuentas, Racha solo lo separa. "Usar ahorro" baja el bolsillo sin crear un gasto.
 */
export function Savings() {
  const { profile } = useData()
  const period = useCurrentPeriod()
  const [changing, setChanging] = useState(false)
  const [useOpen, setUseOpen] = useState(false)
  const navigate = useNavigate()

  const balance = savingsBalance(profile.savings)
  const current = savingsDecision(profile.savings, period.start)
  const history = [...(profile.savings ?? [])].sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1))

  return (
    <Page>
      {/* Con Deudas prendida, Ahorro no es pestaña: se vuelve con la flecha */}
      {FEATURES.debts && (
        <button type="button" onClick={() => navigate(-1)} className="-ml-2 p-2 text-muted" aria-label="Volver">
          <ArrowLeft />
        </button>
      )}
      <h1 className="text-2xl font-black">Ahorro</h1>

      <div className="mt-4 rounded-3xl border border-good/30 bg-gradient-to-br from-good/20 to-good/5 p-5 text-center">
        <p className="text-xs font-bold tracking-wider text-muted uppercase">🐷 Tu bolsillo de ahorro</p>
        <AnimatedMoney value={balance} className="mt-1 block text-5xl font-black text-good tabular-nums" />
        <p className="mt-2 text-xs text-muted">Es virtual: el dinero sigue en tus cuentas. Racha lo separa para que no lo gastes en el día a día.</p>
      </div>

      {/* Decisión del periodo actual */}
      <div className="mt-4 rounded-3xl bg-card p-4">
        <p className="text-xs font-bold tracking-wider text-muted uppercase">Este periodo · {periodLabel(period)}</p>
        <div className="mt-1 flex items-center justify-between gap-2">
          <p className="font-bold">
            {!current ? (
              <>
                Aún no decides <span className="text-muted">· se reserva el {profile.savingsPct ?? 0}% ({money(pctSaving(profile))})</span>
              </>
            ) : current.amount > 0 ? (
              <>
                Apartaste <span className="text-good">{money(current.amount)}</span>
              </>
            ) : (
              'Este mes no apartas'
            )}
          </p>
          {current && (
            <button type="button" onClick={() => setChanging((c) => !c)} className="shrink-0 text-sm font-bold text-accent">
              {changing ? 'Cancelar' : 'Cambiar'}
            </button>
          )}
        </div>
        <AnimatePresence initial={false}>
          {(!current || changing) && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="pt-3">
                <SavingsChooser period={period} onDone={() => setChanging(false)} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="mt-4">
        <BigButton variant="ghost" disabled={balance <= 0} onClick={() => setUseOpen(true)}>
          Usar ahorro
        </BigButton>
      </div>

      <h2 className="mt-6 mb-2 text-lg font-extrabold">Historial</h2>
      {history.length === 0 ? (
        <Empty emoji="🐷" title="Aún no hay ahorro" text="Cada periodo te preguntamos si apartas tu ahorro. Lo que apartes se junta aquí." />
      ) : (
        <div className="overflow-hidden rounded-3xl bg-card">
          {history.map((e) => (
            <div key={e.id} className="flex items-center gap-3 border-b border-white/5 px-4 py-3 last:border-0">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-white/5 text-lg">{e.kind === 'retiro' ? '💸' : e.amount > 0 ? '🐷' : '⏸️'}</span>
              <div className="min-w-0 flex-1">
                {e.kind === 'periodo' ? (
                  <>
                    <p className="truncate font-bold">{e.end ? periodLabel({ start: e.date, end: e.end }) : dayLabel(e.date)}</p>
                    <p className="text-xs text-muted">{e.amount > 0 ? 'Apartado del periodo' : 'No se ahorró'}</p>
                  </>
                ) : (
                  <>
                    <p className="truncate font-bold">Usaste ahorro{e.note ? ` · ${e.note}` : ''}</p>
                    <p className="text-xs text-muted">{dayLabel(e.date)}</p>
                  </>
                )}
              </div>
              <span className={`shrink-0 font-black tabular-nums ${e.kind === 'retiro' ? 'text-bad' : e.amount > 0 ? 'text-good' : 'text-muted'}`}>
                {e.kind === 'retiro' ? money(-e.amount, { sign: true }) : e.amount > 0 ? money(e.amount, { sign: true }) : '—'}
              </span>
            </div>
          ))}
        </div>
      )}

      <Sheet open={useOpen} onClose={() => setUseOpen(false)} title="Usar ahorro">
        {useOpen && <WithdrawForm balance={balance} onDone={() => setUseOpen(false)} />}
      </Sheet>
    </Page>
  )
}

function WithdrawForm({ balance, onDone }: { balance: number; onDone: () => void }) {
  const { profile, userId } = useData()
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const amount = parseAmount(value)
  const tooMuch = amount > balance + 0.005
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Baja tu bolsillo de ahorro (tienes {money(balance)}). No se registra como gasto: el dinero ya estaba en tus cuentas.
      </p>
      <p className={`text-center text-5xl font-black tabular-nums ${tooMuch ? 'text-bad' : ''}`}>
        <span className="mr-1 align-top text-2xl opacity-70">{currencySymbol(profile.currency)}</span>
        {formatTyping(value)}
      </p>
      {tooMuch && <p className="-mt-2 text-center text-sm font-bold text-bad">Solo tienes {money(balance)} ahorrado</p>}
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Motivo (ej: Emergencia médica)"
        maxLength={80}
        className="rounded-2xl border border-line bg-card2 px-4 py-3 font-bold"
      />
      <NumPad value={value} onChange={setValue} compact />
      <BigButton
        disabled={busy || amount <= 0 || tooMuch}
        onClick={async () => {
          setBusy(true)
          await withdrawSaving(userId, amount, note)
          celebrate.emit({ kind: 'info', text: `Usaste ${money(amount)} de tu ahorro` })
          onDone()
        }}
      >
        Usar {amount > 0 ? money(amount) : 'ahorro'}
      </BigButton>
    </div>
  )
}
