import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  WITHDRAWAL_REASONS,
  inWithdrawalPeriod,
  isWithdrawalReason,
  legacyWithdrawalNotes,
  movementNoteText,
  movementReason,
  reasonLabel,
  summarizeWithdrawals,
  withdrawalPeriodBounds,
} from "../lib/stock-withdrawal";

test("los motivos del cliente son los mismos que acepta la base", () => {
  const sql = readFileSync(
    new URL("../supabase/migrations/20261231110000_stock_withdrawal_reason.sql", import.meta.url),
    "utf8",
  );
  const list = WITHDRAWAL_REASONS.map((r) => `'${r.id}'`).join(", ");
  // En el CHECK de la columna y en la validación del RPC.
  assert.equal(sql.split(`(${list})`).length - 1, 2, `la migración debe listar (${list}) dos veces`);
});

test("isWithdrawalReason / reasonLabel", () => {
  assert.equal(isWithdrawalReason("uso_personal"), true);
  assert.equal(isWithdrawalReason("venta"), false);
  assert.equal(isWithdrawalReason(null), false);
  assert.equal(reasonLabel("uso_personal"), "Uso personal");
  assert.equal(reasonLabel("regalo"), "Regalo o muestra");
});

test("con la columna, el motivo sale de `reason` y la nota queda limpia", () => {
  const mov = { type: "out", reference_type: "manual", reason: "uso_personal", notes: "gaseosa para la casa" };
  assert.equal(movementReason(mov), "uso_personal");
  assert.equal(movementNoteText(mov), "gaseosa para la casa");
});

test("sin la columna, el motivo va y vuelve por la nota", () => {
  const con = legacyWithdrawalNotes("uso_personal", "  gaseosa para la casa ");
  assert.equal(con, "Uso personal · gaseosa para la casa");
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: con }), "uso_personal");
  assert.equal(movementNoteText({ type: "out", reference_type: "manual", notes: con }), "gaseosa para la casa");

  const sola = legacyWithdrawalNotes("danado");
  assert.equal(sola, "Dañado");
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: sola }), "danado");
  assert.equal(movementNoteText({ type: "out", reference_type: "manual", notes: sola }), null);

  // "Regalo o muestra" no se confunde con otro motivo que empiece parecido.
  const regalo = legacyWithdrawalNotes("regalo", "degustación");
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: regalo }), "regalo");
});

test("una nota cualquiera no se vuelve motivo", () => {
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: "Uso personalizado del local" }), null);
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: "conteo de fin de mes" }), null);
  assert.equal(movementNoteText({ type: "out", reference_type: "manual", notes: "conteo de fin de mes" }), "conteo de fin de mes");
  assert.equal(movementReason({ type: "out", reference_type: "manual", notes: null }), null);
});

test("solo las salidas MANUALES tienen motivo", () => {
  assert.equal(movementReason({ type: "out", reference_type: "sale", notes: "Uso personal" }), null);
  assert.equal(movementReason({ type: "in", reference_type: "manual", notes: "Uso personal" }), null);
  assert.equal(movementReason({ type: "adjust", reference_type: "manual", reason: "uso_personal" }), null);
  assert.equal(movementReason({ type: "out", reference_type: "manual", reason: "robo", notes: null }), null);
});

test("summarizeWithdrawals suma unidades y valora al costo, en centavos", () => {
  const costs: Record<string, number | null> = { gaseosa: 2100, tomate: 3333.33, pan: null };
  const summary = summarizeWithdrawals(
    [
      { product_id: "gaseosa", quantity: 2 },
      { product_id: "tomate", quantity: 0.155 },
      { product_id: "pan", quantity: 1 },
    ],
    (id) => costs[id],
  );
  assert.equal(summary.count, 3);
  assert.equal(summary.units, 3.155);
  assert.equal(summary.cost, 4716.67); // 4.200 + 516,67
  assert.equal(summary.withoutCost, 1);
});

test("sin ningún costo conocido no se inventa un $0", () => {
  const summary = summarizeWithdrawals([{ product_id: "a", quantity: 1 }], () => null);
  assert.equal(summary.cost, null);
  assert.equal(summary.withoutCost, 1);
  assert.deepEqual(summarizeWithdrawals([], () => 100), { count: 0, units: 0, cost: null, withoutCost: 0 });
});

test("los períodos cortan por mes local", () => {
  const now = new Date(2026, 11, 30, 10, 0, 0); // 30 dic 2026
  const month = withdrawalPeriodBounds("month", now);
  assert.equal(month.from?.getMonth(), 11);
  assert.equal(month.to?.getFullYear(), 2027);
  const prev = withdrawalPeriodBounds("previous", now);
  assert.equal(prev.from?.getMonth(), 10);
  assert.equal(prev.to?.getMonth(), 11);
  assert.deepEqual(withdrawalPeriodBounds("all", now), { from: null, to: null });

  const dec = new Date(2026, 11, 1, 0, 0, 0).toISOString();
  const nov = new Date(2026, 10, 30, 23, 59, 59).toISOString();
  assert.equal(inWithdrawalPeriod(dec, "month", now), true);
  assert.equal(inWithdrawalPeriod(nov, "month", now), false);
  assert.equal(inWithdrawalPeriod(nov, "previous", now), true);
  assert.equal(inWithdrawalPeriod(dec, "previous", now), false);
  assert.equal(inWithdrawalPeriod(nov, "all", now), true);
});
