import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARCHIVE_STOCK_NOTE,
  BARCODE_TAKEN_MESSAGE,
  isBarcodeTaken,
  productRemovalInfo,
  stockToClear,
  type ProductUsageCounts,
} from "../lib/product-removal";
import { calculateInventoryValue, isActiveProduct } from "../services/inventory.service";
import { needsRestock } from "../lib/stock";
import { toMessage } from "../lib/errors";

const usage = (over: Partial<ProductUsageCounts> = {}): ProductUsageCounts => ({
  can_delete: true,
  sales: 0,
  purchases: 0,
  orders: 0,
  recipes: 0,
  batches: 0,
  movements: 0,
  ...over,
});

test("un producto sin historial se puede eliminar y no lista nada", () => {
  assert.deepEqual(productRemovalInfo(usage()), { canDelete: true, lines: [] });
});

test("con historial no se elimina y nombra solo lo que existe, en singular o plural", () => {
  const info = productRemovalInfo(usage({ can_delete: false, sales: 1, purchases: 3, recipes: 2 }));
  assert.equal(info.canDelete, false);
  assert.deepEqual(info.lines, [
    "1 venta lo incluye.",
    "3 compras o facturas lo incluyen.",
    "Es insumo de 2 recetas.",
  ]);
});

test("pedidos y lotes también cuentan como historial", () => {
  const info = productRemovalInfo(usage({ can_delete: false, orders: 1, batches: 4 }));
  assert.deepEqual(info.lines, ["1 pedido a proveedor lo incluye.", "4 lotes de producción lo usan."]);
});

test("los movimientos solo se nombran cuando son lo único que queda", () => {
  const solo = productRemovalInfo(usage({ can_delete: false, movements: 2 }));
  assert.deepEqual(solo.lines, ["2 movimientos de inventario de ventas o compras."]);
  const conVentas = productRemovalInfo(usage({ can_delete: false, sales: 5, movements: 5 }));
  assert.deepEqual(conVentas.lines, ["5 ventas lo incluyen."]);
});

test("canDelete lo decide la base, no la suma de las líneas", () => {
  // La función podría contar algo que esta pantalla todavía no conoce.
  assert.equal(productRemovalInfo(usage({ can_delete: false })).canDelete, false);
});

test("stockToClear: lo cargado, incluido el negativo; nada si no lleva inventario", () => {
  assert.equal(stockToClear({ stock_level: 12, tracks_stock: true }), 12);
  assert.equal(stockToClear({ stock_level: -3 }), -3);
  assert.equal(stockToClear({ stock_level: 0 }), 0);
  assert.equal(stockToClear({ stock_level: 9.833 }), 9.833);
  assert.equal(stockToClear({ stock_level: 12, tracks_stock: false }), 0);
  assert.equal(stockToClear({ stock_level: null }), 0);
});

test("la nota del ajuste dice por qué bajó el stock", () => {
  assert.match(ARCHIVE_STOCK_NOTE, /archivar/);
});

test("isActiveProduct: activo es solo 'active'; sin el campo, activo", () => {
  assert.equal(isActiveProduct({ status: "active" }), true);
  assert.equal(isActiveProduct({ status: "inactive" }), false);
  assert.equal(isActiveProduct({ status: null }), false);
  assert.equal(isActiveProduct({ status: "borrador" }), false);
  assert.equal(isActiveProduct({}), true);
});

test("un producto archivado no pide reposición", () => {
  const low = { stock_level: 1, minimum_stock: 5, unit: "Unidad", tracks_stock: true };
  assert.equal(needsRestock({ ...low, status: "active" }), true);
  assert.equal(needsRestock({ ...low, status: "inactive" }), false);
  // Las consultas que no traen `status` siguen como antes.
  assert.equal(needsRestock(low), true);
});

test("el valor del inventario no cuenta lo archivado", () => {
  const base = { unit: "Unidad", purchase_price: 1000, units_per_package: 1, stock_level: 10, tracks_stock: true };
  assert.equal(
    calculateInventoryValue([
      { ...base, status: "active" },
      { ...base, status: "inactive" },
    ]),
    10000,
  );
});

test("código de barras repetido: mensaje que explica el archivado", () => {
  const dup = {
    code: "23505",
    message: 'duplicate key value violates unique constraint "products_barcode_per_tenant"',
  };
  assert.equal(isBarcodeTaken(dup), true);
  assert.equal(toMessage(dup), BARCODE_TAKEN_MESSAGE);
  assert.match(BARCODE_TAKEN_MESSAGE, /archivado/);
  // Otro índice único no es el código de barras.
  assert.equal(isBarcodeTaken({ code: "23505", message: 'unique constraint "categories_name"' }), false);
  assert.equal(isBarcodeTaken({ code: "42501", message: "products_barcode_per_tenant" }), false);
  assert.equal(isBarcodeTaken(null), false);
});

// El POS y Pedidos filtran en la CONSULTA. Si alguien quita el filtro, lo
// archivado vuelve a caja sin que ningún otro test se entere: fue el bug.
const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

test("el catálogo del POS solo trae productos activos", () => {
  const src = source("services/pos.service.ts");
  const start = src.indexOf("export async function fetchCatalog");
  const productsQuery = src.slice(start, src.indexOf('.from("services")', start));
  assert.match(productsQuery, /\.from\("products"\)/);
  assert.match(productsQuery, /\.eq\("status", "active"\)/);
});

test("Pedidos (reposición) solo trae productos activos", () => {
  const src = source("app/dashboard/pedidos/page.tsx");
  const start = src.indexOf('.from("products")');
  assert.match(src.slice(start, src.indexOf('.from("categories")', start)), /\.eq\("status", "active"\)/);
});

test("delete_product: historial revisado en la base y permisos cerrados", () => {
  const sql = source("supabase/migrations/20261230120000_delete_unused_product.sql");
  for (const table of [
    "sale_items",
    "sale_item_consumptions",
    "invoice_items",
    "purchase_order_items",
    "recipe_items",
    "production_batches",
    "production_batch_items",
    "inventory_movements",
  ]) {
    assert.match(sql, new RegExp(`public\\.${table}\\b`), `falta revisar ${table}`);
  }
  assert.match(sql, /get_effective_user_id\(\)/);
  assert.match(sql, /worker_can\('inventory_edit'\)/);
  assert.match(sql, /revoke execute on function public\.delete_product\(uuid, boolean\) from public, anon/);
});
