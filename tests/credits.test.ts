import test from "node:test";
import assert from "node:assert/strict";
import {
  creditStatusOf,
  creditLabelOf,
  creditAvailable,
  creditSummary,
  paymentAmountOf,
  creditAlertText,
  CREDIT_ALERT_DEFAULT,
  pendingCreditSales,
  renderStatementMessage,
  STATEMENT_MAX_LINES,
} from "../lib/credits";

test("1. Sin deuda no hay nada que cobrar", () => {
  assert.equal(creditStatusOf(0, null), "al_dia");
  assert.equal(creditStatusOf(0, 200000), "al_dia");
  // Un saldo negativo es plata a favor del cliente, no una deuda.
  assert.equal(creditStatusOf(-5000, 200000), "al_dia");
});

test("2. Deber sin cupo configurado es deber, y nada más", () => {
  // `credit_limit` null significa "no le puse tope", no "tope cero". Tratarlo
  // como excedido bloquearía a todo cliente al que nunca se le configuró uno.
  assert.equal(creditStatusOf(120000, null), "debe");
  assert.equal(creditStatusOf(9999999, null), "debe");
});

test("3. Cerca del cupo avisa ANTES de que el POS rechace la venta", () => {
  // El cajero se entera hoy cuando `create_sale` le tira el error en la cara,
  // con el cliente enfrente. El aviso vale antes.
  assert.equal(creditStatusOf(150000, 200000), "debe"); // 75%: todavía no
  assert.equal(creditStatusOf(160000, 200000), "cerca_del_cupo"); // 80%: sí
  assert.equal(creditStatusOf(199999, 200000), "cerca_del_cupo");
  assert.equal(creditStatusOf(100000, 200000), "debe"); // 50%
});

test("4. Alcanzar el cupo ya es no poder fiar más", () => {
  // create_sale rechaza cuando (saldo + total) > cupo. Con el cupo justo
  // clavado, cualquier venta nueva rebota: eso NO es "cerca", es lleno.
  assert.equal(creditStatusOf(200000, 200000), "excedido");
  assert.equal(creditStatusOf(240000, 200000), "excedido");
});

test("5. Cuánto más se le puede fiar", () => {
  assert.equal(creditAvailable(120000, 200000), 80000);
  assert.equal(creditAvailable(240000, 200000), 0);
  // Sin cupo configurado no hay número que devolver: null es "sin tope", que
  // no es lo mismo que 0 ni que Infinity.
  assert.equal(creditAvailable(120000, null), null);
});

test("6. La etiqueta dice el número, no solo el estado", () => {
  assert.equal(creditLabelOf(0, null), "Al día");
  assert.equal(creditLabelOf(120000, null), "Debe $\u00a0120.000");
  assert.equal(creditLabelOf(240000, 200000), "Excedido $\u00a040.000 sobre el cupo");
});

test("7. El resumen de la cabecera sale de las mismas filas que la tabla", () => {
  // Un total calculado aparte del listado es un total que se puede contradecir
  // con él. Misma fuente, una sola pasada.
  const rows = [
    { credit_balance: 120000, credit_limit: 200000 },
    { credit_balance: 95000, credit_limit: null },
    { credit_balance: 0, credit_limit: 50000 },
    { credit_balance: 240000, credit_limit: 200000 },
  ];
  assert.deepEqual(creditSummary(rows), {
    totalPorCobrar: 455000,
    deudores: 3,
    excedidos: 1,
  });
});

test("8. El resumen de una cartera vacía es cero, no NaN", () => {
  assert.deepEqual(creditSummary([]), { totalPorCobrar: 0, deudores: 0, excedidos: 0 });
});

test("9. Un abono no puede superar la deuda", () => {
  // Cobrar $200.000 sobre una deuda de $120.000 es un error de tipeo, y el RPC
  // lo rechaza. Dejarlo pasar y recortarlo en silencio con greatest(...,0)
  // registra un abono que no coincide con la plata que bajó del saldo.
  assert.equal(paymentAmountOf("120000", 120000), 120000);
  assert.equal(paymentAmountOf("50000", 120000), 50000);
  assert.equal(paymentAmountOf("200000", 120000), null);
});

test("10. Un abono tiene que ser un monto de verdad", () => {
  assert.equal(paymentAmountOf("", 120000), null);
  assert.equal(paymentAmountOf("0", 120000), null);
  assert.equal(paymentAmountOf("-5000", 120000), null);
  assert.equal(paymentAmountOf("abc", 120000), null);
  // La coma es el separador decimal de quien cobra acá.
  assert.equal(paymentAmountOf("1500,50", 120000), 1500.5);
  // Los centavos se cortan donde los corta la base.
  assert.equal(paymentAmountOf("1500.555", 120000), 1500.56);
});

// ---------------------------------------------------------------------------
// Aviso interno ("no fiar")
// ---------------------------------------------------------------------------

test("10. El aviso vacío cae al texto por defecto, y el escrito manda", () => {
  assert.equal(creditAlertText(null), CREDIT_ALERT_DEFAULT);
  assert.equal(creditAlertText(""), CREDIT_ALERT_DEFAULT);
  assert.equal(creditAlertText("   "), CREDIT_ALERT_DEFAULT);
  assert.equal(creditAlertText("Debe desde marzo"), "Debe desde marzo");
  // Se recorta: el espacio de más se cuela al tipear y descuadra el chip.
  assert.equal(creditAlertText("  Solo de contado  "), "Solo de contado");
});

