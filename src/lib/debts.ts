import type { Debt, DebtPlan, DebtStrategy, Transaction } from './db'
import { parseDate, toDateStr, todayStr } from './format'

const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate()

/** Fecha de vencimiento de la cuota en un mes dado (día 31 en febrero → 28/29). */
export function dueDateIn(dueDay: number, year: number, month: number) {
  return toDateStr(new Date(year, month, Math.min(dueDay, daysInMonth(year, month))))
}

/** Cuánto se ha abonado a una deuda en el mes de `date` (YYYY-MM-DD). */
export function paidInMonth(debtId: string, txs: Transaction[], date = todayStr()) {
  const key = date.slice(0, 7)
  let s = 0
  for (const t of txs) if (t.type === 'pago_deuda' && t.debtId === debtId && t.date.startsWith(key)) s += t.amount
  return s
}

// ---------------------------------------------------------------------------
// Saldo calculado a partir de los pagos
// ---------------------------------------------------------------------------

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Ancla efectiva de una deuda: saldo de referencia y desde cuándo se descuentan pagos.
 *
 * Deuda nueva: `balanceAnchor` / `anchorAt` guardados.
 * Deuda vieja (sin ancla, de antes de este cambio): la versión anterior descontaba cada pago del `balance`
 * guardado, así que mientras todos sus pagos sean de entonces el ancla equivalente es
 * `balance + Σ sus pagos` contando todos (anchorAt = 0). Da el MISMO saldo que antes, sin escribir nada y
 * igual en cualquier dispositivo con los mismos datos. Antes de que esta versión agregue, edite o borre un
 * pago de una deuda vieja, `legacyAnchor` le deja esa ancla escrita (actions.ts): desde ahí es una deuda
 * nueva. Por eso el `balance` de una deuda vieja NUNCA se reescribe sin poner también el ancla.
 */
function anchorOf(debt: Debt, payments: Transaction[]) {
  if (typeof debt.balanceAnchor === 'number') return { anchor: debt.balanceAnchor, at: debt.anchorAt ?? 0 }
  let s = 0
  for (const t of payments) s += t.amount
  return { anchor: round2((debt.balance ?? 0) + s), at: 0 }
}

/**
 * Ancla que hay que escribirle a una deuda vieja (sin ancla) antes de tocar sus pagos, o undefined si ya
 * tiene. Determinista: dos teléfonos que la anclan sin verse (con los mismos pagos) escriben lo mismo.
 */
export function legacyAnchor(debt: Debt, txs: Transaction[]): Pick<Debt, 'balanceAnchor' | 'anchorAt'> | undefined {
  if (typeof debt.balanceAnchor === 'number') return undefined
  const { anchor, at } = anchorOf(debt, paymentsOf(debt.id, txs))
  return { balanceAnchor: anchor, anchorAt: at }
}

const paymentsOf = (debtId: string, txs: Transaction[]) => txs.filter((t) => t.type === 'pago_deuda' && t.debtId === debtId)

/** Saldo con los pagos de esta deuda ya filtrados. */
function balanceFrom(debt: Debt, payments: Transaction[]) {
  const { anchor, at } = anchorOf(debt, payments)
  let s = 0
  for (const t of payments) if (t.createdAt > at) s += t.amount
  return Math.max(0, round2(anchor - s))
}

/**
 * Lo que falta pagar: ancla − pagos (pago_deuda de esta deuda) creados después del ancla, nunca negativo.
 * `txs` puede traer movimientos de todo tipo y de otras deudas.
 */
export function debtBalance(debt: Debt, txs: Transaction[]) {
  return balanceFrom(debt, paymentsOf(debt.id, txs))
}

function withPayments(debt: Debt, payments: Transaction[]): Debt {
  const balance = balanceFrom(debt, payments)
  let paidOffAt: number | undefined
  if (balance <= 0) {
    const { at } = anchorOf(debt, payments)
    let last = 0
    for (const t of payments) if (t.createdAt > at && t.createdAt > last) last = t.createdAt
    paidOffAt = last || debt.paidOffAt || Math.max(debt.anchorAt ?? 0, debt.createdAt)
  }
  const out: Debt = { ...debt, balance }
  if (paidOffAt === undefined) delete out.paidOffAt
  else out.paidOffAt = paidOffAt
  return out
}

/** La deuda con `balance` y `paidOffAt` calculados (lo que debe usar cualquier pantalla o regla). */
export function withBalance(debt: Debt, txs: Transaction[]): Debt {
  return withPayments(debt, paymentsOf(debt.id, txs))
}

