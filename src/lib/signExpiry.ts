/** Cuánto antes se avisa que vence la firma de la app de iPhone (Apple ID gratis: 7 días) */
const WARN_MS = 24 * 3600 * 1000

/** Milisegundos que faltan si hay que avisar (24 h o menos y aún no vence); si no, null */
export function expiryLeft(expiresIso: string | null | undefined, now = Date.now()) {
  const t = expiresIso ? Date.parse(expiresIso) : NaN
  if (!Number.isFinite(t)) return null
  const left = t - now
  return left > 0 && left <= WARN_MS ? left : null
}
