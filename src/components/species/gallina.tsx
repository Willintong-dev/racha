import { RTri, Vol, type Species } from '../creatureKit'

/**
 * Gallina — cabeza muy redonda color crema cálido, cresta pequeña de 3 lóbulos, pico redondeado,
 * barbilla roja, alitas redondas en lugar de brazos y colita corta de 3 plumas canela.
 * Detalle propio: tres pecas canela en la frente.
 */
const CREAM = '#ffefd6'
const WING = '#f6dcb6'
const CANELA = '#e6a866'
const RED = '#ff5a5f'
const BEAK = '#ffb22e'

const gallina: Species = {
  name: 'Gallina',
  head: { x: 23, y: 20, w: 74, h: 57, rx: 30 },
  headColor: CREAM,
  body: CREAM,
  belly: '#fffaf1',
  arms: WING,
  feet: '#ffb22e',
  eyes: [48, 49, 72, 49],
  mouth: 'none',
  tilt: -6,
  bow: [84, 25],
  // Cresta pequeña: tres lóbulos redondos (el del centro más alto). Va en `ears` (detrás de la cabeza)
  // para que asome por gorra y casco como las orejas de los demás.
  ears: (
    <Vol fill={RED}>
      <circle cx="52.5" cy="17.5" r="5.4" />
      <circle cx="60" cy="13" r="6.6" />
      <circle cx="67.5" cy="17.5" r="5.4" />
    </Vol>
  ),
  // Pecas canela en la frente
  face: (
    <g fill={CANELA} opacity="0.75">
      <circle cx="55" cy="33" r="1.6" />
      <circle cx="60" cy="31" r="1.6" />
      <circle cx="65" cy="33" r="1.6" />
    </g>
  ),
  // Pico redondeado y barbilla roja
  snout: (
    <>
      <ellipse cx="60" cy="66.5" rx="3" ry="3.8" fill={RED} />
      <RTri d="M55 57 L65 57 L60 63 Z" fill={BEAK} r={4.5} />
      <rect x="56" y="55.6" width="5" height="1.8" rx="0.9" fill="#fff" opacity="0.5" />
    </>
  ),
  // Colita corta de tres plumas redondas
  tail: (
    <>
      <Vol fill={CANELA}><ellipse cx="91" cy="77" rx="4.5" ry="9" transform="rotate(24 91 77)" /></Vol>
      <Vol fill="#f3cf9c"><ellipse cx="96" cy="84" rx="4.8" ry="9.5" transform="rotate(52 96 84)" /></Vol>
      <Vol fill={CANELA}><ellipse cx="94" cy="92" rx="4.3" ry="8" transform="rotate(78 94 92)" /></Vol>
    </>
  ),
  torso: {
    // Alitas redondas
    arms: (
      <>
        <ellipse cx="38" cy="87" rx="7" ry="10" transform="rotate(28 38 87)" />
        <ellipse cx="82" cy="87" rx="7" ry="10" transform="rotate(-28 82 87)" />
      </>
    ),
    belly: <ellipse cx="60" cy="91" rx="13" ry="10" />,
  },
}

export default gallina
