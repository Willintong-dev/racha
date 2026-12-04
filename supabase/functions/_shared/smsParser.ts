/**
 * Lectura de SMS bancarios → movimiento para Racha.
 * Se usa en la Edge Function `ingest-sms` (Deno) y se puede probar en Node: no depende de nada.
 *
 * Formatos soportados hoy (banco en Qatar, SMS en inglés, montos tipo 13,044.68):
 *  - Compra con tarjeta → gasto
 *      "Debit Card **2693 was used for QAR 84.50 at THE MARKET HALL at 20:25 30-Nov-26 Balance: QAR 13,044.68"
 *  - Salario → ingreso
 *      "Your salary has been credited to your SAV1 for QAR 14,500.00 at 17:32, 25-Nov-26 from November payroll Balance: QAR 14,500.00"
 *  - Abono / débito de cuenta de otra persona → ingreso / gasto
 *      "Current Acc xxx40113001 credited with QAR 75.00 for Transfer Credit ref NOMBRE at 23:24, 29-Nov-26 Current Acc Bal: QAR 13,241.76"
 *  - Abono / débito cuyo ref es el titular (mover plata entre tus cuentas) → no es gasto ni ingreso: queda como
 *    "punto de control" (kind 'checkpoint') solo para guardar los saldos que trae (parseBankSms → null)
 *      "Saving Acc xxx40113101 debited with QAR 14,500.00 for Transfer ref TU NOMBRE at 17:56, 25-Nov-26 ..."
 *  - Rechazos / OTP → se omiten.
 *  - Cheque cobrado / depositado → gasto / ingreso (el SMS no trae fecha: se usa el día en que llega)
 *      "Cheque number 1000002 for QAR 7,072.00 has been debited from your account xxx40113001 to MAIN BRANCH. Balance QAR 5,899.43"
 *
 * Para agregar un formato: un objeto más en `PARSERS`.
 */

export type AccountKind = 'card' | 'current' | 'saving'

/**
 * Cuenta del banco a la que pertenece un saldo. La tarjeta débito descuenta de la corriente ('current');
 * la tarjeta de crédito no tiene saldo de cuenta (su SMS no guarda saldo).
 */
export type BankKind = 'current' | 'saving'

/**
 * Cómo identifica el SMS la cuenta: "2693" (tarjeta), "3001" (últimos 4 de la cuenta), "SAV1" (alias del banco).
 * La app empareja cada `ref` con una cuenta de Racha (configurado una vez; varias refs pueden ir a la misma cuenta).
 */
export interface AccountRef {
  kind: AccountKind
  ref: string
}

export interface ParsedSms {
  type: 'gasto' | 'ingreso'
  /** Monto positivo, en `currency` */
  amount: number
  /** ISO 4217 (QAR, COP, USD…) */
  currency: string
  account: AccountRef
  /** Comercio, persona o empresa, limpio ("The Market Hall", "Joan Sebastian Garcia Puertas", "Salario") */
  counterparty: string
  /** Pista para elegir la categoría */
  hint: 'compra' | 'salario' | 'transferencia'
  /** Nota sugerida para el movimiento */
  note: string
  /** Fecha local YYYY-MM-DD (la del SMS; vacía si el SMS no trae fecha → el día en que llegó) */
  date: string
  /** HH:MM */
  time?: string
  /** Saldos que reporta el banco después del movimiento, por cuenta del banco (para avisar si Racha no cuadra) */
  balances: Partial<Record<BankKind, number>>
  /** Moneda en que el banco reporta los saldos (puede no ser la del movimiento: compra en USD, saldo en QAR) */
  balanceCurrency?: string
  /** Cuenta del banco que movió el SMS (tarjeta débito → 'current'). undefined = tarjeta de crédito. */
  bankKind?: BankKind
  /** Qué parser lo reconoció */
  parser: string
  /** Clave para no registrar dos veces el mismo movimiento */
  dedupKey: string
  /**
   * Plata entre tus cuentas del banco: de qué cuenta a cuál ('current' | 'savings' | 'saver'). Sale de la cuenta del
   * SMS y del otro saldo que trae. Con esto ingest-sms aplica lo que aprendió para esa ruta (o pregunta).
   */
  route?: { from: string; to: string }
}

