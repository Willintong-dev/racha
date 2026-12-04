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
 * Bolsillos (ahorro o colchón dentro de la misma cuenta): "guardaste $X en tu bolsillo Viaje" no es un gasto, es
 * plata que pasa de la cuenta al bolsillo → se registra como transferencia cuenta→bolsillo (o bolsillo→cuenta si la
 * sacaste). Si el bolsillo no existe en Racha, se crea solo con el nombre del SMS (id fijo: no se duplica).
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
  /**
   * Plata entre tus cuentas del banco, aprendida al preguntarte: "current>saver" → id del bolsillo al que va (o
   * 'gastar' = sigue siendo plata para gastar, no se mueve nada en Racha). La ruta al revés saca del mismo bolsillo.
   */
  ownRoutes?: Record<string, string>
}

export interface IngestStore {
  /** Usuario dueño del token (por su hash), o null. Lanza `RateLimited` si se pasó del límite. */
  userForToken(tokenHash: string): Promise<string | null>
  /** Documentos no borrados de un tipo, con `id`. Con `since` (solo movimientos): los de esa fecha en adelante. */
  getDocs(userId: string, kind: 'profile' | 'account' | 'transaction', since?: string): Promise<Record<string, unknown>[]>
  /** Inserta si no existe. true = se insertó; false = ya había uno con ese id (aunque esté borrado). */
  insertDocIfAbsent(userId: string, kind: 'transaction' | 'account', id: string, data: Record<string, unknown>): Promise<boolean>
  /**
   * Si hay uno con ese id que el usuario deshizo ("Deshacer la última carga": `undone: true`, no borrado), lo reemplaza.
   * true = se revivió. Los borrados nunca se reviven.
   */
  reviveUndone?(userId: string, kind: 'transaction', id: string, data: Record<string, unknown>): Promise<boolean>
  /** Reemplaza los datos de un documento no borrado (para dejar "por revisar" un ingreso repetido). true = se cambió. */
  replaceDoc?(userId: string, kind: 'transaction', id: string, data: Record<string, unknown>): Promise<boolean>
  /** Espera antes de volver a mirar si llegó un ingreso igual a la vez (ms). Por defecto 1500. */
  recheckDelayMs?: number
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
  /** Plata entre tus cuentas: de qué cuenta del banco a cuál (ver ParsedSms.route) */
  route?: { from: string; to: string }
  dedupKey: string
}

/** Lo que se carga una sola vez por envío (un SMS o un bloque de SMS) */
interface UserCtx {
  userId: string
  profile: Record<string, unknown>
  settings: SmsCaptureSettings
  accounts: Record<string, unknown>[]
  primary: Record<string, unknown> | undefined
  mainCur: string
}

/** Movimiento ya registrado (anotado a mano o por otro SMS): para no contar dos veces lo mismo */
interface ManualTx {
  id: string
  type: string
  amount: number
  date: string
  /** Llegó por SMS (no anotado a mano) */
  sms: boolean
}

/** Movimientos ya registrados que pueden ser "el mismo" que un SMS nuevo (sin por revisar, deshechos ni puntos de control) */
function twinCandidates(docs: Record<string, unknown>[], from: string): ManualTx[] {
  // Los que ya tienen su gemelo (otro SMS "¿Repetido?" apunta a él, o el usuario ya dijo que ese SMS era este) no
  // vuelven a servir: si no, una segunda compra igual quedaría escondida como repetida
  const claimed = new Set(docs.filter((t) => typeof t.dupOf === 'string' && !t.undone).map((t) => t.dupOf as string))
  return docs
    .filter(
      (t) =>
        !t.undone &&
        !t.pending &&
        !t.checkpoint &&
        !t.smsMatched &&
        !claimed.has(String(t.id)) &&
        (t.type === 'gasto' || t.type === 'ingreso' || (t.type === 'pago_deuda' && t.source !== 'sms')) &&
        typeof t.amount === 'number' &&
        typeof t.date === 'string' &&
        t.date >= from,
    )
    // Un abono a deuda anotado a mano es plata que salió: el SMS del débito llega como gasto y es el mismo movimiento
    .map((t) => ({
      id: String(t.id),
      type: t.type === 'pago_deuda' ? 'gasto' : String(t.type),
      amount: t.amount as number,
      date: t.date as string,
      sms: t.source === 'sms',
    }))
}

