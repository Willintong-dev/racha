import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, ChevronRight, LogOut } from 'lucide-react'
import { useData } from '../lib/data'
import { useAuth } from '../lib/auth'
import { db, type CustomCategory, type MonthlyItem, type Profile as ProfileT } from '../lib/db'
import { DEBT_PRESETS, FIXED_PRESETS } from '../lib/catalog'
import { VISIBLE_ACHIEVEMENTS, FREEZE_MAX, freezesOf, isUnlocked, WARDROBE } from '../lib/game'
import { monthlyDebtTotal, payPeriod, savingsBalance, suggestedDailyLimit, sumItems } from '../lib/finance'
import { currencyInfo, currencySymbol, formatTyping, money, parseAmount, parseDate, todayStr } from '../lib/format'
import { celebrate } from '../lib/celebrate'
import { changeMainCurrency, saveCustomCategory, setPayday, setRate } from '../lib/actions'
import { PaydayPicker } from '../components/PaydayPicker'
import { Avatar, BigButton, Chip, NumPad, Page, Sheet, XpBar } from '../components/ui'
import { RateInput, useRateSuggestion } from '../components/currency'
import { rateLabel } from '../lib/fx'
import { MonthlyItems } from '../components/MonthlyItems'
import { SyncBadge } from '../lib/syncProvider'
import { getFaceLock, newWidgetCode, savedWidgetCode, setFaceLock, useWidgetData } from '../lib/widget'
import { isNativeIOS } from '../lib/smsCapture'