export interface ParseOpts {
  /**
   * Nombres del titular tal como los escribe el banco. Si el `ref` de un abono/débito es uno de ellos,
   * es plata movida entre tus propias cuentas y el SMS se omite.
   */
  ownerNames?: string[]
}

/** Mensajes que NO son un movimiento aunque traigan un monto */
const REJECTED = /\b(declined|rejected|not approved|insufficient|OTP|one[- ]time password|verification code|rechazad[ao]|clave din[aá]mica)\b/i

/**
 * Publicidad del banco: trae montos ("QAR 450,000 up for grabs!") pero no es un movimiento. Un SMS de compra o
 * abono nunca dice esto. (Pasó: CBQ mandó una promo de iPay, quedó "por revisar" y al confirmarla restó 450.000.)
 */
const PROMO =
  /(\bup for grabs\b|\bT&Cs?\s+apply|\bterms (and|&) conditions\b|\boffer (ends|valid)\b|\bcash prize|\bprize draw|\bentered into\b|\bchance to win\b|\blimited time\b|\bdon'?t miss\b|\baplican? (t[eé]rminos|condiciones)\b|\bsorteo\b|\bparticipa (ya|ahora)\b)/i

const IGNORE = { test: (t: string) => REJECTED.test(t) || PROMO.test(t) }

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  ene: 1, abr: 4, ago: 8, dic: 12,
}

/**
 * Monto de un SMS. Si el último separador (. o ,) va seguido de 1–2 dígitos, es el decimal; los demás son de miles.
 * "13,044.68" → 13044.68 · "45.000,00" → 45000 · "84.50" → 84.5 · "1,250" → 1250 · "0.00," → 0
 * (No usar `parseLocaleNumber` de la app: lee "13,044.68" como 13.04468.)
 */
export function parseSmsAmount(raw: string): number {
  const s = raw.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '')
  const m = /[.,](\d{1,2})$/.exec(s)
  const int = (m ? s.slice(0, m.index) : s).replace(/[.,]/g, '')
  if (!int && !m) return NaN
  const n = Number(m ? `${int || '0'}.${m[1]}` : int)
  return Number.isFinite(n) ? n : NaN
}

/** "30-Nov-26" / "30-Nov-2026" / "30/11/2026" → "2026-11-30" */
export function parseSmsDate(raw: string): string | null {
  let d: number, mo: number, y: number
  const t = raw.trim().replace(/[.,]$/, '')
  const named = /^(\d{1,2})[-\s/]\s*([A-Za-z]{3})[a-z]*[-\s/](\d{2,4})$/.exec(t)
  const numeric = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(t)
  if (named) {
    d = +named[1]
    mo = MONTHS[named[2].toLowerCase()]
    y = +named[3]
  } else if (numeric) {
    d = +numeric[1]
    mo = +numeric[2]
    y = +numeric[3]
  } else return null
  if (y < 100) y += 2000
  if (!mo || mo > 12 || d < 1 || d > 31) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** "THE MARKET HALL" → "The Market Hall" (deja siglas cortas como "KFC") */
export function cleanName(raw: string) {
  const t = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.,;]$/, '')
    // Marcas del procesador de pago, no del comercio: "UBER * PENDING" → "UBER", "CYBS SNOONU" → "SNOONU"
    .replace(/\s*\*\s*pending\b.*$/i, '')
    .replace(/^cybs\s+/i, '')
    .trim()
  if (t !== t.toUpperCase()) return t
  return t
    .split(' ')
    .map((w) => (w.length <= 3 && !/^(THE|AND|DE|DEL|LA|EL|LOS|LAS)$/.test(w) ? w : w[0] + w.slice(1).toLowerCase()))
    .join(' ')
}

