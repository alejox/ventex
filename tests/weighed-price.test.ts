import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  formatWeightInput,
  normalizeRoundStep,
  parseWeight,
  perUnitLabel,
  toProductUnit,
  unitOptionLabel,
  weighedPrice,
  weighedTotalCents,
  weightEntryUnits,
} from "../lib/weighed-price";
import {
  cartCheckoutDiscounts,
  cartUnitCount,
  computeTotals,
  lineDiscountFor,
  lineGross,
  lineGrossCents,
  lineRoundStep,
  lineTotalCents,
  withRoundStep,
  type CartLine,
  type CatalogItem,
} from "../services/pos.service";
import { offerDiscountsFor, type ProductOffer } from "../services/offers.service";
import { loyaltyLineDiscounts } from "../services/loyalty.service";
import { buildReceiptFromCart } from "../lib/receipt";

const tomate = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  id: "tomate",
  kind: "product",
  name: "Tomate chonto",
  sku: null,
  barcode: null,
  price: 5600,
  package_price: null,
  units_per_package: 1,
  stock_level: 40,
  open_price: false,
  allows_fractions: true,
  unit: "kg",
  round_step: 50,
  category_name: "Verduras",
  category_id: "verduras",
  image_url: null,
  has_commission: false,
  commission_type: null,
  commission_value: null,
  tax_rate: 0,
  ...over,
});

const line = (quantity: number, over: Partial<CartLine> = {}, item: Partial<CatalogItem> = {}): CartLine => ({
  item: tomate(item),
  quantity,
  unitKind: "unit",
  ...over,
});

// ---- La cuenta de la báscula ----

test("el ejemplo del mostrador: 0,155 kg a $5.600 son $868 y se cobran $900", () => {
  assert.equal(weighedTotalCents(5600, 0.155, 0), 86800);
  assert.equal(weighedTotalCents(5600, 0.155, 50), 90000);
  assert.deepEqual(weighedPrice(5600, 0.155, 50), { exact: 868, total: 900, rounded: true });
});

test("siempre hacia arriba: $851 no baja a $850, sube a $900", () => {
  // 0,152 kg × 5600 = 851,2
  assert.equal(weighedTotalCents(5600, 0.152, 50), 90000);
  // 0,1 kg × 8010 = 801 → 850
  assert.equal(weighedTotalCents(8010, 0.1, 50), 85000);
});

test("un total que ya es múltiplo no se toca", () => {
  assert.equal(weighedTotalCents(5600, 0.25, 50), 140000); // 1.400 exacto
  assert.equal(weighedTotalCents(4000, 1, 50), 400000);
  assert.equal(weighedPrice(5600, 0.25, 50).rounded, false);
});

test("un centavo por encima del múltiplo ya sube al siguiente", () => {
  // 850,01 → 900
  assert.equal(weighedTotalCents(850.01, 1, 50), 90000);
  // 0,001 por encima en el producto exacto (antes de centavos) también sube
  assert.equal(weighedTotalCents(850.001, 1, 50), 85000, "850,001 se guarda como 850,00: el precio tiene 2 decimales");
  assert.equal(weighedTotalCents(1000.5, 0.999, 50), 100000); // 999,4995 → 1.000
});

test("el flotante no cobra de más: 1,1 × 3000 da 3300,0000000000005 y NO sube a 3.350", () => {
  assert.notEqual(1.1 * 3000, 3300); // el motivo de la aritmética entera
  assert.equal(weighedTotalCents(3000, 1.1, 50), 330000);
  assert.equal(weighedTotalCents(1.1, 3000, 50), 330000);
  assert.notEqual(0.1 + 0.2, 0.3);
  assert.equal(weighedTotalCents(0.1 + 0.2, 1000, 50), 30000); // 0,30 × 1000 = 300 exacto
  assert.equal(weighedTotalCents(5600, 0.25, 50), 140000);
});

