import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_SUFFIX, sampleCatalogFor, sampleCatalogLabel } from "../lib/sample-data";
import { parseProductSalePrice } from "../services/inventory.service";
import { servicePayload } from "../services/services.service";

test("tienda carga productos; salón, lavaautos y servicios cargan servicios", () => {
  assert.equal(sampleCatalogFor("tienda", null)?.kind, "products");
  for (const type of ["salon", "lavaautos", "servicios"] as const) {
    const catalog = sampleCatalogFor(type, null);
    assert.equal(catalog?.kind, "services", type);
    assert.equal(catalog?.items.length, 3, type);
  }
});

test("escuela y una cuenta sin tipo no tienen ejemplos", () => {
  assert.equal(sampleCatalogFor("escuela", { school: true }), null);
  assert.equal(sampleCatalogFor(null, null), null);
});

test("un negocio sin servicios pero con inventario carga productos", () => {
  assert.equal(sampleCatalogFor("salon", { services: false, inventory: true })?.kind, "products");
  assert.equal(sampleCatalogFor("salon", { services: false, inventory: false }), null);
});

test("todo ejemplo se reconoce por el nombre, no sale en el sitio y tiene precio válido", () => {
  for (const type of ["tienda", "salon", "lavaautos", "servicios"] as const) {
    const catalog = sampleCatalogFor(type, null)!;
    const names = new Set<string>();
    for (const item of catalog.items) {
      assert.ok(item.name.endsWith(SAMPLE_SUFFIX), item.name);
      assert.equal(item.show_on_site, false);
      assert.equal(item.has_commission, false);
      names.add(item.name);
    }
    assert.equal(names.size, catalog.items.length);
    if (catalog.kind === "products") {
      for (const item of catalog.items) {
        assert.ok(parseProductSalePrice(item.price) > 0);
        assert.ok(Number(item.stock_level) > 0);
        assert.equal(item.sku, "");
      }
    } else {
      for (const item of catalog.items) {
        const payload = servicePayload(item);
        assert.ok(payload.price > 0);
        assert.ok(payload.duration_minutes > 0);
        assert.equal(payload.status, "active");
      }
    }
  }
});

test("la etiqueta del botón nombra cuántos y qué", () => {
  assert.equal(sampleCatalogLabel(sampleCatalogFor("tienda", null)!), "3 productos de ejemplo");
  assert.equal(sampleCatalogLabel(sampleCatalogFor("salon", null)!), "3 servicios de ejemplo");
});
