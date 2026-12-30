/**
 * El buscador del historial de Ventas sirve para dos preguntas distintas:
 * "¿qué le vendí a Marta?" (nombre del cliente) y "¿dónde está la venta 1234?"
 * (el número que sale impreso en el recibo: "Venta N.º 1234").
 *
 * Se distinguen por lo que se escribió: si es un número —solo, o con lo que la
 * gente le antepone: "#1234", "venta 1234", "factura n.º 1234"— es el número de
 * la venta. Cualquier otra cosa es un nombre.
 */

const NUMBER_QUERY = /^(?:(?:venta|factura|recibo|ticket|tiquete)\s*)?(?:#|n(?:[úu]m(?:ero)?|ro|o)?\s*[.º°]*)?\s*(\d{1,9})$/i;

/** El número de venta que se está buscando, o null si lo escrito es un nombre. */
export function parseSaleNumberQuery(text: string): number | null {
  const match = NUMBER_QUERY.exec(text.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Qué quedó debiendo el cliente de una venta fiada, dicho con su saldo de HOY.
 *
 * Los abonos no se atan a una venta: bajan el saldo del cliente. Así que "¿ya
 * me pagaron esta venta?" no tiene una respuesta por venta; la respuesta
 * honesta es cuánto debe la persona ahora. Si no debe nada, esta venta está
 * paga; si debe, puede ser por esta o por otra.
 */
export type CreditStanding = "settled" | "owes" | "unknown";

export function creditStanding(balance: number | null | undefined): CreditStanding {
  if (balance == null || !Number.isFinite(balance)) return "unknown";
  return balance > 0.004 ? "owes" : "settled";
}
