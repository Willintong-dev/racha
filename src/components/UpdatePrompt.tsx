import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { pwa } from '../lib/pwa'

/**
 * Aviso de versión nueva DURANTE el uso. Al abrir o volver a la app, la pantalla de carga
 * (LaunchScreen) ya actualiza sola; este aviso cubre las versiones que salen con la app abierta.
 * Vive en main.tsx (no en App) para que los arneses que montan <App/> no dependan
 * del módulo virtual de vite-plugin-pwa.
 */
export function UpdatePrompt() {
  const [dismissed, setDismissed] = useState(false)
  const [needRefresh, setNeedRefresh] = useState(pwa.needRefresh)
  useEffect(() => pwa.subscribe(setNeedRefresh), [])

  const show = needRefresh && !dismissed

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+6.5rem)] z-[70] flex justify-center px-4">
      <AnimatePresence>
        {show && (
          <motion.div
            key="update"
            role="status"
            initial={{ opacity: 0, y: 40, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 40, scale: 0.9, transitionEnd: { display: 'none' } }}
            transition={{ type: 'spring', damping: 18, stiffness: 240 }}
            className="pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-2xl border border-line bg-card2 py-2.5 pr-2.5 pl-4 shadow-xl shadow-black/40"
          >
            <p className="flex-1 text-sm leading-snug font-bold text-ink">🚀 Hay una versión nueva de Racha</p>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="rounded-full px-2 py-1.5 text-xs font-bold text-muted"
            >
              Luego
            </button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => void pwa.applyUpdate()}
              className="grad rounded-full px-4 py-2 text-sm font-extrabold text-white shadow-lg shadow-accent/30"
            >
              Actualizar
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
