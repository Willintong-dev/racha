import { useState } from 'react'
import type { Transaction } from '../lib/db'
import { useData } from '../lib/data'
import { intoPocket, resolveOwnRoute } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { money } from '../lib/format'

/** Nombre de una cuenta del banco en una ruta (igual que routeName en ingest-sms) */
export const routeName = (l: string) => (l === 'saver' ? 'Regular Saver' : l === 'savings' ? 'Savings' : l === 'current' ? 'Current' : l)

/**
 * "¿A dónde fue esta plata?": un traspaso entre tus cuentas del banco cuya ruta Racha aún no conoce. Lo que elijas
 * se recuerda para esa ruta (y la ruta al revés), así el siguiente SMS igual entra solo.
 */
export function OwnRouteAsk({ tx }: { tx: Transaction }) {
  const { userId, accounts, currencyOf } = useData()
  const [busy, setBusy] = useState(false)
  const [naming, setNaming] = useState(false)
  const route = tx.ownRoute!
  const [name, setName] = useState(route.to === 'saver' || route.from === 'saver' ? 'Regular Saver' : 'Ahorros')
  const cur = currencyOf(tx.accountId)
  const pockets = accounts.filter((a) => a.pocket && !a.archived && a.currency === cur)
  // Sale de la cuenta de ahorro hacia la de gastar: el bolsillo es de donde sale
  const out = !intoPocket(route)

  const pick = async (choice: 'gastar' | string | { nuevo: string }, label: string) => {
    if (busy) return
    setBusy(true)
    const r = await resolveOwnRoute(userId, tx, choice)
    setBusy(false)
    if (!r) return
    celebrate.emit({
      kind: 'info',
      text:
        choice === 'gastar'
          ? `Listo: ${routeName(route.from)} → ${routeName(route.to)} sigue siendo plata para gastar`
          : `Listo: ${routeName(route.from)} → ${routeName(route.to)} ${out ? 'sale del' : 'va al'} bolsillo ${label}. La próxima vez lo hago solo`,
    })
  }

  const chip = 'rounded-xl bg-card px-3 py-2 text-sm font-extrabold disabled:opacity-50'
  return (
    <div className="min-w-0 flex-1 p-3">
      <p className="font-black">
        🔁 {money(tx.amount, { currency: cur })} · {routeName(route.from)} → {routeName(route.to)}
      </p>
      <p className="text-sm text-muted">¿A dónde fue esta plata? Lo recuerdo para la próxima.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => pick('gastar', '')} className={chip}>
          🏦 Sigue para gastar
        </button>
        {pockets.map((p) => (
          <button key={p.id} type="button" disabled={busy} onClick={() => pick(p.id, p.name)} className={chip}>
            👛 {out ? 'Sale de' : 'A'} {p.name}
          </button>
        ))}
        {!naming && (
          <button type="button" disabled={busy} onClick={() => setNaming(true)} className={chip}>
            ➕ Nuevo bolsillo
          </button>
        )}
      </div>
      {naming && (
        <div className="mt-2 flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Nombre del bolsillo"
            className="min-w-0 flex-1 rounded-xl bg-card px-3 py-2 text-sm font-bold outline-none"
          />
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => pick({ nuevo: name.trim() }, name.trim())}
            className="grad rounded-xl px-4 py-2 text-sm font-extrabold text-white disabled:opacity-50"
          >
            Crear
          </button>
        </div>
      )}
    </div>
  )
}
