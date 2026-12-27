import { create } from "zustand";
import * as gettingStartedService from "@/services/getting-started.service";
import type { GettingStartedFacts } from "@/lib/getting-started";
import type { SampleCatalog } from "@/lib/sample-data";

interface GettingStartedState {
  /** null mientras no se consultó: el checklist no se dibuja a medias. */
  facts: GettingStartedFacts | null;
  loading: boolean;
  fetchFacts: () => Promise<void>;
  /** Cargando los ejemplos: el botón se deshabilita para no crearlos dos veces. */
  loadingSamples: boolean;
  /** Crea los ítems de ejemplo y relee los hechos. Devuelve cuántos creó; lanza si no creó ninguno. */
  loadSamples: (catalog: SampleCatalog) => Promise<number>;
}

export const useGettingStartedStore = create<GettingStartedState>((set, get) => ({
  facts: null,
  loading: false,
  loadingSamples: false,

  loadSamples: async (catalog) => {
    if (get().loadingSamples) return 0;
    set({ loadingSamples: true });
    try {
      const created = await gettingStartedService.createSampleCatalog(catalog);
      try {
        set({ facts: await gettingStartedService.fetchGettingStartedFacts() });
      } catch {
        // Los ejemplos ya están creados; el checklist se pondrá al día en la próxima visita.
      }
      return created;
    } finally {
      set({ loadingSamples: false });
    }
  },

  fetchFacts: async () => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const facts = await gettingStartedService.fetchGettingStartedFacts();
      set({ facts, loading: false });
    } catch {
      // Es una ayuda, no una función del panel: si falla, simplemente no se
      // muestra (facts queda en null).
      set({ loading: false });
    }
  },
}));
