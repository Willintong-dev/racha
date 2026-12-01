import { useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react'

/**
 * Guía paso a paso para crear la automatización de Atajos (iOS no deja que una app la cree).
 * Cada paso es una pantalla DIBUJADA que imita la app Atajos, con un aro animado donde hay que tocar.
 * Los textos de Atajos salen en el idioma del iPhone, para que coincidan con lo que el usuario ve.
 */

const EN = typeof navigator !== 'undefined' && !navigator.language?.toLowerCase().startsWith('es')

/** Textos tal como aparecen en la app Atajos */
const T = EN
  ? {
      shortcuts: 'Shortcuts',
      automation: 'Automation',
      gallery: 'Gallery',
      personal: 'Personal Automation',
      message: 'Message',
      email: 'Email',
      time: 'Time of Day',
      alarm: 'Alarm',
      when: 'When I get a message',
      sender: 'Sender',
      contains: 'Message Contains',
      choose: 'Choose',
      afterConfirm: 'Run After Confirmation',
      immediately: 'Run Immediately',
      notify: 'Notify When Run',
      next: 'Next',
      blank: 'New Blank Automation',
      addAction: 'Add Action',
      searchApps: 'Search Apps and Actions',
      input: 'Shortcut Input',
      done: 'Done',
      with: 'with',
    }
  : {
      shortcuts: 'Atajos',
      automation: 'Automatización',
      gallery: 'Galería',
      personal: 'Automatización personal',
      message: 'Mensaje',
      email: 'Correo',
      time: 'Hora del día',
      alarm: 'Alarma',
      when: 'Al recibir un mensaje',
      sender: 'Remitente',
      contains: 'El mensaje contiene',
      choose: 'Elegir',
      afterConfirm: 'Ejecutar tras confirmación',
      immediately: 'Ejecutar inmediatamente',
      notify: 'Notificar al ejecutar',
      next: 'Siguiente',
      blank: 'Nueva automatización en blanco',
      addAction: 'Añadir acción',
      searchApps: 'Buscar apps y acciones',
      input: 'Entrada del atajo',
      done: 'OK',
      with: 'con',
    }

const ACTION = 'Registrar SMS en Racha'

export function AutomationTutorial({ currency }: { currency: string }) {
  const steps: { title: ReactNode; screen: ReactNode }[] = [
    {
      title: (
        <>
          Abre <b>{T.shortcuts}</b> y toca la pestaña <b>{T.automation}</b>, abajo.
        </>
      ),
      screen: <ScreenTabs />,
    },
    {
      title: (
        <>
          Toca el <b>+</b> de arriba a la derecha.
        </>
      ),
      screen: <ScreenPlus />,
    },
    {
      title: (
        <>
          Baja y elige <b>{T.message}</b>.
        </>
      ),
      screen: <ScreenTriggers />,
    },
    {
      title: (
        <>
          En <b>{T.contains}</b> escribe <b>{currency}</b>. Deja <b>{T.sender}</b> vacío. Marca <b>{T.immediately}</b> y toca <b>{T.next}</b>.
        </>
      ),
      screen: <ScreenWhen currency={currency} />,
    },
    {
      title: (
        <>
          Toca <b>{T.blank}</b>.
        </>
      ),
      screen: <ScreenBlank />,
    },
    {
      title: (
        <>
          Toca <b>{T.addAction}</b>, busca <b>Racha</b> y elige <b>{ACTION}</b>.
        </>
      ),
      screen: <ScreenSearch />,
    },
    {
      title: (
        <>
          Toca la palabra <b>Mensaje</b> (en azul), elige <b>{T.input}</b> y toca <b>{T.done}</b>. ¡Listo!
        </>
      ),
      screen: <ScreenAction />,
    },
  ]

  const [i, setI] = useState(0)
  const [dir, setDir] = useState(1)
  const go = (n: number) => {
    if (n < 0 || n >= steps.length) return
    setDir(n > i ? 1 : -1)
    setI(n)
  }
  const last = i === steps.length - 1

  return (
    <div className="rounded-3xl bg-card2 p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-xs font-black tracking-widest text-accent uppercase">
          Paso {i + 1} de {steps.length}
        </span>
        <div className="flex gap-1">
          {steps.map((_, n) => (
            <motion.span key={n} className="h-1.5 rounded-full" animate={{ width: n === i ? 16 : 6, background: n <= i ? '#8b5cf6' : '#2a2a42' }} />
          ))}
        </div>
      </div>

      <motion.div
        className="touch-pan-y"
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.25}
        onDragEnd={(_, info) => {
          if (info.offset.x < -50) go(i + 1)
          else if (info.offset.x > 50) go(i - 1)
        }}
      >
        <AnimatePresence mode="wait" custom={dir} initial={false}>
          <motion.div
            key={i}
            custom={dir}
            initial={{ opacity: 0, x: 30 * dir }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -30 * dir }}
            transition={{ duration: 0.18 }}
          >
            <Phone>{steps[i].screen}</Phone>
            <p className="mt-3 min-h-[3.5rem] text-center text-sm leading-snug">{steps[i].title}</p>
          </motion.div>
        </AnimatePresence>
      </motion.div>

      <div className="mt-2 flex gap-2">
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
            Abrir {T.shortcuts}
          </a>
        ) : (
          <button type="button" onClick={() => go(i + 1)} className="grad flex flex-1 items-center justify-center gap-1 rounded-2xl py-3 font-extrabold text-white">
            Siguiente <ChevronRight size={18} />
          </button>
        )}
      </div>
      {!last && (
        <a href="shortcuts://" className="mt-2 block text-center text-sm font-bold text-accent">
          Abrir {T.shortcuts} ya
        </a>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Pantallas dibujadas (imitan Atajos en modo oscuro)
// ---------------------------------------------------------------------------

function Phone({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-[230px] rounded-[34px] border-[5px] border-[#2a2a36] bg-black p-1.5 shadow-xl">
      <div className="relative h-[330px] overflow-hidden rounded-[26px] bg-[#000] text-[11px] text-white">
        <div className="mx-auto mt-1.5 h-[14px] w-[64px] rounded-full bg-[#111]" />
        {children}
      </div>
    </div>
  )
}

/** Aro que late alrededor de lo que hay que tocar */
function Tap({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span className={`relative inline-flex ${className}`}>
      {children}
      <motion.span
        className="pointer-events-none absolute -inset-1.5 rounded-xl border-2 border-[#ffd23f]"
        animate={{ opacity: [1, 0.35, 1], scale: [1, 1.06, 1] }}
        transition={{ repeat: Infinity, duration: 1.2 }}
      />
      <motion.span
        className="pointer-events-none absolute -right-2 -bottom-3 text-base"
        animate={{ y: [0, -3, 0] }}
        transition={{ repeat: Infinity, duration: 1.2 }}
      >
        👆
      </motion.span>
    </span>
  )
}

const Title = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div className="flex items-center justify-between px-3 pt-2">
    <p className="text-[17px] font-bold">{children}</p>
    {right}
  </div>
)
const Row = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <div className={`flex items-center justify-between border-b border-white/10 px-3 py-2 last:border-0 ${className}`}>{children}</div>
)
const Card = ({ children }: { children: ReactNode }) => <div className="mx-3 mt-2 overflow-hidden rounded-xl bg-[#1c1c1e]">{children}</div>
const Muted = ({ children }: { children: ReactNode }) => <span className="text-white/45">{children}</span>

function TabBar({ highlight }: { highlight?: boolean }) {
  return (
    <div className="absolute inset-x-0 bottom-0 flex justify-around border-t border-white/10 bg-[#111] px-2 pt-1.5 pb-3 text-[9px]">
      <span className="flex flex-col items-center gap-0.5 text-white/45">
        <span className="text-sm">▦</span>
        {T.shortcuts}
      </span>
      {highlight ? (
        <Tap>
          <span className="flex flex-col items-center gap-0.5 text-[#0a84ff]">
            <span className="text-sm">⏱</span>
            {T.automation}
          </span>
        </Tap>
      ) : (
        <span className="flex flex-col items-center gap-0.5 text-[#0a84ff]">
          <span className="text-sm">⏱</span>
          {T.automation}
        </span>
      )}
      <span className="flex flex-col items-center gap-0.5 text-white/45">
        <span className="text-sm">✦</span>
        {T.gallery}
      </span>
    </div>
  )
}

function ScreenTabs() {
  return (
    <>
      <Title>{T.shortcuts}</Title>
      <div className="mt-2 grid grid-cols-2 gap-2 px-3">
        {['#ff9f0a', '#30d158', '#bf5af2', '#0a84ff'].map((c) => (
          <div key={c} className="h-14 rounded-xl" style={{ background: c, opacity: 0.85 }} />
        ))}
      </div>
      <TabBar highlight />
    </>
  )
}

function ScreenPlus() {
  return (
    <>
      <Title
        right={
          <Tap>
            <Plus size={18} className="text-[#0a84ff]" />
          </Tap>
        }
      >
        {T.automation}
      </Title>
      <p className="mt-16 px-6 text-center text-white/45">{EN ? 'No automations yet' : 'Aún no hay automatizaciones'}</p>
      <TabBar />
    </>
  )
}

function ScreenTriggers() {
  return (
    <>
      <Title>{T.personal}</Title>
      <Card>
        <Row>
          <span>⏰ {T.time}</span>
        </Row>
        <Row>
          <span>⏱ {T.alarm}</span>
        </Row>
        <Row>
          <span>✉️ {T.email}</span>
        </Row>
        <Row>
          <Tap>
            <span>💬 {T.message}</span>
          </Tap>
        </Row>
      </Card>
    </>
  )
}

function ScreenWhen({ currency }: { currency: string }) {
  return (
    <>
      <div className="flex items-center justify-between px-3 pt-2">
        <Muted>‹</Muted>
        <p className="font-bold">{T.when}</p>
        <Tap>
          <span className="font-bold text-[#0a84ff]">{T.next}</span>
        </Tap>
      </div>
      <Card>
        <Row>
          <span>{T.sender}</span>
          <Muted>{T.choose}</Muted>
        </Row>
        <Row>
          <span>{T.contains}</span>
          <Tap>
            <span className="font-bold text-[#0a84ff]">{currency}</span>
          </Tap>
        </Row>
      </Card>
      <Card>
        <Row>
          <span>{T.afterConfirm}</span>
        </Row>
        <Row>
          <Tap>
            <span>{T.immediately}</span>
          </Tap>
          <span className="text-[#0a84ff]">✓</span>
        </Row>
        <Row>
          <span>{T.notify}</span>
          <span className="h-4 w-7 rounded-full bg-[#30d158]" />
        </Row>
      </Card>
    </>
  )
}

function ScreenBlank() {
  return (
    <>
      <Title>{T.automation}</Title>
      <Card>
        <Row>
          <Tap>
            <span className="text-[#0a84ff]">✚ {T.blank}</span>
          </Tap>
        </Row>
      </Card>
      <p className="mt-3 px-3 text-white/45">{EN ? 'Suggestions' : 'Sugerencias'}</p>
      <Card>
        <Row>
          <Muted>…</Muted>
        </Row>
        <Row>
          <Muted>…</Muted>
        </Row>
      </Card>
    </>
  )
}

function ScreenSearch() {
  return (
    <>
      <div className="mx-3 mt-3 flex items-center gap-1.5 rounded-xl bg-[#1c1c1e] px-2 py-1.5">
        <Search size={12} className="text-white/45" />
        <span>Racha</span>
        <span className="ml-auto text-white/45">✕</span>
      </div>
      <p className="mt-3 px-3 text-white/45">Racha</p>
      <Card>
        <Row>
          <Tap>
            <span className="flex items-center gap-2">
              <span className="grid h-5 w-5 place-items-center rounded-md bg-gradient-to-br from-[#8b5cf6] to-[#ec4899] text-[10px]">🔥</span>
              {ACTION}
            </span>
          </Tap>
        </Row>
      </Card>
      <p className="mt-3 px-3 text-white/45">{T.searchApps}</p>
    </>
  )
}

function ScreenAction() {
  return (
    <>
      <div className="flex items-center justify-between px-3 pt-2">
        <Muted>‹</Muted>
        <p className="font-bold">{T.automation}</p>
        <span className="font-bold text-[#0a84ff]">{T.done}</span>
      </div>
      <div className="mx-3 mt-3 rounded-xl bg-[#1c1c1e] p-2.5 leading-relaxed">
        <span className="mr-1 inline-grid h-5 w-5 place-items-center rounded-md bg-gradient-to-br from-[#8b5cf6] to-[#ec4899] align-middle text-[10px]">🔥</span>
        {ACTION} {T.with}{' '}
        <Tap>
          <span className="rounded bg-[#0a84ff]/25 px-1 text-[#0a84ff]">Mensaje</span>
        </Tap>
      </div>
      <Card>
        <Row>
          <span className="flex items-center gap-1.5">
            <span className="rounded bg-[#0a84ff] px-1 text-[9px]">≡</span>
            <b>{T.input}</b>
          </span>
        </Row>
      </Card>
      <p className="mt-2 px-3 text-white/45">{EN ? '↑ choose this one' : '↑ elige esta'}</p>
    </>
  )
}
