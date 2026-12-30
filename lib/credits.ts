/**
 * Fiado: la plata que ya salió del mostrador y todavía no entró a la caja.
 *
 * El saldo vive en `customers.credit_balance` y lo escribe la base —`create_sale`
 * lo sube al fiar, `register_customer_payment` lo baja al cobrar, `void_sale` lo
 * devuelve al anular—. Acá no hay ninguna cuenta que altere ese número: solo se
 * decide cómo se LEE, para que la lista, el chip y el resumen de la cabecera no
 * puedan contarlo de tres maneras distintas.
 */

import { formatMoney as formatMoneyIn } from "./money";

/** A cuánto del cupo hay que empezar a avisar. */
const CUPO_WARN = 0.8;

/**
 * En qué situación está la cuenta de un cliente.
 *
 * `cerca_del_cupo` existe porque hoy el cajero se entera de que no puede fiar
 * cuando `create_sale` le tira el error con el cliente enfrente. Ese aviso
 * llega tarde: en la lista de deudores llega a tiempo.
 */
export type CreditStatus = "al_dia" | "debe" | "cerca_del_cupo" | "excedido";

/**
 * `limit` en `null` significa "no le puse tope", no "tope cero".
 *
 * Confundir las dos cosas dejaría en rojo a todo cliente al que nunca se le
 * configuró un cupo, que son casi todos: el campo es opcional.
 */
export function creditStatusOf(balance: number, limit: number | null): CreditStatus {
  if (!Number.isFinite(balance) || balance <= 0) return "al_dia";
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return "debe";
  // `create_sale` rechaza cuando (saldo + total) supera el cupo, así que con el
  // cupo justo clavado ya no entra ninguna venta más: eso es lleno, no "cerca".
  if (balance >= limit) return "excedido";
  return balance >= limit * CUPO_WARN ? "cerca_del_cupo" : "debe";
}

/**
 * Cuánto más se le puede fiar. `null` = sin tope configurado.
 *
 * Devolver 0 o Infinity para el cliente sin cupo sería contestar una pregunta
 * que nadie hizo: no hay número porque no hay tope.
 */
export function creditAvailable(balance: number, limit: number | null): number | null {
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return null;
  return Math.max(0, limit - Math.max(0, balance));
}

/** Lo que se le muestra a quien cobra: el estado CON el número. */
export function creditLabelOf(balance: number, limit: number | null, currency?: string): string {
  const formatMoney = (n: number) => formatMoneyIn(n, currency);
  switch (creditStatusOf(balance, limit)) {
    case "al_dia":
      return "Al día";
    case "excedido":
      return `Excedido ${formatMoney(balance - (limit ?? 0))} sobre el cupo`;
    case "cerca_del_cupo":
      return `Debe ${formatMoney(balance)} de ${formatMoney(limit ?? 0)}`;
    default:
      return `Debe ${formatMoney(balance)}`;
  }
}

/** Clases del chip. Incluyen el borde, así que el consumidor pone `border`. */
export const CREDIT_CHIP: Record<CreditStatus, string> = {
  al_dia: "bg-success/10 text-success border-success/20",
  debe: "bg-warning/10 text-warning border-warning/20",
  cerca_del_cupo: "bg-warning/15 text-warning border-warning/30",
  excedido: "bg-error/10 text-error border-error/30",
};

export interface CreditSummary {
  /** Toda la plata que el negocio tiene en la calle. */
  totalPorCobrar: number;
  /** Cuántos clientes deben algo. */
  deudores: number;
  /** Cuántos ya no pueden fiar más. */
  excedidos: number;
}

/**
 * El resumen de la cabecera, calculado sobre LAS MISMAS filas que se listan.
 *
 * Un total que se pide por separado es un total que puede contradecir a la
 * tabla que tiene debajo — y el que cobra le cree al que sea más grande.
 */
export function creditSummary(
  rows: { credit_balance: number; credit_limit: number | null }[],
): CreditSummary {
  let totalPorCobrar = 0;
  let deudores = 0;
  let excedidos = 0;
  for (const row of rows) {
    const status = creditStatusOf(row.credit_balance, row.credit_limit);
    if (status === "al_dia") continue;
    totalPorCobrar += row.credit_balance;
    deudores += 1;
    if (status === "excedido") excedidos += 1;
  }
  return { totalPorCobrar: Math.round(totalPorCobrar * 100) / 100, deudores, excedidos };
}

