import { createClient } from "@/utils/supabase/client";
import { MONEY_NUM_FMT, type ExportColumn } from "@/lib/export";
import { creditBySale } from "@/lib/sale-payments";

// ---- Tipos del dominio de ventas (lectura / historial) ----
export interface SaleListItem {
  id: string;
  sale_number: number;
  created_at: string;
  customer_name: string | null;
  payment_method: string;
  transfer_method: string | null;
  /** Datáfono/pasarela usado, solo en ventas con tarjeta. */
  card_method: string | null;
  status: string;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  total: number;
  item_count: number;
  /**
   * Cuánto de esta venta fue del ítem filtrado. En cero sin filtro activo.
   *
   * Existen porque `total` NO contesta "cuánto vendí de esto": una gaseosa de
   * $3.000 puede viajar dentro de una compra de $1.060.726 (caso real de esta
   * base, venta #8). Mostrar el total de la venta como si fuera del producto es
   * el error que esta columna evita.
   */
  item_units: number;
  item_total: number;
  /**
   * Cuánto de esta venta quedó FIADO: el total si se fió entera, el tramo
   * `credito` si fue un pago dividido, 0 si se cobró toda. Es lo que la tabla
   * resalta: una venta fiada es venta, pero esa plata no entró.
   */
  credit_amount: number;
}

interface SaleLine {
  id: string;
  product_name: string;
  sku: string | null;
  unit_price: number;
  quantity: number;
  line_total: number;
  /** "package" = se vendió la caja. Congelado al momento de la venta. */
  unit_kind: "unit" | "package";
  /** Unidades sueltas que representaba cada ítem vendido. */
  units_per_item: number;
  /**
   * Quién se lleva la comisión de ESTA línea. Por defecto es el "Atendido por"
   * de la venta, pero el carrito deja pisarlo ítem por ítem, así que puede
   * diferir del vendedor de la cabecera.
   */
  staff_name: string | null;
  /** Comisión congelada al momento de la venta (no se recalcula nunca). */
  commission_amount: number;
  /**
   * Liquidación que ya pagó esta comisión. null = todavía se le debe.
   *
   * Importa acá y no solo en Personal: al anular una venta, esto es lo que dice
   * si además de deshacer la venta hay plata que ya salió por ella.
   */
  commission_settlement_id: string | null;
  /**
   * Tasa de IVA efectiva de la línea al vender (`sale_items.tax_rate`). null =
   * venta anterior al IVA por línea: vale `sales.tax_rate`.
   */
  tax_rate?: number | null;
}

// El detalle NO hereda las métricas del ítem filtrado: son propiedades de la
// LISTA (cuánto aportó el producto por el que se está filtrando), y adentro de
// una venta abierta esa pregunta no existe — ahí se ven todas sus líneas.
export interface SaleDetail extends Omit<SaleListItem, "item_count" | "item_units" | "item_total" | "credit_amount"> {
  tax_rate: number;
  /** El "Atendido por" de la venta. */
  staff_name: string | null;
  items: SaleLine[];
}

/**
 * Por qué ítem del catálogo se está filtrando.
 *
 * `productId` y `serviceId` van separados y no en un solo campo porque un
 * servicio NO es una fila de `products` (ver el catálogo: viven en tablas
 * distintas y `sale_items` los referencia con dos FK distintas). La categoría
 * SÍ es compartida: `products.category_id` y `services.category_id` apuntan a
 * la misma tabla, así que un solo selector cubre las dos mitades.
 *
 * Nota conocida: una línea cuyo producto se borró queda con `product_id` nulo y
 * NO entra en ningún filtro. Sigue en el historial sin filtrar (su nombre está
 * congelado en `product_name`), pero no hay a qué producto atribuirla.
 */
export interface ItemFilter {
  productId: string;
  serviceId: string;
  categoryId: string;
}

export const NO_ITEM_FILTER: ItemFilter = { productId: "", serviceId: "", categoryId: "" };

export const hasItemFilter = (f: ItemFilter): boolean =>
  Boolean(f.productId || f.serviceId || f.categoryId);

/**
 * El valor con el que un ítem viaja en el `<select>`.
 *
 * Lleva el tipo adelante porque el uuid solo no alcanza: un producto y un
 * servicio son filas de tablas distintas, y `sale_items` los referencia con dos
 * FK distintas. Mandando el id pelado, la base no sabría en cuál de las dos
 * buscarlo.
 */
export const itemOptionValue = (kind: "product" | "service", id: string): string =>
  `${kind === "product" ? "p" : "s"}:${id}`;

