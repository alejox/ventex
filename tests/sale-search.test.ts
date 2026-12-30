import test from "node:test";
import assert from "node:assert/strict";
import { creditStanding, parseSaleNumberQuery } from "../lib/sale-search";
import { filterCommands, type PaletteCommand } from "../components/ui/CommandPalette";

test("un número solo es el N.º de la venta", () => {
  assert.equal(parseSaleNumberQuery("1234"), 1234);
  assert.equal(parseSaleNumberQuery("  7 "), 7);
});

test("acepta lo que la gente le antepone al número", () => {
  for (const text of ["#1234", "# 1234", "venta 1234", "Venta #1234", "factura 1234", "Factura N.º 1234", "n 1234", "No. 1234", "nro 1234", "N° 1234", "número 1234", "num 1234", "recibo #1234"]) {
    assert.equal(parseSaleNumberQuery(text), 1234, text);
  }
});

test("un nombre no es un número, aunque tenga dígitos", () => {
  for (const text of ["", "  ", "Marta", "Marta 2", "3M", "12a", "1.234", "12 34", "-5", "0", "#", "venta", "nora 12", "1234567890"]) {
    assert.equal(parseSaleNumberQuery(text), null, `"${text}"`);
  }
});

test("creditStanding: paga si hoy no debe; debe si tiene saldo; desconocido sin cliente", () => {
  assert.equal(creditStanding(0), "settled");
  assert.equal(creditStanding(0.001), "settled");
  assert.equal(creditStanding(15000), "owes");
  assert.equal(creditStanding(null), "unknown");
  assert.equal(creditStanding(undefined), "unknown");
  assert.equal(creditStanding(Number.NaN), "unknown");
});

const COMMANDS: PaletteCommand[] = [
  { id: "pos", label: "Punto de venta", href: "/dashboard/pos", group: "Ventas" },
  { id: "sales", label: "Historial de ventas", href: "/dashboard/sales", group: "Ventas" },
  { id: "inventory", label: "Productos y servicios", href: "/dashboard/inventory", group: null },
];

test("la paleta ofrece abrir la venta cuando se escribe su número", () => {
  const results = filterCommands(COMMANDS, "#128");
  assert.equal(results[0].label, "Abrir la venta N.º 128");
  assert.equal(results[0].href, "/dashboard/sales?venta=128");
  assert.equal(filterCommands(COMMANDS, "128")[0].href, "/dashboard/sales?venta=128");
});

test("sin el historial de Ventas en el menú, la paleta no ofrece el atajo", () => {
  const sinVentas = COMMANDS.filter((c) => c.id !== "sales");
  assert.deepEqual(filterCommands(sinVentas, "128"), []);
});

test("escribir un nombre de sección sigue funcionando como antes", () => {
  assert.deepEqual(
    filterCommands(COMMANDS, "venta").map((c) => c.id),
    ["pos", "sales"],
  );
});
