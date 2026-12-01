import { RTri, Vol, type Species } from '../creatureKit'

// Paleta del gallo: cabeza blanca, plumaje castaño-rojizo con pechera dorada, cresta y barbilla rojas,
// cola tornasol (verde azulado + azul) con plumas de fuego.
const RED = '#ef3b47'
const RED_DK = '#d42c3c'
const BEAK ='#ffb31f'
const BEAK_DK = '#f08c00'

/** Gallo — cabeza mediana blanca, cresta grande, pico redondeado con barbilla, alas y cola alta y colorida */
const gallo: Species = {
  name: 'Gallo',
  head: { x: 28, y: 20, w: 64, h: 56, rx: 26 },
  headColor: '#fffaf3',
  body: '#c4512b',
  belly: '#ffc04d',
  arms: '#a8401f',
  feet: '#ffb31f',
  eyes: [47, 45, 73, 45],
  mouth: 'none',
  tilt: -6,
  bow: [86, 31],
  // Cresta: lóbulos altos y estrechos en fila, ligeramente ladeada; nace detrás de la coronilla.
  // Va en `ears` (como la Gallina): asoma por encima de la gorra y el casco.
  ears: (
    <g transform="rotate(-7 60 24)">
      <Vol fill={RED_DK}><ellipse cx="68.5" cy="14.5" rx="6.6" ry="10.5" transform="rotate(14 68.5 14.5)" /></Vol>
      <Vol fill={RED}><ellipse cx="50.5" cy="16" rx="6.6" ry="9.5" transform="rotate(-16 50.5 16)" /></Vol>
      <Vol fill={RED}><ellipse cx="59.5" cy="11.5" rx="7.2" ry="13.5" transform="rotate(-3 59.5 11.5)" /></Vol>
    </g>
  ),
  // Pico redondeado y barbilla (carúncula) colgando
  snout: (
    <>
      <Vol fill={RED} shine={false}>
        <ellipse cx="57.6" cy="66.5" rx="3.6" ry="5" />
        <ellipse cx="62.4" cy="66.5" rx="3.6" ry="5" />
      </Vol>
      <RTri d="M53.5 56 L66.5 56 L60 64 Z" fill={BEAK} r={5} />
      <rect x="52" y="54" width="16" height="3.2" rx="1.6" fill="#fff1c2" opacity="0.8" />
      <rect x="57.5" y="58.5" width="5" height="1.6" rx="0.8" fill={BEAK_DK} />
    </>
  ),
  // Alas en lugar de brazos
  torso: {
    arms: (
      <>
        <ellipse cx="36" cy="86" rx="6.5" ry="12" transform="rotate(24 36 86)" />
        <ellipse cx="84" cy="86" rx="6.5" ry="12" transform="rotate(-24 84 86)" />
      </>
    ),
    belly: <ellipse cx="60" cy="91" rx="14" ry="10.5" />,
  },
  // Cola alta de plumas en abanico: tornasol + fuego
  tail: (
    <>
      <Vol fill="#1b7a74"><ellipse cx="102" cy="54" rx="6" ry="18" transform="rotate(10 102 54)" /></Vol>
      <Vol fill="#2c4fa3"><ellipse cx="102" cy="68" rx="6" ry="16" transform="rotate(28 102 68)" /></Vol>
      <Vol fill="#e2412f"><ellipse cx="97" cy="80" rx="5.5" ry="13" transform="rotate(48 97 80)" /></Vol>
      <Vol fill="#ff8a2a"><ellipse cx="91" cy="89" rx="5" ry="11" transform="rotate(68 91 89)" /></Vol>
    </>
  ),
}

export default gallo
