/**
 * Vendido no es cobrado.
 *
 * Una venta fiada es una venta —salió mercadería, hay comisión, cuenta para el
 * ticket— pero NO es plata que entró. Las pantallas que suman `sales.total` y
 * lo muestran solo ("Ventas de hoy", "Ventas del turno") se leen como dinero
 * recibido, y el día que hay fiados el número no cuadra con el cajón. Acá se
 * separan las dos cosas, sin sacar la venta de ningún conteo.
 *
 * Puro y testeado (`tests/sale-payments.test.ts`). Mismo criterio que
 * `finance_overview` en la base: con filas en `sale_payments` manda el detalle
 * (un pago dividido efectivo + fiado reparte cada tramo en su medio); una venta
 * sin filas cuenta entera en su `payment_method`.
 */
import { addMoney, sumMoney } from "@/lib/money-sum";

export interface PaidSaleRow {
  total: number | string;
  payment_method: string;
  sale_payments?: { payment_method: string; amount: number | string }[] | null;
}

const CREDIT = "credito";

/** Orden fijo de las filas: primero lo que entra a caja, lo fiado al final. */
const METHOD_ORDER = ["efectivo", "tarjeta", "transferencia", CREDIT];

/** Cuánto de la venta se pagó por cada medio REAL (nunca "split"). */
export function salePaymentParts(sale: PaidSaleRow): Record<string, number> {
  const parts: Record<string, number> = {};
  const payments = sale.sale_payments ?? [];
  if (payments.length > 0) {
    for (const p of payments) {
      parts[p.payment_method] = addMoney(parts[p.payment_method] ?? 0, Number(p.amount) || 0);
    }
    return parts;
  }
  const total = Number(sale.total) || 0;
  // Total 0 (premio canjeado entero): no hay pago que repartir.
  if (total !== 0) parts[sale.payment_method] = total;
  return parts;
}

export interface PaymentBreakdown {
  /** Por medio real, en orden: efectivo, datáfono, transferencia, fiado, resto. */
  byMethod: Record<string, number>;
  /** Lo que entró al vender: todo menos lo fiado. */
  collected: number;
  /** Lo que quedó debiendo el cliente. */
  credit: number;
}

export function paymentBreakdown(sales: readonly PaidSaleRow[]): PaymentBreakdown {
  const totals: Record<string, number> = {};
  for (const sale of sales) {
    for (const [method, amount] of Object.entries(salePaymentParts(sale))) {
      totals[method] = addMoney(totals[method] ?? 0, amount);
    }
  }
  const byMethod: Record<string, number> = {};
  for (const method of [...METHOD_ORDER, ...Object.keys(totals).sort()]) {
    if (method in totals && !(method in byMethod)) byMethod[method] = totals[method];
  }
  const credit = totals[CREDIT] ?? 0;
  return {
    byMethod,
    collected: sumMoney(Object.entries(totals).filter(([m]) => m !== CREDIT).map(([, v]) => v)),
    credit,
  };
}

/**
 * Lo fiado de cada venta de una LISTA (historial de Ventas), por id.
 *
 * La lista solo trae `payment_method`: una venta `credito` se fió entera, pero
 * un pago dividido dice "split" y esconde si una parte quedó debiendo. Para
 * esas se pasan sus tramos `credito` de `sale_payments`. Las que no deben nada
 * no aparecen en el mapa.
 */
export function creditBySale(
  sales: readonly { id: string; total: number | string; payment_method: string }[],
  creditParts: readonly { sale_id: string; amount: number | string }[],
): Map<string, number> {
  const out = new Map<string, number>();
  const splits = new Set<string>();
  for (const sale of sales) {
    if (sale.payment_method === CREDIT) {
      const total = Number(sale.total) || 0;
      if (total > 0) out.set(sale.id, total);
    } else if (sale.payment_method === "split") {
      splits.add(sale.id);
    }
  }
  for (const part of creditParts) {
    if (!splits.has(part.sale_id)) continue;
    const amount = addMoney(out.get(part.sale_id) ?? 0, Number(part.amount) || 0);
    if (amount > 0) out.set(part.sale_id, amount);
  }
  return out;
}

/**
 * Lo fiado agrupado por una clave de la venta (p. ej. el turno). Reparte los
 * pagos divididos igual que `paymentBreakdown`; los grupos sin fiado no salen.
 */
export function creditByGroup<T extends PaidSaleRow>(
  sales: readonly T[],
  keyOf: (sale: T) => string | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const sale of sales) {
    const key = keyOf(sale);
    const credit = salePaymentParts(sale)[CREDIT] ?? 0;
    if (!key || credit <= 0) continue;
    out[key] = addMoney(out[key] ?? 0, credit);
  }
  return out;
}
