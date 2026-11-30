/**
 * Pruebas de las acciones del registro desde SMS: configuración en el perfil y aprendizaje de categorías.
 * Usa IndexedDB en memoria (fake-indexeddb) y la base real de Dexie.
 * Ejecutar: esbuild tests/smsActions.test.ts --bundle --platform=node --outfile=smsActions.test.mjs --format=esm --external:fake-indexeddb && node smsActions.test.mjs
 */
import 'fake-indexeddb/auto'
import { db, type Transaction } from '../src/lib/db'
import { saveSmsSettings, saveTransaction } from '../src/lib/actions'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

const UID = 'u1'

async function main() {
  await db.profiles.put({ userId: UID, name: 'Prueba', avatar: 0, xp: 0, currency: 'QAR', onboarded: true })
  await db.accounts.put({ id: 'cur', userId: UID, name: 'Corriente', type: 'banco', initialBalance: 0, isPrimary: true, currency: 'QAR', color: '#000', archived: false, createdAt: 1 })

  // --- Configuración ---
  await saveSmsSettings(UID, { enabled: true })
  await saveSmsSettings(UID, { ownerNames: ['WILLINTONG RAMIREZ RODRIGUEZ'] })
  await saveSmsSettings(UID, { accounts: { '2693': 'cur' } })
  let p = (await db.profiles.get(UID))!
  ok(p.smsCapture?.enabled === true, 'saveSmsSettings: enabled')
  ok(p.smsCapture?.ownerNames?.[0] === 'WILLINTONG RAMIREZ RODRIGUEZ', 'saveSmsSettings: conserva el nombre al guardar otra cosa')
  ok(p.smsCapture?.accounts?.['2693'] === 'cur', 'saveSmsSettings: mapeo de la tarjeta')

  // --- Aprender categoría al corregir un gasto que llegó por SMS ---
  const smsTx: Transaction = {
    id: 'sms_abc',
    userId: UID,
    type: 'gasto',
    amount: 84.5,
    accountId: 'cur',
    categoryId: 'mercado',
    date: '2026-11-30',
    note: 'The Market Hall',
    createdAt: 1,
    source: 'sms',
    bankBalance: 13044.68,
  }
  await db.transactions.put(smsTx)
  await saveTransaction({ ...smsTx, categoryId: 'comida' }, false)
  p = (await db.profiles.get(UID))!
  ok(p.smsCapture?.merchantCategories?.['the market hall'] === 'comida', 'corregir la categoría de un gasto por SMS la aprende para ese comercio')
  ok(p.smsCapture?.enabled === true && p.smsCapture?.accounts?.['2693'] === 'cur', 'aprender no borra el resto de la configuración')
  ok((await db.transactions.get('sms_abc'))?.source === 'sms', 'el movimiento editado sigue marcado como SMS')

  // Un gasto normal (no SMS) no enseña nada
  const manual: Transaction = { ...smsTx, id: 'm1', note: 'Kiosko', source: undefined }
  delete manual.source
  await db.transactions.put(manual)
  await saveTransaction({ ...manual, categoryId: 'ocio' }, false)
  p = (await db.profiles.get(UID))!
  ok(p.smsCapture?.merchantCategories?.['kiosko'] === undefined, 'un gasto manual no se aprende')

  // Cambiar otra cosa (no la categoría) tampoco
  await saveTransaction({ ...smsTx, categoryId: 'comida', amount: 90 }, false)
  p = (await db.profiles.get(UID))!
  ok(Object.keys(p.smsCapture?.merchantCategories ?? {}).length === 1, 'editar el monto sin cambiar la categoría no agrega nada')

  console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
  if (failures) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
