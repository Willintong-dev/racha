import { useEffect, useRef } from 'react'
import { useData } from '../lib/data'
import { applyFreezes, migrateCheckIns, unlockAchievements } from '../lib/actions'
import { daysToFreeze, freezesOf, newlyEarned } from '../lib/game'
import { computeStreak } from '../lib/streak'
import { todayStr } from '../lib/format'

/**
 * Componente sin interfaz: vigila los datos y
 * 0) la primera vez con el sistema nuevo de racha, llena los días cerrados con el historial,
 * 1) salva la racha con congeladores si faltaste (solo si venías con racha y alcanzan),
 * 2) desbloquea los logros que ya se cumplieron.
 * Los candados `busy` evitan disparar la misma acción dos veces mientras la base de datos se actualiza.
 */
export function GameEngine() {
  const { userId, profile, txs, accounts, debts, streak, level, toMain } = useData()
  const migrating = useRef(false)
  const freezing = useRef(false)
  const unlocking = useRef(false)
  const migrated = !!profile.checkIns

  useEffect(() => {
    if (migrated || migrating.current) return
    migrating.current = true
    migrateCheckIns(userId).finally(() => {
      migrating.current = false
    })
  }, [migrated, userId])

  useEffect(() => {
    if (!migrated || freezing.current) return
    const days = daysToFreeze(streak.isActive, streak.frozenDays, freezesOf(profile))
    if (!days.length) return
    const after = computeStreak(profile.checkIns, [...streak.frozenDays, ...days], todayStr()).current
    freezing.current = true
    applyFreezes(userId, days, after).finally(() => {
      freezing.current = false
    })
  }, [migrated, streak, profile, userId])

  useEffect(() => {
    if (!migrated || unlocking.current) return
    const earned = newlyEarned({ txs, accounts, debts, profile, level: level.level, streak, toMain })
    if (!earned.length) return
    unlocking.current = true
    unlockAchievements(userId, earned).finally(() => {
      unlocking.current = false
    })
  }, [migrated, txs, accounts, debts, profile, level, streak, toMain, userId])

  return null
}
