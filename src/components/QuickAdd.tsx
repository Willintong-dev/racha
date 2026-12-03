import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, Trash2 } from 'lucide-react'
import { useData } from '../lib/data'
import type { Transaction } from '../lib/db'
import { categoryOf } from '../lib/catalog'
import { addDays, currencySymbol, dayLabel, formatTyping, money, parseAmount, todayStr, uid } from '../lib/format'
import { rateOf } from '../lib/finance'
import { deleteTransaction, saveTransaction } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { BigButton, Chip, NumPad, Sheet, SheetFooter } from './ui'
import { useRateSuggestion } from './currency'
import { CategoryPicker } from './CategoryPicker'

type Mode = 'gasto' | 'ingreso' | 'transferencia'
export interface QuickAddOptions {
  mode?: Mode
  fromId?: string
  toId?: string
  edit?: Transaction
  /** Monto con el que abre (p. ej. la diferencia con el banco) */
  amount?: number
  /** Fecha con la que abre (YYYY-MM-DD; p. ej. "Agregar gasto de ayer") */
  date?: string
  /** Se llama al cerrar (guardado, borrado o cancelado): p. ej. volver a la revisión de SMS */
  onDone?: () => void
}

const Ctx = createContext<(o?: QuickAddOptions) => void>(() => {})
export const useQuickAdd = () => useContext(Ctx)

export function QuickAddProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ open: boolean; opts: QuickAddOptions; key: number }>({
    open: false,
    opts: {},
    key: 0,
  })
  const open = (opts: QuickAddOptions = {}) => setState((s) => ({ open: true, opts, key: s.key + 1 }))
  const close = () => {
    const done = state.open ? state.opts.onDone : undefined
    setState((s) => ({ ...s, open: false }))
    // Después de que la hoja empiece a cerrarse, para no abrir otra encima
    if (done) window.setTimeout(done, 350)
  }
  const e = state.opts.edit
  const title = e
    ? e.type === 'ajuste'
      ? 'Ajuste de saldo'
      : e.type === 'pago_deuda'
        ? 'Pago de deuda'
        : undefined // gasto/ingreso/transferencia: el formulario pone su propio encabezado (con el botón de borrar)
    : undefined

  return (
    <Ctx.Provider value={open}>
      {children}
      <Sheet open={state.open} onClose={close} title={title}>
        {e?.type === 'ajuste' ? (
          <AdjustmentView key={state.key} tx={e} onClose={close} />
        ) : e?.type === 'pago_deuda' ? (
          <DebtPaymentView key={state.key} tx={e} onClose={close} />
        ) : (
          <QuickAddForm key={state.key} opts={state.opts} onClose={close} />
        )}
      </Sheet>
    </Ctx.Provider>
  )
}

const MODES: { id: Mode; label: string; color: string }[] = [
  { id: 'gasto', label: 'Gasto', color: '#f87171' },
  { id: 'ingreso', label: 'Ingreso', color: '#34d399' },
  { id: 'transferencia', label: 'Transferencia', color: '#8b5cf6' },
]