/**
 * Traduce la opción elegida a un filtro.
 *
 * Falla CERRADO: lo que no se entiende no filtra por nada. Un valor corrupto
 * convertido en filtro parcial devolvería ventas que no corresponden, y en una
 * pantalla de plata eso se lee como un dato, no como un error.
 */
export function itemFilterFromOption(option: string): ItemFilter {
  const [kind, ...resto] = option.split(":");
  const id = resto.join(":");
  if (!id) return NO_ITEM_FILTER;
  if (kind === "p") return { productId: id, serviceId: "", categoryId: "" };
  if (kind === "s") return { productId: "", serviceId: id, categoryId: "" };
  return NO_ITEM_FILTER;
}

/** Una opción del selector de ítem, ya lista para dibujar. */
interface ItemOption {
  value: string;
  label: string;
  categoryId: string | null;
}

export interface ItemFilterOptions {
  items: ItemOption[];
  categories: { id: string; name: string }[];
}

/**
 * Lo que puebla los dos selectores del historial.
 *
 * Pide SOLO id, nombre y categoría de cada cosa: la pantalla de ventas no
 * necesita stock, costos ni imágenes, y traer el catálogo entero para llenar un
 * desplegable es pagar por datos que nadie va a mirar.
 *
 * Los servicios entran junto con los productos porque el catálogo de esta app
 * son las dos mitades y el POS vende las dos: un filtro que solo viera
 * productos dejaría a un salón sin poder analizar nada de lo que factura.
 */
export async function fetchItemFilterOptions(): Promise<ItemFilterOptions> {
  const supabase = createClient();

  const [productos, servicios, categorias] = await Promise.all([
    supabase.from("products").select("id, name, category_id").order("name"),
    supabase.from("services").select("id, name, category_id").order("name"),
    supabase.from("categories").select("id, name").order("name"),
  ]);

  if (productos.error) throw productos.error;
  if (servicios.error) throw servicios.error;
  if (categorias.error) throw categorias.error;

  const items: ItemOption[] = [
    ...(productos.data ?? []).map((p) => ({
      value: itemOptionValue("product", p.id),
      label: p.name,
      categoryId: p.category_id ?? null,
    })),
    ...(servicios.data ?? []).map((sv) => ({
      // El sufijo distingue en la lista a un servicio de un producto que se
      // llame igual, que en un salón pasa seguido ("Tintura" el frasco y
      // "Tintura" el trabajo).
      value: itemOptionValue("service", sv.id),
      label: `${sv.name} (servicio)`,
      categoryId: sv.category_id ?? null,
    })),
  ].sort((a, b) => a.label.localeCompare(b.label, "es"));

  return { items, categories: categorias.data ?? [] };
}

// ---- Períodos del historial ----

export type SalesPeriodId =
  | "today"
  | "yesterday"
  | "last7"
  | "month"
  | "lastMonth"
  | "all"
  | "custom";

/** Rango en ISO. `to` es EXCLUSIVO, igual que el RPC `sales_summary`. */
export interface DateRange {
  from: string | null;
  to: string | null;
}

export const SALES_PERIODS: { id: SalesPeriodId; label: string }[] = [
  { id: "today", label: "Hoy" },
  { id: "yesterday", label: "Ayer" },
  { id: "last7", label: "Últimos 7 días" },
  { id: "month", label: "Este mes" },
  { id: "lastMonth", label: "Mes pasado" },
  { id: "all", label: "Todo" },
  { id: "custom", label: "Personalizado" },
];

const startOfDay = (d: Date) => {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
};

const addDays = (d: Date, days: number) => {
  const out = new Date(d);
  out.setDate(out.getDate() + days);
  return out;
};

/**
 * Traduce un preset a un rango concreto. Los cortes se calculan con la hora
 * LOCAL del navegador y se mandan en ISO: el día de un negocio termina a su
 * medianoche, no a la de UTC.
 *
 * En "custom", `to` recibe un día suelto ("YYYY-MM-DD") y se corre al día
 * siguiente para que el rango incluya ese día completo.
 */
export function resolvePeriod(
  id: SalesPeriodId,
  customFrom?: string,
  customTo?: string,
): DateRange {
  const today = startOfDay(new Date());

  switch (id) {
    case "today":
      return { from: today.toISOString(), to: addDays(today, 1).toISOString() };
    case "yesterday":
      return { from: addDays(today, -1).toISOString(), to: today.toISOString() };
    case "last7":
      return { from: addDays(today, -6).toISOString(), to: addDays(today, 1).toISOString() };
    case "month": {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      const next = new Date(today.getFullYear(), today.getMonth() + 1, 1);
      return { from: first.toISOString(), to: next.toISOString() };
    }
    case "lastMonth": {
      const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const next = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: first.toISOString(), to: next.toISOString() };
    }
    case "custom":
      return {
        from: customFrom ? startOfDay(new Date(`${customFrom}T00:00:00`)).toISOString() : null,
        to: customTo ? addDays(startOfDay(new Date(`${customTo}T00:00:00`)), 1).toISOString() : null,
      };
    case "all":
    default:
      return { from: null, to: null };
  }
}