// ---------------------------------------------------------------------------
// Estado de cuenta por WhatsApp
// ---------------------------------------------------------------------------

const fechaFija = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);

const cuentaBase = {
  cliente: "Juan",
  negocio: "La Tienda",
  sales: [
    { sale_number: 12, created_at: "2026-08-20T15:00:00Z", credit_amount: 80000 },
    { sale_number: 15, created_at: "2026-08-25T15:00:00Z", credit_amount: 70000 },
  ],
  formatDate: fechaFija,
};

test("11. El estado de cuenta dice quién, cuánto y QUÉ debe", () => {
  // Fió 80.000 (#12) y 70.000 (#15) y abonó 20.000: debe 130.000. Los abonos
  // pagan lo más viejo primero, así que #15 sigue entera y de #12 quedan 60.000.
  const msg = renderStatementMessage({ ...cuentaBase, balance: 130000 });
  assert.ok(msg.includes("Juan"), "saluda al cliente por su nombre");
  assert.ok(msg.includes("La Tienda"), "dice de qué negocio es la cuenta");
  assert.ok(msg.includes("$\u00a0130.000"), "el saldo es el número que manda");
  assert.ok(msg.includes("#15 · 25/08 · $\u00a070.000"));
  assert.ok(msg.includes("#12 · 20/08 (te queda $\u00a060.000 de $\u00a080.000)"));
  assert.ok(!msg.includes("Abonos"), "el historial de abonos no viaja en el cobro");
});

test("11b. Lo que ya pagó NO aparece en el mensaje", () => {
  // Debe solo 70.000: eso es exactamente #15. #12 está paga y no se le cobra.
  const msg = renderStatementMessage({ ...cuentaBase, balance: 70000 });
  assert.ok(msg.includes("#15"));
  assert.ok(!msg.includes("#12"), "la venta ya pagada no se lista");
  assert.ok(!msg.includes("80.000"));
});

test("11c. pendingCreditSales reparte el saldo de lo más nuevo hacia atrás", () => {
  const ventas = [
    { sale_number: 3, created_at: "2026-08-03T00:00:00Z", credit_amount: 10.1 },
    { sale_number: 2, created_at: "2026-08-02T00:00:00Z", credit_amount: 20.2 },
    { sale_number: 1, created_at: "2026-08-01T00:00:00Z", credit_amount: 30.3 },
  ];
  assert.deepEqual(
    pendingCreditSales(ventas, 25.3).map((s) => [s.sale_number, s.pending]),
    [[3, 10.1], [2, 15.2]],
  );
  assert.deepEqual(pendingCreditSales(ventas, 0), []);
  assert.deepEqual(pendingCreditSales(ventas, -5), []);
  // Saldo mayor que lo fiado (p. ej. un saldo cargado a mano): se listan todas, completas.
  assert.equal(pendingCreditSales(ventas, 100).length, 3);
});

test("12. El aviso interno NUNCA viaja en el mensaje al cliente", () => {
  // "No fiar" es una nota para el mostrador. Mandársela al cliente es la peor
  // forma posible de que se entere: no hay campo en la firma para que entre.
  const msg = renderStatementMessage({ ...cuentaBase, balance: 130000 });
  assert.ok(!msg.toLowerCase().includes("no fiar"));
});

test("13. Sin deuda el mensaje es un comprobante, no un cobro", () => {
  // Mandarle 'Debe $0' al que terminó de pagar lee como si le siguieran
  // cobrando. Al que saldó se le confirma que está al día, sin su historial.
  const msg = renderStatementMessage({ ...cuentaBase, balance: 0 });
  assert.ok(msg.toLowerCase().includes("al día"));
  assert.ok(!msg.includes("Debe"));
  assert.ok(!msg.includes("$\u00a0"), "no lista montos de lo que ya pagó");
  assert.ok(!msg.includes("#12") && !msg.includes("#15"));
});

test("14. El detalle se corta: un WhatsApp de 40 renglones no lo lee nadie", () => {
  const muchas = Array.from({ length: 9 }, (_, i) => ({
    sale_number: i + 1,
    created_at: "2026-08-0" + ((i % 9) + 1) + "T15:00:00Z",
    credit_amount: 1000 * (i + 1),
  }));
  const msg = renderStatementMessage({
    ...cuentaBase,
    balance: 45000,
    sales: muchas,
  });
  const lineasDeVenta = msg.split("\n").filter((l) => l.trim().startsWith("•"));
  assert.ok(lineasDeVenta.length <= STATEMENT_MAX_LINES + 1, "no lista las nueve");
  assert.ok(msg.includes("4 más"), "pero dice cuántas quedaron afuera");
});

test("15. Un cliente sin movimientos no genera secciones vacías", () => {
  const msg = renderStatementMessage({
    cliente: "Ana",
    negocio: "La Tienda",
    balance: 50000,
    sales: [],
    formatDate: fechaFija,
  });
  assert.ok(msg.includes("$\u00a050.000"));
  assert.ok(!msg.includes("Compras pendientes"), "sin ventas no se imprime el encabezado");
});