function QuickAddForm({ opts, onClose }: { opts: QuickAddOptions; onClose: () => void }) {
  const { userId, accounts, txs, balances, currencyOf, main, profile, toMain, fixedCats } = useData()
  const active = accounts.filter((a) => !a.archived)
  const primary = active.find((a) => a.isPrimary) ?? active[0]
  const e = opts.edit

  const [mode, setMode] = useState<Mode>(
    e ? (e.type === 'ingreso' || e.type === 'transferencia' ? e.type : 'gasto') : (opts.mode ?? 'gasto'),
  )
  const [amount, setAmount] = useState(e ? (e.amount > 0 ? String(e.amount) : '') : opts.amount && opts.amount > 0 ? String(Math.round(opts.amount * 100) / 100) : '')
  const [toAmount, setToAmount] = useState(e?.toAmount ? String(e.toAmount) : '')
  const [field, setField] = useState<'from' | 'to'>('from')
  // Si la categoría del movimiento ya no existe (se borró), se edita como "Otros"
  const [categoryId, setCategoryId] = useState(
    e?.categoryId ? categoryOf(e.categoryId, profile.customCategories, e.type === 'ingreso' ? 'ingreso' : 'gasto').id : undefined,
  )
  const [accountId, setAccountId] = useState(e?.accountId ?? opts.fromId ?? primary?.id)
  const [toAccountId, setToAccountId] = useState(
    e?.toAccountId ?? opts.toId ?? active.find((a) => a.id !== (opts.fromId ?? primary?.id))?.id,
  )
  const [date, setDate] = useState(e?.date ?? (opts.date && opts.date <= todayStr() ? opts.date : todayStr()))
  const [note, setNote] = useState(e?.note ?? '')
  const [oneOff, setOneOff] = useState(!!e?.oneOff)
  const [showAccounts, setShowAccounts] = useState(false)
  const [showNote, setShowNote] = useState(!!e?.note)
  const [saving, setSaving] = useState(false)

  // Categorías más usadas primero
  const usage = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of txs) if (t.categoryId) m.set(t.categoryId, (m.get(t.categoryId) ?? 0) + 1)
    return m
  }, [txs])

  const changeMode = (m: Mode) => {
    if (m === mode) return
    navigator.vibrate?.(10)
    setMode(m)
    if (!categoryId || categoryOf(categoryId, profile.customCategories).kind !== m) setCategoryId(undefined)
  }

  const amt = parseAmount(amount)
  const isTransfer = mode === 'transferencia'
  const fromCur = currencyOf(accountId)
  const toCur = currencyOf(toAccountId)
  // Transferencia entre monedas: pedimos cuánto llegó; lo estimamos con la tasa si la conocemos
  const cross = isTransfer && fromCur !== toCur
  const rTo = rateOf(toCur, main, profile.rates)
  const inMain = accountId ? toMain(amt, accountId) : 0
  const known = !!rTo && inMain > 0
  // Sin tasas guardadas, estimamos con la del mercado (el usuario puede escribir lo que llegó de verdad)
  const { suggestion: market } = useRateSuggestion(fromCur, toCur, cross && !known)
  const estimate =
    cross && amt > 0
      ? known
        ? Math.round((inMain / rTo) * 100) / 100
        : market
          ? Math.round(amt * market.rate * 100) / 100
          : undefined
      : undefined
  const toAmt = parseAmount(toAmount) || estimate || 0
  const valid =
    amt > 0 &&
    (isTransfer
      ? !!accountId && !!toAccountId && accountId !== toAccountId && (!cross || toAmt > 0)
      : !!categoryId && !!accountId)
  const color = MODES.find((m) => m.id === mode)!.color
  const accName = (id?: string) => accounts.find((a) => a.id === id)?.name ?? '—'

  const save = async () => {
    if (!valid || saving) return
    setSaving(true)
    const tx: Transaction = {
      id: e?.id ?? uid(),
      userId,
      type: mode,
      amount: amt,
      accountId: accountId!,
      toAccountId: isTransfer ? toAccountId : undefined,
      toAmount: cross ? toAmt : undefined,
      categoryId: isTransfer ? undefined : categoryId,
      date,
      note: note.trim() || undefined,
      createdAt: e?.createdAt ?? Date.now(),
      // Un movimiento que llegó por SMS sigue marcado como automático aunque se edite
      source: e?.source,
      // Lo que trajo el SMS del banco (saldos, hora, monto original) se conserva al editar
      bankBalance: e?.bankBalance,
      bankBalances: e?.bankBalances,
      bankKind: e?.bankKind,
      time: e?.time,
      origAmount: e?.origAmount,
      origCurrency: e?.origCurrency,
      oneOff: mode === 'gasto' && oneOff ? true : undefined,
    }
    if (!tx.oneOff) delete tx.oneOff
    for (const k of ['source', 'bankBalance', 'bankBalances', 'bankKind', 'time', 'origAmount', 'origCurrency'] as const) {
      if (tx[k] === undefined) delete tx[k]
    }
    await saveTransaction(tx, !e)
    navigator.vibrate?.([10, 40, 20])
    onClose()
  }

  // Borrar pide un segundo toque (el botón se vuelve "¿Eliminar?") para no borrar por error
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    if (!confirmDelete) return
    const t = setTimeout(() => setConfirmDelete(false), 3000)
    return () => clearTimeout(t)
  }, [confirmDelete])
  const remove = async () => {
    if (!e || saving) return
    if (!confirmDelete) {
      navigator.vibrate?.(10)
      setConfirmDelete(true)
      return
    }
    setSaving(true)
    await deleteTransaction(e.id)
    navigator.vibrate?.([20, 40, 20])
    celebrate.emit({ kind: 'info', text: 'Movimiento eliminado' })
    onClose()
  }

  const header = e && (
    <div className="flex items-center gap-2">
      <h2 className="min-w-0 flex-1 truncate text-lg font-extrabold">Editar movimiento</h2>
      {e.source === 'sms' && !confirmDelete && <span className="rounded-full bg-accent/20 px-2.5 py-1 text-[11px] font-black text-accent">📩 Del banco</span>}
      <motion.button
        type="button"
        whileTap={{ scale: 0.9 }}
        onClick={remove}
        aria-label="Eliminar movimiento"
        className={`flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full font-extrabold whitespace-nowrap transition-colors ${
          confirmDelete ? 'bg-bad px-4 text-sm text-white' : 'w-10 bg-bad/15 text-bad'
        }`}
      >
        <Trash2 size={18} />
        {confirmDelete && '¿Eliminar?'}
      </motion.button>
    </div>
  )

  if (isTransfer && active.length < 2) {
    return (
      <div className="flex flex-col gap-3">
        {header}
        <ModeTabs mode={mode} onChange={changeMode} />
        <p className="py-10 text-center text-muted">
          Necesitas al menos 2 cuentas para transferir.
          <br />
          Crea otra en la pestaña <b className="text-ink">Cuentas</b>.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {header}
      <ModeTabs mode={mode} onChange={changeMode} />

      {e?.origCurrency && e.origAmount !== undefined && (
        <p className="-mb-1 text-center text-xs font-bold text-muted">
          📩 El banco dijo {money(e.origAmount, { currency: e.origCurrency })}
          {e.amount > 0 ? '' : `: escribe cuánto fue en ${fromCur}`}
        </p>
      )}

      {/* Monto: desliza → ingreso, ← gasto */}
      {cross ? (
        <div className="flex flex-col gap-2">
          <CrossAmount label="Sale" code={fromCur} text={formatTyping(amount)} active={field === 'from'} onClick={() => setField('from')} />
          <CrossAmount
            label="Llega"
            code={toCur}
            text={toAmount ? formatTyping(toAmount) : estimate ? `≈ ${money(estimate, { currency: toCur })}` : '¿Cuánto llegó?'}
            muted={!toAmount}
            active={field === 'to'}
            onClick={() => setField('to')}
          />
          {!estimate && !toAmount && amt > 0 && (
            <p className="text-center text-xs text-muted">Escribe cuánto llegó: con eso la app aprende la tasa {fromCur}→{toCur}.</p>
          )}
        </div>
      ) : (
      <motion.div
        drag={isTransfer ? false : 'x'}
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.35}
        onDragEnd={(_, i) => {
          if (i.offset.x > 60) changeMode('ingreso')
          else if (i.offset.x < -60) changeMode('gasto')
        }}
        className="cursor-grab touch-pan-y text-center select-none"
      >
        <motion.p
          key={mode}
          initial={{ scale: 0.9, opacity: 0.4 }}
          animate={{ scale: 1, opacity: 1 }}
          className="text-5xl font-black tabular-nums"
          style={{ color }}
        >
          {mode === 'gasto' ? '−' : mode === 'ingreso' ? '+' : ''}
          <span className="mr-1 align-top text-2xl opacity-70">{currencySymbol(fromCur)}</span>
          {formatTyping(amount)}
          {fromCur !== main && <span className="ml-1 text-lg opacity-70">{fromCur}</span>}
        </motion.p>
        {!isTransfer && <p className="mt-1 text-xs text-muted">← gasto · desliza · ingreso →</p>}
      </motion.div>
      )}

      {isTransfer ? (
        <div className="flex flex-col gap-3">
          <AccountRow label="De" value={accountId} onChange={setAccountId} exclude={undefined} balances={balances} />
          <AccountRow label="A" value={toAccountId} onChange={setToAccountId} exclude={accountId} balances={balances} />
        </div>
      ) : (
        <CategoryPicker key={mode} kind={mode} value={categoryId} onChange={setCategoryId} usage={usage} />
      )}
      {mode === "gasto" && categoryId && fixedCats.has(categoryId) && (
        <p className="-mt-2 text-center text-xs font-bold text-muted">📌 Gasto fijo: se resta de lo que te queda y lo marca como pagado, pero no cuenta como “te pasaste” del límite de hoy.</p>
      )}

      <NumPad compact value={cross && field === 'to' ? toAmount : amount} onChange={cross && field === 'to' ? setToAmount : setAmount} />

      {/* Opciones que casi nunca hace falta tocar */}
      <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5">
        {!isTransfer && (
          <Chip active={showAccounts} onClick={() => setShowAccounts((s) => !s)} color="#2a2a42">
            💳 {accName(accountId)} <ChevronDown size={14} />
          </Chip>
        )}
        <Chip active={date === todayStr()} onClick={() => setDate(todayStr())}>
          Hoy
        </Chip>
        <Chip active={date === addDays(todayStr(), -1)} onClick={() => setDate(addDays(todayStr(), -1))}>
          Ayer
        </Chip>
        <label className="relative flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-card2 px-3.5 py-2 text-sm font-bold">
          📅 {date !== todayStr() && date !== addDays(todayStr(), -1) ? dayLabel(date) : 'Otra fecha'}
          <input
            type="date"
            value={date}
            max={todayStr()}
            onChange={(ev) => ev.target.value && setDate(ev.target.value)}
            className="absolute inset-0 opacity-0"
          />
        </label>
        <Chip active={showNote} onClick={() => setShowNote((s) => !s)} color="#2a2a42">
          ✏️ Nota
        </Chip>
        {mode === 'gasto' && (
          <Chip active={oneOff} onClick={() => setOneOff((s) => !s)} color="#2a2a42">
            1️⃣ Pago único
          </Chip>
        )}
      </div>
      {mode === 'gasto' && oneOff && (
        <p className="-mt-1 text-center text-xs font-bold text-muted">1️⃣ Pago único: se resta de lo que te queda, pero no cuenta como “te pasaste” ni en tus presupuestos.</p>
      )}

      <AnimatePresence>
        {!isTransfer && showAccounts && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <AccountRow
              label="Cuenta"
              value={accountId}
              onChange={(id) => {
                setAccountId(id)
                setShowAccounts(false)
              }}
              balances={balances}
            />
          </motion.div>
        )}
        {showNote && (
          <motion.input
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 48, opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            autoFocus={!e}
            value={note}
            onChange={(ev) => setNote(ev.target.value)}
            placeholder="Ej: almuerzo con el equipo"
            className="rounded-2xl border border-line bg-card2 px-4 font-semibold"
          />
        )}
      </AnimatePresence>

      {/* Al pie de la hoja, fuera del scroll: siempre a la vista y sin tapar nada */}
      <SheetFooter>
        <BigButton onClick={save} disabled={!valid || saving}>
          <span className="inline-flex items-center gap-2">
            <Check size={20} strokeWidth={3} />
            {e ? 'Guardar cambios' : 'Guardar'}
          </span>
        </BigButton>
      </SheetFooter>
    </div>
  )
}

