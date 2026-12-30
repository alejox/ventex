import { create } from "zustand";
import { toMessage } from "@/lib/errors";
import type { ImportResult } from "@/lib/import/core";
import * as inventoryService from "@/services/inventory.service";
import * as movementsService from "@/services/inventory-movements.service";
import { ARCHIVE_STOCK_NOTE } from "@/lib/product-removal";
import type {
  Product,
  Category,
  DistributorBrief,
  NewProductInput,
  NewCategoryInput,
} from "@/services/inventory.service";

interface InventoryState {
  products: Product[];
  categories: Category[];
  distributors: DistributorBrief[];
  loading: boolean;
  error: string | null;
  fetchInventory: () => Promise<void>;
  /**
   * Devuelve el id del producto si fue creado correctamente, o false.
   * Si se pasa `imageFile`, se sube primero a Storage y su URL pública se guarda
   * como `image_url`.
   */
  addProduct: (input: NewProductInput, imageFile?: File | null) => Promise<string | false>;
  updateProduct: (id: string, input: NewProductInput, imageFile?: File | null) => Promise<boolean>;
  /** Solo las categorías: para pantallas que no necesitan todo el inventario. */
  fetchCategories: () => Promise<void>;
  /** Devuelve el id de la categoría creada para poder seleccionarla, o false. */
  addCategory: (input: NewCategoryInput) => Promise<string | false>;
  updateCategory: (id: string, input: NewCategoryInput) => Promise<boolean>;
  deleteCategory: (id: string) => Promise<boolean>;
  archiveProduct: (id: string) => Promise<boolean>;
  activateProduct: (id: string) => Promise<boolean>;
  /**
   * Historial del producto, para decidir si se ofrece eliminarlo.
   * `null` = no se pudo saber (falló la consulta o la base no tiene la función):
   * la pantalla ofrece solo archivar.
   */
  fetchProductUsage: (id: string) => Promise<inventoryService.ProductUsage | null>;
  /**
   * Archiva y, si se pide, deja antes el stock en cero con un ajuste que queda
   * en Movimientos. Devuelve el mensaje de error o `null`: el error se muestra
   * DENTRO del diálogo, no en el banner de la página.
   */
  archiveProductOrError: (id: string, options?: { clearStock?: boolean }) => Promise<string | null>;
  /** Deja el stock en cero con un ajuste manual (queda en Movimientos). */
  clearProductStockOrError: (id: string) => Promise<string | null>;
  /**
   * Elimina un producto sin historial. Si la base encontró historial (alguien
   * lo vendió mientras el diálogo estaba abierto) devuelve `usage` actualizado.
   */
  deleteProductOrError: (
    id: string,
  ) => Promise<{ error: string | null; usage?: inventoryService.ProductUsage }>;
  /**
   * Importación masiva (ver `importProducts` del service). Recarga el
   * inventario al terminar. Lanza si falla algo ANTES de empezar; los errores
   * por fila vuelven en `failed`.
   */
  importProducts: (
    items: inventoryService.ProductImportItem[],
    onProgress?: (done: number, total: number) => void,
  ) => Promise<ImportResult>;
}


