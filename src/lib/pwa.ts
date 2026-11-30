/**
 * Service worker de la PWA: registro, búsqueda de versiones nuevas y actualización.
 * Lo usan la pantalla de carga (actualiza sola al abrir) y el aviso de versión nueva (durante el uso).
 * Vive aparte de App porque importa el módulo virtual de vite-plugin-pwa.
 */
import { registerSW } from 'virtual:pwa-register'

/** Durante el uso, cada cuánto preguntar si hay versión nueva (al abrir o volver a la app se pregunta siempre) */
const CHECK_EVERY_MS = 30 * 60 * 1000

let registration: ServiceWorkerRegistration | undefined
let swUrl = ''
let needRefresh = false
const listeners = new Set<(v: boolean) => void>()
let markRegistered: () => void = () => {}
const registered = new Promise<void>((r) => (markRegistered = r))

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)))
const within = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), Math.max(0, ms)))])

const updateSW = registerSW({
  onNeedRefresh() {
    needRefresh = true
    for (const fn of listeners) fn(true)
  },
  onRegisteredSW(url, reg) {
    swUrl = url
    registration = reg
    markRegistered()
    if (reg) setInterval(() => void pwa.checkForUpdate(15_000), CHECK_EVERY_MS)
  },
  onRegisterError() {
    markRegistered()
  },
})

export const pwa = {
  get needRefresh() {
    return needRefresh
  },

  subscribe(fn: (v: boolean) => void) {
    listeners.add(fn)
    return () => void listeners.delete(fn)
  },

  /**
   * Pregunta al servidor si hay una versión nueva y espera (como máximo `ms`) a que termine de bajarse.
   * true = hay una versión nueva lista para instalar. Nunca lanza.
   */
  async checkForUpdate(ms: number): Promise<boolean> {
    if (needRefresh) return true
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !navigator.onLine) return false
    const deadline = Date.now() + ms
    await Promise.race([registered, sleep(Math.min(1500, ms))])
    const reg = registration
    if (!reg || reg.installing) return needRefresh
    try {
      // Evita que una caché HTTP intermedia devuelva el sw.js viejo
      const res = await within(fetch(swUrl, { cache: 'no-store', headers: { 'cache-control': 'no-cache' } }), deadline - Date.now())
      if (res.status !== 200) return needRefresh
      await within(reg.update(), deadline - Date.now())
    } catch {
      return needRefresh
    }
    // Si encontró una versión nueva, se está bajando: esperamos a que quede lista
    // (TS cree que sigue en null por la revisión de arriba, pero update() puede haber empezado una instalación)
    const sw = reg.installing as ServiceWorker | null
    if (sw) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, deadline - Date.now())
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed' || sw.state === 'redundant') {
            clearTimeout(t)
            resolve()
          }
        })
      })
      await sleep(50)
    }
    return needRefresh || (!!reg.waiting && !!navigator.serviceWorker.controller)
  },

  /** Instala la versión nueva y recarga la app. */
  async applyUpdate() {
    const waiting = registration?.waiting
    if (waiting) {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
      // Por si el service worker no responde: recargar igual
      setTimeout(() => window.location.reload(), 4000)
      return
    }
    await updateSW(true)
  },
}
