/**
 * Recordatorio de los 7 días de la app de iPhone: se avisa cuando falta un día o menos.
 * Ejecutar: esbuild tests/signExpiry.test.ts --bundle --platform=node --outfile=signExpiry.test.mjs --format=esm && node signExpiry.test.mjs
 */
import { expiryLeft } from '../src/lib/signExpiry'

let failures = 0
const ok = (c: boolean, m: string) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m)
  if (!c) failures++
}
const now = Date.parse('2026-12-14T12:00:00Z')
ok(expiryLeft('2026-12-20T12:00:00Z', now) === null, 'faltan 6 días: no avisa')
ok(expiryLeft('2026-12-15T11:00:00Z', now) === 23 * 3600 * 1000, 'faltan 23 h: avisa')
ok(expiryLeft('2026-12-14T11:00:00Z', now) === null, 'ya venció: no avisa (la app ni abriría)')
ok(expiryLeft(null, now) === null && expiryLeft('basura', now) === null, 'sin fecha (web o simulador): no avisa')
console.log(failures ? `\n${failures} FALLARON` : '\nTODO OK')
if (failures) process.exit(1)
