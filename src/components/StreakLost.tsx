import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useData } from '../lib/data'
import { dismissStreakLoss, repairStreak } from '../lib/actions'
import { freezesOf } from '../lib/game'
import { REPAIR_XP_PER_DAY } from '../lib/streak'

/**
 * Pantalla de "Perdiste tu racha": aparece una vez por racha perdida (de 3 días o más) cuando los
 * congeladores no alcanzaron. Si fue hace poco, se puede reparar con XP del nivel actual.
 */
export function StreakLost() {
  const { userId, profile, streak, level } = useData()
  const [busy, setBusy] = useState(false)
  const lost = streak.lost
  // Mientras no se migre, o si los congeladores van a salvarla (GameEngine los gasta enseguida), no se muestra
  const show = !!profile.checkIns && !!lost && profile.streakLossSeen !== lost.lastDay && freezesOf(profile) < lost.gap.length

  const cost = lost ? REPAIR_XP_PER_DAY * lost.gap.length : 0
  const canPay = level.into >= cost

  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {show && lost && (
        <motion.div
          key={lost.lastDay}
          className="fixed inset-0 z-[80] grid place-items-center bg-black/80 px-6 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
        >
          <motion.div
            className="w-full max-w-sm rounded-[32px] bg-card p-6 text-center"
            initial={{ scale: 0.7, y: 30 }}
            animate={{ scale: 1, y: 0 }}
            transition={{ type: 'spring', damping: 12 }}
          >
            <motion.div
              className="text-7xl"
              initial={{ filter: 'grayscale(0)' }}
              animate={{ filter: 'grayscale(1)', scale: [1, 1.1, 0.8], rotate: [0, -8, 0] }}
              transition={{ duration: 1.4, delay: 0.3 }}
            >
              🔥
            </motion.div>
            <p className="mt-2 text-sm font-bold tracking-widest text-muted uppercase">Se apagó tu racha</p>
            <p className="text-3xl font-black">💔 {lost.days} días</p>
            <p className="mt-2 text-sm text-muted">
              {lost.gap.length === 1 ? 'Ayer no cerraste tu día' : `No cerraste tu día ${lost.gap.length} días`} y no tenías congeladores. Se fueron el
              bonus de XP y los premios de racha del vestidor.
            </p>

            {lost.repairable ? (
              <>
                <button
                  type="button"
                  disabled={busy || !canPay}
                  onClick={() => act(() => repairStreak(userId))}
                  className="grad mt-5 w-full rounded-2xl py-3.5 text-lg font-black text-white disabled:opacity-40"
                >
                  🩹 Reparar por {cost} XP
                </button>
                <p className="mt-1 text-xs text-muted">
                  {canPay
                    ? 'Solo hoy. Sale del XP de tu nivel actual: no bajas de nivel.'
                    : `Te faltan ${cost - level.into} XP en este nivel para repararla.`}
                </p>
              </>
            ) : (
              <p className="mt-4 text-xs text-muted">Pasó demasiado tiempo para repararla. ¡A empezar una nueva!</p>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => act(() => dismissStreakLoss(userId, lost.lastDay))}
              className="mt-3 w-full rounded-2xl bg-card2 py-3 font-extrabold disabled:opacity-50"
            >
              Empezar de nuevo
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
