/**
 * Pruebas de la Edge Function ingest-sms (su lógica, con un almacén en memoria que imita user_docs + sms_tokens).
 * Ejecutar: esbuild tests/ingest.test.ts --bundle --platform=node --outfile=ingest.test.mjs --format=esm && node ingest.test.mjs
 */
import { ingest, RateLimited, sha256Hex, type IngestStore } from '../supabase/functions/_shared/ingest'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

const UID = 'user-1'
const TOKEN = 'rch_secreto'

const CARD = 'Debit Card **2693\nwas used for QAR 84.50\nat THE MARKET HALL\nat 20:25\n30-Nov-26\nBalance: QAR 13,044.68\nEnquiry 44490000'
const SALARY = 'Your salary has been credited to\nyour SAV1 for QAR 14,500.00\nat 17:32, 25-Nov-26\nfrom November payroll\nBalance: QAR 14,500.00'
const CREDIT = 'Current Acc xxx40113001\ncredited with QAR 75.00\nfor Transfer Credit\nref JOAN SEBASTIAN GARCIA\nPUERTAS at 23:24, 29-Nov-26\nCurrent Acc Bal: QAR 13,241.76'
const OWN = 'Saving Acc xxx40113101 debited\nwith QAR 14,500.00\nfor Transfer\nref WILLINTONG RAMIREZ\nRODRIGUEZ at 17:56, 25-Nov-26\nSaving Acc Bal: QAR 0.00,\nCurrent Acc Bal: QAR 14,658.92'

type Doc = { data: Record<string, unknown>; deleted: boolean }

async function makeStore(opts: { profile?: Record<string, unknown> | null; accounts?: Record<string, unknown>[]; rateLimited?: boolean } = {}) {
  const tokens = new Map([[await sha256Hex(TOKEN), UID]])
  const docs = new Map<string, Doc>()
  const key = (u: string, k: string, id: string) => `${u}|${k}|${id}`
  const profile =
    opts.profile === null
      ? null
      : opts.profile ?? {
          userId: UID,
          currency: 'QAR',
          smsCapture: { enabled: true, ownerNames: ['Willintong Ramirez Rodriguez'], accounts: { '2693': 'cur', SAV1: 'cur', '3001': 'cur', '3101': 'cur' } },
        }
  if (profile) docs.set(key(UID, 'profile', UID), { data: profile, deleted: false })
  for (const a of opts.accounts ?? [
    { id: 'cash', userId: UID, name: 'Efectivo', currency: 'QAR', isPrimary: true, archived: false },
    { id: 'cur', userId: UID, name: 'Corriente', currency: 'QAR', isPrimary: false, archived: false },
  ])
    docs.set(key(UID, 'account', a.id as string), { data: a, deleted: false })

  const store: IngestStore & { docs: Map<string, Doc>; get(id: string): Record<string, unknown> | undefined } = {
    docs,
    get: (id) => docs.get(key(UID, 'transaction', id))?.data,
    async userForToken(hash) {
      if (opts.rateLimited) throw new RateLimited()
      return tokens.get(hash) ?? null
    },
    async getDocs(userId, kind) {
      const out: Record<string, unknown>[] = []
      for (const [k, d] of docs) {
        const [u, kk, id] = k.split('|')
        if (u === userId && kk === kind && !d.deleted) out.push({ ...d.data, id })
      }
      return out
    },
    async insertDocIfAbsent(userId, kind, id, data) {
      const k = key(userId, kind, id)
      if (docs.has(k)) return false
      docs.set(k, { data, deleted: false })
      return true
    },
  }
  return store
}

const NOW = 1_800_000_000_000

// --- Compra con tarjeta ---
{
  const s = await makeStore()
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(r.status === 201 && r.body.status === 'created', 'tarjeta: 201 created')
  ok(r.body.message === '✓ Gasto QAR 84.50 · The Market Hall', `tarjeta: mensaje para la notificación (${r.body.message})`)
  const tx = s.get(r.body.id!)
  ok(!!tx && r.body.id!.startsWith('sms_'), 'tarjeta: id sms_…')
  ok(tx?.type === 'gasto' && tx?.amount === 84.5, 'tarjeta: gasto de 84.5')
  ok(tx?.accountId === 'cur', 'tarjeta: la 2693 va a la cuenta corriente (mapeo)')
  ok(tx?.categoryId === 'mercado', 'tarjeta: "Market Hall" → mercado')
  ok(tx?.date === '2026-11-30' && tx?.note === 'The Market Hall', 'tarjeta: fecha y nota')
  ok(tx?.source === 'sms' && tx?.createdAt === NOW && tx?.userId === UID, 'tarjeta: source sms, createdAt, userId')
  ok(tx?.bankBalance === 13044.68, 'tarjeta: guarda el saldo del banco')

  const again = await ingest({ token: TOKEN, text: CARD }, s, NOW + 5000)
  ok(again.status === 200 && again.body.status === 'duplicate', 'mismo SMS otra vez: duplicate, no crea otro')
  ok([...s.docs.keys()].filter((k) => k.includes('|transaction|')).length === 1, 'sigue habiendo un solo movimiento')
}

