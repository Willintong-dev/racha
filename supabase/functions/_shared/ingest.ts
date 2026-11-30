/**
 * Lógica de `ingest-sms`: SMS del banco → movimiento en user_docs.
 * No sabe nada de Deno ni de Supabase: habla con la base a través de `IngestStore`, así se prueba en Node
 * (tests/ingest.test.ts) con un almacén en memoria.
 *
 * Pasos: token → usuario · perfil y cuentas · leer el SMS · elegir cuenta, convertir moneda, adivinar
 * categoría · insertar con id `sms_<dedupKey>` (si ya existe, no se toca: ni duplicados ni revivir borrados).
 */
import { parseBankSms, type ParsedSms } from './smsParser.ts'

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
}

export interface IngestStore {
  /** Usuario dueño del token (por su hash), o null. Lanza `RateLimited` si se pasó del límite. */
  userForToken(tokenHash: string): Promise<string | null>
  /** Documentos no borrados de un tipo, con `id` */
  getDocs(userId: string, kind: 'profile' | 'account'): Promise<Record<string, unknown>[]>
  /** Inserta si no existe. true = se insertó; false = ya había uno con ese id (aunque esté borrado). */
  insertDocIfAbsent(userId: string, kind: 'transaction', id: string, data: Record<string, unknown>): Promise<boolean>
}

export class RateLimited extends Error {}

export type IngestStatus = 'created' | 'duplicate' | 'ignored' | 'error'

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
  [/\b(coffee|cafe|café|starbucks|costa|tim hortons|caribou|arabica)\b/i, 'cafe'],
  [/\b(talabat|snoonu|deliveroo|keeta|restaurant|kitchen|grill|burger|pizza|kfc|mcdonald|shawarma|bakery|eatery|food)\b/i, 'comida'],
  [/\b(carrefour|lulu|hypermarket|supermarket|market|monoprix|al meera|spar|grocery|family food)\b/i, 'mercado'],
  [/\b(uber|careem|karwa|taxi|metro|woqod|petrol|fuel|parking)\b/i, 'transporte'],
  [/\b(pharmacy|clinic|hospital|medical|dental|wellcare|aster)\b/i, 'salud'],
  [/\b(netflix|spotify|apple\.com|icloud|google|youtube|disney|osn|shahid|chatgpt|openai|anthropic)\b/i, 'suscripciones'],
  [/\b(ooredoo|vodafone|kahramaa)\b/i, 'servicios'],
  [/\b(cinema|novo|vox|playstation|steam|nintendo|xbox)\b/i, 'ocio'],
  [/\b(amazon|noon|ikea|zara|h&m|mall|store|shop|geekay|jarir|virgin)\b/i, 'compras'],
]

export function guessCategory(p: ParsedSms, settings: SmsCaptureSettings): string {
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

export async function ingest(input: { token: string | null; text: unknown }, store: IngestStore, now = Date.now()): Promise<IngestResult> {
  if (!input.token) return res(401, 'error', 'Falta el código de Racha en el atajo')
  if (typeof input.text !== 'string' || !input.text.trim()) return res(400, 'error', 'El atajo no mandó el texto del SMS')
  if (input.text.length > MAX_TEXT) return res(413, 'error', 'El mensaje es demasiado largo')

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

  const parsed = parseBankSms(input.text, { ownerNames: settings.ownerNames })
  if (!parsed) return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')

  const accounts = (await store.getDocs(userId, 'account')).filter((a) => !a.archived)
  const mappedId = settings.accounts?.[parsed.account.ref]
  const account = (mappedId && accounts.find((a) => a.id === mappedId)) || accounts.find((a) => a.isPrimary) || accounts[0]
  if (!account) return res(409, 'error', 'Crea una cuenta en Racha primero')

  // El monto va en la moneda de la cuenta
  const accCur = String(account.currency ?? profile.currency ?? '')
  const main = String(profile.currency ?? accCur)
  let amount = parsed.amount
  if (parsed.currency !== accCur) {
    const rates = profile.rates as Record<string, number> | undefined
    const from = inMain(parsed.currency, main, rates)
    const to = inMain(accCur, main, rates)
    if (from === null || to === null) {
      return res(422, 'error', `La cuenta ${String(account.name ?? '')} está en ${accCur} y el SMS en ${parsed.currency}: agrega esa tasa en Racha`)
    }
    amount = round2((parsed.amount * from) / to)
  }
  if (!(amount > 0)) return res(200, 'ignored', 'Monto en cero')

  const id = `sms_${parsed.dedupKey}`
  const doc: Record<string, unknown> = {
    id,
    userId,
    type: parsed.type,
    amount: round2(amount),
    accountId: account.id,
    categoryId: guessCategory(parsed, settings),
    date: parsed.date,
    note: parsed.note,
    createdAt: now,
    source: 'sms',
  }
  const bank = parsed.balances[parsed.account.kind]
  if (typeof bank === 'number' && parsed.currency === accCur) doc.bankBalance = bank

  const created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
  if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
  const what = parsed.type === 'gasto' ? 'Gasto' : 'Ingreso'
  return res(201, 'created', `✓ ${what} ${fmt(parsed.amount, parsed.currency)} · ${parsed.note}`, id)
}
