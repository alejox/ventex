/**
 * Ventex Cajón: el programa local que abre el cajón en el PC de la caja.
 *
 * Corre en la misma máquina que el navegador y escucha en
 * `http://localhost:17653`. La web solo le pide "abre"; la impresora, el pin y
 * el driver son problema de él. Todo lo de acá es puro (sin navegador ni red):
 * la llamada vive en `services/ventex-cajon.service.ts`.
 *
 * Es una vía APARTE del cajón por puerto serie/USB/impresión
 * (`lib/cash-drawer.ts`): esa habla con la impresora desde el navegador y en
 * Windows choca con el driver; esta le delega el hardware a un programa nativo.
 */
import type { PaymentMethod, PaymentSplit } from "@/services/pos.service";

export const VENTEX_CAJON_URL = "http://localhost:17653";

/**
 * Al vender, primer intento: 3 s. La venta NO espera esto (la llamada va sin
 * `await`); es solo cuánto se aguanta antes de reintentar.
 */
export const SALE_TIMEOUT_MS = 3_000;
/**
 * Segundo intento, con el MISMO `requestId`, si el primero no llegó o no
 * respondió a tiempo. Con el mismo id es seguro: si el primero sí abrió,
 * Ventex Cajón contesta `duplicate` y no manda otro pulso. Más largo porque
 * "Probar cajón" (60 s) funcionaba en equipos donde 3 s no alcanzaban.
 */
export const SALE_RETRY_TIMEOUT_MS = 10_000;
/**
 * Al probar: Chrome pide permiso de red local la primera vez y la llamada queda
 * colgada hasta que la persona contesta. 3 s no alcanzan para leer el cartel.
 */
export const TEST_TIMEOUT_MS = 60_000;

/** Clave de localStorage. Es de ESTE dispositivo: el celular no tiene cajón. */
export const VENTEX_CAJON_STORAGE_KEY = "ventex.cajonLocal.autoOpen";

/** Apagado salvo que el dispositivo diga "1" explícitamente. */
export function parseAutoOpen(raw: string | null | undefined): boolean {
  return raw === "1";
}

export function serializeAutoOpen(value: boolean): string {
  return value ? "1" : "0";
}

/**
 * ¿Entró efectivo al cajón? Con pago dividido manda el detalle de los splits,
 * no el método de la pestaña (que queda en el que estaba elegido antes).
 */
export function saleIncludesCash(paymentMethod: PaymentMethod, splits: readonly PaymentSplit[]): boolean {
  if (splits.length > 0) return splits.some((s) => s.payment_method === "efectivo" && s.amount > 0);
  return paymentMethod === "efectivo";
}

export type DrawerAgentResult =
  | { ok: true; duplicate: boolean }
  | { ok: false; error: string; message: string | null };

/**
 * Traduce lo que contestó Ventex Cajón. Cualquier cosa que no sea
 * `{ ok: true }` es una falla: abrir la plata no admite "más o menos".
 */
export function parseAgentResponse(httpOk: boolean, body: unknown): DrawerAgentResult {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (httpOk && data.ok === true) return { ok: true, duplicate: data.duplicate === true };
  return {
    ok: false,
    error: typeof data.error === "string" && data.error ? data.error : "unknown",
    message: typeof data.message === "string" && data.message ? data.message : null,
  };
}

/** Códigos propios de la web (la falla no la contestó el programa). */
export const AGENT_UNREACHABLE = "unreachable";
export const AGENT_TIMEOUT = "timeout";

/** Fallas que valen un segundo intento: el programa no llegó a contestar. */
export function isTransientDrawerError(error: string): boolean {
  return error === AGENT_TIMEOUT || error === AGENT_UNREACHABLE;
}

/** Una línea para el aviso del POS: el cajero está cobrando, no configurando. */
export function saleFailureHint(error: string): string {
  switch (error) {
    case "printer_not_found":
      return "Ventex Cajón no encuentra la impresora. Revisa el cable.";
    case "printer_timeout":
      return "La impresora no respondió.";
    case "choose_printer":
      return "Hay varias impresoras conectadas y Ventex Cajón no sabe cuál usar.";
    case AGENT_TIMEOUT:
      return "Ventex Cajón no respondió a tiempo.";
    case AGENT_UNREACHABLE:
      return "Revisa que Ventex Cajón esté abierto en este PC.";
    default:
      // El código va a la vista: es lo que permite saber qué pasó sin abrir la consola.
      return `Ventex Cajón no pudo abrirlo (${error}).`;
  }
}

