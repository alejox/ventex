import { createClient } from "@/utils/supabase/client";
import { normalizeRoundStep } from "@/lib/weighed-price";
import { getSelectedWorkspaceId } from "@/services/workspace.service";
import type { Json } from "@/utils/supabase/database.types";
import { toWebp, verificarPeso } from "@/lib/image";
import type { TimeFormat } from "@/lib/time";
import { normalizeReceiptSettings, type ReceiptSettings } from "@/lib/receipt-settings";
import type { BookingAdminSettingsInput } from "@/lib/booking-admin";

// ---- Tipos del dominio de ajustes (config por cuenta) ----
export interface BusinessProfile {
  receiptSettings?: ReceiptSettings;
  timeFormat?: TimeFormat;
  logoUrl?: string;
  personType?: "natural" | "juridica";
  identificationType?: string;
  identificationNumber?: string;
  dv?: string;
  nationalityType?: string;
  firstName?: string;
  secondName?: string;
  lastName?: string;
  businessName?: string;
  taxResponsibility?: string;
  municipality?: string;
  address?: string;
  postalCode?: string;
  email?: string;
  phone?: string;
  website?: string;
  sector?: string;
  decimalPrecision?: string;
  decimalSeparator?: string;
}

export interface Settings {
  time_format: TimeFormat;
  id: string | null;
  tax_rate: number;
  /** Si el negocio desglosa IVA (responsable de IVA). */
  include_tax: boolean;
  /** Tasa de ICUI del negocio (0..1). Solo compras; no se cobra en ventas. */
  icui_rate: number;
  /** Si el POS puede cobrar más unidades de las que hay en stock. */
  allow_oversell: boolean;
  /**
   * Múltiplo al que se redondea HACIA ARRIBA el total de lo que se vende por
   * peso o medida (50 → $868 se cobra $900). 0 = sin redondeo. Lo aplica
   * `create_sale`; el POS lo espeja con `lineGross`.
   */
  weight_round_step: number;
  require_active_shift: boolean;
  /**
   * Si el dueño y los administradores trabajan con caja (turno, retiros, arqueo).
   * Opcional para ellos: el POS les pide abrir caja pero pueden vender sin ella.
   */
  owner_uses_shifts: boolean;
  /**
   * Staff row that belongs to the owner/admin (nothing in the data links them).
   * `null` = not chosen: online bookings behave as before.
   */
  booking_admin_staff_id: string | null;
  /** Whether "any available" online bookings may be auto-assigned to that row. */
  booking_assign_admin: boolean;
  /** Si el negocio cobra con tarjeta. false = ni siquiera se ofrece el medio. */
  accepts_card: boolean;
  /** Si el negocio cobra por transferencia. false = ni siquiera se ofrece. */
  accepts_transfer: boolean;
  currency: string;
  transfer_methods_enabled: string[];
  /** Medios de tarjeta habilitados (Bold, Credibanco, Redeban…). */
  card_methods_enabled: string[];
  /**
   * Cuándo se guardó por última vez Ajustes → Métodos de pago. `null` = nunca:
   * el paso de "Primeros pasos" sigue pendiente aunque se cobre solo en efectivo.
   */
  payment_methods_configured_at: string | null;
  business_profile: BusinessProfile;
}

export interface SettingsInput {
  time_format?: TimeFormat;
  /** Solo los manda Datos de tu negocio (régimen de IVA); el resto no los pisa. */
  tax_rate?: number;
  include_tax?: boolean;
  /** Tasa de ICUI (0..1). Solo Datos de tu negocio. */
  icui_rate?: number;
  allow_oversell: boolean;
  /**
   * Solo viaja si cambió: antes de la migración `20261231100000` la columna no
   * existe, y mandarla siempre rompería guardar cualquier otro ajuste.
   */
  weight_round_step?: number;
  require_active_shift?: boolean;
  accepts_card?: boolean;
  accepts_transfer?: boolean;
  currency: string;
  transfer_methods_enabled?: string[];
  card_methods_enabled?: string[];
  business_profile?: BusinessProfile;
}

