/**
 * Registro automático desde los SMS del banco: lo que la app necesita del servidor.
 * El SMS lo manda el atajo de iOS a la Edge Function `ingest-sms`; la app solo crea el código (token)
 * personal, muestra su estado y guarda la configuración en el perfil (actions.saveSmsSettings).
 */
import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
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
  await saveNativeSmsToken(null)
}

// ---------------------------------------------------------------------------
// App nativa de iOS: la acción de Atajos "Registrar SMS en Racha" (ios/App/App/RachaIntents.swift)
// lee el código y la dirección de UserDefaults. Capacitor Preferences los guarda ahí como
// "CapacitorStorage.sms.token" y "CapacitorStorage.sms.endpoint".
// ---------------------------------------------------------------------------

/** true = la app corre como app nativa de iOS (no en Safari ni como app web instalada) */
export const isNativeIOS = Capacitor.getPlatform() === 'ios'

/**
 * Guarda (o borra, con null) el código en el iPhone para la acción de Atajos, junto con la cuenta dueña
 * ("sms.user"): así, si entras con otra cuenta, el iPhone deja de mandarle SMS a la anterior. En la web no hace nada.
 */
export async function saveNativeSmsToken(token: string | null, userId?: string) {
  if (!isNativeIOS) return
  if (token) {
    await Preferences.set({ key: 'sms.token', value: token })
    await Preferences.set({ key: 'sms.endpoint', value: SMS_ENDPOINT })
    if (userId) await Preferences.set({ key: 'sms.user', value: userId })
  } else {
    await Preferences.remove({ key: 'sms.token' })
    await Preferences.remove({ key: 'sms.endpoint' })
    await Preferences.remove({ key: 'sms.user' })
  }
}

/** ¿Este iPhone tiene el código guardado y es de esta cuenta? */
export async function hasNativeSmsToken(userId: string) {
  if (!isNativeIOS) return false
  const { value } = await Preferences.get({ key: 'sms.token' })
  if (!value) return false
  const owner = await Preferences.get({ key: 'sms.user' })
  return owner.value === userId
}

/**
 * Si el código guardado en el iPhone es de otra cuenta (o de antes de que se guardara la cuenta dueña), se borra:
 * los SMS no deben seguir llegando a una cuenta que ya no está abierta. Hay que volver a tocar "Conectar este iPhone".
 */
export async function dropForeignSmsToken(userId: string) {
  if (!isNativeIOS) return
  const { value } = await Preferences.get({ key: 'sms.token' })
  if (!value) return
  const owner = await Preferences.get({ key: 'sms.user' })
  if (owner.value !== userId) await saveNativeSmsToken(null)
}

/** Crea un código nuevo y lo deja guardado en el iPhone (el anterior deja de funcionar). */
export async function connectThisIPhone(userId: string) {
  const token = await createSmsToken()
  await saveNativeSmsToken(token, userId)
}
