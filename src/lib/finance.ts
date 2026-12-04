import type { Account, Debt, MonthlyItem, Profile, SavingsEntry, Transaction } from './db'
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

/** ¿Cuenta como movimiento? No: los "por revisar" (hasta confirmarlos) ni los puntos de control del banco. */
export const isMovement = (t: Pick<Transaction, 'pending' | 'checkpoint'>) => !t.pending && !t.checkpoint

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
/** Ids de las cuentas que son bolsillos (no archivadas o archivadas: su historia sigue siendo de bolsillo) */
export function pocketIds(accounts: Account[]) {
  return new Set(accounts.filter((a) => a.pocket).map((a) => a.id))
}

/**
 * Movimientos tal como cuentan para GASTAR ("Te queda", límite diario, racha): la plata de los bolsillos no es del
 * día a día. Lo que pasa dentro de un bolsillo (gastos, ingresos, ajustes) no cuenta; pasar plata de una cuenta a un
 * bolsillo es una salida (pocketMove, monto +) y sacarla es una entrada (monto −). Entre bolsillos, o entre cuentas
 * normales, la transferencia queda igual. Los saldos de las cuentas se calculan con los movimientos reales, no con esto.
 */
export function spendView(txs: Transaction[], pockets: Set<string>): Transaction[] {
  if (!pockets.size) return txs
  const out: Transaction[] = []
  for (const t of txs) {
    const fromP = pockets.has(t.accountId)
    if (t.type !== 'transferencia') {
      if (!fromP) out.push(t)
      continue
    }
    const toP = !!t.toAccountId && pockets.has(t.toAccountId)
    if (fromP === toP) {
      out.push(t)
      continue
    }
    const move: Transaction = fromP
      ? { ...t, type: 'gasto', oneOff: true, pocketMove: true, accountId: t.toAccountId!, amount: -(t.toAmount ?? t.amount) }
      : { ...t, type: 'gasto', oneOff: true, pocketMove: true }
    delete move.toAccountId
    delete move.toAmount
    delete move.categoryId
    out.push(move)
  }
  return out
}

export function fixedCategories(fixed?: MonthlyItem[]) {
  return new Set((fixed ?? []).map((f) => f.categoryId).filter((c): c is string => !!c))
}

const sumItems = (items?: MonthlyItem[]) => (items ?? []).reduce((s, i) => s + i.amount, 0)
export { sumItems }

/** Gasto "del día a día" de una fecha, en moneda principal (sin gastos fijos). */
export function spentOn(txs: Transaction[], date: string, toMain: ToMain = identity, exclude?: Set<string>) {
  let s = 0
  for (const t of txs)
    if (t.type === 'gasto' && !t.oneOff && t.date === date && !(t.categoryId && exclude?.has(t.categoryId))) s += toMain(t.amount, t.accountId)
  return s
}

/** Gasto "del día a día" por fecha (sin las categorías de gastos fijos y presupuestos), en moneda principal. */
export function variableByDay(txs: Transaction[], toMain: ToMain = identity, exclude?: Set<string>) {
  const byDay = new Map<string, number>()
  for (const t of txs) {
    if (t.type !== 'gasto' || t.oneOff || (t.categoryId && exclude?.has(t.categoryId))) continue
    byDay.set(t.date, (byDay.get(t.date) ?? 0) + toMain(t.amount, t.accountId))
  }
  return byDay
}

/** Días entre dos fechas YYYY-MM-DD (b − a) */
const daysBetween = (a: string, b: string) => Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86_400_000)

/**
 * Límite de un día que se ajusta solo: lo libre que quedaba en el periodo de pago al empezar ese día, repartido
 * parejo entre los días que faltan (contando ese día). Si un día gastas menos, los siguientes suben; si te pasas, bajan.
 * Se calcula con lo gastado ANTES de ese día, así no cambia mientras gastas hoy.
 */
export function rollingLimit(budget: number, byDay: Map<string, number>, payday: number | undefined, date: string) {
  const p = payPeriod(payday, date)
  let before = 0
  for (const [d, s] of byDay) if (d >= p.start && d < date) before += s
  return Math.max(0, Math.floor((budget - before) / (daysBetween(date, p.end) + 1)))
}

