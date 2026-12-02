/**
 * Edge Function `widget` (Deno): le da al widget de iOS los números que muestra, sin sesión de Supabase.
 *
 *   POST /functions/v1/widget
 *   x-widget-code: RCH-XXXX-XXXX-XXXX      ← código que la app genera en Perfil → Widget
 *
 * El perfil guarda solo sha256(código) en `widgetCodeHash` y los números ya calculados en `widgetData`
 * (src/lib/widget.ts). El código solo sirve para leer esos números: nada de movimientos ni de la cuenta.
 * Se despliega con verify_jwt = false (ver supabase/config.toml). Lee con service_role.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Normaliza lo que pegó la persona: mayúsculas, sin espacios */
export const normalizeCode = (raw: string) => raw.trim().toUpperCase().replace(/\s+/g, '')
const CODE = /^RCH-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/

Deno.serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') return json(405, { error: 'method' })
  const code = normalizeCode(req.headers.get('x-widget-code') ?? '')
  if (!CODE.test(code)) return json(400, { error: 'code' })
  const hash = await sha256(code)
  const { data, error } = await db
    .from('user_docs')
    .select('data,updated_at')
    .eq('kind', 'profile')
    .eq('deleted', false)
    .eq('data->>widgetCodeHash', hash)
    .limit(1)
    .maybeSingle()
  if (error) return json(500, { error: 'server' })
  if (!data) return json(404, { error: 'unknown' })
  const doc = data.data as Record<string, unknown>
  return json(200, { data: doc.widgetData ?? null, updatedAt: data.updated_at })
})