/** Para comparar nombres: mayúsculas, sin tildes ni espacios dobles */
const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim()

// "Regular Saver" (cuenta de ahorro de CBQ) cuenta como ahorro
const kindOf = (s: string): AccountKind => (/^(sav|reg)/i.test(s) ? 'saving' : /^cur/i.test(s) ? 'current' : 'card')

/** Cuenta del banco para las rutas entre tus cuentas: "Regular Saver" es distinta de "Saving(s)" */
const routeLabel = (s: string) => (/saver/i.test(s) ? 'saver' : /^sav/i.test(s) ? 'savings' : 'current')

/** Cuenta del banco de un tipo de cuenta del SMS: la tarjeta débito descuenta de la corriente */
export const bankKindOf = (k: AccountKind): BankKind => (k === 'saving' ? 'saving' : 'current')

/**
 * "Saving Acc Bal: QAR 0.00, Current Acc Bal: QAR 14,658.92" / "Balance: QAR 13,044.68".
 * Sin etiqueta de cuenta, el saldo es de `fallback` (la cuenta que movió el SMS). Devuelve también la moneda del saldo.
 */
function readBalances(text: string, fallback: BankKind): Pick<ParsedSms, 'balances' | 'balanceCurrency'> {
  const balances: Partial<Record<BankKind, number>> = {}
  let currency: string | undefined
  for (const m of text.matchAll(/(Current|Savings?)\s+Acc(?:ount)?\s+Bal(?:ance)?:?\s*([A-Z]{3})\s*([\d.,]+)/gi)) {
    const v = parseSmsAmount(m[3])
    if (Number.isFinite(v)) {
      balances[bankKindOf(kindOf(m[1]))] = v
      currency ??= m[2].toUpperCase()
    }
  }
  if (!Object.keys(balances).length) {
    const m = /\bBalance:?\s*([A-Z]{3})\s*([\d.,]+)/i.exec(text)
    const v = m ? parseSmsAmount(m[2]) : NaN
    if (m && Number.isFinite(v)) {
      balances[fallback] = v
      currency = m[1].toUpperCase()
    }
  }
  return currency ? { balances, balanceCurrency: currency } : { balances }
}

/** `own` = plata movida entre tus propias cuentas (se registra como punto de control, no como movimiento) */
type Draft = Omit<ParsedSms, 'parser' | 'dedupKey'> & { own?: boolean }

interface Parser {
  name: string
  re: RegExp
  /** null = reconocido pero se omite a propósito (p. ej. transferencia entre tus cuentas) */
  map(m: RegExpExecArray, text: string, owners: string[]): Draft | null
}

const DATE = String.raw`(\d{1,2}-\s*[A-Za-z]{3}-\d{2,4})`

