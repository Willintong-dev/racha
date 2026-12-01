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
 */
import { findSmsDate, fnv64, parseSmsAmount, recognizeBankSms, type ParsedSms } from './smsParser.ts'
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

/** Primera palabra clave que aparezca en el comercio → categoría del catálogo */
const MERCHANT_RULES: [RegExp, string][] = [
  [/\b(coffee|cafe|café|starbucks|costa|tim hortons|caribou|arabica|juan valdez)\b/i, 'cafe'],
  [/\b(talabat|snoonu|deliveroo|keeta|rappi|didi food|ifood|restaurant|restaurante|kitchen|grill|burger|pizza|kfc|mcdonald|shawarma|bakery|panaderia|eatery|food)\b/i, 'comida'],
  [/\b(carrefour|lulu|hypermarket|supermarket|supermercado|market|monoprix|al meera|spar|grocery|family food|exito|éxito|d1|ara|jumbo|olimpica|olímpica)\b/i, 'mercado'],
  [/\b(uber|careem|karwa|taxi|metro|woqod|petrol|fuel|parking|terpel|gasolina|peaje|cabify)\b/i, 'transporte'],
  [/\b(pharmacy|farmacia|drogueria|droguería|clinic|clinica|hospital|medical|dental|wellcare|aster)\b/i, 'salud'],
  [/\b(netflix|spotify|apple\.com|icloud|google|youtube|disney|osn|shahid|chatgpt|openai|anthropic|hbo|prime video)\b/i, 'suscripciones'],
  [/\b(ooredoo|vodafone|kahramaa|claro|movistar|tigo|epm|codensa|enel)\b/i, 'servicios'],
  [/\b(cinema|cine|novo|vox|playstation|steam|nintendo|xbox)\b/i, 'ocio'],
  [/\b(amazon|noon|ikea|zara|h&m|mall|store|shop|tienda|geekay|jarir|virgin|falabella|mercadolibre)\b/i, 'compras'],
]

export function guessCategory(p: Pick<ParsedSms, 'hint' | 'type' | 'counterparty'>, settings: SmsCaptureSettings): string {
  if (p.hint === 'salario') return 'salario'
  if (p.hint === 'transferencia') return p.type === 'ingreso' ? 'otros_i' : 'otros_g'
  const learned = settings.merchantCategories?.[p.counterparty.toLowerCase()]
  if (learned) return learned
  for (const [re, cat] of MERCHANT_RULES) if (re.test(p.counterparty)) return cat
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
  bankBalance?: number
  dedupKey: string
}

export async function ingest(
  input: { token: string | null; text: unknown },
  store: IngestStore,
  now = Date.now(),
  ai?: SmsAi,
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

  if (known.kind === 'parsed') {
    const p = known.sms
    draft = {
      type: p.type,
      amount: p.amount,
      currency: p.currency,
      ref: p.account.ref,
      counterparty: p.counterparty,
      note: p.note,
      hint: p.hint,
      date: p.date,
      bankBalance: p.balances[p.account.kind],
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

  // El monto va en la moneda de la cuenta
  const accCur = String(account.currency ?? profile.currency ?? '')
  let amount = draft.amount
  if (draft.currency !== accCur) {
    const rates = profile.rates as Record<string, number> | undefined
    const from = inMain(draft.currency, mainCur, rates)
    const to = inMain(accCur, mainCur, rates)
    if (from === null || to === null) {
      return res(422, 'error', `La cuenta ${String(account.name ?? '')} está en ${accCur} y el SMS en ${draft.currency}: agrega esa tasa en Racha`)
    }
    amount = round2((draft.amount * from) / to)
  }
  if (!(amount > 0)) return res(200, 'ignored', 'Monto en cero')

  const id = `sms_${draft.dedupKey}`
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
  }
  if (typeof draft.bankBalance === 'number' && draft.currency === accCur) doc.bankBalance = draft.bankBalance
  if (pending) {
    // Por revisar: guarda el SMS y lo que se entendió, para armar la plantilla cuando el usuario confirme
    doc.pending = true
    doc.smsText = text.slice(0, MAX_TEXT)
    doc.smsExtraction = pending.extraction
  }

  const created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
  if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
  const what = draft.type === 'gasto' ? 'Gasto' : 'Ingreso'
  if (pending) return res(201, 'pending', `📩 Por revisar: ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}. Confírmalo en Racha`, id)
  return res(201, 'created', `✓ ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}`, id)
}
