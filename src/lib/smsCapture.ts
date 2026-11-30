/**
 * Registro automático desde los SMS del banco: lo que la app necesita del servidor.
 * El SMS lo manda el atajo de iOS a la Edge Function `ingest-sms`; la app solo crea el código (token)
 * personal, muestra su estado y guarda la configuración en el perfil (actions.saveSmsSettings).
 */
import { supabase, supabaseUrl } from './supabase'

export { parseBankSms, type ParsedSms } from '../../supabase/functions/_shared/smsParser'

/** Dirección a la que el atajo manda cada SMS */
export const SMS_ENDPOINT = supabaseUrl ? `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/ingest-sms` : ''

/**
 * Enlace de iCloud del atajo "Racha SMS" (Atajos → compartir → Copiar enlace de iCloud).
 * Si no está configurado, la pantalla muestra cómo armarlo a mano.
 */
export const SHORTCUT_URL = (import.meta.env.VITE_SMS_SHORTCUT_URL as string | undefined) || ''

export interface SmsTokenStatus {
  createdAt: string
  lastUsedAt: string | null
}

function client() {
  if (!supabase) throw new Error('El registro desde SMS necesita la cuenta en la nube')
  return supabase
}

/** Estado del código del usuario (null = no tiene). Nunca devuelve el código: solo se ve al crearlo. */
export async function getSmsTokenStatus(): Promise<SmsTokenStatus | null> {
  const { data, error } = await client().from('sms_tokens').select('created_at,last_used_at').maybeSingle()
  if (error) throw new Error(error.message)
  return data ? { createdAt: data.created_at as string, lastUsedAt: (data.last_used_at as string | null) ?? null } : null
}

/** Crea un código nuevo (el anterior deja de funcionar) y lo devuelve en claro, una sola vez. */
export async function createSmsToken(): Promise<string> {
  const { data, error } = await client().rpc('create_sms_token')
  if (error) throw new Error(error.message)
  if (typeof data !== 'string' || !data.startsWith('rch_')) throw new Error('El servidor no devolvió un código')
  return data
}

/** Borra el código: el atajo deja de registrar SMS. */
export async function revokeSmsToken(): Promise<void> {
  const { error } = await client().rpc('revoke_sms_token')
  if (error) throw new Error(error.message)
}