// --- Salario, abono y traspaso propio ---
{
  const s = await makeStore()
  const sal = await ingest({ token: TOKEN, text: SALARY }, s, NOW)
  const t = s.get(sal.body.id!)
  ok(sal.body.status === 'created' && t?.type === 'ingreso' && t?.amount === 14500, 'salario: ingreso de 14500')
  ok(t?.categoryId === 'salario' && t?.accountId === 'cur', 'salario: categoría salario, cuenta corriente (SAV1 mapeada)')
  ok(sal.body.message === '✓ Ingreso QAR 14,500.00 · Salario · November payroll', `salario: mensaje (${sal.body.message})`)

  const cr = await ingest({ token: TOKEN, text: CREDIT }, s, NOW)
  const c = s.get(cr.body.id!)
  ok(c?.type === 'ingreso' && c?.amount === 75 && c?.categoryId === 'otros_i', 'abono de otra persona: ingreso 75, Otros')

  const own = await ingest({ token: TOKEN, text: OWN }, s, NOW)
  ok(own.status === 200 && own.body.status === 'ignored', 'traspaso entre mis cuentas: ignorado')
  ok([...s.docs.keys()].filter((k) => k.includes('|transaction|')).length === 2, 'solo quedan salario y abono')
}

// --- Cuenta por defecto y categorías aprendidas ---
{
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', smsCapture: { merchantCategories: { 'the market hall': 'comida' } } } })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(tx?.accountId === 'cash', 'sin mapeo: va a la cuenta principal')
  ok(tx?.categoryId === 'comida', 'categoría aprendida gana a la regla')
}
{
  const s = await makeStore({ accounts: [{ id: 'old', currency: 'QAR', isPrimary: true, archived: true }, { id: 'b', currency: 'QAR', archived: false }] })
  const r = await ingest({ token: TOKEN, text: CARD.replace('2693', '9999') }, s, NOW)
  ok(s.get(r.body.id!)?.accountId === 'b', 'cuenta principal archivada: usa otra activa')
}

// --- Monedas ---
{
  const profile = { userId: UID, currency: 'COP', rates: { QAR: 1100 }, smsCapture: { accounts: { '2693': 'cop' } } }
  const s = await makeStore({ profile, accounts: [{ id: 'cop', name: 'Bancolombia', currency: 'COP', isPrimary: true }] })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(tx?.amount === 92950, 'QAR → cuenta en COP: 84.50 × 1100 = 92950')
  ok(tx?.bankBalance === undefined, 'otra moneda: no guarda el saldo del banco')
  ok(r.body.message.includes('QAR 84.50'), 'el mensaje muestra el monto original del SMS')
}
{
  const s = await makeStore({ profile: { userId: UID, currency: 'COP' }, accounts: [{ id: 'cop', name: 'Bancolombia', currency: 'COP', isPrimary: true }] })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(r.status === 422 && r.body.status === 'error' && /QAR/.test(r.body.message), 'sin tasa QAR: 422 con mensaje claro, no inventa montos')
}

// --- Errores y casos raros ---
{
  const s = await makeStore()
  ok((await ingest({ token: null, text: CARD }, s)).status === 401, 'sin token: 401')
  ok((await ingest({ token: 'rch_otro', text: CARD }, s)).status === 401, 'token desconocido: 401')
  ok((await ingest({ token: TOKEN, text: undefined }, s)).status === 400, 'sin texto: 400')
  ok((await ingest({ token: TOKEN, text: '   ' }, s)).status === 400, 'texto vacío: 400')
  ok((await ingest({ token: TOKEN, text: 'x'.repeat(2001) }, s)).status === 413, 'texto gigante: 413')
  const junk = await ingest({ token: TOKEN, text: 'Hola' }, s)
  ok(junk.status === 200 && junk.body.status === 'ignored', 'SMS cualquiera: ignored')
}
{
  const s = await makeStore({ rateLimited: true })
  ok((await ingest({ token: TOKEN, text: CARD }, s)).status === 429, 'límite de uso: 429')
}
{
  const s = await makeStore({ profile: null })
  ok((await ingest({ token: TOKEN, text: CARD }, s)).status === 409, 'sin perfil: 409')
}
{
  const s = await makeStore({ accounts: [] })
  ok((await ingest({ token: TOKEN, text: CARD }, s)).status === 409, 'sin cuentas: 409')
}
{
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', smsCapture: { enabled: false } } })
  const r = await ingest({ token: TOKEN, text: CARD }, s)
  ok(r.body.status === 'ignored' && [...s.docs.keys()].every((k) => !k.includes('|transaction|')), 'apagado: ignora y no escribe')
}
{
  // Borrado en la app (lápida con el mismo id): reenviar el SMS no lo revive
  const s = await makeStore()
  const first = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const k = `${UID}|transaction|${first.body.id}`
  s.docs.set(k, { data: {}, deleted: true })
  const again = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(again.body.status === 'duplicate' && s.docs.get(k)?.deleted === true, 'movimiento borrado: el SMS repetido no lo revive')
}

