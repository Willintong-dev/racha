import type { Account, Debt, MonthlyItem, Profile, Transaction } from './db'
import { parseDate, todayStr } from './format'

/** Convierte un monto de una cuenta a la moneda principal. Devuelve 0 si falta la tasa. */
export type ToMain = (amount: number, accountId: string) => number
const identity: ToMain = (a) => a

/** rate(c): cuántas unidades de la moneda principal vale 1 c (undefined si no se conoce). */
export function rateOf(code: string, main: string, rates?: Record<string, number>) {
  return code === main ? 1 : rates?.[code]
}

export function makeToMain(accounts: Account[], main: string, rates?: Record<string, number>): ToMain {
  const cur = new Map(accounts.map((a) => [a.id, a.currency]))
  return (amount, accountId) => {
    const r = rateOf(cur.get(accountId) ?? main, main, rates)
    return r ? amount * r : 0
  }
}

export function missingRates(accounts: Account[], main: string, rates?: Record<string, number>) {
  return [...new Set(accounts.filter((a) => !a.archived && !rateOf(a.currency, main, rates)).map((a) => a.currency))]
}

/** Efecto de un movimiento sobre el saldo de una cuenta. */
export function txEffect(tx: Transaction, accountId: string) {
  switch (tx.type) {
    case 'ingreso':
      return tx.accountId === accountId ? tx.amount : 0
    case 'gasto':
    case 'pago_deuda':
      return tx.accountId === accountId ? -tx.amount : 0
    case 'ajuste':
      return tx.accountId === accountId ? tx.amount : 0
    case 'transferencia':
      if (tx.accountId === accountId) return -tx.amount
      if (tx.toAccountId === accountId) return tx.toAmount ?? tx.amount
      return 0
  }
}

export function computeBalances(accounts: Account[], txs: Transaction[]) {
  const map = new Map<string, number>()
  for (const a of accounts) map.set(a.id, a.initialBalance)
  for (const tx of txs) {
    if (tx.type === 'transferencia') {
      if (map.has(tx.accountId)) map.set(tx.accountId, map.get(tx.accountId)! - tx.amount)
      if (tx.toAccountId && map.has(tx.toAccountId)) map.set(tx.toAccountId, map.get(tx.toAccountId)! + (tx.toAmount ?? tx.amount))
    } else if (map.has(tx.accountId)) {
      map.set(tx.accountId, map.get(tx.accountId)! + txEffect(tx, tx.accountId))
    }
  }
  for (const [k, v] of map) map.set(k, Math.round(v * 100) / 100)
  return map
}

/** Categorías de tus gastos fijos: ya están presupuestadas, no cuentan contra el límite diario. */
export function fixedCategories(fixed?: MonthlyItem[]) {
  return new Set((fixed ?? []).map((f) => f.categoryId).filter((c): c is string => !!c))
}

const sumItems = (items?: MonthlyItem[]) => (items ?? []).reduce((s, i) => s + i.amount, 0)
export { sumItems }

/** Gasto "del día a día" de una fecha, en moneda principal (sin gastos fijos). */
export function spentOn(txs: Transaction[], date: string, toMain: ToMain = identity, exclude?: Set<string>) {
  let s = 0
  for (const t of txs)
    if (t.type === 'gasto' && t.date === date && !(t.categoryId && exclude?.has(t.categoryId))) s += toMain(t.amount, t.accountId)
  return s
}

/**
 * Días en que gastaste más que tu límite diario (sin gastos fijos), en moneda principal.
 * Ya no rompen la racha: el calendario los pinta en rojo.
 */
export function overLimitDays(txs: Transaction[], dailyLimit?: number, toMain: ToMain = identity, exclude?: Set<string>) {
  const out = new Set<string>()
  if (!dailyLimit) return out
  const spent = new Map<string, number>()
  for (const t of txs) {
    if (t.type !== 'gasto' || (t.categoryId && exclude?.has(t.categoryId))) continue
    spent.set(t.date, (spent.get(t.date) ?? 0) + toMain(t.amount, t.accountId))
  }
  for (const [d, s] of spent) if (s > dailyLimit) out.add(d)
  return out
}

/** Para pasar del nivel L al L+1 se necesitan L × 100 XP. */
export function levelFromXp(xp: number) {
  let level = 1
  let rest = xp
  while (rest >= level * 100) {
    rest -= level * 100
    level++
  }
  return { level, into: rest, needed: level * 100 }
}

/** (ingreso − cuotas de deudas − gastos fijos − ahorro) ÷ 30 */
export function suggestedDailyLimit(income?: number, debts = 0, savingsPct = 0, fixed = 0) {
  if (!income) return undefined
  return Math.floor((income - debts - fixed - (income * savingsPct) / 100) / 30)
}