/**
 * ¿Este SMS es el mismo movimiento que uno ya registrado? Mismo tipo, mismo monto (±0,01) y ±1 día.
 * Contra uno anotado a mano: cualquier gasto o ingreso. Contra otro SMS: solo ingresos (el salario puede llegar como
 * "transferencia a tu nombre" y como "nómina"); dos SMS de gasto distintos son dos compras (el mismo SMS repetido ya
 * se reconoce por su texto).
 */
function findTwin(pool: { txs: ManualTx[]; used: Set<string> }, id: string, type: string, amount: number, date: string) {
  return pool.txs.find(
    (m) => m.id !== id && !pool.used.has(m.id) && m.type === type && (!m.sms || type === 'ingreso') && Math.abs(m.amount - amount) <= 0.01 && dayGap(m.date, date) <= 1,
  )
}

/** Opciones de la carga en bloque ("Cargar SMS del mes") */
interface OneOpts {
  /** Día en que llegó el mensaje según el iPhone: para SMS sin fecha en el texto */
  fallbackDate?: string
  /** Inicio del periodo (último día de pago): lo anterior se salta. En bloque, un SMS sin fecha también se salta. */
  since?: string
  /**
   * Movimientos ya registrados (carga en bloque): si uno es igual (ver findTwin), el SMS queda "por revisar" como
   * posible repetido. Lo que se crea en el bloque se agrega, para comparar también entre SMS del mismo bloque.
   * Sin esto (SMS en vivo) se consultan los de ±1 día.
   */
  manual?: { txs: ManualTx[]; used: Set<string> }
}

async function loadUser(token: string, store: IngestStore): Promise<{ ctx: UserCtx } | { fail: IngestResult }> {
  let userId: string | null
  try {
    userId = await store.userForToken(await sha256Hex(token))
  } catch (e) {
    if (e instanceof RateLimited) return { fail: res(429, 'error', 'Demasiados SMS seguidos: espera unos minutos') }
    throw e
  }
  if (!userId) return { fail: res(401, 'error', 'Código de Racha inválido: genera uno nuevo en la app') }

  const [profile] = await store.getDocs(userId, 'profile')
  if (!profile) return { fail: res(409, 'error', 'Termina de configurar Racha primero') }
  const settings = (profile.smsCapture ?? {}) as SmsCaptureSettings
  if (settings.enabled === false) return { fail: res(200, 'ignored', 'El registro desde SMS está apagado en Racha') }

  const accounts = (await store.getDocs(userId, 'account')).filter((a) => !a.archived)
  const primary = accounts.find((a) => a.isPrimary) || accounts[0]
  const mainCur = String(profile.currency ?? primary?.currency ?? '')
  return { ctx: { userId, profile, settings, accounts, primary, mainCur } }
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
  const loaded = await loadUser(input.token, store)
  if ('fail' in loaded) return loaded.fail
  return ingestOne(loaded.ctx, input.text, store, now, ai, fx)
}

type OneResult = IngestResult & { reason?: 'old' | 'nodate' }

