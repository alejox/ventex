import { create } from "zustand";
import {
  openDrawerAfterSale,
  parseAutoOpen,
  serializeAutoOpen,
  VENTEX_CAJON_STORAGE_KEY,
  type DrawerAgentResult,
  type SaleOutcome,
} from "@/lib/ventex-cajon";
import type { PaymentMethod, PaymentSplit } from "@/services/pos.service";
import * as cajonService from "@/services/ventex-cajon.service";

type Failure = Extract<DrawerAgentResult, { ok: false }>;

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
  /** Resultado de la última prueba de ESTA visita a Ajustes. */
  lastTest: DrawerAgentResult | null;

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
  /** "Reintentar" del aviso. Id nuevo: si Ventex Cajón anotó el anterior, lo daría por repetido. */
  retry: () => Promise<DrawerAgentResult>;
}

const readAutoOpen = (): boolean => {
  try {
    return parseAutoOpen(localStorage.getItem(VENTEX_CAJON_STORAGE_KEY));
  } catch {
    return false;
  }
};

export const useVentexCajonStore = create<VentexCajonState>((set, get) => ({
  autoOpen: false,
  hydrated: false,
  testing: false,
  lastTest: null,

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
    const result = await cajonService.testCashDrawer();
    set({ testing: false, lastTest: result });
    return result;
  },

  openAfterSale: ({ outcome, paymentMethod, splits, requestId, onFailure }) => {
    // Se relee del dispositivo en cada venta: Ajustes pudo cambiarla en otra pestaña.
    return openDrawerAfterSale({
      enabled: readAutoOpen(),
      outcome,
      paymentMethod,
      splits,
      requestId,
      open: (id) => cajonService.openCashDrawer(id),
      onFailure,
    });
  },

  retry: () => cajonService.openCashDrawer(crypto.randomUUID()),
}));