/** Datos para mostrar en vivo cómo un pago mensual (gasto fijo o cuota) mueve tu presupuesto */
export interface ImpactBase {
  income?: number
  savingsPct: number
  /** Pagos mensuales fuera de la lista que se edita (p. ej. las cuotas, si editas gastos fijos) */
  other: number
  /** Límite diario actual (si no hay, se compara con el sugerido de hoy) */
  currentLimit?: number
}

/**
 * Impacto de cambiar el total de una lista de pagos mensuales de `before` a `after`.
 * `budget` = lo que queda para el día a día en el mes; `over` > 0 cuando los pagos fijos + ahorro superan el ingreso.
 */
export function monthlyImpact(base: ImpactBase, before: number, after: number) {
  const { income, savingsPct, other } = base
  if (!income) return undefined
  const from = base.currentLimit ?? suggestedDailyLimit(income, other + before, savingsPct)!
  const to = suggestedDailyLimit(income, other + after, savingsPct)!
  const budget = income - other - after - (income * savingsPct) / 100
  return { from, to, budget, over: budget < 0 ? -budget : 0 }
}

/**
 * Cuotas mensuales de deudas en moneda principal: deudas registradas activas + cuotas del onboarding
 * aún sin completar (igual que el límite sugerido en Perfil).
 */
export function monthlyDebtTotal(
  profile: Pick<Profile, 'debtItems' | 'monthlyDebtPayments'>,
  debts: Debt[],
  convert: (amount: number, code: string) => number,
) {
  const registered = debts.filter((d) => d.balance > 0).reduce((s, d) => s + convert(d.monthlyPayment, d.currency), 0)
  return registered + (profile.debtItems ? sumItems(profile.debtItems) : (profile.monthlyDebtPayments ?? 0))
}

export type MonthStatus = 'verde' | 'amarillo' | 'rojo'

export interface MonthBalance {
  /** Ingreso mensual declarado */
  income: number
  /** Gastos fijos presupuestados */
  fixed: number
  /** Cuotas de deudas presupuestadas */
  debts: number
  /** Ahorro (savingsPct del ingreso) */
  saving: number
  /** Para el día a día este mes = ingreso − fijos − cuotas − ahorro (misma base que el límite sugerido) */
  budget: number
  /** Gastos del mes sin las categorías de gastos fijos */
  variableSpent: number
  /** Gastos del mes en categorías de gastos fijos */
  fixedSpent: number
  /** Pagos a deudas hechos este mes */
  debtPaid: number
  /** Ingresos registrados este mes */
  incomeReceived: number
  /** budget − variableSpent (negativo = te pasaste) */
  remaining: number
  daysInMonth: number
  /** Día del mes de hoy (1…31) */
  day: number
  /** Días que quedan contando hoy */
  daysLeft: number
  /** Lo que "tocaría" llevar gastado al terminar hoy si repartes el presupuesto parejo */
  expectedByToday: number
  /** Lo que puedes gastar por día el resto del mes (0 si ya no queda) */
  perDayLeft: number
  status: MonthStatus
}

/**
 * Balance del mes calendario (del 1 al último día). Todo en moneda principal.
 * verde = vas igual o por debajo del ritmo; amarillo = vas más rápido que el ritmo pero aún te queda;
 * rojo = el gasto del día a día ya superó lo presupuestado para el mes.
 * Nota: `profile.payday` podría usarse para medir de quincena/pago a pago; por ahora usamos el mes calendario.
 * Devuelve undefined si no hay ingreso mensual.
 */