const PARSERS: Parser[] = [
  {
    // Debit Card **2693 was used for QAR 84.50 at THE MARKET HALL at 20:25 30-Nov-26 Balance: QAR 13,044.68
    name: 'card-used',
    re: new RegExp(String.raw`(Debit|Credit)\s+Card\s+\*+(\d{4})\s+was\s+used\s+for\s+([A-Z]{3})\s*([\d.,]+)\s+at\s+([\s\S]+?)\s+at\s+(\d{1,2}:\d{2}),?\s+` + DATE, 'i'),
    map(m, text) {
      const date = parseSmsDate(m[7])
      const amount = parseSmsAmount(m[4])
      if (!date || !(amount > 0)) return null
      const counterparty = cleanName(m[5])
      // Débito: el saldo es el de la cuenta corriente. Crédito: lo que trae es cupo de la tarjeta, no saldo de cuenta.
      const debit = /^debit$/i.test(m[1])
      return {
        type: 'gasto',
        amount,
        currency: m[3].toUpperCase(),
        account: { kind: 'card', ref: m[2] },
        counterparty,
        hint: 'compra',
        note: counterparty,
        date,
        time: m[6].padStart(5, '0'),
        ...(debit ? { bankKind: 'current' as const, ...readBalances(text, 'current') } : { balances: {} }),
      }
    },
  },
  {
    // Your salary has been credited to your SAV1 for QAR 14,500.00 at 17:32, 25-Nov-26 from November payroll Balance: QAR 14,500.00
    name: 'salary',
    re: new RegExp(String.raw`salary\s+has\s+been\s+credited\s+to\s+your\s+(\S+)\s+for\s+([A-Z]{3})\s*([\d.,]+)\s+at\s+(\d{1,2}:\d{2}),?\s+` + DATE + String.raw`(?:\s+from\s+(.+?)(?:\s+Balance|$))?`, 'i'),
    map(m, text) {
      const date = parseSmsDate(m[5])
      const amount = parseSmsAmount(m[3])
      if (!date || !(amount > 0)) return null
      const kind = kindOf(m[1])
      const source = m[6] ? cleanName(m[6].replace(/\s+/g, ' ')) : ''
      return {
        type: 'ingreso',
        amount,
        currency: m[2].toUpperCase(),
        account: { kind, ref: m[1].toUpperCase() },
        counterparty: 'Salario',
        hint: 'salario',
        note: source ? `Salario · ${source}` : 'Salario',
        date,
        time: m[4].padStart(5, '0'),
        bankKind: bankKindOf(kind),
        ...readBalances(text, bankKindOf(kind)),
      }
    },
  },
  {
    // Current Acc xxx40113001 credited with QAR 75.00 for Transfer Credit ref NOMBRE at 23:24, 29-Nov-26 ...
    // Saving Acc xxx40113101 debited with QAR 14,500.00 for Transfer ref NOMBRE at 17:56, 25-Nov-26 ...
    name: 'account-movement',
    re: new RegExp(String.raw`(Current|Savings?|(?:Regular\s+)?Saver)\s+Acc(?:ount)?\s+x*(\d{4,})\s+(credited|debited)\s+with\s+([A-Z]{3})\s*([\d.,]+)\s+for\s+([\s\S]+?)\s+ref\s+([\s\S]+?)\s+at\s+(\d{1,2}:\d{2}),?\s+` + DATE, 'i'),
    map(m, text, owners) {
      // Plata movida entre tus propias cuentas: no es gasto ni ingreso → punto de control (solo sus saldos).
      // Se sabe por tu nombre, o porque el SMS trae el saldo de otra cuenta tuya (una transferencia a otra persona trae uno solo).
      const self = routeLabel(m[1])
      const other = [...text.matchAll(/(Current|Savings?|(?:Regular\s+)?Saver)\s+Acc(?:ount)?\s+Bal/gi)].map((b) => routeLabel(b[1])).find((l) => l !== self)
      const own = owners.includes(norm(m[7])) || !!other
      const date = parseSmsDate(m[9])
      const amount = parseSmsAmount(m[5])
      if (!date || !(amount > 0)) return null
      const kind = kindOf(m[1])
      const credited = /^credited$/i.test(m[3])
      const counterparty = cleanName(m[7])
      const purpose = cleanName(m[6])
      return {
        type: credited ? 'ingreso' : 'gasto',
        amount,
        currency: m[4].toUpperCase(),
        account: { kind, ref: m[2].slice(-4) },
        counterparty,
        hint: 'transferencia',
        note: own
          ? 'Entre tus cuentas'
          : /transfer/i.test(purpose)
            ? `${credited ? 'Transferencia de' : 'Transferencia a'} ${counterparty}`
            : `${purpose} · ${counterparty}`,
        date,
        time: m[8].padStart(5, '0'),
        // Regular Saver no es ni la corriente ni la de ahorro de los saldos
        bankKind: self === 'saver' ? undefined : bankKindOf(kind),
        ...readBalances(text, bankKindOf(kind)),
        ...(own ? { own: true } : {}),
        ...(own && other ? { route: credited ? { from: other, to: self } : { from: self, to: other } } : {}),
      }
    },
  },
  {
    // Cheque number 1000002 for QAR 7,072.00 has been debited from your account xxx40113001 to MAIN BRANCH. Balance QAR 5,899.43
    name: 'cheque',
    re: new RegExp(String.raw`Cheque\s+(?:number|no\.?|#)\s*(\d+)\s+for\s+([A-Z]{3})\s*([\d.,]+)\s+has\s+been\s+(debited|credited)\s+(?:from|to)\s+your\s+(?:(Current|Savings?)\s+)?(?:account|acc)\s+x*(\d{4,})`, 'i'),
    map(m, text) {
      const amount = parseSmsAmount(m[3])
      if (!(amount > 0)) return null
      const kind: AccountKind = m[5] ? kindOf(m[5]) : 'current'
      const credited = /^credited$/i.test(m[4])
      const counterparty = `Cheque ${m[1]}`
      return {
        type: credited ? 'ingreso' : 'gasto',
        amount,
        currency: m[2].toUpperCase(),
        account: { kind, ref: m[6].slice(-4) },
        counterparty,
        hint: 'transferencia',
        note: counterparty,
        date: findSmsDate(text) ?? '',
        bankKind: bankKindOf(kind),
        ...readBalances(text, bankKindOf(kind)),
      }
    },
  },
]

