import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { pwa } from '../lib/pwa'
import { launch } from '../lib/launch'

/** Al abrir: tiempo mínimo en pantalla (para que no parpadee) y máximos de cada espera */
const MIN_MS = 700
const UPDATE_MAX_MS = 4000
const SYNC_MAX_MS = 6000
/** Volver a la app después de este tiempo en segundo plano cuenta como "abrirla" otra vez */
const RESUME_AFTER_MS = 30_000

type Phase = 'cold' | 'resume' | 'updating' | 'done'

/**
 * Pantalla de carga al abrir Racha: mientras se ve, busca una versión nueva (si hay, la instala y
 * recarga sola) y espera a que bajen tus datos de la nube. Nunca se queda pegada: cada espera tiene tope.
 * Al volver del segundo plano hace lo mismo con un aviso pequeño arriba, sin tapar la app.
 */
export function LaunchScreen() {
  const [phase, setPhase] = useState<Phase>('cold')
  const running = useRef(false)

  useEffect(() => {
    const run = async (mode: 'cold' | 'resume') => {
      if (running.current) return
      running.current = true
      const t0 = Date.now()
      try {
        const [update] = await Promise.all([
          pwa.checkForUpdate(UPDATE_MAX_MS),
          launch.waitSync(t0, SYNC_MAX_MS),
          new Promise((r) => setTimeout(r, mode === 'cold' ? MIN_MS : 400)),
        ])
        if (update) {
          setPhase('updating')
          await pwa.applyUpdate()
          return // recarga
        }
      } catch {
        /* nunca bloquear la app por esto */
      } finally {
        running.current = false
      }
      setPhase('done')
    }

    void run('cold')

    let hiddenAt = 0
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
      } else if (hiddenAt && Date.now() - hiddenAt >= RESUME_AFTER_MS) {
        hiddenAt = 0
        setPhase('resume')
        void run('resume')
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  const full = phase === 'cold' || phase === 'updating'

  return (
    <AnimatePresence>
      {full && (
        <motion.div
          key="launch"
          className="fixed inset-0 z-[100] grid place-items-center bg-bg"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.25 } }}
          role="status"
          aria-live="polite"
        >
          <div className="flex flex-col items-center gap-3">
            <motion.img
              src="/icon.svg"
              alt=""
              className="h-24 w-24"
              animate={{ rotate: [0, -6, 6, 0], scale: [1, 1.06, 1] }}
              transition={{ repeat: Infinity, duration: 1.4 }}
            />
            <p className="text-2xl font-black tracking-tight">Racha</p>
            <Loading text={phase === 'updating' ? 'Actualizando Racha…' : 'Cargando tus datos…'} />
          </div>
        </motion.div>
      )}
      {phase === 'resume' && (
        <motion.div
          key="resume"
          className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+8px)] z-[100] flex justify-center"
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          role="status"
        >
          <div className="flex items-center gap-2 rounded-full border border-line bg-card2/95 px-4 py-2 shadow-lg shadow-black/40">
            <Spinner />
            <span className="text-sm font-bold">Actualizando…</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Loading({ text }: { text: string }) {
  return (
    <div className="mt-2 flex items-center gap-2 text-sm font-bold text-muted">
      <Spinner />
      {text}
    </div>
  )
}

function Spinner() {
  return (
    <motion.span
      className="inline-block h-4 w-4 rounded-full border-2 border-accent/30 border-t-accent"
      animate={{ rotate: 360 }}
      transition={{ repeat: Infinity, duration: 0.8, ease: 'linear' }}
    />
  )
}