function CrossAmount({
  label,
  code,
  text,
  active,
  muted,
  onClick,
}: {
  label: string
  code: string
  text: string
  active: boolean
  muted?: boolean
  onClick: () => void
}) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      animate={{ borderColor: active ? '#8b5cf6' : '#2a2a42' }}
      className="flex items-center gap-3 rounded-2xl border-2 bg-card2 px-4 py-3 text-left"
    >
      <span className="w-12 text-xs font-bold text-muted uppercase">{label}</span>
      <span className={`flex-1 truncate text-2xl font-black tabular-nums ${muted ? 'text-muted' : ''}`}>{text}</span>
      <span className="rounded-lg bg-white/10 px-2 py-1 text-xs font-black">{code}</span>
    </motion.button>
  )
}

/**
 * Ojo: la píldora NO usa layoutId. Una animación compartida (layoutId) dentro de una hoja que se cierra
 * deja la animación de salida colgada y el fondo invisible queda encima bloqueando toda la app.
 */
function ModeTabs({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const index = MODES.findIndex((m) => m.id === mode)
  return (
    <div className="relative grid grid-cols-3 rounded-2xl bg-card2 p-1">
      <motion.div
        className="absolute top-1 bottom-1 left-1 rounded-xl"
        style={{ width: 'calc((100% - 0.5rem) / 3)' }}
        initial={false}
        animate={{ x: `${index * 100}%`, background: MODES[index].color }}
        transition={{ type: 'spring', damping: 25, stiffness: 350 }}
      />
      {MODES.map((m) => (
        <button key={m.id} type="button" onClick={() => onChange(m.id)} className="relative py-2.5 text-sm font-extrabold">
          <span className={mode === m.id ? 'text-black' : 'text-muted'}>{m.label}</span>
        </button>
      ))}
    </div>
  )
}

function AccountRow({
  label,
  value,
  onChange,
  exclude,
  balances,
}: {
  label: string
  value?: string
  onChange: (id: string) => void
  exclude?: string
  balances: Map<string, number>
}) {
  const { accounts } = useData()
  const list = accounts.filter((a) => !a.archived && a.id !== exclude)
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold tracking-wider text-muted uppercase">{label}</p>
      <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5">
        {list.map((a) => (
          <Chip key={a.id} active={value === a.id} color={a.color} onClick={() => onChange(a.id)}>
            {a.isPrimary && '★ '}
            {a.name}
            <span className="font-semibold opacity-70">{money(balances.get(a.id) ?? 0, { currency: a.currency })}</span>
          </Chip>
        ))}
      </div>
    </div>
  )
}

