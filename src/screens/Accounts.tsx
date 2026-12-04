import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useDragControls } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, Plus } from 'lucide-react'
import { useData } from '../lib/data'
import type { Account } from '../lib/db'
import { accountTypeOf } from '../lib/catalog'
import { currencyInfo, money } from '../lib/format'
import { savingsBalance } from '../lib/finance'
import { AnimatedMoney, Page } from '../components/ui'
import { useQuickAdd } from '../components/QuickAdd'
import { NewAccountSheet } from '../components/NewAccountSheet'

export function Accounts() {
  const { accounts, balances, toMain, main, missing, debts: allDebts, convert, profile } = useData()
  const navigate = useNavigate()
  const quickAdd = useQuickAdd()
  const [newOpen, setNewOpen] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [hoverId, setHoverId] = useState<string | null>(null)

  const active = accounts.filter((a) => !a.archived).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.createdAt - b.createdAt)
  const archived = accounts.filter((a) => a.archived)
  const total = active.reduce((s, a) => s + toMain(balances.get(a.id) ?? 0, a.id), 0)
  // Bolsillo de ahorro (virtual) y bolsillos de verdad: siguen siendo tuyos, pero no son para el día a día
  const inPockets = active.filter((a) => a.pocket).reduce((s, a) => s + toMain(balances.get(a.id) ?? 0, a.id), 0)
  const saved = savingsBalance(profile.savings) + inPockets
  const available = total - saved
  // Los bolsillos de una cuenta se ven debajo de ella (si su cuenta no está, salen solos)
  const top = active.filter((a) => !a.parentId || !active.some((p) => p.id === a.parentId))
  const pocketsOf = (id: string) => active.filter((a) => a.parentId === id)
  // Patrimonio neto = lo que tienes − lo que debes (en moneda principal)
  const debts = allDebts.reduce((s, d) => s + convert(d.balance, d.currency), 0)

  return (
    <Page>
      <h1 className="text-2xl font-black">Cuentas</h1>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-3xl bg-card p-4">
          <p className="text-xs font-bold text-muted uppercase">Disponible</p>
          <AnimatedMoney value={available} className="mt-1 block text-xl font-black tabular-nums" />
        </div>
        <div className="rounded-3xl bg-card p-4">
          <p className="text-xs font-bold text-muted uppercase">Patrimonio neto</p>
          <AnimatedMoney value={total - debts} className="mt-1 block text-xl font-black tabular-nums" />
        </div>
      </div>
      <motion.button
        type="button"
        whileTap={{ scale: 0.98 }}
        onClick={() => navigate('/ahorro')}
        className="mt-3 flex w-full items-center gap-3 rounded-3xl bg-card p-4 text-left"
      >
        <span className="grid flex-1 grid-cols-3 gap-2 tabular-nums">
          <span>
            <span className="block text-[11px] font-bold text-muted uppercase">Disponible</span>
            <span className="block font-black">{money(available)}</span>
          </span>
          <span>
            <span className="block text-[11px] font-bold text-muted uppercase">🐷 Apartado</span>
            <span className="block font-black text-good">{money(saved)}</span>
          </span>
          <span>
            <span className="block text-[11px] font-bold text-muted uppercase">Total</span>
            <span className="block font-black">{money(total)}</span>
          </span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-muted" />
      </motion.button>
      <p className="mt-2 text-center text-xs text-muted">
        Totales en {main}
        {missing.length > 0 && <span className="font-bold text-warn"> · sin tasa para {missing.join(', ')} (no se suman)</span>}
      </p>

      {active.length > 1 && (
        <p className="mt-5 text-center text-xs text-muted">Mantén presionada una cuenta y suéltala sobre otra para transferir 🔁</p>
      )}

      <div className="mt-3 flex flex-col gap-3">
        {top.map((a, i) => (
          <div key={a.id}>
            <AccountCard
              acc={a}
              index={i}
              balance={balances.get(a.id) ?? 0}
              highlighted={hoverId === a.id}
              onHover={setHoverId}
              onDropOn={(toId) => quickAdd({ mode: 'transferencia', fromId: a.id, toId })}
            />
            {pocketsOf(a.id).length > 0 && (
              <div className="mx-3 -mt-2 overflow-hidden rounded-b-3xl bg-card pt-2">
                {pocketsOf(a.id).map((pk) => (
                  <button
                    key={pk.id}
                    type="button"
                    data-account-id={pk.id}
                    onClick={() => navigate(`/cuentas/${pk.id}`)}
                    className={`flex min-h-11 w-full items-center gap-2 border-b border-white/5 px-4 py-2 text-left text-sm last:border-0 ${hoverId === pk.id ? 'bg-white/10' : ''}`}
                  >
                    <span>👛</span>
                    <span className="flex-1 truncate font-bold">{pk.name}</span>
                    <span className="font-extrabold tabular-nums">{money(balances.get(pk.id) ?? 0, { currency: pk.currency })}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={() => setNewOpen(true)}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-line py-5 font-extrabold text-muted"
      >
        <Plus size={20} /> Nueva cuenta
      </motion.button>

      {archived.length > 0 && (
        <div className="mt-6">
          <button type="button" onClick={() => setShowArchived((s) => !s)} className="text-sm font-bold text-muted">
            {showArchived ? '▾' : '▸'} Archivadas ({archived.length})
          </button>
          <AnimatePresence>
            {showArchived && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="mt-2 flex flex-col gap-2 opacity-60">
                {archived.map((a, i) => (
                  <AccountCard key={a.id} acc={a} index={i} balance={balances.get(a.id) ?? 0} draggable={false} />
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      <NewAccountSheet open={newOpen} onClose={() => setNewOpen(false)} />
    </Page>
  )
}

function findDropTarget(x: number, y: number, selfId: string) {
  for (const el of document.elementsFromPoint(x, y)) {
    const card = el.closest('[data-account-id]')
    const id = card?.getAttribute('data-account-id')
    if (id && id !== selfId) return id
  }
  return null
}

function AccountCard({
  acc,
  index,
  balance,
  highlighted,
  onHover,
  onDropOn,
  draggable = true,
}: {
  acc: Account
  index: number
  balance: number
  highlighted?: boolean
  onHover?: (id: string | null) => void
  onDropOn?: (toId: string) => void
  draggable?: boolean
}) {
  const navigate = useNavigate()
  const { main, toMain } = useData()
  const controls = useDragControls()
  const timer = useRef<number | undefined>(undefined)
  const dragging = useRef(false)
  const moved = useRef(false)
  const ref = useRef<HTMLDivElement>(null)
  const [lifted, setLifted] = useState(false)
  const t = accountTypeOf(acc.type)

  // Mientras se arrastra, bloquea el scroll táctil de la página
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const block = (e: TouchEvent) => {
      if (dragging.current) e.preventDefault()
    }
    el.addEventListener('touchmove', block, { passive: false })
    return () => el.removeEventListener('touchmove', block)
  }, [])

  const cancelTimer = () => window.clearTimeout(timer.current)

  return (
    <motion.div
      ref={ref}
      data-account-id={acc.id}
      initial={{ opacity: 0, y: 20 }}
      animate={{
        opacity: 1,
        y: 0,
        scale: lifted ? 1.05 : highlighted ? 0.97 : 1,
        rotate: lifted ? -2 : 0,
        boxShadow: highlighted ? '0 0 0 3px #f4f4fb' : '0 10px 30px rgba(0,0,0,.35)',
      }}
      transition={{ delay: index * 0.05, type: 'spring', damping: 20, stiffness: 260 }}
      drag={draggable}
      dragControls={controls}
      dragListener={false}
      dragSnapToOrigin
      onPointerDown={(e) => {
        if (!draggable) return
        moved.current = false
        cancelTimer()
        timer.current = window.setTimeout(() => {
          dragging.current = true
          setLifted(true)
          navigator.vibrate?.(25)
          controls.start(e)
        }, 350)
      }}
      onPointerUp={cancelTimer}
      onPointerCancel={cancelTimer}
      onDrag={(_, info) => {
        moved.current = true
        onHover?.(findDropTarget(info.point.x - window.scrollX, info.point.y - window.scrollY, acc.id))
      }}
      onDragEnd={(_, info) => {
        dragging.current = false
        setLifted(false)
        onHover?.(null)
        const target = findDropTarget(info.point.x - window.scrollX, info.point.y - window.scrollY, acc.id)
        if (target) onDropOn?.(target)
      }}
      onClick={() => {
        if (!moved.current && !dragging.current) navigate(`/cuentas/${acc.id}`)
      }}
      onContextMenu={(e) => e.preventDefault()}
      style={{ background: `linear-gradient(135deg, ${acc.color}, ${acc.color}88 70%, #161625)`, zIndex: lifted ? 20 : 1 }}
      className="relative flex cursor-pointer items-center gap-4 overflow-hidden rounded-3xl p-5 select-none"
    >
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/15 text-2xl">{t.emoji}</div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-extrabold text-white">
          {acc.isPrimary && <span className="text-yellow-300">★ </span>}
          {acc.name}
        </p>
        <p className="text-xs font-semibold text-white/70">
          {acc.isPrimary ? 'Principal · ' : acc.pocket ? '👛 Bolsillo · ' : ''}
          {t.label} · {currencyInfo(acc.currency).flag} {acc.currency}
        </p>
      </div>
      <div className="text-right">
        <AnimatedMoney value={balance} currency={acc.currency} className="block text-lg font-black text-white tabular-nums" />
        {acc.currency !== main && toMain(1, acc.id) > 0 && (
          <span className="text-xs font-bold text-white/70">≈ {money(toMain(balance, acc.id))}</span>
        )}
      </div>
    </motion.div>
  )
}
