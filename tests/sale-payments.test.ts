import test from "node:test";
import assert from "node:assert/strict";
import { creditByGroup, creditBySale, paymentBreakdown, salePaymentParts } from "../lib/sale-payments";
import { saleCreditOwed, salesExportColumns, type SaleListItem } from "../services/sales.service";
import { shiftCloseReport, shiftSalesRows } from "../lib/pos-shift-close";
import { todaySalesOf } from "../services/finance.service";

const fmt = (n: number | null | undefined) => `$${Math.round(n ?? 0)}`;

// El día de ejemplo: $290 vendidos, de los que $120 quedaron fiados.
const efectivo = { total: 100, payment_method: "efectivo", sale_payments: [{ payment_method: "efectivo", amount: 100 }] };
const fiado = { total: 50, payment_method: "credito", sale_payments: [{ payment_method: "credito", amount: 50 }] };
const mixta = {
  total: 80,
  payment_method: "split",
  sale_payments: [
    { payment_method: "efectivo", amount: 30 },
    { payment_method: "credito", amount: 50 },
  ],
};
const fiadoViejo = { total: 20, payment_method: "credito", sale_payments: [] };
const tarjetaVieja = { total: 40, payment_method: "tarjeta", sale_payments: null };
const premio = { total: 0, payment_method: "efectivo", sale_payments: [] };
const dia = [efectivo, fiado, mixta, fiadoViejo, tarjetaVieja, premio];

test("Un pago dividido reparte cada tramo en su medio real, nunca en 'split'", () => {
  assert.deepEqual(salePaymentParts(mixta), { efectivo: 30, credito: 50 });
});

test("Una venta sin filas de pago cuenta entera en su método; la de total 0, en ninguno", () => {
  assert.deepEqual(salePaymentParts(fiadoViejo), { credito: 20 });
  assert.deepEqual(salePaymentParts(tarjetaVieja), { tarjeta: 40 });
  assert.deepEqual(salePaymentParts(premio), {});
});

test("Lo fiado se separa de lo cobrado, y juntos dan lo vendido", () => {
  const b = paymentBreakdown(dia);
  assert.deepEqual(b.byMethod, { efectivo: 130, tarjeta: 40, credito: 120 });
  assert.equal(b.collected, 170);
  assert.equal(b.credit, 120);
  assert.equal(b.collected + b.credit, 290);
  assert.deepEqual(Object.keys(b.byMethod), ["efectivo", "tarjeta", "credito"], "lo fiado va al final");
});

test("Sin ventas no hay nada que repartir", () => {
  assert.deepEqual(paymentBreakdown([]), { byMethod: {}, collected: 0, credit: 0 });
});

test("Centavos: la suma no pierde ni inventa un centavo", () => {
  const b = paymentBreakdown([
    ...Array.from({ length: 30 }, () => ({ total: 0.1, payment_method: "efectivo" })),
    ...Array.from({ length: 30 }, () => ({ total: 0.2, payment_method: "credito" })),
  ]);
  assert.equal(b.collected, 3);
  assert.equal(b.credit, 6);
});

// --- Panel: "Ventas de hoy" --------------------------------------------------

test("Panel: la venta fiada sigue contando como venta, pero no como cobrado", () => {
  const hoy = todaySalesOf(dia);
  assert.equal(hoy.count, 6, "las fiadas son ventas");
  assert.equal(hoy.ticketCount, 5, "el premio de total 0 no es ticket");
  assert.equal(hoy.revenue, 290);
  assert.equal(hoy.collected, 170);
  assert.equal(hoy.credit, 120);
});

test("Panel: sin fiado, cobrado = vendido", () => {
  const hoy = todaySalesOf([efectivo, tarjetaVieja]);
  assert.equal(hoy.credit, 0);
  assert.equal(hoy.collected, hoy.revenue);
});

// --- Cierre de turno ----------------------------------------------------------

/** Lo que guarda `close_shift`: total de cada venta en su `payment_method`. */
const crudo = { efectivo: 100, credito: 70, split: 80, tarjeta: 40 };

test("Cierre: con el detalle real, el split desaparece y lo fiado va aparte", () => {
  const rows = shiftSalesRows({ salesCount: 6, salesTotal: 290, byMethod: crudo, payments: paymentBreakdown(dia) }, fmt);
  assert.deepEqual(rows, [
    { label: "Ventas del turno", value: "6 · $290" },
    { label: "Efectivo", value: "$130" },
    { label: "Datáfono", value: "$40" },
    { label: "Cobrado en el turno", value: "$170", strong: true },
    { label: "Fiado (no entra a caja)", value: "$120" },
  ]);
});