export function Profile() {
  const { profile, userId, accounts, main } = useData()
  const { signOut, mode, user } = useAuth()
  const navigate = useNavigate()
  const [limitOpen, setLimitOpen] = useState(false)
  const [incomeOpen, setIncomeOpen] = useState(false)
  const [paydayOpen, setPaydayOpen] = useState(false)
  const [itemsOpen, setItemsOpen] = useState<'debts' | 'fixed' | null>(null)
  /** Tras editar deudas o gastos fijos, ofrecemos actualizar el límite (nunca lo cambiamos solos) */
  const [offerLimit, setOfferLimit] = useState(false)
  const debtsMonthly = useDebtsMonthly()
  const suggestedNow = suggestedLimitFor(profile, debtsMonthly)
  const [freezeInfo, setFreezeInfo] = useState(false)
  const [rateFor, setRateFor] = useState<string | null>(null)
  const [faceLock, setFaceLockState] = useState(false)
  const [widgetOpen, setWidgetOpen] = useState(false)
  useEffect(() => {
    void getFaceLock().then(setFaceLockState)
  }, [])

  const { streak, look, level: lvl, limitOf } = useData()
  // Con ingreso mensual el límite de cada día se calcula solo (lo libre que queda ÷ días hasta el próximo pago)
  const autoLimit = profile.monthlyIncome ? limitOf(todayStr()) : undefined
  // Monedas que usas en tus cuentas activas
  const used = [...new Set([main, ...accounts.filter((a) => !a.archived).map((a) => a.currency)])]
  const foreign = used.filter((c) => c !== main)

  return (
    <Page>
      <button type="button" onClick={() => navigate(-1)} className="-ml-2 p-2 text-muted" aria-label="Volver">
        <ArrowLeft />
      </button>

      <div className="flex flex-col items-center text-center">
        <motion.div animate={{ y: [0, -6, 0] }} transition={{ repeat: Infinity, duration: 3 }}>
          <Avatar index={profile.avatar} size={110} look={look} onClick={() => navigate('/perfil/vestidor')} />
        </motion.div>
        <p className="mt-1 text-xs text-muted">Toca tu avatar para vestirlo</p>
        <p className="mt-3 text-2xl font-black">{profile.name}</p>
        <p className="text-sm text-muted">{user?.email}</p>
        <div className="mt-4 w-full max-w-xs">
          <div className="mb-1 flex justify-between text-sm font-bold">
            <span className="text-accent">Nivel {lvl.level}</span>
            <span className="text-muted">
              {lvl.into} / {lvl.needed} XP
            </span>
          </div>
          <XpBar into={lvl.into} needed={lvl.needed} className="h-3" />
        </div>
      </div>

      <div className="mt-6 grid grid-cols-3 gap-3 text-center">
        <Stat emoji="🔥" value={streak.current} label="Racha" />
        <Stat emoji="🏆" value={streak.best} label="Mejor racha" />
        <Stat emoji="⭐" value={profile.xp} label="XP total" />
      </div>

      {/* Juego: logros, vestidor y congeladores */}
      <div className="mt-3 grid grid-cols-3 gap-3 text-center">
        <GameTile
          emoji="🏅"
          title="Logros"
          value={`${VISIBLE_ACHIEVEMENTS.filter((a) => profile.achievements?.[a.id]).length}/${VISIBLE_ACHIEVEMENTS.length}`}
          onClick={() => navigate('/perfil/logros')}
        />
        <GameTile
          emoji="👕"
          title="Vestidor"
          value={`${WARDROBE.filter((w) => isUnlocked(w, lvl.level, profile.achievements, streak.current)).length}/${WARDROBE.length}`}
          onClick={() => navigate('/perfil/vestidor')}
        />
        <GameTile emoji="🧊" title="Congeladores" value={`${freezesOf(profile)}/${FREEZE_MAX}`} onClick={() => setFreezeInfo(true)} />
      </div>
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={() => navigate('/perfil/ranking')}
        className="mt-3 flex w-full items-center gap-3 rounded-3xl border border-accent/30 bg-gradient-to-r from-accent/15 to-accent2/10 p-3 text-left"
      >
        <span className="text-3xl">🏆</span>
        <span className="flex-1">
          <span className="block font-black">Ranking</span>
          <span className="block text-xs text-muted">Salud financiera semanal · opcional, sin montos</span>
        </span>
        <ChevronRight size={18} className="text-muted" />
      </motion.button>
      <AnimatePresence>
        {freezeInfo && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            onClick={() => setFreezeInfo(false)}
            className="mt-3 overflow-hidden rounded-2xl bg-sky-400/10 p-3 text-sm"
          >
            <b>🧊 Congeladores de racha</b>
            <p className="mt-1 text-muted">
              Si un día no cierras tu día en la app, usamos uno automáticamente para que tu racha no se pierda. Ganas +1 cada 7 días de racha
              (máximo {FREEZE_MAX}).
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {offerLimit && suggestedNow !== undefined && suggestedNow <= 0 && (
          <motion.div
            data-over-income
            initial={{ opacity: 0, y: -10, height: 0 }}
            animate={{ opacity: 1, y: 0, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="mt-6 rounded-3xl border border-bad/40 bg-bad/10 p-4"
          >
            <p className="font-bold text-bad">Tus pagos fijos ya superan tu ingreso</p>
            <p className="text-sm text-muted">
              Entre gastos fijos, cuotas de deudas y ahorro no te queda nada para el día a día. Revisa tus pagos o tu ingreso.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setOfferLimit(false)
                  setItemsOpen('fixed')
                }}
                className="rounded-xl bg-bad px-4 py-2 font-extrabold text-white"
              >
                Revisar gastos fijos
              </button>
              <button type="button" onClick={() => setOfferLimit(false)} className="rounded-xl px-4 py-2 font-bold text-muted">
                Entendido
              </button>
            </div>
          </motion.div>
        )}
        {offerLimit && !profile.monthlyIncome && suggestedNow !== undefined && suggestedNow > 0 && suggestedNow !== profile.dailyLimit && (
          <motion.div
            initial={{ opacity: 0, y: -10, height: 0 }}
            animate={{ opacity: 1, y: 0, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="mt-6 rounded-3xl border border-accent/40 bg-accent/10 p-4"
          >
            <p className="font-bold">
              ¿Actualizar tu límite diario a <span className="text-accent">{money(suggestedNow)}</span>?
            </p>
            <p className="text-sm text-muted">Con tus nuevos pagos mensuales, eso es lo que te queda libre por día.</p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={async () => {
                  await db.profiles.update(userId, { dailyLimit: suggestedNow })
                  setOfferLimit(false)
                  celebrate.emit({ kind: 'info', text: `Límite diario: ${money(suggestedNow)}` })
                }}
                className="grad rounded-xl px-4 py-2 font-extrabold text-white"
              >
                Sí, actualizar
              </button>
              <button type="button" onClick={() => setOfferLimit(false)} className="rounded-xl px-4 py-2 font-bold text-muted">
                No
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <h2 className="mt-8 mb-2 text-lg font-extrabold">Ajustes</h2>
      <div className="overflow-hidden rounded-3xl bg-card">
        <Row label="💼 Ingreso mensual" value={profile.monthlyIncome ? money(profile.monthlyIncome) : 'Sin definir'} onClick={() => setIncomeOpen(true)} />
        <Row label="📅 Día de pago" value={profile.payday ? `El ${profile.payday} de cada mes` : 'Sin definir'} onClick={() => setPaydayOpen(true)} />
        <Row label="🐷 Ahorro" value={`${profile.savingsPct ?? 0}% · ${money(savingsBalance(profile.savings))} ahorrado`} onClick={() => navigate('/ahorro')} />
        <Row
          label="Límite diario"
          value={autoLimit !== undefined ? `Automático · hoy ${money(autoLimit)}` : profile.dailyLimit ? money(profile.dailyLimit) : 'Sin definir'}
          onClick={() => setLimitOpen(true)}
        />
        <Row
          label="💳 Cuotas de deudas"
          value={debtsMonthly + sumItems(profile.debtItems) > 0 ? `${money(debtsMonthly + sumItems(profile.debtItems))}/mes` : 'Ninguna'}
          onClick={() => navigate('/deudas')}
        />
        <Row
          label="📌 Gastos fijos"
          value={profile.fixedExpenses?.length ? `${money(sumItems(profile.fixedExpenses))}/mes` : 'Ninguno'}
          onClick={() => setItemsOpen('fixed')}
        />
        {mode === 'supabase' && (
          <Row
            label="📩 Registro desde SMS"
            value={!profile.smsCapture ? 'Configurar' : profile.smsCapture.enabled === false ? 'Apagado' : 'Encendido'}
            onClick={() => navigate('/perfil/sms')}
          />
        )}
        {isNativeIOS && (
          <Row
            label="🔒 Bloqueo con Face ID"
            value={faceLock ? 'Encendido' : 'Apagado'}
            onClick={async () => {
              const on = !faceLock
              await setFaceLock(on)
              setFaceLockState(on)
            }}
          />
        )}
        {isNativeIOS && (
          <Row label="📱 Widget" value={profile.widgetCodeHash ? 'Con código' : 'Configurar'} onClick={() => setWidgetOpen(true)} />
        )}
        <div className="border-t border-white/5 px-4 py-3">
          <p className="font-bold">Moneda principal</p>
          <p className="mb-2 text-xs text-muted">Totales, límite diario y estadísticas se muestran en esta moneda.</p>
          <div className="no-scrollbar flex gap-2 overflow-x-auto">
            {used.map((c) => {
              const canSwitch = c === main || !!profile.rates?.[c]
              return (
                <Chip
                  key={c}
                  active={main === c}
                  onClick={async () => {
                    if (c === main) return
                    if (!canSwitch) {
                      celebrate.emit({ kind: 'warn', text: `Primero define la tasa de ${c}` })
                      return
                    }
                    await changeMainCurrency(userId, c)
                    celebrate.emit({ kind: 'info', text: `Moneda principal: ${currencyInfo(c).flag} ${c}` })
                  }}
                >
                  {currencyInfo(c).flag} {c}
                </Chip>
              )
            })}
          </div>
          {used.length === 1 && <p className="mt-2 text-xs text-muted">Crea una cuenta en otra moneda para poder cambiarla.</p>}
        </div>
      </div>

      {foreign.length > 0 && (
        <>
          <h2 className="mt-8 mb-2 text-lg font-extrabold">Tasas de cambio</h2>
          <div className="overflow-hidden rounded-3xl bg-card">
            {foreign.map((c) => {
              const r = profile.rates?.[c]
              return (
                <Row
                  key={c}
                  label={`${currencyInfo(c).flag} 1 ${c}`}
                  value={r ? `= ${money(r)}` : '⚠️ Sin definir'}
                  onClick={() => setRateFor(c)}
                />
              )
            })}
          </div>
          <p className="mt-2 px-1 text-xs text-muted">Se actualizan solas cuando transfieres entre cuentas de distinta moneda.</p>
        </>
      )}

      <div className="mt-8">
        <BigButton variant="danger" onClick={signOut}>
          <span className="inline-flex items-center gap-2">
            <LogOut size={18} /> Cerrar sesión
          </span>
        </BigButton>
      </div>
      <p className="mt-4 text-center text-xs text-muted">
        {mode === 'local' ? 'Modo local: tus datos viven solo en este dispositivo.' : <SyncBadge />}
      </p>

      <Sheet open={widgetOpen} onClose={() => setWidgetOpen(false)} title="Widget">
        {widgetOpen && <WidgetCodeSheet userId={userId} hash={profile.widgetCodeHash} />}
      </Sheet>

      <Sheet open={!!rateFor} onClose={() => setRateFor(null)} title={`Tasa de ${rateFor ?? ''}`}>
        {rateFor && <RateEditor code={rateFor} onDone={() => setRateFor(null)} />}
      </Sheet>

      <Sheet
        open={!!itemsOpen}
        onClose={() => setItemsOpen(null)}
        title={itemsOpen === 'debts' ? 'Cuotas de deudas' : 'Gastos fijos'}
      >
        {itemsOpen && (
          <ItemsEditor
            kind={itemsOpen}
            onDone={() => {
              setItemsOpen(null)
              setOfferLimit(true)
            }}
          />
        )}
      </Sheet>

      <Sheet open={incomeOpen} onClose={() => setIncomeOpen(false)} title="Ingreso mensual">
        {incomeOpen && (
          <IncomeEditor
            onDone={() => {
              setIncomeOpen(false)
              setOfferLimit(true)
            }}
          />
        )}
      </Sheet>

      <Sheet open={paydayOpen} onClose={() => setPaydayOpen(false)} title="Día de pago">
        {paydayOpen && <PaydayEditor onDone={() => setPaydayOpen(false)} />}
      </Sheet>

      <Sheet open={limitOpen} onClose={() => setLimitOpen(false)} title="Límite diario">
        {limitOpen &&
          (autoLimit !== undefined ? (
            <div className="text-sm text-muted">
              <p>
                Hoy puedes gastar <b className="text-ink">{money(autoLimit)}</b> en el día a día.
              </p>
              <p className="mt-2">
                Se calcula solo cada mañana: lo que de verdad te queda (lo que entró menos lo que salió desde tu día de pago, menos tu ahorro), repartido entre los días que faltan. Si un día gastas menos, lo que
                sobra se suma a los próximos días; si te pasas, se descuenta.
              </p>
              <p className="mt-2">Los gastos fijos lo bajan cuando los pagas. Para cambiarlo, registra tus ingresos y gastos o ajusta tu ahorro.</p>
            </div>
          ) : (
            <LimitEditor onDone={() => setLimitOpen(false)} />
          ))}
      </Sheet>
    </Page>
  )
}

/** Suma de cuotas mensuales de las deudas activas, en moneda principal */
function useDebtsMonthly() {
  const { debts, convert } = useData()
  return debts.filter((d) => d.balance > 0).reduce((s, d) => s + convert(d.monthlyPayment, d.currency), 0)
}

/** `debtsMonthly`: cuotas de las deudas registradas (en moneda principal). Se suman las cuotas del onboarding aún sin completar. */
function suggestedLimitFor(p: ProfileT, debtsMonthly: number) {
  const debts = debtsMonthly + (p.debtItems ? sumItems(p.debtItems) : (p.monthlyDebtPayments ?? 0))
  return suggestedDailyLimit(p.monthlyIncome, debts, p.savingsPct ?? 0, sumItems(p.fixedExpenses))
}

function ItemsEditor({ kind, onDone }: { kind: 'debts' | 'fixed'; onDone: () => void }) {
  const { profile, userId, debts, convert } = useData()
  // Lo que pagas al mes fuera de esta lista: si editas gastos fijos, las cuotas; si editas cuotas, las deudas registradas + gastos fijos
  const other =
    kind === 'fixed'
      ? monthlyDebtTotal(profile, debts, convert)
      : monthlyDebtTotal({ debtItems: [] }, debts, convert) + sumItems(profile.fixedExpenses)
  const [items, setItems] = useState<MonthlyItem[]>((kind === 'debts' ? profile.debtItems : profile.fixedExpenses) ?? [])
  // Categorías nacidas de un "Otro": se guardan al darle Guardar (si cancelas, no quedan huérfanas)
  const [pending, setPending] = useState<CustomCategory[]>([])
  const save = async () => {
    const used = new Set(items.map((i) => i.categoryId))
    for (const c of pending) if (used.has(c.id)) await saveCustomCategory(userId, c)
    await db.profiles.update(
      userId,
      kind === 'debts' ? { debtItems: items, monthlyDebtPayments: sumItems(items) } : { fixedExpenses: items },
    )
    onDone()
  }
  return (
    <div className="flex flex-col gap-4">
      <MonthlyItems
        items={items}
        onChange={setItems}
        budgetToggle={kind === 'fixed'}
        presets={kind === 'debts' ? DEBT_PRESETS : FIXED_PRESETS}
        question={kind === 'debts' ? '¿Cuánto pagas cada mes de' : '¿Cuánto pagas al mes de'}
        impact={{
          income: profile.monthlyIncome,
          savingsPct: profile.savingsPct ?? 0,
          other,
          currentLimit: profile.dailyLimit,
          noun: kind === 'fixed' ? 'este gasto' : 'esta cuota',
        }}
        categories={
          kind === 'fixed'
            ? { existing: [...(profile.customCategories ?? []), ...pending], onCreate: (c) => setPending((p) => [...p, c]) }
            : undefined
        }
        hint={
          kind === 'debts'
            ? 'Escribe el valor de la cuota mensual en dinero. El detalle completo de cada deuda llega en la pestaña Deudas (Fase 2).'
            : 'Los gastos de estas categorías no cuentan contra tu límite diario.'
        }
      />
      <BigButton onClick={save}>Guardar</BigButton>
    </div>
  )
}

function RateEditor({ code, onDone }: { code: string; onDone: () => void }) {
  const { profile, userId, main } = useData()
  const saved = profile.rates?.[code]
  const [rate, setRateValue] = useState(saved)
  // Semilla del campo: la tasa guardada (manda la del usuario) o, al tocar "Usar tasa de hoy", la del mercado
  const [seed, setSeed] = useState<{ v?: number; n: number }>({ v: saved, n: 0 })
  const { suggestion, loading } = useRateSuggestion(code, main)
  const differs = !!suggestion && (!rate || Math.abs(rate / suggestion.rate - 1) > 0.0005)
  return (
    <div className="flex flex-col gap-4">
      <RateInput
        key={seed.n}
        foreign={code}
        main={main}
        value={seed.v}
        suggestion={suggestion}
        loading={loading}
        onChange={setRateValue}
      />
      {saved !== undefined && (loading || differs) && (
        <button
          type="button"
          disabled={!suggestion}
          onClick={() => {
            setSeed((s) => ({ v: suggestion!.rate, n: s.n + 1 }))
            setRateValue(suggestion!.rate)
          }}
          className="-mt-2 self-start rounded-xl bg-accent/15 px-3 py-1.5 text-sm font-bold text-accent disabled:animate-pulse disabled:opacity-60"
        >
          {suggestion
            ? `Usar tasa de hoy: ${rateLabel(code, main, suggestion.rate)}${suggestion.source === 'approx' ? ' (aprox.)' : ''}`
            : 'Buscando la tasa de hoy…'}
        </button>
      )}
      <p className="text-sm text-muted">Toca ⇄ para escribirla al revés si te resulta más fácil.</p>
      <BigButton
        disabled={!rate}
        onClick={async () => {
          await setRate(userId, code, rate)
          celebrate.emit({ kind: 'info', text: rateLabel(code, main, rate!) })
          onDone()
        }}
      >
        Guardar
      </BigButton>
    </div>
  )
}

function IncomeEditor({ onDone }: { onDone: () => void }) {
  const { profile, userId } = useData()
  const [value, setValue] = useState(profile.monthlyIncome ? String(profile.monthlyIncome) : '')
  const [savingsPct, setSavingsPct] = useState(profile.savingsPct ?? 10)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">Lo que recibes al mes. Con esto calculamos tu límite diario y cuánto puedes poner extra a tus deudas.</p>
      <p className="text-center text-5xl font-black tabular-nums">
        <span className="mr-1 align-top text-2xl opacity-70">{currencySymbol(profile.currency)}</span>
        {formatTyping(value)}
      </p>
      <NumPad value={value} onChange={setValue} />
      <div>
        <p className="text-sm font-bold">
          Ahorro: <span className="text-good">{savingsPct}%</span>
          {parseAmount(value) > 0 && <span className="text-muted"> · {money((parseAmount(value) * savingsPct) / 100)}/mes</span>}
        </p>
        <input type="range" min={0} max={30} value={savingsPct} onChange={(e) => setSavingsPct(Number(e.target.value))} className="mt-2 w-full accent-[#34d399]" />
      </div>
      <BigButton
        disabled={parseAmount(value) <= 0}
        onClick={async () => {
          await db.profiles.update(userId, { monthlyIncome: parseAmount(value), savingsPct })
          celebrate.emit({ kind: 'info', text: `Ingreso: ${money(parseAmount(value))}/mes` })
          onDone()
        }}
      >
        Guardar
      </BigButton>
    </div>
  )
}

function PaydayEditor({ onDone }: { onDone: () => void }) {
  const { profile, userId } = useData()
  const [day, setDay] = useState(profile.payday)
  const preview = day ? payPeriod(day) : undefined
  const fmt = (s: string) => parseDate(s).toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '')
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">El día que te llega el sueldo. “Este sueldo”, tu límite diario y Movimientos van de un día de pago al siguiente.</p>
      <PaydayPicker value={day} onChange={setDay} />
      {preview && (
        <p className="text-center text-sm font-bold">
          Este sueldo: {fmt(preview.start)} – {fmt(preview.end)}
        </p>
      )}
      <BigButton
        disabled={!day || day === profile.payday}
        onClick={async () => {
          if (!day) return
          await setPayday(userId, day)
          celebrate.emit({ kind: 'info', text: `Día de pago: el ${day}` })
          onDone()
        }}
      >
        Guardar
      </BigButton>
    </div>
  )
}

function LimitEditor({ onDone }: { onDone: () => void }) {
  const { profile, userId } = useData()
  const suggested = suggestedLimitFor(profile, useDebtsMonthly())
  const [value, setValue] = useState(profile.dailyLimit ?? (suggested && suggested > 0 ? suggested : 0))
  const max = Math.max((suggested ?? value) * 2, value * 1.5, 100)

  const save = async (v?: number) => {
    await db.profiles.update(userId, { dailyLimit: v && v > 0 ? v : undefined })
    celebrate.emit({ kind: 'info', text: v ? `Límite diario: ${money(v)}` : 'Límite diario quitado' })
    onDone()
  }

  return (
    <div className="flex flex-col gap-4">
      <motion.p key={value} initial={{ scale: 0.9 }} animate={{ scale: 1 }} className="text-center text-5xl font-black">
        {money(value)}
        <span className="text-lg text-muted">/día</span>
      </motion.p>
      <input type="range" min={0} max={max} step={Math.max(1, Math.round(max / 100))} value={value} onChange={(e) => setValue(Number(e.target.value))} className="w-full accent-[#8b5cf6]" />
      {suggested !== undefined && suggested > 0 && (
        <button type="button" onClick={() => setValue(suggested)} className="rounded-2xl bg-card2 p-3 text-sm font-bold">
          💡 Sugerido según tu ingreso: <span className="text-accent">{money(suggested)}</span>
        </button>
      )}
      <BigButton onClick={() => save(value)}>Guardar</BigButton>
      {profile.dailyLimit && (
        <BigButton variant="ghost" onClick={() => save(undefined)}>
          Quitar límite
        </BigButton>
      )}
    </div>
  )
}

function GameTile({ emoji, title, value, onClick }: { emoji: string; title: string; value: string; onClick: () => void }) {
  return (
    <motion.button type="button" whileTap={{ scale: 0.94 }} onClick={onClick} className="rounded-3xl border border-accent/30 bg-accent/10 p-3">
      <div className="text-2xl">{emoji}</div>
      <p className="text-lg font-black">{value}</p>
      <p className="text-xs text-muted">{title}</p>
    </motion.button>
  )
}

function Stat({ emoji, value, label }: { emoji: string; value: number; label: string }) {
  return (
    <div className="rounded-3xl bg-card p-3">
      <div className="text-2xl">{emoji}</div>
      <p className="text-xl font-black">{value}</p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  )
}

function Row({ label, value, onClick }: { label: string; value: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className="flex w-full items-center justify-between border-b border-white/5 px-4 py-4 text-left last:border-0">
      <span className="font-bold">{label}</span>
      <span className="flex items-center gap-1 text-sm text-muted">
        {value}
        {onClick && <ChevronRight size={16} />}
      </span>
    </button>
  )
}

/** Código para el widget de iOS: se pega en el widget (mantener presionado → Editar widget) */
function WidgetCodeSheet({ userId, hash }: { userId: string; hash: string | undefined }) {
  const data = useWidgetData()
  const [code, setCode] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    void savedWidgetCode(hash).then(setCode)
  }, [hash])
  const create = async () => {
    setBusy(true)
    try {
      setCode(await newWidgetCode(userId, data))
      setCopied(false)
    } finally {
      setBusy(false)
    }
  }
  const copy = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="space-y-4 pb-2">
      <p className="text-sm text-muted">
        El widget lee de la nube solo tu racha, lo que te queda, tu límite y las barras. Con este código no se ven tus movimientos ni tu cuenta.
      </p>
      {code ? (
        <>
          <button type="button" onClick={copy} className="w-full rounded-2xl bg-card2 px-4 py-4 text-center font-mono text-xl font-black tracking-wider select-all">
            {code}
          </button>
          <BigButton onClick={copy}>{copied ? '✓ Copiado' : 'Copiar código'}</BigButton>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>En la pantalla de inicio, mantén presionado el widget de Racha.</li>
            <li>Toca <b>Editar widget</b>.</li>
            <li>Pega el código en <b>Código</b>.</li>
          </ol>
          <BigButton variant="ghost" onClick={create} disabled={busy}>
            Cambiar código (el anterior deja de servir)
          </BigButton>
        </>
      ) : (
        <>
          {hash && <p className="text-sm">Ya creaste un código antes. Para verlo aquí, crea uno nuevo: el anterior deja de servir.</p>}
          <BigButton onClick={create} disabled={busy}>
            {hash ? 'Crear código nuevo' : 'Crear código'}
          </BigButton>
        </>
      )}
    </div>
  )
}
