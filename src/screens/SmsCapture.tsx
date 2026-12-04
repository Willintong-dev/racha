import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { routeName } from '../components/OwnRouteAsk'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Check, Copy, Plus, Trash2 } from 'lucide-react'
import { useData } from '../lib/data'
import { useAuth } from '../lib/auth'
import { lastSmsImport, saveSmsSettings, undoSmsImport } from '../lib/actions'
import { celebrate } from '../lib/celebrate'
import { money, parseDate, todayStr } from '../lib/format'
import { payPeriod } from '../lib/finance'
import {
  connectThisIPhone,
  createSmsToken,
  getSmsTokenStatus,
  hasNativeSmsToken,
  isNativeIOS,
  parseBankSms,
  revokeSmsToken,
  SHORTCUT_URL,
  SMS_ENDPOINT,
  type SmsTokenStatus,
} from '../lib/smsCapture'
import { BigButton, Page } from '../components/ui'
import { AutomationTutorial } from '../components/AutomationTutorial'
import { useSync } from '../lib/syncProvider'
import { ConfirmButton } from '../components/ConfirmButton'

/** Pantalla "Registro desde SMS": código personal, nombre en el banco, cuentas, prueba y atajo de iOS. */
export function SmsCapture() {
  const navigate = useNavigate()
  const { mode } = useAuth()
  const { profile, userId, accounts, txs, pendingSms } = useData()
  const sms = profile.smsCapture ?? {}
  const active = accounts.filter((a) => !a.archived)
  const primary = active.find((a) => a.isPrimary) ?? active[0]

  // --- Código personal ---
  const [status, setStatus] = useState<SmsTokenStatus | null | undefined>(undefined)
  const [statusError, setStatusError] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (mode !== 'supabase') return
    let alive = true
    getSmsTokenStatus()
      .then((s) => alive && setStatus(s))
      .catch((e: Error) => alive && setStatusError(e.message))
    return () => {
      alive = false
    }
  }, [mode])

  const newToken = async () => {
    if (busy) return
    setBusy(true)
    try {
      const t = await createSmsToken()
      setToken(t)
      setStatus({ createdAt: new Date().toISOString(), lastUsedAt: null })
      setStatusError('')
      // Generar el código es decir "sí, quiero": se enciende aunque antes hubiera tocado "Ahora no"
      if (sms.enabled !== true) await saveSmsSettings(userId, { enabled: true })
    } catch (e) {
      celebrate.emit({ kind: 'warn', text: `No se pudo crear el código: ${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }

  // --- App nativa: el código se guarda solo en el iPhone (no hay que copiar nada) ---
  const [nativeReady, setNativeReady] = useState<boolean | undefined>(isNativeIOS ? undefined : false)
  useEffect(() => {
    if (isNativeIOS)
      void hasNativeSmsToken(userId)
        .then(setNativeReady)
        .catch(() => setNativeReady(false))
  }, [userId])
  const connect = async () => {
    if (busy) return
    setBusy(true)
    try {
      await connectThisIPhone(userId)
      setNativeReady(true)
      setStatus({ createdAt: new Date().toISOString(), lastUsedAt: null })
      setStatusError('')
      if (sms.enabled !== true) await saveSmsSettings(userId, { enabled: true })
      celebrate.emit({ kind: 'info', text: '📩 Este iPhone quedó conectado. Falta el último paso: la automatización' })
    } catch (e) {
      celebrate.emit({ kind: 'warn', text: `No se pudo conectar: ${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }
  const toggle = async (on: boolean) => {
    await saveSmsSettings(userId, { enabled: on })
    // En el iPhone nativo, encender es todo lo que hace falta para el código
    if (on && isNativeIOS && !nativeReady) await connect()
  }

  const revoke = async () => {
    if (busy) return
    setBusy(true)
    try {
      await revokeSmsToken()
      setToken('')
      setStatus(null)
      setNativeReady(false)
    } catch (e) {
      celebrate.emit({ kind: 'warn', text: `No se pudo desactivar: ${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }

  // --- Nombre en el banco ---
  const [owner, setOwner] = useState(sms.ownerNames?.[0] ?? '')
  const ownerSaved = (sms.ownerNames?.[0] ?? '') === owner.trim()
  const saveOwner = async () => {
    const v = owner.trim()
    await saveSmsSettings(userId, { ownerNames: v ? [v] : [] })
    celebrate.emit({ kind: 'info', text: v ? 'Nombre guardado ✓' : 'Nombre borrado' })
  }

  // --- Tarjetas y cuentas ---
  const mapping = sms.accounts ?? {}
  const [newRef, setNewRef] = useState('')
  const [newAcc, setNewAcc] = useState(primary?.id ?? '')
  const setRef = async (ref: string, accountId: string | null) => {
    const next = { ...mapping }
    if (accountId) next[ref] = accountId
    else delete next[ref]
    await saveSmsSettings(userId, { accounts: next })
  }
  const addRef = async () => {
    const ref = newRef.trim().toUpperCase()
    if (!ref || !newAcc) return
    await setRef(ref, newAcc)
    setNewRef('')
  }

  // --- Probar un SMS (se lee aquí mismo, no se guarda nada) ---
  const [sample, setSample] = useState('')
  const parsed = useMemo(() => (sample.trim() ? parseBankSms(sample, { ownerNames: sms.ownerNames }) : undefined), [sample, sms.ownerNames])
  const parsedAccount = parsed ? active.find((a) => a.id === mapping[parsed.account.ref]) : undefined

  const enabled = sms.enabled !== false

  // --- Estado de los 3 pasos ---
  const since = payPeriod(profile.payday, todayStr()).start
  const [lastImport, setLastImport] = useState<{ at: number; ids: string[] } | undefined>()
  const refreshImport = () => void lastSmsImport(userId).then(setLastImport)
  useEffect(refreshImport, [userId, txs?.length])
  const connected = isNativeIOS ? nativeReady === true : !!(status || token)
  // La automatización funciona si llegó al menos un SMS SOLO (no de una carga en bloque: esos comparten createdAt)
  const smsArrived = useMemo(() => {
    const sms = [...(txs ?? []), ...(pendingSms ?? [])].filter((t) => t.source === 'sms')
    const perAt = new Map<number, number>()
    for (const t of sms) perAt.set(t.createdAt, (perAt.get(t.createdAt) ?? 0) + 1)
    return sms.some((t) => perAt.get(t.createdAt) === 1)
  }, [txs, pendingSms])
  const monthLoaded = !!lastImport

  if (mode !== 'supabase') {
    return (
      <Page>
        <Back onClick={() => navigate(-1)} />
        <h1 className="text-2xl font-black">📩 Registro desde SMS</h1>
        <p className="mt-3 text-muted">Esta función necesita tu cuenta en la nube: el SMS llega al servidor y de ahí a la app.</p>
      </Page>
    )
  }

  return (
    <Page className="pb-10">
      <Back onClick={() => navigate(-1)} />
      <h1 className="text-2xl font-black">📩 Registro desde SMS</h1>
      <p className="mt-1 text-sm text-muted">
        Cada vez que tu banco te mande un SMS de una compra o un ingreso, el atajo del iPhone se lo pasa a Racha y queda registrado solo.
      </p>

      <label className="mt-5 flex items-center justify-between rounded-3xl bg-card p-4">
        <span>
          <span className="block font-bold">Registrar desde los SMS</span>
          <span className="block text-xs text-muted">{enabled ? 'Encendido' : 'Apagado: los SMS se ignoran'}</span>
        </span>
        <input
          type="checkbox"
          className="h-6 w-6 accent-[var(--color-accent)]"
          checked={enabled}
          onChange={(e) => void toggle(e.target.checked)}
          disabled={busy}
        />
      </label>

      <Checklist
        paused={!enabled}
        items={[
          { done: connected, title: isNativeIOS ? 'iPhone conectado' : 'Código creado', todo: isNativeIOS ? 'Toca «Conectar este iPhone»' : 'Genera tu código' },
          {
            done: smsArrived,
            title: 'Automatización',
            ok: 'Ya llegan los SMS del banco',
            todo: connected ? 'Aún no llega ningún SMS: crea la automatización (paso 2)' : 'Después de conectar',
          },
          ...(isNativeIOS
            ? [{ done: monthLoaded, optional: true, title: 'Carga del sueldo (opcional)', ok: 'Ya cargaste los SMS de antes', todo: 'Solo si te faltan SMS de antes de conectar (paso 3)' }]
            : []),
        ]}
      />

      {isNativeIOS ? (
        <Section n={1} done={connected} title="Conectar este iPhone" sub="Racha guarda tu código personal en este iPhone. No tienes que copiar ni pegar nada.">
          {nativeReady === undefined ? (
            <p className="text-sm text-muted">Revisando…</p>
          ) : nativeReady ? (
            <p className="text-sm">
              ✅ Este iPhone está conectado
              <span className="block text-xs text-muted">
                {status?.lastUsedAt
                  ? `Último SMS recibido: ${new Date(status.lastUsedAt).toLocaleString('es')}`
                  : statusError || status === undefined
                    ? 'No pudimos revisar el último SMS (¿sin conexión?)'
                    : 'Todavía no ha llegado ningún SMS.'}
              </span>
            </p>
          ) : (
            <BigButton onClick={connect} disabled={busy}>
              {busy ? 'Conectando…' : 'Conectar este iPhone'}
            </BigButton>
          )}
          {nativeReady && (
            <ConfirmButton onConfirm={revoke} disabled={busy} className="mt-2 w-full rounded-2xl text-sm" ask="¿Desconectar? Los SMS dejarán de registrarse. Toca otra vez">
              Desconectar
            </ConfirmButton>
          )}
        </Section>
      ) : (
      <Section n={1} done={connected} title="Tu código personal" sub="Es la llave del atajo: con él, el servidor sabe que el SMS es tuyo. No lo compartas.">
        {token ? (
          <div className="rounded-2xl border border-accent/40 bg-accent/10 p-3">
            <p className="text-xs font-bold text-accent">Cópialo ahora: por seguridad no se vuelve a mostrar.</p>
            <CopyField value={token} />
          </div>
        ) : status === undefined && !statusError ? (
          <p className="text-sm text-muted">Revisando…</p>
        ) : status ? (
          <p className="text-sm">
            ✅ Código activo desde {new Date(status.createdAt).toLocaleDateString('es')}
            <span className="block text-xs text-muted">
              {status.lastUsedAt ? `Último SMS recibido: ${new Date(status.lastUsedAt).toLocaleString('es')}` : 'Todavía no ha llegado ningún SMS.'}
            </span>
          </p>
        ) : (
          <p className="text-sm text-muted">{statusError ? `No pudimos revisar el código (${statusError}).` : 'Aún no tienes código.'}</p>
        )}
        <div className="mt-3 flex flex-col gap-2">
          <BigButton onClick={newToken} disabled={busy}>
            {status || token ? 'Generar un código nuevo' : 'Generar mi código'}
          </BigButton>
          {(status || token) && (
            <ConfirmButton onConfirm={revoke} disabled={busy} ask="¿Desactivar? El atajo dejará de registrar SMS. Toca otra vez">
              Desactivar el código
            </ConfirmButton>
          )}
        </div>
        {(status || token) && !token && <p className="mt-1 text-xs text-muted">Si generas uno nuevo, tendrás que pegarlo otra vez en el atajo.</p>}
      </Section>
      )}

      {isNativeIOS ? (
        <Section n={2} done={smsArrived} title="La automatización" sub="iOS no deja que ninguna app la cree sola. Son 5 toques y se hace una sola vez.">
          <NativeAutomationGuide currency={primary?.currency ?? profile.currency} />
        </Section>
      ) : null}

      {isNativeIOS && nativeReady ? (
        <Section n={3} done={monthLoaded} title="Cargar lo que llevas de este sueldo" sub="Racha busca los SMS del banco desde tu último día de pago y registra los que falten.">
          <LoadMonth since={since} currency={primary?.currency ?? profile.currency} />
          <UndoImport last={lastImport} onUndone={refreshImport} />
        </Section>
      ) : null}

      {isNativeIOS ? null : (
      <Section n={2} done={smsArrived} title="Instala el atajo en tu iPhone" sub="Solo se hace una vez.">
        {SHORTCUT_URL ? (
          <>
            <a href={SHORTCUT_URL} target="_blank" rel="noreferrer" className="grad block rounded-2xl py-4 text-center font-extrabold text-white">
              Instalar atajo «Racha SMS»
            </a>
            <p className="mt-2 text-xs text-muted">Cuando te pregunte por el código, pega el del paso 1.</p>
          </>
        ) : (
          <ShortcutGuide />
        )}
        <AutomationGuide currency={primary?.currency ?? profile.currency} />
      </Section>
      )}

      <details className="mt-8 rounded-3xl bg-card p-4" data-testid="sms-advanced">
        <summary className="font-extrabold">⚙️ Opciones avanzadas</summary>
        <p className="mt-1 text-xs text-muted">Tu nombre en el banco, a qué cuenta va cada tarjeta y una prueba con un SMS. Casi nunca hace falta.</p>
      <Section
        title="Tu nombre como titular"
        sub="Tu nombre completo tal como lo escribe el banco en las transferencias (no el del banco ni el de quien te escribe). Así, cuando mueves plata entre tus propias cuentas, ese SMS se ignora."
      >
        <div className="flex gap-2">
          <input
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            placeholder={`Ej.: ${profile.name.toUpperCase()}`}
            aria-label="Tu nombre como titular"
            autoCapitalize="characters"
            className="min-w-0 flex-1 rounded-2xl border border-line bg-card2 px-4 py-3 font-bold outline-none focus:border-accent"
          />
          <button
            type="button"
            onClick={saveOwner}
            disabled={ownerSaved}
            className="grad rounded-2xl px-4 font-extrabold text-white disabled:opacity-40"
            aria-label="Guardar nombre"
          >
            <Check size={20} />
          </button>
        </div>
      </Section>

      <Section
        title="Plata entre tus cuentas"
        sub="Lo que me dijiste cuando moviste plata entre tus cuentas del banco. Borra una para que te vuelva a preguntar."
      >
        {Object.keys(sms.ownRoutes ?? {}).length === 0 ? (
          <p className="text-sm text-muted">Todavía nada: la primera vez que muevas plata entre tus cuentas te pregunto a dónde fue.</p>
        ) : (
          <div className="overflow-hidden rounded-2xl bg-card2">
            {Object.entries(sms.ownRoutes ?? {}).map(([key, target]) => {
              const [from, to] = key.split('>')
              const pocket = accounts.find((a) => a.id === target)
              return (
                <div key={key} className="flex items-center gap-2 border-b border-line px-3 py-2 text-sm last:border-0">
                  <span className="min-w-0 flex-1">
                    <b>
                      {routeName(from)} ⇄ {routeName(to)}
                    </b>
                    <span className="block text-muted">{target === 'gastar' ? '🏦 Sigue para gastar' : pocket ? `👛 Bolsillo ${pocket.name}` : 'Bolsillo borrado: vuelve a preguntar'}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = { ...sms.ownRoutes }
                      delete next[key]
                      void saveSmsSettings(userId, { ownRoutes: next })
                    }}
                    className="p-2 text-muted"
                    aria-label={`Olvidar ${routeName(from)} → ${routeName(to)}`}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <Section
        title="Tarjetas y cuentas"
        sub="El SMS dice de qué tarjeta o cuenta salió la plata (p. ej. 2693, SAV1, 3001). Dinos a qué cuenta de Racha va cada una. Las que no estén aquí van a tu cuenta principal."
      >
        <div className="overflow-hidden rounded-2xl bg-card2">
          {Object.entries(mapping).map(([ref, accId]) => (
            <div key={ref} className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-0">
              <span className="w-16 shrink-0 font-mono font-bold">{ref}</span>
              <AccountSelect value={accId} accounts={active} onChange={(id) => void setRef(ref, id)} />
              <button type="button" onClick={() => void setRef(ref, null)} className="p-2 text-muted" aria-label={`Quitar ${ref}`}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          <div className="flex items-center gap-2 px-3 py-2">
            <input
              value={newRef}
              onChange={(e) => setNewRef(e.target.value.replace(/\s/g, '').slice(0, 12))}
              placeholder="ej. 2693"
              className="w-20 shrink-0 rounded-xl border border-line bg-card px-2 py-2 font-mono text-base font-bold outline-none placeholder:font-sans placeholder:text-sm placeholder:font-normal focus:border-accent"
              aria-label="Tarjeta o cuenta"
            />
            <AccountSelect value={newAcc} accounts={active} onChange={setNewAcc} />
            <button
              type="button"
              onClick={addRef}
              disabled={!newRef.trim()}
              className="flex shrink-0 items-center gap-1 rounded-xl bg-accent px-3 py-2 text-sm font-extrabold text-white disabled:opacity-30"
            >
              <Plus size={16} /> Agregar
            </button>
          </div>
        </div>
      </Section>

      <Section title="Prueba con un SMS" sub="Pega un SMS de tu banco para ver cómo lo entiende Racha. No se guarda nada.">
        <textarea
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          rows={4}
          placeholder="Debit Card **2693 was used for QAR 84.50 at …"
          className="w-full rounded-2xl border border-line bg-card2 px-4 py-3 text-base outline-none focus:border-accent"
        />
        {parsed === null && <p className="mt-2 text-sm text-muted">🙈 Este SMS se ignora (no es una compra ni un ingreso, es un rechazo, o es plata entre tus cuentas).</p>}
        {parsed && (
          <div className="mt-2 rounded-2xl bg-card2 p-3 text-sm">
            <p className="font-bold">
              {parsed.type === 'gasto' ? '💸 Gasto' : '💰 Ingreso'} · {money(parsed.amount, { currency: parsed.currency })}
            </p>
            <p className="text-muted">{parsed.note}</p>
            <p className="text-muted">
              {parsed.date}
              {parsed.time ? ` · ${parsed.time}` : ''} · {parsed.account.ref} →{' '}
              {parsedAccount ? parsedAccount.name : `${primary?.name ?? '—'} (principal)`}
            </p>
            {!parsedAccount && newAcc && (
              <button type="button" onClick={() => void setRef(parsed.account.ref, newAcc)} className="mt-2 text-sm font-bold text-accent">
                Asociar {parsed.account.ref} a {active.find((a) => a.id === newAcc)?.name}
              </button>
            )}
          </div>
        )}
      </Section>

      </details>
    </Page>
  )
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="-ml-2 p-2 text-muted" aria-label="Volver">
      <ArrowLeft />
    </button>
  )
}

function Section({ n, done, title, sub, children }: { n?: number; done?: boolean; title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="flex items-center gap-2 text-lg font-extrabold">
        {n !== undefined && (
          <span className={`grid h-7 w-7 place-items-center rounded-full text-sm ${done ? 'bg-good text-white' : 'bg-accent/20 text-accent'}`}>
            {done ? <Check size={16} strokeWidth={3} /> : n}
          </span>
        )}
        {title}
      </h2>
      {sub && <p className="mt-1 mb-3 text-sm text-muted">{sub}</p>}
      {children}
    </section>
  )
}


/** Estado de los pasos, arriba: qué ya está y qué falta */
function Checklist({ items, paused }: { items: { done: boolean; title: string; ok?: string; todo: string; optional?: boolean }[]; paused?: boolean }) {
  const all = items.every((i) => i.done || i.optional)
  return (
    <div className="mt-3 rounded-3xl bg-card p-4" data-testid="sms-checklist">
      <p className="mb-2 text-sm font-extrabold">{paused ? '⏸️ En pausa: enciéndelo arriba' : all ? '🎉 Todo listo' : 'Cómo vas'}</p>
      <ol className="flex flex-col gap-2">
        {items.map((i, k) => (
          <li key={i.title} className="flex items-start gap-3 text-sm">
            <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-extrabold ${i.done ? 'bg-good text-white' : 'bg-card2 text-muted'}`}>
              {i.done ? <Check size={14} strokeWidth={3} /> : k + 1}
            </span>
            <span>
              <span className="block font-bold">{i.title}</span>
              <span className="block text-xs text-muted">{i.done ? (i.ok ?? 'Listo') : i.todo}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function AccountSelect({ value, accounts, onChange }: { value: string; accounts: { id: string; name: string; currency: string }[]; onChange: (id: string) => void }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="min-w-0 flex-1 rounded-xl border border-line bg-card px-2 py-2 text-base font-bold outline-none focus:border-accent"
      aria-label="Cuenta de Racha"
    >
      {!accounts.some((a) => a.id === value) && <option value={value}>— cuenta borrada —</option>}
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.currency}
        </option>
      ))}
    </select>
  )
}

function CopyField({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      celebrate.emit({ kind: 'warn', text: 'No se pudo copiar: mantén presionado el texto para copiarlo' })
    }
  }
  return (
    <div className="mt-2">
      {label && <p className="mb-1 text-xs font-bold text-muted">{label}</p>}
      <div className="flex items-center gap-2 rounded-xl bg-card px-3 py-2">
        <code className="min-w-0 flex-1 break-all text-xs select-all">{value}</code>
        <button type="button" onClick={copy} className="shrink-0 p-1 text-accent" aria-label="Copiar">
          {copied ? <Check size={18} /> : <Copy size={18} />}
        </button>
      </div>
    </div>
  )
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="ml-5 list-decimal space-y-2 text-sm">{children}</ol>
}

/** Cómo armar el atajo a mano (mientras no haya enlace de iCloud publicado) */
function ShortcutGuide() {
  return (
    <div className="rounded-2xl bg-card2 p-4">
      <p className="mb-3 font-bold">Crear el atajo «Racha SMS»</p>
      <Steps>
        <li>
          Abre la app <b>Atajos</b> → pestaña <b>Atajos</b> → <b>+</b>. Llámalo <b>Racha SMS</b>.
        </li>
        <li>
          Agrega la acción <b>Obtener contenido de URL</b> y pon esta dirección:
          <CopyField value={SMS_ENDPOINT} />
        </li>
        <li>
          Toca la flecha de la acción: <b>Método</b> = POST.
        </li>
        <li>
          En <b>Encabezados</b> agrega uno: clave <code>Authorization</code>, valor <code>Bearer </code> seguido de tu código (paso 1). Ejemplo:{' '}
          <code>Bearer rch_…</code>
        </li>
        <li>
          En <b>Cuerpo de la solicitud</b> elige <b>JSON</b>, agrega un campo de texto con clave <code>text</code> y como valor la variable{' '}
          <b>Entrada del atajo</b>.
        </li>
        <li>
          Agrega <b>Obtener valor del diccionario</b>: clave <code>message</code>, del <b>Contenido de la URL</b>.
        </li>
        <li>
          Agrega <b>Mostrar notificación</b> con el <b>Valor del diccionario</b>. Así ves «✓ Gasto QAR 84.50 · …» cada vez que se registra algo.
        </li>
        <li>
          En los ajustes del atajo (ⓘ) activa <b>Recibir entrada de: Texto</b> (o «Cualquiera»).
        </li>
      </Steps>
    </div>
  )
}

/**
 * App nativa: no hay atajo que armar. La acción "Registrar SMS en Racha" ya viene con la app
 * (ios/App/App/RachaIntents.swift); solo falta la automatización, que iOS obliga a crear a mano.
 * Se filtra por la moneda (todo SMS de compra la menciona) en vez del remitente: no hay que saber el número del banco.
 */
function NativeAutomationGuide({ currency }: { currency: string }) {
  return (
    <>
      <AutomationTutorial currency={currency} />
      <p className="mt-3 text-xs text-muted">
        Mensajes que digan {currency} pero no sean del banco se ignoran solos: Racha solo registra los que tienen el formato de tu banco.
      </p>
      <p className="mt-2 text-xs text-muted">
        🔔 Racha te avisa con su propia notificación: «✓ Registrado» o «🕓 SMS por revisar» (tócala y se abre la revisión). Permite las
        notificaciones de Racha y, en la automatización, desactiva <b>Notify When Run</b> para no ver doble aviso.
      </p>
    </>
  )
}

/** Nombre del atajo que abre el botón "Cargar SMS del mes" */
export const LOAD_SHORTCUT = 'Racha cargar SMS'

/** Abre el atajo que busca los SMS del banco y los manda en bloque (acción nativa "Cargar SMS del mes en Racha") */
export function runLoadShortcut() {
  window.location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(LOAD_SHORTCUT)}`
}

/** "Cargar SMS del mes": botón + cómo crear el atajo (una sola vez) */
function LoadMonth({ since, currency }: { since: string; currency: string }) {
  const label = parseDate(since).toLocaleDateString('es', { day: 'numeric', month: 'long' })
  const sync = useSync()
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState(false)
  const hintTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(hintTimer.current), [])
  useEffect(() => {
    if (!hint) return
    // Si Atajos se abrió, la app pasa a segundo plano: al volver, el aviso ya no hace falta
    const back = () => document.visibilityState === 'hidden' && setHint(false)
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [hint])
  const load = async () => {
    if (busy) return
    setBusy(true)
    try {
      // Lo que cambiaste aquí (p. ej. "Deshacer la última carga") tiene que estar en el servidor antes de cargar:
      // si no, el servidor ve los movimientos como "ya estaban" y luego el deshacer los borra.
      if (sync && !(await sync.flush())) {
        celebrate.emit({ kind: 'warn', text: 'Sin conexión: hay cambios que aún no se suben. Conéctate e inténtalo otra vez.' })
        return
      }
      setHint(false)
      runLoadShortcut()
      // Si en unos segundos seguimos aquí, Atajos no se abrió (el atajo no existe o tiene otro nombre)
      window.clearTimeout(hintTimer.current)
      hintTimer.current = window.setTimeout(() => document.visibilityState === 'visible' && setHint(true), 4000)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <BigButton onClick={load} disabled={busy}>
        {busy ? 'Subiendo tus cambios…' : `📥 Cargar SMS desde el ${label}`}
      </BigButton>
      {hint && (
        <p className="mt-2 rounded-2xl bg-warn/15 p-3 text-xs text-warn">
          ¿No se abrió Atajos? Crea primero el atajo <b>{LOAD_SHORTCUT}</b> (abajo, «Primera vez»). El nombre tiene que ser exactamente ese.
        </p>
      )}
      <p className="mt-2 text-xs text-muted">
        Los que ya están en Racha se saltan. Si ya anotaste uno igual a mano, queda «por revisar» para que no se sume dos veces.
      </p>
      <details className="mt-3 rounded-2xl bg-card2 p-4">
        <summary className="font-bold">Primera vez: crear el atajo (1 minuto)</summary>
        <Steps>
          <li>
            Abre <b>Atajos</b> → <b>+</b>. Llámalo exactamente <b>{LOAD_SHORTCUT}</b>.
          </li>
          <li>
            Agrega la acción <b>Buscar mensajes</b> (Find Messages). Filtros: <b>Fecha</b> está en los últimos <b>50 días</b> y <b>Cuerpo</b> (Body)
            contiene <b>{currency}</b> (la moneda de tus SMS). No agregues «Leído»: si no, se salta los que no has abierto.
          </li>
          <li>
            Agrega la acción <b>Cargar SMS del mes en Racha</b>. En <b>Mensajes</b> pon <b>Mensajes</b> y tócalo → <b>Cuerpo</b> (Body). En{' '}
            <b>Fechas</b> pon <b>Mensajes</b> y tócalo → <b>Fecha</b> (Date). Sin las fechas, los cheques no entran.
          </li>
          <li>Listo: vuelve aquí y toca el botón. Racha solo registra los que son desde tu último día de pago.</li>
        </Steps>
      </details>
    </>
  )
}

/** "Deshacer la última carga": borra de una los movimientos de la última carga en bloque */
function UndoImport({ last, onUndone }: { last: { at: number; ids: string[] } | undefined; onUndone: () => void }) {
  const sync = useSync()
  const [busy, setBusy] = useState(false)
  if (!last) return null
  const when = new Date(last.at).toLocaleString('es', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const undo = async () => {
    if (busy) return
    setBusy(true)
    try {
      await undoSmsImport(last.ids)
      // Que el servidor lo sepa YA: así "Cargar SMS" justo después los puede volver a cargar
      const synced = !sync || (await sync.flush())
      celebrate.emit(
        synced
          ? { kind: 'info', text: `Carga deshecha: se quitaron ${last.ids.length} movimientos` }
          : { kind: 'warn', text: 'Se deshizo en este iPhone, pero falta subirlo: conéctate antes de volver a cargar' },
      )
      onUndone()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <ConfirmButton
        onConfirm={undo}
        disabled={busy}
        className="mt-3 w-full rounded-2xl text-sm"
        ask={`¿Quitar los ${last.ids.length} movimientos de esa carga? Toca otra vez`}
      >
        ↩️ Deshacer la última carga ({last.ids.length} movimientos · {when})
      </ConfirmButton>
      <p className="mt-1 text-center text-xs text-muted">Lo anotado a mano y los SMS que llegaron solos no se tocan.</p>
    </>
  )
}

/** La automatización no se puede instalar por enlace: iOS obliga a crearla a mano */
function AutomationGuide({ currency }: { currency: string }) {
  return (
    <div className="mt-3 rounded-2xl bg-card2 p-4">
      <p className="mb-3 font-bold">Que se ejecute solo con cada SMS del banco</p>
      <Steps>
        <li>
          En <b>Atajos</b> → pestaña <b>Automatización</b> → <b>+</b> → <b>Mensaje</b>.
        </li>
        <li>
          En <b>Remitente</b> elige el contacto o número de tu banco (el que te manda los SMS). Opcional: en <b>El mensaje contiene</b> pon{' '}
          <code>{currency}</code>.
        </li>
        <li>
          Marca <b>Ejecutar inmediatamente</b> (y desactiva «Notificar al ejecutar» si no quieres el aviso extra). Toca <b>Siguiente</b>.
        </li>
        <li>
          Elige el atajo <b>Racha SMS</b>. Si te deja escoger la entrada, usa <b>Mensaje</b> (el contenido del SMS).
        </li>
      </Steps>
      <p className="mt-3 text-xs text-muted">Necesita iOS 17 o más nuevo. Para probarlo sin esperar una compra, usa «Prueba con un SMS» en Opciones avanzadas.</p>
    </div>
  )
}