test("paso de 100", () => {
  assert.equal(weighedTotalCents(5600, 0.155, 100), 90000);
  assert.equal(weighedTotalCents(5600, 0.145, 100), 90000); // 812 → 900
  assert.equal(weighedTotalCents(5600, 0.125, 100), 70000); // 700 exacto
});

test("sin paso es la cuenta de siempre (line_total a centavos, mitad hacia arriba)", () => {
  assert.equal(weighedTotalCents(5600, 0.155), 86800);
  assert.equal(weighedTotalCents(999.99, 0.333, 0), lineTotalCents(999.99, 0.333));
  assert.equal(weighedTotalCents(0.01, 0.5, 0), 1); // 0,005 → 0,01
  assert.equal(weighedTotalCents(5600, 0, 50), 0);
  assert.equal(weighedTotalCents(0, 2, 50), 0, "un precio en cero no se vuelve $50");
});

test("normalizeRoundStep: lo que no es un paso válido es 0", () => {
  assert.equal(normalizeRoundStep(50), 50);
  assert.equal(normalizeRoundStep("100"), 100);
  assert.equal(normalizeRoundStep(null), 0);
  assert.equal(normalizeRoundStep(undefined), 0);
  assert.equal(normalizeRoundStep(-50), 0);
  assert.equal(normalizeRoundStep("abc"), 0);
});

// ---- Lo que se escribe al pesar ----

test("parseWeight acepta coma o punto y nunca lee el punto como miles", () => {
  assert.equal(parseWeight("0,155"), 0.155);
  assert.equal(parseWeight("0.155"), 0.155);
  assert.equal(parseWeight(",5"), 0.5);
  assert.equal(parseWeight(" 2 "), 2);
  assert.equal(parseWeight("1.250"), 1.25, "en un campo de peso 1.250 es un kilo y cuarto");
  assert.equal(parseWeight("0,1555"), 0.156, "3 decimales, como la cantidad en la base");
});

test("parseWeight rechaza lo que no es un peso", () => {
  for (const bad of ["", " ", ".", ",", "0", "0,000", "0,0004", "-1", "1,2,3", "1.2.3", "abc", "1kg", "1e3"]) {
    assert.equal(parseWeight(bad), null, `"${bad}"`);
  }
});

test("formatWeightInput escribe con coma y sin miles, y vuelve por parseWeight", () => {
  assert.equal(formatWeightInput(0.155), "0,155");
  assert.equal(formatWeightInput(1250), "1250");
  assert.equal(formatWeightInput(0), "");
  for (const q of [0.155, 1.25, 12, 1250, 0.001]) assert.equal(parseWeight(formatWeightInput(q)), q);
});

test("gramos a kilos: 155 g son 0,155 kg", () => {
  assert.deepEqual(weightEntryUnits("kg"), ["kg", "g"]);
  assert.equal(toProductUnit(155, "g", "kg"), 0.155);
  assert.equal(toProductUnit(1250, "g", "kg"), 1.25);
  assert.equal(toProductUnit(250, "ml", "L"), 0.25);
  assert.equal(toProductUnit(80, "cm", "m"), 0.8);
  assert.equal(toProductUnit(0.155, "kg", "kg"), 0.155);
  assert.equal(toProductUnit(0.4, "g", "kg"), null, "menos de un gramo no llega a 0,001 kg");
});

test("la libra no se convierte desde otra unidad", () => {
  // La libra del sistema son 453,6 g y la del mostrador 500 g: convertir sola
  // cobraría un 10 % distinto. Un producto en lb se pesa en lb y nada más.
  assert.deepEqual(weightEntryUnits("lb"), ["lb"]);
  assert.equal(toProductUnit(500, "g", "lb"), null);
  assert.equal(toProductUnit(1, "lb", "kg"), null);
});

test("etiquetas de unidad", () => {
  assert.equal(perUnitLabel("kg"), "por kilo");
  assert.equal(perUnitLabel("lb"), "por libra");
  assert.equal(perUnitLabel("Unidad"), "por unidad");
  assert.equal(perUnitLabel("Caja"), "por unidad");
  assert.equal(unitOptionLabel("kg"), "kg · se vende por kilo");
  assert.equal(unitOptionLabel("Unidad"), "Unidad");
});