/** Totales del período, agregados en el servidor. */
export interface SalesSummary {
  sales_count: number;
  completed_count: number;
  /** Lo VENDIDO en ventas completadas, con lo fiado adentro. */
  revenue: number;
  /**
   * Cuánto de `revenue` se fió (no entró al vender). null = la base todavía no
   * lo calcula (falta la migración `20261230100000`): no se muestra el desglose.
   */
  credit_total: number | null;
  avg_ticket: number;
  /**
   * Los mismos KPIs, pero medidos sobre las LÍNEAS del ítem filtrado.
   *
   * Son otra familia de números, no una variante: `revenue` es lo que gastó
   * quien compró el producto y `item_revenue` es lo que se vendió DEL producto.
   * Con la gaseosa de esta base son $1.117.726 contra $12.000 — un factor de 93.
   * La pantalla muestra unos u otros según haya filtro, nunca los dos mezclados.
   *
   * Sin filtro llegan en cero: la base ni siquiera recorre `sale_items`.
   */
  item_units: number;
  item_revenue: number;
  item_avg_price: number;
}

/**
 * KPIs del período completo vía RPC. Va aparte del listado a propósito: la
 * tabla se pagina, así que sumar en el cliente daría totales del tramo cargado
 * y no del período.
 */
export async function fetchSalesSummary(
  range: DateRange,
  customerQuery = "",
  paymentMethod = "",
  transferMethod = "",
  item: ItemFilter = NO_ITEM_FILTER,
): Promise<SalesSummary> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("sales_summary", {
    p_from: range.from ?? undefined,
    p_to: range.to ?? undefined,
    // Los totales tienen que responder al mismo filtro que la tabla, si no las
    // tarjetas y las filas muestran números distintos.
    p_customer: customerQuery.trim() || undefined,
    p_payment_method: paymentMethod || undefined,
    p_transfer_method: transferMethod || undefined,
    p_product_id: item.productId || undefined,
    p_service_id: item.serviceId || undefined,
    p_category_id: item.categoryId || undefined,
  });
  if (error) throw error;
  const raw = (data ?? {}) as Record<string, unknown>;
  return {
    sales_count: Number(raw.sales_count ?? 0),
    completed_count: Number(raw.completed_count ?? 0),
    revenue: Number(raw.revenue ?? 0),
    credit_total: raw.credit_total == null ? null : Number(raw.credit_total),
    avg_ticket: Number(raw.avg_ticket ?? 0),
    item_units: Number(raw.item_units ?? 0),
    item_revenue: Number(raw.item_revenue ?? 0),
    item_avg_price: Number(raw.item_avg_price ?? 0),
  };
}

// Supabase tipa los embeds como array; en relaciones to-one llega un objeto.
const one = <T,>(embed: unknown): T | null => {
  if (Array.isArray(embed)) return (embed[0] as T) ?? null;
  return (embed as T) ?? null;
};

// Los embeds de `staff` van con el nombre del FK explícito: desde `sales` se
// llega a la tabla por dos caminos (la cabecera y cada línea) y PostgREST no
// tiene por qué adivinar cuál es cuál.
const DETAIL_SELECT =
  "id, sale_number, created_at, payment_method, transfer_method, card_method, status, subtotal, discount_amount, tax_rate, tax_amount, total, customers(full_name), staff!sales_staff_id_fkey(full_name), sale_items(id, product_name, sku, unit_price, quantity, line_total, unit_kind, units_per_item, commission_amount, commission_settlement_id, tax_rate, staff!sale_items_staff_id_fkey(full_name))";

export const SALES_PAGE_SIZE = 50;

export interface SalesPage {
  items: SaleListItem[];
  /** Total de filas del período (no de la página), para paginar. */
  total: number;
}

/**
 * Una página del historial, acotada al período y a los filtros.
 *
 * Se resuelve con el RPC `sales_page` y no con PostgREST, por dos razones.
 *
 * La primera es el filtro por producto: la condición vive en `sale_items`, una
 * tabla hija. Descartarlas desde el cliente pasaría DESPUÉS del corte de la
 * paginación, así que las páginas saldrían con agujeros.
 *
 * La segunda es que había DOS variantes literales del `select` —con y sin
 * embed de cliente— que había que mantener en espejo a mano, porque
 * supabase-js infiere el tipo del string literal y no admite interpolarlo.
 * Cada columna nueva se escribía dos veces. Ahora la forma la decide la base.
 *
 * `sales_page` es `stable` y NO `security definer`: las policies de `sales` y
 * `sale_items` siguen aplicando igual que antes.
 */