export function monthBalance(p: {
  profile: Pick<Profile, 'monthlyIncome' | 'fixedExpenses' | 'debtItems' | 'monthlyDebtPayments' | 'savingsPct'>
  debts: Debt[]
  txs: Transaction[]
  toMain: ToMain
  convert: (amount: number, code: string) => number
  today?: string
}): MonthBalance | undefined {
  const { profile, txs, toMain } = p
  const income = profile.monthlyIncome
  if (!income) return undefined
  const today = p.today ?? todayStr()
  const fixed = sumItems(profile.fixedExpenses)
  const debts = monthlyDebtTotal(profile, p.debts, p.convert)
  const saving = (income * (profile.savingsPct ?? 0)) / 100
  const budget = income - fixed - debts - saving

  const key = today.slice(0, 7)
  const fixedCats = fixedCategories(profile.fixedExpenses)
  let variableSpent = 0
  let fixedSpent = 0
  let debtPaid = 0
  let incomeReceived = 0
  for (const t of txs) {
    if (!t.date.startsWith(key) || t.date > today) continue
    const v = toMain(t.amount, t.accountId)
    if (t.type === 'gasto') {
      if (t.categoryId && fixedCats.has(t.categoryId)) fixedSpent += v
      else variableSpent += v
    } else if (t.type === 'pago_deuda') debtPaid += v
    else if (t.type === 'ingreso') incomeReceived += v
  }

  const d = parseDate(today)
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  const day = d.getDate()
  const daysLeft = daysInMonth - day + 1
  const remaining = budget - variableSpent
  const expectedByToday = Math.max(0, budget) * (day / daysInMonth)
  const status: MonthStatus = remaining < 0 ? 'rojo' : variableSpent > expectedByToday + 0.005 ? 'amarillo' : 'verde'
  return {
    income,
    fixed,
    debts,
    saving,
    budget,
    variableSpent,
    fixedSpent,
    debtPaid,
    incomeReceived,
    remaining,
    daysInMonth,
    day,
    daysLeft,
    expectedByToday,
    perDayLeft: remaining > 0 ? Math.floor(remaining / daysLeft) : 0,
    status,
  }
}

// ---------------------------------------------------------------------------
// Presupuestos por categoría ("sobres")
// ---------------------------------------------------------------------------

/** Categorías que por defecto se manejan como presupuesto que se va gastando (no como pago fijo exacto) */
export const BUDGET_CATEGORIES = new Set(['mercado', 'transporte', 'comida', 'cafe', 'ocio', 'compras', 'salud', 'cuidado', 'hogar'])

/** ¿Este gasto mensual es un presupuesto (muestra cuánto queda) o un pago fijo? */
export const isBudgetItem = (i: MonthlyItem) => i.budget ?? (!!i.categoryId && BUDGET_CATEGORIES.has(i.categoryId))

export interface CategoryBudget {
  item: MonthlyItem
  /** Gastado este mes en la categoría, en moneda principal */
  spent: number
  /** Lo que queda (negativo = te pasaste) */
  left: number
  /** spent / amount */
  pct: number
}

/** Periodo de los presupuestos: fechas YYYY-MM-DD, ambas incluidas */
export interface Period {
  start: string
  end: string
}

const ymd = (y: number, m: number, d: number) => {
  const dt = new Date(y, m, d)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}
/** Día `day` del mes `m` (0-11), o el último día si ese mes es más corto (pago el 31 → 30 de noviembre) */
const payDate = (y: number, m: number, day: number) => ymd(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()))

/**
 * Periodo de pago a pago: si te pagan el 25, va del 25 de un mes al 24 del siguiente.
 * Sin día de pago (o inválido): el mes calendario.
 */
export function payPeriod(payday: number | undefined, today = todayStr()): Period {
  const [y, mo] = today.split('-').map(Number)
  const m = mo - 1
  if (!payday || !Number.isInteger(payday) || payday < 1 || payday > 31) return { start: ymd(y, m, 1), end: ymd(y, m + 1, 0) }
  // Inicio: el día de pago de este mes si ya llegó; si no, el del mes pasado
  const thisMonth = payDate(y, m, payday)
  const start = today >= thisMonth ? thisMonth : payDate(y, m - 1, payday)
  const [sy, sm] = start.split('-').map(Number)
  const next = payDate(sy, sm, payday) // mismo día del mes siguiente al inicio
  const [ny, nm, nd] = next.split('-').map(Number)
  return { start, end: ymd(ny, nm - 1, nd - 1) }
}

/**
 * Cuánto llevas y cuánto te queda de cada presupuesto (gastos mensuales marcados como presupuesto, con
 * categoría) en el periodo (ver payPeriod). Varios presupuestos con la misma categoría comparten lo gastado.
 */
export function categoryBudgets(items: MonthlyItem[] | undefined, txs: Transaction[], toMain: ToMain = identity, period: Period = payPeriod(undefined)): CategoryBudget[] {
  const list = (items ?? []).filter((i) => isBudgetItem(i) && i.categoryId && i.amount > 0)
  if (!list.length) return []
  const spentBy = new Map<string, number>()
  for (const t of txs) {
    if (t.type !== 'gasto' || !t.categoryId || t.date < period.start || t.date > period.end) continue
    spentBy.set(t.categoryId, (spentBy.get(t.categoryId) ?? 0) + toMain(t.amount, t.accountId))
  }
  return list.map((item) => {
    const spent = Math.round((spentBy.get(item.categoryId!) ?? 0) * 100) / 100
    return { item, spent, left: Math.round((item.amount - spent) * 100) / 100, pct: spent / item.amount }
  })
}

