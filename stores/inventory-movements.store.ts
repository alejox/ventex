import { create } from "zustand";
import { toMessage } from "@/lib/errors";
import * as movementsService from "@/services/inventory-movements.service";
import type { InventoryMovement, ManualMovementInput } from "@/services/inventory-movements.service";

interface MovementsState {
  movements: InventoryMovement[];
  loading: boolean;
  error: string | null;
  submitting: boolean;

  /**
   * Todas las salidas manuales (para el resumen por motivo). null = no se
   * pidieron todavía.
   */
  withdrawals: InventoryMovement[] | null;
  withdrawalsLoading: boolean;

  fetchMovements: (productId?: string) => Promise<void>;
  fetchWithdrawals: () => Promise<void>;
  addMovement: (input: ManualMovementInput) => Promise<boolean>;
}


export const useMovementsStore = create<MovementsState>((set) => ({
  movements: [],
  // Arranca en `true`: el primer render es anterior al fetch del efecto, y con
  // `false` mostraba el estado vacío sobre datos que sí existen.
  loading: true,
  error: null,
  submitting: false,
  withdrawals: null,
  withdrawalsLoading: false,

  fetchWithdrawals: async () => {
    set({ withdrawalsLoading: true });
    try {
      const withdrawals = await movementsService.fetchManualWithdrawals();
      set({ withdrawals, withdrawalsLoading: false });
    } catch (e) {
      set({ error: toMessage(e), withdrawalsLoading: false });
    }
  },

  fetchMovements: async (productId) => {
    set({ loading: true, error: null });
    try {
      const movements = await movementsService.fetchMovements(productId);
      set({ movements, loading: false });
    } catch (e) {
      set({ error: toMessage(e), loading: false });
    }
  },

  addMovement: async (input) => {
    set({ submitting: true, error: null });
    try {
      await movementsService.createManualMovement(input);
      const movements = await movementsService.fetchMovements();
      set({ movements, submitting: false });
      return true;
    } catch (e) {
      set({ error: toMessage(e), submitting: false });
      return false;
    }
  },
}));
