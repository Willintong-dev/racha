/**
 * Lógica de `ingest-sms`: SMS del banco → movimiento en user_docs.
 * No sabe nada de Deno ni de Supabase: habla con la base a través de `IngestStore` (y con la IA a través de
 * `SmsAi`), así se prueba en Node (tests/ingest.test.ts) con un almacén en memoria.
 *
 * Tres caminos, del más seguro al menos:
 *  1. Formato conocido (smsParser: CBQ…) → se registra.
 *  2. Plantilla aprendida (el usuario ya confirmó un SMS de ese banco) → se registra, sin IA.
 *  3. Formato desconocido → la IA (o, sin IA, el lector genérico) lo entiende y queda "POR REVISAR"
 *     (`pending: true`): no cuenta en saldos hasta que el usuario lo confirme. Al confirmarlo, la app arma la
 *     plantilla y los siguientes SMS de ese banco entran por el camino 2.
 * Todo se inserta con id `sms_<hash>` (si ya existe, no se toca: ni duplicados ni revivir borrados).
 *
 * Plata entre tus cuentas (CBQ): no es gasto ni ingreso, pero trae los saldos del banco → se guarda un "punto de
 * control" (`checkpoint: true`, tipo ajuste, monto 0: no mueve ningún saldo) para comparar Racha con el banco.
 *
 * Saldos del banco (`bankBalances`): solo se guardan si la moneda del saldo es la de la cuenta de Racha y si la
 * cuenta es segura (el `ref` del SMS está emparejado, o el usuario tiene una sola cuenta de banco). Un saldo que
 * cayó en la cuenta principal por descarte no se guarda: compararía peras con manzanas.
 *
 * Moneda distinta a la de la cuenta (compra en USD, cuenta en QAR): tasa del perfil → tasa del día (`fx`,
 * open.er-api.com, la misma fuente que la app) → si no hay ninguna, queda "por revisar" con monto 0 y el monto
 * original en `origAmount`/`origCurrency`: no cuenta hasta que el usuario escriba el monto. Nunca se pierde.
 */
import { findSmsDate, fnv64, parseSmsAmount, recognizeBankSms, type BankKind, type ParsedSms } from './smsParser.ts'
import { categoryFromRules } from './merchantRules.ts'
import { extractGeneric, matchTemplate, type SmsExtraction, type SmsTemplate } from './smsTemplate.ts'

/** Lo que guarda el perfil (`profile.smsCapture`) para la captura de SMS */
export interface SmsCaptureSettings {
  /** false = el usuario la apagó: los SMS se ignoran */
  enabled?: boolean
  /** Nombres del titular como los escribe el banco (para omitir traspasos entre tus cuentas) */
  ownerNames?: string[]
  /** Identificador del SMS ("2693", "SAV1", "3001") → id de la cuenta de Racha */
  accounts?: Record<string, string>
  /** Comercio en minúsculas → categoría (aprendido de lo que el usuario corrige) */
  merchantCategories?: Record<string, string>
  /** Formatos de otros bancos aprendidos al confirmar un SMS "por revisar" */
  templates?: SmsTemplate[]
}

export interface IngestStore {
  /** Usuario dueño del token (por su hash), o null. Lanza `RateLimited` si se pasó del límite. */
  userForToken(tokenHash: string): Promise<string | null>
  /** Documentos no borrados de un tipo, con `id` */
  getDocs(userId: string, kind: 'profile' | 'account'): Promise<Record<string, unknown>[]>
  /** Inserta si no existe. true = se insertó; false = ya había uno con ese id (aunque esté borrado). */
  insertDocIfAbsent(userId: string, kind: 'transaction', id: string, data: Record<string, unknown>): Promise<boolean>
}

/**
 * Lee un SMS de un formato desconocido. Devuelve lo que entendió, 'none' si no es un movimiento (publicidad,
 * aviso, código), o lanza si falló (sin conexión, sin clave): en ese caso se usa el lector genérico.
 */
export type SmsAi = (text: string, ctx: { currency: string }) => Promise<SmsExtraction | 'none'>