// ---- La línea del carrito ----

test("lineGross redondea SOLO lo que se pesa y suelto", () => {
  assert.equal(lineGross(line(0.155)), 900);
  assert.equal(lineRoundStep(line(0.155)), 50);
  // Sin paso configurado: exacto.
  assert.equal(lineGross(line(0.155, {}, { round_step: 0 })), 868);
  assert.equal(lineGross(line(0.155, {}, { round_step: undefined })), 868);
  // Un producto por unidad no se redondea aunque traiga el paso por error.
  assert.equal(lineGross(line(3, {}, { allows_fractions: false, price: 333, round_step: 50 })), 999);
  // Una caja tiene precio fijo.
  const caja = line(1, { unitKind: "package" }, { package_price: 12345, units_per_package: 10 });
  assert.equal(lineRoundStep(caja), 0);
  assert.equal(lineGross(caja), 12345);
});

test("lineGross usa el precio abierto asignado", () => {
  assert.equal(lineGross(line(0.155, { customPrice: 6000 }, { open_price: true, price: 0 })), 950); // 930 → 950
});

test("el redondeo es por línea sobre el peso SUMADO, no por bolsa", () => {
  // Dos bolsas de 0,155: una línea de 0,310 kg = 1.736 → 1.750 (no 900 + 900).
  assert.equal(lineGross(line(0.31)), 1750);
});

test("computeTotals cobra el total redondeado", () => {
  const cart = [line(0.155), line(2, {}, { id: "pan", allows_fractions: false, price: 500, round_step: 0, unit: "Unidad" })];
  const totals = computeTotals(cart, 0.19, false, true);
  assert.equal(totals.total, 1900); // 900 + 1.000
});

test("computeTotals con IVA: la base sale del total redondeado", () => {
  const totals = computeTotals([line(0.155, {}, { tax_rate: 0.19 })], 0.19, false, true);
  assert.equal(totals.total, 900);
  assert.equal(Math.round((totals.subtotal + totals.taxAmount) * 100), 90000);
});

test("un descuento del 100 % no puede pasar de lo que la línea vale redondeada", () => {
  const l = line(0.155);
  assert.equal(lineDiscountFor(l, 100), 900);
  assert.equal(lineDiscountFor(l, 10), 90);
  const totals = computeTotals([{ ...l, discountAmount: 900 }], 0, false, true);
  assert.equal(totals.total, 0);
});

test("el desglose de descuentos del cobro cuadra contra la línea redondeada", () => {
  const l = { ...line(0.155), discountAmount: 880 };
  // 880 supera los 868 exactos pero no los 900 que se cobran: el desglose va.
  const d = cartCheckoutDiscounts([l]);
  assert.equal(d.total, 880);
  assert.deepEqual(d.lines, [880]);
});

test("una oferta porcentual descuenta sobre lo que se cobra (espejo de create_sale)", () => {
  const offer: ProductOffer = {
    id: "o1",
    name: "10% en tomate",
    kind: "percent",
    value: 10,
    buyQty: null,
    payQty: null,
    productId: "tomate",
    categoryId: null,
    startsOn: null,
    endsOn: null,
    active: true,
  };
  const found = offerDiscountsFor([line(0.155)], [offer], "2026-12-30");
  assert.equal(found.length, 1);
  assert.equal(found[0].discountAmount, 90); // 10 % de 900, no de 868
});

test("una oferta de monto por unidad se topa en la línea redondeada", () => {
  const offer: ProductOffer = {
    id: "o2",
    name: "$10.000 menos",
    kind: "amount",
    value: 10000,
    buyQty: null,
    payQty: null,
    productId: "tomate",
    categoryId: null,
    startsOn: null,
    endsOn: null,
    active: true,
  };
  // 10.000 × 0,155 = 1.550 > 900 → topa en 900.
  assert.equal(offerDiscountsFor([line(0.155)], [offer], "2026-12-30")[0].discountAmount, 900);
});

