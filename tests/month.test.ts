/**
 * Pruebas del balance del mes.
 * Ejecutar: esbuild tests/month.test.ts --bundle --platform=node --outfile=month.test.mjs --format=esm && node month.test.mjs
 */
import type { Account, Debt, Transaction } from '../src/lib/db'
import { makeLimitOf, makeToMain, monthBalance, overLimitDays, rateOf, variableByDay } from '../src/lib/finance'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const near = (a: number | undefined, b: number, tol = 0.01) => a !== undefined && Math.abs(a - b) < tol

let n = 0
const tx = (type: Transaction['type'], amount: number, date: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: 't' + n++,
  userId: 'u',
  type,
  amount,
  accountId: 'cop',
  date,
  createdAt: n,
  ...extra,
})
const acc = (id: string, currency: string): Account => ({
  id, userId: 'u', name: id, type: 'banco', initialBalance: 0, isPrimary: id === 'cop', currency, color: '#000', archived: false, createdAt: 0,
})
const accounts = [acc('cop', 'COP'), acc('usd', 'USD')]
const rates = { USD: 4000 }
const toMain = makeToMain(accounts, 'COP', rates)
const convert = (a: number, code: string) => {
  const r = rateOf(code, 'COP', rates)
  return r ? a * r : 0
}
const debt = (monthlyPayment: number, currency = 'COP', balance = 1000000): Debt => ({
  id: 'd' + n++, userId: 'u', name: 'Tarjeta', emoji: '💳', currency, originalBalance: balance, balance, monthlyPayment,
  dueDay: 15, payFromAccountId: 'cop', createdAt: 0,
})

// Noviembre 2026 (mes calendario, sin día de pago). Hoy = 15.
const T = '2026-11-15'
const profile = {
  monthlyIncome: 3_000_000,
  savingsPct: 10,
  fixedExpenses: [
    { id: 'f1', name: 'Arriendo', emoji: '🔑', amount: 1_000_000, categoryId: 'arriendo' },
    { id: 'f2', name: 'Internet', emoji: '🌐', amount: 100_000, categoryId: 'servicios' },
  ],
}
const run = (txs: Transaction[], extra: Record<string, unknown> = {}, today = T, ds: Debt[] = []) =>
  monthBalance({ profile: { ...profile, ...extra }, debts: ds, txs, toMain, convert, today })
const salary = (amount = 3_000_000, date = '2026-11-01') => tx('ingreso', amount, date, { categoryId: 'salario' })

// --- Antes de que llegue el sueldo: cuenta con el ingreso mensual esperado ---
let b = run([tx('gasto', 300_000, '2026-11-03', { categoryId: 'comida' }), tx('gasto', 200_000, '2026-11-10')])!
ok(!b.salaryArrived && near(b.incomeUsed, 3_000_000), `sin sueldo registrado usa el esperado (${b.incomeUsed})`)
ok(near(b.saving, 300_000) && near(b.budget, 2_700_000), `para gastar = ingreso − ahorro = 2.700.000 (${b.budget})`)
ok(near(b.remaining, 2_200_000), `los fijos sin pagar NO se restan: te quedan 2.200.000 (${b.remaining})`)
ok(near(b.duePending, 1_100_000) && b.due.every((d) => !d.paid), `por pagar: arriendo + internet = 1.100.000 (${b.duePending})`)
ok(b.status === 'verde', `verde (${b.status})`)
ok(b.daysInMonth === 30 && b.day === 15 && b.daysLeft === 16, `días: ${b.day}/${b.daysInMonth}, quedan ${b.daysLeft}`)
ok(b.perDayLeft === Math.floor(2_200_000 / 16), `puedes gastar ${b.perDayLeft}/día`)