test("Cierre: sin fiado no hace falta la fila de 'Cobrado' (es igual al total)", () => {
  const rows = shiftSalesRows(
    { salesCount: 2, salesTotal: 140, byMethod: { efectivo: 100, tarjeta: 40 }, payments: paymentBreakdown([efectivo, tarjetaVieja]) },
    fmt,
  );
  assert.deepEqual(rows.map((r) => r.label), ["Ventas del turno", "Efectivo", "Datáfono"]);
});

test("Cierre: si el detalle no cuadra con el total del servidor, se muestran las filas crudas", () => {
  // Entró una venta entre el cierre y la lectura, o la lectura vino incompleta:
  // un desglose que no suma el total confunde más de lo que aclara.
  const rows = shiftSalesRows({ salesCount: 6, salesTotal: 999, byMethod: crudo, payments: paymentBreakdown(dia) }, fmt);
  assert.deepEqual(rows.map((r) => r.label), ["Ventas del turno", "Efectivo", "Crédito / Fiado", "Pago dividido", "Datáfono"]);
});

test("Cierre: sin detalle (no se pudo leer) queda como antes, con 'split' traducido", () => {
  const rows = shiftSalesRows({ salesCount: 6, salesTotal: 290, byMethod: crudo, payments: null }, fmt);
  assert.ok(rows.some((r) => r.label === "Pago dividido"));
  assert.ok(!rows.some((r) => r.label === "split"));
});

test("Cierre impreso: usa el mismo desglose que la pantalla", () => {
  const report = shiftCloseReport(
    {
      openedAt: "2026-10-06T13:00:00Z",
      closedAt: "2026-10-06T22:00:00Z",
      openingCash: 0,
      closingCash: 130,
      expectedCash: 130,
      difference: 0,
      salesCount: 6,
      salesTotal: 290,
      withdrawals: 0,
      byMethod: crudo,
      payments: paymentBreakdown(dia),
    },
    fmt,
  );
  const ventas = report.sections.find((s) => s.title === "Ventas")!;
  assert.ok(ventas.rows.some((r) => r.label === "Fiado (no entra a caja)" && r.value === "$120"));
  assert.ok(!ventas.rows.some((r) => r.label === "Pago dividido"));
});

// --- Historial de Ventas: resaltar lo fiado -----------------------------------

const lista = [
  { id: "a", total: 100, payment_method: "efectivo" },
  { id: "b", total: 50, payment_method: "credito" },
  { id: "c", total: 80, payment_method: "split" },
  { id: "d", total: 60, payment_method: "split" },
];

test("Ventas: fiada entera debe su total; el pago dividido, solo su tramo fiado", () => {
  const credit = creditBySale(lista, [{ sale_id: "c", amount: 50 }]);
  assert.deepEqual([...credit], [["b", 50], ["c", 50]]);
  assert.equal(credit.has("a"), false, "la de efectivo no debe nada");
  assert.equal(credit.has("d"), false, "un split sin tramo fiado tampoco");
});

test("Ventas: un tramo fiado de una venta que no es split no se cuenta dos veces", () => {
  // `sale_payments` de una venta `credito` trae su propia fila: el total ya la cubre.
  const credit = creditBySale(lista, [{ sale_id: "b", amount: 50 }, { sale_id: "zzz", amount: 9 }]);
  assert.deepEqual([...credit], [["b", 50]]);
});

test("Ventas: una fiada anulada no se resalta (ya no debe nada)", () => {
  assert.equal(saleCreditOwed({ status: "completed", credit_amount: 50 }), 50);
  assert.equal(saleCreditOwed({ status: "void", credit_amount: 50 }), 0);
});

test("Ventas: la exportación lleva la columna Fiado solo si se pide", () => {
  const sale = { status: "completed", credit_amount: 50, total: 80 } as SaleListItem;
  assert.ok(!salesExportColumns(() => "x").some((c) => c.header === "Fiado"));
  const fiado = salesExportColumns(() => "x", undefined, true, true).find((c) => c.header === "Fiado")!;
  assert.equal(fiado.value(sale), 50);
  assert.equal(fiado.value({ ...sale, status: "void" }), 0);
});

// --- Historial de turnos: cuánto se fió en cada uno ---------------------------

test("Turnos: lo fiado se agrupa por turno, con los pagos divididos repartidos", () => {
  const ventas = [
    { ...efectivo, shift_id: "t1" },
    { ...fiado, shift_id: "t1" },
    { ...mixta, shift_id: "t1" },
    { ...fiadoViejo, shift_id: "t2" },
    { ...tarjetaVieja, shift_id: "t3" },
    { ...fiado, shift_id: null },
  ];
  assert.deepEqual(creditByGroup(ventas, (v) => v.shift_id), { t1: 100, t2: 20 });
});
