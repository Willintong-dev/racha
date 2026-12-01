export type CelebrateEvent =
  | { kind: 'xp'; amount: number; label?: string }
  | { kind: 'levelup'; level: number; unlocked?: number }
  /** Cerraste el día: se enciende el fuego. `milestone` = 7, 14, 30, 50, 100 o 365 días */
  | { kind: 'streak'; days: number; milestone?: boolean; gotFreeze?: boolean }
  | { kind: 'achievement'; items: { emoji: string; name: string }[] }
  | { kind: 'freeze'; text: string }
  | { kind: 'payoff'; name: string; emoji: string }
  | { kind: 'warn'; text: string }
  | { kind: 'info'; text: string }

type Listener = (e: CelebrateEvent) => void
const listeners = new Set<Listener>()

export const celebrate = {
  emit(e: CelebrateEvent) {
    listeners.forEach((l) => l(e))
  },
  on(l: Listener) {
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  },
}