// ---------------------------------------------------------------------------
// Ahorro: decisión por periodo y bolsillo (virtual)
// ---------------------------------------------------------------------------

/** id de la decisión de ahorro de un periodo (una por periodo, ver SavingsEntry) */
export const savingsDecisionId = (periodStart: string) => `p:${periodStart}`

/** Lo que decidiste apartar en el periodo que empieza en `periodStart` (undefined = aún no decides) */
export function savingsDecision(savings: SavingsEntry[] | undefined, periodStart: string) {
  return savings?.find((e) => e.kind === 'periodo' && e.date === periodStart)
}

/** El ahorro "de siempre": savingsPct × ingreso */
export const pctSaving = (profile: Pick<Profile, 'monthlyIncome' | 'savingsPct'>) => ((profile.monthlyIncome ?? 0) * (profile.savingsPct ?? 0)) / 100

/**
 * Ahorro que se reserva en un periodo: lo que decidiste ese periodo o, mientras no decides, el savingsPct
 * completo (conservador). Sin `periodStart` (planes "de un mes cualquiera"): el savingsPct.
 */
export function plannedSaving(profile: Pick<Profile, 'monthlyIncome' | 'savingsPct' | 'savings'>, periodStart?: string) {
  const d = periodStart ? savingsDecision(profile.savings, periodStart) : undefined
  return { amount: d ? d.amount : pctSaving(profile), decided: !!d }
}

/** Texto de la línea "− Ahorro" del desglose */
export function savingLabel(profile: Pick<Profile, 'monthlyIncome' | 'savingsPct'>, saving: { amount: number; decided: boolean }) {
  if (saving.decided && saving.amount === 0) return '− Ahorro (esta vez no)'
  if (saving.decided && Math.abs(saving.amount - pctSaving(profile)) > 0.005) return '− Ahorro (esta vez)'
  return `− Ahorro (${profile.savingsPct ?? 0}%)`
}

/** Lo que hay en el bolsillo de ahorro: lo apartado en cada periodo − lo usado. Moneda principal. */
export function savingsBalance(savings: SavingsEntry[] | undefined) {
  let s = 0
  for (const e of savings ?? []) s += e.kind === 'periodo' ? e.amount : -e.amount
  return Math.round(s * 100) / 100
}

/**
 * Lo libre para el día a día en un periodo: ingreso − gastos fijos − cuotas − ahorro (undefined sin ingreso).
 * El ahorro es el decidido para el periodo que empieza en `periodStart` (ver plannedSaving).
 */
export function dayToDayBudget(
  profile: Pick<Profile, 'monthlyIncome' | 'fixedExpenses' | 'debtItems' | 'monthlyDebtPayments' | 'savingsPct' | 'savings'>,
  debts: Debt[],
  convert: (amount: number, code: string) => number,
  periodStart?: string,
) {
  const income = profile.monthlyIncome
  if (!income) return undefined
  return income - sumItems(profile.fixedExpenses) - monthlyDebtTotal(profile, debts, convert) - plannedSaving(profile, periodStart).amount
}

/**
 * Ingreso con el que se cuenta en un periodo hasta `upTo` (incluido): lo que de verdad entró. Mientras no ha llegado
 * el sueldo (ingreso de categoría salario, o uno de al menos la mitad del ingreso mensual), se suma el ingreso
 * mensual declarado como "esperado", así el primer día del periodo no sale en cero si el banco se demora.
 */
export function periodIncome(
  profile: Pick<Profile, 'monthlyIncome' | 'carryIn'>,
  txs: Transaction[],
  toMain: ToMain,
  period: Period,
  upTo: string,
) {
  const expected = profile.monthlyIncome ?? 0
  let received = 0
  let salary = false
  for (const t of txs) {
    if (t.type !== 'ingreso' || t.date < period.start || t.date > upTo) continue
    const v = toMain(t.amount, t.accountId)
    received += v
    if (t.categoryId === 'salario' || (expected > 0 && v >= expected / 2)) salary = true
  }
  // Lo que traías de antes y decidiste sumar a este periodo ("Sumarlo a lo que te queda"): no es sueldo
  const carry = Math.max(0, profile.carryIn?.[period.start] ?? 0)
  return { received, salaryArrived: salary, carry, total: (salary ? received : received + expected) + carry }
}

