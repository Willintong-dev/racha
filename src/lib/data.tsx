import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type Account, type Debt, type Profile, type Transaction, type Wardrobe } from './db'
import { useAuth } from './auth'
import {
  computeBalances,
  fixedCategories,
  isMovement,
  levelFromXp,
  makeLimitOf,
  makeToMain,
  missingRates,
  overLimitDays,
  pocketIds,
  rateOf,
  spendView,
  variableByDay,
  type ToMain,
} from './finance'
import { computeStreak, type Streak } from './streak'
import { activeLook } from './game'
import { setMainCurrency, todayStr } from './format'
import { planThisMonth, withBalances } from './debts'
import { Splash } from '../screens/Splash'

interface Data {
  userId: string
  profile: Profile
  accounts: Account[]
  /**
   * Ordenados del más reciente al más antiguo. SIN los "por revisar" (no cuentan hasta confirmarlos) ni los
   * puntos de control del banco (no son movimientos).
   */
  txs: Transaction[]
  /**
   * Los mismos movimientos como cuentan para GASTAR (ver spendView): sin lo que pasa dentro de los bolsillos, y lo que
   * entra o sale de un bolsillo como salida/entrada. Úsalo para "Te queda", límite diario y gasto de hoy; para saldos, `txs`.
   */
  spendTxs: Transaction[]
  /** SMS de bancos desconocidos que esperan confirmación (ver Transaction.pending) */
  pendingSms: Transaction[]
  /** Puntos de control: SMS de plata entre tus cuentas que solo traen los saldos del banco (ver Transaction.checkpoint) */
  checkpoints: Transaction[]
  /**
   * Todas las deudas, incluidas las liquidadas, con `balance` y `paidOffAt` CALCULADOS a partir de sus pagos
   * (ver debtBalance en debts.ts). Nunca uses el saldo guardado en la base.
   */
  debts: Debt[]
  /** Saldo de cada cuenta, en la moneda de esa cuenta */
  balances: Map<string, number>
  /** Moneda principal */
  main: string
  /** Convierte un monto de una cuenta a la moneda principal */
  toMain: ToMain
  /** Convierte un monto en la moneda `code` a la principal (0 si falta la tasa) */
  convert: (amount: number, code: string) => number
  currencyOf: (accountId?: string) => string
  /** Monedas usadas en cuentas activas sin tasa de cambio definida */
  missing: string[]
  /** Categorías de gastos fijos (no cuentan contra el límite diario) */
  fixedCats: Set<string>
  /** Racha (días cerrados en la app + días salvados), calculada una sola vez para toda la app */
  streak: Streak
  /** Días en que te pasaste del límite diario (el calendario de la racha los pinta en rojo) */
  overDays: Set<string>
  /** Límite del día a día de una fecha: se ajusta solo con lo que gastaste antes en el periodo de pago (undefined = sin límite) */
  limitOf: (date: string) => number | undefined
  /** Lo que de verdad lleva puesto tu avatar (los premios de racha se quitan si la racha se apagó) */
  look: Wardrobe
  level: ReturnType<typeof levelFromXp>
}

const Ctx = createContext<Data | null>(null)

export function DataProvider({ children }: { children: ReactNode }) {
  const userId = useAuth().user!.id
  const profile = useLiveQuery(() => db.profiles.get(userId), [userId])
  const accounts = useLiveQuery(() => db.accounts.where('userId').equals(userId).toArray(), [userId])
  const rawDebts = useLiveQuery(
    () => db.debts.where('userId').equals(userId).toArray().then((l) => l.sort((a, b) => a.createdAt - b.createdAt)),
    [userId],
  )
  const allTxs = useLiveQuery(
    () =>
      db.transactions
        .where('userId')
        .equals(userId)
        .toArray()
        // Los de una carga deshecha no existen para la app (ver Transaction.undone)
        .then((l) => l.filter((t) => !t.undone).sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1))),
    [userId],
  )
  const txs = useMemo(() => allTxs?.filter(isMovement), [allTxs])
  const pendingSms = useMemo(() => allTxs?.filter((t) => t.pending && !t.checkpoint) ?? [], [allTxs])
  const checkpoints = useMemo(() => allTxs?.filter((t) => t.checkpoint) ?? [], [allTxs])
  const balances = useMemo(() => computeBalances(accounts ?? [], txs ?? []), [accounts, txs])
  const main = profile?.currency ?? 'COP'
  const rates = profile?.rates
  const toMain = useMemo(() => makeToMain(accounts ?? [], main, rates), [accounts, main, rates])
  const convert = useCallback(
    (amount: number, code: string) => {
      const r = rateOf(code, main, rates)
      return r ? amount * r : 0
    },
    [main, rates],
  )
  const plan = profile?.debtPlan
  const debts = useMemo(() => {
    if (!rawDebts || !txs) return undefined
    const list = withBalances(rawDebts, txs)
    if (!plan) return list
    // Con plan: cuánto toca pagarle a cada una este mes (cuota + extra + cuotas liberadas que le llegan)
    const due = planThisMonth(list, txs, plan, convert)
    return list.map((d) => (due.has(d.id) ? { ...d, planPayment: due.get(d.id) } : d))
  }, [rawDebts, txs, plan, convert])
  const missing = useMemo(() => missingRates(accounts ?? [], main, rates), [accounts, main, rates])

  const fixedCats = useMemo(() => fixedCategories(profile?.fixedExpenses), [profile?.fixedExpenses])
  const today = useToday()
  const streak = useMemo(() => computeStreak(profile?.checkIns, profile?.frozenDays, today), [profile?.checkIns, profile?.frozenDays, today])
  const spendTxs = useMemo(() => spendView(txs ?? [], pocketIds(accounts ?? [])), [txs, accounts])
  const byDay = useMemo(() => variableByDay(spendTxs, toMain, fixedCats), [spendTxs, toMain, fixedCats])
  const limitOf = useMemo(
    () => (profile && txs ? makeLimitOf({ profile, txs: spendTxs, toMain }) : () => undefined),
    [profile, txs, spendTxs, toMain],
  )
  const overDays = useMemo(() => overLimitDays(byDay, limitOf), [byDay, limitOf])
  const level = useMemo(() => levelFromXp(profile?.xp ?? 0), [profile?.xp])
  const look = useMemo(
    () => activeLook(profile?.wardrobe, level.level, profile?.achievements, streak.current),
    [profile?.wardrobe, level.level, profile?.achievements, streak.current],
  )
  const currencyOf = useCallback((id?: string) => accounts?.find((a) => a.id === id)?.currency ?? main, [accounts, main])

  if (!profile || !accounts || !txs || !debts) return <Splash />
  setMainCurrency(main)

  return (
    <Ctx.Provider value={{ userId, profile, accounts, txs, spendTxs, debts, balances, main, toMain, convert, currencyOf, missing, fixedCats, streak, overDays, limitOf, look, level, pendingSms, checkpoints }}>
      {children}
    </Ctx.Provider>
  )
}

export function useData() {
  const c = useContext(Ctx)
  if (!c) throw new Error('useData fuera de DataProvider')
  return c
}

export function useAccountName() {
  const { accounts } = useData()
  return (id?: string) => accounts.find((a) => a.id === id)?.name ?? '—'
}

/** Fecha de hoy que cambia sola a medianoche y al volver a la app (para que la racha no se quede en ayer) */
function useToday() {
  const [today, setToday] = useState(todayStr)
  useEffect(() => {
    const tick = () => setToday(todayStr())
    const id = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return today
}