/** Igual que `withBalance` para una lista (agrupa los pagos una sola vez). */
export function withBalances(debts: Debt[], txs: Transaction[]): Debt[] {
  const by = new Map<string, Transaction[]>()
  for (const t of txs) {
    if (t.type !== 'pago_deuda' || !t.debtId) continue
    const l = by.get(t.debtId)
    if (l) l.push(t)
    else by.set(t.debtId, [t])
  }
  return debts.map((d) => withPayments(d, by.get(d.id) ?? []))
}

export interface DueInfo {
  /** Próxima fecha de pago pendiente */
  dueDate: string
  /** Días hasta esa fecha (negativo = vencida) */
  daysLeft: number
  paidThisMonth: boolean
  overdue: boolean
  /** Lo que falta para completar la cuota de este mes */
  remainingThisMonth: number
}

export function dueInfo(debt: Debt, txs: Transaction[], today = todayStr()): DueInfo {
  const t = parseDate(today)
  const paid = paidInMonth(debt.id, txs, today)
  // Con plan: lo que toca este mes (cuota + extra + cuotas liberadas); sin plan, la cuota
  const monthly = debt.planPayment ?? debt.monthlyPayment
  const cuota = Math.min(monthly, debt.balance + paid)
  const paidThisMonth = debt.balance <= 0 || paid >= cuota - 0.005
  const dueThisMonth = dueDateIn(debt.dueDay, t.getFullYear(), t.getMonth())
  const dueDate = paidThisMonth ? dueDateIn(debt.dueDay, t.getFullYear(), t.getMonth() + 1) : dueThisMonth
  const daysLeft = Math.round((parseDate(dueDate).getTime() - t.getTime()) / 86_400_000)
  return {
    dueDate,
    daysLeft,
    paidThisMonth,
    overdue: !paidThisMonth && daysLeft < 0,
    remainingThisMonth: paidThisMonth ? 0 : Math.max(0, Math.min(monthly - paid, debt.balance)),
  }
}

export function dueLabel(info: DueInfo) {
  if (info.paidThisMonth) return 'Cuota del mes pagada ✓'
  if (info.overdue) return `Vencida hace ${-info.daysLeft} ${-info.daysLeft === 1 ? 'día' : 'días'}`
  if (info.daysLeft === 0) return 'Vence hoy'
  if (info.daysLeft === 1) return 'Vence mañana'
  return `Vence en ${info.daysLeft} días`
}

// ---------------------------------------------------------------------------
// Simulador
// ---------------------------------------------------------------------------

export interface SimDebt {
  id: string
  /** En moneda principal */
  balance: number
  payment: number
  /** % anual */
  rate: number
}

export interface SimResult {
  /** Meses hasta quedar libre (Infinity si las cuotas no alcanzan a cubrir los intereses) */
  months: number
  totalInterest: number
  totalPaid: number
  /** Mes (1 = el próximo) en que se liquida cada deuda */
  payoffMonth: Map<string, number>
  /** Ids en el orden en que se liquidan */
  order: string[]
  feasible: boolean
  /** Mes a mes (índice 0 = mes 1): cuánto se le paga a cada deuda ese mes (cuota + lo que le llega del pozo) */
  schedule: Record<string, number>[]
}

/** Un tramo del plan: meses seguidos en que se le paga lo mismo a cada deuda */
export interface PlanStep {
  /** Mes en que empieza (1 = el próximo pago) */
  from: number
  /** Mes en que termina (incluido): el mes en que se liquida una deuda */
  to: number
  /** Pago mensual a cada deuda activa en el tramo (el del primer mes; el último puede ser menor porque se liquida) */
  pays: { id: string; amount: number }[]
}

const MAX_MONTHS = 600

/**
 * Tasa mensual a partir de la anual guardada, que es efectiva anual (E.A. / TEA): (1 + EA)^(1/12) − 1.
 * Una E.A. del 24% es 1,81% al mes (no 2%).
 */
export function monthlyRate(annualPct: number) {
  return annualPct > 0 ? Math.pow(1 + annualPct / 100, 1 / 12) - 1 : 0
}

/** Tasa efectiva anual (%) equivalente a una mensual (%): (1 + m)^12 − 1 */
export function annualFromMonthly(monthlyPct: number) {
  return monthlyPct > 0 ? (Math.pow(1 + monthlyPct / 100, 12) - 1) * 100 : 0
}

