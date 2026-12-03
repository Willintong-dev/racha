/** Cuadrícula para elegir el día de pago (1–31). 29–31 en meses cortos = último día del mes (ver payPeriod). */
export function PaydayPicker({ value, onChange }: { value: number | undefined; onChange: (day: number) => void }) {
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5" role="radiogroup" aria-label="Día de pago">
        {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={value === d}
            onClick={() => onChange(d)}
            className={`h-10 rounded-xl text-sm font-extrabold tabular-nums transition-colors ${value === d ? 'bg-accent text-white' : 'bg-card2 text-ink'}`}
          >
            {d}
          </button>
        ))}
      </div>
      {value !== undefined && value > 28 && (
        <p className="mt-2 text-xs text-muted">En los meses que no tienen día {value}, cuenta el último día del mes.</p>
      )}
    </div>
  )
}