export async function fetchSales(
  range: DateRange,
  page = 0,
  pageSize = SALES_PAGE_SIZE,
  customerQuery = "",
  paymentMethod = "",
  transferMethod = "",
  item: ItemFilter = NO_ITEM_FILTER,
): Promise<SalesPage> {
  const supabase = createClient();

  const { data, error } = await supabase.rpc("sales_page", {
    p_from: range.from ?? undefined,
    p_to: range.to ?? undefined,
    p_customer: customerQuery.trim() || undefined,
    p_payment_method: paymentMethod || undefined,
    p_transfer_method: transferMethod || undefined,
    p_product_id: item.productId || undefined,
    p_service_id: item.serviceId || undefined,
    p_category_id: item.categoryId || undefined,
    p_limit: pageSize,
    p_offset: page * pageSize,
  });
  if (error) throw error;

  const raw = (data ?? {}) as { total?: number; items?: unknown[] };
  const items: SaleListItem[] = (raw.items ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    return {
      id: r.id as string,
      sale_number: Number(r.sale_number ?? 0),
      created_at: r.created_at as string,
      customer_name: (r.customer_name as string) ?? null,
      payment_method: r.payment_method as string,
      transfer_method: (r.transfer_method as string) ?? null,
      card_method: (r.card_method as string) ?? null,
      status: r.status as string,
      subtotal: Number(r.subtotal ?? 0),
      discount_amount: Number(r.discount_amount ?? 0),
      tax_amount: Number(r.tax_amount ?? 0),
      total: Number(r.total ?? 0),
      item_count: Number(r.item_count ?? 0),
      item_units: Number(r.item_units ?? 0),
      item_total: Number(r.item_total ?? 0),
      credit_amount: 0,
    };
  });

  const credit = creditBySale(items, await fetchSplitCreditParts(items));
  for (const item of items) item.credit_amount = credit.get(item.id) ?? 0;

  return { items, total: Number(raw.total ?? items.length) };
}

/**
 * La venta con ese número, en TODO el historial.
 *
 * Va aparte de `sales_page` a propósito: quien busca "la venta 1234" tiene el
 * recibo en la mano y la quiere encontrar sin importar el período ni los
 * filtros que estén puestos — el historial abre en "Este mes" y una venta de
 * hace tres meses no aparecería nunca. Es una lectura directa de `sales` con
 * su RLS (el mismo alcance que `sales_page`, que es SECURITY INVOKER), así
 * que no necesita migración.
 */
export async function fetchSaleByNumber(saleNumber: number): Promise<SalesPage> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("sales")
    .select(
      "id, sale_number, created_at, payment_method, transfer_method, card_method, status, subtotal, discount_amount, tax_amount, total, customers(full_name), sale_items(count)",
    )
    .eq("sale_number", saleNumber)
    .order("created_at", { ascending: false });
  if (error) throw error;

  const items: SaleListItem[] = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    sale_number: Number(r.sale_number ?? 0),
    created_at: r.created_at as string,
    customer_name: one<{ full_name: string }>(r.customers as never)?.full_name ?? null,
    payment_method: r.payment_method as string,
    transfer_method: (r.transfer_method as string) ?? null,
    card_method: (r.card_method as string) ?? null,
    status: r.status as string,
    subtotal: Number(r.subtotal ?? 0),
    discount_amount: Number(r.discount_amount ?? 0),
    tax_amount: Number(r.tax_amount ?? 0),
    total: Number(r.total ?? 0),
    item_count: Number(one<{ count: number }>(r.sale_items as never)?.count ?? 0),
    item_units: 0,
    item_total: 0,
    credit_amount: 0,
  }));

  const credit = creditBySale(items, await fetchSplitCreditParts(items));
  for (const item of items) item.credit_amount = credit.get(item.id) ?? 0;
  return { items, total: items.length };
}

/**
 * Los tramos fiados de los pagos divididos de una página. `sales_page` solo
 * dice "split"; cuánto de eso quedó debiendo está en `sale_payments`. De a 100
 * ids: la exportación pide páginas de 1.000 y no entran en una URL.
 *
 * Si la lectura falla la lista sale igual, sin resaltar esos splits: es un
 * adorno de la tabla, no un dato del que dependa nada.
 */
