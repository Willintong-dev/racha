import Dexie, { type DBCore, type DBCoreMutateRequest, type DBCoreTransaction, type EntityTable } from 'dexie'
import type { SmsExtraction, SmsTemplate } from '../../supabase/functions/_shared/smsTemplate'

export type AccountType = 'banco' | 'efectivo' | 'ahorro' | 'digital'

export interface Account {
  id: string
  userId: string
  name: string
  type: AccountType
  /** Saldo con el que se creó la cuenta. El saldo actual se calcula sumando los movimientos. */
  initialBalance: number
  isPrimary: boolean
  /** Código ISO de la moneda de la cuenta (COP, USD…). Los montos de sus movimientos están en esta moneda. */
  currency: string
  color: string
  archived: boolean
  createdAt: number
  /**
   * Bolsillo (colchón, ahorro, meta): plata apartada que no es para el día a día. No cuenta en "Te queda" ni en el
   * límite diario; pasarle plata baja lo que te queda y sacarla lo sube. Puede vivir dentro de otra cuenta (`parentId`,
   * p. ej. el bolsillo "Viaje" de tu cuenta de nómina) o ser una cuenta aparte marcada como bolsillo.
   */
  pocket?: boolean
  /** Cuenta dentro de la que vive el bolsillo */
  parentId?: string
}

/**
 * ingreso / gasto: cambian tu dinero.
 * transferencia: mueve dinero entre tus cuentas, no es ingreso ni gasto.
 * pago_deuda: (Fase 2) sale de una cuenta y baja una deuda.
 * ajuste: corrige el saldo para igualarlo al banco. `amount` puede ser negativo.
 */
export type TxType = 'ingreso' | 'gasto' | 'transferencia' | 'pago_deuda' | 'ajuste'

export interface Transaction {
  id: string
  userId: string
  type: TxType
  /** En la moneda de `accountId` */
  amount: number
  accountId: string
  toAccountId?: string
  /** Transferencia entre monedas distintas: cuánto llegó, en la moneda de `toAccountId` */
  toAmount?: number
  /** pago_deuda: a qué deuda se abonó */
  debtId?: string
  categoryId?: string
  /** Fecha local YYYY-MM-DD */
  date: string
  note?: string
  createdAt: number
  /** 'sms' = lo registró el servidor a partir de un SMS del banco (ingest-sms). Ausente = lo registró el usuario. */
  source?: 'sms'
  /** Saldo que reportó el banco en ese SMS (en la moneda de la cuenta), para avisar si Racha no cuadra. Legado: ver bankBalances. */
  bankBalance?: number
  /** Saldos que reportó el banco en ese SMS, por cuenta del banco (corriente / ahorro), en la moneda de la cuenta */
  bankBalances?: Partial<Record<BankKind, number>>
  /** Cuenta del banco que movió el SMS: con `accountId` dice a qué cuenta de Racha corresponde cada saldo */
  bankKind?: BankKind
  /** Hora del SMS (HH:MM), para ordenar los saldos del mismo día */
  time?: string
  /**
   * Punto de control: plata entre tus cuentas del banco (tipo 'ajuste', monto 0). Solo guarda los saldos del banco;
   * no es un movimiento (useData lo deja fuera de `txs`, ver `checkpoints`).
   */
  checkpoint?: boolean
  /** SMS en otra moneda: monto y moneda originales (`amount` ya está convertido a la moneda de la cuenta) */
  origAmount?: number
  origCurrency?: string
  /**
   * Pago único (un gasto que no se repite, p. ej. un cheque extra de este mes): baja el saldo y lo que te queda en "Este mes",
   * pero NO cuenta como "te pasaste" del límite diario (racha, puntaje, avisos) ni en los presupuestos.
   */
  oneOff?: boolean
  /**
   * Solo en la vista para gastar (spendView, nunca se guarda): plata que pasó a un bolsillo (monto +) o salió de uno
   * (monto −). Cuenta como salida en "Te queda", no como gasto del día.
   */
  pocketMove?: boolean
  /** Movimiento de SMS que el usuario ya revisó (confirmó o editó) */
  reviewed?: boolean
  /**
   * Movimiento de una carga en bloque que el usuario deshizo ("Deshacer la última carga"). No cuenta en nada
   * (useData lo deja fuera), pero, a diferencia de uno borrado, "Cargar SMS" lo puede volver a cargar.
   */
  undone?: boolean
  /**
   * SMS de un banco que Racha aún no conoce: lo entendió la IA (o el lector genérico) y espera que el usuario
   * lo confirme. NO cuenta en saldos ni estadísticas hasta entonces (useData lo deja fuera de `txs`).
   */
  pending?: boolean
  /** Texto del SMS (solo en los "por revisar"): al confirmar, de aquí sale la plantilla del banco */
  smsText?: string
  /** Lo que se entendió del SMS, con los textos exactos (ver smsTemplate.ts) */
  smsExtraction?: SmsExtraction
  /**
   * SMS cargado en bloque ("Cargar SMS del mes") que choca con uno anotado a mano (mismo monto, ±1 día): id de ese.
   * Queda "por revisar" y "Todo bien" no lo confirma: hay que decir si es el mismo (✕) o es otro (abrirlo y guardar).
   */
  dupOf?: string
  /**
   * SMS de plata entre tus cuentas del banco cuya ruta Racha aún no conoce ('current' | 'savings' | 'saver'): queda
   * por revisar con la pregunta "¿A dónde fue esta plata?" (ver resolveOwnRoute).
   */
  ownRoute?: { from: string; to: string }
  /** Este movimiento (anotado a mano) ya tuvo su SMS repetido y lo descartaste: no vuelve a servir de gemelo (ingest-sms) */
  smsMatched?: boolean
}

