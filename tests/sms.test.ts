/**
 * Pruebas de la lectura de SMS bancarios (smsParser.ts) con mensajes reales del banco (Qatar, QAR).
 * Ejecutar: esbuild tests/sms.test.ts --bundle --platform=node --outfile=sms.test.mjs --format=esm && node sms.test.mjs
 */
import { cleanName, parseBankSms, parseSmsAmount, parseSmsDate, recognizeBankSms } from '../supabase/functions/_shared/smsParser'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}

const OWNER = { ownerNames: ['Willintong Ramírez Rodríguez'] }

const CARD = `Debit Card **2693
was used for QAR 84.50
at THE MARKET HALL
at 20:25
30-Nov-26
Balance: QAR 13,044.68
Enquiry 44490000`

const SALARY = `Your salary has been credited to
your SAV1 for QAR 14,500.00
at 17:32, 25-Nov-26
from November payroll
Balance: QAR 14,500.00`

const CREDIT_OTHER = `Current Acc xxx40113001
credited with QAR 75.00
for Transfer Credit
ref JOAN SEBASTIAN GARCIA
PUERTAS at 23:24, 29-Nov-26
Current Acc Bal: QAR 13,241.76`

const OWN_TRANSFER = `Saving Acc xxx40113101 debited
with QAR 14,500.00
for Transfer
ref WILLINTONG RAMIREZ
RODRIGUEZ at 17:56, 25-Nov-26
Saving Acc Bal: QAR 0.00,
Current Acc Bal: QAR 14,658.92`

const DECLINED = `Your online transaction on 17:59,
25-Nov-26 at TAP*Geekay QA
for QAR 398.00 was declined
due to an incorrect card type
selected at checkout. Using your
Debit Card or Himyan Debit Card
for online purchases, please
select Debit Card or QPay
(depending on the available
option) and try again.`

// --- Montos, fechas y nombres ---
ok(parseSmsAmount('84.50') === 84.5, '84.50 → 84.5')
ok(parseSmsAmount('13,044.68') === 13044.68, '13,044.68 → 13044.68 (formato inglés)')
ok(parseSmsAmount('45.000,00') === 45000, '45.000,00 → 45000 (formato latino)')
ok(parseSmsAmount('45.000') === 45000, '45.000 → 45000')
ok(parseSmsAmount('1,250') === 1250, '1,250 → 1250')
ok(parseSmsAmount('0.00,') === 0, '"0.00," (coma final) → 0')
ok(parseSmsAmount('14,658.92,') === 14658.92, '"14,658.92," (coma final) → 14658.92')
ok(Number.isNaN(parseSmsAmount('abc')), 'sin dígitos → NaN')
ok(parseSmsDate('30-Nov-26') === '2026-11-30', '30-Nov-26 → 2026-11-30')
ok(parseSmsDate('5-Jan-2027') === '2027-01-05', '5-Jan-2027 → 2027-01-05')
ok(parseSmsDate('30/11/2026') === '2026-11-30', '30/11/2026 → 2026-11-30')
ok(parseSmsDate('32-Nov-26') === null, 'día inválido → null')
ok(cleanName('THE MARKET HALL') === 'The Market Hall', 'THE MARKET HALL → The Market Hall')
ok(cleanName('KFC') === 'KFC', 'siglas cortas se conservan')

// --- Compra con tarjeta ---
const card = parseBankSms(CARD, OWNER)
ok(card?.type === 'gasto', 'tarjeta: gasto')
ok(card?.amount === 84.5 && card?.currency === 'QAR', 'tarjeta: QAR 84.50')
ok(card?.account.kind === 'card' && card?.account.ref === '2693', 'tarjeta: cuenta = tarjeta 2693')
ok(card?.counterparty === 'The Market Hall' && card?.note === 'The Market Hall', 'tarjeta: comercio')
ok(card?.date === '2026-11-30' && card?.time === '20:25', 'tarjeta: fecha y hora')
ok(card?.balances.current === 13044.68, 'tarjeta débito: el saldo es de la cuenta corriente')
ok(card?.bankKind === 'current' && card?.balanceCurrency === 'QAR', 'tarjeta débito: bankKind current, saldo en QAR')
const USD_CARD = CARD.replace('QAR 84.50', 'USD 25.00')
const usd = parseBankSms(USD_CARD, OWNER)
ok(usd?.currency === 'USD' && usd?.balanceCurrency === 'QAR' && usd?.balances.current === 13044.68, 'compra en USD: el saldo sigue en QAR (moneda del saldo aparte)')
const credit = parseBankSms(CARD.replace('Debit Card', 'Credit Card'), OWNER)
ok(credit?.type === 'gasto' && credit.amount === 84.5, 'tarjeta de crédito: gasto')
ok(credit?.bankKind === undefined && Object.keys(credit?.balances ?? { x: 1 }).length === 0 && credit?.balanceCurrency === undefined, 'tarjeta de crédito: no guarda saldo (es cupo, no cuenta)')
ok(card?.hint === 'compra', 'tarjeta: pista compra')

