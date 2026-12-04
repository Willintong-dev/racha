/**
 * Bolsillos: la plata que pasas a un bolsillo baja "Te queda" (y la que sacas lo sube), lo que pasa dentro del
 * bolsillo no cuenta para gastar, y los saldos de las cuentas siguen cuadrando.
 * Ejecutar: esbuild tests/pockets.test.ts --bundle --platform=node --outfile=pockets.test.mjs --format=esm --external:fake-indexeddb && node pockets.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Account, type Transaction } from '../src/lib/db'
import { computeBalances, monthBalance, pocketIds, spendView, variableByDay } from '../src/lib/finance'
import { createPocket, setAccountPocket } from '../src/lib/actions'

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
