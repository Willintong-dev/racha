/**
 * Pruebas de "¿Racha cuadra con el banco?" (reconcile.ts, funciones puras).
 * Ejecutar: esbuild tests/reconcile.test.ts --bundle --platform=node --outfile=reconcile.test.mjs --format=esm && node reconcile.test.mjs
 */
import type { Account, Transaction } from '../src/lib/db'
import { bankCheck, carriedOver, reconcileId } from '../src/lib/reconcile'
import { computeBalances } from '../src/lib/finance'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.005

let n = 0
const tx = (type: Transaction['type'], amount: number, date: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: 't' + ++n,
  userId: 'u',
  type,
  amount,
  accountId: 'cur',
  date,
  createdAt: 1000 + n,
  ...extra,
})
const acc = (id: string, extra: Partial<Account> = {}): Account => ({
  id, userId: 'u', name: id, type: 'banco', initialBalance: 0, isPrimary: id === 'cur', currency: 'QAR', color: '#000', archived: false, createdAt: 0, ...extra,
})
const sms = (type: Transaction['type'], amount: number, date: string, time: string, kind: 'current' | 'saving', balances: Transaction['bankBalances'], extra: Partial<Transaction> = {}) =>
  tx(type, amount, date, { source: 'sms', time, bankKind: kind, bankBalances: balances, ...extra })
const checkpoint = (date: string, time: string, balances: Transaction['bankBalances'], extra: Partial<Transaction> = {}) =>
  tx('ajuste', 0, date, { source: 'sms', time, bankKind: 'saving', bankBalances: balances, checkpoint: true, note: 'Entre tus cuentas', ...extra })

const CUR = acc('cur')

// --- El caso real: la corriente ya tenía 158.92 antes del salario (Racha empezó en 0) ---
{
  const salary = sms('ingreso', 14500, '2026-11-25', '17:32', 'saving', { saving: 14500 }, { categoryId: 'salario' })
  const own = checkpoint('2026-11-25', '17:56', { saving: 0, current: 14658.92 })
  const spent = [
    sms('gasto', 13000, '2026-11-26', '10:00', 'current', { current: 1658.92 }),
    sms('gasto', 10, '2026-11-30', '20:25', 'current', { current: 1648.92 }),
  ]
  const txs = [salary, ...spent]
  const c = bankCheck(CUR, txs, [own])!
  ok(!!c, 'hay saldos del banco para la corriente')
  ok(near(c.racha, 1490) && near(c.bank, 1648.92), `Racha 1,490 vs banco 1,648.92 (${c.racha} / ${c.bank})`)
  ok(near(c.diff, 158.92) && !c.matches, `diferencia = los 158.92 que había antes (${c.diff})`)
  ok(c.at.date === '2026-11-30' && c.at.time === '20:25' && c.at.key === spent[1].id, 'el saldo más reciente: el SMS de hoy 20:25')
  ok(reconcileId('cur', c) === `adj_cur_${spent[1].id}`, 'id del ajuste fijo: adj_<cuenta>_<SMS>')

  // "Ya lo tenía de antes → Ajustar": con el ajuste, cuadra
  const adj = tx('ajuste', c.diff, c.at.date, { id: reconcileId('cur', c), note: 'Ajuste con tu banco', createdAt: 9999 })
  const after = bankCheck(CUR, [...txs, adj], [own])!
  ok(after.matches && near(after.diff, 0), `con el ajuste cuadra (${after.diff})`)

  // Solo el punto de control (antes de cualquier compra): ahorro 0 + corriente 14,658.92 vs Racha 14,500
  const early = bankCheck(CUR, [salary], [own])!
  ok(near(early.bank, 14658.92) && near(early.diff, 158.92) && early.at.key === own.id, `con el traspaso propio ya se ve la diferencia (${early.bank} / ${early.diff})`)

  // Lo que venía de antes del periodo, para "Este mes"
  const carried = carriedOver({ accounts: [CUR], txs: [...txs, adj], checkpoints: [own], balances: computeBalances([CUR], [...txs, adj]), main: 'QAR', periodStart: '2026-11-25' })
  ok(carried.length === 1 && near(carried[0].before, 158.92) && near(carried[0].total, 1648.92) && carried[0].where === 'En tu banco', `"Este mes": 158.92 venían de antes (${JSON.stringify(carried)})`)
  // Un ajuste negativo del periodo ya se resta en "Te queda": no baja lo "de antes"
  const negAdj = tx('ajuste', -20, '2026-11-30', { id: 'adj_neg', createdAt: 10000 })
  const all2 = [...txs, adj, negAdj]
  const carried2 = carriedOver({ accounts: [CUR], txs: all2, checkpoints: [own], balances: computeBalances([CUR], all2), main: 'QAR', periodStart: '2026-11-25' })
  ok(carried2.length === 1 && near(carried2[0].before, 138.92), `ajustes del periodo se netean: +158.92 − 20 = 138.92 de antes (${carried2[0]?.before})`)
  const negOld = tx('ajuste', -20, '2026-11-20', { id: 'adj_negold', createdAt: 10001 })
  const all3 = [...txs, adj, negOld]
  const carried3 = carriedOver({ accounts: [CUR], txs: all3, checkpoints: [own], balances: computeBalances([CUR], all3), main: 'QAR', periodStart: '2026-11-25' })
  ok(carried3.length === 1 && near(carried3[0].before, 138.92), `uno de antes del periodo sí (${carried3[0]?.before})`)
}