const DEFAULTS: Settings = {
  time_format: "12",
  id: null,
  tax_rate: 0.19,
  include_tax: true,
  icui_rate: 0.2,
  allow_oversell: true,
  weight_round_step: 0,
  require_active_shift: false,
  owner_uses_shifts: false,
  booking_admin_staff_id: null,
  booking_assign_admin: false,
  accepts_card: true,
  accepts_transfer: true,
  currency: "COP",
  transfer_methods_enabled: ["nequi", "daviplata", "bancolombia"],
  card_methods_enabled: ["bold", "credibanco", "redeban"],
  payment_methods_configured_at: null,
  business_profile: {},
};

const BUSINESS_LOGOS_BUCKET = "business-logos";

/** Tope del bucket `business-logos`. Se repite acá para poder avisar ANTES. */
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Sube el logo del negocio al bucket `business-logos` bajo la carpeta del usuario
 * (`${user_id}/...`, exigido por las políticas RLS) y devuelve su URL pública.
 *
 * Era la única subida del proyecto que NO pasaba por `toWebp`: el logo iba crudo
 * al bucket y de ahí al encabezado del micrositio público, que lo sirve tal cual
 * a cada visitante. Un PNG de cámara de 4 MB se descargaba entero en cada
 * visita. `toWebp` respeta los SVG, así que un logo vectorial sigue subiendo sin
 * rasterizar.
 */