test("los puntos se reparten sobre el remanente redondeado", () => {
  const parts = loyaltyLineDiscounts([line(0.155)], 1, 5000);
  const given = parts.reduce((s, p) => s + p.discountAmount, 0);
  assert.equal(given, 900, "no puede descontar más de lo que la línea cobra, ni quedarse en 868");
});

test("el comprobante imprime lo cobrado, no precio × cantidad", () => {
  const cart = [line(0.155)];
  const totals = computeTotals(cart, 0, false, true);
  const receipt = buildReceiptFromCart({
    cart,
    totals,
    customer: null,
    transferMethod: null,
    cardMethod: null,
    business: { businessName: "Tienda Uno" },
    includeTax: false,
    date: new Date("2026-12-30T15:00:00Z"),
    saleId: "sale-1",
    saleNumber: null,
    queued: false,
    paymentMethod: "efectivo",
    splits: [],
    tendered: 1000,
    change: 100,
    cashier: "Ana",
    seller: null,
    priceOf: (l) => l.customPrice ?? l.item.price,
    grossOf: lineGross,
  });
  assert.equal(receipt.items[0].gross, 900);
  assert.equal(receipt.items[0].total, 900);
  assert.equal(receipt.items[0].unitPrice, 5600);
  assert.equal(receipt.items[0].quantity, 0.155);
});

test("withRoundStep estampa solo lo que se pesa y no clona si no cambia", () => {
  const pesado = tomate({ round_step: 0 });
  const conPaso = withRoundStep(pesado, 50);
  assert.equal(conPaso.round_step, 50);
  assert.equal(withRoundStep(conPaso, 50), conPaso, "misma referencia: no dispara renders");
  const pan = tomate({ id: "pan", allows_fractions: false, round_step: 0 });
  assert.equal(withRoundStep(pan, 50), pan);
  assert.equal(withRoundStep(conPaso, 0).round_step, 0);
});

test("lineGrossCents nunca da fracciones de centavo", () => {
  for (const q of [0.001, 0.155, 0.333, 1.999, 12.345]) {
    for (const step of [0, 50, 100]) {
      const cents = lineGrossCents(line(q, {}, { round_step: step, price: 3333.33 }));
      assert.equal(Number.isInteger(cents), true);
      if (step > 0) assert.equal(cents % (step * 100), 0);
      assert.ok(cents >= weighedTotalCents(3333.33, q, 0) - 0, "redondear hacia arriba nunca cobra menos");
    }
  }
});

// ---- La migración: el espejo SQL sigue ahí ----

test("la migración parcha create_sale sobre la línea que existe en su última definición", () => {
  const migration = readFileSync(
    new URL("../supabase/migrations/20261231100000_weight_round_step.sql", import.meta.url),
    "utf8",
  );
  const createSale = readFileSync(
    new URL("../supabase/migrations/20261024200000_sale_line_tax_rate.sql", import.meta.url),
    "utf8",
  );
  const anchor = "v_line_total := v_unit_price * v_qty;";
  assert.ok(migration.includes(`'${anchor}'`), "la migración busca esa línea");
  assert.equal(createSale.split(anchor).length - 1, 1, "y aparece exactamente una vez en create_sale");
  assert.match(migration, /ceil\(p_amount \/ p_step\) \* p_step/);
  assert.match(migration, /allows_fractions, false\) and v_kind is distinct from ''package''/);
});

test("lo que se pesa cuenta como un artículo en el contador de la cuenta", () => {
  const pan = line(2, {}, { id: "pan", allows_fractions: false, unit: "Unidad", round_step: 0 });
  assert.equal(cartUnitCount([line(0.31), pan, line(0.5, {}, { id: "arroz", unit: "lb" })]), 4);
  assert.equal(cartUnitCount([]), 0);
});
