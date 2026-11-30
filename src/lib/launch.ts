/**
 * Señal "ya terminó una vuelta de sincronización" para la pantalla de carga (LaunchScreen).
 * La emite SyncProvider; no depende de React ni de la nube, así que en modo local simplemente
 * se marca como lista enseguida.
 */
let lastDoneAt = 0
const waiters = new Set<() => void>()

export const launch = {
  /** Terminó una sincronización (bien, mal o sin conexión), o no hay nada que sincronizar */
  syncDone() {
    lastDoneAt = Date.now()
    for (const w of [...waiters]) w()
  },
  /**
   * Espera a que termine una sincronización que haya acabado DESPUÉS de `since`, como máximo `ms`.
   * Nunca falla: si se acaba el tiempo, simplemente sigue (la app nunca se queda pegada en "Cargando").
   */
  waitSync(since: number, ms: number): Promise<void> {
    if (lastDoneAt >= since) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => {
        waiters.delete(done)
        clearTimeout(t)
        resolve()
      }
      const t = setTimeout(done, ms)
      waiters.add(done)
    })
  },
}