export type { SmsExtraction } from '../../supabase/functions/_shared/smsTemplate'

/** Cuenta del banco a la que pertenece un saldo de SMS */
export type BankKind = 'current' | 'saving'

/** Pago que se repite cada mes (cuota de deuda o gasto fijo), en moneda principal. */
export interface MonthlyItem {
  id: string
  name: string
  emoji: string
  amount: number
  /** Gastos fijos: los gastos de esta categoría no cuentan contra el límite diario (ya están presupuestados). */
  categoryId?: string
  /**
   * true = PRESUPUESTO que se va gastando en el mes (Mercado, Transporte…): Racha muestra cuánto queda.
   * false = pago FIJO de un monto exacto (Arriendo, Netflix). undefined = según la categoría (ver isBudgetItem).
   */
  budget?: boolean
}

/**
 * Movimiento del bolsillo de ahorro. Viaja con el perfil (lista por id, ver merge.ts).
 * - periodo: lo que decidiste apartar en un periodo de pago (0 = "este mes no"). id = `p:<inicio del periodo>`,
 *   así dos teléfonos que deciden el mismo periodo no duplican el ahorro.
 * - retiro: "Usar ahorro". No crea un gasto: solo baja el bolsillo.
 */
export interface SavingsEntry {
  id: string
  kind: 'periodo' | 'retiro'
  /** periodo: inicio del periodo de pago (YYYY-MM-DD). retiro: fecha del retiro. */
  date: string
  /** periodo: fin del periodo (para el historial) */
  end?: string
  /** En moneda principal, siempre ≥ 0 */
  amount: number
  /** retiro: motivo */
  note?: string
  createdAt: number
}

/** Categoría creada por el usuario (mismo formato que las del catálogo) */
export interface CustomCategory {
  id: string
  name: string
  emoji: string
  color: string
  kind: 'gasto' | 'ingreso'
}

/** Lo que lee el widget de iOS desde la nube */
export interface WidgetData {
  remaining: number | null
  todayLimit: number | null
  spentToday: number | null
  duePending: number | null
  budget: number | null
  totalOut: number | null
  streak: number
  currency: string
  /** Día (YYYY-MM-DD, hora del teléfono) en que se calcularon "hoy" y el límite */
  day: string
  /** Presupuestos del periodo (solo nombre y cuánto llevas de cuánto) */
  budgets?: { name: string; spent: number; limit: number }[]
}