export const useInventoryStore = create<InventoryState>((set, get) => ({
  products: [],
  categories: [],
  distributors: [],
  // Arranca en `true` a propósito: el primer render ocurre ANTES de que el
  // efecto dispare el fetch. Con `false`, esa primera pasada pintaba el estado
  // vacío ("Aún no hay …") sobre datos que sí existen. Un falso "no tenés nada"
  // asusta mucho más que un esqueleto de más.
  loading: true,
  error: null,

  fetchInventory: async () => {
    set({ loading: true, error: null });
    try {
      const [categories, products, distributors] = await Promise.all([
        inventoryService.fetchCategories(),
        inventoryService.fetchProducts(),
        inventoryService.fetchDistributors(),
      ]);
      set({ categories, products, distributors, loading: false });
    } catch (e) {
      set({ error: toMessage(e), loading: false });
    }
  },

  fetchCategories: async () => {
    try {
      set({ categories: await inventoryService.fetchCategories() });
    } catch (e) {
      set({ error: toMessage(e) });
    }
  },

  addProduct: async (input, imageFile) => {
    try {
      // Validate before an optional Storage upload, not only before the row write.
      inventoryService.parseProductSalePrice(input.price, input.open_price, input.is_ingredient === true);
      const image_url = imageFile
        ? await inventoryService.uploadProductImage(imageFile)
        : input.image_url;
      const product = await inventoryService.createProduct({ ...input, image_url });
      set((s) => ({ products: [product, ...s.products] }));
      return product.id;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  updateProduct: async (id, input, imageFile) => {
    try {
      inventoryService.parseProductSalePrice(input.price, input.open_price, input.is_ingredient === true);
      const image_url = imageFile
        ? await inventoryService.uploadProductImage(imageFile)
        : input.image_url;
      const product = await inventoryService.updateProduct(id, { ...input, image_url });
      set((s) => ({ products: s.products.map((p) => (p.id === id ? product : p)) }));
      return true;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  addCategory: async (input) => {
    try {
      const category = await inventoryService.createCategory(input);
      set((s) => ({ categories: [...s.categories, category] }));
      return category.id;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  updateCategory: async (id, input) => {
    try {
      const category = await inventoryService.updateCategory(id, input);
      set((s) => ({
        categories: s.categories.map((c) => (c.id === id ? category : c)),
      }));
      return true;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  deleteCategory: async (id) => {
    try {
      await inventoryService.deleteCategory(id);
      set((s) => ({
        categories: s.categories.filter((c) => c.id !== id),
        products: s.products.map((p) => (p.category_id === id ? { ...p, category_id: null } : p)),
      }));
      return true;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  archiveProduct: async (id) => {
    try {
      await inventoryService.archiveProduct(id);
      set((s) => ({
        products: s.products.map((p) =>
          p.id === id ? { ...p, status: "inactive" } : p
        ),
      }));
      return true;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  fetchProductUsage: async (id) => {
    try {
      return await inventoryService.fetchProductUsage(id);
    } catch {
      return null;
    }
  },

  archiveProductOrError: async (id, options) => {
    try {
      // Primero el stock: si el ajuste falla (sin permiso, sin red) el producto
      // sigue activo y con su conteo, que es un estado que se entiende. Al
      // revés quedaría archivado con unidades que ya nadie ve para corregir.
      if (options?.clearStock) {
        const stockError = await get().clearProductStockOrError(id);
        if (stockError) return stockError;
      }
      await inventoryService.archiveProduct(id);
      set((s) => ({
        products: s.products.map((p) => (p.id === id ? { ...p, status: "inactive" } : p)),
      }));
      return null;
    } catch (e) {
      return toMessage(e);
    }
  },

  clearProductStockOrError: async (id) => {
    try {
      await movementsService.createManualMovement({
        product_id: id,
        type: "adjust",
        quantity: 0,
        unit_mode: "unit",
        notes: ARCHIVE_STOCK_NOTE,
      });
      set((s) => ({
        products: s.products.map((p) => (p.id === id ? { ...p, stock_level: 0 } : p)),
      }));
      return null;
    } catch (e) {
      return toMessage(e);
    }
  },

  deleteProductOrError: async (id) => {
    try {
      const { deleted, usage } = await inventoryService.deleteProduct(id);
      if (!deleted) {
        return {
          error: "Este producto ya tiene historial y no se puede eliminar. Archívalo.",
          usage,
        };
      }
      set((s) => ({ products: s.products.filter((p) => p.id !== id) }));
      return { error: null };
    } catch (e) {
      return { error: toMessage(e) };
    }
  },

  activateProduct: async (id) => {
    try {
      await inventoryService.activateProduct(id);
      set((s) => ({
        products: s.products.map((p) =>
          p.id === id ? { ...p, status: "active" } : p
        ),
      }));
      return true;
    } catch (e) {
      set({ error: toMessage(e) });
      return false;
    }
  },

  importProducts: async (items, onProgress) => {
    const { categories, distributors } = get();
    const result = await inventoryService.importProducts(items, { categories, distributors }, onProgress);
    await get().fetchInventory();
    return result;
  },
}));