/** Tasa del día: 1 `from` = ? `to`. null (o lanza) si no se pudo saber. */
export type FxLookup = (from: string, to: string) => Promise<number | null>

/** Misma fuente que la app (src/lib/fx.ts): gratis, sin llave, base USD */
export const FX_URL = 'https://open.er-api.com/v6/latest/USD'
const FX_TTL_MS = 12 * 60 * 60 * 1000

/**
 * Tasa del día con open.er-api.com (tiempo máximo corto: el atajo de iOS espera la respuesta).
 * Guarda la tabla 12 h en memoria de la función.
 */
export function makeFxLookup(doFetch: typeof fetch = fetch, timeoutMs = 4000): FxLookup {
  let cache: { usd: Record<string, number>; at: number } | null = null
  return async (from, to) => {
    if (from === to) return 1
    if (!cache || Date.now() - cache.at > FX_TTL_MS) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), timeoutMs)
      try {
        const r = await doFetch(FX_URL, { signal: ctrl.signal })
        const j = r.ok ? ((await r.json()) as { result?: string; rates?: Record<string, number> }) : null
        if (j?.result === 'success' && j.rates) cache = { usd: { USD: 1, ...j.rates }, at: Date.now() }
      } catch {
        /* sin red o muy lenta: la tabla vieja (si hay) */
      } finally {
        clearTimeout(timer)
      }
    }
    if (!cache) return null
    const f = cache.usd[from]
    const t = cache.usd[to]
    return f > 0 && t > 0 ? t / f : null
  }
}

export class RateLimited extends Error {}

export type IngestStatus = 'created' | 'pending' | 'duplicate' | 'ignored' | 'error'

export interface IngestResult {
  status: number
  body: { status: IngestStatus; message: string; id?: string }
}

export const MAX_TEXT = 2000

const res = (status: number, s: IngestStatus, message: string, id?: string): IngestResult => ({
  status,
  body: id ? { status: s, message, id } : { status: s, message },
})

export async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const round2 = (n: number) => Math.round(n * 100) / 100