// --- Con sueldo: lo que entró − todo lo que salió ---
b = run([
  salary(),
  tx('gasto', 950_000, '2026-11-02', { categoryId: 'arriendo', note: 'Cheque 1000002' }),
  tx('gasto', 50_000, '2026-11-02', { categoryId: 'comida' }),
  tx('gasto', 400_000, '2026-11-03', { oneOff: true }),
  tx('pago_deuda', 200_000, '2026-11-15', { debtId: 'x' }),
  tx('transferencia', 500_000, '2026-11-04', { toAccountId: 'usd', toAmount: 125 }),
  tx('ajuste', -80_000, '2026-11-04'),
])!
ok(b.salaryArrived && near(b.incomeUsed, 3_000_000), 'con sueldo usa lo que entró')
ok(near(b.fixedSpent, 950_000) && near(b.variableSpent, 50_000) && near(b.oneOffSpent, 400_000) && near(b.debtPaid, 200_000), 'desglose de lo que salió')
ok(near(b.totalOut, 1_680_000) && near(b.adjustOut, 80_000), `transferencias no cuentan; el ajuste negativo (gasto sin anotar) sí (${b.totalOut})`)
ok(near(b.remaining, 1_020_000), `te quedan 3.000.000 − 300.000 − 1.680.000 = 1.020.000 (${b.remaining})`)
const arr = b.due.find((d) => d.id === 'f1')!
ok(arr.paid && near(arr.paidAmount!, 950_000), 'el arriendo quedó pagado con lo real (950.000)')
ok(near(b.duePending, 100_000), `solo falta internet (${b.duePending})`)
ok(b.status === 'verde', 'el pago único resta pero no pone en rojo si alcanza')

// --- Ingresos extra antes del sueldo se suman al esperado ---
b = run([tx('ingreso', 75, '2026-11-02', { categoryId: 'otros_i' })])!
ok(!b.salaryArrived && near(b.incomeUsed, 3_000_075), `extra + esperado (${b.incomeUsed})`)
// Un ingreso de al menos la mitad del mensual cuenta como sueldo aunque no tenga categoría
b = run([tx('ingreso', 2_000_000, '2026-11-01')])!
ok(b.salaryArrived && near(b.incomeUsed, 2_000_000), 'sueldo detectado por monto')

// --- Rojo ---
b = run([salary(1_000_000), tx('gasto', 1_200_000, '2026-11-05')])!
ok(b.status === 'rojo' && near(b.remaining, -500_000) && b.perDayLeft === 0, `gastaste más de lo que entró → rojo (${b.remaining})`)
// Amarillo: hoy pasaste el límite del día
b = run([salary(), tx('gasto', 500_000, T)])!
ok(b.status === 'amarillo', `hoy pasaste el límite → amarillo (${b.status}, límite ${b.todayLimit})`)

// --- Solo este periodo y hasta hoy ---
b = run([salary(), tx('gasto', 999_999, '2026-10-31'), tx('gasto', 999_999, '2026-11-20'), tx('gasto', 10_000, '2026-11-15')])!
ok(near(b.totalOut, 10_000), `ignora otros meses y fechas futuras (${b.totalOut})`)

// --- Multimoneda ---
b = run([salary(), tx('gasto', 100, '2026-11-10', { accountId: 'usd' }), tx('gasto', 100_000, '2026-11-10')])!
ok(near(b.variableSpent, 500_000), `100 USD × 4000 + 100.000 COP = 500.000 (${b.variableSpent})`)

// --- Por pagar: suscripciones de la misma categoría, presupuestos y deudas ---
{
  const subs = {
    fixedExpenses: [
      { id: 'n', name: 'Netflix', emoji: '📺', amount: 25, categoryId: 'suscripciones' },
      { id: 's', name: 'Spotify', emoji: '📺', amount: 12, categoryId: 'suscripciones' },
      { id: 'm', name: 'Mercado', emoji: '🛒', amount: 2000, categoryId: 'mercado' },
    ],
  }
  const d = debt(200_000)
  let x = run([salary(), tx('gasto', 25, '2026-11-05', { categoryId: 'suscripciones', note: 'SPOTIFY AB' })], subs, T, [d])!
  ok(x.due.find((i) => i.id === 's')!.paid && !x.due.find((i) => i.id === 'n')!.paid, 'el nombre del comercio decide cuál se pagó')
  ok(!x.due.some((i) => i.id === 'm'), 'los presupuestos (mercado) no salen en por pagar')
  ok(x.due.some((i) => i.id === `debt:${d.id}` && !i.paid), 'la cuota de la deuda sale por pagar')
  x = run([salary(), tx('gasto', 24, '2026-11-05', { categoryId: 'suscripciones' }), tx('pago_deuda', 200_000, '2026-11-06', { debtId: d.id })], subs, T, [d])!
  ok(x.due.find((i) => i.id === 'n')!.paid, 'sin nombre: el de monto más parecido')
  ok(x.due.find((i) => i.id === `debt:${d.id}`)!.paid, 'abonar a la deuda la marca pagada')
  x = run([salary()], subs, T, [debt(200_000, 'COP', 0)])!
  ok(!x.due.some((i) => i.id.startsWith('debt:')), 'deudas liquidadas no salen')
}