async function ingestOne(
  ctx: UserCtx,
  text: string,
  store: IngestStore,
  now: number,
  ai?: SmsAi,
  fx?: FxLookup,
  opts: OneOpts = {},
): Promise<OneResult> {
  const { userId, profile, settings, accounts, primary, mainCur } = ctx
  // Sin fecha en el SMS: la del mensaje (bloque) o, si llegó en vivo, hoy. En bloque sin ninguna fecha se salta.
  const fallback = opts.fallbackDate ?? (opts.since ? '' : utcDay(now))
  // Atajo: en bloque, lo que es de antes del periodo se salta sin gastar IA
  const early = opts.since ? findSmsDate(text) : null
  if (opts.since && early && early < opts.since) return { ...res(200, 'ignored', 'Es de antes de tu último pago'), reason: 'old' }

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
      date: p.date || fallback,
      time: p.time,
      balances: p.balances,
      balanceCurrency: p.balanceCurrency,
      bankKind: p.bankKind,
      checkpoint: known.kind === 'checkpoint',
      route: p.route,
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
        date: findSmsDate(text) ?? fallback,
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
      // Un movimiento de bolsillo puede parecerle a la IA "no es un gasto": igual se lee (es plata que se mueve)
      if (ex === 'none' && !POCKET_RE.test(text)) return res(200, 'ignored', 'Este SMS no es un gasto ni un ingreso')
      if (ex === 'none') ex = null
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
        date: findSmsDate(text) ?? fallback,
        dedupKey: textKey,
      }
      pending = { extraction: ex }
    }
  }

  if (!draft.date) return { ...res(200, 'ignored', 'El SMS no trae fecha'), reason: 'nodate' }
  if (opts.since && draft.date < opts.since) return { ...res(200, 'ignored', 'Es de antes de tu último pago'), reason: 'old' }
  // Un movimiento no puede ser del futuro: es la fecha de otra cosa (fin de una promo, vencimiento). 1 día de margen por zona horaria.
  if (draft.date > utcDay(now + 86_400_000)) return res(200, 'ignored', 'La fecha del SMS es del futuro: no es un movimiento')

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
    // ¿Esta plata entra o sale de un bolsillo? Lo que aprendió de la ruta; si no la conoce, te pregunta
    const route = draft.route && draft.currency === accCur ? draft.route : undefined
    const saveMove = async (): Promise<IngestResult | null> => {
      if (!route) return null
      const key = `${route.from}>${route.to}`
      const rules = settings.ownRoutes ?? {}
      const rule = rules[key] ?? rules[`${route.to}>${route.from}`]
      if (rule === 'gastar') return null
      const pocket = rule ? accounts.find((a) => a.id === rule) : undefined
      const mid = `${id}_mv`
      const base: Record<string, unknown> = {
        id: mid,
        userId,
        type: 'transferencia',
        amount: round2(draft.amount),
        toAmount: round2(draft.amount),
        date: draft.date,
        note: 'Entre tus cuentas',
        // Un instante antes del punto de control: el saldo del banco ya incluye este traspaso
        createdAt: now - 1,
        source: 'sms',
      }
      if (draft.time) base.time = draft.time
      if (!pocket) {
        // Primera vez (o el bolsillo ya no existe): por revisar, con la pregunta "¿A dónde fue esta plata?"
        const ask = { ...base, accountId: account.id, pending: true, ownRoute: route }
        if (!(await store.insertDocIfAbsent(userId, 'transaction', mid, ask))) return null
        return res(201, 'pending', `📩 ¿A dónde fue? ${fmt(draft.amount, draft.currency)} · ${routeName(route.from)} → ${routeName(route.to)}. Elígelo en Racha`, mid)
      }
      // Ruta aprendida: hacia la cuenta más de ahorro entra al bolsillo; al revés, sale del bolsillo
      const into = intoPocket(route)
      const doc = { ...base, accountId: into ? account.id : pocket.id, toAccountId: into ? pocket.id : account.id }
      if (!(await store.insertDocIfAbsent(userId, 'transaction', mid, doc))) return null
      return res(
        201,
        'created',
        into ? `🔁 ${fmt(draft.amount, draft.currency)} al bolsillo ${String(pocket.name)}` : `🔁 ${fmt(draft.amount, draft.currency)} del bolsillo ${String(pocket.name)} a ${String(account.name)}`,
        mid,
      )
    }
    if (!bankInfo.bankBalances) return (await saveMove()) ?? res(200, 'ignored', 'Movimiento entre tus cuentas: no es gasto ni ingreso')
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
    let created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
    // En bloque: un saldo del banco de una carga deshecha vuelve a entrar (si no, se pierde para siempre)
    if (!created && opts.since && store.reviveUndone) created = await store.reviveUndone(userId, 'transaction', id, doc)
    if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
    const moved = await saveMove()
    if (moved) return moved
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

  // --- Bolsillo de la misma cuenta: transferencia cuenta ⇄ bolsillo (no es gasto ni ingreso) ---
  const pk = !noRate && !account.pocket ? pocketSms(text, draft.type) : null
  if (pk) {
    const kids = accounts.filter((a) => a.pocket && a.parentId === account.id)
    const want = slug(pk.name)
    let pocket = kids.find((a) => slug(String(a.name ?? '')) === want) ?? (pk.named ? undefined : kids.length === 1 ? kids[0] : undefined)
    let made = false
    if (!pocket) {
      const pid = `pocket_${account.id}_${want || 'bolsillo'}`
      pocket = accounts.find((a) => a.id === pid)
      if (!pocket) {
        pocket = {
          id: pid,
          userId,
          name: pk.name,
          type: 'ahorro',
          currency: accCur,
          initialBalance: 0,
          color: '#db2777',
          isPrimary: false,
          archived: false,
          pocket: true,
          parentId: account.id,
          createdAt: now,
        }
        made = await store.insertDocIfAbsent(userId, 'account', pid, pocket)
        if (made) accounts.push(pocket)
      }
    }
    const into = pk.dir === 'in'
    const doc: Record<string, unknown> = {
      id,
      userId,
      type: 'transferencia',
      amount: round2(amount),
      accountId: into ? account.id : pocket.id,
      toAccountId: into ? pocket.id : account.id,
      toAmount: round2(amount),
      date: draft.date,
      note: into ? `Al bolsillo ${pocket.name}` : `Del bolsillo ${pocket.name}`,
      createdAt: now,
      source: 'sms',
      ...bankInfo,
    }
    if (draft.currency !== accCur) {
      doc.origAmount = draft.amount
      doc.origCurrency = draft.currency
    }
    let created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
    if (!created && opts.since && store.reviveUndone) created = await store.reviveUndone(userId, 'transaction', id, doc)
    if (!created) return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
    const extra = made ? ' (bolsillo nuevo en Racha)' : ''
    return res(
      201,
      'created',
      into ? `👛 ${fmt(draft.amount, draft.currency)} al bolsillo ${pocket.name}${extra}` : `👛 ${fmt(draft.amount, draft.currency)} del bolsillo ${pocket.name} a tu cuenta${extra}`,
      id,
    )
  }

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

  // Si ya hay uno igual registrado (a mano, u otro SMS de ingreso), queda "por revisar": no se suma dos veces
  let pool = opts.manual
  const from = new Date(Date.parse(draft.date) - 86_400_000).toISOString().slice(0, 10)
  const to = new Date(Date.parse(draft.date) + 86_400_000).toISOString().slice(0, 10)
  const live = !opts.manual && amount > 0 && !doc.pending
  if (live) {
    // SMS en vivo: los registrados de ±1 día
    pool = { txs: twinCandidates(await store.getDocs(userId, 'transaction', from), from).filter((m) => m.date <= to), used: new Set() }
  }
  const twin = pool && amount > 0 ? findTwin(pool, id, draft.type, amount, draft.date) : undefined
  // Reserva (sin await entre buscar y reservar: dos SMS del mismo bloque procesados en paralelo no se cruzan)
  const mine: ManualTx = { id, type: draft.type, amount, date: draft.date, sms: true }
  if (twin) {
    pool!.used.add(twin.id)
    doc.pending = true
    doc.dupOf = twin.id
  } else if (pool && amount > 0 && !doc.pending) pool.txs.push(mine)
  const release = () => {
    if (twin) pool!.used.delete(twin.id)
    else if (pool) pool.txs = pool.txs.filter((m) => m !== mine)
  }

  let created: boolean
  try {
    created = await store.insertDocIfAbsent(userId, 'transaction', id, doc)
    // En bloque: si el usuario había deshecho una carga con este SMS, vuelve a entrar
    if (!created && opts.since && store.reviveUndone) created = await store.reviveUndone(userId, 'transaction', id, doc)
  } catch (e) {
    release()
    throw e
  }
  if (!created) {
    release()
    return res(200, 'duplicate', 'Este SMS ya estaba registrado', id)
  }
  const what = draft.type === 'gasto' ? 'Gasto' : 'Ingreso'
  // Dos SMS del mismo ingreso que llegan casi a la vez (p. ej. "transferencia a tu nombre" + "nómina"): ninguno vio
  // al otro antes de guardarse. Se vuelve a mirar un momento después y el de id mayor queda "por revisar".
  if (live && !twin && draft.type === 'ingreso' && store.replaceDoc) {
    const wait = store.recheckDelayMs ?? 1500
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    const rival = findTwin(
      { txs: twinCandidates(await store.getDocs(userId, 'transaction', from), from).filter((m) => m.date <= to && m.sms && m.id < id), used: new Set() },
      id,
      draft.type,
      amount,
      draft.date,
    )
    if (rival && (await store.replaceDoc(userId, 'transaction', id, { ...doc, pending: true, dupOf: rival.id }))) {
      return res(201, 'pending', `🔁 ¿Repetido? ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}: ya llegó otro SMS igual`, id)
    }
  }
  if (twin) {
    const already = twin.sms ? 'ya llegó otro SMS igual' : 'ya anotaste uno igual a mano'
    return res(201, 'pending', `🔁 ¿Repetido? ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}: ${already}`, id)
  }
  if (noRate && !pending) {
    return res(201, 'pending', `📩 Por revisar: ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}. No supimos la tasa ${draft.currency}→${accCur}: escribe el monto en Racha`, id)
  }
  if (pending) return res(201, 'pending', `📩 Por revisar: ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}. Confírmalo en Racha`, id)
  return res(201, 'created', `✓ ${what} ${fmt(draft.amount, draft.currency)} · ${draft.note}`, id)
}

