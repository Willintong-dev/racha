import { motion } from 'framer-motion'
import { Page } from '../components/ui'

/** Pestaña de una sección que todavía no está lista */
export function ComingSoon({ emoji, title, text, bullets }: { emoji: string; title: string; text: string; bullets: string[] }) {
  return (
    <Page>
      <h1 className="text-2xl font-black">{title}</h1>
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="mt-6 rounded-3xl border border-accent/30 bg-gradient-to-br from-accent/20 to-accent2/10 p-6 text-center"
      >
        <motion.div className="text-6xl" animate={{ y: [0, -8, 0], rotate: [0, -6, 6, 0] }} transition={{ repeat: Infinity, duration: 2.6 }}>
          {emoji}
        </motion.div>
        <span className="mt-4 inline-block rounded-full bg-accent px-3 py-1 text-xs font-black tracking-widest text-white uppercase">Próximamente</span>
        <p className="mt-3 text-sm text-muted">{text}</p>
        <ul className="mt-4 flex flex-col gap-2 text-left text-sm">
          {bullets.map((b) => (
            <li key={b} className="rounded-2xl bg-card/60 px-4 py-2.5 font-bold">
              {b}
            </li>
          ))}
        </ul>
      </motion.div>
    </Page>
  )
}

export function DebtsComingSoon() {
  return (
    <ComingSoon
      emoji="🎯"
      title="Deudas"
      text="Estamos preparando esta sección para que salgas de tus deudas más rápido."
      bullets={['💳 Todas tus deudas en un solo lugar', '🧮 Plan para pagar primero la que más te cuesta', '📅 Avisos antes de cada cuota', '🕊️ Cuenta regresiva hasta quedar libre']}
    />
  )
}
