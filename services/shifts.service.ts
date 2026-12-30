import { createClient } from "@/utils/supabase/client";
import { fetchAllRows } from "@/services/finance.service";
import { creditByGroup, paymentBreakdown, type PaidSaleRow, type PaymentBreakdown } from "@/lib/sale-payments";

// ---- Tipos del dominio de turnos (caja de empleados) ----

/** Turno abierto del empleado con acumulados en vivo (rpc current_shift). */
export interface CurrentShift {
  id: string;
  workspace_id: string;
  membership_id: string;
  opened_at: string;
  opening_cash: number;
  sales_count: number;
  sales_total: number;
  cash_total: number;
  /**
   * Desglose del esperado (desde 20261007110100; opcionales para tolerar la
   * base vieja): efectivo de ventas, abonos de fiado en efectivo y salidas por
   * tipo (`gasto`/`devolucion`/`comision`/`traslado`).
   */
  cash_in?: number;
  cash_abonos?: number;
  movements_by_kind?: Record<string, number>;
  /** Retiros de caja del turno; ya descontados de `expected_cash`. */
  withdrawals_total: number;
  expected_cash: number;
  totals_by_method: Record<string, number>;
}

/** Resumen del arqueo devuelto al cerrar un turno (rpc close_shift). */
export interface ShiftSummary {
  id: string;
  opened_at: string;
  closed_at: string;
  opening_cash: number;
  closing_cash: number;
  expected_cash: number;
  difference: number;
  sales_total: number;
  sales_count: number;
  withdrawals_total: number;
  totals_by_method: Record<string, number>;
  /** Ver `CurrentShift`. */
  cash_in?: number;
  cash_abonos?: number;
  movements_by_kind?: Record<string, number>;
  /**
   * Cómo se pagaron de verdad las ventas del turno (no lo manda `close_shift`:
   * lo agrega el store con `fetchShiftPaymentBreakdown`). null = no se pudo leer.
   */
  payments?: PaymentBreakdown | null;
}

/** Fila del historial de turnos del negocio (tabla shifts). */
export interface Shift {
  id: string;
  worker_id: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  closing_cash: number | null;
  expected_cash: number | null;
  difference: number | null;
  sales_total: number | null;
  sales_count: number | null;
  withdrawals_total: number | null;
  totals_by_method: Record<string, number> | null;
  /** Snapshot del cierre desde 20261007110100; null en turnos anteriores. */
  cash_sales?: number | null;
  cash_abonos?: number | null;
  movements_by_kind?: Record<string, number> | null;
  notes: string | null;
  status: string;
}

const SHIFT_SELECT =
  "id, worker_id, opened_at, closed_at, opening_cash, closing_cash, expected_cash, difference, sales_total, sales_count, withdrawals_total, totals_by_method, cash_sales, cash_abonos, movements_by_kind, notes, status";

/**
 * Nombre de quien abrió el turno (`shifts.worker_id` = su auth uid). Los
 * trabajadores y administradores con cuenta salen de la lista de accesos; el
 * dueño no está en esa lista, así que su caja (`settings.owner_uses_shifts`) se
 * reconoce porque su uid ES el id del negocio.
 */
export function shiftHolderName(
  workerId: string,
  workers: ReadonlyArray<{ id: string; full_name: string | null }>,
  viewer: { id: string; workspaceId: string | null; fullName: string } | null,
): string {
  const member = workers.find((w) => w.id === workerId)?.full_name;
  if (member) return member;
  if (viewer && viewer.id === workerId) return viewer.fullName;
  if (viewer && viewer.workspaceId === workerId) return "Dueño del negocio";
  return "Empleado";
}

/**
 * El servidor exige justificar todo cierre descuadrado. Se marca con un código
 * para que la UI pueda pedir la nota en vez de mostrar el error crudo.
 */
const JUSTIFICATION_REQUIRED = "JUSTIFICACION_REQUERIDA";

export function isJustificationRequired(e: unknown): boolean {
  return e instanceof Error && e.message.includes(JUSTIFICATION_REQUIRED);
}

/** Turno abierto del empleado autenticado, o null si no tiene. */
export async function fetchCurrentShift(): Promise<CurrentShift | null> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("current_shift");
  if (error) throw error;
  return (data as unknown as CurrentShift) ?? null;
}