/**
 * El monto de un abono, o `null` si lo escrito todavía no es uno.
 *
 * Un abono MAYOR a la deuda se rechaza en vez de recortarse. El
 * `greatest(saldo - abono, 0)` que ya vive en la base evita el saldo negativo,
 * pero recortar en silencio registraría en `customer_payments` una plata que no
 * es la que bajó del saldo: el historial dejaría de cuadrar con la cuenta.
 * Cobrar de más es un error de tipeo, y se avisa.
 */
export function paymentAmountOf(raw: string, balance: number): number | null {
  const text = raw.trim().replace(",", ".");
  if (text === "") return null;
  if (!/^-?\d*\.?\d+$/.test(text)) return null;
  const amount = Math.round(Number(text) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (amount > balance) return null;
  return amount;
}

/**
 * El aviso interno de la ficha: "no fiar", "solo de contado", lo que el dueño
 * escriba.
 *
 * Es una NOTA DEL MOSTRADOR, no del cliente: no viaja en ningún mensaje que se
 * le mande (ver `renderStatementMessage`). Y no bloquea la venta — el cupo sí lo
 * hace, desde `create_sale`; esto avisa. Que sean dos cosas distintas es
 * deliberado: el dueño quiere poder marcar a alguien sin cerrarle la puerta.
 */
export const CREDIT_ALERT_DEFAULT = "No fiar";

export function creditAlertText(note: string | null | undefined): string {
  return (note ?? "").trim() || CREDIT_ALERT_DEFAULT;
}

/** Cuántos movimientos entran por sección antes de resumir el resto. */
export const STATEMENT_MAX_LINES = 5;

interface StatementSale {
  sale_number: number;
  created_at: string;
  credit_amount: number;
}

export interface StatementInput {
  /** Solo el nombre de pila: el mensaje es un WhatsApp, no una carta. */
  cliente: string;
  negocio: string;
  balance: number;
  /** Ventas fiadas con lo que se fió en cada una (cualquier orden). */
  sales: StatementSale[];
  /**
   * Inyectable para poder testear sin depender de la zona horaria del proceso.
   * El default es el que ve el cliente.
   */
  formatDate?: (iso: string) => string;
  /** Moneda del negocio (`settings.currency`); COP si no viene. */
  currency?: string;
}

const fechaCorta = (iso: string) =>
  new Date(iso).toLocaleDateString("es-CO", { day: "2-digit", month: "short" });

export interface PendingCreditSale extends StatementSale {
  /** Lo que sigue debiendo de ESTA venta (menor que `credit_amount` si abonó una parte). */
  pending: number;
}

/**
 * Qué fiados siguen sin pagar.
 *
 * Los abonos no se atan a una venta: bajan el saldo y listo. Para decirle al
 * cliente QUÉ debe se reparte el saldo como se paga en la práctica, lo más
 * viejo primero: el saldo queda cubriendo las ventas MÁS RECIENTES, y la más
 * vieja de ellas puede quedar pagada en parte. Todo lo anterior ya está pago y
 * no se le vuelve a mostrar.
 *
 * Se ordena acá (más nueva primero) en vez de confiar en el orden de entrada.
 * Se cuenta en centavos para que el último pendiente no quede en $0,01 por un
 * float.
 */
export function pendingCreditSales(sales: readonly StatementSale[], balance: number): PendingCreditSale[] {
  let remaining = Number.isFinite(balance) ? Math.round(balance * 100) : 0;
  const pending: PendingCreditSale[] = [];
  const newestFirst = [...sales].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const sale of newestFirst) {
    if (remaining <= 0) break;
    const amount = Math.round(sale.credit_amount * 100);
    if (amount <= 0) continue;
    const owed = Math.min(amount, remaining);
    pending.push({ ...sale, pending: owed / 100 });
    remaining -= owed;
  }
  return pending;
}

