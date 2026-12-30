/**
 * La llamada a Ventex Cajón (`lib/ventex-cajon.ts` explica qué es).
 *
 * Siempre desde el NAVEGADOR: el programa escucha en el localhost del PC de la
 * caja, y desde el servidor "localhost" sería el servidor. Nunca lanza: el que
 * llama está cobrando, y un cajón que no abre no puede tumbar una venta.
 */
import {
  AGENT_TIMEOUT,
  AGENT_UNREACHABLE,
  parseAgentResponse,
  SALE_TIMEOUT_MS,
  TEST_TIMEOUT_MS,
  VENTEX_CAJON_URL,
  type DrawerAgentResult,
} from "@/lib/ventex-cajon";

/** Pin 2: el habitual. Ventex Cajón ya está probado con él en la impresora real. */
const DRAWER_PIN = 2;

export async function openCashDrawer(
  requestId: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<DrawerAgentResult> {
  const { timeoutMs = SALE_TIMEOUT_MS, fetchImpl = globalThis.fetch } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${VENTEX_CAJON_URL}/drawer/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, pin: DRAWER_PIN }),
      signal: controller.signal,
      // Nada de cookies ni credenciales hacia otro origen.
      credentials: "omit",
      cache: "no-store",
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Sin JSON: `parseAgentResponse` lo trata como falla.
    }
    return parseAgentResponse(response.ok, body);
  } catch {
    // Programa cerrado, permiso de red local denegado (el navegador lo reporta
    // igual que un puerto cerrado: TypeError) o se acabó el tiempo.
    return controller.signal.aborted
      ? { ok: false, error: AGENT_TIMEOUT, message: null }
      : { ok: false, error: AGENT_UNREACHABLE, message: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * "Probar cajón": un `requestId` nuevo cada vez (si se repitiera, Ventex Cajón
 * contestaría `duplicate` sin abrir) y 60 s para que la persona alcance a
 * aceptar el permiso de red local que Chrome pide la primera vez.
 */
export function testCashDrawer(options: { fetchImpl?: typeof fetch } = {}): Promise<DrawerAgentResult> {
  return openCashDrawer(`prueba-${crypto.randomUUID()}`, { ...options, timeoutMs: TEST_TIMEOUT_MS });
}
