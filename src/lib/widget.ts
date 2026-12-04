import { useEffect, useMemo } from 'react'
import { Preferences } from '@capacitor/preferences'
import { useData } from './data'
import { categoryBudgets, monthBalance, payPeriod } from './finance'
import { dropForeignSmsToken, isNativeIOS } from './smsCapture'
import { todayStr } from './format'
import { db, type WidgetData } from './db'
import { stable } from './merge'

/**
 * Widget de iOS. Con Apple ID gratis el widget no puede leer los datos de la app (Sideloadly no da el App Group),
 * así que los lee de la nube: la app guarda en el perfil los números ya calculados (`widgetData`) y el widget los
 * pide a la función `widget` con un código. Del código solo se guarda el sha256 (`widgetCodeHash`).
 */

/** Números del widget para hoy (null en lo que no aplica, p. ej. sin ingreso definido) */
export function useWidgetData(): WidgetData | undefined {
  const { profile, debts, txs, spendTxs, toMain, convert, streak, main } = useData()
  const today = todayStr()
  return useMemo(() => {
    if (!profile) return undefined
    const b = monthBalance({ profile, debts, txs: spendTxs, toMain, convert, today })
    const r2 = (n: number) => Math.round(n * 100) / 100
    return {
      remaining: b ? r2(b.remaining) : null,
      todayLimit: b ? b.todayLimit : null,
      spentToday: b ? r2(b.spentToday) : null,
      duePending: b ? r2(b.duePending) : null,
      budget: b ? Math.round(b.budget) : null,
      totalOut: b ? Math.round(b.totalOut) : null,
      streak: streak.current,
      currency: main,
      day: today,
      budgets: categoryBudgets(profile.fixedExpenses, txs, toMain, payPeriod(profile.payday, today)).map(({ item, spent }) => ({
        name: item.name,
        spent: r2(spent),
        limit: r2(item.amount),
      })),
    }
  }, [profile, debts, txs, spendTxs, toMain, convert, streak, main, today])
}

/** Sube los números al perfil cuando cambian (solo si hay un código de widget creado) */
export function WidgetSync() {
  const { profile, userId } = useData()
  const data = useWidgetData()
  const hasCode = !!profile?.widgetCodeHash
  const json = data ? stable(data) : undefined
  const saved = profile?.widgetData ? stable(profile.widgetData) : undefined
  const streakDays = data?.streak

  // El código de SMS del iPhone es de otra cuenta: se borra (los SMS no deben llegarle a una cuenta cerrada)
  useEffect(() => {
    if (userId) void dropForeignSmsToken(userId)
  }, [userId])

  // La pantalla de bloqueo nativa (AppDelegate.swift) muestra tu racha: se la dejamos en UserDefaults
  useEffect(() => {
    if (!isNativeIOS || streakDays === undefined) return
    void Preferences.set({ key: 'racha.streak', value: String(streakDays) })
  }, [streakDays])

  useEffect(() => {
    if (!hasCode || !data || !userId || json === saved) return
    const t = setTimeout(() => void db.profiles.update(userId, { widgetData: data }), 1500)
    return () => clearTimeout(t)
    // `data` va con `json`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasCode, userId, json, saved])
  return null
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function makeWidgetCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length])
  return `RCH-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`
}

const LAST_CODE = 'racha.widgetCode'

/** Crea (o cambia) el código: el anterior deja de servir. Lo recuerda en este teléfono para mostrarlo otra vez. */
export async function newWidgetCode(userId: string, data: WidgetData | undefined) {
  const code = makeWidgetCode()
  await db.profiles.update(userId, { widgetCodeHash: await sha256(code), ...(data ? { widgetData: data } : {}) })
  try {
    localStorage.setItem(LAST_CODE, code)
  } catch {
    /* sin almacenamiento: solo se ve ahora */
  }
  return code
}

/** El código creado en este teléfono, si sigue siendo el vigente */
export async function savedWidgetCode(hash: string | undefined) {
  if (!hash) return undefined
  let code: string | null = null
  try {
    code = localStorage.getItem(LAST_CODE)
  } catch {
    return undefined
  }
  return code && (await sha256(code)) === hash ? code : undefined
}

/** Bloqueo con Face ID (lo aplica AppDelegate.swift leyendo "racha.faceLock") */
export async function getFaceLock() {
  if (!isNativeIOS) return false
  const { value } = await Preferences.get({ key: 'racha.faceLock' })
  return value === '1'
}

export async function setFaceLock(on: boolean) {
  await Preferences.set({ key: 'racha.faceLock', value: on ? '1' : '0' })
}
