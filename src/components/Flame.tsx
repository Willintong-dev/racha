import { motion } from 'framer-motion'
import { flameTier, type FlameTier } from '../lib/streak'

/** Cómo se ve el fuego en cada etapa de la racha */
export const TIERS: Record<FlameTier, { filter: string; glow: string; text: string; chip: string; name: string }> = {
  normal: { filter: 'none', glow: '#f97316', text: 'text-orange-300', chip: 'bg-orange-500/20', name: 'Fuego' },
  grande: { filter: 'saturate(1.3)', glow: '#fb923c', text: 'text-orange-200', chip: 'bg-orange-500/30', name: 'Fuego grande' },
  azul: { filter: 'hue-rotate(190deg) saturate(1.4)', glow: '#38bdf8', text: 'text-sky-300', chip: 'bg-sky-500/25', name: 'Fuego azul' },
  morado: { filter: 'hue-rotate(250deg) saturate(1.5)', glow: '#a855f7', text: 'text-fuchsia-300', chip: 'bg-fuchsia-500/25', name: 'Fuego morado' },
}

/**
 * El fuego de la racha. Cambia de color con los días (normal → grande 7+ → azul 30+ → morado 100+).
 * `lit` = ya cerraste el día de hoy: encendido y con brillo. Apagado = gris, esperando.
 */
export function Flame({ days, lit, size = 24, still }: { days: number; lit: boolean; size?: number; still?: boolean }) {
  const t = TIERS[flameTier(days)]
  const big = days >= 7
  return (
    <motion.span
      aria-hidden
      className="inline-block leading-none"
      style={{
        fontSize: size * (big && lit ? 1.12 : 1),
        filter: lit ? `${t.filter} drop-shadow(0 0 ${big ? size / 3 : size / 5}px ${t.glow})` : 'grayscale(1) opacity(0.45)',
      }}
      animate={lit && !still ? { scale: [1, 1.12, 0.96, 1.06, 1], rotate: [0, -3, 3, -2, 0] } : {}}
      transition={{ repeat: Infinity, duration: big ? 1.1 : 1.6, ease: 'easeInOut' }}
    >
      🔥
    </motion.span>
  )
}
