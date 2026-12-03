/**
 * Edge Function `ingest-sms` (Deno): recibe un SMS del banco desde el atajo de iOS y lo registra.
 *
 *   POST /functions/v1/ingest-sms
 *   Authorization: Bearer rch_…          ← token personal (create_sms_token)
 *   Content-Type: application/json
 *   { "text": "Debit Card **2693 was used for QAR 84.50 at …" }
 *
 * Responde { status: 'created' | 'pending' | 'duplicate' | 'ignored' | 'error', message }. El atajo muestra `message`
 * como notificación solo cuando status = 'created' o 'error'.
 *
 * En bloque ("Cargar SMS del mes", ver ingestBatch): { "messages": ["…", …], "today": "YYYY-MM-DD" }
 * → { status, message, created, pending, duplicate, skipped, since }.
 *
 * No usa el JWT de Supabase (el atajo no tiene sesión): se despliega con verify_jwt = false
 * (ver supabase/config.toml) y se autentica con el token. Escribe con service_role.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { ingest, ingestBatch, makeFxLookup, MAX_BATCH, MAX_TEXT, RateLimited, type IngestStore } from '../_shared/ingest.ts'
import { makeSmsAi } from './ai.ts'

/** IA para SMS de bancos desconocidos (solo si está el secreto ANTHROPIC_API_KEY) */
const ai = makeSmsAi(Deno.env.get('ANTHROPIC_API_KEY'))

/** Tasa del día para SMS en otra moneda cuando el perfil no tiene esa tasa (open.er-api.com, 4 s máx.) */
const fx = makeFxLookup()

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const store: IngestStore = {
  async userForToken(hash) {
    const { data, error } = await db.rpc('sms_token_use', { p_hash: hash })
    if (error) {
      if (/sms_rate_limited/.test(error.message)) throw new RateLimited()
      throw new Error(error.message)
    }
    return (data as string | null) ?? null
  },
  async getDocs(userId, kind, since) {
    let q = db.from('user_docs').select('id,data').eq('user_id', userId).eq('kind', kind).eq('deleted', false)
    if (since) q = q.gte('data->>date', since)
    const { data, error } = await q
    if (error) throw new Error(error.message)
    return (data ?? []).map((r) => ({ ...(r.data as Record<string, unknown>), id: r.id }))
  },
  async insertDocIfAbsent(userId, kind, id, data) {
    const { data: rows, error } = await db
      .from('user_docs')
      .upsert({ user_id: userId, kind, id, data, deleted: false }, { onConflict: 'user_id,kind,id', ignoreDuplicates: true })
      .select('id')
    if (error) throw new Error(error.message)
    return (rows?.length ?? 0) > 0
  },
  async reviveUndone(userId, kind, id, data) {
    const { data: rows, error } = await db
      .from('user_docs')
      .update({ data })
      .eq('user_id', userId)
      .eq('kind', kind)
      .eq('id', id)
      .eq('deleted', false)
      .eq('data->>undone', 'true')
      .select('id')
    if (error) throw new Error(error.message)
    return (rows?.length ?? 0) > 0
  },
  async replaceDoc(userId, kind, id, data) {
    const { data: rows, error } = await db
      .from('user_docs')
      .update({ data })
      .eq('user_id', userId)
      .eq('kind', kind)
      .eq('id', id)
      .eq('deleted', false)
      .select('id')
    if (error) throw new Error(error.message)
    return (rows?.length ?? 0) > 0
  },
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { status: 'error', message: 'Usa POST' })
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1] ?? null

  const raw = await req.text()
  if (raw.length > MAX_TEXT * (MAX_BATCH + 1)) return json(413, { status: 'error', message: 'El mensaje es demasiado largo' })
  // JSON { text }, JSON { messages } (en bloque) o el SMS como texto plano
  let text: unknown = raw
  let batch: { messages: unknown; today?: unknown } | null = null
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      if ('messages' in parsed) batch = parsed as { messages: unknown; today?: unknown }
      else text = (parsed as { text?: unknown }).text
    }
  } catch {
    /* texto plano */
  }

  try {
    if (batch) {
      const b = await ingestBatch({ token, messages: batch.messages, today: batch.today }, store, Date.now(), ai, fx)
      return json(b.status, b.body)
    }
    if (typeof text === 'string' && text.length > MAX_TEXT * 2) return json(413, { status: 'error', message: 'El mensaje es demasiado largo' })
    const r = await ingest({ token, text }, store, Date.now(), ai, fx)
    return json(r.status, r.body)
  } catch (e) {
    console.error('[ingest-sms]', e)
    return json(500, { status: 'error', message: 'Racha no pudo registrar el SMS. Inténtalo más tarde.' })
  }
})
