import {
  db,
  type Account,
  type AccountType,
  type CustomCategory,
  type Debt,
  type DebtStrategy,
  type MonthlyItem,
  type Profile,
  type SavingsEntry,
  type Transaction,
} from './db'
import { legacyAnchor, paidInMonth, withBalance } from './debts'
import { freezesOf, itemsForLevel, type Achievement } from './game'
import { computeStreak, FREEZE_EVERY, FREEZE_MAX, MILESTONES, REPAIR_XP_PER_DAY, seedCheckIns, streakOf, xpMultiplier } from './streak'
import { celebrate } from './celebrate'
import {
  categoryBudgets,
  fixedCategories,
  isBudgetItem,
  isMovement,
  levelFromXp,
  makeLimitOf,
  makeToMain,
  payPeriod,
  rateOf,
  pocketIds,
  savingsDecisionId,
  spendView,
  spentOn,
  sumItems,
} from './finance'
import { money, parseDate, todayStr, uid } from './format'
import { ACCOUNT_TYPES } from './catalog'
import { addTemplate, buildTemplate } from '../../supabase/functions/_shared/smsTemplate'
import { bankCheck, reconcileId, type BankCheck } from './reconcile'

/** Máximo de movimientos al día que dan XP (evita registrar basura para subir de nivel). */
const XP_TX_CAP_PER_DAY = 10
export const XP = {
  tx: 5,
  dayClosed: 10,
  onboarding: 50,
  newAccount: 10,
  newDebt: 10,
  cuota: 50,
  extra: 100,
  payoff: 500,
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Lee y modifica el perfil dentro de UNA transacción de base de datos: si dos acciones corren a la vez
 * (sumar XP mientras se gasta un congelador), ninguna pisa el cambio de la otra con datos viejos.
 * `fn` recibe el perfil leído dentro de la transacción y devuelve solo los campos que cambian
 * (o undefined para no escribir nada). Las celebraciones van DESPUÉS, cuando ya se guardó.
 */
async function editProfile<R>(userId: string, fn: (p: Profile) => { patch: Partial<Profile>; result: R } | undefined): Promise<R | undefined> {
  return db.transaction('rw', db.profiles, async () => {
    const p = await db.profiles.get(userId)
    if (!p) return undefined
    const out = fn(p)
    if (!out) return undefined
    if (Object.keys(out.patch).length) await db.profiles.update(userId, out.patch)
    return out.result
  })
}

/**
 * Suma XP. Con racha viva rinde más (×1.5 desde 7 días, ×2 desde 30): el multiplicador se calcula con la
 * racha guardada en el perfil, dentro de la misma transacción.
 */
export async function addXp(userId: string, amount: number, label?: string) {
  const r = await editProfile(userId, (p) => {
    const mult = amount > 0 ? xpMultiplier(streakOf(p).current) : 1
    const gained = Math.round(amount * mult)
    const before = levelFromXp(p.xp).level
    const xp = p.xp + gained
    const after = levelFromXp(xp).level
    return { patch: { xp }, result: { before, after, gained, mult } }
  })
  if (!r) return
  celebrate.emit({
    kind: 'xp',
    amount: r.gained,
    label: r.mult > 1 ? `${label ? label + ' · ' : ''}×${r.mult} 🔥` : label,
  })
  if (r.after > r.before) {
    const items: string[] = []
    for (let l = r.before + 1; l <= r.after; l++) items.push(...itemsForLevel(l).map((i) => i.emoji ?? '🎨'))
    celebrate.emit({ kind: 'levelup', level: r.after, unlocked: items.length })
  }
}

// ---------------------------------------------------------------------------
// Racha
// ---------------------------------------------------------------------------

/** Días en que el usuario registró algo a mano antes de existir los check-ins (migración, ver seedCheckIns) */
async function seedFor(userId: string, includeToday: boolean) {
  const txs = await db.transactions.where('userId').equals(userId).toArray()
  return seedCheckIns(txs, todayStr(), includeToday)
}

/** Primera vez con el sistema nuevo: llena los días cerrados con el historial. No celebra nada. */
export async function migrateCheckIns(userId: string) {
  await db.transaction('rw', db.profiles, db.transactions, async () => {
    const p = await db.profiles.get(userId)
    if (!p || p.checkIns) return
    await db.profiles.update(userId, { checkIns: await seedFor(userId, true) })
  })
}

/**
 * Cierra el día de hoy: lo llaman registrar algo a mano, revisar los SMS y "Hoy no gasté nada".
 * La primera vez del día: enciende el fuego (celebración), +XP y, cada 7 días de racha, un congelador.
 * `noSpend`: "Hoy no gasté nada" → además queda en `noSpendDays` (aunque el día ya estuviera cerrado).
 */
export async function checkIn(userId: string, opts: { noSpend?: boolean } = {}) {
  const today = todayStr()
  const r = await db.transaction('rw', db.profiles, db.transactions, async () => {
    const p = await db.profiles.get(userId)
    if (!p) return undefined
    if (opts.noSpend && !p.noSpendDays?.includes(today)) {
      await db.profiles.update(userId, {
        noSpendDays: [...(p.noSpendDays ?? []), today].sort(),
      })
    }
    const base = p.checkIns ?? (await seedFor(userId, false))
    if (base.includes(today)) return undefined
    const checkIns = [...base, today].sort()
    const days = computeStreak(checkIns, p.frozenDays, today).current
    const patch: Partial<Profile> = { checkIns }
    const gotFreeze = days % FREEZE_EVERY === 0 && freezesOf(p) < FREEZE_MAX
    if (gotFreeze) patch.freezes = freezesOf(p) + 1
    await db.profiles.update(userId, patch)
    return { days, gotFreeze }
  })
  if (!r) return
  globalThis.navigator?.vibrate?.([15, 60, 30])
  celebrate.emit({
    kind: 'streak',
    days: r.days,
    milestone: MILESTONES.includes(r.days),
    gotFreeze: r.gotFreeze,
  })
  await addXp(userId, XP.dayClosed, 'Día cerrado')
}

/**
 * "Nada, de verdad": confirma que un día pasado (ayer) no tuvo gastos. Solo deja de preguntar por ese día:
 * no cierra el día ni salva la racha (la racha cuenta el día en que abriste la app).
 */
export async function markNoSpend(userId: string, day: string) {
  await editProfile(userId, (p) =>
    p.noSpendDays?.includes(day)
      ? undefined
      : {
          patch: { noSpendDays: [...(p.noSpendDays ?? []), day].sort() },
          result: true,
        },
  )
}

/**
 * Repara una racha perdida hace poco: los días que faltaron cuentan como salvados y se paga con XP del
 * nivel actual (nunca te baja de nivel). 'poor' = no te alcanza el XP.
 */
export async function repairStreak(userId: string) {
  const r = await editProfile<'poor' | { cost: number; days: number }>(userId, (p) => {
    const lost = streakOf(p).lost
    if (!lost?.repairable) return undefined
    const cost = REPAIR_XP_PER_DAY * lost.gap.length
    if (levelFromXp(p.xp).into < cost) return { patch: {}, result: 'poor' as const }
    return {
      patch: {
        xp: p.xp - cost,
        frozenDays: [...new Set([...(p.frozenDays ?? []), ...lost.gap])].sort(),
        streakLossSeen: lost.lastDay,
      },
      result: { cost, days: lost.days + lost.gap.length },
    }
  })
  if (r && r !== 'poor') {
    globalThis.navigator?.vibrate?.([10, 40, 20, 40, 30])
    celebrate.emit({
      kind: 'info',
      text: `🩹 Racha reparada (−${r.cost} XP). Cierra el día de hoy para seguir sumando`,
    })
  }
  return r
}

/** "Empezar de nuevo": no volver a mostrar el aviso de esta racha perdida. */
export async function dismissStreakLoss(userId: string, lastDay: string) {
  await editProfile(userId, (p) => (p.streakLossSeen === lastDay ? undefined : { patch: { streakLossSeen: lastDay }, result: true }))
}

/** Revisar movimientos que llegaron por SMS (quedan confirmados) y cerrar el día. */
export async function markReviewed(userId: string, ids: string[]) {
  const confirmed: Transaction[] = []
  await db.transaction('rw', db.transactions, async () => {
    for (const id of ids) {
      const t = await db.transactions.get(id)
      if (!t) continue
      if (t.pending) {
        // Sin monto (SMS en otra moneda sin tasa): hay que abrirlo y escribir cuánto fue; "Todo bien" no lo confirma
        if (!(t.amount > 0)) continue
        // Posible repetido de uno ya registrado: el usuario decide uno por uno
        if (t.dupOf) continue
        // Leído por la IA o el lector genérico (banco nuevo): puede ser publicidad con un monto ("QAR 450,000 up for
        // grabs"). Se confirma uno por uno, abriéndolo; "Todo bien" no lo confirma en bloque.
        if (t.smsText || t.smsExtraction) continue
        // Plata entre tus cuentas: hay que decir a dónde fue
        if (t.ownRoute) continue
        // "Por revisar" confirmado tal cual: ahora sí cuenta
        await db.transactions.put(confirmedCopy(t))
        confirmed.push(t)
      } else await db.transactions.update(id, { reviewed: true })
    }
  })
  for (const t of confirmed) await learnFromConfirmed(userId, t, t)
  await checkIn(userId)
}

/** Un "por revisar" ya confirmado: cuenta normal, sin el SMS guardado */
function confirmedCopy(t: Transaction): Transaction {
  const out: Transaction = { ...t, reviewed: true }
  delete out.pending
  delete out.smsText
  delete out.smsExtraction
  delete out.dupOf
  return out
}

/**
 * Última carga en bloque ("Cargar SMS del mes"): los movimientos de SMS que se guardaron juntos (mismo `createdAt`,
 * dos o más; los que llegan solos uno por uno tienen cada uno su hora). undefined si no hay.
 */
export async function lastSmsImport(userId: string): Promise<{ at: number; ids: string[] } | undefined> {
  const sms = await db.transactions
    .where('userId')
    .equals(userId)
    .filter((t) => t.source === 'sms' && !t.undone)
    .toArray()
  const byAt = new Map<number, string[]>()
  for (const t of sms) byAt.set(t.createdAt, [...(byAt.get(t.createdAt) ?? []), t.id])
  let best: { at: number; ids: string[] } | undefined
  for (const [at, ids] of byAt) if (ids.length >= 2 && (!best || at > best.at)) best = { at, ids }
  return best
}

/**
 * Deshace una carga en bloque: esos movimientos quedan "deshechos" (no cuentan en nada). No se borran: así
 * "Cargar SMS" los puede volver a cargar (un borrado, en cambio, nunca revive: ver ingest-sms).
 */
export async function undoSmsImport(ids: string[]) {
  await db.transactions.where('id').anyOf(ids).modify({ undone: true })
}

/** "No es un movimiento": borra el "por revisar" (el SMS repetido no lo revive, ver ingest-sms). */
export async function discardPendingSms(id: string) {
  await db.transaction('rw', db.transactions, async () => {
    const t = await db.transactions.get(id)
    // Era el SMS repetido de uno ya registrado: ese ya tuvo su SMS, la próxima compra igual no es repetida
    if (t?.dupOf) await db.transactions.update(t.dupOf, { smsMatched: true })
    await db.transactions.delete(id)
  })
}

/**
 * El usuario confirmó (tal cual o editado) un SMS de un banco que Racha no conocía: se arma la plantilla de
 * ese banco para que los siguientes SMS entren solos, y si el SMS traía tarjeta/cuenta, se recuerda a qué
 * cuenta de Racha va.
 */
async function learnFromConfirmed(userId: string, before: Transaction, after: Transaction) {
  const ex = before.smsExtraction
  if (!before.smsText || !ex) return
  const tpl = buildTemplate(before.smsText, {
    ...ex,
    type: after.type === 'ingreso' ? 'ingreso' : 'gasto',
  })
  await editProfile(userId, (p) => {
    const sms = p.smsCapture ?? {}
    const next: NonNullable<Profile['smsCapture']> = { ...sms }
    if (tpl) next.templates = addTemplate(sms.templates, tpl)
    if (ex.refText && !sms.accounts?.[ex.refText]) next.accounts = { ...sms.accounts, [ex.refText]: after.accountId }
    return tpl || next.accounts !== sms.accounts ? { patch: { smsCapture: next }, result: true } : undefined
  })
  if (tpl)
    celebrate.emit({
      kind: 'info',
      text: '🧠 Racha aprendió el formato de tu banco: los próximos SMS entran solos',
    })
}

/** Desbloquea logros (una sola celebración aunque sean varios) y suma su XP. */
export async function unlockAchievements(userId: string, list: Achievement[]) {
  if (list.length === 0) return
  const fresh = await editProfile(userId, (p) => {
    const achievements = { ...p.achievements }
    const fresh = list.filter((a) => !achievements[a.id])
    if (fresh.length === 0) return undefined
    for (const a of fresh) achievements[a.id] = Date.now()
    return { patch: { achievements }, result: fresh }
  })
  if (!fresh) return
  celebrate.emit({
    kind: 'achievement',
    items: fresh.map((a) => ({ emoji: a.emoji, name: a.name })),
  })
  await addXp(
    userId,
    fresh.reduce((s, a) => s + a.xp, 0),
    fresh.length === 1 ? `Logro: ${fresh[0].name}` : `${fresh.length} logros`,
  )
}

/** Gasta congeladores para salvar días sin cumplir y mantener la racha. */
export async function applyFreezes(userId: string, days: string[], streakAfter: number) {
  if (days.length === 0) return
  const used = await editProfile(userId, (p) => {
    // Un día ya salvado (por otra llamada que corrió antes) no gasta otro congelador
    const done = new Set(p.frozenDays ?? [])
    const fresh = [...new Set(days)].filter((d) => !done.has(d))
    if (fresh.length === 0 || freezesOf(p) < fresh.length) return undefined
    return {
      patch: {
        freezes: freezesOf(p) - fresh.length,
        frozenDays: [...(p.frozenDays ?? []), ...fresh],
      },
      result: fresh.length,
    }
  })
  if (!used) return
  celebrate.emit({
    kind: 'freeze',
    text: `🧊 Usamos ${used === 1 ? 'un congelador' : `${used} congeladores`}: tu racha de ${streakAfter} días sigue viva`,
  })
}

export async function saveTransaction(tx: Transaction, isNew: boolean) {
  // El saldo de una deuda se calcula con sus pagos (debts.ts): guardar el pago ya lo baja.
  // Aquí solo leemos cómo estaba la deuda justo antes, para el XP y la celebración.
  let debtBefore: Debt | undefined
  let paidBefore = 0
  let prev: Transaction | undefined
  await db.transaction('rw', db.transactions, db.debts, async () => {
    prev = isNew ? undefined : await db.transactions.get(tx.id)
    // Editar un movimiento que llegó por SMS = ya lo revisaste
    if (prev?.source === 'sms') tx = { ...tx, reviewed: true }
    await anchorLegacyDebts(tx.userId, [prev?.type === 'pago_deuda' ? prev.debtId : undefined, tx.type === 'pago_deuda' ? tx.debtId : undefined])
    if (isNew && tx.type === 'pago_deuda' && tx.debtId) {
      const raw = await db.debts.get(tx.debtId)
      const all = (await db.transactions.where('userId').equals(tx.userId).toArray()).filter((t) => t.id !== tx.id)
      debtBefore = raw && withBalance(raw, all)
      paidBefore = paidInMonth(tx.debtId, all, tx.date)
    }
    await db.transactions.put(tx)
  })
  // Liquidar una deuda se celebra primero, antes de cualquier XP que pueda disparar "Subiste de nivel"
  if (debtBefore && debtBefore.balance > 0 && debtBefore.balance - tx.amount <= 0.005) {
    celebrate.emit({
      kind: 'payoff',
      name: debtBefore.name,
      emoji: debtBefore.emoji,
    })
  }

  // Usaste la app hoy: el día queda cerrado (antes del XP, así ya rinde con el multiplicador)
  await checkIn(tx.userId)

  if (isNew) {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const createdToday = await db.transactions
      .where('userId')
      .equals(tx.userId)
      .filter((t) => t.createdAt >= start.getTime() && t.type !== 'ajuste')
      .count()
    if (createdToday <= XP_TX_CAP_PER_DAY) await addXp(tx.userId, XP.tx)
  }

  if (debtBefore) await rewardDebtPayment(tx, debtBefore, paidBefore)

  // Un "por revisar" que el usuario confirmó editándolo: Racha aprende el formato del banco
  if (prev?.pending) await learnFromConfirmed(tx.userId, prev, tx)

  // Compra que llegó por SMS y el usuario le cambió la categoría: la próxima vez ese comercio llega ya bien
  if (prev?.source === 'sms' && prev.type === 'gasto' && tx.type === 'gasto' && prev.note && tx.categoryId && tx.categoryId !== prev.categoryId) {
    await learnMerchantCategory(tx.userId, prev.note, tx.categoryId)
  }

  if (tx.type === 'transferencia' && tx.toAccountId && tx.toAmount) {
    await learnRate(tx.userId, tx.accountId, tx.toAccountId, tx.amount, tx.toAmount)
  }

  if (tx.type === 'gasto' && !tx.oneOff && tx.date === todayStr()) {
    const p = await db.profiles.get(tx.userId)
    if (p && (p.dailyLimit || p.monthlyIncome)) {
      const accounts = await db.accounts.where('userId').equals(tx.userId).toArray()
      // Como cuenta para gastar: lo de los bolsillos no es del día a día (ver spendView)
      const all = spendView((await db.transactions.where('userId').equals(tx.userId).toArray()).filter(isMovement), pocketIds(accounts))
      const toMain = makeToMain(accounts, p.currency, p.rates)
      const fixed = fixedCategories(p.fixedExpenses)
      // El límite de hoy sale de lo que de verdad te quedaba al empezar el día en el periodo de pago (ver makeLimitOf)
      const limit = makeLimitOf({ profile: p, txs: all, toMain })(tx.date)
      const spent = spentOn(all, tx.date, toMain, fixed)
      // Avisamos solo al cruzar el límite, no en cada gasto posterior (y nunca por un gasto fijo)
      // Un gasto pagado desde un bolsillo no es del día a día: nunca avisa
      const fromPocket = pocketIds(accounts).has(tx.accountId)
      if (limit !== undefined && !fromPocket && !(tx.categoryId && fixed.has(tx.categoryId)) && spent > limit && spent - toMain(tx.amount, tx.accountId) <= limit) {
        celebrate.emit({
          kind: 'warn',
          text: p.monthlyIncome
            ? `Te pasaste del límite de hoy (${money(spent)} de ${money(limit)}). Lo de más se descuenta de los próximos días 💪`
            : `Te pasaste del límite de hoy (${money(spent)} de ${money(limit)}). Mañana es otro día 💪`,
        })
      }
    }
  }

  await warnBudget(tx)
}

/** Si este gasto hizo cruzar el 80 % o el 100 % del presupuesto de su categoría este mes, avisa (una vez por cruce). */
async function warnBudget(tx: Transaction) {
  if (tx.type !== 'gasto' || tx.oneOff || !tx.categoryId) return
  const p = await db.profiles.get(tx.userId)
  // Presupuestos de pago a pago (ver payPeriod): un gasto fuera del periodo actual no avisa
  const period = payPeriod(p?.payday)
  if (tx.date < period.start || tx.date > period.end) return
  if (!p?.fixedExpenses?.some((i) => i.categoryId === tx.categoryId && isBudgetItem(i))) return
  const all = (await db.transactions.where('userId').equals(tx.userId).toArray()).filter(isMovement)
  const accounts = await db.accounts.where('userId').equals(tx.userId).toArray()
  const toMain = makeToMain(accounts, p.currency, p.rates)
  const b = categoryBudgets(p.fixedExpenses, all, toMain, period).find((x) => x.item.categoryId === tx.categoryId)
  if (!b) return
  const before = (b.spent - toMain(tx.amount, tx.accountId)) / b.item.amount
  if (b.pct > 1 && before <= 1) {
    celebrate.emit({
      kind: 'warn',
      text: `${b.item.emoji} Te pasaste del presupuesto de ${b.item.name}: ${money(b.spent)} de ${money(b.item.amount)}`,
    })
  } else if (b.pct >= 0.8 && before < 0.8) {
    celebrate.emit({
      kind: 'warn',
      text: `${b.item.emoji} Ya usaste el ${Math.round(b.pct * 100)} % de ${b.item.name}: te quedan ${money(b.left)}`,
    })
  }
}

/**
 * Cambia la categoría de un movimiento ya registrado (vista "Otros"). Si vino de un SMS, Racha recuerda el
 * comercio para que los próximos lleguen ya bien.
 */
export async function setTxCategory(tx: Transaction, categoryId: string) {
  if (tx.categoryId === categoryId) return
  await db.transactions.update(tx.id, {
    categoryId,
    ...(tx.source === 'sms' ? { reviewed: true } : {}),
  })
  if (tx.source === 'sms' && tx.type === 'gasto' && tx.note) await learnMerchantCategory(tx.userId, tx.note, categoryId)
  await warnBudget({ ...tx, categoryId })
}

/** Recuerda la categoría de un comercio para los próximos SMS (la usa ingest-sms). */
export async function learnMerchantCategory(userId: string, merchant: string, categoryId: string) {
  const key = merchant.trim().toLowerCase()
  if (!key) return
  await editProfile(userId, (p) => {
    const sms = p.smsCapture ?? {}
    if (sms.merchantCategories?.[key] === categoryId) return undefined
    return {
      patch: {
        smsCapture: {
          ...sms,
          merchantCategories: { ...sms.merchantCategories, [key]: categoryId },
        },
      },
      result: true,
    }
  })
}

/** Cambia la configuración del registro desde SMS (viaja con el perfil a la nube, donde la lee ingest-sms). */
export async function saveSmsSettings(userId: string, patch: Partial<NonNullable<Profile['smsCapture']>>) {
  await editProfile(userId, (p) => ({
    patch: { smsCapture: { ...p.smsCapture, ...patch } },
    result: true,
  }))
}

/** Una transferencia entre monedas distintas nos dice la tasa real que usó el usuario. */
async function learnRate(userId: string, fromId: string, toId: string, amount: number, toAmount: number) {
  const [from, to] = await Promise.all([db.accounts.get(fromId), db.accounts.get(toId)])
  if (!from || !to || from.currency === to.currency || amount <= 0 || toAmount <= 0) return
  const learned = await editProfile(userId, (p) => {
    const rates = { ...p.rates }
    const rFrom = rateOf(from.currency, p.currency, rates)
    const rTo = rateOf(to.currency, p.currency, rates)
    let code: string | undefined
    if (to.currency !== p.currency && rFrom) {
      rates[to.currency] = (amount * rFrom) / toAmount
      code = to.currency
    } else if (from.currency !== p.currency && rTo) {
      rates[from.currency] = (toAmount * rTo) / amount
      code = from.currency
    }
    if (!code) return undefined
    return { patch: { rates }, result: { code, rate: rates[code] } }
  })
  if (!learned) return
  celebrate.emit({
    kind: 'info',
    text: `Tasa actualizada: 1 ${learned.code} = ${money(learned.rate)}`,
  })
}

/** Crea o edita una categoría propia (vive en el perfil, así se sincroniza sin tablas nuevas). */
export async function saveCustomCategory(userId: string, cat: CustomCategory) {
  await editProfile(userId, (p) => {
    const list = p.customCategories ?? []
    const customCategories = list.some((c) => c.id === cat.id) ? list.map((c) => (c.id === cat.id ? cat : c)) : [...list, cat]
    return { patch: { customCategories }, result: true }
  })
}

/** Borra una categoría propia. Sus movimientos no se tocan: se ven como "Otros". */
export async function deleteCustomCategory(userId: string, id: string) {
  await editProfile(userId, (p) => ({
    patch: {
      customCategories: (p.customCategories ?? []).filter((c) => c.id !== id),
    },
    result: true,
  }))
}

/** Quita una cuota declarada en el onboarding (y recalcula su suma) sin pisar otros cambios del perfil. */
export async function removeDebtItem(userId: string, itemId: string) {
  await editProfile(userId, (p) => {
    const debtItems = (p.debtItems ?? []).filter((i) => i.id !== itemId)
    return {
      patch: { debtItems, monthlyDebtPayments: sumItems(debtItems) },
      result: true,
    }
  })
}

export async function setRate(userId: string, code: string, rate: number | undefined) {
  await editProfile(userId, (p) => {
    const rates = { ...p.rates }
    if (rate && rate > 0) rates[code] = rate
    else delete rates[code]
    return { patch: { rates }, result: true }
  })
}

/**
 * Cambia la moneda principal y re-expresa en la nueva moneda todo lo que el perfil guarda en ella:
 * tasas, ingreso, límite diario, cuotas declaradas, gastos fijos, el pago extra del plan de deudas y el bolsillo de ahorro.
 */
export async function changeMainCurrency(userId: string, next: string) {
  await editProfile(userId, (p) => {
    if (p.currency === next) return undefined
    const r = p.rates?.[next]
    if (!r) return undefined
    const rates: Record<string, number> = {}
    for (const [code, v] of Object.entries(p.rates ?? {})) if (code !== next) rates[code] = v / r
    rates[p.currency] = 1 / r
    const conv = (n?: number) => (n === undefined ? undefined : round2(n / r))
    const convItems = (list: MonthlyItem[]) => list.map((i) => ({ ...i, amount: round2(i.amount / r) }))
    const patch: Partial<Profile> = {
      currency: next,
      rates,
      monthlyIncome: conv(p.monthlyIncome),
      monthlyDebtPayments: conv(p.monthlyDebtPayments),
      dailyLimit: conv(p.dailyLimit),
    }
    if (p.debtItems) patch.debtItems = convItems(p.debtItems)
    if (p.fixedExpenses) patch.fixedExpenses = convItems(p.fixedExpenses)
    if (p.debtPlan) patch.debtPlan = { ...p.debtPlan, extra: round2(p.debtPlan.extra / r) }
    if (p.savings)
      patch.savings = p.savings.map((e) => ({
        ...e,
        amount: round2(e.amount / r),
      }))
    if (p.carryIn) patch.carryIn = Object.fromEntries(Object.entries(p.carryIn).map(([k, v]) => [k, round2(v / r)]))
    return { patch, result: true }
  })
}

/**
 * Decide cuánto apartas en el periodo de pago que empieza en `period.start` (0 = "este mes no").
 * Reemplaza la decisión anterior de ese periodo. El dinero no se mueve: solo se separa en el bolsillo.
 */
export async function decideSaving(userId: string, period: { start: string; end: string }, amount: number) {
  await editProfile(userId, (p) => {
    const id = savingsDecisionId(period.start)
    const entry: SavingsEntry = {
      id,
      kind: 'periodo',
      date: period.start,
      end: period.end,
      amount: Math.max(0, round2(amount)),
      createdAt: Date.now(),
    }
    const prev = p.savings ?? []
    const savings = prev.some((e) => e.id === id) ? prev.map((e) => (e.id === id ? entry : e)) : [...prev, entry]
    return { patch: { savings }, result: true }
  })
}

/** "Usar ahorro": baja el bolsillo y queda en el historial. No crea un gasto (el dinero ya estaba en tus cuentas). */
export async function withdrawSaving(userId: string, amount: number, note?: string) {
  if (!(amount > 0)) return
  await editProfile(userId, (p) => {
    const entry: SavingsEntry = {
      id: uid(),
      kind: 'retiro',
      date: todayStr(),
      amount: round2(amount),
      createdAt: Date.now(),
    }
    if (note?.trim()) entry.note = note.trim()
    return { patch: { savings: [...(p.savings ?? []), entry] }, result: true }
  })
}

/** Borra un movimiento. Si era un pago de deuda, el saldo de la deuda sube solo (se calcula con los pagos). */
export async function deleteTransaction(id: string) {
  return db.transaction('rw', db.transactions, db.debts, async () => {
    const tx = await db.transactions.get(id)
    if (tx?.type === 'pago_deuda') await anchorLegacyDebts(tx.userId, [tx.debtId])
    await db.transactions.delete(id)
    return tx
  })
}

/** Deshacer un borrado: vuelve a poner el movimiento (un pago vuelve a contar para su deuda) sin dar XP. */
export async function restoreTransaction(tx: Transaction) {
  await db.transaction('rw', db.transactions, db.debts, async () => {
    if (tx.type === 'pago_deuda') await anchorLegacyDebts(tx.userId, [tx.debtId])
    await db.transactions.put(tx)
  })
}

/**
 * Deudas viejas (sin ancla): antes de agregar, editar o borrar uno de sus pagos se les escribe el ancla
 * equivalente a su saldo de hoy (ver `legacyAnchor` en debts.ts). Si no, el pago nuevo quedaría "dentro"
 * del saldo viejo y no se descontaría. Llamar dentro de una transacción con debts y transactions.
 */
async function anchorLegacyDebts(userId: string, ids: (string | undefined)[]) {
  let all: Transaction[] | undefined
  for (const id of new Set(ids)) {
    if (!id) continue
    const d = await db.debts.get(id)
    if (!d || typeof d.balanceAnchor === 'number') continue
    all ??= await db.transactions.where('userId').equals(userId).toArray()
    const anchor = legacyAnchor(d, all)
    if (anchor) await db.debts.update(id, anchor)
  }
}

// ---------------------------------------------------------------------------
// Deudas
// ---------------------------------------------------------------------------

/**
 * `before` es la deuda con su saldo CALCULADO justo antes del pago.
 * XP por pagar: la primera vez que se completa la cuota del mes = cuota (+50).
 * Abonos por encima de la cuota = pago extra (+100, máx. 1 por día y solo si es ≥ 10% de la cuota).
 * Liquidar la deuda = +500 y celebración.
 */
async function rewardDebtPayment(tx: Transaction, before: Debt, paidBefore: number) {
  const paysOff = before.balance > 0 && before.balance - tx.amount <= 0.005
  const cuota = Math.min(before.monthlyPayment, before.balance + paidBefore)
  const completesCuota = paidBefore < cuota - 0.005 && paidBefore + tx.amount >= cuota - 0.005
  const isExtra = paidBefore >= cuota - 0.005 || paidBefore + tx.amount > cuota + 0.005

  const month = tx.date.slice(0, 7)
  if (completesCuota && before.xpCuotaMonth !== month) {
    await db.debts.update(before.id, { xpCuotaMonth: month })
    await addXp(tx.userId, XP.cuota, 'Cuota pagada')
  }
  if (isExtra && tx.amount >= before.monthlyPayment * 0.1 && before.xpExtraDay !== tx.date) {
    await db.debts.update(before.id, { xpExtraDay: tx.date })
    await addXp(tx.userId, XP.extra, 'Pago extra')
  }
  if (paysOff) {
    // Los 500 XP solo la primera vez que se liquida
    if (!before.xpPayoff) {
      await db.debts.update(before.id, { xpPayoff: true })
      await addXp(tx.userId, XP.payoff, 'Deuda liquidada')
    }
  }
}

/** `debt` debe traer el saldo calculado (como la entrega useData()): el pago no puede pasarse de él. */
export async function payDebt(debt: Debt, amount: number, kind: 'cuota' | 'extra') {
  const paid = Math.min(round2(amount), debt.balance)
  if (paid <= 0) return
  // ¿El banco ya mandó el SMS de este pago (débito de la misma cuenta, mismo monto, ±2 días)? Ese gasto se
  // convierte en el abono, en vez de anotar otro: si no, el pago se restaría dos veces.
  const today = todayStr()
  const sms = (await db.transactions.where('userId').equals(debt.userId).toArray()).find(
    (t) =>
      t.source === 'sms' &&
      t.type === 'gasto' &&
      !t.pending &&
      !t.undone &&
      !t.checkpoint &&
      t.accountId === debt.payFromAccountId &&
      Math.abs(t.amount - paid) <= 0.01 &&
      Math.abs(parseDate(t.date).getTime() - parseDate(today).getTime()) <= 2 * 86_400_000,
  )
  if (sms) {
    const tx: Transaction = { ...sms, type: 'pago_deuda', debtId: debt.id, reviewed: true }
    delete tx.categoryId
    delete tx.oneOff
    // Mismo id: reemplaza al gasto. Como pago nuevo de la deuda (XP y celebración si la liquida)
    await saveTransaction(tx, true)
    celebrate.emit({ kind: 'info', text: `Usé el SMS del banco de ${money(sms.amount, { currency: debt.currency })} como este pago ✓` })
    return
  }
  await saveTransaction(
    {
      id: uid(),
      userId: debt.userId,
      type: 'pago_deuda',
      amount: paid,
      accountId: debt.payFromAccountId,
      debtId: debt.id,
      date: todayStr(),
      note: kind === 'extra' ? 'Pago extra' : 'Cuota',
      createdAt: Date.now(),
    },
    true,
  )
}

export type DebtInput = Omit<Debt, 'id' | 'userId' | 'createdAt' | 'originalBalance' | 'paidOffAt' | 'balanceAnchor' | 'anchorAt'>

export async function createDebt(userId: string, data: DebtInput) {
  const balance = round2(data.balance)
  const debt: Debt = {
    ...data,
    id: uid(),
    userId,
    balance,
    // Ancla = saldo inicial. anchorAt 0 = cuentan TODOS sus pagos (una deuda nueva aún no tiene ninguno):
    // así un pago hecho en otro teléfono con el reloj algo atrasado no se queda por fuera.
    balanceAnchor: balance,
    anchorAt: 0,
    originalBalance: balance,
    createdAt: Date.now(),
  }
  await db.debts.add(debt)
  await addXp(userId, XP.newDebt, 'Deuda registrada')
  return debt
}

/**
 * Edita una deuda. Un `balance` distinto del saldo actual (calculado) es un "Ajustar saldo": pasa a ser el
 * ancla y desde ahora solo cuentan los pagos posteriores. Si el saldo no cambió (el formulario de edición
 * siempre lo manda) no se toca: reescribir el `balance` de una deuda vieja descontaría dos veces sus pagos.
 */
export async function updateDebt(id: string, data: Partial<DebtInput>) {
  await db.transaction('rw', db.debts, db.transactions, async () => {
    const d = await db.debts.get(id)
    if (!d) return
    const patch: Partial<Debt> = { ...data }
    delete patch.balance
    if (data.balance !== undefined) {
      const balance = round2(data.balance)
      const current = withBalance(d, await db.transactions.where('userId').equals(d.userId).toArray()).balance
      if (balance !== current) {
        Object.assign(patch, {
          balance,
          balanceAnchor: balance,
          anchorAt: Date.now(),
        })
        // Si el saldo real es mayor que el original (intereses, más compras), el progreso parte de ahí
        if (balance > d.originalBalance) patch.originalBalance = balance
      }
    }
    if (Object.keys(patch).length) await db.debts.update(id, patch)
  })
}

export async function deleteDebt(id: string) {
  await db.debts.delete(id)
}

export async function createAccount(
  userId: string,
  data: {
    name: string
    type: AccountType
    initialBalance: number
    currency: string
    isPrimary?: boolean
  },
) {
  const acc: Account = {
    id: uid(),
    userId,
    name: data.name.trim() || ACCOUNT_TYPES[data.type].label,
    type: data.type,
    initialBalance: data.initialBalance,
    isPrimary: !!data.isPrimary,
    currency: data.currency,
    color: ACCOUNT_TYPES[data.type].color,
    archived: false,
    createdAt: Date.now(),
  }
  await db.accounts.add(acc)
  return acc
}

export async function setPrimary(userId: string, accountId: string) {
  await db.transaction('rw', db.accounts, async () => {
    const all = await db.accounts.where('userId').equals(userId).toArray()
    for (const a of all) await db.accounts.update(a.id, { isPrimary: a.id === accountId })
  })
}

/**
 * "Ajustar saldo": guarda la diferencia entre lo que dice el banco (`real`) y Racha (`current`) como un ajuste (no es
 * ingreso ni gasto). Con `opts.id` el ajuste tiene un id fijo: si ya existe (este teléfono ya ajustó ese mismo saldo
 * del banco), se le suma la diferencia nueva en vez de crear otro.
 */
export async function adjustBalance(acc: Account, current: number, real: number, opts: { id?: string; date?: string; note?: string } = {}) {
  const diff = round2(real - current)
  if (diff === 0) return
  await db.transaction('rw', db.transactions, async () => {
    const prev = opts.id ? await db.transactions.get(opts.id) : undefined
    await db.transactions.put({
      id: opts.id ?? uid(),
      userId: acc.userId,
      type: 'ajuste',
      amount: round2((prev?.type === 'ajuste' ? prev.amount : 0) + diff),
      accountId: acc.id,
      date: opts.date ?? todayStr(),
      note: opts.note ?? 'Ajuste de saldo',
      createdAt: prev?.createdAt ?? Date.now(),
    })
  })
  await checkIn(acc.userId)
}

/**
 * "Ya lo tenía de antes → Ajustar": iguala la cuenta al saldo del banco con un ajuste de id fijo
 * (`adj_<cuenta>_<SMS>`), así dos teléfonos que ajustan el mismo saldo no lo duplican. No cambia "Te queda".
 */
export async function reconcileToBank(userId: string, acc: Account, check: BankCheck) {
  if (acc.userId !== userId) return
  // Se recalcula con lo guardado: un doble toque (o una tarjeta vieja) no ajusta dos veces
  const all = await db.transactions.where('userId').equals(userId).toArray()
  const fresh = bankCheck(
    acc,
    all.filter(isMovement),
    all.filter((t) => t.checkpoint),
  )
  if (!fresh || fresh.matches || fresh.at.key !== check.at.key) return
  await adjustBalance(acc, fresh.racha, fresh.bank, {
    id: reconcileId(acc.id, fresh),
    date: fresh.at.date,
    note: 'Ajuste con tu banco',
  })
}

/**
 * "Sumarlo a lo que te queda": el dinero que traías de antes del periodo (`amount`) cuenta como disponible en el
 * periodo que empieza en `periodStart`. `null` lo quita (vuelve a quedar aparte, como "de antes").
 */
export async function setCarryIn(userId: string, periodStart: string, amount: number | null) {
  await editProfile(userId, (p) => {
    const next = { ...(p.carryIn ?? {}) }
    if (amount && amount > 0) next[periodStart] = Math.round(amount * 100) / 100
    else delete next[periodStart]
    return {
      patch: { carryIn: Object.keys(next).length ? next : undefined },
      result: true,
    }
  })
}

/**
 * Cambia el día de pago. Lo que ya decidiste para el periodo actual (cuánto apartar y lo de antes que sumaste) pasa al
 * periodo nuevo, para que no quede huérfano ni se vuelva a preguntar.
 */
export async function setPayday(userId: string, payday: number, today = todayStr()) {
  await editProfile(userId, (p) => {
    if (!Number.isInteger(payday) || payday < 1 || payday > 31 || p.payday === payday) return undefined
    const from = payPeriod(p.payday, today)
    const to = payPeriod(payday, today)
    const patch: Partial<Profile> = { payday }
    if (from.start !== to.start) {
      const oldId = savingsDecisionId(from.start)
      const newId = savingsDecisionId(to.start)
      if (p.savings?.some((e) => e.id === oldId) && !p.savings.some((e) => e.id === newId)) {
        patch.savings = p.savings.map((e) => (e.id === oldId ? { ...e, id: newId, date: to.start, end: to.end } : e))
      }
      const carry = p.carryIn?.[from.start]
      if (carry !== undefined) {
        const next = { ...p.carryIn }
        delete next[from.start]
        next[to.start] = carry
        patch.carryIn = next
      }
    }
    return { patch, result: true }
  })
}

// ---------------------------------------------------------------------------
// Plan de deudas (bola de nieve / avalancha)
// ---------------------------------------------------------------------------

/** Aplica el plan del simulador. Las decisiones sobre cuotas ya liberadas se conservan. */
export async function applyDebtPlan(userId: string, strategy: DebtStrategy, extra: number) {
  await editProfile(userId, (p) => ({
    patch: { debtPlan: { strategy, extra: round2(Math.max(0, extra)), appliedAt: p.debtPlan?.appliedAt ?? Date.now(), freed: p.debtPlan?.freed } },
    result: undefined,
  }))
}

export async function removeDebtPlan(userId: string) {
  await db.profiles.update(userId, { debtPlan: undefined })
}

/**
 * Qué hacer con la cuota de una deuda que ya liquidaste: 'sigue' = pasa a la siguiente (bola de nieve);
 * 'bolsillo' = vuelve a ser dinero tuyo.
 */
export async function decideFreedDebt(userId: string, debtId: string, choice: 'sigue' | 'bolsillo') {
  await editProfile(userId, (p) =>
    p.debtPlan ? { patch: { debtPlan: { ...p.debtPlan, freed: { ...p.debtPlan.freed, [debtId]: choice } } }, result: undefined } : undefined,
  )
}

// ---------------------------------------------------------------------------
// Bolsillos
// ---------------------------------------------------------------------------

/**
 * Crea un bolsillo dentro de una cuenta (misma moneda). `initialBalance` = lo que ya tiene guardado: el saldo de
 * la cuenta no cambia (tu banco ya lo muestra aparte del disponible).
 */
export async function createPocket(userId: string, parent: Account, name: string, initialBalance = 0) {
  const acc: Account = {
    id: uid(),
    userId,
    name: name.trim() || 'Bolsillo',
    type: 'ahorro',
    initialBalance: round2(Math.max(0, initialBalance)),
    isPrimary: false,
    currency: parent.currency,
    color: ACCOUNT_TYPES.ahorro.color,
    archived: false,
    createdAt: Date.now(),
    pocket: true,
    parentId: parent.id,
  }
  await db.accounts.add(acc)
  return acc
}

/** Marca (o desmarca) una cuenta aparte como bolsillo: su plata deja de contar para gastar. La principal no puede. */
export async function setAccountPocket(account: Account, pocket: boolean) {
  if (account.isPrimary && pocket) return
  if (pocket) await db.accounts.update(account.id, { pocket: true })
  else await db.accounts.update(account.id, { pocket: undefined, parentId: undefined })
}

/** ¿Hacia la cuenta más de ahorro (Current < Savings < Regular Saver)? Entra al bolsillo (igual que en ingest-sms). */
const SAVING_RANK: Record<string, number> = { current: 0, savings: 1, saver: 2 }
export const intoPocket = (r: { from: string; to: string }) => (SAVING_RANK[r.to] ?? 0) > (SAVING_RANK[r.from] ?? 0)

/** Ruta de un traspaso entre tus cuentas del banco, como la guarda smsCapture.ownRoutes */
export const routeKey = (r: { from: string; to: string }) => `${r.from}>${r.to}`

/**
 * Respuesta a "¿A dónde fue esta plata?" de un traspaso entre tus cuentas del banco: 'gastar' (sigue siendo plata
 * para gastar: no se mueve nada), el id de un bolsillo, o { nuevo: nombre } para crear uno dentro de la cuenta.
 * Se aprende para esa ruta (y la ruta al revés sale del mismo bolsillo), y se aplica a los demás que esperaban
 * con la misma ruta.
 */
export async function resolveOwnRoute(userId: string, tx: Transaction, choice: 'gastar' | string | { nuevo: string }) {
  if (!tx.ownRoute) return
  const key = routeKey(tx.ownRoute)
  const backKey = routeKey({ from: tx.ownRoute.to, to: tx.ownRoute.from })
  let target: string
  if (typeof choice === 'object') {
    const parent = await db.accounts.get(tx.accountId)
    if (!parent) return
    target = (await createPocket(userId, parent, choice.nuevo)).id
  } else target = choice
  await editProfile(userId, (p) => {
    const ownRoutes = { ...p.smsCapture?.ownRoutes, [key]: target }
    delete ownRoutes[backKey]
    return { patch: { smsCapture: { ...p.smsCapture, ownRoutes } }, result: true }
  })
  const waiting = (await db.transactions.where('userId').equals(userId).toArray()).filter(
    (t) => t.pending && t.ownRoute && (routeKey(t.ownRoute) === key || routeKey(t.ownRoute) === backKey),
  )
  await db.transaction('rw', db.transactions, async () => {
    for (const t of waiting) {
      if (target === 'gastar') {
        await db.transactions.delete(t.id)
        continue
      }
      const into = intoPocket(t.ownRoute!)
      const done: Transaction = { ...t, accountId: into ? t.accountId : target, toAccountId: into ? target : t.accountId, toAmount: t.toAmount ?? t.amount, reviewed: true }
      delete done.pending
      delete done.ownRoute
      await db.transactions.put(done)
    }
  })
  return { target, count: waiting.length }
}