// --- Sin ingreso ---
ok(run([], { monthlyIncome: undefined }) === undefined, 'sin ingreso → undefined')
ok(run([], { monthlyIncome: 0 }) === undefined, 'ingreso 0 → undefined')

// --- Bordes ---
b = run([salary(3_000_000, '2026-02-01'), tx('gasto', 50_000, '2026-02-28')], {}, '2026-02-28')!
ok(b.daysInMonth === 28 && b.daysLeft === 1 && b.perDayLeft === 2_650_000, `último día de febrero: queda 1 día (${b.perDayLeft})`)
b = run([salary(), tx('gasto', 2_700_000, '2026-11-30')], {}, '2026-11-30')!
ok(b.remaining === 0 && b.status !== 'rojo', 'gastar exactamente lo que hay → te quedan 0, no rojo')

// --- De pago a pago + límite que se ajusta solo ---
{
  const P = { monthlyIncome: 930, savingsPct: 0, payday: 25 } // 930 para 25 nov – 24 dic (30 días) = 31/día
  const lim = (txs: Transaction[], today: string) => makeLimitOf({ profile: P, txs, toMain })(today)
  const sal = tx('ingreso', 930, '2026-11-25', { categoryId: 'salario' })
  ok(lim([], '2026-11-25') === 31, `día 1 sin sueldo aún: 930 esperados / 30 = 31 (${lim([], '2026-11-25')})`)
  ok(lim([sal], '2026-11-25') === 31, 'con el sueldo registrado, igual')
  ok(lim([sal], '2026-12-05') === Math.floor(930 / 20), `sin gastar 10 días sube a ${Math.floor(930 / 20)}`)
  const big = [sal, tx('gasto', 330, '2026-11-25')]
  ok(lim(big, '2026-11-26') === Math.floor(600 / 29), `si te pasas, baja a ${Math.floor(600 / 29)} (${lim(big, '2026-11-26')})`)
  ok(lim(big, '2026-11-25') === 31, 'lo que gastas hoy no cambia el límite de hoy')
  ok(lim([sal, tx('gasto', 300, '2026-11-25', { categoryId: 'arriendo' })], '2026-11-26') === Math.floor(630 / 29), 'un fijo pagado baja el límite')
  ok(lim([sal, tx('gasto', 300, '2026-11-25', { oneOff: true })], '2026-11-26') === Math.floor(630 / 29), 'un pago único baja el límite')
  ok(lim([sal, tx('gasto', 2000, '2026-11-25')], '2026-11-30') === 0, 'si ya no queda nada, límite 0')
  ok(lim([sal, tx('gasto', 500, '2026-11-20')], '2026-11-25') === 31, 'lo del periodo anterior no cuenta')
  const two = [sal, tx('gasto', 40, '2026-11-25'), tx('gasto', 25, '2026-11-26')]
  const over = overLimitDays(variableByDay(two, toMain), makeLimitOf({ profile: P, txs: two, toMain }))
  ok(over.has('2026-11-25') && !over.has('2026-11-26'), `días en rojo con el límite de cada día (${[...over]})`)
  const withOnce = [sal, tx('gasto', 400, '2026-11-25', { oneOff: true })]
  ok(overLimitDays(variableByDay(withOnce, toMain), makeLimitOf({ profile: P, txs: withOnce, toMain })).size === 0, 'un pago único no cuenta como "te pasaste"')
  ok(makeLimitOf({ profile: { dailyLimit: 50 }, txs: [], toMain })('2026-11-25') === 50, 'sin ingreso usa el límite fijo')

  const m = monthBalance({ profile: P, debts: [], txs: [sal, tx('gasto', 100, '2026-11-28'), tx('gasto', 20, '2026-12-01')], toMain, convert, today: '2026-12-01' })!
  ok(m.period.start === '2026-11-25' && m.period.end === '2026-12-24', `"Este mes" va del 25 al 24 (${m.period.start} – ${m.period.end})`)
  ok(m.daysInMonth === 30 && m.day === 7 && m.daysLeft === 24, `día ${m.day} de ${m.daysInMonth}, quedan ${m.daysLeft}`)
  ok(near(m.remaining, 810), 'cuenta lo gastado desde el 25 nov')
  ok(m.todayLimit === Math.floor(830 / 24) && near(m.spentToday, 20), `límite de hoy ${m.todayLimit} (sin contar lo de hoy)`)
}