// --- Otros bancos: IA / lector genérico → por revisar; plantillas aprendidas → directo ---
const BANCOL = 'Bancolombia le informa Compra por $45.000,00 en EXITO CALLE 80 23:15. 01/12/2026 T.Cred *1234. Inquietudes al 6045109095'
const BANCOL2 = 'Bancolombia le informa Compra por $8.900,00 en RAPPI COLOMBIA 09:02. 02/12/2026 T.Cred *1234. Inquietudes al 6045109095'
const copProfile = (extra: Record<string, unknown> = {}) => ({ userId: UID, currency: 'COP', smsCapture: { enabled: true, ...extra } })
const copAccounts = [{ id: 'bc', userId: UID, name: 'Bancolombia', currency: 'COP', isPrimary: true, archived: false }]
{
  // Sin IA: el lector genérico lo entiende y queda por revisar
  const s = await makeStore({ profile: copProfile(), accounts: copAccounts })
  const r = await ingest({ token: TOKEN, text: BANCOL }, s, NOW)
  const t = s.get(r.body.id!)
  ok(r.status === 201 && r.body.status === 'pending' && /Por revisar/.test(r.body.message), `otro banco sin IA: por revisar (${r.body.message})`)
  ok(t?.pending === true && t.amount === 45000 && t.note === 'EXITO CALLE 80' && t.date === '2026-12-01' && t.categoryId === 'mercado', `por revisar: monto, comercio, fecha y categoría (${JSON.stringify(t)})`)
  ok(t?.smsText === BANCOL && (t.smsExtraction as { amountText?: string })?.amountText === '45.000,00', 'guarda el SMS y lo entendido para aprender')
  ok((await ingest({ token: TOKEN, text: BANCOL }, s, NOW)).body.status === 'duplicate', 'el mismo SMS dos veces: duplicado')
}
{
  // Con IA: usa lo que dice la IA
  const s = await makeStore({ profile: copProfile(), accounts: copAccounts })
  let asked = ''
  const ai = async (text: string, ctx: { currency: string }) => {
    asked = ctx.currency
    return { type: 'gasto' as const, amountText: '45.000,00', currency: 'COP', merchantText: 'EXITO CALLE 80', refText: '1234' }
  }
  const r = await ingest({ token: TOKEN, text: BANCOL }, s, NOW, ai)
  ok(r.body.status === 'pending' && asked === 'COP' && s.get(r.body.id!)?.amount === 45000, 'con IA: por revisar con lo que entendió la IA')
  const none = await ingest({ token: TOKEN, text: 'Bancolombia: 50% OFF en tu próxima compra de COP 100.000' }, s, NOW, async () => 'none')
  ok(none.body.status === 'ignored', 'la IA dice que no es un movimiento (publicidad): ignorado')
  const broken = await ingest({ token: TOKEN, text: BANCOL2 }, s, NOW, async () => {
    throw new Error('sin clave')
  })
  ok(broken.body.status === 'pending' && s.get(broken.body.id!)?.amount === 8900, 'la IA falla: usa el lector genérico')
}
{
  // Formato aprendido: entra directo, sin IA y sin revisar
  const { buildTemplate } = await import('../supabase/functions/_shared/smsTemplate')
  const tpl = buildTemplate(BANCOL, { type: 'gasto', amountText: '45.000,00', currency: 'COP', merchantText: 'EXITO CALLE 80', refText: '1234' })
  const s = await makeStore({ profile: copProfile({ templates: [tpl], accounts: { '1234': 'bc' } }), accounts: copAccounts })
  let aiCalls = 0
  const r = await ingest({ token: TOKEN, text: BANCOL2 }, s, NOW, async () => {
    aiCalls++
    return 'none'
  })
  const t = s.get(r.body.id!)
  ok(r.body.status === 'created' && aiCalls === 0, `plantilla aprendida: registrado directo, sin IA (${r.body.message})`)
  ok(t?.pending === undefined && t?.amount === 8900 && t?.note === 'Rappi Colombia' && t?.categoryId === 'comida' && t?.date === '2026-12-02', `plantilla: datos (${JSON.stringify(t)})`)
}
{
  // Los rechazos y OTP de cualquier banco nunca llegan a la IA
  const s = await makeStore({ profile: copProfile(), accounts: copAccounts })
  let aiCalls = 0
  const r = await ingest({ token: TOKEN, text: 'Tu compra por COP 20.000 fue rechazada' }, s, NOW, async () => {
    aiCalls++
    return 'none'
  })
  ok(r.body.status === 'ignored' && aiCalls === 0, 'rechazo de otro banco: ignorado sin IA')
}

console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exit(1)
