/**
 * Pruebas de las acciones que modifican el perfil: cambio de moneda principal y escrituras concurrentes.
 * Usa IndexedDB en memoria (fake-indexeddb) y la base real de Dexie con su middleware de sincronización.
 * Ejecutar: esbuild tests/actions.test.ts --bundle --platform=node --outfile=actions.test.mjs --format=esm --external:fake-indexeddb && node actions.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Account, type Profile } from '../src/lib/db'
import { bankCheck } from '../src/lib/reconcile'
import {
  addXp,
  applyFreezes,
  changeMainCurrency,
  checkIn,
  dismissStreakLoss,
  discardPendingSms,
  markNoSpend,
  markReviewed,
  reconcileToBank,
  repairStreak,
  deleteCustomCategory,
  removeDebtItem,
  saveCustomCategory,
  saveTransaction,
  setCarryIn,
  setPayday,
  setRate,
  unlockAchievements,
} from '../src/lib/actions'
import { celebrate, type CelebrateEvent } from '../src/lib/celebrate'
import type { Achievement } from '../src/lib/game'
import { addDays, todayStr } from '../src/lib/format'
import { streakOf } from '../src/lib/streak'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const near = (a: number | undefined, b: number, tol = 1e-9) => a !== undefined && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b))

const events: CelebrateEvent[] = []
celebrate.on((e) => events.push(e))

let n = 0
async function newProfile(extra: Partial<Profile> = {}) {
  const userId = `u${++n}`
  await db.profiles.put({ userId, name: 'Prueba', avatar: 0, xp: 0, currency: 'COP', onboarded: true, ...extra })
  events.length = 0
  return userId
}
const get = async (id: string) => (await db.profiles.get(id))!

async function main() {
  // --- Cambio de moneda principal ----------------------------------------------------------
  {
    const id = await newProfile({
      xp: 777,
      rates: { USD: 4000, EUR: 4400 },
      monthlyIncome: 4_000_000,
      monthlyDebtPayments: 800_000,
      dailyLimit: 40_000,
      savingsPct: 10,
      payday: 15,
      debtItems: [{ id: 'd1', name: 'Tarjeta', emoji: '💳', amount: 800_000 }],
      fixedExpenses: [
        { id: 'f1', name: 'Arriendo', emoji: '🏠', amount: 400_000, categoryId: 'vivienda' },
        { id: 'f2', name: 'Internet', emoji: '📶', amount: 123_457 },
      ],
      debtPlan: { strategy: 'bola', extra: 200_000 },
      carryIn: { '2026-11-15': 600_000 },
      customCategories: [{ id: 'c_x', name: 'Gatos', emoji: '🐱', color: '#f00', kind: 'gasto' }],
    })
    await changeMainCurrency(id, 'USD')
    const p = await get(id)
    ok(p.currency === 'USD', 'COP→USD: la moneda principal pasa a USD')
    ok(near(p.rates?.COP, 1 / 4000) && near(p.rates?.EUR, 1.1) && p.rates?.USD === undefined, 'COP→USD: tasas re-expresadas (COP=1/4000, EUR=1.1, sin USD)')
    ok(p.monthlyIncome === 1000 && p.dailyLimit === 10 && p.monthlyDebtPayments === 200, 'COP→USD: ingreso, límite y suma de cuotas convertidos')
    ok(p.fixedExpenses?.[0].amount === 100 && p.fixedExpenses?.[1].amount === 30.86, 'COP→USD: gastos fijos convertidos y redondeados a 2 decimales (400000→100, 123457→30.86)')
    ok(p.fixedExpenses?.[0].categoryId === 'vivienda' && p.fixedExpenses?.[1].name === 'Internet', 'COP→USD: los gastos fijos conservan nombre y categoría')
    ok(p.debtItems?.[0].amount === 200 && p.debtItems?.[0].name === 'Tarjeta', 'COP→USD: cuotas declaradas convertidas (800000→200)')
    ok(p.debtPlan?.extra === 50 && p.debtPlan?.strategy === 'bola', 'COP→USD: pago extra del plan convertido (200000→50) y estrategia intacta')
    ok(p.carryIn?.['2026-11-15'] === 150, 'COP→USD: lo de antes sumado también se convierte (600000→150)')
    ok(p.savingsPct === 10 && p.payday === 15 && p.xp === 777 && p.customCategories?.length === 1, 'COP→USD: porcentaje, día de pago, XP y categorías no se tocan')

    // Y de vuelta: queda igual que al principio
    await changeMainCurrency(id, 'COP')
    const b = await get(id)
    ok(b.currency === 'COP' && near(b.rates?.USD, 4000) && near(b.rates?.EUR, 4400), 'USD→COP: las tasas vuelven a las originales')
    ok(b.fixedExpenses?.[0].amount === 400_000 && b.debtItems?.[0].amount === 800_000 && b.debtPlan?.extra === 200_000, 'USD→COP: montos de vuelta a los originales')
  }
  {
    const id = await newProfile({ rates: { USD: 4000 }, monthlyIncome: 8000 })
    await changeMainCurrency(id, 'USD')
    const p = await get(id)
    ok(p.monthlyIncome === 2 && !('fixedExpenses' in p) && !('debtItems' in p) && !('debtPlan' in p), 'Sin listas ni plan: no se crean campos vacíos')
    await changeMainCurrency(id, 'EUR')
    ok((await get(id)).currency === 'USD', 'Moneda sin tasa: no cambia nada')
  }

  // --- Escrituras concurrentes -------------------------------------------------------------
  {
    const id = await newProfile({ xp: 0, freezes: 2 })
    await Promise.all([addXp(id, 10), addXp(id, 20), applyFreezes(id, ['2026-11-10'], 3)])
    const p = await get(id)
    ok(p.xp === 30, `Concurrencia: dos addXp suman ambos (xp=${p.xp}, esperado 30)`)
    ok(p.freezes === 1 && p.frozenDays?.join() === '2026-11-10', `Concurrencia: el congelador gastado no revive (freezes=${p.freezes}, esperado 1)`)
  }
  {
    const id = await newProfile({ xp: 0, freezes: 2 })
    await Promise.all([applyFreezes(id, ['2026-11-10'], 3), addXp(id, 10), addXp(id, 20)])
    const p = await get(id)
    ok(p.xp === 30 && p.freezes === 1, `Concurrencia (otro orden): xp=${p.xp} freezes=${p.freezes}, esperado 30/1`)
  }
  {
    const id = await newProfile({ xp: 0 })
    await Promise.all(Array.from({ length: 20 }, () => addXp(id, 5)))
    ok((await get(id)).xp === 100, '20 addXp en paralelo: ninguno se pierde (xp=100)')
  }
  {
    const id = await newProfile({ freezes: 2 })
    await Promise.all([applyFreezes(id, ['2026-11-09'], 2), applyFreezes(id, ['2026-11-09'], 2)])
    const p = await get(id)
    ok(p.freezes === 1 && p.frozenDays?.length === 1, `El mismo día salvado dos veces a la vez gasta un solo congelador (freezes=${p.freezes})`)
    ok(events.filter((e) => e.kind === 'freeze').length === 1, 'Y se celebra una sola vez')
  }
  {
    const id = await newProfile({ freezes: 0 })
    await applyFreezes(id, ['2026-11-01'], 1)
    ok((await get(id)).frozenDays === undefined && events.length === 0, 'Sin congeladores no se salva nada')
  }

  // --- Subir de nivel ya no regala congeladores (ahora salen de la racha) ------------------
  {
    const id = await newProfile({ xp: 90, freezes: 0 })
    await addXp(id, 20, 'Prueba')
    const p = await get(id)
    ok(p.xp === 110 && p.freezes === 0, `Subir a nivel 2 no regala congelador (freezes=${p.freezes})`)
    const lv = events.find((e) => e.kind === 'levelup')
    ok(lv?.kind === 'levelup' && lv.level === 2, 'Se celebra el nivel 2')
    ok(events[0]?.kind === 'xp' && events[1]?.kind === 'levelup', 'Orden: primero el XP, luego el nivel')
  }

  // --- Racha: cerrar el día, multiplicador, congeladores, reparar ------------------------
  const T = todayStr()
  const ago = (n: number) => addDays(T, -n)
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => ago(from - i)) // de `from` días atrás hasta `to`
  {
    const id = await newProfile({ xp: 0, checkIns: range(6, 0) }) // 7 días con hoy
    await addXp(id, 10, 'Prueba')
    const x = events.find((e) => e.kind === 'xp')
    ok((await get(id)).xp === 15 && x?.kind === 'xp' && x.amount === 15 && !!x.label?.includes('×1.5'), 'Racha de 7 días: el XP rinde ×1.5 y se anuncia')
  }
  {
    const id = await newProfile({ xp: 0, checkIns: range(29, 0) })
    await addXp(id, 10)
    ok((await get(id)).xp === 20, 'Racha de 30 días: ×2')
  }
  {
    const id = await newProfile({ xp: 0, checkIns: range(10, 2) }) // ayer faltó: racha 0
    await addXp(id, 10)
    ok((await get(id)).xp === 10, 'Racha apagada: sin multiplicador')
  }
  {
    const id = await newProfile({ xp: 0, checkIns: range(6, 1) }) // 6 días hasta ayer
    await checkIn(id)
    const p = await get(id)
    const s = events.find((e) => e.kind === 'streak')
    ok(p.checkIns?.at(-1) === T && p.checkIns.length === 7, 'Cerrar el día agrega hoy')
    ok(s?.kind === 'streak' && s.days === 7 && s.milestone === true && s.gotFreeze === true, 'Día 7: hito y +1 congelador')
    ok(p.freezes === 2, `Congeladores 1 → 2 (freezes=${p.freezes})`)
    ok(p.xp === 15, `Día cerrado: 10 XP × 1.5 = ${p.xp}`)
    events.length = 0
    await checkIn(id)
    ok(events.length === 0 && (await get(id)).checkIns?.length === 7, 'Cerrar el día dos veces no repite nada')
  }
  {
    const id = await newProfile({ xp: 0, freezes: 2, checkIns: range(13, 1) })
    await checkIn(id)
    const p = await get(id)
    ok(p.freezes === 2 && events.some((e) => e.kind === 'streak' && e.days === 14 && !e.gotFreeze), 'Día 14 con el tope de congeladores: no pasa de 2')
  }
  {
    // Sin migrar: el historial sale de lo registrado a mano (fecha de creación), no de los SMS
    const id = await newProfile({ xp: 0 })
    const mk = (tid: string, created: string, source?: 'sms') => ({
      id: tid, userId: id, type: 'gasto' as const, amount: 1, accountId: 'a', date: '2020-01-01',
      createdAt: new Date(created + 'T12:00:00').getTime(), ...(source ? { source } : {}),
    })
    await db.transactions.bulkPut([mk(id + 't1', ago(2)), mk(id + 't2', ago(1)), mk(id + 't3', ago(3), 'sms')])
    await checkIn(id)
    const p = await get(id)
    ok(p.checkIns?.join() === [ago(2), ago(1), T].join(), `Migración: días a mano + hoy, sin el SMS (${p.checkIns?.join()})`)
    ok(events.some((e) => e.kind === 'streak' && e.days === 3), 'Y la racha queda en 3')
  }
  {
    // Racha de 4 días que terminó anteayer: se repara pagando 100 XP del nivel actual
    const id = await newProfile({ xp: 250, freezes: 0, checkIns: range(5, 2) }) // nivel 2, 150 XP dentro del nivel
    const r = await repairStreak(id)
    const p = await get(id)
    ok(typeof r === 'object' && r.cost === 100, 'Reparar: cuesta 100 XP por día perdido')
    ok(p.xp === 150 && p.frozenDays?.includes(ago(1)) && p.streakLossSeen === ago(2), 'Reparar: descuenta XP, salva ayer y marca el aviso como visto')
    ok(streakOf(p).current === 5 && !streakOf(p).lost, `Reparar: la racha vuelve (5 días, current=${streakOf(p).current})`)
  }
  {
    const id = await newProfile({ xp: 120, checkIns: range(5, 2) }) // nivel 2, solo 20 XP dentro del nivel
    ok((await repairStreak(id)) === 'poor' && (await get(id)).xp === 120, 'Sin XP suficiente en el nivel: no se repara ni se descuenta')
  }
  {
    const id = await newProfile({ xp: 900, checkIns: range(8, 4) }) // faltaron 3 días
    ok((await repairStreak(id)) === undefined && (await get(id)).frozenDays === undefined, 'Pasaron más de 2 días: ya no se puede reparar')
  }
  {
    const id = await newProfile({ checkIns: range(5, 2) })
    await dismissStreakLoss(id, ago(2))
    ok((await get(id)).streakLossSeen === ago(2), 'Empezar de nuevo: el aviso no vuelve')
  }
  {
    const id = await newProfile({ xp: 0, checkIns: [] })
    await db.transactions.put({ id: id + 's', userId: id, type: 'gasto', amount: 5, accountId: 'a', date: T, createdAt: Date.now(), source: 'sms' })
    await markReviewed(id, [id + 's'])
    ok((await db.transactions.get(id + 's'))?.reviewed === true && (await get(id)).checkIns?.join() === T, 'Revisar los SMS: quedan confirmados y cierra el día')
  }
  {
    // SMS de un banco nuevo confirmado: deja de estar "por revisar" y Racha aprende el formato
    const id = await newProfile({ xp: 0, checkIns: [] })
    const text = 'Bancolombia le informa Compra por $45.000,00 en EXITO CALLE 80 23:15. 01/12/2026 T.Cred *1234. Inquietudes al 6045109095'
    await db.transactions.put({
      id: id + 'p', userId: id, type: 'gasto', amount: 45000, accountId: 'acc-bc', date: T, createdAt: Date.now(), source: 'sms',
      pending: true, smsText: text,
      smsExtraction: { type: 'gasto', amountText: '45.000,00', currency: 'COP', merchantText: 'EXITO CALLE 80', refText: '1234' },
    })
    // "Todo bien" no confirma en bloque lo que leyó la IA (podría ser publicidad con un monto)
    await markReviewed(id, [id + 'p'])
    ok((await db.transactions.get(id + 'p'))?.pending === true, 'Todo bien: un SMS leído por la IA sigue por revisar')
    // Se confirma abriéndolo y guardándolo (como hace el formulario: sin pending ni el SMS)
    const prev = (await db.transactions.get(id + 'p'))!
    await saveTransaction(
      { id: prev.id, userId: id, type: prev.type, amount: prev.amount, accountId: prev.accountId, categoryId: prev.categoryId, date: prev.date, createdAt: prev.createdAt, source: 'sms' },
      false,
    )
    const t = await db.transactions.get(id + 'p')
    const p = await get(id)
    ok(!!t && !t.pending && !t.smsText && t.reviewed === true, 'Por revisar confirmado: cuenta normal y sin el SMS guardado')
    ok(p.smsCapture?.templates?.length === 1 && p.smsCapture.accounts?.['1234'] === 'acc-bc', 'Aprende la plantilla y la tarjeta 1234 → su cuenta')
    ok(events.some((e) => e.kind === 'info' && /aprendió/.test(e.text)), 'Avisa que aprendió el formato')
    await discardPendingSms(id + 'p')
    ok(!(await db.transactions.get(id + 'p')), 'Descartar borra el movimiento')
    // Descartar un ¿Repetido? marca al anotado a mano como ya emparejado (la próxima compra igual no queda escondida)
    await db.transactions.add({ id: id + 'm', userId: id, type: 'gasto', amount: 18, accountId: 'acc-bc', date: '2026-11-30', createdAt: 1 })
    await db.transactions.add({ id: id + 'd', userId: id, type: 'gasto', amount: 18, accountId: 'acc-bc', date: '2026-11-30', createdAt: 2, source: 'sms', pending: true, dupOf: id + 'm' })
    await discardPendingSms(id + 'd')
    ok(!(await db.transactions.get(id + 'd')) && (await db.transactions.get(id + 'm'))?.smsMatched === true, 'Descartar un repetido: el anotado a mano queda emparejado')
  }

  // --- Logros ----------------------------------------------------------------------------
  {
    const id = await newProfile({ xp: 0 })
    const a = { id: 'first', emoji: '⭐', name: 'Primero', xp: 25 } as unknown as Achievement
    await Promise.all([unlockAchievements(id, [a]), unlockAchievements(id, [a])])
    const p = await get(id)
    ok(p.xp === 25 && !!p.achievements?.first, `Un logro desbloqueado dos veces a la vez da su XP una sola vez (xp=${p.xp})`)
    ok(events.filter((e) => e.kind === 'achievement').length === 1, 'Y se celebra una sola vez')
  }

  // --- Tasas y categorías propias ----------------------------------------------------------
  {
    const id = await newProfile({ rates: { EUR: 4400 } })
    await Promise.all([
      setRate(id, 'USD', 4000),
      saveCustomCategory(id, { id: 'c_a', name: 'A', emoji: '🅰️', color: '#000', kind: 'gasto' }),
      saveCustomCategory(id, { id: 'c_b', name: 'B', emoji: '🅱️', color: '#000', kind: 'ingreso' }),
      setRate(id, 'QAR', 1100),
    ])
    const p = await get(id)
    ok(p.rates?.USD === 4000 && p.rates?.QAR === 1100 && p.rates?.EUR === 4400, 'Dos setRate en paralelo: se guardan ambas tasas')
    ok(p.customCategories?.map((c) => c.id).sort().join() === 'c_a,c_b', 'Dos categorías propias en paralelo: se guardan ambas')
    await Promise.all([deleteCustomCategory(id, 'c_a'), setRate(id, 'USD', undefined)])
    const q = await get(id)
    ok(q.customCategories?.map((c) => c.id).join() === 'c_b' && q.rates?.USD === undefined && q.rates?.QAR === 1100, 'Borrar categoría y tasa a la vez: se aplican ambos')
  }
  {
    const id = await newProfile({
      debtItems: [
        { id: 'a', name: 'A', emoji: '💳', amount: 100 },
        { id: 'b', name: 'B', emoji: '🏦', amount: 50 },
      ],
      monthlyDebtPayments: 150,
    })
    await Promise.all([removeDebtItem(id, 'a'), removeDebtItem(id, 'b')])
    const p = await get(id)
    ok(p.debtItems?.length === 0 && p.monthlyDebtPayments === 0, 'Quitar dos cuotas a la vez: se quitan ambas y la suma queda en 0')
  }

  // --- Integración con la cola de sincronización y transacciones anidadas ------------------
  {
    const id = await newProfile({ xp: 0 })
    db.syncUserId = id
    const before = await db.outbox.count()
    await Promise.all([addXp(id, 5), applyFreezes(id, ['2026-11-12'], 1)])
    const entries = await db.outbox.where('userId').equals(id).toArray()
    ok(entries.length === (await db.outbox.count()) - before && entries.length === 2, `Con sincronización: cada escritura queda en la cola (entradas=${entries.length})`)
    ok(entries.every((e) => e.kind === 'profile' && e.id === id && !e.deleted), 'Las entradas de la cola son del perfil correcto')
    db.syncUserId = null
  }
  {
    const id = await newProfile({ xp: 0 })
    db.syncUserId = id
    await db.transaction('rw', db.profiles, async () => {
      await addXp(id, 7)
      await setRate(id, 'USD', 4000)
    })
    const p = await get(id)
    ok(p.xp === 7 && p.rates?.USD === 4000, 'Dentro de una transacción ya abierta (con la cola activa) las acciones funcionan')
    db.syncUserId = null
  }
  {
    // La celebración se emite cuando el cambio ya está guardado
    const id = await newProfile({ xp: 0 })
    let seen: number | undefined
    const off = celebrate.on((e) => {
      if (e.kind === 'xp') void db.profiles.get(id).then((p) => (seen = p?.xp))
    })
    await addXp(id, 9)
    await new Promise((r) => setTimeout(r, 20))
    off()
    ok(seen === 9, 'La celebración de XP llega cuando el XP ya está en la base')
  }
  {
    events.length = 0
    await addXp('no-existe', 10)
    ok(events.length === 0, 'Perfil inexistente: no se escribe ni se celebra nada')
  }

  // --- "Hoy no gasté nada" / "Nada, de verdad" ---------------------------------------------
  {
    const id = await newProfile({ checkIns: [] })
    await checkIn(id, { noSpend: true })
    await checkIn(id, { noSpend: true })
    const p = await get(id)
    ok(p.checkIns?.includes(todayStr()) === true && JSON.stringify(p.noSpendDays) === JSON.stringify([todayStr()]), '"Hoy no gasté nada": cierra el día y lo guarda en noSpendDays (una vez)')
    const y = addDays(todayStr(), -1)
    await markNoSpend(id, y)
    await markNoSpend(id, y)
    const p2 = await get(id)
    ok(JSON.stringify(p2.noSpendDays) === JSON.stringify([y, todayStr()]) && !p2.checkIns?.includes(y), '"Nada, de verdad" de ayer: queda en noSpendDays sin cerrar ese día')
  }

  // --- Cuadrar con el banco -----------------------------------------------------------------
  {
    const id = await newProfile({ checkIns: [] })
    const acc: Account = { id: 'cur-' + id, userId: id, name: 'CBQ', type: 'banco', initialBalance: 0, isPrimary: true, currency: 'QAR', color: '#000', archived: false, createdAt: 0 }
    await db.accounts.put(acc)
    const base = { userId: id, accountId: acc.id, source: 'sms' as const }
    await db.transactions.bulkPut([
      { ...base, id: 's1-' + id, type: 'ingreso', amount: 14500, date: '2026-11-25', time: '17:32', categoryId: 'salario', bankKind: 'saving', bankBalances: { saving: 14500 }, createdAt: 1 },
      { ...base, id: 'cp-' + id, type: 'ajuste', amount: 0, date: '2026-11-25', time: '17:56', checkpoint: true, bankKind: 'saving', bankBalances: { saving: 0, current: 14658.92 }, createdAt: 2 },
      { ...base, id: 's2-' + id, type: 'gasto', amount: 13010, date: '2026-11-30', time: '20:25', categoryId: 'mercado', bankKind: 'current', bankBalances: { current: 1648.92 }, createdAt: 3 },
    ])
    const all = await db.transactions.where('userId').equals(id).toArray()
    const check = bankCheck(acc, all.filter((t) => !t.checkpoint), all.filter((t) => t.checkpoint))!
    ok(near(check.diff, 158.92, 1e-6), `diferencia con el banco: 158.92 (${check.diff})`)
    await reconcileToBank(id, acc, check)
    await reconcileToBank(id, acc, check) // doble toque / tarjeta vieja
    const adjs = (await db.transactions.where('userId').equals(id).toArray()).filter((t) => t.type === 'ajuste' && !t.checkpoint)
    ok(adjs.length === 1 && adjs[0].id === `adj_${acc.id}_s2-${id}` && near(adjs[0].amount, 158.92, 1e-6), `un solo ajuste con id fijo de 158.92 (${JSON.stringify(adjs.map((a) => [a.id, a.amount]))})`)
    const after = await db.transactions.where('userId').equals(id).toArray()
    ok(bankCheck(acc, after.filter((t) => !t.checkpoint), after.filter((t) => t.checkpoint))!.matches, 'después del ajuste: cuadra')
  }

  // --- "Por revisar" sin monto (otra moneda sin tasa): "Todo bien" no lo confirma ------------
  {
    const id = await newProfile({ checkIns: [] })
    await db.transactions.put({ id: 'fx-' + id, userId: id, type: 'gasto', amount: 0, accountId: 'a', date: todayStr(), createdAt: 1, source: 'sms', pending: true, origAmount: 25, origCurrency: 'USD' })
    await markReviewed(id, ['fx-' + id])
    ok((await db.transactions.get('fx-' + id))?.pending === true, 'pendiente sin monto: sigue por revisar hasta que escribas el monto')
  }

  // --- Sumar lo de antes y cambiar el día de pago -------------------------------------------
  {
    const id = await newProfile({
      payday: 30,
      savings: [{ id: 'p:2026-11-30', kind: 'periodo', date: '2026-11-30', end: '2026-12-29', amount: 300, createdAt: 1 }],
    })
    await setCarryIn(id, '2026-11-30', 158.924)
    ok((await get(id)).carryIn?.['2026-11-30'] === 158.92, 'sumar lo de antes: queda guardado para ese periodo (redondeado)')

    // Pago el 30 → el 25 (hoy 3 dic): el periodo pasa de 30 nov a 25 nov; lo decidido se mueve, no se pierde
    await setPayday(id, 25, '2026-12-03')
    const p = await get(id)
    ok(p.payday === 25, 'día de pago cambiado a 25')
    ok(p.savings?.length === 1 && p.savings[0].id === 'p:2026-11-25' && p.savings[0].date === '2026-11-25' && p.savings[0].end === '2026-12-24' && p.savings[0].amount === 300, 'la decisión de ahorro pasa al periodo nuevo (25 nov – 24 dic)')
    ok(p.carryIn?.['2026-11-25'] === 158.92 && !('2026-11-30' in (p.carryIn ?? {})), 'lo de antes sumado también pasa al periodo nuevo')

    await setPayday(id, 0, '2026-12-03')
    await setPayday(id, 32, '2026-12-03')
    ok((await get(id)).payday === 25, 'días inválidos (0, 32) se ignoran')

    await setCarryIn(id, '2026-11-25', null)
    ok((await get(id)).carryIn === undefined, 'quitar lo sumado lo borra del perfil')
  }

  if (failures) {
    console.log(`${failures} FALLARON`)
    process.exit(1)
  }
  console.log('TODO OK')
}

main().catch((e) => {
  console.error('ERROR', e)
  process.exit(1)
})