async function fetchSplitCreditParts(
  items: readonly SaleListItem[],
): Promise<{ sale_id: string; amount: number }[]> {
  const ids = items.filter((i) => i.payment_method === "split").map((i) => i.id);
  if (ids.length === 0) return [];
  const supabase = createClient();
  const parts: { sale_id: string; amount: number }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase
      .from("sale_payments")
      .select("sale_id, amount")
      .in("sale_id", ids.slice(i, i + 100))
      .eq("payment_method", "credito");
    if (error) return [];
    parts.push(...((data ?? []) as { sale_id: string; amount: number }[]));
  }
  return parts;
}

export async function fetchSaleDetail(saleId: string): Promise<SaleDetail> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("sales")
    .select(DETAIL_SELECT)
    .eq("id", saleId)
    .single();
  if (error) throw error;
  const customer = one<{ full_name: string }>(data.customers);
  const raw = data as Record<string, unknown>;
  const rawItems = (Array.isArray(data.sale_items) ? data.sale_items : []) as Record<string, unknown>[];
  const items: SaleLine[] = rawItems.map((it) => ({
    id: it.id as string,
    product_name: it.product_name as string,
    sku: (it.sku as string) ?? null,
    unit_price: it.unit_price as number,
    quantity: it.quantity as number,
    line_total: it.line_total as number,
    unit_kind: (it.unit_kind as "unit" | "package") ?? "unit",
    units_per_item: (it.units_per_item as number) ?? 1,
    staff_name: one<{ full_name: string }>(it.staff)?.full_name ?? null,
    commission_amount: (it.commission_amount as number) ?? 0,
    commission_settlement_id: (it.commission_settlement_id as string | null) ?? null,
    tax_rate: (it.tax_rate as number | null) ?? null,
  }));
  return {
    id: data.id,
    sale_number: data.sale_number,
    created_at: data.created_at,
    customer_name: customer?.full_name ?? null,
    staff_name: one<{ full_name: string }>(raw.staff)?.full_name ?? null,
    payment_method: data.payment_method,
    transfer_method: (raw.transfer_method as string) ?? null,
    card_method: (raw.card_method as string) ?? null,
    status: data.status,
    subtotal: data.subtotal,
    discount_amount: data.discount_amount,
    tax_rate: data.tax_rate,
    tax_amount: data.tax_amount,
    total: data.total,
    items,
  };
}

// ---- Anulación ----

/** Movimiento de puntos de una venta (`loyalty_points_ledger`). */
export interface SaleLedgerEntry {
  kind: string;
  points: number;
}

/** Premio de cortes canjeado en una venta (`promo_redemptions`). */
export interface SaleRedemption {
  reward: string;
}

/**
 * Lo que ANULAR una venta va a mover, calculado antes de confirmar.
 *
 * Es el espejo de lo que hacen `void_sale` y los triggers de anulación
 * (crédito, puntos, premio de cortes): la pantalla lo avisa, la base lo hace.
 * Si alguna de las dos cambia, este cálculo tiene que seguirla.
 */
export interface SaleVoidImpact {
  /**
   * Efectivo a devolver. Sale del turno de la venta si sigue abierto; si no,
   * del de quien anula (ver `voidSale`).
   */
  cashRefund: number;
  /** Parte pagada con datáfono/transferencia: NO se devuelve sola. */
  otherRefund: number;
  /** Saldo fiado que se cancela (la deuda del cliente baja). */
  creditReleased: number;
  /** Puntos que la venta le dio al cliente y se le quitan. */
  pointsEarned: number;
  /** Puntos que el cliente canjeó en esta venta y se le devuelven. */
  pointsRedeemed: number;
  /** Premios de cortes canjeados en esta venta, que vuelven a quedar disponibles. */
  rewards: string[];
  /** Comisión ya liquidada (y pagada) que la anulación NO devuelve. */
  paidCommission: number;
}

