import { create } from "zustand";
import {
  openDrawerAfterSale,
  parseAutoOpen,
  SALE_RETRY_TIMEOUT_MS,
  serializeAutoOpen,
  VENTEX_CAJON_STORAGE_KEY,
  type DrawerAgentResult,
  type SaleOutcome,
} from "@/lib/ventex-cajon";
import type { PaymentMethod, PaymentSplit } from "@/services/pos.service";
import * as cajonService from "@/services/ventex-cajon.service";

type Failure = Extract<DrawerAgentResult, { ok: false }>;

/**
 * Qué pasó con el cajón en la ÚLTIMA venta. Lo muestra el modal de éxito: un
 * toast no sirve ahí, porque el modal es un `<dialog>` en la top layer y todo
 * lo demás queda debajo, invisible e inerte.
 */
export type SaleDrawerStatus =
  | { status: "idle" }
  /** Opción encendida pero la venta no llevó efectivo: no se llamó. */
  | { status: "skipped" }
  | { status: "opening" }
  | { status: "opened"; ms: number }
  | { status: "failed"; error: string; ms: number };

/**
 * Ventex Cajón, del lado de la web. La preferencia es del DISPOSITIVO
 * (localStorage), no del negocio: el PC de la caja lo tiene, el celular del
 * dueño no, y una sola config en la base haría que el celular intente abrir un
 * cajón que no existe en cada venta.
 */
interface VentexCajonState {
  /** Abrir solo al vender en efectivo. Apagado por defecto. */
  autoOpen: boolean;
  hydrated: boolean;
  testing: boolean;
  /** Resultado de la última prueba de ESTA visita a Ajustes, con lo que tardó. */
  lastTest: (DrawerAgentResult & { ms: number }) | null;
  saleDrawer: SaleDrawerStatus;

  init: () => void;
  /** Leído del dispositivo en el momento (Ajustes pudo cambiarlo en otra pestaña). */
  isAutoOpenEnabled: () => boolean;
  setAutoOpen: (value: boolean) => void;
  test: () => Promise<DrawerAgentResult>;
  /**
   * Después de cobrar. No espera al cajón: devuelve enseguida si llamó o no.
   */
  openAfterSale: (params: {
    outcome: SaleOutcome;
    paymentMethod: PaymentMethod;
    splits: readonly PaymentSplit[];
    requestId: string;
    onFailure: (result: Failure) => void;
  }) => boolean;
  /**
   * "Reintentar" / "Abrir cajón" a mano. Id nuevo: si Ventex Cajón anotó el
   * anterior, lo daría por repetido.
   */
  retry: () => Promise<DrawerAgentResult>;
  /**
   * Efectivo que entra o sale FUERA de una venta: un abono, una devolución, un
   * retiro, o el botón "Cajón" del POS. No toca `saleDrawer` (eso es del modal
   * de la última venta). null = la opción está apagada en este dispositivo y
   * no salió ninguna petición.
   */
  openForCash: () => Promise<DrawerAgentResult | null>;
}

const readAutoOpen = (): boolean => {
  try {
    return parseAutoOpen(localStorage.getItem(VENTEX_CAJON_STORAGE_KEY));
  } catch {
    return false;
  }
};

/**
 * Cada llamada lleva un número: si una venta nueva arranca mientras la anterior
 * todavía espera, la respuesta vieja no pisa el estado de la nueva.
 */
let drawerSeq = 0;

export const useVentexCajonStore = create<VentexCajonState>((set, get) => {
  const openTracked = async (
    requestId: string,
    open: (id: string) => Promise<DrawerAgentResult>,
  ): Promise<DrawerAgentResult> => {
    const seq = ++drawerSeq;
    const started = Date.now();
    set({ saleDrawer: { status: "opening" } });
    const result = await open(requestId);
    const ms = Date.now() - started;
    if (seq === drawerSeq) {
      set({ saleDrawer: result.ok ? { status: "opened", ms } : { status: "failed", error: result.error, ms } });
    }
    return result;
  };

  return {
    autoOpen: false,
    hydrated: false,
    testing: false,
    lastTest: null,
    saleDrawer: { status: "idle" },

    init: () => {
      if (get().hydrated) return;
      set({ autoOpen: readAutoOpen(), hydrated: true });
    },

    isAutoOpenEnabled: () => readAutoOpen(),

    setAutoOpen: (value) => {
      try {
        localStorage.setItem(VENTEX_CAJON_STORAGE_KEY, serializeAutoOpen(value));
      } catch {
        // Incógnito o storage lleno: vale para esta sesión.
      }
      set({ autoOpen: value });
    },

    test: async () => {
      set({ testing: true, lastTest: null });
      const started = Date.now();
      const result = await cajonService.testCashDrawer();
      set({ testing: false, lastTest: { ...result, ms: Date.now() - started } });
      return result;
    },

    openAfterSale: ({ outcome, paymentMethod, splits, requestId, onFailure }) => {
      // Venta nueva: lo que haya quedado de la anterior ya no aplica.
      drawerSeq++;
      set({ saleDrawer: { status: "idle" } });
      // Se relee del dispositivo en cada venta: Ajustes pudo cambiarla en otra pestaña.
      const enabled = readAutoOpen();
      const called = openDrawerAfterSale({
        enabled,
        outcome,
        paymentMethod,
        splits,
        requestId,
        open: (id) => openTracked(id, cajonService.openCashDrawerForSale),
        onFailure,
      });
      if (enabled && !called && outcome !== "failed") set({ saleDrawer: { status: "skipped" } });
      return called;
    },

    // A mano hay una persona esperando el resultado: un solo intento, paciente.
    retry: () =>
      openTracked(crypto.randomUUID(), (id) =>
        cajonService.openCashDrawer(id, { timeoutMs: SALE_RETRY_TIMEOUT_MS }),
      ),

    openForCash: async () => {
      if (!readAutoOpen()) return null;
      return cajonService.openCashDrawerForSale(crypto.randomUUID());
    },
  };
});
