/**
 * Partes de la app que aún no se muestran. Los datos y el código siguen ahí: apagar una sección solo
 * cambia lo que se ve (la pestaña muestra "Próximamente" y se esconden sus accesos y logros).
 */
export const FEATURES = {
  /** Deudas: pestaña, simulador, próximos pagos en Inicio y logros de deudas */
  debts: false,
}

/** Logros que dependen de la sección de deudas (se esconden mientras esté apagada) */
export const DEBT_ACHIEVEMENTS = new Set(['primer_pago', 'plan', 'deuda_1', 'libre'])