/** Lo que salió de verdad (gastos de todo tipo, pagos únicos y abonos a deudas) en el periodo, antes de `before` (sin incluir). */
/**
 * Ajustes del periodo, NETOS por cuenta: si en total bajaron la cuenta (el banco tenía menos que Racha), esa plata
 * salió sin anotarse y cuenta como salida en "Te queda". Si en total la subieron, no es ingreso: es "de antes"
 * (ver carriedOver en reconcile.ts). Netear evita que un +X y luego un −X de la misma cuenta resten X.
 */
export function netAdjustOut(txs: Transaction[], toMain: ToMain, inRange: (date: string) => boolean) {
  const net = new Map<string, number>()
  for (const t of txs) if (t.type === 'ajuste' && inRange(t.date)) net.set(t.accountId, (net.get(t.accountId) ?? 0) + t.amount)
  let out = 0
  for (const [acc, n] of net) if (n < 0) out += toMain(-n, acc)
  return out
}

function periodOut(txs: Transaction[], toMain: ToMain, period: Period, before: string) {
  let s = 0
  for (const t of txs) {
    if (t.date < period.start || t.date >= before) continue
    if (t.type === 'gasto' || t.type === 'pago_deuda') s += toMain(t.amount, t.accountId)
  }
  return s + netAdjustOut(txs, toMain, (d) => d >= period.start && d < before)
}

/**
 * Límite de cada día. Con ingreso mensual: lo que te quedaba de verdad al empezar ese día (ingresos del periodo −
 * todo lo que salió antes de ese día − ahorro del periodo) repartido entre los días que faltan. Los gastos fijos solo
 * lo bajan cuando los pagas. Sin ingreso: el límite diario fijo del perfil. undefined = no hay límite.
 */
export function makeLimitOf(p: {
  profile: Pick<Profile, 'monthlyIncome' | 'savingsPct' | 'savings' | 'payday' | 'dailyLimit' | 'carryIn'>
  txs: Transaction[]
  toMain: ToMain
}): (date: string) => number | undefined {
  if (!p.profile.monthlyIncome) return () => p.profile.dailyLimit || undefined
  const cache = new Map<string, number>()
  return (date) => {
    let v = cache.get(date)
    if (v === undefined) {
      const period = payPeriod(p.profile.payday, date)
      const left =
        periodIncome(p.profile, p.txs, p.toMain, period, date).total -
        periodOut(p.txs, p.toMain, period, date) -
        plannedSaving(p.profile, period.start).amount
      v = Math.max(0, Math.floor(left / (daysBetween(date, period.end) + 1)))
      cache.set(date, v)
    }
    return v
  }
}

/**
 * Días en que gastaste más que el límite de ese día (sin gastos fijos), en moneda principal.
 * No rompen la racha: el calendario los pinta en rojo.
 */
