/**
 * Plan de deudas "bola de nieve": simulación (ejemplo del usuario 1M / 5M / 10M), tramos mes a mes, cuota liberada
 * que sigue o vuelve al bolsillo, monto de este mes, tasa E.A. y el abono que reutiliza el SMS del banco.
 * Ejecutar: esbuild tests/snowball.test.ts --bundle --platform=node --outfile=snowball.test.mjs --format=esm --external:fake-indexeddb && node snowball.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Debt, type DebtPlan, type Transaction } from '../src/lib/db'
import {
  annualFromMonthly,
  dueInfo,
  freedExtra,
  monthlyRate,
  pendingFreed,
  planSteps,
  planThisMonth,
  simulate,
  withBalance,
  type SimDebt,
} from '../src/lib/debts'
import { applyDebtPlan, decideFreedDebt, payDebt, removeDebtPlan } from '../src/lib/actions'
import { dueItems } from '../src/lib/finance'
import { todayStr } from '../src/lib/format'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const id = (x: number) => x
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol

const M = 1_000_000
const three = (r1 = 0, r2 = 0, r3 = 0): SimDebt[] => [
  { id: 'a', balance: 1 * M, payment: 100_000, rate: r1 },
  { id: 'b', balance: 5 * M, payment: 100_000, rate: r2 },
  { id: 'c', balance: 10 * M, payment: 100_000, rate: r3 },
]

const debt = (x: Partial<Debt>): Debt => ({
  id: 'd',
  userId: 'u',
  name: 'Deuda',
  emoji: '💳',
  currency: 'COP',
  originalBalance: 1000,
  balance: 1000,
  monthlyPayment: 100,
  dueDay: 15,
  payFromAccountId: 'a1',
  createdAt: 1000,
  ...x,
})

async function main() {
  // --- Ejemplo del usuario, sin intereses ---------------------------------------------------------
  {
    const r = simulate(three(), 50_000, 'bola')
    ok(r.feasible && r.months === 46, `bola +50k: libre en 46 meses (${r.months})`)
    ok(r.payoffMonth.get('a') === 7 && r.payoffMonth.get('b') === 24 && r.payoffMonth.get('c') === 46, `1M mes 7, 5M mes 24, 10M mes 46 (${[...r.payoffMonth.values()]})`)
    const steps = planSteps(r)
    const amounts = steps.map((s) => s.pays.map((p) => `${p.id}:${p.amount}`).join(','))
    ok(steps.length === 3, `3 tramos (${steps.length})`)
    ok(amounts[0] === 'a:150000,b:100000,c:100000', `tramo 1: 150k / 100k / 100k (${amounts[0]})`)
    ok(amounts[1] === 'b:250000,c:100000', `tramo 2: la cuota de 1M se suma → 250k / 100k (${amounts[1]})`)
    ok(amounts[2] === 'c:350000', `tramo 3: 350k a la de 10M (${amounts[2]})`)
    ok(steps[0].from === 1 && steps[0].to === 7 && steps[1].from === 8 && steps[1].to === 24 && steps[2].to === 46, 'tramos 1–7, 8–24, 25–46')

    const base = simulate(three(), 0, 'bola', false)
    ok(base.months === 100 && base.payoffMonth.get('b') === 50, `solo cuotas: 100 meses, la de 5M en el 50 (${base.months})`)
    const noExtra = simulate(three(), 0, 'bola')
    ok(noExtra.months === 54, `bola sin extra (solo pasar cuotas): 54 meses (${noExtra.months})`)
  }

  // --- Mes en que se liquida: el sobrante pasa a la siguiente ese mismo mes ------------------------
  {
    const r = simulate(
      [
        { id: 'x', balance: 120, payment: 100, rate: 0 },
        { id: 'y', balance: 1000, payment: 100, rate: 0 },
      ],
      50,
      'bola',
    )
    // Mes 1: x 150 → queda... x=120: paga 100 + 20 del pozo; sobran 30 que van a y (100 + 30)
    ok(near(r.schedule[0].x, 120) && near(r.schedule[0].y, 130), `mes de liquidar: x recibe 120 y el sobrante va a y (130) (${JSON.stringify(r.schedule[0])})`)
  }

  // --- Cuota 0, y deuda que nunca termina --------------------------------------------------------
  {
    const r = simulate(
      [
        { id: 'x', balance: 100, payment: 50, rate: 0 },
        { id: 'z', balance: 100, payment: 0, rate: 0 },
      ],
      0,
      'bola',
    )
    ok(r.feasible && r.payoffMonth.get('z') === 4, `cuota 0: la paga la bola cuando le llega (${r.payoffMonth.get('z')})`)
    const never = simulate([{ id: 'x', balance: 10 * M, payment: 100_000, rate: 12.68 }], 0, 'bola')
    ok(!never.feasible && never.months === Infinity, 'cuota que solo cubre el interés: no termina')
  }

  // --- Tasa E.A. ----------------------------------------------------------------------------------
  ok(near(monthlyRate(24) * 100, 1.8088, 0.001), `24% E.A. = 1,81% al mes (${(monthlyRate(24) * 100).toFixed(4)})`)
  ok(near(annualFromMonthly(2), 26.824, 0.001), `2% mensual = 26,82% E.A. (${annualFromMonthly(2).toFixed(3)})`)
  ok(near(monthlyRate(annualFromMonthly(2)) * 100, 2, 1e-9), 'mensual → E.A. → mensual vuelve igual')
  {
    const r = simulate([{ id: 'x', balance: 1000, payment: 2000, rate: 24 }], 0, 'bola')
    ok(near(r.totalInterest, 18.09), `intereses de un mes con 24% E.A. sobre 1000 = 18,09 (${r.totalInterest.toFixed(2)})`)
  }

  // --- Cuota liberada: sigue o vuelve al bolsillo -------------------------------------------------
  {
    const conv = (a: number) => a
    const plan: DebtPlan = { strategy: 'bola', extra: 50, appliedAt: 5000 }
    const done = debt({ id: 'a', balance: 0, monthlyPayment: 100, paidOffAt: 9000 })
    const old = debt({ id: 'o', balance: 0, monthlyPayment: 80, paidOffAt: 1000 })
    const next = debt({ id: 'b', balance: 5000, monthlyPayment: 100 })
    ok(
      pendingFreed([done, old, next], plan)
        .map((d) => d.id)
        .join() === 'a',
      'pregunta solo por la liquidada DESPUÉS de aplicar el plan',
    )
    ok(pendingFreed([done, debt({ id: 'z', balance: 0, paidOffAt: 9000 })], plan).length === 0, 'si era la última deuda no pregunta (no hay a dónde pasarla)')
    ok(pendingFreed([done, next], { ...plan, freed: { a: 'bolsillo' } }).length === 0, 'ya decidida: no vuelve a preguntar')
    ok(freedExtra([done, next], { ...plan, freed: { a: 'sigue' } }, conv) === 100, 'sigue: su cuota se suma al extra')
    ok(freedExtra([done, next], { ...plan, freed: { a: 'bolsillo' } }, conv) === 0, 'bolsillo: no se suma')
    ok(freedExtra([{ ...done, balance: 30 }, next], { ...plan, freed: { a: 'sigue' } }, conv) === 0, 'si la deuda vuelve a tener saldo, su cuota deja de sumarse')

    const T = todayStr()
    const sigue = planThisMonth([done, next], [], { ...plan, freed: { a: 'sigue' } }, conv, T)
    const bolsillo = planThisMonth([done, next], [], { ...plan, freed: { a: 'bolsillo' } }, conv, T)
    ok(sigue.get('b') === 250, `este mes, siguiendo la bola: 100 cuota + 50 extra + 100 liberados = 250 (${sigue.get('b')})`)
    ok(bolsillo.get('b') === 150, `este mes, al bolsillo: 100 + 50 = 150 (${bolsillo.get('b')})`)

    // Ya abonaste parte este mes: el monto del mes no cambia (se simula desde el saldo al empezar el mes)
    const paidTx: Transaction = { id: 'p1', userId: 'u', type: 'pago_deuda', debtId: 'b', amount: 100, accountId: 'a1', date: T, createdAt: 10_000 }
    const afterPay = planThisMonth([{ ...next, balance: 4900 }, done], [paidTx], { ...plan, freed: { a: 'sigue' } }, conv, T)
    ok(afterPay.get('b') === 250, `con 100 ya abonados el plan del mes sigue en 250 (${afterPay.get('b')})`)
    const info = dueInfo({ ...next, balance: 4900, planPayment: 250 }, [paidTx], T)
    ok(!info.paidThisMonth && info.remainingThisMonth === 150, `faltan 150 para lo de este mes (${info.remainingThisMonth})`)

    // "Por pagar" del mes usa el monto del plan
    const items = dueItems({ fixedExpenses: [] }, [{ ...next, balance: 4900, planPayment: 250 }], [paidTx], id, conv, { start: T.slice(0, 8) + '01', end: T }, T)
    const it = items.find((i) => i.id === 'debt:b')!
    ok(!it.paid && it.amount === 150, `Por pagar: lo que falta del plan, 150 (${it.amount}, pagado=${it.paid})`)
  }

  // --- Acciones: plan, decisión y abono que reutiliza el SMS del banco ---------------------------
  {
    const U = 'user-snow'
    await db.profiles.put({ userId: U, name: 'Ana', avatar: 0, xp: 0, currency: 'COP', onboarded: true })
    await applyDebtPlan(U, 'bola', 50_000)
    let p = (await db.profiles.get(U))!
    ok(p.debtPlan?.strategy === 'bola' && p.debtPlan.extra === 50_000 && !!p.debtPlan.appliedAt, 'aplicar plan guarda estrategia, extra y fecha')
    const applied = p.debtPlan!.appliedAt
    await decideFreedDebt(U, 'd1', 'sigue')
    await applyDebtPlan(U, 'bola', 70_000)
    p = (await db.profiles.get(U))!
    ok(p.debtPlan?.freed?.d1 === 'sigue' && p.debtPlan.appliedAt === applied && p.debtPlan.extra === 70_000, 'cambiar el extra conserva las decisiones y la fecha del plan')
    await removeDebtPlan(U)
    ok(!(await db.profiles.get(U))!.debtPlan, 'quitar plan')

    // El banco ya mandó el SMS del débito: pagar la cuota lo convierte en el abono (no se cuenta dos veces)
    const T = todayStr()
    const raw = debt({ id: 'dsms', userId: U, balance: 500_000, balanceAnchor: 500_000, anchorAt: 0, monthlyPayment: 100_000, payFromAccountId: 'acc' })
    await db.debts.put(raw)
    await db.transactions.put({ id: 'sms1', userId: U, type: 'gasto', amount: 100_000, accountId: 'acc', categoryId: 'otros', date: T, source: 'sms', note: 'Debito automatico', createdAt: Date.now() })
    await payDebt(withBalance(raw, await db.transactions.where('userId').equals(U).toArray()), 100_000, 'cuota')
    const all = await db.transactions.where('userId').equals(U).toArray()
    const sms = all.find((t) => t.id === 'sms1')!
    ok(all.length === 1 && sms.type === 'pago_deuda' && sms.debtId === 'dsms' && !sms.categoryId, `el SMS se volvió el abono, sin crear otro (${all.length} movimientos, tipo ${sms.type})`)
    ok(withBalance(raw, all).balance === 400_000, 'la deuda baja una sola vez')

    // Sin SMS igual: se anota un abono nuevo
    await payDebt(withBalance(raw, all), 30_000, 'extra')
    const all2 = await db.transactions.where('userId').equals(U).toArray()
    ok(all2.length === 2 && withBalance(raw, all2).balance === 370_000, 'sin SMS igual: abono nuevo')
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
