import { createClient } from "@/utils/supabase/client";
import type { StockUnitMode } from "@/lib/stock";
import { legacyWithdrawalNotes, type WithdrawalReason } from "@/lib/stock-withdrawal";

export interface InventoryMovement {
  id: string;
  product_id: string;
  type: "in" | "out" | "adjust";
  quantity: number;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  /**
   * Motivo de una salida manual (`inventory_movements.reason`). Ausente si la
   * base todavía no tiene la columna: ahí el motivo va como prefijo de la nota
   * y lo lee `movementReason`.
   */
  reason?: string | null;
  created_at: string;
  /** Persona que hizo el movimiento (null en los históricos). */
  created_by: string | null;
  products?: { name: string; sku: string } | null;
  /** Nombre del responsable. Llega null si la RLS de profiles no deja verlo. */
  author?: { full_name: string | null } | null;
}

export interface ManualMovementInput {
  product_id: string;
  type: "in" | "out" | "adjust";
  quantity: number;
  /**
   * En qué está expresada `quantity`. Por omisión, cajas: es lo que el RPC hacía
   * cuando no existía la opción, así que omitirlo no cambia nada de lo anterior.
   */
  unit_mode?: StockUnitMode;
  notes?: string;
  /** Solo en salidas: por qué salió (uso personal, dañado…). */
  reason?: WithdrawalReason;
}

/**
 * El responsable se resuelve con un embed sobre `profiles` (por eso `created_by`
 * referencia a profiles y no a auth.users). La RLS de profiles decide qué
 * nombres se ven: el dueño ve los de su equipo, un empleado solo el suyo, y el
 * resto vuelve en null.
 */
const MOVEMENT_BASE_COLUMNS =
  "id, product_id, type, quantity, reference_type, reference_id, notes, created_at, created_by";
const MOVEMENT_EMBEDS = "products(name, sku), author:profiles!created_by(full_name)";

/** `reason` no existe antes de la migración `20261231110000` (42703 / PGRST204). */
function isMissingReasonColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || error.code === "PGRST204" || /\breason\b.*does not exist/i.test(error.message ?? "");
}

export async function fetchMovements(productId?: string): Promise<InventoryMovement[]> {
  const supabase = createClient();
  const run = (columns: string) => {
    let query = supabase
      .from("inventory_movements")
      .select(`${columns}, ${MOVEMENT_EMBEDS}`)
      .order("created_at", { ascending: false });
    if (productId) query = query.eq("product_id", productId);
    return query;
  };

  const withReason = await run(`${MOVEMENT_BASE_COLUMNS}, reason`);
  if (!withReason.error) return (withReason.data ?? []) as unknown as InventoryMovement[];
  if (!isMissingReasonColumn(withReason.error)) throw withReason.error;
  // Base sin la columna: la lista sale igual, y el motivo se lee de la nota.
  const { data, error } = await run(MOVEMENT_BASE_COLUMNS);
  if (error) throw error;
  return (data ?? []) as unknown as InventoryMovement[];
}

/**
 * Todas las salidas manuales del negocio, para sumar "cuánto se fue por uso
 * personal". Va aparte de `fetchMovements` porque esa lista trae solo lo más
 * reciente (el tope de filas de la API) y una suma sobre una lista cortada
 * miente. Pagina de a 1.000 hasta el final.
 */
export async function fetchManualWithdrawals(): Promise<InventoryMovement[]> {
  const supabase = createClient();
  const PAGE = 1000;
  const run = async (columns: string) => {
    const rows: InventoryMovement[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("inventory_movements")
        .select(`${columns}, ${MOVEMENT_EMBEDS}`)
        .eq("type", "out")
        .eq("reference_type", "manual")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) return { rows: null, error };
      rows.push(...((data ?? []) as unknown as InventoryMovement[]));
      if ((data ?? []).length < PAGE) return { rows, error: null };
    }
  };
  const withReason = await run(`${MOVEMENT_BASE_COLUMNS}, reason`);
  if (withReason.rows) return withReason.rows;
  if (!isMissingReasonColumn(withReason.error)) throw withReason.error;
  const plain = await run(MOVEMENT_BASE_COLUMNS);
  if (!plain.rows) throw plain.error;
  return plain.rows;
}

/**
 * Ajuste manual de stock.
 *
 * Una sola llamada al RPC `register_manual_movement`, que escribe el movimiento
 * y el conteo dentro de la misma transacción. Antes eran dos llamadas sueltas
 * desde el cliente: si la segunda fallaba quedaba un movimiento registrado que
 * no correspondía a ningún cambio real de inventario.
 *
 * El RPC también es donde vive el permiso `inventory_stock`: es SECURITY
 * DEFINER, así que la RLS no lo cubre.
 *
 * `unit_mode` decide si la cantidad son unidades sueltas o cajas. La conversión
 * la hace la base, no el cliente: mandar las unidades ya multiplicadas dejaría
 * el número de cajas fuera del libro y obligaría a que cada pantalla repitiera
 * la misma cuenta.
 */
export async function createManualMovement(input: ManualMovementInput): Promise<void> {
  const supabase = createClient();
  let notes = input.notes;
  // Salida con motivo: `register_stock_withdrawal` hace la misma salida y deja
  // el motivo en su columna. Si la base todavía no la tiene (PGRST202), la
  // salida se registra igual por el camino de siempre con el motivo adelante
  // de la nota — nunca se pierde un movimiento por una migración pendiente.
  if (input.type === "out" && input.reason) {
    const { error } = await supabase.rpc("register_stock_withdrawal", {
      p_product_id: input.product_id,
      p_quantity: input.quantity,
      p_reason: input.reason,
      p_notes: input.notes || undefined,
      p_unit_mode: input.unit_mode ?? "package",
    });
    if (!error) return;
    if (error.code !== "PGRST202") throw error;
    notes = legacyWithdrawalNotes(input.reason, input.notes);
  }
  const { error } = await supabase.rpc("register_manual_movement", {
    p_product_id: input.product_id,
    p_type: input.type,
    p_quantity: input.quantity,
    p_notes: notes || undefined,
    p_unit_mode: input.unit_mode ?? "package",
  });
  if (error) throw error;
}