export function saleVoidImpact(
  sale: Pick<SaleDetail, "payment_method" | "total" | "items">,
  /** Filas de `sale_payments` (ver `fetchSaleReceiptExtras`). Solo pesan en un split. */
  payments: { payment_method: string; amount: number }[] = [],
  ledger: SaleLedgerEntry[] = [],
  redemptions: SaleRedemption[] = [],
): SaleVoidImpact {
  // Un pago dividido se reparte por medio; uno simple es todo de su medio.
  // `void_sale` hace la misma cuenta para decidir cuánto efectivo devolver.
  const byMethod = (method: string) =>
    sale.payment_method === "split"
      ? payments.filter((p) => p.payment_method === method).reduce((s, p) => s + p.amount, 0)
      : sale.payment_method === method
        ? sale.total
        : 0;

  const cashRefund = byMethod("efectivo");
  const creditReleased = byMethod("credito");
  const otherRefund = byMethod("tarjeta") + byMethod("transferencia");

  // Los `reverse` ya existentes no cuentan: la venta está completada, así que
  // no debería haberlos, y si los hubiera ya están descontados.
  const pointsEarned = ledger.filter((l) => l.kind === "earn").reduce((s, l) => s + Math.abs(l.points), 0);
  const pointsRedeemed = ledger.filter((l) => l.kind === "redeem").reduce((s, l) => s + Math.abs(l.points), 0);

  const paidCommission = sale.items
    .filter((i) => i.commission_settlement_id)
    .reduce((s, i) => s + i.commission_amount, 0);

  return {
    cashRefund,
    otherRefund,
    creditReleased,
    pointsEarned,
    pointsRedeemed,
    rewards: redemptions.map((r) => r.reward).filter(Boolean),
    paidCommission,
  };
}

/**
 * Puntos y premios atados a una venta, para el aviso de anulación.
 *
 * Va aparte del detalle y NO lo tumba si falla: el aviso es información extra,
 * y quedarse sin poder abrir una venta por una tabla de fidelización sería
 * cambiar lo importante por lo accesorio.
 */
export async function fetchSaleVoidExtras(
  saleId: string,
): Promise<{ ledger: SaleLedgerEntry[]; redemptions: SaleRedemption[] }> {
  const supabase = createClient();
  const [ledger, redemptions] = await Promise.all([
    supabase.from("loyalty_points_ledger").select("kind, points").eq("sale_id", saleId),
    supabase.from("promo_redemptions").select("reward").eq("sale_id", saleId),
  ]);
  return {
    ledger: ledger.error ? [] : ((ledger.data ?? []) as SaleLedgerEntry[]),
    redemptions: redemptions.error ? [] : ((redemptions.data ?? []) as SaleRedemption[]),
  };
}

/** Lo que contesta `void_sale` sobre el efectivo devuelto. */
export interface VoidSaleResult {
  /** Efectivo que la venta tenía que devolver (0 si no fue en efectivo). */
  cashRefund: number;
  /**
   * true = la devolución NO quedó en ninguna caja: el turno de la venta ya
   * cerró, quien anuló (dueño/administrador) no tenía turno abierto, y la base
   * anuló igual sin movimiento de caja. La pantalla tiene que avisarlo.
   */
  cashRefundUnrecorded: boolean;
}

/**
 * Lee la respuesta de `void_sale`. Desde 20261007100100 devuelve jsonb con
 * `cash_refund`/`cash_refund_unrecorded`; la versión anterior devolvía `void`
 * (null), y entonces no hay nada que avisar.
 */
export function parseVoidSaleResult(data: unknown): VoidSaleResult {
  if (!data || typeof data !== "object") {
    return { cashRefund: 0, cashRefundUnrecorded: false };
  }
  const row = data as { cash_refund?: unknown; cash_refund_unrecorded?: unknown };
  const cash = Number(row.cash_refund ?? 0);
  return {
    cashRefund: Number.isFinite(cash) ? cash : 0,
    cashRefundUnrecorded: row.cash_refund_unrecorded === true,
  };
}

/**
 * Anula una venta. El motivo es obligatorio en la pantalla; se manda como
 * `p_reason` y, si la base no conoce esa firma (PGRST202), se reintenta con la
 * de un solo argumento.
 *
 * La devolución en efectivo va al turno de la venta si sigue abierto, si no al
 * de quien anula; si no hay ninguno y anula el dueño, la base anula igual y
 * avisa con `cashRefundUnrecorded`.
 */
export async function voidSale(saleId: string, reason?: string): Promise<VoidSaleResult> {
  const supabase = createClient();
  const motivo = reason?.trim();
  const rpc = supabase.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
  if (motivo) {
    const { data, error } = await rpc.call(supabase, "void_sale", { p_sale_id: saleId, p_reason: motivo });
    if (!error) return parseVoidSaleResult(data);
    if (error.code !== "PGRST202") throw error;
  }
  const { data, error } = await rpc.call(supabase, "void_sale", { p_sale_id: saleId });
  if (error) throw error;
  return parseVoidSaleResult(data);
}

// ---- Comprobante (reimpresión) ----

/**
 * Lo que el recibo necesita y `fetchSaleDetail` no trae: el documento del
 * cliente y el detalle de los medios de pago. Va aparte —y no se le suma al
 * `DETAIL_SELECT`— para no engordar el detalle que abre Ventas en cada fila.
 */
