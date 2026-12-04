import { useState } from 'react'
import { useData } from '../lib/data'
import { attackOrder, freedExtra, pendingFreed, simulate, toSimDebts } from '../lib/debts'
import { decideFreedDebt } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { money } from '../lib/format'
import { BigButton, Sheet } from './ui'

/**
 * Al liquidar una deuda con un plan activo: ¿su cuota sigue en la bola de nieve (se suma a la siguiente deuda)
 * o vuelve a tu bolsillo? Se pregunta una vez por deuda; la respuesta queda en el plan (debtPlan.freed).
 */
export function SnowballPrompt() {
  const { debts, profile, userId, convert } = useData()
  const [busy, setBusy] = useState(false)
  /** "Decidir después": no vuelve a salir hasta que reabras la app */
  const [later, setLater] = useState<string[]>([])
  const plan = profile.debtPlan
  const done = pendingFreed(debts, plan).find((d) => !later.includes(d.id))
  if (!plan || !done) return null

  const active = debts.filter((d) => d.balance > 0)
  const next = attackOrder(
    active.map((d) => ({ ...d, balance: convert(d.balance, d.currency), rate: d.annualRate ?? 0 })),
    plan.strategy,
  )[0]
  const nextDebt = active.find((d) => d.id === next?.id)
  const freedMain = convert(done.monthlyPayment, done.currency)
  // Lo que recibiría la siguiente en el próximo pago del plan, sin y con esta cuota liberada (moneda principal)
  const sim = toSimDebts(active, convert)
  const base = plan.extra + freedExtra(debts, plan, convert)
  const nowPay = next ? (simulate(sim, base, plan.strategy).schedule[0]?.[next.id] ?? 0) : 0
  const thenPay = next ? (simulate(sim, base + freedMain, plan.strategy).schedule[0]?.[next.id] ?? 0) : 0

  const decide = async (choice: 'sigue' | 'bolsillo') => {
    if (busy) return
    setBusy(true)
    await decideFreedDebt(userId, done.id, choice)
    celebrate.emit({
      kind: 'info',
      text: choice === 'sigue' ? `⛄ La bola crece: ${money(freedMain)} más para ${nextDebt?.name ?? 'tu siguiente deuda'}` : `${money(freedMain)} vuelven a tu bolsillo cada mes`,
    })
    setBusy(false)
  }

  return (
    // Cerrar sin elegir no decide nada: vuelve a preguntar la próxima vez que abras la app
    <Sheet open onClose={() => setLater((l) => [...l, done.id])} title={`¡Terminaste ${done.name}! ${done.emoji}`}>
      <p className="text-sm">
        Le pagabas <b>{money(done.monthlyPayment, { currency: done.currency })}</b> al mes de cuota. ¿Qué hacemos con esa plata?
      </p>
      <div className="mt-4 flex flex-col gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => decide('sigue')}
          className="rounded-3xl border-2 border-accent bg-accent/15 p-4 text-left"
        >
          <p className="font-black">⛄ Seguir con la bola de nieve</p>
          <p className="mt-1 text-sm text-muted">
            {nextDebt ? (
              <>
                Se suma a <b className="text-ink">{nextDebt.name}</b>: desde el próximo pago le pagarías <b className="text-ink">{money(thenPay)}</b> al mes en
                vez de {money(nowPay)}. Terminas antes.
              </>
            ) : (
              'Se suma a tu siguiente deuda y terminas antes.'
            )}
          </p>
        </button>
        <button type="button" disabled={busy} onClick={() => decide('bolsillo')} className="rounded-3xl border-2 border-line bg-card p-4 text-left">
          <p className="font-black">👛 Devolverla a mi bolsillo</p>
          <p className="mt-1 text-sm text-muted">Esos {money(freedMain)} al mes quedan libres para tus gastos. Tus otras deudas siguen con su plan.</p>
        </button>
      </div>
      <div className="mt-3">
        <BigButton variant="ghost" onClick={() => setLater((l) => [...l, done.id])} disabled={busy}>
          Decidir después
        </BigButton>
      </div>
    </Sheet>
  )
}
