/**
 * Piezas compartidas para dibujar los personajes (ver Creature.tsx): formas base, volumen 2.5D y la
 * descripción de una especie. Cada especie nueva usa SOLO estas piezas.
 */
import type { ReactNode } from 'react'

export const INK = '#2b2340'

// ---------------------------------------------------------------------------
// Formas base y volumen
// ---------------------------------------------------------------------------

/** Medio círculo con la base plana abajo (cúpula). */
export const dome = (cx: number, y: number, r: number) => `M${cx - r} ${y} A${r} ${r} 0 0 1 ${cx + r} ${y} Z`
/** Media elipse con la base plana abajo. */
export const domeE = (cx: number, y: number, rx: number, ry: number) => `M${cx - rx} ${y} A${rx} ${ry} 0 0 1 ${cx + rx} ${y} Z`
/** Medio círculo con la base plana arriba (cuenco). */
export const bowl = (cx: number, y: number, r: number) => `M${cx - r} ${y} A${r} ${r} 0 0 0 ${cx + r} ${y} Z`

/** Triángulo redondeado: relleno + trazo del mismo color con uniones redondas. */
export function RTri({ d, fill, r = 6 }: { d: string; fill: string; r?: number }) {
  return <path d={d} fill={fill} stroke={fill} strokeWidth={r} strokeLinejoin="round" />
}

/** Dibuja las formas (sin `fill` propio) con color + sombra inferior + brillo superior → volumen 2.5D. */
export function Vol({ fill, children, shine = true }: { fill: string; children: ReactNode; shine?: boolean }) {
  return (
    <>
      <g fill={fill}>{children}</g>
      <g fill="url(#crShade)">{children}</g>
      {shine && <g fill="url(#crShine)">{children}</g>}
    </>
  )
}

/** Caja de la cabeza: cada especie es más o menos cabezona. */
export interface HeadBox {
  x: number
  y: number
  w: number
  h: number
  rx: number
}

export interface Species {
  name: string
  head: HeadBox
  headColor: string
  body: string
  belly: string
  arms: string
  feet: string
  /** Centros de los ojos */
  eyes: [number, number, number, number]
  /** 'dark' = ojos grandes oscuros con brillo; 'white' = blanco + pupila */
  eyeStyle?: 'dark' | 'white'
  /** Tamaño de los ojos blancos (1 = normal) */
  eyeScale?: number
  /** Ojos oscuros sobre mancha oscura (panda): color del aro claro que los separa de la mancha */
  eyeRim?: string
  /** Geometría de la cabeza SIN fill (si no es el rectángulo redondeado de `head`) */
  headGeo?: ReactNode
  /**
   * Cómo lleva gorra/casco: 'cover' = le envuelve la parte de arriba de la cabeza;
   * 'sit' = va pequeño encima. (La rana usa 'cover' con capBehind para el casco y capPerch para la gorra.)
   */
  capMode?: 'cover' | 'sit'
  /**
   * Gorra/casco detrás de la cabeza (rana): se dibujan antes que la cabeza, así las cúpulas de los ojos
   * quedan delante y se ve llevado detrás de los ojos.
   */
  capBehind?: boolean
  /**
   * Gorra encaramada (rana): va sobre la cabeza entre las cúpulas de los ojos, un poco ladeada; las cúpulas
   * (geometría sin fill en `eyeDomes`) se vuelven a dibujar delante, así tapan el borde de la copa y los ojos se ven enteros.
   * base = altura del borde, w = ancho de la copa, tilt = inclinación en grados.
   */
  capPerch?: { base: number; w: number; tilt: number }
  /** Cúpulas de los ojos sin fill (para recortar la cabeza y redibujarlas delante de la gorra encaramada) */
  eyeDomes?: ReactNode
  /** Zona donde se apoyan los sombreros si no es la cabeza (rana: entre las cúpulas de los ojos) */
  hatZone?: { cx: number; top: number; w: number }
  /** Inclinación de los sombreros (grados) */
  tilt?: number
  /** Dónde va el moño */
  bow: [number, number]
  ears?: ReactNode
  face?: ReactNode
  snout?: ReactNode
  /** Melena sobre la cabeza — se oculta con sombrero cerrado */
  crown?: ReactNode
  /** Cuerno — con la corona sale por el centro */
  horn?: ReactNode
  tail?: ReactNode
  mouth?: 'smile' | 'wide' | 'none'
  /** Desplazamiento de los cachetes [hacia afuera, hacia abajo] (panda: que no caigan sobre las manchas) */
  cheeks?: [number, number]
  /** Brazos y barriga a medida, SIN fill (pingüino: aletas y barriga ovalada); si no, los genéricos */
  torso?: { arms?: ReactNode; belly?: ReactNode }
}
