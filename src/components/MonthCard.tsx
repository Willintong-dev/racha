import { useMemo, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useData } from '../lib/data'
import { monthBalance, savingLabel, type MonthStatus } from '../lib/finance'
import { carriedOver } from '../lib/reconcile'
import { setCarryIn } from '../lib/actions'
import { money, parseDate, todayStr } from '../lib/format'
import { AnimatedMoney } from './ui'

const STATUS: Record<MonthStatus, { color: string; emoji: string; text: string }> = {
  verde: { color: '#34d399', emoji: '🟢', text: 'Vas bien' },
  amarillo: { color: '#fbbf24', emoji: '🟡', text: 'Vas más rápido de lo planeado' },
  rojo: { color: '#f87171', emoji: '🔴', text: 'Estás en rojo' },
}

/** "2026-11-25" → "25 nov" */
const shortDate = (s: string) => parseDate(s).toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '')

/** "Este sueldo" (de día de pago a día de pago): cuánto te queda para el día a día y si vas a buen ritmo. */
export function MonthCard() {
  const { userId, profile, debts, txs, spendTxs, toMain, convert, accounts, checkpoints, balances, main } = useData()
  const navigate = useNavigate()
  const reduce = useReducedMotion()
  const [open, setOpen] = useState(false)
  const today = todayStr()
  const b = useMemo(() => monthBalance({ profile, debts, txs: spendTxs, toMain, convert, today }), [profile, debts, spendTxs, toMain, convert, today])
  // Cuentas ajustadas o con saldo del banco: cuánto de lo que hay venía de antes del periodo (no es de este mes)
  const carried = useMemo(
    () => (b ? carriedOver({ accounts, txs, checkpoints, balances, main, periodStart: b.period.start }) : []),
    [b, accounts, txs, checkpoints, balances, main],
  )

  if (!b) {
    return (
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={() => navigate('/perfil')}
        className="mt-4 flex w-full items-center gap-3 rounded-3xl border border-dashed border-line p-4 text-left"
      >
        <span className="text-2xl">📅</span>
        <span className="flex-1 text-sm">
          <b>Agrega tu ingreso mensual</b>
          <br />
          <span className="text-muted">Así te digo si vas bien o estás en rojo.</span>
        </span>
        <ChevronRight className="text-muted" />
      </motion.button>
    )
  }

  const s = STATUS[b.status]
  const over = b.remaining < 0
  const max = Math.max(b.budget, 0)
  const spentPct = max > 0 ? Math.min(b.totalOut / max, 1) : b.totalOut > 0 ? 1 : 0
  const pending = b.due.filter((d) => !d.paid)
  const pacePct = b.day / b.daysInMonth
  const bigValue = Math.abs(b.remaining)
  const spring = reduce ? { duration: 0 } : { type: 'spring' as const, damping: 22, stiffness: 90 }
  const since = shortDate(b.period.start)
  // Lo que había antes del periodo en tus cuentas, y cuánto de eso todavía no sumas a "Te queda"
  const beforeTotal = Math.round(carried.reduce((sum, c) => sum + c.before, 0) * 100) / 100
  const notAdded = Math.round((beforeTotal - b.carryIn) * 100) / 100
  const toggle = () => setOpen((o) => !o)
  // Sin día de pago, el periodo es el mes calendario: no lo llamamos "sueldo"
  const hasPayday = !!profile.payday
  const unit = hasPayday ? 'este sueldo' : 'este mes'
  // Puente completo con el banco: parte del saldo del banco y termina EXACTO en "Te queda" (lo que no se explica va en "Otros")
  const bankTotal = Math.round(carried.reduce((sum, c) => sum + c.total, 0) * 100) / 100
  const expected = b.salaryArrived ? 0 : Math.round((b.incomeUsed - b.carryIn - b.incomeReceived) * 100) / 100
  const bridgeBefore = Math.max(0, notAdded)
  const others = Math.round((b.remaining - (bankTotal - bridgeBefore - b.saving + expected)) * 100) / 100
  const accName = (id: string) => accounts.find((a) => a.id === id)?.name ?? ''

  return (
    <div data-testid="month-card" className="mt-4 block w-full rounded-3xl bg-card p-4 text-left">
      <button type="button" onClick={toggle} aria-expanded={open} className="-m-2 block w-[calc(100%+1rem)] rounded-2xl p-2 text-left">
        <span className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold tracking-wider text-muted uppercase">
            {hasPayday ? 'Este sueldo' : 'Este mes'} · {since} – {shortDate(b.period.end)}
          </span>
          <motion.span animate={{ rotate: open ? 180 : 0 }} transition={reduce ? { duration: 0 } : undefined} className="text-muted">
            <ChevronDown size={18} />
          </motion.span>
        </span>
        <span className="mt-1 block text-sm font-bold text-muted">{over ? 'Te pasaste por' : `Te queda de ${unit}`}</span>
        <span className="block text-3xl font-black tabular-nums" style={{ color: over ? s.color : undefined }}>
          {reduce ? money(bigValue) : <AnimatedMoney value={bigValue} />}
        </span>
        <span className="sr-only">{open ? 'Ocultar cómo se calcula' : 'Ver cómo se calcula'}</span>
      </button>
      {!hasPayday && (
        <button type="button" onClick={() => navigate('/perfil')} className="mt-1 min-h-11 text-xs font-bold text-accent">
          📅 Dinos qué día te pagan
        </button>
      )}

      {/* Puente con el banco: del saldo del banco a "Te queda", paso a paso */}
      {carried.length > 0 && (
        <div className="mt-2 rounded-2xl bg-white/5 p-3 text-xs tabular-nums" data-testid="bank-bridge">
          <p className="mb-1 font-bold text-muted">¿Por qué no es lo mismo que tu banco?</p>
          {carried.map((c) => (
            <HowLine key={c.id} label={`🏦 ${carried.length > 1 ? `En ${accName(c.id)}` : c.where}`} value={money(c.total)} />
          ))}
          {bridgeBefore >= 1 && <HowLine label={`− Lo que tenías antes del ${since}`} value={money(bridgeBefore)} />}
          {b.saving > 0 && <HowLine label={savingLabel(profile, { amount: b.saving, decided: b.savingDecided })} value={money(b.saving)} />}
          {expected >= 1 && <HowLine label="+ Sueldo que aún no llega" value={money(expected)} />}
          {Math.abs(others) >= 1 && (
            <HowLine label={`${others > 0 ? '+' : '−'} Otros (otras cuentas o lo que el banco aún no ve)`} value={money(Math.abs(others))} />
          )}
          <div className="my-1 h-px bg-line" />
          <HowLine label={over ? '= Te pasaste por' : `= Te queda de ${unit}`} value={money(Math.abs(b.remaining))} strong />
          {notAdded >= 1 ? (
            <>
              <p className="mt-2 text-muted">
                <b className="text-ink">{money(notAdded)}</b> ya lo tenías antes del {since}. Si quieres usarlo en {unit}, súmalo.
              </p>
              <button
                type="button"
                onClick={() => void setCarryIn(userId, b.period.start, beforeTotal)}
                className="mt-2 min-h-11 rounded-full bg-accent/20 px-4 text-xs font-extrabold text-accent"
              >
                ➕ Sumarlo a lo que te queda
              </button>
            </>
          ) : (
            b.carryIn > 0 && (
              <div className="mt-2 flex items-center justify-between gap-2 text-muted">
                <span>
                  Incluye <b className="text-ink">{money(b.carryIn)}</b> que tenías de antes del {since}.
                  {notAdded <= -1 && (
                    <>
                      {' '}
                      Pero ahora tus cuentas muestran solo <b className="text-ink">{money(Math.max(0, beforeTotal))}</b> de antes.{' '}
                      <button
                        type="button"
                        onClick={() => void setCarryIn(userId, b.period.start, beforeTotal >= 1 ? beforeTotal : null)}
                        className="min-h-11 font-bold text-accent underline"
                      >
                        Actualizar
                      </button>
                    </>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void setCarryIn(userId, b.period.start, null)}
                  className="min-h-11 shrink-0 rounded-full bg-card2 px-4 font-bold text-accent"
                >
                  Quitar
                </button>
              </div>
            )
          )}
        </div>
      )}

      {/* Barra: gastado vs presupuesto, con la marca de "dónde deberías ir hoy" */}
      <div className="relative mt-3 pt-4">
        <div
          className="absolute top-0 -translate-x-1/2 text-[10px] font-bold text-muted"
          style={{ left: `${Math.min(Math.max(pacePct * 100, 6), 94)}%` }}
        >
          hoy
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-white/10">
          <motion.div
            className="h-full rounded-full"
            initial={reduce ? false : { width: 0 }}
            animate={{ width: `${spentPct * 100}%`, background: s.color }}
            transition={spring}
          />
        </div>
        <div className="absolute top-3.5 bottom-[-2px] w-0.5 rounded bg-ink/80" style={{ left: `${pacePct * 100}%` }} aria-hidden />
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted tabular-nums">
        <span>Salió {money(b.totalOut)}</span>
        <span>de {money(max)}</span>
      </div>

      <p className="mt-2 text-sm font-bold" style={{ color: s.color }}>
        <motion.span
          className="inline-block"
          animate={b.status === 'rojo' && !reduce ? { scale: [1, 1.2, 1] } : {}}
          transition={{ repeat: Infinity, duration: 1.6 }}
        >
          {s.emoji}
        </motion.span>{' '}
        {s.text}
      </p>
      <p className="mt-0.5 text-xs text-muted">
        {b.perDayLeft > 0 ? (
          <>
            Puedes gastar <b className="text-ink">{money(b.perDayLeft)}{b.daysLeft === 1 ? '' : '/día'}</b> {b.daysLeft === 1 ? (hasPayday ? 'hoy, el último día antes de tu pago' : 'hoy, el último día del mes') : `los ${b.daysLeft} días que quedan`}
          </>
        ) : b.budget <= 0 ? (
          `Tu ahorro usa todo lo que entró ${unit}.`
        ) : (
          `Trata de no sumar más gastos del día a día ${b.daysLeft === 1 ? 'hoy' : `en los ${b.daysLeft} días que quedan`}.`
        )}
      </p>

      {pending.length > 0 && (
        <div className="mt-3 rounded-2xl bg-white/5 p-3">
          <p className="text-xs font-bold text-muted">
            📌 Por pagar {hasPayday ? 'de este sueldo' : 'este mes'}: <b className="text-ink">{money(b.duePending)}</b>
            {b.remaining >= 0 && b.remaining < b.duePending && <span className="text-warn"> · no te alcanza con lo que te queda</span>}
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            {b.due.map((d) => (
              <li key={d.id} className={`rounded-full px-2 py-0.5 font-semibold ${d.paid ? 'bg-good/15 text-good' : 'bg-card2 text-ink'}`}>
                {d.paid ? '✓' : d.emoji} {d.name} {money(d.paid ? (d.paidAmount ?? d.amount) : d.amount)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="mt-3 border-t border-line pt-2 text-xs tabular-nums">
              <HowLine
                label={b.salaryArrived ? `Ingresos de ${unit}` : 'Ingreso esperado (aún no llega el sueldo)'}
                value={money(b.incomeUsed - b.carryIn)}
              />
              {b.carryIn > 0 && <HowLine label="+ Lo que tenías de antes" value={money(b.carryIn)} />}
              <HowLine label={savingLabel(profile, { amount: b.saving, decided: b.savingDecided })} value={money(b.saving)} />
              <div className="my-1 h-px bg-line" />
              <HowLine label="= Para gastar" value={money(b.budget)} strong />
              <HowLine label="− Fijos y presupuestos pagados" value={money(b.fixedSpent)} />
              <HowLine label="− Gastos del día a día" value={money(b.variableSpent)} />
              {b.oneOffSpent > 0 && <HowLine label="− Pagos únicos" value={money(b.oneOffSpent)} />}
              {Math.abs(b.pocketNet) > 0.005 && (
                <HowLine
                  label={b.pocketNet > 0 ? '− Guardado en bolsillos' : '+ Sacado de bolsillos'}
                  value={money(Math.abs(b.pocketNet))}
                />
              )}
              {b.debtPaid > 0 && <HowLine label="− Abonos a deudas" value={money(b.debtPaid)} />}
              {b.adjustOut > 0 && <HowLine label="− Ajustes al banco (gastos sin anotar)" value={money(b.adjustOut)} />}
              <div className="my-1 h-px bg-line" />
              <HowLine label={over ? '= Te pasaste por' : '= Te queda'} value={money(Math.abs(b.remaining))} strong />
              <p className="mt-2 text-muted">
                Es lo que entró menos lo que salió desde el {shortDate(b.period.start)}. Los pagos fijos que aún no registras no se restan: los ves
                arriba en “Por pagar”. Los pagos únicos sí se restan, pero no cuentan como “te pasaste” en tu racha.
              </p>
              <p className="mt-1 text-muted">
                Límite de hoy: <b className="text-ink">{money(b.todayLimit)}</b>. Se recalcula cada mañana con lo que te queda: si un día gastas menos, los
                siguientes suben; si te pasas, bajan.
              </p>
              {!b.salaryArrived && (
                <p className="mt-1 text-muted">
                  Ingresos registrados: <b className="text-ink">{money(b.incomeReceived)}</b>. Mientras no llega el sueldo, contamos con tu ingreso mensual de{' '}
                  {money(b.income)}.
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function HowLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 py-0.5 ${strong ? 'font-black text-ink' : 'text-muted'}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  )
}
