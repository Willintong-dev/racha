/**
 * Pruebas del cálculo de la racha (streak.ts) y de los premios que solo valen con racha viva (game.ts).
 * Ejecutar: esbuild tests/streak.test.ts --bundle --platform=node --format=esm --outfile=streak.test.mjs && node streak.test.mjs
 */
import { computeStreak, flameTier, quietDays, seedCheckIns, xpMultiplier, daysToNextFreeze } from '../src/lib/streak'
import { activeLook, isUnlocked, itemById } from '../src/lib/game'
import { addDays } from '../src/lib/format'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

const T = '2026-12-10'
const ago = (n: number) => addDays(T, -n)
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => ago(from - i))

// --- Racha actual ---------------------------------------------------------------------------
{
  const s = computeStreak(range(4, 0), [], T)
  ok(s.current === 5 && s.todayDone && s.best === 5 && !s.lost, 'Cinco días seguidos con hoy: 5')
}
{
  const s = computeStreak(range(4, 1), [], T)
  ok(s.current === 4 && !s.todayDone && !s.lost, 'Hoy aún no cierras: la racha sigue viva desde ayer (4)')
}
{
  const s = computeStreak(range(6, 2), [], T)
  ok(s.current === 0 && s.best === 5, 'Ayer no cerraste: racha 0, mejor 5')
  ok(s.lost?.days === 5 && s.lost.lastDay === ago(2) && s.lost.gap.join() === ago(1) && s.lost.repairable, 'Racha perdida ayer: 5 días, reparable')
}
{
  const s = computeStreak([...range(6, 2), T], [], T)
  ok(s.current === 1 && s.lost?.days === 5, 'Faltaste ayer y hoy cerraste: racha 1, y el aviso de la perdida sigue')
}
{
  const s = computeStreak(range(6, 3), [], T)
  ok(s.lost?.gap.length === 2 && s.lost.repairable, 'Faltaron 2 días: aún reparable')
  const t = computeStreak(range(8, 4), [], T)
  ok(t.lost?.gap.length === 3 && !t.lost.repairable, 'Faltaron 3 días: ya no')
}
{
  ok(!computeStreak(range(3, 2), [], T).lost, 'Racha de 2 días perdida: no amerita aviso')
  ok(!computeStreak([], [], T).lost && computeStreak(undefined, undefined, T).current === 0, 'Sin datos: racha 0, sin aviso')
}
{
  const s = computeStreak([...range(6, 2), T], [ago(1)], T)
  ok(s.current === 7 && !s.lost, 'Un día congelado mantiene la racha y cuenta en ella')
  ok(s.activeDays.has(ago(2)) && !s.activeDays.has(ago(1)) && s.frozenDays.has(ago(1)), 'Los congelados se ven aparte de los cerrados')
}
{
  const s = computeStreak([...range(30, 20), ...range(3, 0)], [], T)
  ok(s.best === 11 && s.current === 4, 'Mejor racha histórica (11) aparte de la actual (4)')
  ok(computeStreak([addDays(T, 1)], [], T).best === 0, 'Un día del futuro (reloj adelantado en otro teléfono) no cuenta')
}

// --- Multiplicador, fuego y congeladores -----------------------------------------------------
ok(xpMultiplier(0) === 1 && xpMultiplier(6) === 1 && xpMultiplier(7) === 1.5 && xpMultiplier(29) === 1.5 && xpMultiplier(30) === 2, 'Multiplicador: ×1 / ×1.5 desde 7 / ×2 desde 30')
ok(flameTier(1) === 'normal' && flameTier(7) === 'grande' && flameTier(30) === 'azul' && flameTier(100) === 'morado', 'Etapas del fuego')
ok(daysToNextFreeze(0) === 7 && daysToNextFreeze(6) === 1 && daysToNextFreeze(7) === 7, 'Días para el próximo congelador')

// --- Migración -------------------------------------------------------------------------------
{
  const at = (d: string) => new Date(d + 'T10:00:00').getTime()
  const days = seedCheckIns(
    [{ createdAt: at(ago(3)) }, { createdAt: at(ago(3)) }, { createdAt: at(ago(1)), source: 'sms' }, { createdAt: at(T) }, { createdAt: at(ago(500)) }],
    T,
  )
  ok(days.join() === [ago(3), T].join(), `Migración: días a mano sin repetir, sin SMS ni días muy viejos (${days.join()})`)
  ok(seedCheckIns([{ createdAt: at(T) }], T, false).length === 0, 'Migración sin hoy (para que cerrar el día se celebre)')
}

// --- Premios de racha en el vestidor ---------------------------------------------------------
{
  const fire = itemById('frame_fuego')!
  ok(!isUnlocked(fire, 99, {}, 6) && isUnlocked(fire, 1, {}, 7), 'Marco de fuego: solo con racha activa de 7+')
  const look = { frame: 'frame_fuego', pet: 'pet_dragon', hat: 'hat_gorra' }
  const a = activeLook(look, 5, {}, 30)
  ok(a.frame === 'frame_fuego' && a.pet === 'pet_dragon' && a.hat === 'hat_gorra', 'Con racha de 30: lleva todo puesto')
  const b = activeLook(look, 5, {}, 0)
  ok(!b.frame && !b.pet && b.hat === 'hat_gorra', 'Racha apagada: se quitan los premios de racha, lo demás se queda')
  ok(!activeLook({ hat: 'hat_corona' }, 3, {}, 0).hat, 'Tampoco se ve algo de un nivel que no tienes')
}

// --- "Ayer no anotaste nada" (quietDays) -------------------------------------------------------
{
  const d = (date: string) => ({ date })
  const txs = [d(ago(10)), d(ago(2)), d(T)]
  ok(quietDays(txs, [], T).join() === [ago(1), ago(3)].join(), `Días callados recientes, sin contar hoy, del más reciente (${quietDays(txs, [], T).join()})`)
  ok(quietDays(txs, [ago(1)], T).join() === ago(3), '"Nada, de verdad" (noSpendDays) ya no pregunta por ese día')
  ok(quietDays([d(ago(1))], [], T).length === 0, 'Ayer con un movimiento: nada que preguntar')
  ok(quietDays([d(ago(1))], [], T, 5).length === 0, 'No mira antes de tu primer movimiento')
  ok(quietDays([], [], T).length === 0, 'Sin movimientos (recién llegas): nada que preguntar')
  ok(quietDays([d(ago(30))], [], T, 3, ago(1)).join() === ago(1), 'No mira antes de `since` (tu primer día en la app)')
  ok(quietDays([d(ago(30))], [], T, 2).join() === [ago(1), ago(2)].join(), 'n limita cuántos días mira')
}

if (failures) {
  console.log(`${failures} FALLARON`)
  process.exit(1)
}
console.log('TODO OK')
