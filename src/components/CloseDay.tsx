import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useData } from "../lib/data";
import { addDays, money, todayStr } from "../lib/format";
import { onOpenReview, takeOpenReview } from "../lib/openReview";
import {
  checkIn,
  discardPendingSms,
  markNoSpend,
  markReviewed,
} from "../lib/actions";
import { ConfirmButton } from "./ConfirmButton";
import { quietDays } from "../lib/streak";
import { Flame } from "./Flame";
import { useQuickAdd } from "./QuickAdd";
import { TxRow } from "./TxRow";
import { OwnRouteAsk } from "./OwnRouteAsk";
import { Sheet, SheetFooter } from "./ui";

/** Movimientos de SMS de los últimos días que aún no revisas */
const REVIEW_WINDOW_MS = 3 * 24 * 3600 * 1000;

/**
 * Tarjeta de Inicio para cerrar el día: mientras no lo cierres, el fuego está apagado y corre el tiempo.
 * Se cierra revisando los movimientos que llegaron por SMS, registrando algo o con "Hoy no gasté nada".
 */
export function CloseDayCard() {
  const { userId, txs, streak, pendingSms, currencyOf, profile } = useData();
  const quickAdd = useQuickAdd();
  const [busy, setBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  // Tocaste la notificación "SMS por revisar" (app de iPhone): abre la revisión
  useEffect(() => {
    if (takeOpenReview()) setReviewOpen(true);
    return onOpenReview(() => setReviewOpen(true));
  }, []);
  const since = Date.now() - REVIEW_WINDOW_MS;
  // Primero los de bancos nuevos ("por revisar": no cuentan hasta confirmarlos), luego los automáticos sin revisar
  const pending = [
    ...pendingSms,
    ...txs.filter(
      (t) => t.source === "sms" && !t.reviewed && t.createdAt >= since,
    ),
  ];
  const hasNew = pendingSms.length > 0;
  // "Todo bien" no confirma estos (ver markReviewed): repetidos, sin monto, o leídos por la IA / un banco nuevo
  const manualOnly = pendingSms.filter(
    (t) =>
      t.dupOf || !(t.amount > 0) || t.smsText || t.smsExtraction || t.ownRoute,
  );
  // "Ayer no anotaste nada": solo por ayer (el día callado más reciente), y no antes de tu primer día en la app
  const today = todayStr();
  const yesterday = addDays(today, -1);
  const quiet = useMemo(
    () =>
      quietDays(
        [...txs, ...pendingSms],
        profile.noSpendDays,
        today,
        3,
        profile.checkIns?.[0],
      ),
    [txs, pendingSms, profile.noSpendDays, profile.checkIns, today],
  );
  const quietYesterday = quiet[0] === yesterday;

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const now = new Date();
  const hoursLeft = 24 - now.getHours() - (now.getMinutes() > 0 ? 1 : 0);
  const left = hoursLeft <= 0 ? "menos de 1 h" : `${hoursLeft} h`;
  const urgent = hoursLeft < 4;

  return (
    <>
      {/* SMS que Racha no entendió del todo: no cuentan en saldos ni movimientos hasta confirmarlos, así que se ven siempre */}
      {hasNew && (
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          onClick={() => setReviewOpen(true)}
          className="mt-4 flex w-full items-center gap-3 rounded-3xl border border-warn/40 bg-warn/10 p-3 text-left"
        >
          <span className="text-2xl">🕓</span>
          <span className="min-w-0 flex-1 text-sm">
            <b>
              {pendingSms.length} SMS por revisar
              {pendingSms.length === 1
                ? ` · ${
                    pendingSms[0].amount > 0 || !pendingSms[0].origCurrency
                      ? money(pendingSms[0].amount, {
                          currency: currencyOf(pendingSms[0].accountId),
                        })
                      : money(pendingSms[0].origAmount ?? 0, {
                          currency: pendingSms[0].origCurrency,
                        })
                  }`
                : ""}
            </b>
            <span className="block text-muted">
              {pendingSms.length === 1
                ? "No cuenta en tus saldos hasta que lo confirmes"
                : "No cuentan en tus saldos hasta que los confirmes"}
            </span>
          </span>
          <span className="shrink-0 rounded-xl bg-warn px-3 py-1.5 text-xs font-black text-black">
            Revisar
          </span>
        </motion.button>
      )}

      <AnimatePresence initial={false}>
        {quietYesterday && (
          <motion.div
            key="quiet"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            className="mt-4 overflow-hidden rounded-3xl bg-card p-4"
          >
            <p className="font-black">🤔 Ayer no anotaste nada</p>
            <p className="text-sm text-muted">
              ¿Seguro que no gastaste? (efectivo, taxi, propinas)
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => quickAdd({ mode: "gasto", date: yesterday })}
                className="grad rounded-xl px-4 py-2 text-sm font-extrabold text-white"
              >
                + Agregar gasto de ayer
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => markNoSpend(userId, yesterday))}
                className="rounded-xl bg-card2 px-4 py-2 text-sm font-extrabold disabled:opacity-50"
              >
                Nada, de verdad
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {!streak.todayDone ? (
          <motion.div
            key="open"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, height: 0, marginTop: 0 }}
            className={`mt-4 overflow-hidden rounded-3xl border p-4 ${
              urgent && streak.current > 0
                ? "border-bad/50 bg-bad/10"
                : "border-orange-400/30 bg-gradient-to-r from-orange-500/15 to-pink-500/10"
            }`}
          >
            <div className="flex items-center gap-3">
              <Flame days={streak.current} lit={false} size={36} />
              <div className="min-w-0 flex-1">
                <p className="font-black">
                  {streak.current > 0
                    ? `Tu racha de ${streak.current} ${streak.current === 1 ? "día" : "días"} se apaga en ${left}`
                    : "Enciende tu racha hoy"}
                </p>
                <p className="text-sm text-muted">
                  {pending.length > 0
                    ? "Revisa lo que llegó del banco, registra algo o marca que hoy no gastaste."
                    : "Registra un movimiento o marca que hoy no gastaste."}
                </p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {pending.length > 0 && (
                <button
                  type="button"
                  onClick={() => setReviewOpen(true)}
                  className="grad rounded-xl px-4 py-2 text-sm font-extrabold text-white"
                >
                  📩 Revisar {pending.length}
                </button>
              )}
              <button
                type="button"
                onClick={() => quickAdd()}
                className={`rounded-xl px-4 py-2 text-sm font-extrabold ${pending.length ? "bg-card2" : "grad text-white"}`}
              >
                + Registrar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => checkIn(userId, { noSpend: true }))}
                className="rounded-xl bg-card2 px-4 py-2 text-sm font-extrabold disabled:opacity-50"
              >
                🙌 Hoy no gasté nada
              </button>
            </div>
          </motion.div>
        ) : pending.length > 0 && !hasNew ? (
          <motion.button
            key="pending"
            type="button"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            onClick={() => setReviewOpen(true)}
            className="mt-4 flex w-full items-center gap-3 rounded-3xl bg-card p-3 text-left"
          >
            <span className="text-2xl">📩</span>
            <span className="flex-1 text-sm">
              <b>
                {pending.length}{" "}
                {pending.length === 1
                  ? "movimiento automático"
                  : "movimientos automáticos"}{" "}
                por revisar
              </b>
              <span className="block text-muted">
                Confirma la categoría para que Racha aprenda
              </span>
            </span>
          </motion.button>
        ) : null}
      </AnimatePresence>

      <Sheet
        open={reviewOpen && pending.length > 0}
        onClose={() => setReviewOpen(false)}
        title="Llegó del banco"
      >
        <p className="-mt-1 mb-3 text-sm text-muted">
          Toca uno para cambiar la categoría o el monto. Si todo está bien,
          confírmalos de una.
        </p>
        {pendingSms.some((t) => t.smsText) && (
          <p className="mb-3 rounded-2xl bg-warn/10 px-3 py-2 text-xs text-warn">
            🕓 <b>Banco nuevo:</b> Racha lo entendió por su cuenta. Ábrelo y
            guárdalo para confirmarlo (así aprende el formato y los siguientes
            entran solos); «Todo bien» no confirma estos. Si es publicidad o no
            es un movimiento, tócale la ✕.
          </p>
        )}
        {pendingSms.some((t) => t.dupOf) && (
          <p className="mb-3 rounded-2xl bg-warn/10 px-3 py-2 text-xs text-warn">
            🔁 <b>¿Repetido?</b> Ya hay uno igual registrado (a mano o por otro
            SMS). Si es el mismo, tócale la ✕; si es otro, ábrelo y guárdalo.
          </p>
        )}
        {pendingSms.some((t) => t.ownRoute) && (
          <p className="mb-3 rounded-2xl bg-warn/10 px-3 py-2 text-xs text-warn">
            🔁 <b>Entre tus cuentas:</b> dime a dónde fue la plata una vez y la
            próxima la muevo solo.
          </p>
        )}
        {pendingSms.some((t) => !(t.amount > 0)) && (
          <p className="mb-3 rounded-2xl bg-warn/10 px-3 py-2 text-xs text-warn">
            💱 <b>Otra moneda:</b> no supimos la tasa del día. Tócalo y escribe
            cuánto fue en la moneda de tu cuenta.
          </p>
        )}
        <div className="overflow-hidden rounded-3xl bg-card2">
          {pending.map((tx) => (
            <div
              key={tx.id}
              className="flex items-center border-b border-white/5 last:border-0"
            >
              {tx.ownRoute ? (
                <OwnRouteAsk tx={tx} />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setReviewOpen(false);
                    // Al guardar (o cancelar) vuelve a la revisión si quedan otros
                    quickAdd({ edit: tx, onDone: () => setReviewOpen(true) });
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <TxRow tx={tx} />
                </button>
              )}
              {tx.pending && (
                <ConfirmButton
                  onConfirm={() => discardPendingSms(tx.id)}
                  ask="¿Borrar?"
                  label="No es un movimiento"
                  className="mr-2 min-w-11 shrink-0 rounded-full bg-bad/15 text-xs font-black"
                >
                  ✕
                </ConfirmButton>
              )}
            </div>
          ))}
        </div>
        <SheetFooter>
          {manualOnly.length > 0 && (
            <p className="mb-2 text-center text-xs text-muted">
              {manualOnly.length === 1
                ? "Hay 1 que tienes que abrir para confirmarlo"
                : `Hay ${manualOnly.length} que tienes que abrir uno por uno`}{" "}
              (o borrarlo con la ✕).
            </p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (pending.length > manualOnly.length) {
                  await markReviewed(
                    userId,
                    pending.map((t) => t.id),
                  );
                }
                // Si quedan de los que hay que abrir uno por uno (y acabas de confirmar otros), la hoja sigue abierta
                if (!manualOnly.length || pending.length === manualOnly.length)
                  setReviewOpen(false);
              })
            }
            className="grad w-full rounded-2xl py-3.5 text-lg font-black text-white disabled:opacity-50"
          >
            {pending.length > manualOnly.length
              ? manualOnly.length
                ? "Confirmar los demás ✓"
                : "Todo bien ✓"
              : "Cerrar"}
          </button>
        </SheetFooter>
      </Sheet>
    </>
  );
}