/** ¿La plata va hacia la cuenta "más de ahorro" (Current < Savings < Regular Saver)? Entonces entra al bolsillo. */
const SAVING_RANK: Record<string, number> = { current: 0, savings: 1, saver: 2 }
export const intoPocket = (r: { from: string; to: string }) => (SAVING_RANK[r.to] ?? 0) > (SAVING_RANK[r.from] ?? 0)

/** Nombre de una cuenta del banco en una ruta (ver ParsedSms.route) */
export const routeName = (l: string) => (l === 'saver' ? 'Regular Saver' : l === 'savings' ? 'Savings' : l === 'current' ? 'Current' : l)

/** Palabras con las que los bancos llaman a los bolsillos */
export const POCKET_RE = /(?<![\p{L}])(bolsillos?|colch[oó]n(?:es)?|alcanc[ií]as?|cajitas?|metas? de ahorro|pockets?)(?![\p{L}])/iu
const POCKET_OUT_RE =
  /(?<![\p{L}])(sacaste|retiraste|retiro|retirad[oa]s?|liberaste|devolviste|desde (?:tu |el |la |su )?(?:bolsillo|colch[oó]n|alcanc[ií]a|cajita|meta|pocket)|del (?:bolsillo|colch[oó]n|pocket)|de (?:tu |la |su )(?:alcanc[ií]a|cajita|meta)|from (?:your )?pocket)(?![\p{L}])/iu
