/**
 * Datos de ejemplo para un negocio recién creado.
 *
 * Al entrar todo está vacío y lo primero que se le pedía al dueño era llenar un
 * formulario largo antes de poder ver una sola venta. Con esto carga tres ítems
 * con un toque y prueba el punto de venta o la agenda en un minuto.
 *
 * Es lógica PURA (`tests/sample-data.test.ts`): qué se carga depende del rubro
 * y de sus módulos; crear las filas es de `services/getting-started.service.ts`.
 *
 * Reglas:
 *  - Todo ítem lleva "(ejemplo)" en el nombre: el dueño tiene que poder
 *    reconocerlo y archivarlo sin dudar.
 *  - Nada sale en el sitio web público (`show_on_site: false`).
 *  - Sin costo, sin proveedor y sin comisión: son para probar, no para medir.
 *  - Escuela no tiene ejemplos: su catálogo es el plan de clases, que arrastra
 *    matrículas y especialidades, y un plan de mentira estorba más que ayuda.
 */
import { effectiveModules, type BusinessType, type Modules } from "@/config/business";
import type { NewProductInput } from "@/services/inventory.service";
import type { NewServiceInput } from "@/services/services.service";

/** Marca que llevan todos los nombres de ejemplo. */
export const SAMPLE_SUFFIX = " (ejemplo)";

export type SampleCatalog =
  | { kind: "products"; items: NewProductInput[] }
  | { kind: "services"; items: NewServiceInput[] };

const product = (name: string, price: number, stock: number): NewProductInput => ({
  name: `${name}${SAMPLE_SUFFIX}`,
  category_id: "",
  distributor_id: "",
  // Vacío: `createProduct` genera uno único por negocio.
  sku: "",
  unit: "Unidad",
  purchase_price: "",
  price: String(price),
  stock_level: String(stock),
  image_url: "",
  has_commission: false,
  commission_type: "",
  commission_value: "",
  tracks_stock: true,
  show_on_site: false,
});

const service = (name: string, price: number, minutes: number): NewServiceInput => ({
  name: `${name}${SAMPLE_SUFFIX}`,
  description: "",
  price: String(price),
  duration_minutes: String(minutes),
  status: "active",
  has_commission: false,
  commission_type: "",
  commission_value: "",
  image_url: null,
  show_on_site: false,
});

const PRODUCTS: NewProductInput[] = [
  product("Gaseosa 400 ml", 3500, 24),
  product("Papas fritas", 2500, 30),
  product("Jabón de baño", 4200, 12),
];

const SERVICES_BY_TYPE: Partial<Record<BusinessType, NewServiceInput[]>> = {
  salon: [service("Corte de cabello", 20000, 30), service("Barba", 12000, 20), service("Corte y barba", 30000, 45)],
  lavaautos: [service("Lavado básico", 25000, 30), service("Lavado premium", 45000, 60), service("Encerado", 60000, 90)],
  servicios: [service("Consulta", 80000, 60), service("Asesoría", 120000, 60), service("Sesión de seguimiento", 60000, 30)],
};

/**
 * Qué ejemplos le sirven a este negocio, o `null` si no hay (escuela, o una
 * cuenta sin tipo). Sigue la misma regla que el paso de catálogo del
 * checklist: productos para quien no tiene servicios, servicios para el resto.
 */
export function sampleCatalogFor(businessType: BusinessType | null, modules: Modules | null): SampleCatalog | null {
  if (!businessType || businessType === "escuela") return null;
  if (businessType === "tienda") return { kind: "products", items: PRODUCTS };

  const active = effectiveModules(businessType, modules);
  if (!active.services && active.inventory) return { kind: "products", items: PRODUCTS };
  if (!active.services) return null;

  const items = SERVICES_BY_TYPE[businessType];
  return items ? { kind: "services", items } : null;
}

/** "3 productos de ejemplo" / "3 servicios de ejemplo", para la copy del botón. */
export function sampleCatalogLabel(catalog: SampleCatalog): string {
  const noun = catalog.kind === "products" ? "productos" : "servicios";
  return `${catalog.items.length} ${noun} de ejemplo`;
}
