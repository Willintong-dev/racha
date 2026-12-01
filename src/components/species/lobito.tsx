/**
 * Lobito — lobo bebé gris-azulado con máscara de husky (frente en gota clara, cejas claras, mejillas y
 * hocico claros), orejas anchas y bajas, mejillas esponjosas, mechón en la frente y cola esponjosa con punta clara.
 * Pariente del Zorro, pero con paleta fría, hocico más ancho y orejas más redondeadas.
 */
import { Vol, RTri, INK, type Species } from '../creatureKit'

const FUR = '#8e9fbd'
const FUR_DARK = '#7385a6'
const LIGHT = '#eef3fb'
const EAR_IN = '#d6dff0'
const NOSE = '#2f3448'

const lobito: Species = {
  name: 'Lobito',
  head: { x: 26, y: 19, w: 68, h: 57, rx: 27 },
  headColor: FUR, body: FUR, belly: LIGHT, arms: FUR_DARK, feet: '#55627f', eyes: [47, 46, 73, 46],
  tilt: -6,
  bow: [83, 24],
  // Orejas anchas y bajas (más redondeadas que las del zorro) con interior claro
  ears: (
    <>
      <RTri d="M28 36 L33 10 L56 23 Z" fill={FUR_DARK} r={9} />
      <RTri d="M35 28 L37.5 16.5 L48 23 Z" fill={EAR_IN} r={5} />
      <RTri d="M92 36 L87 10 L64 23 Z" fill={FUR_DARK} r={9} />
      <RTri d="M85 28 L82.5 16.5 L72 23 Z" fill={EAR_IN} r={5} />
    </>
  ),
  // Máscara de husky: mejillas esponjosas, cara inferior clara, gota clara en la frente y cejas claras
  face: (
    <>
      {/* Mechones esponjosos a los lados de las mejillas */}
      <RTri d="M30 50 L20 58 L31 62 Z" fill={FUR} r={6} />
      <RTri d="M31 59 L22 67 L34 68 Z" fill={FUR} r={6} />
      <RTri d="M90 50 L100 58 L89 62 Z" fill={FUR} r={6} />
      <RTri d="M89 59 L98 67 L86 68 Z" fill={FUR} r={6} />
      <path d="M26 56 Q38 53 50 57.5 Q60 53 70 57.5 Q82 53 94 56 Q94 76 68 76 L52 76 Q26 76 26 56 Z" fill={LIGHT} />
      {/* Frente: gota clara entre los ojos */}
      <path d="M60 31 Q65.5 42 65 51 Q64 57 60 57 Q56 57 55 51 Q54.5 42 60 31 Z" fill={LIGHT} />
      {/* Cejas claras */}
      <ellipse cx="44.5" cy="34.5" rx="4.2" ry="2.6" transform="rotate(-12 44.5 34.5)" fill={LIGHT} />
      <ellipse cx="75.5" cy="34.5" rx="4.2" ry="2.6" transform="rotate(12 75.5 34.5)" fill={LIGHT} />
    </>
  ),
  // Hocico ancho con nariz oscura redondeada
  snout: (
    <>
      <Vol fill="#f8fbff" shine={false}>
        <rect x="48" y="55" width="24" height="16" rx="8" />
      </Vol>
      <rect x="54.5" y="56" width="11" height="6.5" rx="3.25" fill={NOSE} />
      <ellipse cx="57.6" cy="57.6" rx="1.8" ry="1" fill="#fff" opacity="0.55" />
      <rect x="59.2" y="62" width="1.6" height="4.6" rx="0.8" fill={INK} />
    </>
  ),
  // Mechón esponjoso en la frente (se oculta con sombrero)
  crown: (
    <>
      <RTri d="M50 24 L52 14 L58 21 Z" fill={FUR_DARK} r={5} />
      <RTri d="M56 22 L61 11 L65 22 Z" fill={FUR_DARK} r={5} />
      <RTri d="M63 21 L69 15 L69 24 Z" fill={FUR_DARK} r={5} />
    </>
  ),
  // Cola esponjosa gris con punta clara
  tail: (
    <>
      <Vol fill={FUR_DARK}>
        <ellipse cx="92" cy="84" rx="9" ry="16" transform="rotate(40 92 84)" />
      </Vol>
      <Vol fill={LIGHT} shine={false}>
        <ellipse cx="100" cy="73" rx="6" ry="7.5" transform="rotate(40 100 73)" />
      </Vol>
    </>
  ),
}

export default lobito