const NAME_STOP = /^(por|con|el|la|los|las|de|del|desde|a|al|en|hoy|fue|ha|se|y|exitosamente|correctamente|desde|tu|su|valor|monto|saldo|ref|the|of|on|with|from|to|for|at|is|was)$/i

/**
 * ¿El SMS mueve plata entre la cuenta y un bolsillo? dir 'in' = a el bolsillo, 'out' = de vuelta a la cuenta.
 * name: el nombre entre comillas o en mayúscula después de la palabra ("bolsillo Viaje"); si no trae, la palabra misma.
 */
export function pocketSms(text: string, type: 'gasto' | 'ingreso'): { dir: 'in' | 'out'; name: string; named: boolean } | null {
  const m = POCKET_RE.exec(text)
  if (!m) return null
  const dir = POCKET_OUT_RE.test(text) || type === 'ingreso' ? 'out' : 'in'
  const after = text.slice(m.index + m[0].length)
  let name = ''
  const quoted = /^\s*(?:de\s+|llamad[oa]\s+)?["“'‘]([^"”'’\n]{1,30})["”'’]/u.exec(after)
  if (quoted) name = quoted[1].trim()
  else {
    const words: string[] = []
    for (const w of after.replace(/^\s*(?:de\s+|llamad[oa]\s+)?/u, '').split(/\s+/)) {
      const clean = w.replace(/[.,;:!?)]+$/u, '')
      if (!clean || NAME_STOP.test(clean) || !/^[\p{Lu}\d]/u.test(clean) || /^[$€£]|^\d+([.,]\d+)*$/u.test(clean)) break
      words.push(clean)
      if (words.length === 3 || clean !== w) break
    }
    name = words.join(' ')
  }
  const named = !!name
  if (!name) {
    const word = m[0].toLowerCase().replace(/s$/, '').replace(/^colch[oó]ne$/, 'colchón')
    name = word.charAt(0).toUpperCase() + word.slice(1)
  }
  // "VIAJE" → "Viaje"
  if (name === name.toUpperCase() && /\p{L}{2}/u.test(name)) name = name.charAt(0) + name.slice(1).toLowerCase()
  return { dir, name, named }
}

