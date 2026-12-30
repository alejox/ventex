/**
 * Venta por peso (o por medida): la cuenta de una báscula de precio.
 *
 *   total = precio por unidad de medida × lo que marca la báscula
 *
 * 0,155 kg de tomate a $5.600 el kilo son $868. Eso es exacto, pero en el
 * mostrador no existe: la moneda más chica es de $50. `settings.weight_round_step`
 * redondea el total de la LÍNEA al múltiplo siguiente, siempre hacia arriba
 * ($868 → $900 con paso 50). Un total que ya es múltiplo no se toca.
 *
 * ESPEJO de `public.round_up_to_step` y del parche de `create_sale`
 * (supabase/migrations/20261231100000_weight_round_step.sql): si cambia uno,
 * cambia el otro. La base es la que cobra; esto existe para que la pantalla
 * muestre el mismo número ANTES de cobrar.
 *
 * Todo en enteros (centavos × milésimas): `5600 * 0.155` en flotante da
 * 868.0000000000001 y un redondeo hacia arriba sobre eso cobraría $50 de más.
 */

/** Pasos que ofrece Ajustes. 0 = sin redondeo. */
export const WEIGHT_ROUND_STEPS: readonly number[] = [0, 50, 100];

/** Lo que llegue de la base o de un formulario, a un paso válido (entero ≥ 0). */
export function normalizeRoundStep(raw: unknown): number {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Total de una línea en CENTAVOS.
 *
 * - `step` 0: precio × cantidad redondeado a centavos, mitad hacia arriba
 *   (lo que hace `line_total numeric(12,2)` en la base).
 * - `step` > 0: el múltiplo de `step` igual o inmediatamente superior al
 *   producto EXACTO (sin pasar antes por centavos: $499,9995 sube a $500, no
 *   se queda en $500,00 por casualidad del redondeo intermedio).
 */
export function weighedTotalCents(price: number, quantity: number, step = 0): number {
  const priceCents = Math.round((Number(price) || 0) * 100);
  const qtyMilli = Math.round((Number(quantity) || 0) * 1000);
  // Enteros exactos mientras precio × cantidad no pase de ~9·10^15.
  const product = priceCents * qtyMilli; // centavos × 1000
  const stepCents = normalizeRoundStep(step) * 100;
  if (stepCents <= 0 || product <= 0) return Math.round(product / 1000);
  const denom = stepCents * 1000;
  const rest = product % denom;
  return ((product - rest) / denom + (rest > 0 ? 1 : 0)) * stepCents;
}

/** Lo mismo en pesos: exacto (sin redondeo) y lo que se cobra. */
export function weighedPrice(
  price: number,
  quantity: number,
  step = 0,
): { exact: number; total: number; rounded: boolean } {
  const exactCents = weighedTotalCents(price, quantity, 0);
  const totalCents = weighedTotalCents(price, quantity, step);
  return { exact: exactCents / 100, total: totalCents / 100, rounded: totalCents !== exactCents };
}

/**
 * Lo que el cajero escribe al pesar → cantidad con 3 decimales, o null.
 *
 * Acepta coma o punto como decimal ("0,155" y "0.155" son lo mismo en una
 * báscula). No acepta separador de miles: "1.250" es un kilo y cuarto, nunca
 * mil doscientos cincuenta — en un campo de peso, leerlo al revés cobra mil
 * veces de más.
 */
export function parseWeight(text: string): number | null {
  const clean = text.trim().replace(",", ".");
  if (!/^\d*\.?\d*$/.test(clean) || clean === "" || clean === ".") return null;
  const n = Number(clean);
  if (!Number.isFinite(n) || n <= 0) return null;
  const rounded = Math.round(n * 1000) / 1000;
  return rounded > 0 ? rounded : null;
}

/**
 * Una cantidad para poner DENTRO del campo de peso: coma decimal y SIN punto
 * de miles, que `parseWeight` leería como decimal (1.250 g → 1,25 g).
 */
export function formatWeightInput(quantity: number): string {
  if (!Number.isFinite(quantity) || quantity <= 0) return "";
  return String(Math.round(quantity * 1000) / 1000).replace(".", ",");
}

/** Unidades en las que se puede ESCRIBIR el peso de un producto, la suya primero. */
export function weightEntryUnits(unit: string | null | undefined): string[] {
  // Los gramos son la otra forma natural de leer una báscula en kilos ("155 g").
  // La libra NO se ofrece para un producto en kilos: en el mostrador "una
  // libra" son 500 g y la libra del sistema son 453,6 g. Convertir entre las
  // dos sin avisar cobraría un 10 % distinto de lo que la persona espera.
  if (unit === "kg") return ["kg", "g"];
  if (unit === "L") return ["L", "ml"];
  if (unit === "m") return ["m", "cm"];
  return unit ? [unit] : [];
}

const SUB_UNIT_FACTOR: Record<string, { base: string; perBase: number }> = {
  g: { base: "kg", perBase: 1000 },
  ml: { base: "L", perBase: 1000 },
  cm: { base: "m", perBase: 100 },
};

/**
 * Cantidad escrita en `entryUnit` → cantidad en la unidad del producto.
 * 155 g de un producto en kg son 0,155. null si no se puede convertir.
 */
export function toProductUnit(quantity: number, entryUnit: string, productUnit: string): number | null {
  if (!(quantity > 0)) return null;
  if (entryUnit === productUnit) return Math.round(quantity * 1000) / 1000;
  const sub = SUB_UNIT_FACTOR[entryUnit];
  if (!sub || sub.base !== productUnit) return null;
  const converted = Math.round((quantity / sub.perBase) * 1000) / 1000;
  return converted > 0 ? converted : null;
}

/** Nombre largo de la unidad, para las etiquetas ("Precio por kilo"). */
export function unitName(unit: string | null | undefined): string {
  switch (unit) {
    case "kg":
      return "kilo";
    case "g":
      return "gramo";
    case "lb":
      return "libra";
    case "L":
      return "litro";
    case "ml":
      return "mililitro";
    case "m":
      return "metro";
    case "cm":
      return "centímetro";
    default:
      return "unidad";
  }
}

const MEASURE_NAMES = new Set(["kg", "g", "lb", "L", "ml", "m", "cm"]);

/**
 * Texto de una opción del selector de unidad: las que se pesan o miden lo
 * dicen ("kg · se vende por kilo"). El valor guardado sigue siendo `unit`.
 */
export function unitOptionLabel(unit: string): string {
  return MEASURE_NAMES.has(unit) ? `${unit} · se vende por ${unitName(unit)}` : unit;
}

/** "por kilo" / "por unidad": el sufijo de las etiquetas de precio. */
export function perUnitLabel(unit: string | null | undefined): string {
  return `por ${MEASURE_NAMES.has(unit ?? "") ? unitName(unit) : "unidad"}`;
}

/** Atajos de la ventana de pesar, en la unidad del producto. */
export function weightShortcuts(unit: string | null | undefined): { label: string; quantity: number }[] {
  switch (unit) {
    case "kg":
      return [
        { label: "¼ kg", quantity: 0.25 },
        { label: "½ kg", quantity: 0.5 },
        { label: "1 kg", quantity: 1 },
        { label: "2 kg", quantity: 2 },
      ];
    case "lb":
      return [
        { label: "½ lb", quantity: 0.5 },
        { label: "1 lb", quantity: 1 },
        { label: "2 lb", quantity: 2 },
      ];
    case "L":
      return [
        { label: "½ L", quantity: 0.5 },
        { label: "1 L", quantity: 1 },
        { label: "2 L", quantity: 2 },
      ];
    case "m":
      return [
        { label: "½ m", quantity: 0.5 },
        { label: "1 m", quantity: 1 },
        { label: "2 m", quantity: 2 },
      ];
    default:
      return [];
  }
}
