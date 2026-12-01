import { useState, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { ChevronLeft, ChevronRight } from 'lucide-react'

/**
 * Guía paso a paso para crear la automatización de Atajos (iOS no deja que una app la cree).
 * Usa capturas REALES de Atajos en iOS 26 (public/guia-sms/01…12.jpg) con un recuadro animado donde hay
 * que tocar. Los recuadros van en % de la imagen: [izquierda, arriba, derecha, abajo].
 * Los textos nombran el botón como sale en inglés y, entre paréntesis, en español.
 */

type Box = [number, number, number, number]

interface Step {
  img: string
  boxes: Box[]
  title: ReactNode
}

export const steps = (currency: string): Step[] => [
  {
    img: '01',
    boxes: [[41, 87.5, 59, 96]],
    title: (
      <>
        Abre la app <b>Atajos</b> y toca el <b>+</b> de abajo.
      </>
    ),
  },
  {
    img: '02',
    boxes: [[84, 52.5, 97, 58.5]],
    title: (
      <>
        Si sale <i>“What do you want your shortcut to do?”</i>, ciérralo con la <b>X</b>.
      </>
    ),
  },
  {
    img: '03',
    boxes: [[5, 39.5, 95, 47.3]],
    title: (
      <>
        En el buscador escribe <b>when</b> y toca <b>Message</b> (Mensaje).
      </>
    ),
  },
  {
    img: '04',
    boxes: [[7, 30.8, 27, 34.4]],
    title: (
      <>
        Toca la <b>primera</b> palabra azul: <b>Sender</b> (Remitente).
      </>
    ),
  },
  {
    img: '05',
    boxes: [[3, 37.8, 63, 42.6]],
    title: (
      <>
        Elige <b>Message</b> (Mensaje).
      </>
    ),
  },
  {
    img: '06',
    boxes: [[52.5, 27, 66.5, 30.8]],
    title: (
      <>
        Toca <b>Text</b> (Texto) y escribe <b>{currency}</b>.
      </>
    ),
  },
  {
    img: '07',
    boxes: [
      [52.5, 21.3, 67.5, 25.1],
      [76, 37.5, 93, 41.5],
    ],
    title: (
      <>
        Debe decir <b>Message contains {currency}</b>. Deja <b>Confirm Before Run</b> apagado.
      </>
    ),
  },
  {
    img: '08',
    boxes: [[4.5, 26.5, 95.5, 33.2]],
    title: (
      <>
        Abajo, en <b>Search</b>, escribe <b>Racha</b> y toca <b>Registrar SMS en Racha</b>.
      </>
    ),
  },
  {
    img: '09',
    boxes: [[74.5, 52.6, 93.5, 56.6]],
    title: (
      <>
        Toca la palabra gris <b>Mensaje</b>, a la derecha.
      </>
    ),
  },
  {
    img: '10',
    boxes: [[3.5, 49.8, 41, 55.6]],
    title: (
      <>
        Toca <b>Select Variable</b> (Seleccionar variable).
      </>
    ),
  },
  {
    img: '11',
    boxes: [[36.5, 37.6, 63.5, 41.2]],
    title: (
      <>
        Toca <b>Message</b>: la burbuja azul entre los dos bloques.
      </>
    ),
  },
  {
    img: '12',
    boxes: [
      [3.5, 2, 15.5, 7.6],
      [76, 47.8, 93, 51.5],
    ],
    title: (
      <>
        ¡Listo! Toca <b>‹</b> arriba para guardar. Si no quieres el aviso “Done”, apaga <b>Show When Run</b>.
      </>
    ),
  },
]

export function AutomationTutorial({ currency }: { currency: string }) {
  const list = steps(currency)
  const [i, setI] = useState(0)
  const [dir, setDir] = useState(1)
  const go = (n: number) => {
    if (n < 0 || n >= list.length) return
    setDir(n > i ? 1 : -1)
    setI(n)
  }
  const step = list[i]
  const last = i === list.length - 1

  return (
    <div className="rounded-3xl bg-card2 p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-xs font-black tracking-widest text-accent uppercase">
          Paso {i + 1} de {list.length}
        </span>
        <div className="flex gap-1">
          {list.map((_, n) => (
            <motion.span key={n} className="block h-1.5 rounded-full" animate={{ width: n === i ? 14 : 5, background: n <= i ? '#8b5cf6' : '#3a3a55' }} />
          ))}
        </div>
      </div>

      {/* Alto fijo (3 líneas): al cambiar de paso el texto no empuja la imagen */}
      <p className="mb-3 flex min-h-[4.2rem] items-center justify-center text-center text-[15px] leading-snug">{step.title}</p>

      {/* Alto fijo para la captura: mientras una sale y entra la otra, la sección no se encoge y la página no salta */}
      <motion.div
        className="relative mx-auto h-[522px] w-[240px] touch-pan-y"
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.25}
        onDragEnd={(_, info) => {
          if (info.offset.x < -50) go(i + 1)
          else if (info.offset.x > 50) go(i - 1)
        }}
      >
        {/* Solo animación de entrada: con salida (AnimatePresence "wait") la imagen se trababa al tocar rápido */}
        <motion.div
          key={i}
          initial={{ opacity: 0, x: 24 * dir }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.18 }}
          className="absolute inset-x-0 top-0 overflow-hidden rounded-[22px] border border-white/10 bg-black shadow-xl"
        >
          <Shot step={step} />
        </motion.div>
      </motion.div>

      {/* Precarga la siguiente captura para que no parpadee */}
      {!last && <link rel="prefetch" href={`/guia-sms/${list[i + 1].img}.jpg`} />}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={() => go(i - 1)}
          disabled={i === 0}
          className="flex items-center justify-center rounded-2xl bg-card px-4 py-3 font-bold disabled:opacity-30"
          aria-label="Paso anterior"
        >
          <ChevronLeft size={18} />
        </button>
        {last ? (
          <a href="shortcuts://" className="grad flex flex-1 items-center justify-center rounded-2xl py-3 font-extrabold text-white">
            Abrir Atajos
          </a>
        ) : (
          <button type="button" onClick={() => go(i + 1)} className="grad flex flex-1 items-center justify-center gap-1 rounded-2xl py-3 font-extrabold text-white">
            Siguiente <ChevronRight size={18} />
          </button>
        )}
      </div>
      {!last && (
        <a href="shortcuts://" className="mt-2 block text-center text-sm font-bold text-accent">
          Abrir Atajos ya
        </a>
      )}
    </div>
  )
}

/** Captura real con los recuadros animados donde hay que tocar */
export function Shot({ step }: { step: Step }) {
  return (
    <>
      <img src={`/guia-sms/${step.img}.jpg`} alt="" className="block w-full select-none" draggable={false} />
      {step.boxes.map(([l, t, r, b], n) => (
        <motion.span
          key={n}
          className="pointer-events-none absolute rounded-xl border-[3px] border-[#ffd23f]"
          style={{ left: `${l}%`, top: `${t}%`, width: `${r - l}%`, height: `${b - t}%` }}
          animate={{ opacity: [1, 0.35, 1], scale: [1, 1.06, 1] }}
          transition={{ repeat: Infinity, duration: 1.2, delay: n * 0.3 }}
        />
      ))}
    </>
  )
}