/** Nombre comparable: minúsculas, sin tildes ni símbolos */
function slug(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

const dayGap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

/** Inicio del periodo actual según el día de pago (igual que payPeriod en src/lib/finance.ts). Sin día de pago: el 1 del mes. */
export function periodStart(payday: unknown, today: string): string {
  const [y, mo] = today.split('-').map(Number)
  const m = mo - 1
  const ymd = (yy: number, mm: number, d: number) => new Date(Date.UTC(yy, mm, d)).toISOString().slice(0, 10)
  if (typeof payday !== 'number' || !Number.isInteger(payday) || payday < 1 || payday > 31) return ymd(y, m, 1)
  const payDate = (yy: number, mm: number) => ymd(yy, mm, Math.min(payday, new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate()))
  const thisMonth = payDate(y, m)
  return today >= thisMonth ? thisMonth : payDate(y, m - 1)
}

/** Máximo de SMS por carga en bloque */
export const MAX_BATCH = 400
/** Máximo de SMS de bancos desconocidos que se le pasan a la IA por carga (el resto: lector genérico) */
const MAX_BATCH_AI = 25
const BATCH_PARALLEL = 6

export interface BatchResult {
  status: number
  body: {
    status: 'created' | 'ignored' | 'error'
    message: string
    created?: number
    pending?: number
    duplicate?: number
    skipped?: number
    since?: string
  }
}

const isoDay = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined)

const shortDay = (d: string) => {
  const [, m, day] = d.split('-').map(Number)
  return `${day} de ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][m - 1]}`
}