export function overLimitDays(byDay: Map<string, number>, limitOf: (date: string) => number | undefined) {
  const out = new Set<string>()
  for (const [d, s] of byDay) {
    const limit = limitOf(d)
    if (limit !== undefined && s > limit + 0.005) out.add(d)
  }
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

/** Un pago fijo (o cuota de deuda) del periodo y si ya se pagó */
export interface DueItem {
  id: string
  name: string
  emoji: string
  /** Monto mensual esperado, en moneda principal */
  amount: number
  /** Ya se registró su pago en este periodo */
  paid: boolean
  /** Lo que se pagó (puede ser distinto a lo esperado) */
  paidAmount?: number
}

/**
 * Pagos fijos (los que no son presupuesto: arriendo, internet, suscripciones…) y cuotas de deudas del periodo, con
 * si ya se pagaron. Un gasto paga un fijo de su misma categoría: primero el que se llame como el comercio o la nota
 * ("Netflix"), si no, el de monto más parecido. Una cuota se paga con un abono a esa deuda.
 */
export function dueItems(
  profile: Pick<Profile, 'fixedExpenses'>,
  debts: Debt[],
  txs: Transaction[],
  toMain: ToMain,
  convert: (amount: number, code: string) => number,
  period: Period,
  upTo: string,
): DueItem[] {
  const items: DueItem[] = (profile.fixedExpenses ?? [])
    .filter((i) => !isBudgetItem(i) && i.amount > 0)
    .map((i) => ({ id: i.id, name: i.name, emoji: i.emoji, amount: i.amount, paid: false }))
  const catOf = new Map((profile.fixedExpenses ?? []).map((i) => [i.id, i.categoryId]))
  const inPeriod = txs.filter((t) => t.date >= period.start && t.date <= upTo)
  for (const t of inPeriod) {
    if (t.type !== 'gasto' || !t.categoryId) continue
    const open = items.filter((i) => !i.paid && catOf.get(i.id) === t.categoryId)
    if (!open.length) continue
    const v = toMain(t.amount, t.accountId)
    const text = (t.note ?? '').toLowerCase()
    const hit =
      open.find((i) => i.name.trim().length > 2 && text.includes(i.name.trim().toLowerCase().split(/\s+/)[0])) ??
      open.reduce((best, i) => (Math.abs(i.amount - v) < Math.abs(best.amount - v) ? i : best))
    hit.paid = true
    hit.paidAmount = v
  }
  for (const d of debts) {
    if (d.balance <= 0 && !inPeriod.some((t) => t.type === 'pago_deuda' && t.debtId === d.id)) continue
    if (!(d.monthlyPayment > 0)) continue
    const paidV = inPeriod.filter((t) => t.type === 'pago_deuda' && t.debtId === d.id).reduce((s, t) => s + toMain(t.amount, t.accountId), 0)
    // Con plan de deudas: lo que toca este mes (cuota + extra + cuotas liberadas). Abonar parte deja pendiente el resto.
    if (d.planPayment !== undefined) {
      const planned = convert(d.planPayment, d.currency)
      const paid = paidV >= planned - 0.005
      items.push({ id: `debt:${d.id}`, name: d.name, emoji: '💳', amount: paid ? planned : planned - paidV, paid, paidAmount: paidV || undefined })
      continue
    }
    items.push({ id: `debt:${d.id}`, name: d.name, emoji: '💳', amount: convert(d.monthlyPayment, d.currency), paid: paidV > 0, paidAmount: paidV || undefined })
  }
  return items
}

export interface MonthBalance {
  /** Ingreso mensual declarado (esperado) */
  income: number
  /** Ingreso con el que se cuenta: lo que entró, o lo esperado mientras no llega el sueldo (ver periodIncome) */
  incomeUsed: number
  /** Ingresos registrados en el periodo */
  incomeReceived: number
  /** true = ya llegó el sueldo de este periodo */
  salaryArrived: boolean
  /** Lo de antes del periodo que sumaste a este periodo (ya está incluido en incomeUsed) */
  carryIn: number
  /** Ahorro del periodo: lo que decidiste apartar o, sin decisión, savingsPct del ingreso */
  saving: number
  /** true = ya decidiste cuánto apartar en este periodo */
  savingDecided: boolean
  /** Ingreso − ahorro: lo que hay para gastar en el periodo */
  budget: number
  /** Gastos del día a día (sin categorías de gastos fijos ni pagos únicos) */
  variableSpent: number
  /** Gastos en categorías de gastos fijos y presupuestos (arriendo, mercado, transporte…) */
  fixedSpent: number
  /** Neto que pasó a bolsillos en el periodo (lo que metiste − lo que sacaste; negativo si sacaste más) */
  pocketNet: number
  /** Pagos únicos del periodo */
  oneOffSpent: number
  /** Abonos a deudas en el periodo */
  debtPaid: number
  /** Ajustes negativos del periodo: plata que salió sin anotarse */
  adjustOut: number
  /** Todo lo que salió en el periodo */
  totalOut: number
  /** budget − totalOut (negativo = te pasaste) */
  remaining: number
  /** Pagos fijos y cuotas del periodo, con si ya se pagaron */
  due: DueItem[]
  /** Lo que falta por pagar de `due` (no se resta de remaining: es un aviso) */
  duePending: number
  /** Periodo de pago actual */
  period: Period
  /** Días del periodo */
  daysInMonth: number
  /** Día del periodo de hoy (1…) */
  day: number
  /** Días que quedan contando hoy */
  daysLeft: number
  /** Lo que puedes gastar por día el resto del periodo (0 si ya no queda) */
  perDayLeft: number
  /** Límite de hoy: lo que quedaba al empezar el día ÷ días que quedan (no cambia mientras gastas hoy) */
  todayLimit: number
  /** Gasto del día a día de hoy */
  spentToday: number
  status: MonthStatus
}

/**
 * Balance del periodo de pago (de tu día de pago al día anterior al siguiente; sin día de pago, el mes calendario),
 * con lo que de verdad entró y salió: te queda = ingresos − todo lo gastado (fijos, día a día, pagos únicos y abonos)
 * − ahorro. Los fijos que aún no pagas no se restan: salen aparte en `due`. Todo en moneda principal.
 * verde = vas bien; amarillo = hoy ya pasaste el límite del día; rojo = gastaste más de lo que entró.
 * Devuelve undefined si no hay ingreso mensual.
 */
export function monthBalance(p: {
  profile: Pick<Profile, 'monthlyIncome' | 'fixedExpenses' | 'savingsPct' | 'savings' | 'payday' | 'dailyLimit' | 'carryIn'>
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
  const period = payPeriod(profile.payday, today)
  const planned = plannedSaving(profile, period.start)
  const saving = planned.amount
  const inc = periodIncome(profile, txs, toMain, period, today)
  const budget = inc.total - saving

  const fixedCats = fixedCategories(profile.fixedExpenses)
  let variableSpent = 0
  let spentToday = 0
  let oneOffSpent = 0
  let pocketNet = 0
  let fixedSpent = 0
  let debtPaid = 0
  const adjOut = netAdjustOut(txs, toMain, (d) => d >= period.start && d <= today)
  for (const t of txs) {
    if (t.date < period.start || t.date > today) continue
    const v = toMain(t.amount, t.accountId)
    if (t.type === 'gasto') {
      if (t.pocketMove) pocketNet += v
      else if (t.oneOff) oneOffSpent += v
      else if (t.categoryId && fixedCats.has(t.categoryId)) fixedSpent += v
      else {
        variableSpent += v
        if (t.date === today) spentToday += v
      }
    } else if (t.type === 'pago_deuda') debtPaid += v
  }
  const totalOut = variableSpent + fixedSpent + oneOffSpent + pocketNet + debtPaid + adjOut
  // Redondeado a centavos: sumas de decimales no deben dejar "te pasaste por 0,00"
  const remaining = Math.round((budget - totalOut) * 100) / 100
  const due = dueItems(profile, p.debts, txs, toMain, p.convert, period, today)
  const duePending = due.filter((d) => !d.paid).reduce((s, d) => s + d.amount, 0)

  const daysInMonth = daysBetween(period.start, period.end) + 1
  const day = daysBetween(period.start, today) + 1
  const daysLeft = daysInMonth - day + 1
  const todayLimit = makeLimitOf({ profile, txs, toMain })(today) ?? 0
  const status: MonthStatus = remaining < -0.005 ? 'rojo' : spentToday > todayLimit + 0.005 ? 'amarillo' : 'verde'
  return {
    income,
    incomeUsed: inc.total,
    incomeReceived: inc.received,
    salaryArrived: inc.salaryArrived,
    carryIn: inc.carry,
    saving,
    savingDecided: planned.decided,
    budget,
    variableSpent,
    fixedSpent,
    oneOffSpent,
    pocketNet,
    debtPaid,
    adjustOut: adjOut,
    totalOut,
    remaining,
    due,
    duePending,
    period,
    daysInMonth,
    day,
    daysLeft,
    perDayLeft: remaining > 0 ? Math.floor(remaining / daysLeft) : 0,
    todayLimit,
    spentToday,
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
    if (t.type !== 'gasto' || t.oneOff || !t.categoryId || t.date < period.start || t.date > period.end) continue
    spentBy.set(t.categoryId, (spentBy.get(t.categoryId) ?? 0) + toMain(t.amount, t.accountId))
  }
  return list.map((item) => {
    const spent = Math.round((spentBy.get(item.categoryId!) ?? 0) * 100) / 100
    return { item, spent, left: Math.round((item.amount - spent) * 100) / 100, pct: spent / item.amount }
  })
}

