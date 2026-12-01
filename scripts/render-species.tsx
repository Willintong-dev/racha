/**
 * Hoja de pruebas de una especie: la dibuja sola, con cada accesorio y feliz, junto a dos especies
 * que ya están en producción (para comparar tamaño, colores y estilo). Sale un PNG.
 *
 * Uso (desde la carpeta racha):
 *   npx esbuild scripts/render-species.tsx --bundle --platform=node --format=esm --jsx=automatic \
 *     --outfile=node_modules/.tests/render-species.mjs --external:@resvg/resvg-js
 *   node node_modules/.tests/render-species.mjs src/components/species/gallo.tsx out.png
 *
 * El módulo de la especie debe tener `export default` con un objeto `Species` (ver creatureKit.tsx).
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { Resvg } from '@resvg/resvg-js'
import { writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Character, Pet } from '../src/components/Creature'
import type { Species } from '../src/components/creatureKit'

const [, , modPath, out = 'species.png'] = process.argv
if (!modPath) {
  console.error('Falta la ruta del módulo de la especie')
  process.exit(1)
}

// El módulo es .tsx: lo compila esbuild al vuelo
const esbuild = await import('esbuild')
const built = await esbuild.build({
  entryPoints: [resolve(modPath)],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
})
// Un archivo por especie: varias pruebas pueden correr a la vez
const tmp = resolve(`node_modules/.tests/species-draft-${basename(modPath).replace(/\W/g, '_')}.mjs`)
writeFileSync(tmp, built.outputFiles[0].text)
const draft: Species = (await import(pathToFileURL(tmp).href + '?t=' + Date.now())).default

const CELL = 150
const HATS: (string | undefined)[] = [undefined, 'hat_gorra', 'hat_gafas', 'hat_moño', 'hat_sombrero', 'hat_corona', 'hat_birrete', 'hat_vikingo']
const LABELS = ['sin nada', 'gorra', 'gafas', 'moño', 'sombrero', 'corona', 'birrete', 'casco']

const cell = (x: number, y: number, label: string, el: JSX.Element, bg = '#1c1c2e') => (
  <g key={label + x + y} transform={`translate(${x} ${y})`}>
    <rect width={CELL - 6} height={CELL - 6} rx="18" fill={bg} />
    <svg x="7" y="0" width={CELL - 20} height={CELL - 20} viewBox="-5 -12 130 132">
      {el}
    </svg>
    <text x={(CELL - 6) / 2} y={CELL - 14} fill="#9a9ab5" fontSize="12" fontFamily="sans-serif" textAnchor="middle">
      {label}
    </text>
  </g>
)

const cols = 5
const cells: JSX.Element[] = []
// Fila 1: referencias de producción + la nueva sin nada y feliz
cells.push(cell(0, 0, 'Zorro (prod)', <Character species={0} still />))
cells.push(cell(CELL, 0, 'Tigre (prod)', <Character species={3} still />))
cells.push(cell(CELL * 2, 0, draft.name, <Character species={0} draft={draft} still />, '#2a2440'))
cells.push(cell(CELL * 3, 0, 'feliz', <Character species={0} draft={draft} happy={1} still />, '#2a2440'))
cells.push(cell(CELL * 4, 0, 'Panda (prod)', <Character species={1} still />))
// Filas 2-3: accesorios
HATS.slice(1).forEach((h, i) => {
  const r = 1 + Math.floor(i / cols)
  const c = i % cols
  cells.push(cell(CELL * c, CELL * r, LABELS[i + 1], <Character species={0} draft={draft} hat={h} still />))
})
// Con mascota (para ver proporción)
cells.push(
  cell(
    CELL * 2,
    CELL * 2,
    'con mascota',
    <>
      <Character species={0} draft={draft} still />
      <g transform="translate(86 78) scale(0.9)">
        <Pet id="pet_perro" still />
      </g>
    </>,
  ),
)
// Tamaño pequeño (como en el ranking: 40 px)
cells.push(
  <g key="small" transform={`translate(${CELL * 3} ${CELL * 2})`}>
    <rect width={CELL - 6} height={CELL - 6} rx="18" fill="#1c1c2e" />
    <svg x="52" y="40" width="40" height="40" viewBox="-5 -12 130 132">
      <Character species={0} draft={draft} still />
    </svg>
    <text x={(CELL - 6) / 2} y={CELL - 14} fill="#9a9ab5" fontSize="12" fontFamily="sans-serif" textAnchor="middle">
      40 px
    </text>
  </g>,
)

const W = CELL * cols
const H = CELL * 3
const svg = renderToStaticMarkup(
  <svg xmlns="http://www.w3.org/2000/svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
    <rect width={W} height={H} fill="#0b0b14" />
    {cells}
  </svg>,
)
const png = new Resvg(svg, { fitTo: { mode: 'width', value: W * 2 }, font: { loadSystemFonts: true } }).render().asPng()
writeFileSync(out, png)
console.log('OK', out)