/**
 * "Cargar SMS del mes": el atajo busca los SMS del banco de los últimos días (Atajos → Buscar mensajes) y los manda
 * todos juntos. Se registran los que son desde tu último día de pago (`profile.payday`); los ya cargados se saltan
 * (mismo id) y los que chocan con uno anotado a mano quedan "por revisar". Cuenta como un solo uso del código.
 *   { messages: ["texto", …] | [{ text, date? }, …], today?: "YYYY-MM-DD" (día del iPhone) }
 */
export async function ingestBatch(
  input: { token: string | null; messages: unknown; today?: unknown },
  store: IngestStore,
  now = Date.now(),
  ai?: SmsAi,
  fx?: FxLookup,
): Promise<BatchResult> {
  const fail = (status: number, message: string): BatchResult => ({ status, body: { status: 'error', message } })
  if (!input.token) return fail(401, 'Falta el código de Racha en el atajo')
  if (!Array.isArray(input.messages)) return fail(400, 'El atajo no mandó los mensajes')
  if (input.messages.length > MAX_BATCH) return fail(413, `Son demasiados mensajes (máximo ${MAX_BATCH}): busca menos días`)
  const items = input.messages
    .map((m) => (typeof m === 'string' ? { text: m } : m && typeof m === 'object' ? (m as { text?: unknown; date?: unknown }) : {}))
    .filter((m): m is { text: string; date?: unknown } => typeof m.text === 'string' && !!m.text.trim() && m.text.length <= MAX_TEXT)

  const loaded = await loadUser(input.token, store)
  if ('fail' in loaded) {
    const f = loaded.fail
    return { status: f.status, body: { status: f.body.status === 'ignored' ? 'ignored' : 'error', message: f.body.message } }
  }
  const ctx = loaded.ctx
  const today = isoDay(input.today) ?? utcDay(now)
  const since = periodStart(ctx.profile.payday, today)

  // Lo que ya está registrado desde un día antes del periodo (un SMS del día 25 puede chocar con uno del 24):
  // anotado a mano o llegado por otro SMS (p. ej. el salario registrado como transferencia a tu nombre)
  const before = new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10)
  const pool = { txs: twinCandidates(await store.getDocs(ctx.userId, 'transaction', before), before), used: new Set<string>() }

  let aiLeft = MAX_BATCH_AI
  const cappedAi: SmsAi | undefined = ai && ((text, c) => (aiLeft-- > 0 ? ai(text, c) : Promise.reject(new Error('límite de IA'))))

  const n = { created: 0, pending: 0, duplicate: 0, skipped: 0, errors: 0 }
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const it = items[next++]
      try {
        const r = await ingestOne(ctx, it.text, store, now, cappedAi, fx, { since, fallbackDate: isoDay(it.date), manual: pool })
        const st = r.body.status
        if (st === 'created') n.created++
        else if (st === 'pending') n.pending++
        else if (st === 'duplicate') n.duplicate++
        else if (st === 'error') n.errors++
        else n.skipped++
      } catch {
        n.errors++
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(BATCH_PARALLEL, items.length) }, worker))

  const parts: string[] = []
  if (n.created) parts.push(`${n.created} ${n.created === 1 ? 'movimiento cargado' : 'movimientos cargados'}`)
  if (n.pending) parts.push(`${n.pending} por revisar`)
  if (n.duplicate) parts.push(`${n.duplicate} ya ${n.duplicate === 1 ? 'estaba' : 'estaban'}`)
  if (n.errors) parts.push(`${n.errors} con error`)
  const desde = `Desde el ${shortDay(since)}`
  const message = parts.length ? `📥 ${desde}: ${parts.join(' · ')}` : `${desde} no había gastos ni ingresos nuevos en los SMS`
  const any = n.created + n.pending > 0
  return {
    status: any ? 201 : 200,
    body: { status: any ? 'created' : n.errors && !n.duplicate ? 'error' : 'ignored', message, ...n, since },
  }
}
