/**
 * ¿Racha cuadra con el banco? Compara el saldo de una cuenta de Racha con el último saldo que reportó el banco en
 * sus SMS (movimientos con `bankBalances` y puntos de control de plata entre tus cuentas). Pura: no lee la base.
 *
 * - Qué saldos del banco son de esta cuenta: lo dicen los mismos SMS. Cada uno trae `bankKind` (la cuenta del banco
 *   que movió: corriente / ahorro) y `accountId` (la cuenta de Racha a la que se emparejó). El emparejamiento más
 *   reciente de cada tipo manda. Varias cuentas del banco pueden ir a la misma de Racha (se suman). Un tipo que solo
 *   aparece como saldo acompañante (la corriente en un traspaso ahorro → corriente) va con la cuenta de ese SMS.
 * - Saldo del banco = suma, por tipo, del saldo más reciente (por fecha + hora del SMS; empate: el que llegó
 *   después). Un SMS viejo reenviado no le gana a uno más nuevo.
 * - Saldo de Racha = saldo de la cuenta MENOS los movimientos con fecha posterior al último SMS con saldo (el banco
 *   aún no los ve: un gasto en efectivo de hoy no debe parecer una diferencia). Los ajustes sí cuentan siempre.
 * - Legado: `bankBalance` sin `bankKind` = corriente, salvo el salario (= ahorro).
 */
import type { Account, BankKind, Transaction } from './db'
import { computeBalances, txEffect } from './finance'

/** Diferencias menores que esto (redondeos, centavos) se dan por buenas */
export const BANK_DIFF_MIN = 1

export interface BankCheck {
  /** Lo que dice el banco (moneda de la cuenta) */
  bank: number
  /** Lo que dice Racha a esa misma hora */
  racha: number
  /** bank − racha (positivo = en el banco hay más) */
  diff: number
  /** |diff| < BANK_DIFF_MIN */
  matches: boolean
  /** SMS más reciente con saldo: su fecha, hora e id (`key`, para no ajustar dos veces lo mismo) */
  at: { date: string; time?: string; key: string }
}

const round2 = (n: number) => Math.round(n * 100) / 100

type BankTx = Pick<Transaction, 'bankKind' | 'bankBalance' | 'bankBalances' | 'categoryId' | 'source'>

/** Cuenta del banco que movió un SMS (con el legado) */
export function bankKindOfTx(t: BankTx): BankKind | undefined {
  if (t.bankKind) return t.bankKind
  if (typeof t.bankBalance === 'number') return t.categoryId === 'salario' ? 'saving' : 'current'
  return undefined
}

/** Saldos del banco de un SMS (con el legado) */
export function bankBalancesOf(t: BankTx): Partial<Record<BankKind, number>> {
  if (t.bankBalances && Object.keys(t.bankBalances).length) return t.bankBalances
  const k = bankKindOfTx(t)
  return k && typeof t.bankBalance === 'number' ? { [k]: t.bankBalance } : {}
}

/** Orden de los SMS: fecha, hora, y si empatan, el que llegó después */
const byTime = (a: Transaction, b: Transaction) =>
  a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.time ?? '') !== (b.time ?? '') ? ((a.time ?? '') < (b.time ?? '') ? -1 : 1) : a.createdAt - b.createdAt

/**
 * Compara una cuenta con su banco. null = no hay saldos del banco para esta cuenta.
 * `txs` son los movimientos (sin "por revisar" ni puntos de control, como los entrega useData); `balance` es el saldo
 * de la cuenta si ya lo tienes (si no, se calcula con `txs`).
 */
