/**
 * Pruebas del lector genérico y de las plantillas aprendidas (supabase/functions/_shared/smsTemplate.ts).
 * Ejecutar: esbuild tests/smsTemplate.test.ts --bundle --platform=node --format=esm --outfile=t.mjs && node t.mjs
 */
import { addTemplate, buildTemplate, extractGeneric, matchTemplate, MAX_TEMPLATES, type SmsTemplate } from '../supabase/functions/_shared/smsTemplate'
import { findSmsDate, recognizeBankSms } from '../supabase/functions/_shared/smsParser'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

// --- Reconocer: conocido / ignorado / desconocido ---------------------------------------------
ok(recognizeBankSms('Debit Card **2693 was used for QAR 84.50 at THE MARKET HALL at 20:25 30-Nov-26 Balance: QAR 13,044.68').kind === 'parsed', 'CBQ: conocido')
ok(recognizeBankSms('Your transaction was declined. QAR 10.00').kind === 'ignored', 'Rechazo: ignorado')
ok(recognizeBankSms('Your OTP is 123456 for QAR 50.00').kind === 'ignored', 'OTP: ignorado')
ok(recognizeBankSms('Bancolombia le informa Compra por $45.000,00 en EXITO CALLE 80').kind === 'unknown', 'Otro banco: desconocido')

// --- Lector genérico ------------------------------------------------------------------------
const BANCOL = 'Bancolombia le informa Compra por $45.000,00 en EXITO CALLE 80 23:15. 01/12/2026 T.Cred *1234. Inquietudes al 6045109095'
{
  const g = extractGeneric(BANCOL, 'COP')
  ok(g?.amountText === '45.000,00' && g.currency === 'COP' && g.type === 'gasto', `Bancolombia: monto y moneda (${g?.amountText} ${g?.currency})`)
  ok(g?.merchantText === 'EXITO CALLE 80', `Bancolombia: comercio (${g?.merchantText})`)
  ok(g?.refText === '1234', `Bancolombia: tarjeta (${g?.refText})`)
}
{
  const g = extractGeneric('QNB: Your card ending 4411 was charged USD 12.99 at NETFLIX.COM on 01/12/2026', 'QAR')
  ok(g?.amountText === '12.99' && g.currency === 'USD' && g.refText === '4411', `QNB: USD 12.99, tarjeta 4411 (${JSON.stringify(g)})`)
  ok(g?.merchantText === 'NETFLIX.COM', `QNB: comercio (${g?.merchantText})`)
}
{
  const g = extractGeneric('Davivienda: Recibiste una transferencia de 250.000 COP de JUAN PEREZ', 'COP')
  ok(g?.type === 'ingreso' && g.amountText === '250.000' && g.currency === 'COP', `Ingreso: ${JSON.stringify(g)}`)
}
ok(extractGeneric('Hola! 50% de descuento este fin de semana', 'COP') === null, 'Publicidad sin monto con moneda: nada')

// --- Plantillas -------------------------------------------------------------------------------
{
  const ex = extractGeneric(BANCOL, 'COP')!
  const tpl = buildTemplate(BANCOL, ex)!
  ok(!!tpl && tpl.groups.join() === 'amount,merchant,ref', `Plantilla con monto, comercio y tarjeta (${tpl?.groups})`)
  const next = 'Bancolombia le informa Compra por $8.900,00 en RAPPI COLOMBIA 09:02. 02/12/2026 T.Cred *1234. Inquietudes al 6045109095'
  const m = tpl && matchTemplate(next, tpl)
  ok(m?.amount === 8900 && m.merchant === 'Rappi Colombia' && m.ref === '1234' && m.currency === 'COP', `Siguiente SMS calza: ${JSON.stringify(m)}`)
  ok(!matchTemplate('Bancolombia: tu clave es 1234', tpl!), 'Otro mensaje del banco no calza')
  ok(!matchTemplate('Davivienda: Recibiste una transferencia de 250.000 COP de JUAN PEREZ', tpl!), 'Mensaje de otro banco no calza')
}
{
  // El comercio al final del SMS
  const sms = 'Purchase of EUR 23,40 with card x9911 at Café Central'
  const ex = { type: 'gasto' as const, amountText: '23,40', currency: 'EUR', merchantText: 'Café Central', refText: '9911' }
  const tpl = buildTemplate(sms, ex)!
  const m = matchTemplate('Purchase of EUR 1.023,40 with card x9911 at Zara Gran Via', tpl)
  ok(m?.amount === 1023.4 && m.merchant === 'Zara Gran Via', `Comercio al final: ${JSON.stringify(m)}`)
}
ok(buildTemplate('COP 5.000', { type: 'gasto', amountText: '5.000', currency: 'COP', merchantText: '', refText: '' }) === null, 'Plantilla casi sin texto fijo: no se crea')
ok(buildTemplate('Compra por $1.000 en X', { type: 'gasto', amountText: '9.999', currency: 'COP', merchantText: '', refText: '' }) === null, 'Monto que no está en el texto: no se crea')
{
  const t: SmsTemplate = { pattern: '(', groups: [], type: 'gasto', currency: 'X', createdAt: 0 }
  ok(matchTemplate('algo', t) === null, 'Expresión rota: no revienta')
  let list: SmsTemplate[] = []
  for (let i = 0; i < 40; i++) list = addTemplate(list, { ...t, pattern: `p${i}` })
  list = addTemplate(list, { ...t, pattern: 'p39' })
  ok(list.length === MAX_TEMPLATES && list[0].pattern === 'p39' && list.filter((x) => x.pattern === 'p39').length === 1, 'Lista de plantillas: tope y sin repetir')
}

// --- Fechas -----------------------------------------------------------------------------------
ok(findSmsDate(BANCOL) === '2026-12-01', `Fecha dd/mm/yyyy (${findSmsDate(BANCOL)})`)
ok(findSmsDate('at 20:25 30-Nov-26 Balance') === '2026-11-30', 'Fecha dd-Mon-yy')
ok(findSmsDate('sin fecha') === null, 'Sin fecha: null')

if (failures) {
  console.log(`${failures} FALLARON`)
  process.exit(1)
}
console.log('TODO OK')
