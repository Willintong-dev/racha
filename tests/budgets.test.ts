/**
 * Reglas de comercio → categoría (con comercios reales de los SMS), limpieza de nombres y presupuestos por categoría.
 * Ejecutar: esbuild tests/budgets.test.ts --bundle --platform=node --format=esm --outfile=t.mjs && node t.mjs
 */
import { categoryFromRules } from '../supabase/functions/_shared/merchantRules'
import { cleanName } from '../supabase/functions/_shared/smsParser'
import { categoryBudgets, isBudgetItem, payPeriod } from '../src/lib/finance'
import type { MonthlyItem, Transaction } from '../src/lib/db'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

// --- Comercios reales (SMS de CBQ, 25–30 nov) -------------------------------------------------
const cases: [string, string | null][] = [
  ['Lulu Express', 'mercado'],
  ['Centra Supermarkets', 'mercado'],
  ['Monoprix Place Vendo', 'mercado'],
  ['The Market Hall', 'mercado'],
  ['Uber', 'transporte'],
  ['Maar Decc Rail', 'transporte'],
  ['Loop Mobility', 'transporte'],
  ['Snoonu Trading', 'comida'],
  ['Hardees Safarat', 'comida'],
  ['Vendom Beauty Salon', 'cuidado'],
  ['Royal Toys Aspire ZO', 'compras'],
  ['Apparel Qatar WLL', 'compras'],
  ['TAP Payments', null],
]
for (const [m, cat] of cases) ok(categoryFromRules(m) === cat, `${m} → ${cat ?? 'sin regla'} (dio ${categoryFromRules(m)})`)

// --- Nombres limpios --------------------------------------------------------------------------
ok(cleanName('UBER * PENDING') === 'Uber', `"UBER * PENDING" → "${cleanName('UBER * PENDING')}"`)
ok(cleanName('CYBS SNOONU TRADING') === 'Snoonu Trading', `"CYBS SNOONU TRADING" → "${cleanName('CYBS SNOONU TRADING')}"`)
ok(cleanName('THE MARKET HALL') === 'The Market Hall', 'Nombres normales siguen igual')

// --- Presupuestos -----------------------------------------------------------------------------
const items: MonthlyItem[] = [
  { id: 'a', name: 'Arriendo', emoji: '🔑', amount: 7500, categoryId: 'arriendo' },
  { id: 'm', name: 'Mercado', emoji: '🛒', amount: 2000, categoryId: 'mercado' },
  { id: 't', name: 'Transporte', emoji: '🚌', amount: 500, categoryId: 'transporte' },
  { id: 'n', name: 'Netflix', emoji: '📺', amount: 30, categoryId: 'suscripciones' },
  { id: 'x', name: 'Mercado fijo', emoji: '🛒', amount: 100, categoryId: 'mercado', budget: false },
]
ok(!isBudgetItem(items[0]) && isBudgetItem(items[1]) && isBudgetItem(items[2]) && !isBudgetItem(items[3]), 'Por categoría: Arriendo/Netflix fijos, Mercado/Transporte presupuesto')
ok(!isBudgetItem(items[4]), 'Se puede marcar a mano como fijo')
const tx = (id: string, cat: string, amount: number, date: string, type: Transaction['type'] = 'gasto'): Transaction => ({
  id, userId: 'u', type, amount, accountId: 'acc', categoryId: cat, date, createdAt: 0,
})
const txs = [
  tx('1', 'mercado', 642.35, '2026-11-28'),
  tx('2', 'mercado', 205.5, '2026-11-30'),
  tx('3', 'transporte', 73.56, '2026-11-29'),
  tx('4', 'mercado', 999, '2026-10-30'), // otro mes
  tx('5', 'mercado', 50, '2026-11-15', 'ingreso'), // no es gasto
]
const b = categoryBudgets(items, txs, (a) => a, { start: '2026-11-01', end: '2026-11-30' })
const merc = b.find((x) => x.item.id === 'm')
const trans = b.find((x) => x.item.id === 't')
ok(b.length === 2, `Solo los presupuestos (${b.map((x) => x.item.name)})`)
ok(merc?.spent === 847.85 && merc.left === 1152.15, `Mercado: llevas 847,85, quedan 1.152,15 (${merc?.spent} / ${merc?.left})`)
ok(trans?.spent === 73.56 && trans.left === 426.44, `Transporte: llevas 73,56, quedan 426,44`)
const over = categoryBudgets([items[2]], [tx('9', 'transporte', 600, '2026-11-02')], (a) => a, { start: '2026-11-01', end: '2026-11-30' })[0]
ok(over.left === -100 && over.pct > 1, 'Pasarse da negativo')

// --- Periodo de pago a pago ---------------------------------------------------------------------
{
  const p = payPeriod(25, '2026-12-01')
  ok(p.start === '2026-11-25' && p.end === '2026-12-24', `Pago el 25, hoy 1 dic: 25 nov – 24 dic (${p.start} – ${p.end})`)
  const q = payPeriod(25, '2026-12-25')
  ok(q.start === '2026-12-25' && q.end === '2027-01-24', `Hoy es día de pago: empieza hoy (${q.start} – ${q.end})`)
  const r = payPeriod(31, '2026-12-01')
  ok(r.start === '2026-11-30' && r.end === '2026-12-30', `Pago el 31 en noviembre cae el 30 (${r.start} – ${r.end})`)
  const m = payPeriod(undefined, '2026-12-15')
  ok(m.start === '2026-12-01' && m.end === '2026-12-31', 'Sin día de pago: mes calendario')
  // Con el periodo de pago, las compras del 25–30 nov cuentan en diciembre
  const dec = categoryBudgets(items, txs, (a) => a, payPeriod(25, '2026-12-01')).find((x) => x.item.id === 'm')
  ok(dec?.spent === 847.85 && dec.left === 1152.15, `1 dic con pago el 25: Mercado lleva 847,85 (${dec?.spent})`)
}

if (failures) {
  console.log(`${failures} FALLARON`)
  process.exit(1)
}
console.log('TODO OK')
