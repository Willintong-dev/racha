/**
 * Pruebas del ahorro por periodo y del bolsillo de ahorro (virtual).
 * Usa IndexedDB en memoria (fake-indexeddb) para las acciones que escriben el perfil.
 * Ejecutar: esbuild tests/savings.test.ts --bundle --platform=node --outfile=savings.test.mjs --format=esm --external:fake-indexeddb && node savings.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Profile, type SavingsEntry } from '../src/lib/db'
import { changeMainCurrency, decideSaving, withdrawSaving } from '../src/lib/actions'
import {
  dayToDayBudget,
  makeLimitOf,
  monthBalance,
  plannedSaving,
  savingLabel,
  savingsBalance,
  savingsDecision,
  savingsDecisionId,
} from '../src/lib/finance'
import { recommendExtra } from '../src/lib/debts'
import { mergeProfile } from '../src/lib/merge'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const near = (a: number | undefined, b: number, tol = 0.01) => a !== undefined && Math.abs(a - b) < tol
const id = (a: number) => a
const conv = (a: number) => a

// Te pagan el 25: periodo actual 25 nov – 24 dic (30 días). Ingreso 10.000, ahorro 10% = 1.000.
const P0 = { monthlyIncome: 10_000, savingsPct: 10, payday: 25, fixedExpenses: [{ id: 'f', name: 'Arriendo', emoji: '🏠', amount: 3_000 }] }
const decision = (start: string, end: string, amount: number): SavingsEntry => ({
  id: savingsDecisionId(start), kind: 'periodo', date: start, end, amount, createdAt: 1,
})
const retiro = (amount: number, note?: string): SavingsEntry => ({ id: 'r' + amount, kind: 'retiro', date: '2026-12-01', amount, note, createdAt: 2 })
const TODAY = '2026-12-01'

async function main() {
  // --- Presupuesto sin decidir: se reserva el % completo (lo de siempre) ------------------------
  {
    const b = monthBalance({ profile: P0, debts: [], txs: [], toMain: id, convert: conv, today: TODAY })!
    ok(near(b.saving, 1_000) && !b.savingDecided, `sin decidir: ahorro = 10% = 1.000 (${b.saving})`)
    ok(near(b.budget, 6_000), `sin decidir: día a día = 10.000 − 3.000 − 1.000 = 6.000 (${b.budget})`)
    ok(near(dayToDayBudget(P0, [], conv, '2026-11-25'), 6_000), 'dayToDayBudget sin decisión = 6.000')
    ok(near(dayToDayBudget(P0, [], conv), 6_000), 'dayToDayBudget sin periodo usa el %')
    ok(savingLabel(P0, plannedSaving(P0, '2026-11-25')) === '− Ahorro (10%)', 'etiqueta sin decidir: "− Ahorro (10%)"')
  }

  // --- "Este mes no": el ahorro del periodo es 0 y el día a día sube -----------------------------
  {
    const P = { ...P0, savings: [decision('2026-11-25', '2026-12-24', 0)] }
    const b = monthBalance({ profile: P, debts: [], txs: [], toMain: id, convert: conv, today: TODAY })!
    ok(b.saving === 0 && b.savingDecided, 'este mes no: ahorro 0 y decidido')
    ok(near(b.budget, 7_000), `este mes no: día a día = 7.000 (${b.budget})`)
    ok(savingLabel(P, { amount: b.saving, decided: b.savingDecided }) === '− Ahorro (este mes no)', 'etiqueta: "− Ahorro (este mes no)"')
    const limNo = makeLimitOf({ profile: P, debts: [], byDay: new Map(), convert: conv })
    const limPct = makeLimitOf({ profile: P0, debts: [], byDay: new Map(), convert: conv })
    // 1 dic: quedan 24 días (1–24 dic)
    ok(limNo(TODAY) === Math.floor(7_000 / 24) && limPct(TODAY) === Math.floor(6_000 / 24), `límite de hoy sube: ${limPct(TODAY)} → ${limNo(TODAY)}`)
    // La decisión vale solo para SU periodo: el periodo siguiente vuelve al % completo
    ok(limNo('2026-12-25') === Math.floor(6_000 / 31), `periodo siguiente sin decidir vuelve al 10% (${limNo('2026-12-25')})`)
  }

  // --- Otro monto (menor) ------------------------------------------------------------------------
  {
    const P = { ...P0, savings: [decision('2026-11-25', '2026-12-24', 400)] }
    const b = monthBalance({ profile: P, debts: [], txs: [], toMain: id, convert: conv, today: TODAY })!
    ok(near(b.saving, 400) && near(b.budget, 6_600), `otro monto 400: día a día = 6.600 (${b.budget})`)
    ok(savingLabel(P, { amount: b.saving, decided: true }) === '− Ahorro (este mes)', 'etiqueta con monto distinto: "− Ahorro (este mes)"')
    ok(savingLabel(P, { amount: 1_000, decided: true }) === '− Ahorro (10%)', 'decidir el mismo % mantiene "(10%)"')
    const rec = recommendExtra({ income: 10_000, debtsMonthly: 0, fixed: 3_000, savingsPct: 10, saving: 400 })!
    ok(near(rec.saving, 400) && near(rec.free, 6_600), 'simulador de deudas: usa el ahorro decidido')
  }

  // --- Bolsillo: depósitos − retiros ------------------------------------------------------------
  {
    ok(savingsBalance(undefined) === 0, 'bolsillo vacío = 0')
    const list = [
      decision('2026-09-25', '2026-10-24', 1_000),
      decision('2026-10-25', '2026-11-24', 0),
      decision('2026-11-25', '2026-12-24', 400.5),
      retiro(300.25, 'Médico'),
    ]
    ok(savingsBalance(list) === 1_100.25, `1.000 + 0 + 400,50 − 300,25 = 1.100,25 (${savingsBalance(list)})`)
    ok(savingsDecision(list, '2026-10-25')?.amount === 0 && !savingsDecision(list, '2026-12-25'), 'decisión por inicio de periodo')
  }

  // --- Acciones: decidir, cambiar de opinión, usar ahorro ---------------------------------------
  {
    const userId = 'ahorro1'
    await db.profiles.put({ userId, name: 'A', avatar: 0, xp: 0, currency: 'COP', onboarded: true, ...P0 } as Profile)
    const period = { start: '2026-11-25', end: '2026-12-24' }
    await decideSaving(userId, period, 1_000)
    await decideSaving(userId, period, 250) // cambia la decisión del mismo periodo: no se suma dos veces
    let p = (await db.profiles.get(userId))!
    ok(p.savings?.length === 1 && p.savings[0].amount === 250, 'cambiar la decisión reemplaza la del periodo')
    await decideSaving(userId, { start: '2026-12-25', end: '2027-01-24' }, 1_000)
    await withdrawSaving(userId, 200, '  Regalo  ')
    await withdrawSaving(userId, 0, 'nada')
    p = (await db.profiles.get(userId))!
    const r = p.savings!.find((e) => e.kind === 'retiro')!
    ok(p.savings!.length === 3 && r.amount === 200 && r.note === 'Regalo', 'retiro guardado con su motivo (y un retiro de 0 no se guarda)')
    ok(savingsBalance(p.savings) === 1_050, `bolsillo = 250 + 1.000 − 200 = 1.050 (${savingsBalance(p.savings)})`)
    const txCount = await db.transactions.where('userId').equals(userId).count()
    ok(txCount === 0, 'usar ahorro NO crea un gasto')

    // Cambio de moneda principal: el bolsillo se re-expresa
    await db.profiles.update(userId, { rates: { USD: 4000 } })
    await changeMainCurrency(userId, 'USD')
    p = (await db.profiles.get(userId))!
    ok(savingsBalance(p.savings) === 0.26, `COP→USD: el bolsillo se convierte (1.050 / 4000 ≈ 0,26) (${savingsBalance(p.savings)})`)
  }

  // --- Mezcla de perfiles: dos teléfonos ---------------------------------------------------------
  {
    const base: Profile = { userId: 'u', name: 'A', avatar: 0, xp: 0, currency: 'COP', onboarded: true, savings: [decision('2026-10-25', '2026-11-24', 1_000)] }
    const local: Profile = { ...base, savings: [...base.savings!, retiro(100)] }
    const remote: Profile = { ...base, savings: [...base.savings!, decision('2026-11-25', '2026-12-24', 0)] }
    const m = mergeProfile(base, local, remote)
    ok(m.savings?.length === 3 && savingsBalance(m.savings) === 900, 'mezcla: el retiro de un lado y la decisión del otro se conservan')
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
