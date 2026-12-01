/**
 * SMS de bancos que Racha no conoce:
 *
 * 1. `extractGeneric`: lector genérico (sin IA) que saca monto, moneda, comercio y tarjeta con reglas simples.
 *    Se usa si no hay IA configurada; el movimiento queda "por revisar".
 * 2. `buildTemplate`: cuando el usuario confirma un movimiento "por revisar", se arma una PLANTILLA a partir
 *    de ese SMS: el texto fijo queda igual y las partes que cambian (monto, comercio, tarjeta, números como
 *    fechas y saldos) se vuelven comodines. Se guarda en el perfil (`smsCapture.templates`).
 * 3. `matchTemplate`: los siguientes SMS de ese banco calzan con la plantilla y se registran solos, sin IA.
 *
 * Sin dependencias: corre en Deno (Edge Function) y en Node (app y tests).
 */
import { cleanName, parseSmsAmount } from './smsParser.ts'

/** Lo que se sacó de un SMS desconocido, con los TEXTOS EXACTOS tal como aparecen (para armar la plantilla) */
export interface SmsExtraction {
  type: 'gasto' | 'ingreso'
  /** Monto tal cual aparece ("1.234,50") */
  amountText: string
  /** ISO 4217 */
  currency: string
  /** Comercio / persona tal cual aparece, o '' */
  merchantText: string
  /** Tarjeta o cuenta tal cual aparece ("2693"), o '' */
  refText: string
}

export interface SmsTemplate {
  /** Fuente de la expresión regular (texto del SMS con comodines) */
  pattern: string
  /** Orden de los grupos de captura en `pattern` */
  groups: ('amount' | 'merchant' | 'ref')[]
  type: 'gasto' | 'ingreso'
  currency: string
  createdAt: number
}

/** Lo que devuelve una plantilla al calzar */
export interface TemplateMatch {
  type: 'gasto' | 'ingreso'
  amount: number
  currency: string
  merchant: string
  ref: string
}

export const MAX_TEMPLATES = 30

// ---------------------------------------------------------------------------
// Lector genérico
// ---------------------------------------------------------------------------

const CURRENCY_SYMBOLS: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', 'S/': 'PEN', 'R$': 'BRL' }
const NUM = String.raw`\d[\d.,]*\d|\d`
const INCOME = /\b(credited|received|deposit(?:ed)?|refund(?:ed)?|salary|abono|abonad[oa]|recibi(?:ste|do|da)|consignaci[oó]n|dep[oó]sito|reembolso|ingreso|n[oó]mina)\b/i

/**
 * Reglas simples para cualquier banco: "<MONEDA> <monto>" o "<monto> <MONEDA>" o "$<monto>";
 * comercio después de " at " / " en " / " in " / " a "; tarjeta como "*1234" / "x1234" / "ending 1234".
 * null = no parece un movimiento (no hay monto con moneda).
 */
