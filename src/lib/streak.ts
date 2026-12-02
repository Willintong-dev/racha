/**
 * Racha = días seguidos en que CERRASTE el día en la app: registraste algo a mano, revisaste los
 * movimientos que llegaron por SMS o marcaste "Hoy no gasté nada" (ver `checkIn` en actions.ts).
 *
 * Cuenta el día en que lo hiciste, no la fecha del movimiento: rellenar días pasados no salva la racha,
 * y los SMS que llegan solos tampoco (hay que entrar a revisarlos). Los días salvados con congelador o
 * reparados con XP (`frozenDays`) mantienen la racha y cuentan en ella.
 *
 * Todo sale del perfil, así cualquier acción (sumar XP, ganar un congelador) puede calcularla sin leer
 * los movimientos.
 */
import type { Profile, Transaction } from './db'
import { addDays, toDateStr, todayStr } from './format'

/** Un congelador nuevo cada tantos días de racha */
export const FREEZE_EVERY = 7
export const FREEZE_MAX = 2
/** Reparar una racha perdida cuesta esto por cada día que faltó (del XP del nivel actual: nunca te baja de nivel) */
export const REPAIR_XP_PER_DAY = 100
/** Solo se repara si faltaron como mucho estos días (si vuelves tarde, ya no) */
export const REPAIR_MAX_GAP = 2
/** Rachas más cortas que esto no muestran la pantalla de "perdiste tu racha" */
export const LOSS_MIN_DAYS = 3
export const MILESTONES = [7, 14, 30, 50, 100, 365]

export interface Streak {
  current: number
  best: number
  /** Días cerrados (sin contar congelados) */
  activeDays: Set<string>
  frozenDays: Set<string>
  todayDone: boolean
  /** El día se cerró por sí mismo (no con congelador) */
  isActive: (d: string) => boolean
  /**
   * Racha que se perdió hace poco (o no tan poco): cuántos días tenía, su último día y los días que faltaron
   * hasta ayer. `repairable` = aún se puede reparar con XP.
   */
  lost?: { days: number; lastDay: string; gap: string[]; repairable: boolean }
}

/** Hasta dónde mirar hacia atrás buscando una racha perdida */
const LOOKBACK = 400

export function computeStreak(checkIns: string[] | undefined, frozenDays: string[] | undefined, today = todayStr()): Streak {
  const active = new Set(checkIns ?? [])
  const frozen = new Set(frozenDays ?? [])
  const kept = (d: string) => active.has(d) || frozen.has(d)
  const runEndingAt = (d: string) => {
    let n = 0
    while (kept(d)) {
      n++
      d = addDays(d, -1)
    }
    return n
  }

  const todayDone = active.has(today)
  const yesterday = addDays(today, -1)
  const current = (todayDone ? 1 : 0) + runEndingAt(yesterday)

  let best = 0
  let run = 0
  let prev = ''
  for (const d of [...new Set([...active, ...frozen])].filter((d) => d <= today).sort()) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1
    best = Math.max(best, run)
    prev = d
  }

  let lost: Streak['lost']
  if (!kept(yesterday)) {
    const gap = [yesterday]
    let d = addDays(yesterday, -1)
    for (let i = 0; i < LOOKBACK && !kept(d); i++) {
      gap.unshift(d)
      d = addDays(d, -1)
    }
    const days = runEndingAt(d)
    if (days >= LOSS_MIN_DAYS) lost = { days, lastDay: d, gap, repairable: gap.length <= REPAIR_MAX_GAP }
  }

  return {
    current,
    best: Math.max(best, current),
    activeDays: active,
    frozenDays: frozen,
    todayDone,
    isActive: (d) => active.has(d),
    lost,
  }
}

export const streakOf = (p: Pick<Profile, 'checkIns' | 'frozenDays'>, today = todayStr()) => computeStreak(p.checkIns, p.frozenDays, today)

/** Con racha viva todo el XP rinde más: ×1.5 desde 7 días, ×2 desde 30 */
export const xpMultiplier = (current: number) => (current >= 30 ? 2 : current >= 7 ? 1.5 : 1)

export type FlameTier = 'normal' | 'grande' | 'azul' | 'morado'
export const flameTier = (days: number): FlameTier => (days >= 100 ? 'morado' : days >= 30 ? 'azul' : days >= 7 ? 'grande' : 'normal')

/** Cuántos días de racha faltan para el próximo congelador */
export const daysToNextFreeze = (current: number) => FREEZE_EVERY - (current % FREEZE_EVERY)

/**
 * Días "callados": de los últimos `n` días (sin contar hoy), los que no tienen NINGÚN movimiento con esa fecha
 * (a mano o por SMS) y que no confirmaste como "no gasté nada" (`noSpendDays`). No mira antes de tu primer
 * movimiento (ni antes de `since`, p. ej. tu primer día en la app). Del más reciente al más antiguo.
 * Sirve para preguntar "Ayer no anotaste nada. ¿Seguro que no gastaste?".
 */
export function quietDays(
  txs: Pick<Transaction, 'date'>[],
  noSpendDays: string[] | undefined,
  today = todayStr(),
  n = 3,
  since?: string,
): string[] {
  if (!txs.length) return []
  const withTx = new Set<string>()
  let first = txs[0].date
  for (const t of txs) {
    withTx.add(t.date)
    if (t.date < first) first = t.date
  }
  if (since && since > first) first = since
  const confirmed = new Set(noSpendDays ?? [])
  const out: string[] = []
  for (let i = 1; i <= n; i++) {
    const d = addDays(today, -i)
    if (d < first) break
    if (!withTx.has(d) && !confirmed.has(d)) out.push(d)
  }
  return out
}

/**
 * Migración: días en que el usuario ya usaba la app antes de este sistema = días en que registró algo
 * a mano (fecha de creación, no la del movimiento). Los SMS no cuentan.
 */
export function seedCheckIns(txs: Pick<Transaction, 'createdAt' | 'source'>[], today = todayStr(), includeToday = true) {
  const from = addDays(today, -LOOKBACK)
  const days = new Set<string>()
  for (const t of txs) {
    if (t.source === 'sms' || !t.createdAt) continue
    const d = toDateStr(new Date(t.createdAt))
    if (d >= from && (d < today || (includeToday && d === today))) days.add(d)
  }
  return [...days].sort()
}