export interface Profile {
  userId: string
  name: string
  avatar: number
  xp: number
  /** Moneda principal: totales, límite diario, ingreso y estadísticas se expresan en ella */
  currency: string
  /** rates[X] = cuántas unidades de la moneda principal vale 1 X */
  rates?: Record<string, number>
  monthlyIncome?: number
  payday?: number
  /**
   * Dinero que ya tenías antes de un periodo y decidiste sumar a lo que te queda de ese periodo
   * ("Sumarlo a lo que te queda" en Este sueldo): inicio del periodo (YYYY-MM-DD) → monto en moneda principal.
   */
  carryIn?: Record<string, number>
  /** Suma de `debtItems` (se mantiene por compatibilidad) */
  monthlyDebtPayments?: number
  /** Cuotas mensuales de deudas declaradas en el onboarding. En la Fase 2 se convierten en deudas completas. */
  debtItems?: MonthlyItem[]
  fixedExpenses?: MonthlyItem[]
  savingsPct?: number
  /**
   * Bolsillo de ahorro (virtual: el dinero sigue en tus cuentas). Una decisión por periodo de pago
   * ("¿apartas tu ahorro?") y los retiros ("Usar ahorro"). Montos en moneda principal. Ver savings en finance.ts.
   */
  savings?: SavingsEntry[]
  dailyLimit?: number
  /** Plan elegido en el simulador de deudas */
  debtPlan?: DebtPlan
  /** Logros desbloqueados: id → fecha (ms) */
  achievements?: Record<string, number>
  /** Lo que tiene puesto el avatar (ids del catálogo del vestidor) */
  wardrobe?: Wardrobe
  /** Congeladores de racha disponibles. undefined = 1 (regalo de bienvenida) */
  freezes?: number
  /** Días (YYYY-MM-DD) salvados con un congelador o reparados con XP */
  frozenDays?: string[]
  /** Días (YYYY-MM-DD) en que cerraste el día en la app: de aquí sale la racha (ver streak.ts). undefined = aún sin migrar */
  checkIns?: string[]
  /** Días (YYYY-MM-DD) en que confirmaste que no gastaste nada ("Hoy no gasté nada", "Nada, de verdad") */
  noSpendDays?: string[]
  /** sha256 del código del widget de iOS (el código en claro no se guarda; ver supabase/functions/widget) */
  widgetCodeHash?: string
  /** Números que muestra el widget, ya calculados (src/lib/widget.ts) */
  widgetData?: WidgetData
  /** Último día de la racha perdida cuyo aviso ya se mostró */
  streakLossSeen?: string
  /** Categorías creadas por el usuario desde "Otros" (ids `c_…`). Viajan con el perfil a la nube. */
  customCategories?: CustomCategory[]
  /** Registro automático desde los SMS del banco (lo lee la Edge Function ingest-sms) */
  smsCapture?: SmsCaptureSettings
  onboarded: boolean
}

/** Misma forma que `SmsCaptureSettings` de supabase/functions/_shared/ingest.ts */
export interface SmsCaptureSettings {
  /** false = apagado: los SMS se ignoran */
  enabled?: boolean
  /** Nombres del titular como los escribe el banco (para omitir traspasos entre tus cuentas) */
  ownerNames?: string[]
  /** Identificador del SMS ("2693", "SAV1", "3001") → id de la cuenta de Racha */
  accounts?: Record<string, string>
  /** Comercio en minúsculas → categoría */
  merchantCategories?: Record<string, string>
  /** Formatos de otros bancos aprendidos al confirmar un SMS "por revisar" (los usa ingest-sms) */
  templates?: SmsTemplate[]
  /**
   * Plata entre tus cuentas del banco, aprendida al preguntarte "¿A dónde fue?": "current>saver" → id del bolsillo
   * (o 'gastar' = sigue siendo plata para gastar). La ruta al revés saca del mismo bolsillo. La usa ingest-sms.
   */
  ownRoutes?: Record<string, string>
}