export interface SaleReceiptExtras {
  saleNumber: number;
  customer: { full_name: string; doc_type: string | null; identification: string | null } | null;
  /**
   * `customers.credit_balance` de HOY: lo que el cliente debe en total, no lo
   * que quedó de esta venta (los abonos bajan el saldo, no una venta). null =
   * venta sin cliente.
   */
  customerBalance?: number | null;
  /** Filas de `sale_payments`. Una venta de total 0 no tiene ninguna. */
  payments: {
    payment_method: string;
    amount: number;
    transfer_method: string | null;
    card_method: string | null;
  }[];
  /**
   * `sales.amount_tendered`: efectivo que entregó el cliente. null = no se
   * guardó (venta vieja, no fue en efectivo, o la base todavía no tiene la
   * columna). Lo trae `fetchSaleReceiptAmounts`.
   */
  tendered?: number | null;
  /**
   * `sale_items.discount_amount` por id de línea. null/ausente = la base no
   * tiene la columna todavía. Ventas viejas traen 0 en todas: el recibo decide
   * si sirven (`savedLineDiscounts`).
   */
  lineDiscounts?: Record<string, number> | null;
}

/** Undefined column (Postgres 42703, también así por PostgREST). */
function isMissingColumn(error: { code?: string } | null): boolean {
  return error?.code === "42703";
}

/**
 * Efectivo recibido y descuento por línea de una venta guardada.
 *
 * Tolerante a que la migración 20261006224422 todavía no esté aplicada: sin
 * las columnas devuelve nulls y el recibo se imprime como siempre. Cualquier
 * otro error también degrada a null — el comprobante no se puede caer por un
 * dato accesorio.
 */
export async function fetchSaleReceiptAmounts(
  saleId: string,
): Promise<{ tendered: number | null; lineDiscounts: Record<string, number> | null }> {
  const supabase = createClient();
  // Columnas que `database.types.ts` todavía no conoce (se regenera al aplicar
  // la migración): el resultado se lee como `unknown` y se valida a mano.
  const { data, error } = await supabase
    .from("sales")
    .select("amount_tendered, sale_items(id, discount_amount)")
    .eq("id", saleId)
    .maybeSingle();
  if (error || !data) {
    if (error && !isMissingColumn(error)) console.warn("fetchSaleReceiptAmounts", error.message);
    return { tendered: null, lineDiscounts: null };
  }
  const raw = data as unknown as { amount_tendered?: unknown; sale_items?: unknown };
  const items = (Array.isArray(raw.sale_items) ? raw.sale_items : []) as { id: string; discount_amount?: unknown }[];
  const lineDiscounts: Record<string, number> = {};
  for (const it of items) lineDiscounts[it.id] = Number(it.discount_amount ?? 0) || 0;
  return {
    tendered: raw.amount_tendered == null ? null : Number(raw.amount_tendered),
    lineDiscounts,
  };
}

export async function fetchSaleReceiptExtras(saleId: string): Promise<SaleReceiptExtras> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("sales")
    .select(
      "sale_number, customers(full_name, doc_type, identification, credit_balance), sale_payments(payment_method, amount, transfer_method, card_method, created_at)",
    )
    .eq("id", saleId)
    .single();
  if (error) throw error;
  const raw = data as Record<string, unknown>;
  const customer = one<{
    full_name: string;
    doc_type: string | null;
    identification: string | null;
    credit_balance?: number | null;
  }>(raw.customers);
  const rawPayments = (Array.isArray(raw.sale_payments) ? raw.sale_payments : []) as Record<string, unknown>[];
  const payments = [...rawPayments]
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    .map((p) => ({
      payment_method: p.payment_method as string,
      amount: Number(p.amount ?? 0),
      transfer_method: (p.transfer_method as string | null) ?? null,
      card_method: (p.card_method as string | null) ?? null,
    }));
  return {
    saleNumber: Number(raw.sale_number),
    customer: customer
      ? {
          full_name: customer.full_name,
          doc_type: customer.doc_type ?? null,
          identification: customer.identification ?? null,
        }
      : null,
    customerBalance: customer?.credit_balance == null ? null : Number(customer.credit_balance),
    payments,
  };
}

/** Detalle + extras en paralelo: todo lo que pide `buildReceiptFromSale`. */
export async function fetchSaleForReceipt(
  saleId: string,
): Promise<{ sale: SaleDetail; extras: SaleReceiptExtras }> {
  const [sale, extras, amounts] = await Promise.all([
    fetchSaleDetail(saleId),
    fetchSaleReceiptExtras(saleId),
    fetchSaleReceiptAmounts(saleId),
  ]);
  return { sale, extras: { ...extras, ...amounts } };
}

// ---- Exportación (F11) ----