export function bankCheck(account: Account, txs: Transaction[], checkpoints: Transaction[], balance?: number): BankCheck | null {
  const all = [...txs, ...checkpoints].filter((t) => !t.pending).sort(byTime)

  // Tipo de cuenta del banco → cuenta de Racha (el emparejamiento más reciente manda)
  const owner = new Map<BankKind, string>()
  for (const t of all) {
    const k = bankKindOfTx(t)
    if (k) owner.set(k, t.accountId)
  }
  // Un tipo que nunca movió por sí mismo (p. ej. la corriente en el traspaso ahorro → corriente) es de la cuenta del SMS que lo trae
  const implied = new Map<BankKind, string>()
  for (const t of all) for (const k of Object.keys(bankBalancesOf(t)) as BankKind[]) if (!owner.has(k)) implied.set(k, t.accountId)
  for (const [k, id] of implied) owner.set(k, id)
  const kinds = [...owner].filter(([, id]) => id === account.id).map(([k]) => k)
  if (!kinds.length) return null

  // Último saldo de cada tipo
  const latest = new Map<BankKind, { value: number; tx: Transaction }>()
  for (const t of all) {
    const b = bankBalancesOf(t)
    for (const k of kinds) {
      const v = b[k]
      if (typeof v === 'number' && Number.isFinite(v)) latest.set(k, { value: v, tx: t })
    }
  }
  if (!latest.size) return null

  let bank = 0
  let anchor: Transaction | undefined
  for (const { value, tx } of latest.values()) {
    bank += value
    if (!anchor || byTime(anchor, tx) < 0) anchor = tx
  }
  if (!anchor) return null

  // Racha a la hora del banco: sin lo que registraste con fecha posterior (el banco aún no lo ve)
  let racha = balance ?? computeBalances([account], txs).get(account.id) ?? account.initialBalance
  for (const t of txs) {
    if (t.date > anchor.date && t.type !== 'ajuste') racha -= txEffect(t, account.id)
  }

  bank = round2(bank)
  racha = round2(racha)
  const diff = round2(bank - racha)
  return {
    bank,
    racha,
    diff,
    matches: Math.abs(diff) < BANK_DIFF_MIN,
    at: anchor.time ? { date: anchor.date, time: anchor.time, key: anchor.id } : { date: anchor.date, key: anchor.id },
  }
}

/**
 * Para explicar "Te queda" en "Este mes": en cada cuenta (de la moneda principal) que se ajustó o tiene saldo del
 * banco, cuánto hay (`total`: el banco si se sabe; si no, Racha) y cuánto venía de ANTES del periodo (`before`:
 * saldo inicial + ajustes, salvo los negativos del periodo, + movimientos anteriores al periodo). Ese dinero no entra en "Te queda" (los ajustes nunca
 * cuentan como ingreso). Solo cuentas con `before` ≥ BANK_DIFF_MIN.
 */
export function carriedOver(p: {
  accounts: Account[]
  txs: Transaction[]
  checkpoints: Transaction[]
  balances: Map<string, number>
  main: string
  periodStart: string
}): { id: string; where: string; total: number; before: number }[] {
  const out: { id: string; where: string; total: number; before: number }[] = []
  for (const acc of p.accounts) {
    // Los bolsillos no son plata para gastar: no entran en el puente con "Te queda"
    if (acc.archived || acc.pocket || acc.currency !== p.main) continue
    const check = bankCheck(acc, p.txs, p.checkpoints, p.balances.get(acc.id))
    const adjusted = p.txs.some((t) => t.type === 'ajuste' && t.accountId === acc.id)
    if (!check && !adjusted) continue
    let before = acc.initialBalance
    let periodAdj = 0
    for (const t of p.txs) {
      if (t.type === 'ajuste' && t.accountId === acc.id && t.date >= p.periodStart) periodAdj += t.amount
      else if (t.type === 'ajuste' ? t.accountId === acc.id : t.date < p.periodStart) before += txEffect(t, acc.id)
    }
    // Ajustes del periodo, netos: si suben la cuenta son "de antes"; si la bajan ya se restan en "Te queda" (netAdjustOut)
    before += Math.max(0, periodAdj)
    before = round2(before)
    if (before < BANK_DIFF_MIN) continue
    out.push({ id: acc.id, where: check ? 'En tu banco' : `En ${acc.name}`, total: check ? check.bank : (p.balances.get(acc.id) ?? 0), before })
  }
  return out
}

/** Id del ajuste que iguala una cuenta a un saldo del banco: el mismo en todos los teléfonos (no se ajusta dos veces) */
export const reconcileId = (accountId: string, check: Pick<BankCheck, 'at'>) => `adj_${accountId}_${check.at.key}`
