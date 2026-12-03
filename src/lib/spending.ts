/**
 * En qué se va la plata: gastos por comercio dentro de una categoría y cambio frente al periodo anterior.
 */
import type { Transaction } from './db'

/** Palabras que no identifican un comercio ("The Market Hall" → "market") */
const GENERIC = new Set(['the', 'al', 'el', 'la', 'las', 'los', 'le', 'de', 'del', 'y', 'cafe', 'restaurant', 'restaurante', 'super', 'mini', 'new', 'my', 'mr', 'sr', 'san', 'santa', 'pos', 'compra', 'pago'])

/** Palabras del texto con su forma normalizada (sin tildes, minúsculas); se descartan números sueltos */
function tokens(note: string): { raw: string; norm: string }[] {
  return note
    .split(/[^\p{L}\p{N}&]+/u)
    .filter(Boolean)
    .map((raw) => ({ raw, norm: raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() }))
    .filter((t) => !/^\d+$/.test(t.norm))
}

/** Palabras que forman la clave: la primera que identifica, o las dos primeras si es corta ("Juan Valdez") */
function keyTokens(note: string) {
  const ts = tokens(note)
  const i = ts.findIndex((t) => !GENERIC.has(t.norm))
  if (i < 0) return ts.slice(0, 2)
  return ts[i].norm.length >= 5 ? [ts[i]] : ts.slice(i, i + 2)
}

/**
 * Clave para juntar el mismo comercio aunque el SMS traiga la sucursal:
 * "EXITO CALLE 80" y "Éxito Laureles" → "exito". Sin nota → "".
 */
export function merchantKey(note?: string) {
  return keyTokens(note ?? '')
    .map((t) => t.norm)
    .join(' ')
}

export interface MerchantTotal {
  key: string
  name: string
  total: number
  count: number
}

/** Suma por comercio, de mayor a menor. `value` pasa cada monto a la moneda principal. */
export function byMerchant(txs: Transaction[], value: (t: Transaction) => number): MerchantTotal[] {
  const groups = new Map<string, { total: number; count: number; notes: Map<string, number> }>()
  for (const t of txs) {
    const key = merchantKey(t.note)
    const g = groups.get(key) ?? { total: 0, count: 0, notes: new Map() }
    g.total += value(t)
    g.count++
    const n = (t.note ?? '').trim()
    if (n) g.notes.set(n, (g.notes.get(n) ?? 0) + 1)
    groups.set(key, g)
  }
  return [...groups.entries()]
    .map(([key, g]) => ({ key, name: displayName(key, g.notes), total: g.total, count: g.count }))
    .sort((a, b) => b.total - a.total)
}

/** Nombre a mostrar: la nota si todas son iguales; si no, las palabras de la clave tal como vienen en la nota más común */
function displayName(key: string, notes: Map<string, number>) {
  if (!key) return 'Sin nota'
  const sorted = [...notes.entries()].sort((a, b) => b[1] - a[1])
  if (sorted.length === 1) return sorted[0][0]
  const words = keyTokens(sorted[0][0]).map((t) => t.raw)
  return words.map((w) => (w.length > 1 && w === w.toUpperCase() ? w.charAt(0) + w.slice(1).toLowerCase() : w)).join(' ')
}

/** Cambio en % frente a antes; undefined si antes no hubo nada (no hay con qué comparar) */
export function changePct(now: number, before: number) {
  if (before <= 0) return undefined
  return Math.round(((now - before) / before) * 100)
}