/** Tamaño de página al exportar: el tope de filas por respuesta de PostgREST. */
const EXPORT_PAGE_SIZE = 1000;

/**
 * TODAS las ventas que cumplen los filtros activos, no solo la página visible:
 * se recorre `sales_page` de a 1.000 hasta cubrir el `total` que informa. Usa
 * el mismo RPC que la tabla, así que exporta exactamente lo que se ve filtrado.
 */
export async function fetchSalesForExport(
  range: DateRange,
  customerQuery = "",
  paymentMethod = "",
  transferMethod = "",
  item: ItemFilter = NO_ITEM_FILTER,
): Promise<SaleListItem[]> {
  const rows: SaleListItem[] = [];
  for (let page = 0; ; page++) {
    const result = await fetchSales(range, page, EXPORT_PAGE_SIZE, customerQuery, paymentMethod, transferMethod, item);
    rows.push(...result.items);
    if (result.items.length < EXPORT_PAGE_SIZE || rows.length >= result.total) return rows;
  }
}

/**
 * Lo que la venta dejó fiado y sigue siendo deuda: una anulada ya no debe nada
 * (su fiado se liberó al anular), así que no se resalta ni se exporta.
 */
export function saleCreditOwed(sale: Pick<SaleListItem, "status" | "credit_amount">): number {
  return sale.status === "completed" ? sale.credit_amount : 0;
}

const SALE_STATUS_LABELS: Record<string, string> = {
  completed: "Completada",
  refunded: "Reembolsada",
  void: "Anulada",
};

/**
 * Columnas de la exportación del historial. `paymentLabel` llega de la página
 * (es la misma etiqueta de la tabla, "Transferencia (Nequi)"); con un ítem
 * filtrado se suman las dos columnas de "cuánto fue de ese ítem", igual que en
 * pantalla, para que nadie sume el total de la venta como si fuera del ítem.
 */
export function salesExportColumns(
  paymentLabel: (sale: SaleListItem) => string,
  itemName?: string,
  showTax = true,
  /** Columna "Fiado": solo si alguna venta exportada quedó debiendo. */
  showCredit = false,
): ExportColumn<SaleListItem>[] {
  const cols: ExportColumn<SaleListItem>[] = [
    { header: "N.º", value: (s) => s.sale_number, width: 8 },
    // Fecha y hora LOCALES, como se ven en pantalla: el ISO en UTC corre la
    // venta de la noche al día siguiente.
    { header: "Fecha", value: (s) => localDateTime(s.created_at), width: 18 },
    { header: "Cliente", value: (s) => s.customer_name ?? "De paso", width: 28 },
    { header: "Estado", value: (s) => SALE_STATUS_LABELS[s.status] ?? s.status, width: 13 },
    { header: "Medio de pago", value: paymentLabel, width: 24 },
    { header: "Artículos", value: (s) => s.item_count, width: 10 },
    { header: "Subtotal", value: (s) => s.subtotal, width: 14, numFmt: MONEY_NUM_FMT },
    { header: "Descuento", value: (s) => s.discount_amount, width: 13, numFmt: MONEY_NUM_FMT },
    ...(showTax
      ? [{ header: "Impuesto", value: (s: SaleListItem) => s.tax_amount, width: 13, numFmt: MONEY_NUM_FMT }]
      : []),
    { header: "Total", value: (s) => s.total, width: 14, numFmt: MONEY_NUM_FMT },
    // Lo que de ese total quedó debiendo el cliente. Una venta anulada ya no
    // debe nada: su fiado se liberó al anular.
    ...(showCredit
      ? [{ header: "Fiado", value: (s: SaleListItem) => saleCreditOwed(s), width: 14, numFmt: MONEY_NUM_FMT }]
      : []),
  ];
  if (itemName) {
    cols.push(
      { header: `Unidades de ${itemName}`, value: (s) => s.item_units, width: 14 },
      { header: `Vendido de ${itemName}`, value: (s) => s.item_total, width: 16, numFmt: MONEY_NUM_FMT },
    );
  }
  return cols;
}

/**
 * Si la exportación lleva la columna "Impuesto": siempre que el negocio cobre
 * IVA y, sin IVA, solo si alguna venta exportada lo cobró de verdad (una venta
 * vieja con IVA no puede perderlo en el archivo).
 */
export function salesTaxColumnVisible(
  includeTax: boolean,
  rows: readonly Pick<SaleListItem, "tax_amount">[],
): boolean {
  return includeTax || rows.some((r) => Number(r.tax_amount) > 0);
}

/** "2026-10-06 19:45" en hora local: ordena bien como texto y Excel lo entiende. */
export function localDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
