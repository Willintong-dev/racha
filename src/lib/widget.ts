import { useEffect, useMemo } from 'react'
import { Preferences } from '@capacitor/preferences'
import { useData } from './data'
import { monthBalance } from './finance'
import { isNativeIOS } from './smsCapture'
import { todayStr } from './format'

/**
 * App de iOS: deja en "racha.widget" (UserDefaults, vía Preferences) lo que muestra el widget. AppDelegate.swift lo
 * copia al App Group cuando la app pasa a segundo plano y le pide al widget que se actualice.
 */
export function WidgetSync() {
  const { profile, debts, txs, toMain, convert, streak, main } = useData()
  const today = todayStr()
  const json = useMemo(() => {
    if (!profile) return undefined
    const b = monthBalance({ profile, debts, txs, toMain, convert, today })
    return JSON.stringify({
      remaining: b ? Math.round(b.remaining * 100) / 100 : null,
      todayLimit: b ? b.todayLimit : null,
      duePending: b ? b.duePending : null,
      // Barras: lo que salió del mes frente a lo que había para gastar, y lo gastado hoy frente al límite
      budget: b ? Math.round(b.budget) : null,
      totalOut: b ? Math.round(b.totalOut) : null,
      spentToday: b ? Math.round(b.spentToday * 100) / 100 : null,
      streak: streak.current,
      currency: main,
    })
  }, [profile, debts, txs, toMain, convert, streak, main, today])

  useEffect(() => {
    if (!isNativeIOS || !json) return
    const t = setTimeout(() => void Preferences.set({ key: 'racha.widget', value: json }), 800)
    return () => clearTimeout(t)
  }, [json])
  return null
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