export async function uploadBusinessLogo(file: File): Promise<string> {
  const supabase = createClient();
  const workspaceId = await getSelectedWorkspaceId();

  const optimized = await toWebp(file);
  verificarPeso(optimized, LOGO_MAX_BYTES);

  const ext = optimized.name.split(".").pop()?.toLowerCase() || "png";
  const path = `${workspaceId}/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage
    .from(BUSINESS_LOGOS_BUCKET)
    .upload(path, optimized, { cacheControl: "3600", upsert: false });
  if (error) throw error;

  const { data } = supabase.storage.from(BUSINESS_LOGOS_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}


/** Una sola lista de columnas para respuestas de persisencia. */
const SETTINGS_SELECT = "*";

/**
 * Fila cruda de `settings` -> `Settings`.
 *
 * Una sola copia: el mapeo estaba repetido en `fetchSettings` y en las dos ramas
 * de `saveSettings`, así que agregar una columna obligaba a acordarse de tres
 * lugares, y olvidarse de uno devolvía el valor por defecto en silencio.
 */
export function mapSettings(raw: Record<string, unknown>): Settings {
  return {
    time_format: (raw.business_profile as BusinessProfile | null)?.timeFormat === "24" ? "24" : "12",
    id: (raw.id as string) ?? null,
    tax_rate: (raw.tax_rate as number) ?? DEFAULTS.tax_rate,
    include_tax: (raw.include_tax as boolean) ?? true,
    icui_rate: (raw.icui_rate as number) ?? DEFAULTS.icui_rate,
    allow_oversell: (raw.allow_oversell as boolean) ?? true,
    // Sin la columna (migración sin aplicar) `select *` no la trae: 0.
    weight_round_step: normalizeRoundStep(raw.weight_round_step),
    require_active_shift: (raw.require_active_shift as boolean) ?? false,
    // `?? false`: antes de la migración la columna no existe y `select *` no la trae.
    owner_uses_shifts: (raw.owner_uses_shifts as boolean | null) ?? false,
    // Same fallback: missing before 20261101120000_booking_admin_assignment.
    booking_admin_staff_id: (raw.booking_admin_staff_id as string | null) ?? null,
    booking_assign_admin: (raw.booking_assign_admin as boolean | null) ?? false,
    accepts_card: (raw.accepts_card as boolean) ?? true,
    accepts_transfer: (raw.accepts_transfer as boolean) ?? true,
    currency: (raw.currency as string) ?? "COP",
    transfer_methods_enabled:
      (raw.transfer_methods_enabled as string[]) ?? DEFAULTS.transfer_methods_enabled,
    card_methods_enabled: (raw.card_methods_enabled as string[]) ?? DEFAULTS.card_methods_enabled,
    // `?? null`: antes de la migración la columna no existe y `select *` no la trae.
    payment_methods_configured_at: (raw.payment_methods_configured_at as string | null) ?? null,
    business_profile: (raw.business_profile ?? {}) as BusinessProfile,
  };
}

/** Devuelve los ajustes de la cuenta (o valores por defecto si aún no existe la fila). */
export async function fetchSettings(): Promise<Settings> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("settings")
    .select("*")
    .maybeSingle();

  if (error) throw error;
  if (!data) return { ...DEFAULTS, business_profile: {} };

  return mapSettings(data as Record<string, unknown>);
}

// ---- Régimen de IVA: el ÚNICO control del IVA del negocio ----
//
// `settings.include_tax` es la fuente de verdad (es lo que mira `create_sale`).
// `business_profile.taxResponsibility` solo se guarda en espejo, en el mismo
// guardado, para que nunca vuelva a contradecir lo que de verdad se cobra.

export type TaxRegime = "responsable" | "no_responsable";

export const TAX_REGIME_LABEL: Record<TaxRegime, string> = {
  responsable: "Responsable de IVA",
  no_responsable: "No responsable de IVA",
};

/** Régimen a mostrar: sale de `include_tax`, nunca del texto del perfil. */
export function taxRegimeOf(includeTax: boolean): TaxRegime {
  return includeTax ? "responsable" : "no_responsable";
}

/**
 * Lo que se guarda al elegir un régimen. Con "No responsable" la tasa
 * guardada no se toca (no se usa mientras el IVA esté apagado, y queda lista
 * si el negocio vuelve a ser responsable).
 */
export function taxSettingsForRegime(
  regime: TaxRegime,
  percentText: string,
  currentRate: number,
): { include_tax: boolean; tax_rate: number; taxResponsibility: string } {
  if (regime === "no_responsable") {
    return { include_tax: false, tax_rate: currentRate, taxResponsibility: TAX_REGIME_LABEL.no_responsable };
  }
  const pct = parseFloat(percentText);
  const rate = Number.isFinite(pct)
    ? Math.round((Math.min(Math.max(pct, 0), 100) / 100) * 10000) / 10000
    : currentRate;
  return { include_tax: true, tax_rate: rate, taxResponsibility: TAX_REGIME_LABEL.responsable };
}

/** Crea o actualiza la (única) fila de ajustes del usuario. */
export async function saveSettings(input: SettingsInput, supabase = createClient()): Promise<Settings> {
  const { data: existing, error: readErr } = await supabase
    .from("settings")
    .select("id, business_profile")
    .maybeSingle();
  if (readErr) throw readErr;

  // Appearance is owned by saveReceiptSettings, never by a stale business form.
  const { receiptSettings: _receiptSettings, ...businessProfile } = input.business_profile ?? {};
  void _receiptSettings;

  // Los medios (transferencia y tarjeta) solo viajan si el llamador los trae:
  // la pantalla de ajustes manda todo, pero otros llamadores mandan un subconjunto
  // y no tienen por qué pisar listas que no editaron.
  const payload = {
    ...(input.tax_rate !== undefined ? { tax_rate: input.tax_rate } : {}),
    ...(input.include_tax !== undefined ? { include_tax: input.include_tax } : {}),
    ...(input.icui_rate !== undefined ? { icui_rate: input.icui_rate } : {}),
    allow_oversell: input.allow_oversell,
    ...(input.weight_round_step !== undefined ? { weight_round_step: input.weight_round_step } : {}),
    ...(input.require_active_shift !== undefined ? { require_active_shift: input.require_active_shift } : {}),
    ...(input.accepts_card !== undefined ? { accepts_card: input.accepts_card } : {}),
    ...(input.accepts_transfer !== undefined ? { accepts_transfer: input.accepts_transfer } : {}),
    currency: input.currency,
    ...(input.transfer_methods_enabled ? { transfer_methods_enabled: input.transfer_methods_enabled } : {}),
    ...(input.card_methods_enabled ? { card_methods_enabled: input.card_methods_enabled } : {}),
    ...(input.business_profile || input.time_format ? {
      business_profile: {
        ...((existing?.business_profile ?? {}) as BusinessProfile),
        ...businessProfile,
        ...(input.time_format ? { timeFormat: input.time_format } : {}),
      } as Json,
    } : {}),
  };

  if (existing?.id) {
    const { data, error } = await supabase
      .from("settings")
      .update(payload)
      .eq("id", existing.id)
      .select(SETTINGS_SELECT)
      .single();
    if (error) throw error;
    return mapSettings(data as Record<string, unknown>);
  }

  const { data, error } = await supabase
    .from("settings")
    .insert(payload)
    .select(SETTINGS_SELECT)
    .single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}

/** Guarda únicamente la exigencia de turno, sin pisar otros ajustes pendientes. */
export async function saveShiftRequirement(enabled: boolean): Promise<Settings> {
  const supabase = createClient();
  const { data: existing, error: readError } = await supabase.from("settings").select("id").maybeSingle();
  if (readError) throw readError;
  const query = existing
    ? supabase.from("settings").update({ require_active_shift: enabled }).eq("id", existing.id)
    : supabase.from("settings").insert({ require_active_shift: enabled });
  const { data, error } = await query.select(SETTINGS_SELECT).single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}

/**
 * Guarda únicamente si el dueño/administrador usa caja. `settings` es perezosa:
 * un negocio que nunca abrió Ajustes no tiene fila, así que se lee y se
 * actualiza o se inserta.
 */
export async function saveOwnerUsesShifts(enabled: boolean): Promise<Settings> {
  const supabase = createClient();
  const { data: existing, error: readError } = await supabase.from("settings").select("id").maybeSingle();
  if (readError) throw readError;
  const query = existing
    ? supabase.from("settings").update({ owner_uses_shifts: enabled }).eq("id", existing.id)
    : supabase.from("settings").insert({ owner_uses_shifts: enabled });
  const { data, error } = await query.select(SETTINGS_SELECT).single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}

/**
 * Saves only the online-booking admin assignment. Owner-only (guarded in SQL by
 * `settings_guard_booking_admin`). `settings` is lazy: read, then update or insert.
 */
export async function saveBookingAdmin(input: BookingAdminSettingsInput): Promise<Settings> {
  const supabase = createClient();
  const { data: existing, error: readError } = await supabase.from("settings").select("id").maybeSingle();
  if (readError) throw readError;
  const query = existing
    ? supabase.from("settings").update(input).eq("id", existing.id)
    : supabase.from("settings").insert(input);
  const { data, error } = await query.select(SETTINGS_SELECT).single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}

/** Lo que posee Ajustes → Métodos de pago: ni más ni menos. */
export interface PaymentMethodsInput {
  accepts_transfer: boolean;
  transfer_methods_enabled: string[];
  accepts_card: boolean;
  card_methods_enabled: string[];
}

/**
 * Guarda los medios de pago y estampa `payment_methods_configured_at`: guardar
 * la sección, aunque sea para dejar solo efectivo, completa el paso de
 * "Primeros pasos". Manda SOLO los campos de la sección (no pisa moneda, IVA
 * ni nada que otra pantalla tenga sin guardar). `settings` es perezosa: se lee
 * y se actualiza o se inserta.
 *
 * Antes de aplicar la migración PostgREST rechaza la columna desconocida y la
 * sentencia entera falla: se muestra el error y no se escribe nada a medias.
 */
export async function savePaymentMethods(input: PaymentMethodsInput): Promise<Settings> {
  const supabase = createClient();
  const { data: existing, error: readError } = await supabase.from("settings").select("id").maybeSingle();
  if (readError) throw readError;
  const payload = {
    accepts_transfer: input.accepts_transfer,
    transfer_methods_enabled: input.transfer_methods_enabled,
    accepts_card: input.accepts_card,
    card_methods_enabled: input.card_methods_enabled,
    payment_methods_configured_at: new Date().toISOString(),
  };
  const query = existing
    ? supabase.from("settings").update(payload).eq("id", existing.id)
    : supabase.from("settings").insert(payload);
  const { data, error } = await query.select(SETTINGS_SELECT).single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}

/** Save appearance only, preserving the latest profile and every unrelated setting. */
export async function saveReceiptSettings(input: ReceiptSettings, supabase = createClient()): Promise<Settings> {
  const { data: existing, error: readError } = await supabase
    .from("settings")
    .select("id, business_profile")
    .maybeSingle();
  if (readError) throw readError;
  const payload = {
    business_profile: {
      ...((existing?.business_profile ?? {}) as BusinessProfile),
      receiptSettings: { ...normalizeReceiptSettings(input) },
    } as Json,
  };
  const query = existing?.id
    ? supabase.from("settings").update(payload).eq("id", existing.id)
    : supabase.from("settings").insert(payload);
  const { data, error } = await query.select(SETTINGS_SELECT).single();
  if (error) throw error;
  return mapSettings(data as Record<string, unknown>);
}
