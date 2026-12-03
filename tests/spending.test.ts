/**
 * Gastos por comercio (juntar sucursales del mismo comercio) y cambio frente al periodo anterior.
 * Ejecutar: esbuild tests/spending.test.ts --bundle --platform=node --format=esm --outfile=t.mjs && node t.mjs
 */
import { byMerchant, changePct, merchantKey } from '../src/lib/spending'
import type { Transaction } from '../src/lib/db'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

// --- Clave de comercio ----------------------------------------------------------------------
ok(merchantKey('EXITO CALLE 80') === merchantKey('Éxito Laureles'), 'Éxito: sucursales distintas se juntan')
ok(merchantKey('Juan Valdez') !== merchantKey('Juan Pérez'), 'nombres cortos usan dos palabras (Juan Valdez ≠ Juan Pérez)')
ok(merchantKey('Lulu Express') === 'lulu express', 'Lulu Express → "lulu express"')
ok(merchantKey('The Market Hall') === 'market', 'palabra genérica al inicio se salta')
ok(merchantKey('D1 Cra 15 #45') === 'd1 cra', 'D1 no se pierde (no es un número suelto)')
ok(merchantKey('Hardees Safarat') === merchantKey('HARDEES 123'), 'Hardees con número de sucursal')
ok(merchantKey('Netflix.com') === 'netflix', 'Netflix.com → netflix')
ok(merchantKey('') === '' && merchantKey(undefined) === '', 'sin nota → ""')
ok(merchantKey('Rappi') === merchantKey('RAPPI*RESTAURANTE'), 'Rappi con sufijo')

// --- Suma por comercio ----------------------------------------------------------------------
const tx = (note: string | undefined, amount: number): Transaction =>
  ({ id: Math.random().toString(), userId: 'u', type: 'gasto', amount, accountId: 'a', categoryId: 'mercado', date: '2026-11-20', note, createdAt: 0 }) as Transaction
const list = byMerchant(
  [tx('EXITO CALLE 80', 100), tx('Exito Laureles', 50), tx('EXITO CALLE 80', 30), tx('Ara', 40), tx(undefined, 5)],
  (t) => t.amount,
)
ok(list.length === 3, `3 grupos (${list.length})`)
ok(list[0].key === 'exito' && list[0].total === 180 && list[0].count === 3, 'Éxito primero: 180 en 3 compras')
ok(list[0].name === 'Exito', `nombre legible del grupo mezclado: "${list[0].name}"`)
ok(list[1].name === 'Ara' && list[1].total === 40, 'Ara: nombre tal cual cuando todas las notas son iguales')
ok(list[2].name === 'Sin nota' && list[2].total === 5, 'sin nota se agrupa aparte')

// --- Cambio % -------------------------------------------------------------------------------
ok(changePct(120, 100) === 20, '+20%')
ok(changePct(80, 100) === -20, '−20%')
ok(changePct(50, 0) === undefined, 'sin periodo anterior no hay comparación')

if (failures) {
  console.log(`${failures} FALLARON`)
  process.exit(1)
}
console.log('TODO OK')