// --- Ahorro y corriente en la misma cuenta de Racha: se suman ---
{
  const salary = sms('ingreso', 1000, '2026-11-25', '09:00', 'saving', { saving: 3000 }, { categoryId: 'salario' })
  const buy = sms('gasto', 100, '2026-11-26', '12:00', 'current', { current: 400 })
  const c = bankCheck(acc('cur', { initialBalance: 2500 }), [salary, buy], [])!
  ok(near(c.bank, 3400) && near(c.racha, 3400) && c.matches, `ahorro 3,000 + corriente 400 = 3,400 = Racha (${c.bank} / ${c.racha})`)
}
{
  // Ahorro emparejado a otra cuenta de Racha: cada una ve solo lo suyo
  const salary = sms('ingreso', 1000, '2026-11-25', '09:00', 'saving', { saving: 1000 }, { categoryId: 'salario', accountId: 'sav' })
  const buy = sms('gasto', 100, '2026-11-26', '12:00', 'current', { current: 400 })
  const cur = bankCheck(acc('cur', { initialBalance: 500 }), [salary, buy], [])!
  const sav = bankCheck(acc('sav'), [salary, buy], [])!
  ok(near(cur.bank, 400) && near(sav.bank, 1000) && cur.matches && sav.matches, `cuentas separadas: corriente 400, ahorro 1,000 (${cur.bank} / ${sav.bank})`)
}

// --- Un SMS viejo reenviado no le gana a uno más nuevo ---
{
  const newer = sms('gasto', 10, '2026-11-30', '20:25', 'current', { current: 990 })
  const older = sms('gasto', 50, '2026-11-28', '08:00', 'current', { current: 1000 }, { createdAt: 99999 }) // llegó después
  const c = bankCheck(acc('cur', { initialBalance: 1050 }), [newer, older], [])!
  ok(near(c.bank, 990) && c.at.key === newer.id, `gana el de fecha más reciente, no el que llegó último (${c.bank})`)
  ok(c.matches, `y cuadra (${c.racha})`)
}
{
  // Mismo día: manda la hora
  const a = sms('gasto', 10, '2026-11-30', '21:00', 'current', { current: 980 }, { createdAt: 1 })
  const b = sms('gasto', 10, '2026-11-30', '09:00', 'current', { current: 990 }, { createdAt: 2 })
  ok(bankCheck(acc('cur', { initialBalance: 1000 }), [a, b], [])!.bank === 980, 'mismo día: gana la hora más tarde')
}

// --- Un movimiento a mano con fecha posterior al SMS no crea una diferencia falsa ---
{
  const buy = sms('gasto', 100, '2026-11-30', '20:25', 'current', { current: 900 })
  const manual = tx('gasto', 30, '2026-12-01', { createdAt: 50000 })
  const c = bankCheck(acc('cur', { initialBalance: 1000 }), [buy, manual], [])!
  ok(near(c.racha, 900) && c.matches, `gasto a mano de mañana: no cuenta contra el saldo del banco de hoy (${c.racha})`)
  // El gasto que faltaba, anotado con la fecha del SMS, sí cuenta (es la diferencia que explica)
  const missing = tx('gasto', 25, '2026-11-30', { createdAt: 60000 })
  const c2 = bankCheck(acc('cur', { initialBalance: 1000 }), [buy, missing], [])!
  ok(near(c2.diff, 25), `gasto anotado el mismo día del SMS: cuenta (${c2.diff})`)
}

// --- Legado: bankBalance sin bankKind ---
{
  const oldSalary = tx('ingreso', 500, '2026-11-25', { source: 'sms', categoryId: 'salario', bankBalance: 500 })
  const oldBuy = tx('gasto', 20, '2026-11-26', { source: 'sms', categoryId: 'mercado', bankBalance: 180 })
  const c = bankCheck(acc('cur', { initialBalance: 200 }), [oldSalary, oldBuy], [])!
  ok(near(c.bank, 680) && near(c.racha, 680) && c.matches, `legado: salario = ahorro (500), compra = corriente (180) (${c.bank})`)
}

// --- Sin datos, diferencias chicas, "por revisar" ---
{
  ok(bankCheck(CUR, [tx('gasto', 10, '2026-11-30')], []) === null, 'sin saldos del banco: null')
  ok(bankCheck(acc('cash', { type: 'efectivo' }), [sms('gasto', 10, '2026-11-30', '10:00', 'current', { current: 5 })], []) === null, 'otra cuenta sin saldos emparejados: null')
  const c = bankCheck(acc('cur', { initialBalance: 100.5 }), [sms('gasto', 10, '2026-11-30', '10:00', 'current', { current: 90 })], [])!
  ok(c.matches && near(c.diff, -0.5), 'diferencia menor a 1: cuadra')
  const pend = sms('gasto', 10, '2026-12-01', '10:00', 'current', { current: 1 }, { pending: true })
  ok(bankCheck(acc('cur', { initialBalance: 100 }), [sms('gasto', 10, '2026-11-30', '10:00', 'current', { current: 90 })], [pend])!.bank === 90, 'un "por revisar" no aporta saldo')
}

console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exit(1)