/** Los pagos de deuda no se editan como gasto (eso rompería el saldo de la deuda): solo se ven o se eliminan. */
function DebtPaymentView({ tx, onClose }: { tx: Transaction; onClose: () => void }) {
  const { accounts, currencyOf, debts } = useData()
  const debt = debts.find((d) => d.id === tx.debtId)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        {tx.note ?? 'Pago'} a <b className="text-ink">{debt ? `${debt.emoji} ${debt.name}` : 'una deuda eliminada'}</b> desde{' '}
        <b className="text-ink">{accounts.find((a) => a.id === tx.accountId)?.name}</b>, {dayLabel(tx.date).toLowerCase()}:
      </p>
      <p className="text-center text-4xl font-black">{money(tx.amount, { currency: currencyOf(tx.accountId) })}</p>
      <p className="text-sm text-muted">
        Si lo eliminas, el dinero vuelve a la cuenta{debt ? ' y el saldo de la deuda sube de nuevo' : ''}.
      </p>
      <BigButton
        variant="danger"
        onClick={async () => {
          await deleteTransaction(tx.id)
          celebrate.emit({ kind: 'info', text: 'Pago eliminado' })
          onClose()
        }}
      >
        Eliminar pago
      </BigButton>
    </div>
  )
}

function AdjustmentView({ tx, onClose }: { tx: Transaction; onClose: () => void }) {
  const { accounts, currencyOf } = useData()
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        Ajuste en <b className="text-ink">{accounts.find((a) => a.id === tx.accountId)?.name}</b> el {dayLabel(tx.date)}:
      </p>
      <p className="text-center text-4xl font-black">{money(tx.amount, { sign: true, currency: currencyOf(tx.accountId) })}</p>
      <p className="text-sm text-muted">Los ajustes no cuentan como ingreso ni gasto. Si lo eliminas, el saldo vuelve a como estaba.</p>
      <BigButton
        variant="danger"
        onClick={async () => {
          await deleteTransaction(tx.id)
          onClose()
        }}
      >
        Eliminar ajuste
      </BigButton>
    </div>
  )
}