/** Hash corto y estable (FNV-1a 64 bits en hex) */
export function fnv64(s: string) {
  let h = 0xcbf29ce484222325n
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i))
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}

/**
 * Qué es un SMS para Racha:
 * - 'parsed': un formato conocido con un movimiento.
 * - 'checkpoint': plata entre tus cuentas. No es gasto ni ingreso, pero trae los saldos del banco: se guarda como
 *   punto de control (sin efecto en saldos) para comparar Racha con el banco.
 * - 'ignored': no se registra a propósito (rechazo, OTP).
 * - 'unknown': ningún formato conocido lo reconoce (otro banco): lo intentan las plantillas aprendidas y la IA.
 */
export type Recognized =
  | { kind: 'parsed'; sms: ParsedSms }
  | { kind: 'checkpoint'; sms: ParsedSms }
  | { kind: 'ignored' }
  | { kind: 'unknown' }

export function recognizeBankSms(text: string, opts: ParseOpts = {}): Recognized {
  const t = text.replace(/\r/g, '').trim()
  if (!t || IGNORE.test(t)) return { kind: 'ignored' }
  const owners = (opts.ownerNames ?? []).map(norm).filter(Boolean)
  for (const p of PARSERS) {
    const m = p.re.exec(t)
    if (!m) continue
    // Un formato reconocido decide: si lo omite, no se prueba con los demás
    const d = p.map(m, t, owners)
    if (!d) return { kind: 'ignored' }
    const { own, ...r } = d
    const key = [r.type, r.account.kind, r.account.ref, r.amount, r.currency, r.counterparty.toLowerCase(), r.date, r.time ?? '']
    return { kind: own ? 'checkpoint' : 'parsed', sms: { ...r, parser: p.name, dedupKey: fnv64(key.join('|')) } }
  }
  return { kind: 'unknown' }
}

/** null = no es un movimiento: no es reconocible, es un rechazo/OTP, o es plata entre tus cuentas (punto de control). */
export function parseBankSms(text: string, opts: ParseOpts = {}): ParsedSms | null {
  const r = recognizeBankSms(text, opts)
  return r.kind === 'parsed' ? r.sms : null
}

/** ¿El SMS trae algún OTP / rechazo? (también lo usan las plantillas y la IA) */
export const isIgnorableSms = (text: string) => IGNORE.test(text)

/** Primera fecha que aparezca en el texto ("30-Nov-26", "30/11/2026", "2026-11-30"), o null */
export function findSmsDate(text: string): string | null {
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  for (const m of text.matchAll(/\b(\d{1,2}[-/\s][A-Za-z]{3,9}[-/\s]\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/g)) {
    const d = parseSmsDate(m[1])
    if (d) return d
  }
  return null
}
