import { bowl, Vol, type Species } from '../creatureKit'

// Mapache — cabezón y redondo, gris azulado con antifaz oscuro, hocico claro y cola anillada.
const GRAY = '#8f9bb3'
const GRAY_D = '#7a87a1'
const LIGHT = '#eef1f7'
const MASK = '#3f4760'
const PAW = '#3f4760'
const RING = '#c3cbdb'
/** Silueta de la cola: base fina tras el cuerpo, ancha en el medio, punta redonda arriba */
const TAIL = 'M74 100 Q110 104 109 74 A8.5 8.5 0 0 0 92 72 Q93 87 74 88 Z'

const mapache: Species = {
  name: 'Mapache',
  head: { x: 23, y: 18, w: 74, h: 58, rx: 28 },
  headColor: GRAY, body: GRAY, belly: LIGHT, arms: PAW, feet: PAW,
  eyes: [46.5, 48, 73.5, 48], eyeRim: '#68728a', cheeks: [3, 7],
  bow: [84, 22],
  ears: (
    <>
      <circle cx="32" cy="25" r="11" fill={GRAY_D} />
      <circle cx="32" cy="26" r="6" fill={LIGHT} />
      <circle cx="88" cy="25" r="11" fill={GRAY_D} />
      <circle cx="88" cy="26" r="6" fill={LIGHT} />
    </>
  ),
  face: (
    <>
      {/* Cejas claras sobre el antifaz */}
      <g fill={LIGHT}>
        <ellipse cx="44" cy="37" rx="10" ry="4.5" transform="rotate(-8 44 37)" />
        <ellipse cx="76" cy="37" rx="10" ry="4.5" transform="rotate(8 76 37)" />
      </g>
      {/* Hocico / cara inferior clara */}
      <path d={bowl(60, 53, 17)} fill={LIGHT} />
      {/* Antifaz: dos gotas unidas por el puente */}
      <g fill={MASK}>
        <ellipse cx="45" cy="49.5" rx="14" ry="10.5" transform="rotate(16 45 49.5)" />
        <ellipse cx="75" cy="49.5" rx="14" ry="10.5" transform="rotate(-16 75 49.5)" />
        <rect x="50" y="42" width="20" height="9" rx="4.5" />
      </g>
    </>
  ),
  snout: <rect x="55" y="57" width="10" height="6.5" rx="3.25" fill={MASK} />,
  tail: (
    // Cola esponjosa: silueta curva (como la del zorro, más gruesa) que sale de detrás del cuerpo y sube;
    // los anillos oscuros son elipses recortadas a la silueta que siguen la curva; punta oscura
    <>
      <defs>
        <clipPath id="crMapacheTail">
          <path d={TAIL} />
        </clipPath>
      </defs>
      <path d={TAIL} fill={RING} />
      <g clipPath="url(#crMapacheTail)" fill={MASK}>
        <circle cx="100.5" cy="65" r="10" />
        <ellipse cx="101" cy="85" rx="15" ry="4" transform="rotate(18 101 85)" />
        <ellipse cx="88" cy="95.5" rx="14" ry="4" transform="rotate(72 88 95.5)" />
      </g>
      <Vol fill="none">
        <path d={TAIL} />
      </Vol>
    </>
  ),
}

export default mapache
