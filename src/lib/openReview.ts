import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Preferences } from '@capacitor/preferences'
import { isNativeIOS } from './smsCapture'

/**
 * Tocar la notificación "SMS por revisar" (app nativa de iOS) abre la revisión en Inicio.
 * AppDelegate.swift deja la marca "CapacitorStorage.racha.openReview" en UserDefaults al tocarla; aquí la
 * leemos al abrir / volver a la app, vamos a Inicio y avisamos a CloseDayCard para que abra la hoja.
 */
const KEY = 'racha.openReview'
const EVENT = 'racha:open-review'
let wanted = false

/** CloseDayCard: ¿hay que abrir la revisión? (consume la marca) */
export function takeOpenReview() {
  const w = wanted
  wanted = false
  return w
}

/** Abre la revisión de SMS (la hoja de CloseDayCard, en Inicio) desde otro lugar de la app */
export function openReview() {
  wanted = true
  window.dispatchEvent(new Event(EVENT))
}

export function onOpenReview(fn: () => void) {
  const h = () => {
    wanted = false
    fn()
  }
  window.addEventListener(EVENT, h)
  return () => window.removeEventListener(EVENT, h)
}

/** Se monta una vez dentro del router */
export function OpenReviewFromNotification() {
  const navigate = useNavigate()
  useEffect(() => {
    if (!isNativeIOS) return
    const check = async () => {
      const { value } = await Preferences.get({ key: KEY })
      if (!value) return
      await Preferences.remove({ key: KEY })
      wanted = true
      navigate('/')
      window.dispatchEvent(new Event(EVENT))
    }
    void check()
    // Al tocar la notificación con la app cerrada, la marca puede llegar un instante después de cargar
    const late = setTimeout(check, 1500)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(late)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [navigate])
  return null
}