/**
 * El estado de cuenta que el negocio le manda al cliente por WhatsApp.
 *
 * Cuatro decisiones que no son de formato:
 *
 * 1. **Solo lo que debe.** Se listan los fiados que el saldo todavía cubre
 *    (`pendingCreditSales`), no todo lo que compró fiado ni sus abonos: lo ya
 *    pagado es historia y en un cobro solo confunde. Ese historial sigue en la
 *    pantalla de Cuentas por cobrar.
 * 2. **El aviso interno no está en la firma.** No se puede filtrar por
 *    descuido lo que la función no puede recibir: enterarse de que lo marcaron
 *    "no fiar" por un mensaje automático es la peor versión posible de esa
 *    conversación.
 * 3. **Sin deuda no se manda un cobro.** Al que terminó de pagar se le
 *    confirma que está al día, sin listar nada: es un comprobante.
 * 4. **El detalle se corta.** Con muchos fiados pendientes se listan los más
 *    recientes y se dice cuántos faltan; el número que importa es el saldo.
 *
 * El saldo se imprime tal como lo tiene la base. Acá no se recalcula sumando
 * el detalle: si alguna vez no coincidieran, el que manda es el saldo.
 */
export function renderStatementMessage(input: StatementInput): string {
  const fecha = input.formatDate ?? fechaCorta;
  const formatMoney = (n: number) => formatMoneyIn(n, input.currency);
  const debe = Number.isFinite(input.balance) && input.balance > 0;

  if (!debe) {
    return [`Hola ${input.cliente} 👋`, `Tu cuenta en ${input.negocio} está al día. ¡Gracias! 🙌`].join("\n");
  }

  const pendientes = pendingCreditSales(input.sales, input.balance);
  const lineas = pendientes.slice(0, STATEMENT_MAX_LINES).map((s) => {
    const parcial = s.pending < s.credit_amount ? ` (te queda ${formatMoney(s.pending)} de ${formatMoney(s.credit_amount)})` : "";
    const monto = parcial ? "" : ` · ${formatMoney(s.pending)}`;
    return `• #${s.sale_number} · ${fecha(s.created_at)}${monto}${parcial}`;
  });
  const sobrantes = Math.max(0, pendientes.length - STATEMENT_MAX_LINES);

  return [
    `Hola ${input.cliente} 👋`,
    `Te paso tu estado de cuenta en ${input.negocio}.`,
    "",
    `Saldo pendiente: ${formatMoney(input.balance)}`,
    ...(lineas.length > 0
      ? ["", "Compras pendientes de pago:", ...lineas, ...(sobrantes > 0 ? [`…y ${sobrantes} más.`] : [])]
      : []),
  ].join("\n");
}

// ---- Medio de pago del abono ----------------------------------------------

/**
 * Medios con los que se puede cobrar un abono: los del POS SIN "Crédito /
 * Fiado" (pagar un fiado con fiado no es un pago). Los valores son los mismos
 * que acepta `register_customer_payment` (CHECK de `customer_payments`).
 */
export type AbonoPaymentMethod = "efectivo" | "tarjeta" | "transferencia";

export const ABONO_PAYMENT_METHODS: { value: AbonoPaymentMethod; label: string }[] = [
  { value: "efectivo", label: "Efectivo" },
  { value: "tarjeta", label: "Datáfono" },
  { value: "transferencia", label: "Transferencia" },
];

/**
 * Los medios que ofrece el modal de abono, con el mismo filtro que el POS:
 * Datáfono y Transferencia se esconden si el negocio los apagó en Ajustes.
 * Efectivo siempre está.
 */
export function abonoMethodOptions(opts: { acceptsCard?: boolean | null; acceptsTransfer?: boolean | null }) {
  return ABONO_PAYMENT_METHODS.filter(
    (m) =>
      (m.value !== "tarjeta" || opts.acceptsCard !== false) &&
      (m.value !== "transferencia" || opts.acceptsTransfer !== false),
  );
}

/** Nombre del medio de un abono guardado (filas viejas: efectivo). */
export function abonoMethodLabel(method: string | null | undefined): string {
  return ABONO_PAYMENT_METHODS.find((m) => m.value === method)?.label ?? "Efectivo";
}

/** Lo que el modal de abono le pasa a quien lo registra. */
export interface AbonoOptions {
  paymentMethod: AbonoPaymentMethod;
  /**
   * Id generado UNA vez por intento de cobro (al abrir el modal): un reintento
   * con el mismo id no descuenta dos veces (`register_customer_payment` es
   * idempotente por `client_payment_id`).
   */
  clientPaymentId: string;
}