export interface Debt {
  id: string
  userId: string
  name: string
  emoji: string
  /** Moneda de la deuda = moneda de la cuenta desde la que se paga */
  currency: string
  /** Saldo cuando se registró la deuda (para la barra de progreso) */
  originalBalance: number
  /**
   * Lo que falta pagar. Lo que trae `useData()` (y `withBalance`) ya es el saldo CALCULADO.
   * El valor guardado solo vale para deudas viejas sin `balanceAnchor` (ver `debtBalance` en debts.ts) y
   * como copia del ancla. Nunca se le descuenta un pago: dos teléfonos pagando la misma deuda se pisarían.
   */
  balance: number
  /**
   * Saldo de referencia: el inicial al crearla, o el que puso "Ajustar saldo". Saldo actual =
   * `balanceAnchor − Σ pagos (pago_deuda) de esta deuda creados después de anchorAt`.
   */
  balanceAnchor?: number
  /** Hora (ms) del ancla. 0 = cuentan todos los pagos de la deuda (al crearla todavía no hay ninguno). */
  anchorAt?: number
  monthlyPayment: number
  /** Día del mes en que vence la cuota (1-31) */
  dueDay: number
  /** Tasa de interés anual en % (opcional) */
  annualRate?: number
  payFromAccountId: string
  createdAt: number
  /** Cuándo quedó en cero. Se calcula al leer (`withBalance`); el valor guardado es de versiones viejas. */
  paidOffAt?: number
  /** Mes (YYYY-MM) en que ya se dio XP por cuota: borrar y repetir un pago no vuelve a dar XP */
  xpCuotaMonth?: string
  /** Día (YYYY-MM-DD) en que ya se dio XP por pago extra */
  xpExtraDay?: string
  /** Ya se dio el XP por liquidarla */
  xpPayoff?: boolean
  /**
   * Cuánto toca pagarle ESTE MES según el plan (cuota + extra + cuotas liberadas que le llegan), en su moneda.
   * Se calcula al leer (DataProvider); nunca se guarda. Sin plan: undefined (se usa monthlyPayment).
   */
  planPayment?: number
}

export type DebtStrategy = 'avalancha' | 'bola'

export interface DebtPlan {
  strategy: DebtStrategy
  /** Pago extra mensual, en moneda principal */
  extra: number
  /** Cuándo se aplicó (ms): solo las deudas liquidadas después preguntan qué hacer con su cuota */
  appliedAt?: number
  /**
   * Qué hacer con la cuota de cada deuda liquidada con el plan activo: 'sigue' = pasa a la siguiente deuda
   * (bola de nieve); 'bolsillo' = vuelve a ser dinero tuyo. Sin entrada = aún no se ha preguntado.
   */
  freed?: Record<string, 'sigue' | 'bolsillo'>
}

export interface Wardrobe {
  bg?: string
  hat?: string
  frame?: string
  pet?: string
}

/** Usuarios del "modo local" (cuando no hay Supabase configurado). */
export interface LocalUser {
  id: string
  email: string
  passwordHash: string
  createdAt: number
}

// ---------------------------------------------------------------------------
// Sincronización: registro de cambios locales
// ---------------------------------------------------------------------------

export type SyncKind = 'profile' | 'account' | 'transaction' | 'debt'

/** Tabla de Dexie → tipo de documento en la nube (`user_docs.kind`). `localUsers` nunca se sincroniza. */
export const SYNC_TABLES = { profiles: 'profile', accounts: 'account', transactions: 'transaction', debts: 'debt' } as const
export type SyncTable = keyof typeof SYNC_TABLES
export const TABLE_OF: Record<SyncKind, SyncTable> = { profile: 'profiles', account: 'accounts', transaction: 'transactions', debt: 'debts' }

/** Un cambio local pendiente de subir. Varios cambios del mismo documento se agrupan al subir. */
export interface OutboxEntry {
  seq?: number
  kind: SyncKind
  id: string
  userId: string
  /** true = se borró (se sube como lápida) */
  deleted: boolean
  ts: number
}

/** Estado de sincronización (lastPulledAt por usuario, decisiones de importación…) */
export interface MetaEntry {
  key: string
  value: unknown
}

/** Marca de las transacciones que aplican cambios bajados de la nube: no deben volver a la cola. */
const REMOTE_TAG = '__rachaRemote'
export function markRemote(trans: unknown) {
  ;(trans as Record<string, unknown>)[REMOTE_TAG] = true
}

const keyOf = (table: SyncTable, row: { id?: string; userId?: string }) => (table === 'profiles' ? row.userId : row.id) as string

/**
 * Middleware de Dexie que registra en `outbox` cada escritura sobre perfiles, cuentas, movimientos
 * y deudas del usuario que sincroniza (`db.syncUserId`). Va en la MISMA transacción que la escritura,
 * así un cambio nunca queda guardado sin su registro (ni al revés).
 */