/** La explicación completa, para "Probar cajón" en Ajustes. */
export function testFailureHelp(result: Extract<DrawerAgentResult, { ok: false }>): string {
  switch (result.error) {
    case AGENT_UNREACHABLE:
    case AGENT_TIMEOUT:
      return (
        "Revisa dos cosas: que Ventex Cajón esté abierto en este PC, y que el navegador tenga permiso " +
        "para acceder a la red local (o a las apps de este dispositivo). Ese permiso se cambia en la " +
        "configuración del sitio: el ícono junto a la dirección, arriba a la izquierda. Después vuelve a probar."
      );
    case "printer_not_found":
      return "Ventex Cajón está abierto pero no encuentra la impresora. Revisa que esté encendida y conectada por USB.";
    case "printer_timeout":
      return "Ventex Cajón encontró la impresora, pero no respondió. Apágala y préndela, y vuelve a probar.";
    case "choose_printer":
      return "Hay varias impresoras USB conectadas y Ventex Cajón no sabe cuál usar. Deja conectada solo la del cajón y vuelve a probar.";
    default:
      return result.message ?? "Ventex Cajón no pudo abrir el cajón.";
  }
}

export type SaleOutcome = "sold" | "queued" | "failed";

/**
 * Lo que pasa después de cobrar, sin navegador: así se prueba sin una venta de
 * verdad. `open` es la llamada al programa; `onFailure` el aviso.
 *
 * Reglas:
 * - Solo con la opción encendida EN ESTE DISPOSITIVO. Apagada no sale ni una
 *   petición: las terminales sin Ventex Cajón y los celulares no notan nada.
 * - Solo si la venta quedó guardada. `queued` cuenta: sin internet la plata
 *   igual entra al cajón, y Ventex Cajón es local, no necesita red.
 * - Solo si entró efectivo (también en pago dividido).
 * - Una sola llamada, y nunca propaga un error: el que llama está cobrando.
 *
 * Devuelve si llamó, para que el caller sepa si la apertura vieja sobra.
 */
export function openDrawerAfterSale(params: {
  enabled: boolean;
  outcome: SaleOutcome;
  paymentMethod: PaymentMethod;
  splits: readonly PaymentSplit[];
  requestId: string;
  open: (requestId: string) => Promise<DrawerAgentResult>;
  onFailure: (result: Extract<DrawerAgentResult, { ok: false }>) => void;
}): boolean {
  const { enabled, outcome, paymentMethod, splits, requestId, open, onFailure } = params;
  if (!enabled || outcome === "failed" || !saleIncludesCash(paymentMethod, splits)) return false;
  void open(requestId)
    .then((result) => {
      if (!result.ok) onFailure(result);
    })
    .catch(() => {
      // `open` ya no lanza; esto es por si un día alguien lo cambia.
    });
  return true;
}

/**
 * Quién puede abrir el cajón SIN que haya entrado plata.
 *
 * El botón "Abrir cajón" del POS abre el cajón sin venta, abono ni retiro que
 * lo justifique: es del dueño y del administrador (`isWorker` es false para
 * los dos). Al cajero el cajón se le abre solo cuando registra efectivo.
 */
export function canOpenDrawerAtWill(isWorker: boolean): boolean {
  return !isWorker;
}

/**
 * ¿Sale el botón de cajón en el modal de "¡Venta exitosa!"?
 *
 * Dueño y administrador: siempre. Cajero: solo para REINTENTAR una apertura
 * que falló en esa venta — si no, con cobrar con tarjeta ya tendría un botón
 * para abrir el cajón cuando quisiera, que es justo lo que se le quitó.
 */
export function showDrawerButtonAfterSale(isWorker: boolean, drawerStatus: string | null | undefined): boolean {
  return canOpenDrawerAtWill(isWorker) || drawerStatus === "failed";
}
