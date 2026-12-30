/**
 * Salidas de inventario que NO son ventas: lo que el dueño se lleva para uso
 * personal, lo que se dañó, lo que se venció, lo que se regaló.
 *
 * Por qué no se registran como venta: una venta en $0 cuenta como venta
 * (infla el número de ventas, baja el ticket promedio) y una venta fiada a
 * nombre propio deja una deuda que nadie va a cobrar en Cuentas por cobrar.
 * Lo que pasó de verdad es que la mercancía salió del estante sin que entrara
 * plata: eso es un movimiento de inventario con su MOTIVO, valorado al costo.
 *
 * El motivo vive en `inventory_movements.reason` (migración `20261231110000`).
 * Antes de esa migración se guarda como prefijo de la nota ("Uso personal ·
 * …") y se lee de ahí: `movementReason` entiende las dos formas.
 */

export const WITHDRAWAL_REASONS = [
  {
    id: "uso_personal",
    label: "Uso personal",
    hint: "Lo que te llevas para ti o para la casa. No es una venta ni un fiado: solo baja el stock y queda anotado.",
  },
  { id: "danado", label: "Dañado", hint: "Se rompió, se regó o ya no se puede vender." },
  { id: "vencido", label: "Vencido", hint: "Pasó su fecha y se retira del estante." },
  { id: "regalo", label: "Regalo o muestra", hint: "Se entregó sin cobrar: una degustación, una atención a un cliente." },
  { id: "otro", label: "Otro", hint: "Cualquier otra salida que no sea una venta. Explícala en la nota." },
] as const;

export type WithdrawalReason = (typeof WITHDRAWAL_REASONS)[number]["id"];

export function isWithdrawalReason(value: unknown): value is WithdrawalReason {
  return WITHDRAWAL_REASONS.some((r) => r.id === value);
}

export function reasonLabel(reason: WithdrawalReason): string {
  return WITHDRAWAL_REASONS.find((r) => r.id === reason)?.label ?? reason;
}

const NOTE_SEPARATOR = " · ";

/** La nota con el motivo adelante: cómo se guarda cuando no existe la columna. */
export function legacyWithdrawalNotes(reason: WithdrawalReason, notes?: string | null): string {
  const text = (notes ?? "").trim();
  return text ? `${reasonLabel(reason)}${NOTE_SEPARATOR}${text}` : reasonLabel(reason);
}

interface MovementLike {
  type: string;
  reference_type?: string | null;
  reason?: string | null;
  notes?: string | null;
}

/** Motivo que quedó como prefijo de la nota (movimientos previos a la columna). */
function legacyReason(notes: string | null | undefined): WithdrawalReason | null {
  const text = (notes ?? "").trim();
  if (!text) return null;
  const found = WITHDRAWAL_REASONS.find((r) => text === r.label || text.startsWith(r.label + NOTE_SEPARATOR));
  return found?.id ?? null;
}

/**
 * El motivo de una salida, o null si el movimiento no es una salida manual o
 * no lo declaró. Solo las salidas MANUALES tienen motivo: la salida de una
 * venta o de una receta ya dice por qué salió.
 */
export function movementReason(mov: MovementLike): WithdrawalReason | null {
  if (mov.type !== "out") return null;
  if (mov.reference_type != null && mov.reference_type !== "manual") return null;
  if (isWithdrawalReason(mov.reason)) return mov.reason;
  return legacyReason(mov.notes);
}

/** La nota sin el prefijo del motivo: lo que escribió la persona. */
export function movementNoteText(mov: MovementLike): string | null {
  const text = (mov.notes ?? "").trim();
  if (!text) return null;
  // Con la columna, la nota ya viene limpia; el prefijo solo existe en la forma vieja.
  if (isWithdrawalReason(mov.reason)) return text;
  const reason = movementReason(mov);
  if (!reason) return text;
  const label = reasonLabel(reason);
  if (text === label) return null;
  return text.slice(label.length + NOTE_SEPARATOR.length).trim() || null;
}

export interface WithdrawalSummary {
  /** Cuántas salidas. */
  count: number;
  /** Unidades (o kilos, litros…) que salieron, sumadas tal cual. */
  units: number;
  /**
   * Lo que costó esa mercancía, al costo ACTUAL de cada producto. null = no se
   * conoce el costo de ninguna (sin permiso para ver costos, o sin costo cargado).
   */
  cost: number | null;
  /** Salidas cuyo producto no tiene costo conocido: `cost` no las incluye. */
  withoutCost: number;
}

/**
 * Resume un grupo de salidas. `unitCostOf` devuelve el costo por unidad suelta
 * del producto, o null si no se conoce. Suma en centavos enteros.
 */
export function summarizeWithdrawals(
  rows: readonly { product_id: string; quantity: number }[],
  unitCostOf: (productId: string) => number | null | undefined,
): WithdrawalSummary {
  let milliUnits = 0;
  let costCents = 0;
  let priced = 0;
  for (const row of rows) {
    const qty = Number(row.quantity) || 0;
    milliUnits += Math.round(qty * 1000);
    const cost = unitCostOf(row.product_id);
    if (cost != null && Number.isFinite(cost) && cost > 0) {
      costCents += Math.round(cost * qty * 100);
      priced += 1;
    }
  }
  return {
    count: rows.length,
    units: milliUnits / 1000,
    cost: priced > 0 ? costCents / 100 : null,
    withoutCost: rows.length - priced,
  };
}

export type WithdrawalPeriod = "month" | "previous" | "all";

/** [desde, hasta) del período, en hora local. null = sin límite. */
export function withdrawalPeriodBounds(
  period: WithdrawalPeriod,
  now: Date,
): { from: Date | null; to: Date | null } {
  if (period === "all") return { from: null, to: null };
  const offset = period === "previous" ? -1 : 0;
  return {
    from: new Date(now.getFullYear(), now.getMonth() + offset, 1),
    to: new Date(now.getFullYear(), now.getMonth() + offset + 1, 1),
  };
}

export function inWithdrawalPeriod(createdAt: string, period: WithdrawalPeriod, now: Date): boolean {
  const { from, to } = withdrawalPeriodBounds(period, now);
  if (!from || !to) return true;
  const at = new Date(createdAt).getTime();
  return at >= from.getTime() && at < to.getTime();
}
