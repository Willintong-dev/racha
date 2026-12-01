import { useMemo } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { useData } from '../lib/data'
import { categoryBudgets } from '../lib/finance'
import { money, todayStr } from '../lib/format'

/**
 * "Presupuestos del mes": por cada gasto mensual marcado como presupuesto (Mercado, Transporte…),
 * cuánto llevas y cuánto te queda. Verde < 80 %, amarillo hasta 100 %, rojo si te pasaste.
 */
export function BudgetsCard() {
  const { profile, txs, toMain } = useData()
  const navigate = useNavigate()
  const reduce = useReducedMotion()
  const month = todayStr().slice(0, 7)
  const list = useMemo(() => categoryBudgets(profile.fixedExpenses, txs, toMain, month), [profile.fixedExpenses, txs, toMain, month])
  if (!list.length) return null

  return (
    <div className="mt-4 rounded-3xl bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-bold tracking-wider text-muted uppercase">Presupuestos del mes</p>
        <button type="button" onClick={() => navigate('/perfil')} className="text-xs font-bold text-accent">
          Editar
        </button>
      </div>
      <div className="flex flex-col gap-3.5">
        {list.map(({ item, spent, left, pct }) => {
          const color = pct > 1 ? '#f87171' : pct >= 0.8 ? '#fbbf24' : '#34d399'
          return (
            <div key={item.id}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate font-bold">
                  {item.emoji} {item.name}
                </span>
                <span className="shrink-0 text-sm font-black tabular-nums" style={{ color: left < 0 ? color : undefined }}>
                  {left >= 0 ? `Te quedan ${money(left)}` : `Te pasaste ${money(-left)}`}
                </span>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-white/10">
                <motion.div
                  className="h-full rounded-full"
                  initial={reduce ? false : { width: 0 }}
                  animate={{ width: `${Math.min(pct, 1) * 100}%`, background: color }}
                  transition={reduce ? { duration: 0 } : { type: 'spring', damping: 22, stiffness: 90 }}
                />
              </div>
              <p className="mt-1 text-xs text-muted tabular-nums">
                Llevas {money(spent)} de {money(item.amount)}
              </p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