// --- Salario ---
const sal = parseBankSms(SALARY, OWNER)
ok(sal?.type === 'ingreso', 'salario: ingreso')
ok(sal?.amount === 14500, 'salario: 14,500.00')
ok(sal?.account.ref === 'SAV1' && sal?.account.kind === 'saving', 'salario: cuenta SAV1')
ok(sal?.counterparty === 'Salario' && sal?.hint === 'salario', 'salario: contraparte y pista')
ok(sal?.note === 'Salario · November payroll', 'salario: nota con la nómina')
ok(sal?.date === '2026-11-25' && sal?.time === '17:32', 'salario: fecha y hora')
ok(sal?.balances.saving === 14500 && sal?.bankKind === 'saving', 'salario: saldo de la cuenta de ahorro (SAV1)')

// --- Transferencia recibida de otra persona ---
const cr = parseBankSms(CREDIT_OTHER, OWNER)
ok(cr?.type === 'ingreso' && cr?.amount === 75, 'abono de otra persona: ingreso de 75')
ok(cr?.account.kind === 'current' && cr?.account.ref === '3001', 'abono: cuenta corriente …3001')
ok(cr?.note === 'Transferencia de Joan Sebastian Garcia Puertas', 'abono: nota con el nombre (aunque venga partido en dos líneas)')
ok(cr?.date === '2026-11-29' && cr?.time === '23:24', 'abono: fecha y hora')
ok(cr?.balances.current === 13241.76, 'abono: saldo de la corriente')

// --- Transferencia a otra persona (mismo formato, debited) ---
const dr = parseBankSms(CREDIT_OTHER.replace('credited', 'debited'), OWNER)
ok(dr?.type === 'gasto' && dr?.note === 'Transferencia a Joan Sebastian Garcia Puertas', 'débito a otra persona: gasto')

// --- Entre mis cuentas: se omite ---
ok(parseBankSms(OWN_TRANSFER, OWNER) === null, 'traspaso ahorro → corriente con ref = titular: se omite')
ok(parseBankSms(OWN_TRANSFER, { ownerNames: ['  willintong   ramirez rodriguez '] }) === null, 'el nombre del titular se compara sin tildes, mayúsculas ni espacios')
const cp = recognizeBankSms(OWN_TRANSFER, OWNER)
ok(cp.kind === 'checkpoint', `traspaso entre mis cuentas: punto de control (${cp.kind})`)
if (cp.kind === 'checkpoint') {
  ok(cp.sms.balances.saving === 0 && cp.sms.balances.current === 14658.92, 'punto de control: trae los dos saldos (ahorro 0, corriente 14,658.92)')
  ok(cp.sms.bankKind === 'saving' && cp.sms.account.ref === '3101' && cp.sms.time === '17:56' && cp.sms.date === '2026-11-25', 'punto de control: cuenta que movió (ahorro 3101), fecha y hora')
  ok(cp.sms.dedupKey === (recognizeBankSms(OWN_TRANSFER.replace(/\n/g, ' '), OWNER) as { sms: { dedupKey: string } }).sms.dedupKey, 'punto de control: clave estable')
}
const unknownOwner = parseBankSms(OWN_TRANSFER)
ok(unknownOwner?.type === 'gasto', 'sin nombre del titular configurado: el traspaso se ve como gasto (por eso el onboarding lo pide)')

// --- Rechazos y basura ---
ok(parseBankSms(DECLINED, OWNER) === null, 'compra rechazada: se omite')
ok(parseBankSms('Your OTP is 123456 for QAR 50.00', OWNER) === null, 'OTP: se omite')
ok(parseBankSms('Hola, ¿cómo estás?', OWNER) === null, 'mensaje cualquiera: null')
ok(parseBankSms('', OWNER) === null, 'vacío: null')

// --- No duplicar ---
ok(parseBankSms(CARD)?.dedupKey === parseBankSms(CARD.replace(/\n/g, ' '))?.dedupKey, 'mismo SMS con otros saltos de línea → misma clave')
ok(card?.dedupKey !== parseBankSms(CARD.replace('84.50', '84.51'))?.dedupKey, 'otro monto → otra clave')

// --- Cheque (el SMS no trae fecha) ---
const CHEQUE = `Cheque number 1000002
for QAR 7,072.00
has been debited
from your account xxx40113001 to MAIN BRANCH.
Balance QAR 5,899.43
If Suspicious call 44495095`
const chq = parseBankSms(CHEQUE, OWNER)
ok(chq?.parser === 'cheque' && chq.type === 'gasto' && chq.amount === 7072 && chq.currency === 'QAR', `cheque cobrado → gasto QAR 7.072 (${chq?.parser} ${chq?.amount})`)
ok(chq?.account.kind === 'current' && chq.account.ref === '3001', `cheque: cuenta corriente 3001 (${chq?.account.kind} ${chq?.account.ref})`)
ok(chq?.note === 'Cheque 1000002' && chq.date === '' && chq.balances.current === 5899.43, `cheque: nota "${chq?.note}", sin fecha, saldo ${chq?.balances.current}`)
ok(parseBankSms(CHEQUE.replace(/debited\s+from/, 'credited to'), OWNER)?.type === 'ingreso', 'cheque depositado → ingreso')

console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exit(1)