/** Abre el turno del empleado con la base de caja indicada. */
export async function openShift(openingCash: number): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.rpc("open_shift", { p_opening_cash: openingCash });
  if (error) throw error;
}

/** Qué se hizo con la plata que salió del cajón. */
export type WithdrawalKind = "gasto" | "traslado";

/**
 * Registra un retiro de caja (sangría) contra el turno abierto. Sin esto, el
 * dinero que sale de la caja durante el turno aparecería como faltante.
 *
 * `kind` decide si además se anota como GASTO del negocio. Son dos cosas
 * distintas: el retiro siempre cuadra la caja, pero solo un "gasto" llega al
 * estado de resultados. Mover plata a la caja fuerte es un "traslado" y no es
 * una pérdida — por eso ese es el valor por defecto.
 *
 * El gasto lo inserta el RPC, que es `security definer`: el cajero no tiene
 * permiso directo sobre `expenses` y no hace falta dárselo.
 */
export async function registerWithdrawal(
  amount: number,
  reason: string,
  kind: WithdrawalKind = "traslado",
  categoryId?: string | null,
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.rpc("register_cash_withdrawal", {
    p_amount: amount,
    p_reason: reason,
    p_kind: kind,
    p_category: categoryId ?? undefined,
  });
  if (error) throw error;
}

/**
 * Cierra el turno abierto del empleado (o, con `shiftId`, un turno del negocio
 * cerrado por el dueño) y devuelve el resumen del arqueo.
 */
export async function closeShift(
  closingCash: number,
  notes?: string,
  shiftId?: string,
): Promise<ShiftSummary> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("close_shift", {
    p_closing_cash: closingCash,
    ...(notes ? { p_notes: notes } : {}),
    ...(shiftId ? { p_shift_id: shiftId } : {}),
  });
  if (error) throw error;
  return data as unknown as ShiftSummary;
}

/**
 * Cómo se pagaron las ventas completadas de un turno, por medio REAL.
 *
 * Es una lectura aparte del `close_shift` a propósito: esa función es la que
 * cuadra la caja y no se toca para un desglose de pantalla. Las mismas filas
 * que ella suma (`shift_id` + `completed`), leídas con RLS (quien cierra un
 * turno tiene `pos`, que alcanza para leer ventas y pagos).
 */
export async function fetchShiftPaymentBreakdown(shiftId: string): Promise<PaymentBreakdown> {
  const supabase = createClient();
  const rows = await fetchAllRows((from, to) =>
    supabase
      .from("sales")
      .select("id, total, payment_method, sale_payments(payment_method, amount)")
      .eq("shift_id", shiftId)
      .eq("status", "completed")
      .order("id")
      .range(from, to),
  );
  return paymentBreakdown(rows as unknown as PaidSaleRow[]);
}

/**
 * Cuánto se fió en cada turno, por id de turno (los que no fiaron no salen).
 *
 * `shifts.sales_total` guarda lo VENDIDO, con lo fiado adentro, y
 * `totals_by_method` no reparte los pagos divididos. Para el historial alcanza
 * con leer las ventas que pueden tener fiado (`credito` y `split`) de los
 * turnos listados: son pocas filas aunque el turno haya vendido mucho.
 */
export async function fetchShiftsCredit(shiftIds: readonly string[]): Promise<Record<string, number>> {
  if (shiftIds.length === 0) return {};
  const supabase = createClient();
  const rows = await fetchAllRows((from, to) =>
    supabase
      .from("sales")
      .select("id, shift_id, total, payment_method, sale_payments(payment_method, amount)")
      .in("shift_id", [...shiftIds])
      .in("payment_method", ["credito", "split"])
      .eq("status", "completed")
      .order("id")
      .range(from, to),
  );
  return creditByGroup(
    rows as unknown as (PaidSaleRow & { shift_id: string | null })[],
    (sale) => sale.shift_id,
  );
}

/** Historial de turnos del negocio (RLS limita al tenant). */
export async function fetchShifts(): Promise<Shift[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("shifts")
    .select(SHIFT_SELECT)
    .order("opened_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as unknown as Shift[];
}
