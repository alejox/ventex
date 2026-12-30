/**
 * Sacar un producto del catálogo: qué se puede hacer con él y qué se le dice a
 * quien lo está sacando. Puro (sin red ni React): `tests/product-removal.test.ts`.
 *
 * La regla del negocio, en una línea: **lo que tiene historial se archiva; lo
 * que nunca se usó se puede eliminar.** Un producto vendido sigue vivo en los
 * comprobantes, las comisiones, el kardex y los reportes; borrarlo deja esas
 * líneas sin producto. Uno creado por error no le debe nada a nadie.
 */

/** Lo que devuelve `delete_product` (ver `services/inventory.service.ts`). */
export interface ProductUsageCounts {
  can_delete: boolean;
  sales: number;
  purchases: number;
  orders: number;
  recipes: number;
  batches: number;
  movements: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Por qué no se puede eliminar, en frases que nombran SOLO lo que existe.
 *
 * `canDelete` sale de la base (`can_delete`), no de sumar las líneas de acá:
 * si mañana la función cuenta algo más, la pantalla no puede quedar ofreciendo
 * un borrado que la base va a rechazar.
 */
export function productRemovalInfo(usage: ProductUsageCounts): { canDelete: boolean; lines: string[] } {
  const lines: string[] = [];
  if (usage.sales > 0) lines.push(`${plural(usage.sales, "venta lo incluye", "ventas lo incluyen")}.`);
  if (usage.purchases > 0) {
    lines.push(`${plural(usage.purchases, "compra o factura lo incluye", "compras o facturas lo incluyen")}.`);
  }
  if (usage.orders > 0) {
    lines.push(`${plural(usage.orders, "pedido a proveedor lo incluye", "pedidos a proveedor lo incluyen")}.`);
  }
  if (usage.recipes > 0) lines.push(`Es insumo de ${plural(usage.recipes, "receta", "recetas")}.`);
  if (usage.batches > 0) {
    lines.push(`${plural(usage.batches, "lote de producción lo usa", "lotes de producción lo usan")}.`);
  }
  // Red de seguridad: kardex de una venta o compra que ya no está. Solo se
  // nombra si es lo ÚNICO que hay; si no, repite lo que ya dicen las de arriba.
  if (lines.length === 0 && usage.movements > 0) {
    lines.push(
      `${plural(usage.movements, "movimiento de inventario", "movimientos de inventario")} de ventas o compras.`,
    );
  }
  return { canDelete: usage.can_delete, lines };
}

/**
 * Las unidades que un producto tiene cargadas y que archivarlo deja "colgadas".
 *
 * Cero si no lleva inventario (no hay conteo que limpiar) o si ya está en cero.
 * El negativo también cuenta: un sobrevendido archivado queda debiendo unidades
 * que nadie va a reponer.
 */
export function stockToClear(product: {
  stock_level?: number | null;
  tracks_stock?: boolean | null;
}): number {
  if (product.tracks_stock === false) return 0;
  return Number(product.stock_level) || 0;
}

/** Nota del ajuste que deja el stock en cero al archivar. Se lee en Movimientos. */
export const ARCHIVE_STOCK_NOTE = "Stock en 0 al archivar el producto";

/**
 * Código de barras repetido al guardar un producto.
 *
 * El índice `products_barcode_per_tenant` también cuenta los archivados, y ese
 * es el caso que confunde: el producto "no existe" en el catálogo que se ve,
 * pero su código sigue ocupado.
 */
export function isBarcodeTaken(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === "23505" && typeof message === "string" && message.includes("products_barcode_per_tenant");
}

export const BARCODE_TAKEN_MESSAGE =
  "Ya tienes un producto con ese código de barras. Si no lo ves en la lista, está archivado: búscalo en Inventario con el filtro “Archivados” y actívalo, o elimínalo si fue un error.";