// --- Caso real (2 dic 2026, CBQ): tiene que cuadrar con lo registrado ---
{
  const P = {
    monthlyIncome: 14500,
    savingsPct: 10,
    payday: 25,
    savings: [{ id: 'p:2026-11-25', kind: 'periodo' as const, date: '2026-11-25', end: '2026-12-24', amount: 0, createdAt: 0 }],
    fixedExpenses: [
      { id: 'a', name: 'Arriendo', emoji: '🔑', amount: 7500, categoryId: 'arriendo' },
      { id: 'i', name: 'Internet y celular', emoji: '🌐', amount: 400, categoryId: 'servicios' },
      { id: 'm', name: 'Mercado', emoji: '🛒', amount: 2000, categoryId: 'mercado' },
      { id: 't', name: 'Transporte', emoji: '🚌', amount: 500, categoryId: 'transporte' },
      { id: 'n', name: 'Netflix', emoji: '📺', amount: 25, categoryId: 'suscripciones' },
      { id: 's', name: 'Spotify', emoji: '📺', amount: 12, categoryId: 'suscripciones' },
      { id: 'd', name: 'Disney', emoji: '📺', amount: 25, categoryId: 'suscripciones' },
    ],
  }
  const g = (amount: number, date: string, categoryId: string, extra: Partial<Transaction> = {}) => tx('gasto', amount, date, { categoryId, ...extra })
  const real = [
    tx('ingreso', 14500, '2026-11-25', { categoryId: 'salario' }),
    g(398, '2026-11-25', 'ocio'), g(48, '2026-11-26', 'comida'), g(99, '2026-11-26', 'cuidado'), g(27, '2026-11-26', 'comida'),
    g(37, '2026-11-27', 'comida'), g(642.35, '2026-11-28', 'mercado'), g(9.22, '2026-11-28', 'transporte'), g(47.75, '2026-11-28', 'mercado'),
    tx('ingreso', 75, '2026-11-29', { categoryId: 'otros_i' }),
    g(12.87, '2026-11-29', 'transporte'), g(21.97, '2026-11-29', 'transporte'), g(149, '2026-11-29', 'compras'),
    g(25, '2026-11-30', 'transporte'), g(60, '2026-11-30', 'comida'), g(84.5, '2026-11-30', 'mercado'), g(73.25, '2026-11-30', 'mercado'),
    g(4.5, '2026-11-30', 'transporte'), g(24, '2026-11-30', 'compras'),
    g(4250, '2026-12-01', 'hogar', { oneOff: true, note: 'Cheque 1000001' }),
    g(7072, '2026-12-01', 'arriendo', { note: 'Cheque 1000002' }),
    tx('ingreso', 0.42, '2026-12-02', { categoryId: 'otros_i' }),
  ]
  const r = monthBalance({ profile: P, debts: [], txs: real, toMain, convert, today: '2026-12-02' })!
  ok(near(r.remaining, 1490.01), `te queda = lo registrado en la cuenta: 1.490,01 (${r.remaining})`)
  ok(near(r.duePending, 462), `por pagar: internet 400 + suscripciones 62 = 462 (${r.duePending})`)
  ok(r.due.find((d) => d.id === 'a')!.paid && near(r.due.find((d) => d.id === 'a')!.paidAmount!, 7072), 'arriendo pagado con el cheque de 7.072')
  ok(r.todayLimit === Math.floor(1490.01 / 23), `límite de hoy = 1.490 / 23 días = ${Math.floor(1490.01 / 23)} (${r.todayLimit})`)

  // Cuadrar con el banco (los 158.92 que ya había) y los puntos de control del banco NO cambian "Te queda"
  const withBank = [
    ...real,
    tx('ajuste', 0, '2026-11-25', { checkpoint: true, source: 'sms', bankKind: 'saving', bankBalances: { saving: 0, current: 14658.92 } }),
    tx('ajuste', 158.92, '2026-12-02', { id: 'adj_cop_x', note: 'Ajuste con tu banco' }),
  ]
  const r2 = monthBalance({ profile: P, debts: [], txs: withBank, toMain, convert, today: '2026-12-02' })!
  ok(near(r2.remaining, r.remaining) && near(r2.incomeUsed, r.incomeUsed) && near(r2.totalOut, r.totalOut), `ajuste y punto de control: te queda sigue en ${r.remaining} (${r2.remaining})`)
  ok(r2.todayLimit === r.todayLimit && r2.status === r.status, 'ajuste y punto de control: mismo límite de hoy y estado')

  // "Sumarlo a lo que te queda": lo de antes cuenta en ESTE periodo, sin volverse sueldo
  const r3 = monthBalance({ profile: { ...P, carryIn: { [r.period.start]: 158.92 } }, debts: [], txs: withBank, toMain, convert, today: '2026-12-02' })!
  ok(near(r3.remaining, r.remaining + 158.92) && near(r3.carryIn, 158.92) && r3.salaryArrived, `sumar lo de antes: te queda ${r.remaining} + 158.92 = ${r3.remaining}`)
  ok(r3.todayLimit === Math.floor((r.remaining + 158.92) / 23), `sumar lo de antes también sube el límite de hoy (${r3.todayLimit})`)
  const r4 = monthBalance({ profile: { ...P, carryIn: { '2026-10-25': 500 } }, debts: [], txs: withBank, toMain, convert, today: '2026-12-02' })!
  ok(near(r4.remaining, r.remaining) && r4.carryIn === 0, 'lo sumado a otro periodo no cuenta en este')

  // Ajuste NEGATIVO (el banco tenía menos): dentro del periodo es plata que salió sin anotarse → se resta
  const neg = [...real, tx('ajuste', -40.5, '2026-12-01', { id: 'adj_neg', note: 'Ajuste con tu banco' })]
  const r5 = monthBalance({ profile: P, debts: [], txs: neg, toMain, convert, today: '2026-12-02' })!
  ok(near(r5.remaining, r.remaining - 40.5) && near(r5.adjustOut, 40.5) && near(r5.totalOut, r.totalOut + 40.5), `ajuste negativo del periodo: te queda baja 40.50 (${r5.remaining})`)
  ok(r5.todayLimit === Math.floor((r.remaining - 40.5) / 23), `y baja el límite de hoy (${r5.todayLimit})`)
  ok(near(r5.variableSpent, r.variableSpent), 'no cuenta como gasto del día a día')
  const old = [...real, tx('ajuste', -40.5, '2026-11-20', { id: 'adj_old' })]
  const r6 = monthBalance({ profile: P, debts: [], txs: old, toMain, convert, today: '2026-12-02' })!
  ok(near(r6.remaining, r.remaining) && r6.adjustOut === 0, 'un ajuste negativo de antes del periodo no toca este')
  const offset = [...real, tx('ajuste', 500, '2026-11-27', { id: 'adj_p' }), tx('ajuste', -500, '2026-12-01', { id: 'adj_m' })]
  const r7 = monthBalance({ profile: P, debts: [], txs: offset, toMain, convert, today: '2026-12-02' })!
  ok(near(r7.remaining, r.remaining) && r7.adjustOut === 0, `+500 y luego −500 en la misma cuenta se compensan (${r7.remaining})`)
  const partial = [...real, tx('ajuste', 100, '2026-11-27', { id: 'adj_p2' }), tx('ajuste', -300, '2026-12-01', { id: 'adj_m2' })]
  const r8 = monthBalance({ profile: P, debts: [], txs: partial, toMain, convert, today: '2026-12-02' })!
  ok(near(r8.adjustOut, 200) && near(r8.remaining, r.remaining - 200), `+100 y −300: salen 200 netos (${r8.adjustOut})`)
  ok(Object.is(Math.round(-0.004 * 100) / 100, -0) && r.remaining === Math.round(r.remaining * 100) / 100, 'te queda viene redondeado a centavos')
}

console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exitCode = 1
