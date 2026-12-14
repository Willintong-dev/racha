import { useEffect, useState } from 'react'
import { Preferences } from '@capacitor/preferences'
import { isNativeIOS } from '../lib/smsCapture'
import { expiryLeft } from '../lib/signExpiry'

/**
 * App de iPhone instalada con Sideloadly y un Apple ID gratis: deja de abrir a los 7 días. AppDelegate.swift lee
 * la fecha de la firma (CapacitorStorage.racha.signExpires) y manda una notificación un día antes; aquí se recuerda
 * también en Inicio mientras falte menos de un día.
 */
export function SignExpiryBanner() {
  const [expires, setExpires] = useState<string | null>(null)
  useEffect(() => {
    if (!isNativeIOS) return
    void Preferences.get({ key: 'racha.signExpires' }).then((r) => setExpires(r.value))
  }, [])
  const left = expiryLeft(expires)
  if (left === null) return null
  const hours = Math.max(1, Math.round(left / 3_600_000))
  const when = new Date(expires!).toLocaleString('es', { weekday: 'long', hour: 'numeric', minute: '2-digit' })
  return (
    <div className="mt-4 flex items-center gap-3 rounded-3xl border border-warn/40 bg-warn/10 p-3 text-sm">
      <span className="text-2xl">⏳</span>
      <span className="min-w-0 flex-1">
        <b>Racha vence en {hours} h</b>
        <span className="block text-muted">Deja de abrir el {when}. Reinstálala con Sideloadly antes: tus datos están en la nube.</span>
      </span>
    </div>
  )
}
