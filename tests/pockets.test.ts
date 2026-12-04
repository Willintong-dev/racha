/**
 * Bolsillos: la plata que pasas a un bolsillo baja "Te queda" (y la que sacas lo sube), lo que pasa dentro del
 * bolsillo no cuenta para gastar, y los saldos de las cuentas siguen cuadrando.
 * Ejecutar: esbuild tests/pockets.test.ts --bundle --platform=node --outfile=pockets.test.mjs --format=esm --external:fake-indexeddb && node pockets.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Account, type Transaction } from '../src/lib/db'
import { computeBalances, monthBalance, pocketIds, spendView, variableByDay } from '../src/lib/finance'
import { createPocket, resolveOwnRoute, setAccountPocket } from '../src/lib/actions'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

const acc = (x: Partial<Account>): Account => ({
  id: 'main',
  userId: 'u',
  name: 'Nómina',
  type: 'banco',
  initialBalance: 0,
  isPrimary: true,
  currency: 'COP',
  color: '#000',
  archived: false,
  createdAt: 1,
  ...x,
})
let n = 0
const tx = (x: Partial<Transaction>): Transaction => ({
  id: `t${++n}`,
  userId: 'u',
  type: 'gasto',
  amount: 0,
  accountId: 'main',
  date: '2026-12-02',
  createdAt: n,
  ...x,
})

async function main() {
  const accounts = [acc({}), acc({ id: 'viaje', name: 'Viaje', type: 'ahorro', isPrimary: false, pocket: true, parentId: 'main' })]
  const pockets = pocketIds(accounts)
  ok(pockets.size === 1 && pockets.has('viaje'), 'pocketIds: solo los bolsillos')

  const txs: Transaction[] = [
    tx({ type: 'ingreso', amount: 1_000_000, categoryId: 'salario', date: '2026-12-01' }),
    tx({ amount: 30_000, categoryId: 'comida' }),
    tx({ type: 'transferencia', amount: 200_000, toAccountId: 'viaje', toAmount: 200_000 }),
    tx({ type: 'transferencia', amount: 50_000, accountId: 'viaje', toAccountId: 'main', toAmount: 50_000 }),
    tx({ type: 'ingreso', amount: 1_000, accountId: 'viaje', categoryId: 'otros' }), // intereses del bolsillo
  ]
  const view = spendView(txs, pockets)
  const moves = view.filter((t) => t.pocketMove)
  ok(moves.length === 2, `dos movimientos de bolsillo (${moves.length})`)
  ok(moves[0].type === 'gasto' && moves[0].amount === 200_000 && moves[0].oneOff && !moves[0].toAccountId, 'al bolsillo: cuenta como salida de 200k')
  ok(moves[1].amount === -50_000 && moves[1].accountId === 'main', 'del bolsillo: salida negativa de 50k en la cuenta principal')
  ok(!view.some((t) => t.accountId === 'viaje'), 'lo de adentro del bolsillo (intereses) no cuenta para gastar')
  ok(spendView(txs, new Set()) === txs, 'sin bolsillos: los mismos movimientos')

  const toMain = (a: number) => a
  const m = monthBalance({ profile: { monthlyIncome: 1_000_000, payday: 1 }, debts: [], txs: view, toMain, convert: toMain, today: '2026-12-02' })!
  ok(m.pocketNet === 150_000, `neto a bolsillos 150k (${m.pocketNet})`)
  ok(m.remaining === 1_000_000 - 30_000 - 150_000, `te queda = 1M − 30k − 150k (${m.remaining})`)
  ok(m.variableSpent === 30_000 && m.oneOffSpent === 0, 'no se mezcla con el día a día ni con pagos únicos')
  ok((variableByDay(view, toMain, new Set()).get('2026-12-02') ?? 0) === 30_000, 'el límite diario no ve los bolsillos')

  const bal = computeBalances(accounts, txs)
  ok(bal.get('main') === 1_000_000 - 30_000 - 200_000 + 50_000 && bal.get('viaje') === 150_000 + 1_000, `saldos: ${bal.get('main')} / ${bal.get('viaje')}`)

  // Acciones
  const U = 'user-pk'
  const parent = acc({ id: 'nom', userId: U })
  await db.accounts.put(parent)
  const p = await createPocket(U, parent, '  Colchón ', 80_000)
  const saved = (await db.accounts.get(p.id))!
  ok(saved.pocket === true && saved.parentId === 'nom' && saved.name === 'Colchón' && saved.currency === 'COP' && saved.initialBalance === 80_000, 'createPocket: bolsillo dentro de la cuenta')
  await setAccountPocket(parent, true)
  ok(!(await db.accounts.get('nom'))!.pocket, 'la principal no puede ser bolsillo')
  const other = acc({ id: 'ah', userId: U, isPrimary: false })
  await db.accounts.put(other)
  await setAccountPocket(other, true)
  ok((await db.accounts.get('ah'))!.pocket === true, 'una cuenta aparte se marca como bolsillo')
  await setAccountPocket((await db.accounts.get('ah'))!, false)
  ok(!(await db.accounts.get('ah'))!.pocket, 'y se desmarca')

  // "¿A dónde fue esta plata?": se aprende la ruta y se aplica a los que esperaban
  {
    const U2 = 'user-route'
    const cbq = acc({ id: 'cbq', userId: U2, currency: 'QAR' })
    await db.accounts.put(cbq)
    await db.profiles.put({ userId: U2, name: 'Ana', avatar: 0, xp: 0, currency: 'QAR', onboarded: true })
    const ask = (id: string, from: string, to: string, amount: number): Transaction => ({
      id, userId: U2, type: 'transferencia', amount, toAmount: amount, accountId: 'cbq', date: '2026-12-04', createdAt: 1, source: 'sms', pending: true, ownRoute: { from, to },
    })
    await db.transactions.bulkPut([ask('a1', 'current', 'saver', 10), ask('a2', 'current', 'saver', 20), ask('a3', 'saver', 'current', 5), ask('a4', 'savings', 'current', 500)])
    const r = await resolveOwnRoute(U2, (await db.transactions.get('a1'))!, { nuevo: 'Regular Saver' })
    const pk = (await db.accounts.get(r!.target))!
    ok(pk.pocket === true && pk.parentId === 'cbq' && pk.name === 'Regular Saver' && pk.currency === 'QAR', 'nuevo bolsillo dentro de Commercial Bank')
    ok((await db.profiles.get(U2))!.smsCapture?.ownRoutes?.['current>saver'] === pk.id, 'aprende la ruta Current → Regular Saver')
    const [a1, a2, a3, a4] = await Promise.all(['a1', 'a2', 'a3', 'a4'].map((i) => db.transactions.get(i)))
    ok(!a1!.pending && !a1!.ownRoute && a1!.accountId === 'cbq' && a1!.toAccountId === pk.id, 'el que preguntó: Commercial Bank → bolsillo')
    ok(!a2!.pending && a2!.toAccountId === pk.id, 'el otro con la misma ruta también')
    ok(!a3!.pending && a3!.accountId === pk.id && a3!.toAccountId === 'cbq', 'el de la ruta al revés sale del bolsillo')
    ok(a4!.pending === true, 'otra ruta (la nómina) sigue esperando')
    await resolveOwnRoute(U2, a4!, 'gastar')
    ok(!(await db.transactions.get('a4')) && (await db.profiles.get(U2))!.smsCapture?.ownRoutes?.['savings>current'] === 'gastar', '"sigue para gastar": se borra y se aprende')
    const bal = computeBalances([cbq, pk], (await db.transactions.where('userId').equals(U2).toArray()).filter((t) => !t.pending))
    ok(bal.get('cbq') === -25 && bal.get(pk.id) === 25, `saldos: 10 + 20 − 5 al bolsillo (${bal.get('cbq')} / ${bal.get(pk.id)})`)
  }

  if (failures) {
    console.log(`${failures} FALLARON`)
    process.exit(1)
  }
  console.log('TODO OK')
}

main().catch((e) => {
  console.error('ERROR', e)
  process.exit(1)
})