function outboxMiddleware(owner: RachaDB) {
  return {
    stack: 'dbcore' as const,
    name: 'racha-outbox',
    create(down: DBCore): DBCore {
      return {
        ...down,
        transaction(stores, mode, options) {
          if (mode === 'readwrite' && stores.some((s) => s in SYNC_TABLES) && !stores.includes('outbox')) {
            stores = [...stores, 'outbox']
          }
          return down.transaction(stores, mode, options)
        },
        table(name) {
          const table = down.table(name)
          if (!(name in SYNC_TABLES)) return table
          const tname = name as SyncTable
          const kind = SYNC_TABLES[tname]
          return {
            ...table,
            async mutate(req: DBCoreMutateRequest) {
              const userId = owner.syncUserId
              const trans = req.trans as DBCoreTransaction & Record<string, unknown>
              if (!userId || trans[REMOTE_TAG]) return table.mutate(req)

              // Para los borrados necesitamos leer antes la fila (¿de quién era?)
              let gone: { id?: string; userId?: string }[] = []
              if (req.type === 'delete') {
                gone = (await table.getMany({ trans: req.trans, keys: req.keys })).filter(Boolean)
              } else if (req.type === 'deleteRange') {
                const r = await table.query({
                  trans: req.trans,
                  values: true,
                  query: { index: table.schema.primaryKey, range: req.range },
                })
                gone = r.result
              }

              const res = await table.mutate(req)

              const ts = Date.now()
              const entries: OutboxEntry[] = []
              if (req.type === 'add' || req.type === 'put') {
                req.values.forEach((v: { id?: string; userId?: string }, i: number) => {
                  if (res.failures?.[i] || v?.userId !== userId) return
                  entries.push({ kind, id: keyOf(tname, v), userId, deleted: false, ts })
                })
              } else {
                for (const v of gone) {
                  if (v.userId === userId) entries.push({ kind, id: keyOf(tname, v), userId, deleted: true, ts })
                }
              }
              if (entries.length) {
                await down.table('outbox').mutate({ type: 'add', trans: req.trans, values: entries })
                // Avisamos cuando la transacción ya se guardó (y no si se deshizo)
                const idb = req.trans as unknown as { addEventListener?: (e: string, f: () => void) => void }
                if (idb.addEventListener) idb.addEventListener('complete', () => owner.notifyOutbox())
                else queueMicrotask(() => owner.notifyOutbox())
              }
              return res
            },
          }
        },
      }
    },
  }
}

export class RachaDB extends Dexie {
  accounts!: EntityTable<Account, 'id'>
  transactions!: EntityTable<Transaction, 'id'>
  profiles!: EntityTable<Profile, 'userId'>
  localUsers!: EntityTable<LocalUser, 'id'>
  debts!: EntityTable<Debt, 'id'>
  outbox!: EntityTable<OutboxEntry, 'seq'>
  meta!: EntityTable<MetaEntry, 'key'>

  /**
   * Usuario de Supabase cuyos cambios se registran para subir. null = no se registra nada
   * (modo local o sin sesión): los usuarios locales nunca se sincronizan.
   */
  syncUserId: string | null = null
  private outboxListeners = new Set<() => void>()

  /** Escucha cambios locales nuevos en la cola (para sincronizar un poco después) */
  onOutbox(fn: () => void) {
    this.outboxListeners.add(fn)
    return () => {
      this.outboxListeners.delete(fn)
    }
  }
  notifyOutbox() {
    for (const fn of this.outboxListeners) fn()
  }

  constructor(name = 'racha') {
    super(name)
    this.version(1).stores({
      accounts: 'id, userId',
      transactions: 'id, userId, date, accountId',
      profiles: 'userId',
      localUsers: 'id, &email',
    })
    // v2: cada cuenta tiene su moneda. Las existentes heredan la moneda del perfil.
    this.version(2)
      .stores({})
      .upgrade(async (tx) => {
        const profiles: Profile[] = await tx.table('profiles').toArray()
        const cur = new Map(profiles.map((p) => [p.userId, p.currency]))
        await tx
          .table('accounts')
          .toCollection()
          .modify((a: Account) => {
            if (!a.currency) a.currency = cur.get(a.userId) ?? 'COP'
          })
      })
    // v3: deudas
    this.version(3).stores({ debts: 'id, userId' })
    // v4: sincronización en la nube (cola de cambios locales + estado)
    this.version(4).stores({ outbox: '++seq, userId', meta: 'key' })
    this.use(outboxMiddleware(this))
  }
}

export const db = new RachaDB()
