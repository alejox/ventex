import { create } from "zustand";
import { toMessage } from "@/lib/errors";
import * as shiftsService from "@/services/shifts.service";
import type { CurrentShift, Shift, ShiftSummary, WithdrawalKind } from "@/services/shifts.service";

interface ShiftsState {
  /** Turno abierto del empleado autenticado (null = sin turno). */
  currentShift: CurrentShift | null;
  /**
   * Ya llegó al menos una respuesta de `current_shift` en esta sesión. Sin
   * esto, "no hay turno" y "todavía no sé" se confunden y el aviso de abrir
   * caja parpadearía al entrar al POS con una caja abierta.
   */
  currentShiftResolved: boolean;
  /** Historial de turnos del negocio (vista del dueño). */
  shifts: Shift[];
  /**
   * Lo fiado de cada turno del historial, por id. `sales_total` es lo vendido;
   * esto dice cuánto de eso no entró a caja. Vacío mientras carga o si falla.
   */
  shiftCredit: Record<string, number>;
  loading: boolean;
  submitting: boolean;
  error: string | null;

  /** El último cierre falló porque el descuadre necesita justificación. */
  needsJustification: boolean;

  fetchCurrentShift: () => Promise<void>;
  /** Devuelve true si el turno quedó abierto. */
  openShift: (openingCash: number) => Promise<boolean>;
  /** Cierra el turno y devuelve el resumen del arqueo (null si falló). */
  closeShift: (closingCash: number, notes?: string, shiftId?: string) => Promise<ShiftSummary | null>;
  /** Registra un retiro de caja contra el turno abierto. true si se guardó. */
  registerWithdrawal: (
    amount: number,
    reason: string,
    kind?: WithdrawalKind,
    categoryId?: string | null,
  ) => Promise<boolean>;
  /** Baja la exigencia de justificación al volver a contar el efectivo. */
  resetJustification: () => void;
  fetchShifts: () => Promise<void>;
}


export const useShiftsStore = create<ShiftsState>((set) => ({
  currentShift: null,
  currentShiftResolved: false,
  shifts: [],
  shiftCredit: {},
  loading: false,
  submitting: false,
  error: null,
  needsJustification: false,

  fetchCurrentShift: async () => {
    set({ loading: true, error: null });
    try {
      const currentShift = await shiftsService.fetchCurrentShift();
      set({ currentShift, currentShiftResolved: true, loading: false });
    } catch (e) {
      set({ error: toMessage(e), loading: false });
    }
  },

  openShift: async (openingCash) => {
    set({ submitting: true, error: null });
    try {
      await shiftsService.openShift(openingCash);
      const currentShift = await shiftsService.fetchCurrentShift();
      set({ currentShift, submitting: false });
      return true;
    } catch (e) {
      set({ error: toMessage(e), submitting: false });
      return false;
    }
  },

  closeShift: async (closingCash, notes, shiftId) => {
    set({ submitting: true, error: null, needsJustification: false });
    try {
      const closed = await shiftsService.closeShift(closingCash, notes, shiftId);
      // El turno YA está cerrado. El desglose real de pagos es solo para leer
      // mejor el resumen (cobrado vs fiado): si no se puede traer, el cierre
      // se muestra igual con las filas que devolvió la base.
      const payments = await shiftsService.fetchShiftPaymentBreakdown(closed.id).catch(() => null);
      const summary = { ...closed, payments };
      set((s) => ({
        // Si se cerró el turno propio, ya no hay turno actual.
        currentShift: shiftId && s.currentShift?.id !== shiftId ? s.currentShift : null,
        shifts: s.shifts.map((sh) =>
          sh.id === summary.id
            ? {
                ...sh,
                status: "closed",
                closed_at: summary.closed_at,
                closing_cash: summary.closing_cash,
                expected_cash: summary.expected_cash,
                difference: summary.difference,
                sales_total: summary.sales_total,
                sales_count: summary.sales_count,
                withdrawals_total: summary.withdrawals_total,
                totals_by_method: summary.totals_by_method,
              }
            : sh,
        ),
        submitting: false,
      }));
      return summary;
    } catch (e) {
      // El descuadre sin nota no es un error a mostrar: es un paso más del
      // cierre, así que la UI pide la justificación y reintenta.
      if (shiftsService.isJustificationRequired(e)) {
        set({ needsJustification: true, submitting: false, error: null });
        return null;
      }
      set({ error: toMessage(e), submitting: false });
      return null;
    }
  },

  resetJustification: () => set({ needsJustification: false, error: null }),

  registerWithdrawal: async (amount, reason, kind = "traslado", categoryId = null) => {
    set({ submitting: true, error: null });
    try {
      await shiftsService.registerWithdrawal(amount, reason, kind, categoryId);
      // El retiro cambia el efectivo esperado: se recarga el turno en vivo.
      const currentShift = await shiftsService.fetchCurrentShift();
      set({ currentShift, submitting: false });
      return true;
    } catch (e) {
      set({ error: toMessage(e), submitting: false });
      return false;
    }
  },

  fetchShifts: async () => {
    set({ loading: true, error: null });
    try {
      const shifts = await shiftsService.fetchShifts();
      set({ shifts, loading: false });
      // Aparte y sin bloquear la tabla: es un dato de lectura del historial.
      // Si falla, la columna Ventas queda como antes.
      const closed = shifts.filter((s) => s.status !== "open").map((s) => s.id);
      void shiftsService
        .fetchShiftsCredit(closed)
        .then((shiftCredit) => set({ shiftCredit }))
        .catch(() => {});
    } catch (e) {
      set({ error: toMessage(e), loading: false });
    }
  },
}));
