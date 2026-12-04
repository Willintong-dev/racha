/**
 * Pruebas de la Edge Function ingest-sms (su lógica, con un almacén en memoria que imita user_docs + sms_tokens).
 * Ejecutar: esbuild tests/ingest.test.ts --bundle --platform=node --outfile=ingest.test.mjs --format=esm && node ingest.test.mjs
 */
import { ingest, ingestBatch, periodStart, pocketSms, RateLimited, sha256Hex, type IngestStore } from '../supabase/functions/_shared/ingest'
import { payPeriod } from '../src/lib/finance'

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
          // La nómina de Savings a Current ya aprendida como "sigue para gastar": solo guarda los saldos
          smsCapture: { enabled: true, ownerNames: ['Willintong Ramirez Rodriguez'], accounts: { '2693': 'cur', SAV1: 'cur', '3001': 'cur', '3101': 'cur' }, ownRoutes: { 'savings>current': 'gastar' } },
        }
  if (profile) docs.set(key(UID, 'profile', UID), { data: profile, deleted: false })
  for (const a of opts.accounts ?? [
    { id: 'cash', userId: UID, name: 'Efectivo', type: 'efectivo', currency: 'QAR', isPrimary: true, archived: false },
    { id: 'cur', userId: UID, name: 'Corriente', type: 'banco', currency: 'QAR', isPrimary: false, archived: false },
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
    async reviveUndone(userId, kind, id, data) {
      const d = docs.get(key(userId, kind, id))
      if (!d || d.deleted || d.data.undone !== true) return false
      d.data = data
      return true
    },
    async replaceDoc(userId, kind, id, data) {
      const d = docs.get(key(userId, kind, id))
      if (!d || d.deleted) return false
      d.data = data
      return true
    },
    recheckDelayMs: 0,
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
  ok(JSON.stringify(tx?.bankBalances) === '{"current":13044.68}' && tx?.bankKind === 'current' && tx?.time === '20:25', `tarjeta: bankBalances, bankKind y hora (${JSON.stringify(tx)})`)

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

  ok(t?.bankKind === 'saving' && JSON.stringify(t?.bankBalances) === '{"saving":14500}', 'salario: el saldo es de la cuenta de ahorro')

  const own = await ingest({ token: TOKEN, text: OWN }, s, NOW)
  ok(own.status === 200 && own.body.status === 'ignored' && !!own.body.id, 'traspaso entre mis cuentas: sin notificación, pero guarda un punto de control')
  const cp = s.get(own.body.id!)
  ok(cp?.checkpoint === true && cp?.type === 'ajuste' && cp?.amount === 0 && cp?.accountId === 'cur', `punto de control: ajuste de 0, sin efecto (${JSON.stringify(cp)})`)
  ok(JSON.stringify(cp?.bankBalances) === '{"saving":0,"current":14658.92}' && cp?.bankKind === 'saving' && cp?.time === '17:56' && cp?.date === '2026-11-25', 'punto de control: los dos saldos, fecha y hora')
  ok(cp?.categoryId === undefined && cp?.pending === undefined, 'punto de control: sin categoría ni "por revisar"')
  const again = await ingest({ token: TOKEN, text: OWN }, s, NOW + 1000)
  ok(again.body.status === 'duplicate', 'el mismo traspaso dos veces: duplicado')
  ok([...s.docs.keys()].filter((k) => k.includes('|transaction|')).length === 3, 'salario, abono y un punto de control')
}
{
  // Traspaso propio con ref sin emparejar y varias cuentas: no se sabe de quién es el saldo → no se guarda nada
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', smsCapture: { ownerNames: ['Willintong Ramirez Rodriguez'], ownRoutes: { 'savings>current': 'gastar' } } } })
  const r = await ingest({ token: TOKEN, text: OWN }, s, NOW)
  ok(r.body.status === 'ignored' && !r.body.id && [...s.docs.keys()].every((k) => !k.includes('|transaction|')), 'traspaso propio sin emparejar: ignorado, sin punto de control')
}

// --- Saldos del banco: cuándo se guardan ---
{
  // Ref sin emparejar → cae en la cuenta principal (efectivo): ese saldo no es de ella
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', smsCapture: {} } })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(tx?.accountId === 'cash' && tx?.bankBalance === undefined && tx?.bankBalances === undefined && tx?.bankKind === undefined, 'ref sin emparejar: no guarda saldo del banco')
}
{
  // Una sola cuenta de banco: aunque no esté emparejada, el saldo es de ella
  const s = await makeStore({
    profile: { userId: UID, currency: 'QAR', smsCapture: {} },
    accounts: [
      { id: 'cbq', userId: UID, name: 'CBQ', type: 'banco', currency: 'QAR', isPrimary: true, archived: false },
      { id: 'cash', userId: UID, name: 'Efectivo', type: 'efectivo', currency: 'QAR', isPrimary: false, archived: false },
    ],
  })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(s.get(r.body.id!)?.bankBalances !== undefined && s.get(r.body.id!)?.accountId === 'cbq', 'una sola cuenta de banco: guarda el saldo aunque el ref no esté emparejado')
}
{
  // Compra en USD en cuenta QAR: el saldo viene en QAR → se guarda (antes se perdía)
  const profile = { userId: UID, currency: 'QAR', rates: { USD: 3.64 }, smsCapture: { accounts: { '2693': 'cur' } } }
  const s = await makeStore({ profile })
  const r = await ingest({ token: TOKEN, text: CARD.replace('QAR 84.50', 'USD 25.00') }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(r.body.status === 'created' && tx?.amount === 91 && tx?.origAmount === 25 && tx?.origCurrency === 'USD', `USD → QAR con la tasa del perfil: 91 (${JSON.stringify(tx)})`)
  ok(tx?.bankBalance === 13044.68 && (tx?.bankBalances as { current?: number })?.current === 13044.68, 'compra en USD: guarda el saldo (está en QAR, como la cuenta)')
}
{
  // Tarjeta de crédito: no trae saldo de cuenta
  const s = await makeStore()
  const r = await ingest({ token: TOKEN, text: CARD.replace('Debit Card', 'Credit Card') }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(r.body.status === 'created' && tx?.bankBalances === undefined && tx?.bankBalance === undefined && tx?.bankKind === undefined, 'tarjeta de crédito: movimiento sin saldo del banco')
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
  // Sin tasa en el perfil ni tasa del día: no se pierde, queda por revisar con monto 0 (no cuenta hasta que lo escribas)
  const s = await makeStore({ profile: { userId: UID, currency: 'COP' }, accounts: [{ id: 'cop', name: 'Bancolombia', currency: 'COP', isPrimary: true }] })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const tx = s.get(r.body.id!)
  ok(r.status === 201 && r.body.status === 'pending' && /QAR/.test(r.body.message), `sin tasa QAR: por revisar, con mensaje claro (${r.body.message})`)
  ok(tx?.pending === true && tx?.amount === 0 && tx?.origAmount === 84.5 && tx?.origCurrency === 'QAR' && tx?.smsText === undefined, 'sin tasa: monto 0, guarda el monto original, no inventa montos')
  const broken = await ingest({ token: TOKEN, text: CARD.replace('84.50', '10.00') }, s, NOW, undefined, async () => {
    throw new Error('sin red')
  })
  ok(broken.body.status === 'pending' && s.get(broken.body.id!)?.amount === 0, 'la tasa del día falla: también por revisar')
}
{
  // Sin tasa en el perfil, con la tasa del día
  const s = await makeStore({ profile: { userId: UID, currency: 'COP' }, accounts: [{ id: 'cop', name: 'Bancolombia', currency: 'COP', isPrimary: true }] })
  let asked = ''
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW, undefined, async (from, to) => {
    asked = `${from}→${to}`
    return 1100
  })
  const tx = s.get(r.body.id!)
  ok(r.body.status === 'created' && asked === 'QAR→COP' && tx?.amount === 92950 && tx?.pending === undefined, `con la tasa del día: registrado directo (${asked}, ${tx?.amount})`)
  ok(tx?.origAmount === 84.5 && tx?.origCurrency === 'QAR' && tx?.reviewed === undefined, 'tasa del día: guarda el monto original y queda para revisar en "Llegó del banco"')
}
{
  // makeFxLookup: tabla de open.er-api.com (base USD) → cruce; sin red → null
  const { makeFxLookup } = await import('../supabase/functions/_shared/ingest')
  let calls = 0
  const fakeFetch = (async () => {
    calls++
    return new Response(JSON.stringify({ result: 'success', rates: { USD: 1, QAR: 3.64, COP: 4004 } }))
  }) as unknown as typeof fetch
  const fx = makeFxLookup(fakeFetch)
  const r1 = await fx('QAR', 'COP')
  const r2 = await fx('USD', 'QAR')
  ok(r1 !== null && Math.abs(r1 - 1100) < 1e-9 && r2 === 3.64 && calls === 1, `tasa del día: cruce por USD y una sola descarga (${r1}, ${r2}, ${calls})`)
  ok((await fx('XXX', 'QAR')) === null, 'moneda desconocida: null')
  const down = makeFxLookup((async () => {
    throw new Error('offline')
  }) as unknown as typeof fetch)
  ok((await down('USD', 'QAR')) === null, 'sin red: null (no lanza)')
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

// --- Carga en bloque ("Cargar SMS del mes") ---
{
  // Inicio del periodo igual que en la app
  const cases: [number | undefined, string][] = [
    [25, '2026-12-02'],
    [25, '2026-11-25'],
    [25, '2026-11-24'],
    [31, '2026-03-01'],
    [31, '2026-02-28'],
    [undefined, '2026-12-02'],
    [25, '2026-01-10'],
  ]
  for (const [p, d] of cases) ok(periodStart(p, d) === payPeriod(p, d).start, `periodStart(${p}, ${d}) = ${periodStart(p, d)} (app: ${payPeriod(p, d).start})`)
}
{
  const OLD = CARD.replace('30-Nov-26', '20-Nov-26').replace('84.50', '12.00')
  const profile = {
    userId: UID,
    currency: 'QAR',
    payday: 25,
    smsCapture: { enabled: true, ownerNames: ['Willintong Ramirez Rodriguez'], accounts: { '2693': 'cur', SAV1: 'cur', '3001': 'cur', '3101': 'cur' }, ownRoutes: { 'savings>current': 'gastar' } },
  }
  const s = await makeStore({ profile })
  const r = await ingestBatch({ token: TOKEN, messages: [CARD, SALARY, CREDIT, OLD, OWN, '', 42], today: '2026-12-02' }, s, NOW)
  ok(r.body.created === 3 && r.body.since === '2026-11-25', `bloque: 3 cargados desde el 25 (${JSON.stringify(r.body)})`)
  ok(r.body.skipped === 2, `bloque: se salta el de antes del pago y el de tus cuentas (${r.body.skipped})`)
  ok(r.status === 201 && r.body.message.startsWith('📥 Desde el 25 de nov: 3 movimientos cargados'), `bloque: mensaje (${r.body.message})`)
  const again = await ingestBatch({ token: TOKEN, messages: [CARD, SALARY, CREDIT], today: '2026-12-02' }, s, NOW)
  ok(again.body.created === 0 && again.body.duplicate === 3 && again.body.status === 'ignored', `bloque repetido: 3 ya estaban (${again.body.message})`)
}
{
  // Ya anotado a mano: queda por revisar como posible repetido (y el segundo SMS igual no reusa el mismo)
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s.docs.set(`${UID}|transaction|m1`, { data: { userId: UID, type: 'gasto', amount: 84.5, accountId: 'cash', date: '2026-11-29', note: 'Mercado' }, deleted: false })
  const CARD2 = CARD.replace('at 20:25', 'at 21:40')
  const r = await ingestBatch({ token: TOKEN, messages: [CARD, CARD2], today: '2026-12-02' }, s, NOW)
  ok(r.body.pending === 1 && r.body.created === 1, `a mano: uno por revisar y el otro cargado (${JSON.stringify(r.body)})`)
  const dups = [...s.docs.values()].filter((d) => d.data.dupOf === 'm1')
  ok(dups.length === 1 && dups[0].data.pending === true, 'a mano: el repetido apunta al anotado y no cuenta')
}
{
  // SMS sin fecha en el texto: usa la del mensaje; sin ninguna, se salta
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  let aiCalls = 0
  const ai = async () => {
    aiCalls++
    return { type: 'gasto' as const, amountText: '30.00', currency: 'QAR', merchantText: 'Tienda', refText: '' }
  }
  const r = await ingestBatch(
    { token: TOKEN, messages: [{ text: 'Compra QAR 30.00 en Tienda', date: '2026-11-28T10:00:00+03:00' }, 'Compra QAR 31.00 en Tienda'], today: '2026-12-02' },
    s,
    NOW,
    ai,
  )
  const t = [...s.docs.values()].find((d) => d.data.source === 'sms')?.data
  ok(r.body.pending === 1 && r.body.skipped === 1 && t?.date === '2026-11-28', `sin fecha: usa la del mensaje, sin ninguna se salta (${JSON.stringify(r.body)})`)
  ok(aiCalls === 2, `sin fecha: IA llamada ${aiCalls}`)
}
{
  const s = await makeStore()
  const bad = await ingestBatch({ token: TOKEN, messages: 'hola' }, s, NOW)
  ok(bad.status === 400, 'bloque: sin lista → 400')
  const none = await ingestBatch({ token: null, messages: [] }, s, NOW)
  ok(none.status === 401, 'bloque: sin código → 401')
}

// --- Publicidad del banco y fechas futuras (pasó: promo de iPay quedó como gasto de 450.000) ---
{
  const PROMO_SMS =
    'QAR 450,000 up for grabs! Make a transfer with iPay today and get entered into our cash prize draws. Also enjoy 0 fees on transfers of QAR 1,000+. Offer ends 12 Jan 2027. T&Cs apply.'
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  let aiCalls = 0
  const ai = async () => {
    aiCalls++
    return { type: 'gasto' as const, amountText: '450,000', currency: 'QAR', merchantText: 'transfer', refText: '' }
  }
  const r = await ingest({ token: TOKEN, text: PROMO_SMS }, s, NOW, ai)
  ok(r.body.status === 'ignored' && aiCalls === 0, `promo: ignorada sin IA (${r.body.message})`)
  const b = await ingestBatch({ token: TOKEN, messages: [PROMO_SMS, CARD], today: '2026-12-02' }, s, NOW, ai)
  ok(b.body.created === 1 && b.body.pending === 0, `promo en bloque: solo entra la compra (${b.body.message})`)
  // Formato desconocido con fecha del futuro: no se registra
  const fut = await ingest({ token: TOKEN, text: 'Compra QAR 30.00 en Tienda el 12-Mar-27' }, s, NOW, async () => ({ type: 'gasto' as const, amountText: '30.00', currency: 'QAR', merchantText: 'Tienda', refText: '' }))
  ok(fut.body.status === 'ignored', `fecha futura: ignorado (${fut.body.message})`)
  // Las compras normales de CBQ siguen entrando
  ok((await ingest({ token: TOKEN, text: SALARY }, s, NOW)).body.status === 'created', 'salario: sigue entrando')
}

// --- Cheques en bloque: el SMS no trae fecha → la del mensaje (como manda el atajo con "Fechas") ---
{
  const CHEQUE = 'Cheque number 1000002\nfor QAR 7,072.00\nhas been debited\nfrom your account xxx40113001 to MAIN BRANCH.\nBalance QAR 5,899.43\nIf Suspicious call 44495095'
  const CHEQUE2 = CHEQUE.replace('1000002', '1000001').replace('7,072.00', '4,250.00').replace('5,899.43', '1,649.43')
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  const r = await ingestBatch(
    { token: TOKEN, messages: [{ text: CHEQUE, date: '2026-12-01' }, { text: CHEQUE2, date: '2026-12-01' }, { text: CARD, date: '2026-11-30' }], today: '2026-12-02' },
    s,
    NOW,
  )
  const cheques = [...s.docs.values()].map((d) => d.data).filter((d) => String(d.note).startsWith('Cheque'))
  ok(r.body.created === 3 && cheques.length === 2 && cheques.every((c) => c.date === '2026-12-01'), `cheques con la fecha del mensaje (${r.body.message})`)
  // Un cheque viejo (mensaje de antes del día de pago) se salta
  const old = await ingestBatch({ token: TOKEN, messages: [{ text: CHEQUE.replace('1000002', '999'), date: '2026-11-10' }], today: '2026-12-02' }, s, NOW)
  ok(old.body.created === 0 && old.body.skipped === 1, 'cheque de antes del pago: se salta')
}

// --- Deshacer y volver a cargar ---
{
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  const first = await ingestBatch({ token: TOKEN, messages: [CARD, CREDIT], today: '2026-12-02' }, s, NOW)
  ok(first.body.created === 2, 'carga inicial: 2')
  // La app deshace la carga (undone: true) y además el usuario había borrado otro SMS
  for (const d of s.docs.values()) if (d.data.source === 'sms') d.data = { ...d.data, undone: true }
  const del = await ingestBatch({ token: TOKEN, messages: [SALARY], today: '2026-12-02' }, s, NOW)
  const salId = [...s.docs.entries()].find(([, d]) => d.data.categoryId === 'salario')![0]
  s.docs.get(salId)!.deleted = true
  const again = await ingestBatch({ token: TOKEN, messages: [CARD, CREDIT, SALARY], today: '2026-12-02' }, s, NOW)
  ok(del.body.created === 1 && again.body.created === 2 && again.body.duplicate === 1, `recarga: revive los deshechos, el borrado no (${again.body.message})`)
  ok([...s.docs.values()].filter((d) => d.data.source === 'sms' && !d.deleted).every((d) => !d.data.undone), 'recarga: ya no quedan deshechos')
}
{
  // El salario ya registrado por otro SMS (transferencia a tu nombre) no se suma dos veces
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  s.docs.set(`${UID}|transaction|sms_viejo`, {
    data: { userId: UID, type: 'ingreso', amount: 14500, accountId: 'cur', date: '2026-11-25', note: 'Transferencia a Willintong', source: 'sms', categoryId: 'salario' },
    deleted: false,
  })
  const r = await ingestBatch({ token: TOKEN, messages: [SALARY], today: '2026-12-02' }, s, NOW)
  ok(r.body.pending === 1 && r.body.created === 0, `salario ya registrado por otro SMS: queda ¿Repetido? (${r.body.message})`)
}
{
  // SMS en vivo: si ya lo anotaste a mano, queda ¿Repetido? (antes solo pasaba en la carga en bloque)
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s.docs.set(`${UID}|transaction|m1`, { data: { userId: UID, type: 'gasto', amount: 84.5, accountId: 'cash', date: '2026-11-30', note: 'Mercado' }, deleted: false })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const t = s.get(String(r.body.id))
  ok(r.body.status === 'pending' && t?.dupOf === 'm1' && /a mano/.test(r.body.message), `en vivo: igual a uno anotado a mano → por revisar (${r.body.message})`)
}
{
  // Abono a deuda anotado a mano + el SMS del débito del banco: es el mismo movimiento → ¿Repetido?, no se resta dos veces
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s.docs.set(`${UID}|transaction|pd1`, { data: { userId: UID, type: 'pago_deuda', debtId: 'd1', amount: 84.5, accountId: 'cur', date: '2026-11-30', note: 'Cuota' }, deleted: false })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const t = s.get(String(r.body.id))
  ok(r.body.status === 'pending' && t?.dupOf === 'pd1', `en vivo: igual a un abono a deuda anotado a mano → por revisar (${r.body.message})`)
}
{
  // Un abono a deuda que llegó por SMS no sirve de gemelo (dos SMS de gasto distintos son dos movimientos)
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s.docs.set(`${UID}|transaction|pd2`, { data: { userId: UID, type: 'pago_deuda', debtId: 'd1', amount: 84.5, accountId: 'cur', date: '2026-11-30', source: 'sms' }, deleted: false })
  const r = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(r.body.status === 'created', `abono que vino por SMS: no es gemelo (${r.body.status})`)
}
{
  // Dos compras iguales por SMS (mismo monto y día, SMS distintos) son dos compras: no es repetido
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  const a1 = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  const a2 = await ingest({ token: TOKEN, text: CARD.replace('at 20:25', 'at 21:40').replace('13,044.68', '12,960.18') }, s, NOW)
  ok(a1.body.status === 'created' && a2.body.status === 'created', `dos compras iguales por SMS: las dos cuentan (${a1.body.status}, ${a2.body.status})`)
  const b = await ingestBatch({ token: TOKEN, messages: [CARD.replace('at 20:25', 'at 22:10')], today: '2026-12-02' }, s, NOW)
  ok(b.body.created === 1 && b.body.pending === 0, `en bloque tampoco: otra compra igual por SMS entra normal (${b.body.message})`)
}
{
  // Salario que llega por dos SMS en la MISMA carga (transferencia de 14.500 + nómina): uno queda ¿Repetido?
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  const IN = CREDIT.replace('QAR 75.00', 'QAR 14,500.00').replace('29-Nov-26', '25-Nov-26')
  const r = await ingestBatch({ token: TOKEN, messages: [IN, SALARY], today: '2026-12-02' }, s, NOW)
  ok(r.body.created === 1 && r.body.pending === 1, `mismo bloque: uno cargado y el otro ¿Repetido? (${r.body.message})`)
  const live = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  await ingest({ token: TOKEN, text: IN }, live, NOW)
  const sal = await ingest({ token: TOKEN, text: SALARY }, live, NOW)
  ok(sal.body.status === 'pending' && /otro SMS/.test(sal.body.message), `en vivo: la nómina después de la transferencia igual → ¿Repetido? (${sal.body.message})`)
}

{
  // Dos SMS del mismo salario a la vez (ninguno ve al otro antes de guardarse): solo uno cuenta
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true } } })
  const IN = CREDIT.replace('QAR 75.00', 'QAR 14,500.00').replace('29-Nov-26', '25-Nov-26')
  const [x, y] = await Promise.all([ingest({ token: TOKEN, text: IN }, s, NOW), ingest({ token: TOKEN, text: SALARY }, s, NOW)])
  const sts = [x.body.status, y.body.status].sort().join(',')
  const counted = [x, y].filter((r) => !s.get(String(r.body.id))?.pending).length
  ok(counted === 1 && sts === 'created,pending', `a la vez: uno cuenta y el otro ¿Repetido? (${sts})`)
}
{
  // Un anotado a mano que ya tiene su SMS repetido no esconde una segunda compra igual
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s.docs.set(`${UID}|transaction|m1`, { data: { userId: UID, type: 'gasto', amount: 84.5, accountId: 'cash', date: '2026-11-30', note: 'Mercado' }, deleted: false })
  const a1 = await ingest({ token: TOKEN, text: CARD }, s, NOW)
  ok(a1.body.status === 'pending', 'primer SMS: ¿Repetido? del anotado a mano')
  const a2 = await ingest({ token: TOKEN, text: CARD.replace('at 20:25', 'at 21:40').replace('13,044.68', '12,960.18') }, s, NOW)
  ok(a2.body.status === 'created', `segunda compra igual (el primero aún sin revisar): entra normal (${a2.body.status})`)
  // Y si el usuario ya descartó el repetido (marca smsMatched en el anotado a mano), tampoco
  const s2 = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, accounts: { '2693': 'cur' } } } })
  s2.docs.set(`${UID}|transaction|m1`, { data: { userId: UID, type: 'gasto', amount: 84.5, accountId: 'cash', date: '2026-11-30', note: 'Mercado', smsMatched: true }, deleted: false })
  const b1 = await ingest({ token: TOKEN, text: CARD }, s2, NOW)
  ok(b1.body.status === 'created', `ya emparejado y descartado: la compra nueva entra normal (${b1.body.status})`)
}
{
  // Deshacer una carga y volver a cargar: los saldos del banco (puntos de control) también vuelven
  const s = await makeStore({ profile: { userId: UID, currency: 'QAR', payday: 25, smsCapture: { enabled: true, ownerNames: ['Willintong Ramirez Rodriguez'], accounts: { '3101': 'cur', '3001': 'cur' } } } })
  const r1 = await ingestBatch({ token: TOKEN, messages: [OWN], today: '2026-12-02' }, s, NOW)
  const cpId = [...s.docs.entries()].find(([, d]) => d.data.checkpoint)?.[0]
  ok(!!cpId, `carga: guarda el punto de control (${r1.body.message})`)
  s.docs.get(cpId!)!.data.undone = true
  await ingestBatch({ token: TOKEN, messages: [OWN], today: '2026-12-02' }, s, NOW)
  ok(s.docs.get(cpId!)!.data.undone !== true, 'al volver a cargar, el punto de control revive')
}
// --- Bolsillos: el SMS pasa la plata de la cuenta al bolsillo (y lo crea si no existe) ---
{
  const ps = (t: string, ty: 'gasto' | 'ingreso' = 'gasto') => JSON.stringify(pocketSms(t, ty))
  ok(ps('Guardaste $50.000 en tu bolsillo VIAJE el 01/12') === '{"dir":"in","name":"Viaje","named":true}', `nombre en mayúsculas → Viaje (${ps('Guardaste $50.000 en tu bolsillo VIAJE el 01/12')})`)
  ok(ps('Moviste $20.000 a tu colchón.') === '{"dir":"in","name":"Colchón","named":false}', `sin nombre: la palabra (${ps('Moviste $20.000 a tu colchón.')})`)
  ok(ps('Sacaste $10.000 de tu bolsillo "Carro nuevo"') === '{"dir":"out","name":"Carro nuevo","named":true}', `sacaste + nombre entre comillas → sale (${ps('Sacaste $10.000 de tu bolsillo "Carro nuevo"')})`)
  ok(ps('Recibiste $10.000 desde tu alcancía', 'ingreso').includes('"dir":"out"'), 'ingreso desde la alcancía → sale del bolsillo')
  ok(pocketSms('Compra por $45.000 en EXITO', 'gasto') === null, 'una compra normal no es de bolsillo')

  const prof = { userId: UID, currency: 'COP', smsCapture: { enabled: true } }
  const accs = [{ id: 'ban', userId: UID, name: 'Bancolombia', type: 'banco', currency: 'COP', isPrimary: true, archived: false }]
  const s = await makeStore({ profile: prof, accounts: accs })
  const r1 = await ingest({ token: TOKEN, text: 'Bancolombia: Guardaste $50.000 en tu bolsillo VIAJE el 01/12/2026.' }, s, NOW, async () => 'none')
  const t1 = s.get(r1.body.id!)
  const pk = s.docs.get(`${UID}|account|pocket_ban_viaje`)?.data
  ok(r1.body.status === 'created' && /al bolsillo Viaje/.test(r1.body.message) && /nuevo/.test(r1.body.message), `entra aunque la IA diga "no es movimiento"; avisa que creó el bolsillo (${r1.body.message})`)
  ok(!!pk && pk.pocket === true && pk.parentId === 'ban' && pk.name === 'Viaje' && pk.currency === 'COP' && pk.initialBalance === 0, `crea el bolsillo Viaje dentro de Bancolombia (${JSON.stringify(pk)})`)
  ok(t1?.type === 'transferencia' && t1.accountId === 'ban' && t1.toAccountId === 'pocket_ban_viaje' && t1.amount === 50000 && t1.toAmount === 50000 && !t1.pending && !t1.categoryId, `transferencia cuenta → bolsillo, sin revisar (${JSON.stringify(t1)})`)

  const r2 = await ingest({ token: TOKEN, text: 'Bancolombia: Guardaste $20.000 en tu bolsillo Viaje el 02/12/2026.' }, s, NOW, async () => 'none')
  ok(s.get(r2.body.id!)?.toAccountId === 'pocket_ban_viaje' && [...s.docs.keys()].filter((k) => k.includes('|account|')).length === 2, 'el segundo SMS usa el mismo bolsillo (no crea otro)')
  const r3 = await ingest({ token: TOKEN, text: 'Bancolombia: Sacaste $10.000 de tu bolsillo Viaje el 03/12/2026.' }, s, NOW, async () => 'none')
  const t3 = s.get(r3.body.id!)
  ok(t3?.accountId === 'pocket_ban_viaje' && t3.toAccountId === 'ban' && t3.amount === 10000 && /del bolsillo Viaje/.test(r3.body.message), `sacar: bolsillo → cuenta (${r3.body.message})`)

  // Bolsillo ya creado con otro nombre y el SMS no dice cuál: usa el único que hay
  const s2 = await makeStore({ profile: prof, accounts: [...accs, { id: 'em', userId: UID, name: 'Emergencias', type: 'ahorro', currency: 'COP', pocket: true, parentId: 'ban', archived: false }] })
  const r4 = await ingest({ token: TOKEN, text: 'Moviste $5.000 a tu bolsillo el 04/12/2026' }, s2, NOW)
  ok(s2.get(r4.body.id!)?.toAccountId === 'em' && [...s2.docs.keys()].filter((k) => k.includes('|account|')).length === 2, `sin nombre y un solo bolsillo: va a ese (${r4.body.message})`)
}
// --- Plata entre tus cuentas del banco: la primera vez pregunta a dónde fue, después lo hace solo ---
{
  const SAVER = 'Current Acc xxx99993001 debited with QAR 10.00\nfor Transfer\nref ANA PEREZ GOMEZ at 15:36, 04-Dec-26\nCurrent Acc Bal: QAR 1,363.43,\nRegular Saver Acc Bal: QAR 2,010.50'
  const SAVER2 = SAVER.replace('10.00', '20.00').replace('15:36', '16:10')
  const BACK = 'Current Acc xxx99993001 credited with QAR 5.00\nfor Transfer Credit\nref ANA PEREZ GOMEZ at 17:00, 04-Dec-26\nCurrent Acc Bal: QAR 1,368.43,\nRegular Saver Acc Bal: QAR 2,005.50'
  const NOMINA = 'Saving Acc xxx99993101 debited with QAR 500.00\nfor Transfer\nref ANA PEREZ GOMEZ at 09:00, 04-Dec-26\nSaving Acc Bal: QAR 0.00,\nCurrent Acc Bal: QAR 1,873.43'
  const accs = [
    { id: 'cbq', userId: UID, name: 'Commercial Bank', type: 'banco', currency: 'QAR', isPrimary: true, archived: false },
    { id: 'aho', userId: UID, name: 'Ahorros', type: 'ahorro', currency: 'QAR', isPrimary: false, archived: false, pocket: true, parentId: 'cbq' },
  ]
  // Sin nombre del titular guardado: igual se sabe que es entre tus cuentas (trae el saldo de otra cuenta tuya)
  const prof = (ownRoutes?: Record<string, string>) => ({ userId: UID, currency: 'QAR', smsCapture: { enabled: true, accounts: { '3001': 'cbq', '3101': 'cbq' }, ownRoutes } })
  const txsOf = (st: Awaited<ReturnType<typeof makeStore>>) => [...st.docs.entries()].filter(([k]) => k.includes('|transaction|')).map(([, d]) => d.data)

  const s = await makeStore({ profile: prof(), accounts: accs })
  const r = await ingest({ token: TOKEN, text: SAVER }, s, NOW)
  const ask = s.get(r.body.id!)
  ok(r.body.status === 'pending' && r.body.message === '📩 ¿A dónde fue? QAR 10.00 · Current → Regular Saver. Elígelo en Racha', `primera vez: pregunta (${r.body.message})`)
  ok(ask?.pending === true && ask.type === 'transferencia' && ask.accountId === 'cbq' && !ask.toAccountId && JSON.stringify(ask.ownRoute) === '{"from":"current","to":"saver"}', `por revisar con la ruta (${JSON.stringify(ask)})`)
  ok(!txsOf(s).some((t) => t.type === 'gasto'), 'no es gasto aunque no esté tu nombre')
  const cp = txsOf(s).find((t) => t.checkpoint)
  ok(JSON.stringify(cp?.bankBalances) === '{"current":1363.43}', `el saldo de Regular Saver no pisa el de Savings (${JSON.stringify(cp?.bankBalances)})`)

  // Ya aprendió: Current → Regular Saver = bolsillo Ahorros
  const s2 = await makeStore({ profile: prof({ 'current>saver': 'aho' }), accounts: accs })
  const r2 = await ingest({ token: TOKEN, text: SAVER2 }, s2, NOW)
  const mv = s2.get(r2.body.id!)
  ok(r2.body.status === 'created' && r2.body.message === '🔁 QAR 20.00 al bolsillo Ahorros', `aprendido: lo hace solo (${r2.body.message})`)
  ok(mv?.type === 'transferencia' && mv.accountId === 'cbq' && mv.toAccountId === 'aho' && mv.amount === 20 && !mv.pending, `Commercial Bank → Ahorros (${JSON.stringify(mv)})`)
  const r3 = await ingest({ token: TOKEN, text: BACK }, s2, NOW)
  const back = s2.get(r3.body.id!)
  ok(back?.accountId === 'aho' && back.toAccountId === 'cbq' && back.amount === 5 && /del bolsillo Ahorros a Commercial Bank/.test(r3.body.message), `al revés: sale del bolsillo sin preguntar (${r3.body.message})`)
  const again = await ingest({ token: TOKEN, text: SAVER2 }, s2, NOW + 1000)
  ok(again.body.status === 'duplicate' && txsOf(s2).filter((t) => t.type === 'transferencia').length === 2, 'mismo SMS otra vez: no se mueve dos veces')

  // Savings → Current (la nómina) aprendida como "sigue para gastar": solo el saldo
  const s3 = await makeStore({ profile: prof({ 'savings>current': 'gastar' }), accounts: accs })
  const r4 = await ingest({ token: TOKEN, text: NOMINA }, s3, NOW)
  ok(r4.body.status === 'ignored' && !txsOf(s3).some((t) => t.type === 'transferencia'), `nómina a Current: no mueve nada (${r4.body.message})`)
  // Bolsillo aprendido que ya no existe: vuelve a preguntar
  const s4 = await makeStore({ profile: prof({ 'current>saver': 'borrado' }), accounts: accs })
  ok((await ingest({ token: TOKEN, text: SAVER }, s4, NOW)).body.status === 'pending', 'bolsillo borrado: vuelve a preguntar')
  // Transferencia a otra persona (un solo saldo): sigue siendo gasto
  const s5 = await makeStore({ profile: prof(), accounts: accs })
  const other = await ingest({ token: TOKEN, text: SAVER.replace(',\nRegular Saver Acc Bal: QAR 2,010.50', '').replace('ANA PEREZ GOMEZ', 'JUAN LOPEZ') }, s5, NOW)
  ok(s5.get(other.body.id!)?.type === 'gasto', 'a otra persona: gasto')
}

console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exit(1)