const fmt = (n: number, cur: string) => `${cur} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function guessCategory(p: Pick<ParsedSms, 'hint' | 'type' | 'counterparty'>, settings: SmsCaptureSettings): string {
  if (p.hint === 'salario') return 'salario'
  if (p.hint === 'transferencia') return p.type === 'ingreso' ? 'otros_i' : 'otros_g'
  const learned = settings.merchantCategories?.[p.counterparty.toLowerCase()]
  if (learned) return learned
  const byRule = categoryFromRules(p.counterparty)
  if (byRule) return byRule
  return p.type === 'ingreso' ? 'otros_i' : 'otros_g'
}

/** Valor de 1 unidad de `cur` en la moneda principal (rates[X] = principal por 1 X). null si no se sabe. */
function inMain(cur: string, main: string, rates: Record<string, number> | undefined) {
  if (cur === main) return 1
  const r = rates?.[cur]
  return typeof r === 'number' && r > 0 && Number.isFinite(r) ? r : null
}

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10)

/** Movimiento listo para guardar, venga de donde venga */
interface Draft {
  type: 'gasto' | 'ingreso'
  amount: number
  currency: string
  ref: string
  counterparty: string
  note: string
  hint: ParsedSms['hint']
  date: string
  /** HH:MM del SMS */
  time?: string
  /** Saldos del banco por cuenta del banco, en `balanceCurrency` */
  balances?: Partial<Record<BankKind, number>>
  balanceCurrency?: string
  /** Cuenta del banco que movió el SMS (undefined = tarjeta de crédito o formato sin saldo) */
  bankKind?: BankKind
  /** Plata entre tus cuentas: solo se guardan los saldos (punto de control) */
  checkpoint?: boolean
  dedupKey: string
}

export async function ingest(
  input: { token: string | null; text: unknown },
  store: IngestStore,
  now = Date.now(),
  ai?: SmsAi,
  fx?: FxLookup,
): Promise<IngestResult> {
  if (!input.token) return res(401, 'error', 'Falta el código de Racha en el atajo')
  if (typeof input.text !== 'string' || !input.text.trim()) return res(400, 'error', 'El atajo no mandó el texto del SMS')
  if (input.text.length > MAX_TEXT) return res(413, 'error', 'El mensaje es demasiado largo')
  const text = input.text

  let userId: string | null
  try {
    userId = await store.userForToken(await sha256Hex(input.token))
  } catch (e) {
    if (e instanceof RateLimited) return res(429, 'error', 'Demasiados SMS seguidos: espera unos minutos')
    throw e
  }
  if (!userId) return res(401, 'error', 'Código de Racha inválido: genera uno nuevo en la app')

  const [profile] = await store.getDocs(userId, 'profile')
  if (!profile) return res(409, 'error', 'Termina de configurar Racha primero')
  const settings = (profile.smsCapture ?? {}) as SmsCaptureSettings
  if (settings.enabled === false) return res(200, 'ignored', 'El registro desde SMS está apagado en Racha')

  const accounts = (await store.getDocs(userId, 'account')).filter((a) => !a.archived)
  const primary = accounts.find((a) => a.isPrimary) || accounts[0]
  const mainCur = String(profile.currency ?? primary?.currency ?? '')

  // --- Camino 1: formato conocido ---
  const known = recognizeBankSms(text, { ownerNames: settings.ownerNames })
  if (known.kind === 'ignored') return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')
  let draft: Draft | null = null
  let pending: { extraction: SmsExtraction } | null = null
  const textKey = fnv64(text.replace(/\s+/g, ' ').trim())

  if (known.kind === 'parsed' || known.kind === 'checkpoint') {
    const p = known.sms
    draft = {
      type: p.type,
      amount: p.amount,
      currency: p.currency,
      ref: p.account.ref,
      counterparty: p.counterparty,
      note: p.note,
      hint: p.hint,
      // Algunos SMS (cheques) no traen fecha: el día en que llegó
      date: p.date || utcDay(now),
      time: p.time,
      balances: p.balances,
      balanceCurrency: p.balanceCurrency,
      bankKind: p.bankKind,
      checkpoint: known.kind === 'checkpoint',
      dedupKey: p.dedupKey,
    }
  } else {
    // --- Camino 2: plantillas aprendidas ---
    for (const tpl of settings.templates ?? []) {
      const m = matchTemplate(text, tpl)
      if (!m) continue
      draft = {
        type: m.type,
        amount: m.amount,
        currency: m.currency,
        ref: m.ref,
        counterparty: m.merchant || (m.type === 'gasto' ? 'Gasto' : 'Ingreso'),
        note: m.merchant || (m.type === 'gasto' ? 'Gasto' : 'Ingreso'),
        hint: 'compra',
        date: findSmsDate(text) ?? utcDay(now),
        dedupKey: textKey,
      }
      break
    }
    // --- Camino 3: IA (o lector genérico) → por revisar ---
    if (!draft) {
      let ex: SmsExtraction | 'none' | null = null
      if (ai) {
        try {
          ex = await ai(text, { currency: mainCur })
        } catch {
          ex = null // sin IA disponible: el lector genérico
        }
      }
      if (ex === 'none') return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')
      ex ??= extractGeneric(text, mainCur)
      if (!ex) return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')
      const amount = parseSmsAmount(ex.amountText)
      if (!(amount > 0)) return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')
      const merchant = ex.merchantText.trim()
      draft = {
        type: ex.type,
        amount,
        currency: (ex.currency || mainCur).toUpperCase(),
        ref: ex.refText,
        counterparty: merchant || (ex.type === 'gasto' ? 'Gasto' : 'Ingreso'),
        note: merchant || (ex.type === 'gasto' ? 'Gasto' : 'Ingreso'),
        hint: 'compra',
        date: findSmsDate(text) ?? utcDay(now),
        dedupKey: textKey,
      }
      pending = { extraction: ex }
    }
  }

  const mappedId = draft.ref ? settings.accounts?.[draft.ref] : undefined
  const account = (mappedId && accounts.find((a) => a.id === mappedId)) || primary
  if (!account) return res(409, 'error', 'Crea una cuenta en Racha primero')

  const accCur = String(account.currency ?? profile.currency ?? '')
  const id = `sms_${draft.dedupKey}`

  // Saldos del banco: solo si la cuenta es segura (ref emparejado o una sola cuenta de banco) y en su moneda
  const bankAccounts = accounts.filter((a) => a.type !== 'efectivo')
  const trusted = (!!mappedId && account.id === mappedId) || (bankAccounts.length === 1 && bankAccounts[0].id === account.id)
  const bankInfo: Record<string, unknown> = {}
  if (draft.time) bankInfo.time = draft.time
  if (trusted && draft.bankKind) bankInfo.bankKind = draft.bankKind
  const balances = draft.balances ?? {}
  if (trusted && Object.keys(balances).length && (draft.balanceCurrency ?? draft.currency) === accCur) {
    bankInfo.bankBalances = { ...balances }
    // Compatibilidad: versiones viejas de la app leen solo `bankBalance`
    const own = draft.bankKind ? balances[draft.bankKind] : undefined
    if (typeof own === 'number') bankInfo.bankBalance = own
  }

  // --- Plata entre tus cuentas: punto de control (monto 0, sin efecto en saldos) ---
  if (draft.checkpoint) {
    if (!bankInfo.bankBalances) return res(200, 'ignored', 'Movimiento entre tus cuentas: no es gasto ni ingreso')
    const doc: Record<string, unknown> = {
      id,
      userId,
      type: 'ajuste',
      amount: 0,
      accountId: account.id,
      date: draft.date,
      note: draft.note,
      createdAt: now,
      source: 'sms',
      checkpoint: true,
      ...bankInfo,
    }
    const created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
    if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
    return res(200, 'ignored', 'Movimiento entre tus cuentas: Racha guardó el saldo del banco', id)
  }

  // El monto va en la moneda de la cuenta: tasa del perfil → tasa del día → por revisar (nunca se pierde)
  let amount = draft.amount
  let noRate = false
  if (draft.currency !== accCur) {
    const rates = profile.rates as Record<string, number> | undefined
    const from = inMain(draft.currency, mainCur, rates)
    const to = inMain(accCur, mainCur, rates)
    let rate = from !== null && to !== null ? from / to : null
    if (rate === null && fx) {
      try {
        rate = await fx(draft.currency, accCur)
      } catch {
        rate = null
      }
    }
    if (rate !== null && rate > 0 && Number.isFinite(rate)) amount = round2(draft.amount * rate)
    else {
      amount = 0
      noRate = true
    }
  }
  if (!(amount > 0) && !noRate) return res(200, 'ignored', 'Monto en cero')

  const doc: Record<string, unknown> = {
    id,
    userId,
    type: draft.type,
    amount: round2(amount),
    accountId: account.id,
    categoryId: guessCategory(draft, settings),
    date: draft.date,
    note: draft.note,
    createdAt: now,
    source: 'sms',
    ...bankInfo,
  }
  if (draft.currency !== accCur) {
    doc.origAmount = draft.amount
    doc.origCurrency = draft.currency
  }
  if (pending) {
    // Por revisar: guarda el SMS y lo que se entendió, para armar la plantilla cuando el usuario confirme
    doc.pending = true
    doc.smsText = text.slice(0, MAX_TEXT)
    doc.smsExtraction = pending.extraction
  } else if (noRate) {
    // Sin ninguna tasa: por revisar con monto 0 (no cuenta en saldos); el usuario escribe cuánto fue en su moneda
    doc.pending = true
  }

  const created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
  if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
  const what = draft.type === 'gasto' ? 'Gasto' : 'Ingreso'
  if (noRate && !pending) {
    return res(201, 'pending', `📩 Por revisar: ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}. No supimos la tasa ${draft.currency}→${accCur}: escribe el monto en Racha`, id)
  }
  if (pending) return res(201, 'pending', `📩 Por revisar: ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}. Confírmalo en Racha`, id)
  return res(201, 'created', `✓ ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}`, id)
}