/** Orden de ataque: Avalancha = mayor interés primero. Bola de nieve = menor saldo primero. */
export function attackOrder<T extends { balance: number; rate: number }>(debts: T[], strategy: DebtStrategy) {
  return [...debts].sort((a, b) =>
    strategy === 'avalancha' ? b.rate - a.rate || a.balance - b.balance : a.balance - b.balance || b.rate - a.rate,
  )
}

/**
 * Mes a mes: se cobran intereses, se paga la cuota mínima de cada deuda y el sobrante (pago extra +
 * cuotas de deudas ya liquidadas, si `rollover`) va a la deuda objetivo según la estrategia.
 * Sin `rollover` ni extra = "seguir pagando solo las cuotas", la línea base para comparar.
 */
export function simulate(debts: SimDebt[], extra: number, strategy: DebtStrategy, rollover = true): SimResult {
  const ds = debts.filter((d) => d.balance > 0.005).map((d) => ({ ...d }))
  const payoffMonth = new Map<string, number>()
  const schedule: Record<string, number>[] = []
  let month = 0
  let totalInterest = 0
  let totalPaid = 0

  while (ds.some((d) => d.balance > 0.005) && month < MAX_MONTHS) {
    month++
    const pays: Record<string, number> = {}
    let pool = extra
    for (const d of ds) {
      if (d.balance <= 0.005) {
        if (rollover) pool += d.payment
        continue
      }
      const interest = d.balance * monthlyRate(d.rate)
      d.balance += interest
      totalInterest += interest
      const p = Math.min(d.payment, d.balance)
      d.balance -= p
      totalPaid += p
      pays[d.id] = p
      if (rollover) pool += d.payment - p
    }
    for (const d of attackOrder(
      ds.filter((x) => x.balance > 0.005),
      strategy,
    )) {
      if (pool <= 0) break
      const p = Math.min(pool, d.balance)
      d.balance -= p
      pool -= p
      totalPaid += p
      pays[d.id] = (pays[d.id] ?? 0) + p
    }
    schedule.push(pays)
    for (const d of ds) {
      if (d.balance <= 0.005 && !payoffMonth.has(d.id)) {
        d.balance = 0
        payoffMonth.set(d.id, month)
      }
    }
  }

  const feasible = ds.every((d) => d.balance <= 0.005)
  return {
    months: feasible ? month : Infinity,
    totalInterest,
    totalPaid,
    payoffMonth,
    order: [...payoffMonth.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id),
    feasible,
    schedule,
  }
}

/**
 * El plan en tramos: cada vez que se liquida una deuda empieza uno nuevo (su cuota y lo que recibía pasan a la
 * siguiente). Ej. 1M/5M/10M con 100k cada una + 50k: meses 1–7 → 150k/100k/100k; 8–24 → 250k/100k; 25–46 → 350k.
 */
export function planSteps(r: SimResult): PlanStep[] {
  const ends = [...new Set(r.payoffMonth.values())].sort((a, b) => a - b)
  const steps: PlanStep[] = []
  let from = 1
  for (const to of ends) {
    if (to < from) continue
    const first = r.schedule[from - 1] ?? {}
    const pays = Object.entries(first)
      .filter(([, v]) => v > 0.005)
      .map(([id, amount]) => ({ id, amount }))
      .sort((a, b) => b.amount - a.amount)
    steps.push({ from, to, pays })
    from = to + 1
  }
  return steps
}

/** Deudas liquidadas cuya cuota sigue en la bola de nieve: su cuota se suma al extra del plan (moneda principal) */
export function freedExtra(debts: Debt[], plan: DebtPlan | undefined, convert: (amount: number, code: string) => number) {
  if (!plan?.freed) return 0
  let s = 0
  for (const d of debts) if (d.balance <= 0 && plan.freed[d.id] === 'sigue') s += convert(d.monthlyPayment, d.currency)
  return s
}

/**
 * Deudas que se liquidaron con el plan activo y aún no dicen qué hacer con su cuota (si sigue en la bola de nieve
 * o vuelve al bolsillo). Solo si queda otra deuda por pagar: si era la última, no hay a dónde pasarla.
 */
export function pendingFreed(debts: Debt[], plan: DebtPlan | undefined) {
  if (!plan || !debts.some((d) => d.balance > 0)) return []
  return debts.filter(
    (d) => d.balance <= 0 && d.monthlyPayment > 0 && !plan.freed?.[d.id] && (d.paidOffAt ?? 0) > (plan.appliedAt ?? 0),
  )
}

