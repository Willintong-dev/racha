import { motion } from 'framer-motion'
import { useData } from '../lib/data'
import { monthLabel, toDateStr, todayStr } from '../lib/format'
import { Sheet } from './ui'
import { freezesOf } from '../lib/game'
import { daysToNextFreeze, flameTier, FREEZE_MAX, xpMultiplier } from '../lib/streak'
import { Flame, TIERS } from './Flame'

/** Próxima etapa del fuego */
const NEXT_TIER = [
  { at: 7, name: 'Fuego grande' },
  { at: 30, name: 'Fuego azul' },
  { at: 100, name: 'Fuego morado' },
]

export function StreakSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { profile, streak: s, overDays } = useData()
  const now = new Date()
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const offset = (first.getDay() + 6) % 7 // lunes primero
  const today = todayStr()
  const tier = TIERS[flameTier(s.current)]
  const mult = xpMultiplier(s.current)
  const next = NEXT_TIER.find((t) => s.current < t.at)
  const freezes = freezesOf(profile)

  return (
    <Sheet open={open} onClose={onClose}>
      <div className="text-center">
        <Flame days={s.current} lit={s.todayDone} size={64} />
        <p className="mt-1 text-4xl font-black">
          {s.current} {s.current === 1 ? 'día' : 'días'}
        </p>
        <p className={`text-sm font-bold ${s.todayDone ? tier.text : 'text-muted'}`}>
          {s.todayDone ? `${tier.name} · hoy ya cerraste tu día` : s.current > 0 ? 'Cierra tu día hoy o se apaga' : 'Cierra tu día para encenderla'}
        </p>
        <p className="text-xs text-muted">Mejor racha: {s.best} días</p>
      </div>

      {/* Lo que te da tener la racha viva */}
      <div className="mt-5 grid grid-cols-3 gap-2 text-center">
        <Perk value={`×${mult}`} label="XP" hint={mult < 2 ? (s.current < 7 ? '×1.5 a los 7 días' : '×2 a los 30') : 'al máximo'} />
        <Perk value={`${freezes}/${FREEZE_MAX}`} label="🧊 Congeladores" hint={freezes < FREEZE_MAX ? `+1 en ${daysToNextFreeze(s.current)} días` : 'al tope'} />
        <Perk value={next ? `${next.at - s.current}` : '🏆'} label={next ? 'días para' : 'Fuego'} hint={next ? next.name : 'máximo'} />
      </div>

      <p className="mt-6 mb-2 font-extrabold">{monthLabel(now)}</p>
      <div className="grid grid-cols-7 gap-1.5 text-center text-xs">
        {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => (
          <span key={i} className="font-bold text-muted">
            {d}
          </span>
        ))}
        {Array.from({ length: offset }).map((_, i) => (
          <span key={'o' + i} />
        ))}
        {Array.from({ length: days }).map((_, i) => {
          const ds = toDateStr(new Date(now.getFullYear(), now.getMonth(), i + 1))
          const good = s.activeDays.has(ds)
          const frozen = !good && s.frozenDays.has(ds)
          const over = good && overDays.has(ds)
          return (
            <motion.div
              key={ds}
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ delay: i * 0.012 }}
              className={`grid aspect-square place-items-center rounded-xl font-bold ${
                over ? 'bg-red-500/25 text-base' : good ? 'bg-orange-500/25 text-base' : frozen ? 'bg-sky-400/25 text-base' : 'bg-card2 text-muted'
              } ${ds === today ? 'ring-2 ring-accent' : ''}`}
            >
              {good ? '🔥' : frozen ? '🧊' : i + 1}
            </motion.div>
          )
        })}
      </div>
      {profile.dailyLimit ? <p className="mt-2 text-xs text-muted">En rojo: días que te pasaste del límite. Cuentan para la racha, pero ojo.</p> : null}

      <div className="mt-5 rounded-2xl bg-card2 p-4 text-sm text-muted">
        <p>
          <b className="text-ink">¿Cómo se cierra el día?</b> Entra a Racha y registra algo, revisa lo que llegó del banco o toca "Hoy no gasté
          nada". Lo que llega solo por SMS no cuenta si no lo revisas.
        </p>
        <p className="mt-2">
          <b className="text-ink">Si un día no lo cierras</b>, usamos un 🧊 congelador. Sin congeladores, la racha vuelve a 0 y pierdes el bonus de
          XP y los premios de racha del vestidor.
        </p>
      </div>
    </Sheet>
  )
}

function Perk({ value, label, hint }: { value: string; label: string; hint: string }) {
  return (
    <div className="rounded-2xl bg-card2 p-2.5">
      <p className="text-xl font-black">{value}</p>
      <p className="text-[11px] font-bold">{label}</p>
      <p className="text-[10px] text-muted">{hint}</p>
    </div>
  )
}