export function extractGeneric(text: string, fallbackCurrency: string): SmsExtraction | null {
  const t = text.replace(/\r/g, '')
  let amountText = ''
  let currency = ''
  const codeFirst = new RegExp(String.raw`\b([A-Z]{3})\s?(${NUM})\b`).exec(t)
  const codeAfter = new RegExp(String.raw`\b(${NUM})\s?([A-Z]{3})\b`).exec(t)
  const symbol = new RegExp(String.raw`(R\$|S/|[$€£])\s?(${NUM})`).exec(t)
  const isCode = (c: string) => !/^(ATM|POS|OTP|REF|THE|AND|FOR|VIA|PIN|CVV|SMS|ACC|BAL|TRX|TXN|NO)$/.test(c)
  if (codeFirst && isCode(codeFirst[1])) {
    currency = codeFirst[1]
    amountText = codeFirst[2]
  } else if (codeAfter && isCode(codeAfter[2])) {
    currency = codeAfter[2]
    amountText = codeAfter[1]
  } else if (symbol) {
    currency = symbol[1] === '$' ? fallbackCurrency || 'USD' : CURRENCY_SYMBOLS[symbol[1]]
    amountText = symbol[2]
  } else return null
  if (!(parseSmsAmount(amountText) > 0)) return null

  // Comercio: después de "at/en/in/to/de…", hasta una palabra de corte, una hora, un punto final o el fin
  const merchant = /\s(?:at|en|in|a|to|para|from|de)\s+([A-Za-zÀ-ÿ0-9&'.\- ]{2,40}?)(?=\s+(?:at|on|el|with|con|por|for|ref|balance|saldo)\b|\s+\d{1,2}:\d{2}|[.,;](?:\s|$)|\n|$)/i.exec(
    t.slice(t.indexOf(amountText) + amountText.length),
  )
  const ref = /(?:\*{1,}|\bx{1,}|ending(?: in)?\s|terminada en\s|termina en\s|\bcard\s)(\d{4})\b/i.exec(t)
  return {
    type: INCOME.test(t) ? 'ingreso' : 'gasto',
    amountText,
    currency: currency.toUpperCase(),
    merchantText: merchant ? merchant[1].trim() : '',
    refText: ref ? ref[1] : '',
  }
}

// ---------------------------------------------------------------------------
// Plantillas
// ---------------------------------------------------------------------------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Texto fijo del SMS → expresión: números cualquiera (fechas, horas, saldos) y espacios flexibles */
function literal(s: string) {
  return s
    .split(/(\d[\d.,:/-]*\d|\d)/)
    .map((part, i) => (i % 2 === 1 ? String.raw`\d[\d.,:/-]*` : escapeRe(part).replace(/\s+/g, String.raw`\s+`)))
    .join('')
}

/**
 * Plantilla desde un SMS confirmado. null si las partes no están en el texto (p. ej. el usuario cambió algo
 * que no se puede ubicar) o si quedaría demasiado genérica.
 */
export function buildTemplate(text: string, ex: SmsExtraction, now = Date.now()): SmsTemplate | null {
  const t = text.replace(/\r/g, '').trim()
  const spans: { kind: 'amount' | 'merchant' | 'ref'; start: number; end: number }[] = []
  const place = (kind: 'amount' | 'merchant' | 'ref', value: string) => {
    if (!value) return true
    // Primera aparición que no pise otra parte
    let from = 0
    for (;;) {
      const i = t.indexOf(value, from)
      if (i < 0) return false
      const overlaps = spans.some((s) => i < s.end && i + value.length > s.start)
      if (!overlaps) {
        spans.push({ kind, start: i, end: i + value.length })
        return true
      }
      from = i + 1
    }
  }
  if (!place('amount', ex.amountText)) return null
  place('ref', ex.refText)
  place('merchant', ex.merchantText)
  spans.sort((a, b) => a.start - b.start)

  let pattern = '^'
  let pos = 0
  const groups: SmsTemplate['groups'] = []
  spans.forEach((s, i) => {
    pattern += literal(t.slice(pos, s.start))
    const last = i === spans.length - 1 && t.slice(s.end).trim() === ''
    pattern += s.kind === 'amount' ? String.raw`(\d[\d.,]*)` : s.kind === 'ref' ? String.raw`([A-Za-z0-9]+)` : last ? '(.+)' : '(.+?)'
    groups.push(s.kind)
    pos = s.end
  })
  pattern += literal(t.slice(pos)) + String.raw`[\s\S]*$`
  // Una plantilla con muy poco texto fijo calzaría con cualquier cosa
  const fixed = t.length - spans.reduce((n, s) => n + (s.end - s.start), 0)
  if (fixed < 12) return null
  return { pattern, groups, type: ex.type, currency: ex.currency.toUpperCase(), createdAt: now }
}

export function matchTemplate(text: string, tpl: SmsTemplate): TemplateMatch | null {
  let re: RegExp
  try {
    re = new RegExp(tpl.pattern)
  } catch {
    return null
  }
  const m = re.exec(text.replace(/\r/g, '').trim())
  if (!m) return null
  const get = (k: 'amount' | 'merchant' | 'ref') => {
    const i = tpl.groups.indexOf(k)
    return i < 0 ? '' : (m[i + 1] ?? '').trim()
  }
  const amount = parseSmsAmount(get('amount'))
  if (!(amount > 0)) return null
  return { type: tpl.type, amount, currency: tpl.currency, merchant: cleanName(get('merchant')), ref: get('ref') }
}

/** Agrega una plantilla a la lista (sin repetir la misma expresión; las más nuevas primero, máximo MAX_TEMPLATES) */
export function addTemplate(list: SmsTemplate[] | undefined, tpl: SmsTemplate): SmsTemplate[] {
  return [tpl, ...(list ?? []).filter((t) => t.pattern !== tpl.pattern)].slice(0, MAX_TEMPLATES)
}
