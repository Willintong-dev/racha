/**
 * Ícono y pantalla de arranque de la app de iOS, a partir de public/icon.svg.
 * - Ícono: 1024×1024 a sangre (iOS redondea las esquinas solo).
 * - Arranque: fondo de la app con el logo al centro (2732×2732, iOS lo recorta según la pantalla).
 * Uso (desde la carpeta racha): npm i --no-save @resvg/resvg-js && node scripts/ios-assets.mjs
 */
import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'

const svg = readFileSync('public/icon.svg', 'utf8')
const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
// Ícono a sangre: sin esquinas redondeadas
const fullBleed = inner.replace('rx="112"', 'rx="0"')

const png = (markup, size) => new Resvg(markup, { fitTo: { mode: 'width', value: size } }).render().asPng()

const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${fullBleed}</svg>`
writeFileSync('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png', png(icon, 1024))

const S = 2732
const L = 520 // logo al centro
const splash = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}">
  <rect width="${S}" height="${S}" fill="#0b0b14"/>
  <svg x="${(S - L) / 2}" y="${(S - L) / 2}" width="${L}" height="${L}" viewBox="0 0 512 512">${inner}</svg>
</svg>`
const sp = png(splash, S)
for (const f of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
  writeFileSync(`ios/App/App/Assets.xcassets/Splash.imageset/${f}`, sp)
}
console.log('OK ícono y arranque')
