import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useMotionValue, useTransform } from 'framer-motion'
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { useData } from '../lib/data'
import type { Transaction, TxType } from '../lib/db'
import { categoryOf } from '../lib/catalog'
import { addDays, dayLabel, money, monthLabel, parseDate, todayStr, uid } from '../lib/format'
import { payPeriod } from '../lib/finance'
import { byMerchant, changePct, merchantKey } from '../lib/spending'

/** "2026-11-25" → "25 nov" */
const shortDay = (s: string) => parseDate(s).toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '')
import { deleteTransaction, restoreTransaction, saveTransaction } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { Chip, Empty, Page } from '../components/ui'
import { TxRow } from '../components/TxRow'
import { useQuickAdd } from '../components/QuickAdd'
import { FEATURES } from '../lib/features'

type TypeFilter = 'todos' | 'gasto' | 'ingreso' | 'transferencia' | 'pago_deuda'
type DonutKind = 'todo' | 'gasto' | 'ingreso'
/** Un trozo de la dona */
interface Seg {
  id: string
  value: number
  color: string
  emoji: string
  name: string
}

export function Movements() {
  const { txs, accounts, toMain, main, currencyOf, profile } = useData()
  const custom = profile.customCategories
  /** Categoría ya resuelta de un movimiento (ids borrados o desconocidos → "Otros") */
  const catOf = (t: Transaction) => categoryOf(t.categoryId, custom, t.type === 'ingreso' ? 'ingreso' : 'gasto')
  const quickAdd = useQuickAdd()
  // Qué rango se ve: el periodo de sueldo (de día de pago a día de pago, como Inicio) o el mes calendario.
  // `anchor` es cualquier día dentro del rango.
  const hasPayday = !!profile.payday && profile.payday !== 1
  const [byMonth, setByMonth] = useState(false)
  const [anchor, setAnchor] = useState(todayStr)
  const range = useMemo(() => payPeriod(byMonth || !hasPayday ? undefined : profile.payday, anchor), [byMonth, hasPayday, profile.payday, anchor])
  const [type, setType] = useState<TypeFilter>('todos')
  const [cat, setCatRaw] = useState<string | undefined>()
  /** Comercio elegido dentro de la categoría (clave de merchantKey) */
  const [merchant, setMerchant] = useState<string | undefined>()
  const setCat = (id: string | undefined) => {
    setCatRaw(id)
    setMerchant(undefined)
  }
  /** Qué muestra la dona: gastos o ingresos por categoría */
  const [donutKind, setDonutKind] = useState<DonutKind>('todo')
  const [acc, setAcc] = useState<string | undefined>()
  const [q, setQ] = useState('')
  const [undo, setUndo] = useState<Transaction | null>(null)
  const undoTimer = useRef<number | undefined>(undefined)

  const monthKey = `${range.start}_${range.end}`
  const monthTxs = useMemo(() => txs.filter((t) => t.date >= range.start && t.date <= range.end), [txs, range])
  const rangeLabel =
    byMonth || !hasPayday
      ? monthLabel(parseDate(range.start))
      : `${shortDay(range.start)} – ${shortDay(range.end)}${range.end.slice(0, 4) !== todayStr().slice(0, 4) ? ` ${range.end.slice(0, 4)}` : ''}`

  const summary = useMemo(() => {
    let inc = 0
    let exp = 0
    let debt = 0
    let foreign = false
    const byCat = { gasto: new Map<string, number>(), ingreso: new Map<string, number>() }
    for (const t of monthTxs) {
      // Todo se suma en la moneda principal
      const v = toMain(t.amount, t.accountId)
      if (currencyOf(t.accountId) !== main && t.type !== 'transferencia') foreign = true
      if (t.type === 'pago_deuda') debt += v
      if (t.type === 'gasto' || t.type === 'ingreso') {
        if (t.type === 'gasto') exp += v
        else inc += v
        const id = catOf(t).id
        byCat[t.type].set(id, (byCat[t.type].get(id) ?? 0) + v)
      }
    }
    const toSegments = (m: Map<string, number>): Seg[] =>
      [...m.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([id, v]) => {
          const c = categoryOf(id, custom)
          return { id, value: v, color: c.color, emoji: c.emoji, name: c.name }
        })
    // Vista "Todo": el mes completo en una dona (los ids con "k:" son tipos, no categorías)
    const todo: Seg[] = [
      { id: 'k:ingreso', value: inc, color: '#34d399', emoji: '💰', name: 'Ingresos' },
      { id: 'k:gasto', value: exp, color: '#f87171', emoji: '💸', name: 'Gastos' },
      { id: 'k:pago_deuda', value: debt, color: '#fbbf24', emoji: '📉', name: 'Pagos de deuda' },
    ].filter((s) => s.value > 0)
    return { inc, exp, debt, foreign, segments: { todo, gasto: toSegments(byCat.gasto), ingreso: toSegments(byCat.ingreso) } }
  }, [monthTxs, toMain, currencyOf, main, custom])

  // Periodo anterior (mismo tipo de rango), para comparar gastos por categoría
  const prev = useMemo(() => {
    const r = payPeriod(byMonth || !hasPayday ? undefined : profile.payday, addDays(range.start, -1))
    // Periodo en curso: se compara con el anterior hasta el mismo día (día 10 contra día 10), no con el anterior completo
    const today = todayStr()
    const partial = today < range.end
    let end = r.end
    if (partial) {
      const elapsed = Math.round((parseDate(today).getTime() - parseDate(range.start).getTime()) / 864e5)
      const cut = addDays(r.start, elapsed)
      if (cut < end) end = cut
    }
    const byCat = new Map<string, number>()
    let exp = 0
    for (const t of txs) {
      if (t.type !== 'gasto' || t.date < r.start || t.date > end) continue
      const v = toMain(t.amount, t.accountId)
      exp += v
      const id = catOf(t).id
      byCat.set(id, (byCat.get(id) ?? 0) + v)
    }
    return { exp, byCat, partial }
  }, [txs, range, byMonth, hasPayday, profile.payday, toMain, custom])
  const expChange = changePct(summary.exp, prev.exp)

  // Comercios de la categoría elegida (respeta tipo y cuenta, no la búsqueda)
  const catTxs = useMemo(
    () =>
      cat
        ? monthTxs.filter(
            (t) => (t.type === 'gasto' || t.type === 'ingreso') && catOf(t).id === cat && (!acc || t.accountId === acc) && (type === 'todos' || t.type === type),
          )
        : [],
    [monthTxs, cat, acc, type, custom],
  )
  const merchants = useMemo(() => byMerchant(catTxs, (t) => toMain(t.amount, t.accountId)), [catTxs, toMain])
  const catIsIncome = catTxs.length > 0 && catTxs.every((t) => t.type === 'ingreso')

  const segments = summary.segments[donutKind]
  const donutTotal = segments.reduce((s, x) => s + x.value, 0)
  const balance = summary.inc - summary.exp - summary.debt
  /** Cambia la vista de la dona y filtra la lista al mismo tipo */
  const showKind = (k: DonutKind) => {
    setDonutKind(k)
    setCat(undefined)
    setType(k === 'todo' ? 'todos' : k)
  }
  const onSegment = (id: string) => {
    if (!id.startsWith('k:')) return setCat(id === cat ? undefined : id)
    const kind = id.slice(2) as 'ingreso' | 'gasto' | 'pago_deuda'
    if (kind === 'pago_deuda') setType(type === 'pago_deuda' ? 'todos' : 'pago_deuda')
    else showKind(kind)
  }

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return monthTxs.filter((t) => {
      if (type !== 'todos' && t.type !== (type as TxType)) return false
      if (cat && ((t.type !== 'gasto' && t.type !== 'ingreso') || catOf(t).id !== cat)) return false
      if (acc && t.accountId !== acc && t.toAccountId !== acc) return false
      if (merchant !== undefined && merchantKey(t.note) !== merchant) return false
      if (ql) {
        const hay = `${t.note ?? ''} ${t.categoryId ? catOf(t).name : ''} ${t.amount}`.toLowerCase()
        if (!hay.includes(ql)) return false
      }
      return true
    })
  }, [monthTxs, type, cat, acc, q, custom, merchant])

  // Al cambiar de periodo, el comercio elegido puede no existir: se suelta
  useEffect(() => setMerchant(undefined), [monthKey])

  const groups = useMemo(() => {
    const m = new Map<string, Transaction[]>()
    for (const t of filtered) m.set(t.date, [...(m.get(t.date) ?? []), t])
    return [...m.entries()]
  }, [filtered])

  const shiftMonth = (n: number) => {
    const next = n < 0 ? addDays(range.start, -1) : addDays(range.end, 1)
    if (next > todayStr()) return
    setAnchor(next)
  }

  const remove = async (tx: Transaction) => {
    navigator.vibrate?.(15)
    await deleteTransaction(tx.id)
    setUndo(tx)
    window.clearTimeout(undoTimer.current)
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000)
  }

  const duplicate = async (tx: Transaction) => {
    navigator.vibrate?.(15)
    await saveTransaction({ ...tx, id: uid(), date: todayStr(), createdAt: Date.now() }, true)
    celebrate.emit({ kind: 'info', text: 'Duplicado para hoy' })
  }

  useEffect(() => () => window.clearTimeout(undoTimer.current), [])

  return (
    <Page>
      <h1 className="text-2xl font-black">Movimientos</h1>

      {/* Resumen del mes: desliza para cambiar de mes */}
      <motion.div
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.25}
        onDragEnd={(_, i) => {
          if (i.offset.x < -50) shiftMonth(1)
          else if (i.offset.x > 50) shiftMonth(-1)
        }}
        className="mt-4 cursor-grab touch-pan-y rounded-3xl bg-card p-4 select-none"
      >
        <div className="flex items-center justify-between">
          <button type="button" onClick={() => shiftMonth(-1)} className="p-2.5 text-muted" aria-label={byMonth || !hasPayday ? 'Mes anterior' : 'Sueldo anterior'}>
            <ChevronLeft />
          </button>
          <AnimatePresence mode="wait">
            <motion.p key={monthKey} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="text-center font-extrabold">
              {rangeLabel}
            </motion.p>
          </AnimatePresence>
          <button
            type="button"
            onClick={() => shiftMonth(1)}
            disabled={range.end >= todayStr()}
            className="p-2.5 text-muted disabled:opacity-25"
            aria-label={byMonth || !hasPayday ? 'Mes siguiente' : 'Sueldo siguiente'}>
            <ChevronRight />
          </button>
        </div>
        {hasPayday && (
          <div className="mt-1 flex justify-center gap-1 text-[11px] font-bold" onPointerDown={(e) => e.stopPropagation()}>
            {(
              [
                [false, `Por sueldo (día ${profile.payday})`],
                [true, 'Por mes'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={label}
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setByMonth(m)
                  setAnchor(todayStr())
                }}
                aria-pressed={byMonth === m}
                className={`min-h-9 rounded-full px-3 py-1.5 ${byMonth === m ? 'bg-white/10 text-ink' : 'text-muted'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {/* Vista de la dona: todo el mes o el detalle por categoría */}
        <div className="mt-3 grid grid-cols-3 gap-1 rounded-2xl bg-card2 p-1" onPointerDown={(e) => e.stopPropagation()}>
          {(
            [
              ['todo', 'Todo'],
              ['gasto', 'Gastos'],
              ['ingreso', 'Ingresos'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                showKind(k)
              }}
              className={`rounded-xl py-1.5 text-xs font-extrabold transition-colors ${donutKind === k ? 'bg-accent text-white' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-3 flex items-center gap-4">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={donutKind}
              initial={{ rotate: -90, scale: 0.8, opacity: 0 }}
              animate={{ rotate: 0, scale: 1, opacity: 1 }}
              exit={{ rotate: 90, scale: 0.8, opacity: 0 }}
              transition={{ duration: 0.25 }}
            >
              <Donut
                segments={segments}
                total={donutTotal}
                centerLabel={donutKind === 'todo' ? 'ENTRÓ − SALIÓ' : donutKind === 'gasto' ? 'GASTOS' : 'INGRESOS'}
                centerValue={
                  donutKind === 'todo' ? (
                    <span className={balance >= 0 ? 'text-good' : 'text-bad'}>{money(balance, { sign: true })}</span>
                  ) : (
                    money(donutTotal)
                  )
                }
                selected={donutKind === 'todo' ? (type === 'pago_deuda' ? 'k:pago_deuda' : undefined) : cat}
                onSelect={onSegment}
              />
            </motion.div>
          </AnimatePresence>
          <div className="flex flex-1 flex-col gap-1 text-sm">
            <Stat label="Ingresos" value={summary.inc} color="text-good" active={donutKind === 'ingreso'} onClick={() => showKind('ingreso')} />
            <Stat label="Gastos" value={summary.exp} color="text-bad" active={donutKind === 'gasto'} onClick={() => showKind('gasto')} />
            {(FEATURES.debts || summary.debt > 0) && (
              <Stat
                label="Pagos de deuda"
                value={summary.debt}
                color="text-warn"
                active={type === 'pago_deuda'}
                onClick={() => onSegment('k:pago_deuda')}
              />
            )}
          </div>
        </div>
        {donutKind === 'todo' && <p className="mt-2 text-center text-xs text-muted">No resta tu ahorro. Lo que te queda está en Inicio.</p>}

        {/* Gastos: cada categoría con su monto y cómo va frente al periodo anterior — tocar filtra la lista */}
        {donutKind === 'gasto' && segments.length > 0 && (
          <div className="mt-3" onPointerDown={(e) => e.stopPropagation()}>
            {expChange !== undefined && (
              <p className="mb-2 text-center text-sm">
                Gastaste{' '}
                <span className={`font-extrabold ${expChange > 0 ? 'text-bad' : 'text-good'}`}>
                  {expChange === 0 ? 'lo mismo' : `${Math.abs(expChange)}% ${expChange > 0 ? 'más' : 'menos'}`}
                </span>{' '}
                {prev.partial ? 'que a esta altura del' : 'que el'} {byMonth || !hasPayday ? 'mes anterior' : 'sueldo anterior'}
              </p>
            )}
            <div className="flex flex-col gap-1">
              {segments.map((s) => {
                const ch = prev.exp > 0 ? changePct(s.value, prev.byCat.get(s.id) ?? 0) : undefined
                const isNew = prev.exp > 0 && !prev.byCat.get(s.id)
                return (
                  <motion.button
                    key={s.id}
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    onClick={(e) => {
                      e.stopPropagation()
                      onSegment(s.id)
                    }}
                    aria-pressed={cat === s.id}
                    className={`flex min-h-11 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-sm transition-opacity ${
                      cat === s.id ? 'bg-white/10' : ''
                    } ${cat && cat !== s.id ? 'opacity-40' : ''}`}
                  >
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full" style={{ background: s.color + '33' }}>
                      {s.emoji}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-bold">
                      {s.name} <span className="font-semibold text-muted">{pct(s.value, donutTotal)}</span>
                    </span>
                    <span className="text-right">
                      <span className="block font-extrabold tabular-nums">{money(s.value)}</span>
                      {isNew ? (
                        <span className="block text-[11px] font-bold text-muted">nuevo</span>
                      ) : ch !== undefined && ch !== 0 ? (
                        <span className={`block text-[11px] font-bold ${ch > 0 ? 'text-bad' : 'text-good'}`}>
                          {ch > 0 ? '▲' : '▼'} {Math.abs(ch)}%
                        </span>
                      ) : null}
                    </span>
                  </motion.button>
                )
              })}
            </div>
            {prev.exp > 0 && (
              <p className="mt-1 text-center text-[11px] text-muted">▲▼ frente al periodo anterior{prev.partial ? ' a esta misma altura' : ''}</p>
            )}
          </div>
        )}

        {/* Leyenda: cada categoría con su % — tocar filtra la lista */}
        {donutKind !== 'gasto' && segments.length > 0 && (
          <div className="no-scrollbar -mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4">
            {segments.map((s) => (
              <motion.button
                key={s.id}
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={(e) => {
                  e.stopPropagation()
                  onSegment(s.id)
                }}
                className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold transition-opacity ${
                  cat && cat !== s.id ? 'opacity-40' : ''
                }`}
                style={{ background: s.color + '33' }}
              >
                {s.emoji} {s.name} <span className="text-muted">{pct(s.value, donutTotal)}</span>
              </motion.button>
            ))}
          </div>
        )}
        {summary.foreign && <p className="mt-2 text-center text-xs text-muted">Montos en otras monedas convertidos a {main}</p>}
      </motion.div>

      {/* Filtros */}
      <div className="relative mt-4">
        <Search size={18} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar por nota, categoría o monto"
          aria-label="Buscar movimientos"
          className="w-full rounded-2xl border border-line bg-card py-3 pr-4 pl-10 font-semibold"
        />
      </div>
      <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
        {(
          [
            ['todos', 'Todos'],
            ['gasto', 'Gastos'],
            ['ingreso', 'Ingresos'],
            ['transferencia', 'Transferencias'],
            ['pago_deuda', 'Pagos de deuda'],
          ] as const
        )
          .filter(([id]) => id !== 'pago_deuda' || FEATURES.debts || summary.debt > 0)
          .map(([id, label]) => (
          <Chip key={id} active={type === id} onClick={() => setType(id)}>
            {label}
          </Chip>
        ))}
        {accounts.length > 1 &&
          accounts.map((a) => (
            <Chip key={a.id} active={acc === a.id} color={a.color} onClick={() => setAcc(acc === a.id ? undefined : a.id)}>
              💳 {a.name}
            </Chip>
          ))}
      </div>
      <AnimatePresence>
        {cat && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-2">
            <Chip active color={categoryOf(cat, custom).color} onClick={() => setCat(undefined)}>
              {categoryOf(cat, custom).emoji} {categoryOf(cat, custom).name} <X size={14} />
            </Chip>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Dentro de la categoría: dónde se fue la plata, por comercio. Tocar uno deja solo sus pagos. */}
      {cat && merchants.length > 0 && (
        <div className="mt-3 rounded-3xl bg-card p-3">
          <p className="mb-1 px-1 text-xs font-extrabold text-muted">
            {catIsIncome ? 'DE DÓNDE ENTRÓ' : 'DÓNDE SE FUE'} · {categoryOf(cat, custom).name.toUpperCase()}
          </p>
          <div className="flex flex-col">
            {merchants.slice(0, 8).map((m) => {
              const total = merchants.reduce((s, x) => s + x.total, 0)
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMerchant(merchant === m.key ? undefined : m.key)}
                  aria-pressed={merchant === m.key}
                  className={`relative flex min-h-11 items-center gap-2 overflow-hidden rounded-xl px-2 py-1.5 text-left text-sm ${merchant === m.key ? 'bg-white/10' : ''} ${
                    merchant !== undefined && merchant !== m.key ? 'opacity-40' : ''
                  }`}
                >
                  <span
                    className="absolute inset-y-1 left-0 rounded-xl opacity-15"
                    style={{ width: `${(m.total / total) * 100}%`, background: categoryOf(cat, custom).color }}
                  />
                  <span className="relative min-w-0 flex-1 truncate font-bold">{m.name}</span>
                  <span className="relative text-xs text-muted">
                    {m.count} {m.count === 1 ? 'vez' : 'veces'}
                  </span>
                  <span className="relative font-extrabold tabular-nums">{money(m.total)}</span>
                </button>
              )
            })}
            {merchants.length > 8 && (
              <p className="px-2 pt-1 text-xs text-muted">
                y {merchants.length - 8} más por {money(merchants.slice(8).reduce((s, x) => s + x.total, 0))}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Lista agrupada por día */}
      {groups.length === 0 ? (
        <Empty emoji="🔎" title="Nada por aquí" text={monthTxs.length ? 'Prueba quitando algún filtro.' : 'No hay movimientos en estas fechas.'} />
      ) : (
        <>
          <p className="mt-4 text-center text-xs text-muted">← desliza para borrar · desliza para duplicar →</p>
          {groups.map(([date, list]) => {
            const net = list.reduce((s, t) => {
              const v = toMain(t.amount, t.accountId)
              return s + (t.type === 'ingreso' ? v : t.type === 'gasto' || t.type === 'pago_deuda' ? -v : 0)
            }, 0)
            return (
              <div key={date} className="mt-4">
                <div className="mb-2 flex justify-between px-1 text-sm">
                  <span className="font-extrabold capitalize">{dayLabel(date)}</span>
                  <span className={`font-bold tabular-nums ${net >= 0 ? 'text-good' : 'text-muted'}`}>{money(net, { sign: true })}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <AnimatePresence initial={false}>
                    {list.map((tx) => (
                      <SwipeRow key={tx.id} tx={tx} onDelete={() => remove(tx)} onDuplicate={() => duplicate(tx)} onTap={() => quickAdd({ edit: tx })} />
                    ))}
                  </AnimatePresence>
                </div>
              </div>
            )
          })}
        </>
      )}

      {/* Deshacer */}
      <AnimatePresence>
        {undo && (
          <motion.div
            initial={{ y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 80, opacity: 0 }}
            className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+96px)] z-30 mx-auto flex max-w-sm items-center justify-between rounded-2xl bg-ink px-4 py-3 font-bold text-bg shadow-2xl"
          >
            Movimiento borrado
            <button
              type="button"
              className="font-black text-accent"
              onClick={async () => {
                await restoreTransaction(undo)
                setUndo(null)
              }}
            >
              Deshacer
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </Page>
  )
}

/** Porcentaje legible: un monto real nunca se muestra como "0%" */
function pct(value: number, total: number) {
  const p = (value / total) * 100
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`
}

function Stat({
  label,
  value,
  color,
  active,
  onClick,
}: {
  label: string
  value: number
  color: string
  active?: boolean
  onClick?: () => void
}) {
  return (
    <motion.button
      type="button"
      disabled={!onClick}
      whileTap={onClick ? { scale: 0.96 } : undefined}
      onClick={(e) => {
        e.stopPropagation()
        onClick?.()
      }}
      className={`flex justify-between gap-2 rounded-xl px-2 py-1.5 text-left transition-colors ${
        active ? 'bg-white/10' : ''
      } ${onClick ? '' : 'cursor-default'}`}
    >
      <span className={active ? 'font-bold text-ink' : 'text-muted'}>
        {active && '● '}
        {label}
      </span>
      <span className={`font-extrabold tabular-nums ${color}`}>{money(value)}</span>
    </motion.button>
  )
}

function Donut({
  segments,
  total,
  centerLabel,
  centerValue,
  selected,
  onSelect,
}: {
  segments: Seg[]
  total: number
  centerLabel: string
  centerValue: React.ReactNode
  selected?: string
  onSelect: (id: string) => void
}) {
  const size = 112
  const stroke = 16
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  let acc = 0
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,.06)" strokeWidth={stroke} fill="none" />
        {segments.map((s) => {
          const len = (s.value / total) * c
          const gap = segments.length > 1 ? 2 : 0
          const el = (
            <motion.circle
              key={s.id}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(len - gap, 0.1)} ${c}`}
              strokeDashoffset={-acc}
              initial={{ opacity: 0 }}
              animate={{ opacity: selected && selected !== s.id ? 0.25 : 1, strokeWidth: selected === s.id ? stroke + 4 : stroke }}
              onClick={(e) => {
                e.stopPropagation()
                onSelect(s.id)
              }}
              className="cursor-pointer"
            />
          )
          acc += len
          return el
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        {selected && segments.some((s) => s.id === selected) ? (
          <span className="text-2xl">{segments.find((s) => s.id === selected)?.emoji}</span>
        ) : (
          <span className="text-[10px] font-bold text-muted">
            {centerLabel}
            <br />
            <span className="text-xs text-ink">{centerValue}</span>
          </span>
        )}
      </div>
    </div>
  )
}

function SwipeRow({ tx, onDelete, onDuplicate, onTap }: { tx: Transaction; onDelete: () => void; onDuplicate: () => void; onTap: () => void }) {
  const x = useMotionValue(0)
  const delOpacity = useTransform(x, [-110, -30], [1, 0])
  const dupOpacity = useTransform(x, [30, 110], [0, 1])
  return (
    <motion.div layout initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, height: 0, x: -300 }} className="relative overflow-hidden rounded-2xl">
      <div className="absolute inset-0 flex items-center justify-between px-5 font-extrabold">
        <motion.span style={{ opacity: dupOpacity }} className="text-accent">
          📋 Duplicar
        </motion.span>
        <motion.span style={{ opacity: delOpacity }} className="text-bad">
          Borrar 🗑️
        </motion.span>
      </div>
      <motion.div
        style={{ x }}
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.6}
        onDragEnd={(_, i) => {
          if (i.offset.x < -110) onDelete()
          else if (i.offset.x > 110) onDuplicate()
        }}
        onTap={onTap}
        className="relative cursor-pointer bg-card"
      >
        <TxRow tx={tx} />
      </motion.div>
    </motion.div>
  )
}
