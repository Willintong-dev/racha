import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Botón de una acción que no se deshace: el primer toque pregunta, el segundo hace (sin la ventana nativa de confirm()).
 * Un doble toque accidental no confirma: el segundo toque solo cuenta pasado medio segundo. Se desarma solo a los 5 s.
 */
export function ConfirmButton({
  onConfirm,
  ask,
  disabled,
  className = 'w-full rounded-2xl text-sm',
  label,
  children,
}: {
  onConfirm: () => void | Promise<void>
  ask: ReactNode
  disabled?: boolean
  className?: string
  /** aria-label cuando el contenido es solo un icono */
  label?: string
  children: ReactNode
}) {
  const [armed, setArmed] = useState(false)
  const armedAt = useRef(0)
  useEffect(() => {
    if (!armed) return
    const t = window.setTimeout(() => setArmed(false), 5000)
    return () => window.clearTimeout(t)
  }, [armed])
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={armed ? undefined : label}
      onClick={(e) => {
        e.stopPropagation()
        if (!armed) {
          armedAt.current = Date.now()
          return setArmed(true)
        }
        if (Date.now() - armedAt.current < 500) return
        setArmed(false)
        void onConfirm()
      }}
      className={`min-h-11 px-3 font-bold text-bad disabled:opacity-40 ${armed ? 'bg-bad/15' : ''} ${className}`}
    >
      <span aria-live="polite">{armed ? ask : children}</span>
    </button>
  )
}