/**
 * Cuánto toca pagarle a cada deuda ESTE MES según el plan, en la moneda de la deuda. Se simula desde el saldo que
 * tenía al empezar el mes (saldo + lo abonado este mes), así el monto no cambia mientras vas pagando.
 * Deudas sin tasa de cambio a la moneda principal no entran (siguen con su cuota).
 */
export function planThisMonth(
  debts: Debt[],
  txs: Transaction[],
  plan: DebtPlan | undefined,
  convert: (amount: number, code: string) => number,
  today = todayStr(),
): Map<string, number> {
  const out = new Map<string, number>()
  if (!plan) return out
  const sim: SimDebt[] = []
  for (const d of debts) {
    const paid = paidInMonth(d.id, txs, today)
    const start = d.balance + paid
    const k = convert(1, d.currency)
    if (start <= 0.005 || !k) continue
    sim.push({ id: d.id, balance: start * k, payment: d.monthlyPayment * k, rate: d.annualRate ?? 0 })
  }
  if (!sim.length) return out
  // Cuotas liberadas que siguen en la bola: solo las de deudas que ya estaban en cero al empezar el mes
  // (una liquidada este mes ya está en la simulación y su cuota pasa sola a la siguiente)
  const freed = freedExtra(
    debts.filter((d) => !sim.some((s) => s.id === d.id)),
    plan,
    convert,
  )
  const r = simulate(sim, plan.extra + freed, plan.strategy)
  const first = r.schedule[0] ?? {}
  for (const s of sim) {
    const k = convert(1, debts.find((d) => d.id === s.id)!.currency)
    out.set(s.id, Math.round(((first[s.id] ?? 0) / k) * 100) / 100)
  }
  return out
}

/** "marzo 2028" a partir de dentro de N meses */
export function monthsFromNow(n: number, from = todayStr()) {
  const d = parseDate(from)
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1)
  const s = target.toLocaleDateString('es', { month: 'long', year: 'numeric' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function durationLabel(months: number) {
  if (!Number.isFinite(months)) return 'nunca (las cuotas no cubren los intereses)'
  const y = Math.floor(months / 12)
  const m = months % 12
  const parts = []
  if (y) parts.push(`${y} ${y === 1 ? 'año' : 'años'}`)
  if (m || !y) parts.push(`${m} ${m === 1 ? 'mes' : 'meses'}`)
  return parts.join(' y ')
}

export const shortDate = (s: string) => parseDate(s).toLocaleDateString('es', { day: 'numeric', month: 'short' })

/** Deudas activas expresadas en moneda principal para el simulador (las que no tienen tasa de cambio se omiten). */
export function toSimDebts(debts: Debt[], convert: (amount: number, code: string) => number): SimDebt[] {
  const out: SimDebt[] = []
  for (const d of debts) {
    if (d.balance <= 0) continue
    const k = convert(1, d.currency)
    if (!k) continue
    out.push({ id: d.id, balance: d.balance * k, payment: d.monthlyPayment * k, rate: d.annualRate ?? 0 })
  }
  return out
}

export interface ExtraRecommendation {
  /** Pago extra mensual recomendado (moneda principal), 0 si no sobra nada */
  amount: number
  /** Ingreso − cuotas − fijos − ahorro */
  free: number
  /** Lo reservado para el día a día (límite × 30, o el 80% de lo libre si no hay límite) */
  dayToDay: number
  basis: 'limite' | 'sin-limite'
  saving: number
}

/**
 * Cuánto puedes poner extra a tus deudas sin tocar tu presupuesto:
 * ingreso − cuotas − gastos fijos − ahorro − día a día.
 * Sin límite diario reservamos el 80% de lo libre para el día a día y recomendamos el 20%.
 */
export function recommendExtra(p: {
  income?: number
  debtsMonthly: number
  fixed: number
  savingsPct?: number
  /** Ahorro decidido para este periodo (ver plannedSaving). Si falta: savingsPct del ingreso. */
  saving?: number
  dailyLimit?: number
}): ExtraRecommendation | undefined {
  if (!p.income) return undefined
  const saving = p.saving ?? (p.income * (p.savingsPct ?? 0)) / 100
  const free = p.income - p.debtsMonthly - p.fixed - saving
  if (p.dailyLimit) {
    const dayToDay = p.dailyLimit * 30
    return { amount: Math.max(0, Math.floor(free - dayToDay)), free, dayToDay, basis: 'limite', saving }
  }
  const dayToDay = Math.max(0, free * 0.8)
  return { amount: Math.max(0, Math.floor(free - dayToDay)), free, dayToDay, basis: 'sin-limite', saving }
}
