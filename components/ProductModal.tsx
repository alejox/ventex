"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useInventoryStore } from "@/stores/inventory.store";
import { CategoryQuickModal } from "@/components/CategoryQuickModal";
import { BarcodeField } from "@/components/BarcodeField";
import { useBarcodeLookup } from "@/lib/useBarcodeLookup";
import { canAutofill, parseQuantityUnit } from "@/lib/autofill";
import { PRODUCT_UNITS, isMeasureUnit } from "@/lib/units";
import { perUnitLabel, unitOptionLabel } from "@/lib/weighed-price";
import { WeighedPriceHint } from "@/components/WeighedPriceHint";
import type { OpenFactsProduct } from "@/services/openfacts.service";
import { useBusinessTax } from "@/lib/useBusinessTax";
import { usePricePair } from "@/lib/usePricePair";
import { createSubmitGuard } from "@/lib/submit-guard";
import { productImageUrl } from "@/lib/product-image";
import { productPriceMultipliers, effectiveProductTaxRate, productTaxLabel } from "@/lib/product-tax";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useProfile } from "@/components/ProfileProvider";
import { notifySuccess } from "@/lib/notifications";
import { useFormatMoney } from "@/lib/useMoney";
import { Modal } from "@/components/ui/Modal";

/**
 * Alta RÁPIDA de un producto. Solo producto.
 *
 * Se abre en dos lugares y los dos son inequívocamente mercadería: al escanear
 * en el inventario un código que no está en el catálogo, y al cargar una línea
 * de compra a un proveedor. Ofrecer "Servicio" acá era un tercer formulario de
 * alta de servicios —más pobre que el de verdad: sin comisión, sin descripción,
 * sin duración editable después— que además escribía el servicio en dos tablas.
 * El alta de servicios vive en /dashboard/inventory/product, que es completa.
 */
interface ProductModalProps {
  onClose: () => void;
  onCreated?: (productId: string, productName: string) => void;
  /** Código ya escaneado: el modal abre con el campo lleno. */
  initialBarcode?: string;
}

function IconInfo(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" {...props}>
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

function IconExternalLink(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" {...props}>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

export function ProductModal({ onClose, onCreated, initialBarcode }: ProductModalProps) {
  const fmtMoney = useFormatMoney();
  const router = useRouter();
  const profile = useProfile();
  const isTienda = profile?.businessType === "tienda";
  const categories = useInventoryStore((s) => s.categories);
  const fetchInventory = useInventoryStore((s) => s.fetchInventory);
  const addProduct = useInventoryStore((s) => s.addProduct);

  useEffect(() => {
    if (categories.length === 0) fetchInventory();
  }, [categories.length, fetchInventory]);

  // La tasa sale de los ajustes del negocio, no de un 19% escrito a mano.
  const { rawRate, includeTax } = useBusinessTax();

  const [name, setName] = useState("");
  const [barcode, setBarcode] = useState(initialBarcode ?? "");
  const [sku, setSku] = useState("");
  const submitGuard = useRef(createSubmitGuard());
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [unit, setUnit] = useState("Unidad");
  const [bodega, setBodega] = useState("Principal");
  const [quantity, setQuantity] = useState("0");
  const [unitsPerPackage, setUnitsPerPackage] = useState("24");
  /** Unidad o caja: define cómo se cuenta el stock y si se ofrece precio de caja. */
  const [presentation, setPresentation] = useState<"unit" | "package">("unit");
  const [icuiApplies, setIcuiApplies] = useState(false);
  /** IVA propio del producto. "" = usa la tasa del negocio (null en la base). */
  const [productTaxRate, setProductTaxRate] = useState("");
  const [packageSellingPrice, setPackageSellingPrice] = useState("");

  /** El stock siempre se guarda en unidades sueltas: una caja son N. */
  const initialStock =
    presentation === "package"
      ? (parseFloat(quantity || "0") || 0) * Math.max(parseInt(unitsPerPackage || "1") || 1, 1)
      : parseFloat(quantity || "0") || 0;

  /**
   * Qué autocompletamos nosotros. Distingue un campo que llenó un escaneo
   * anterior —que se puede reemplazar— de uno que tipeó la persona, que no.
   * Sin esto, el segundo código escaneado no cambiaba nada.
   */
  const autoFilledRef = useRef<{ name?: string; unit?: string; image?: string }>({});

  const handleBarcodeFound = useCallback(
    (product: OpenFactsProduct) => {
      // Foto FIJA de la memoria: cada updater de abajo puede correr dos veces
      // (modo estricto). Decidir contra la memoria viva hacía que la segunda
      // corrida ya no reconociera lo que autocompletamos, y cambiar de código
      // dejaba la ficha con el producto anterior. Ver `barcodeAutofill`.
      const memory = { ...autoFilledRef.current };
      const auto = autoFilledRef.current;

      setName((prev) => {
        if (!product.name || !canAutofill(prev, memory.name)) return prev;
        auto.name = product.name;
        return product.name;
      });

      if (product.quantity) {
        const u = parseQuantityUnit(product.quantity);
        if (u) {
          setUnit((prev) => {
            // "Unidad" es el default del formulario: nadie lo eligió.
            if (prev !== "Unidad" && !canAutofill(prev, memory.unit)) return prev;
            auto.unit = u;
            return u;
          });
        }
      }

      const imageUrl = product.imageUrl;
      if (imageUrl) {
        setImagePreview((prev) => {
          // Si eligió una imagen a mano, `prev` es un blob suyo y no se toca.
          if (!canAutofill(prev, memory.image)) return prev;
          auto.image = imageUrl;
          return imageUrl;
        });
      }
    },
    [],
  );

  const { product: lookedUp, searching } = useBarcodeLookup(barcode, handleBarcodeFound);

  // Base y total, editables por los dos lados: escribir uno recalcula el otro.
  // Sin IVA en el negocio, los precios se guardan tal cual se escriben. La tasa
  // es la del campo "IVA" de abajo (la del producto, o la del negocio), la
  // MISMA que se guarda y que cobra `create_sale`: ya no hay un selector aparte.
  const productRate = productTaxRate === "" ? null : Number(productTaxRate);
  const effectiveRate = effectiveProductTaxRate(productRate, rawRate);
  const { purchase: purchaseMultiplier, selling: taxMultiplier } = productPriceMultipliers({
    includeTax,
    businessRate: rawRate,
    productRate,
  });
  // La tasa va en la clave: cambiar el IVA conserva el TOTAL (precio de
  // vitrina, lo que se guarda) y rehace la base.
  const [packagePrice, setPackagePrice] = usePricePair(purchaseMultiplier, `${includeTax}:${rawRate}:${effectiveRate}`);
  const [unitPrice, setUnitPrice] = usePricePair(taxMultiplier, `${includeTax}:${rawRate}:${effectiveRate}`);
  const taxLabel = productTaxLabel(effectiveRate);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!submitGuard.current.acquire()) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const result = await addProduct(
        {
          name,
          category_id: categoryId,
          distributor_id: "",
          sku,
          barcode,
          package_price: presentation === "package" ? packageSellingPrice : "",
          unit,
          purchase_price: packagePrice.total,
          // Lo que se guarda es SIEMPRE el precio final de vitrina (IVA incluido).
          price: unitPrice.total,
          stock_level: String(initialStock),
          image_url: productImageUrl(imagePreview, !!imageFile),
          has_commission: false,
          commission_type: "percentage",
          commission_value: "",
          icui_applies: icuiApplies,
          tax_rate: productTaxRate === "" ? null : Number(productTaxRate),
          units_per_package: presentation === "package" ? (unitsPerPackage || "1") : "1",
        },
        imageFile,
      );
      if (result) {
        notifySuccess("¡Producto creado con éxito!", "El producto ya está disponible.");
        onCreated?.(typeof result === "string" ? result : "", name);
        onClose();
        return;
      }

      // `addProduct` devuelve `false` y deja el motivo en el store. Sin esto el
      // modal se quedaba mudo: ni mensaje ni cierre. Antes casi no pasaba porque
      // el SKU siempre se autogeneraba (sin colisiones medidas); desde que se
      // puede tipear, chocar con el índice único es un final normal y el usuario
      // tiene que poder leerlo.
      setSubmitError(
        useInventoryStore.getState().error ??
          "No se pudo crear. Revisa los datos e intenta de nuevo.",
      );
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "No se pudo crear. Revisa los datos e intenta de nuevo.");
    } finally {
      submitGuard.current.release();
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Crear nuevo producto"
      size="lg"
      dismissible={false}
      closeOnEscape={false}
      className="max-h-[92dvh] sm:max-h-[88dvh]"
      bodyClassName=""
    >
        <form onSubmit={handleSubmit} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} className="px-6 pb-6 space-y-5">
          {/* Foto. `capture="environment"` hace que el celular abra la cámara
              trasera directo; en escritorio el mismo input abre el explorador. */}
          <label className="flex items-center gap-4 p-3 rounded-2xl border border-dashed border-outline-variant/40 cursor-pointer hover:bg-surface-container-low transition-colors">
              <div className="w-16 h-16 shrink-0 rounded-xl bg-surface-container-high overflow-hidden flex items-center justify-center text-on-surface-variant">
                {imagePreview ? (
                  // eslint-disable-next-line @next/next/no-img-element -- blob local, no pasa por el optimizador
                  <img src={imagePreview} alt="Vista previa del producto" className="w-full h-full object-cover" />
                ) : (
                  <svg fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" className="w-7 h-7">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 0 1 2-2h1.5l1-2h7l1 2H18a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    <circle cx="12" cy="13" r="3.5" />
                  </svg>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-on-surface">
                  {imageFile ? "Cambiar foto" : "Tomar foto del producto"}
                </p>
                <p className="text-xs text-on-surface-variant truncate">
                  {imageFile ? imageFile.name : "Opcional. Se optimiza a WebP antes de subirla."}
                </p>
              </div>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  setImageFile(file);
                  setImagePreview(file ? URL.createObjectURL(file) : "");
                }}
              />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Nombre */}
            <div className="space-y-1.5">
              <label className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                Nombre <span className="text-primary">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-3 text-sm text-on-surface uppercase focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              />
            </div>

            {/* Categoría */}
            <div className="space-y-1.5">
              <label htmlFor="quick-product-category" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                Categoría <IconInfo className="w-4 h-4 text-primary" />
              </label>
              <div className="flex gap-2 items-center">
                <Select
                  id="quick-product-category"
                  containerClassName="flex-1 min-w-0"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  <option value="">Seleccionar</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                  ))}
                </Select>
                <button
                  type="button"
                  onClick={() => setCategoryModalOpen(true)}
                  className="shrink-0 w-11 h-11 flex items-center justify-center rounded-xl bg-primary/10 text-primary hover:bg-primary hover:text-white transition-colors"
                  title="Crear nueva categoría"
                  aria-label="Crear nueva categoría"
                >
                  <svg fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" className="w-4 h-4">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* SKU: opcional PARA EL USUARIO. La columna es NOT NULL con índice
                único por negocio, así que si el campo queda vacío el servicio
                genera uno (`normalizeSku` → `generateSku`, formato PRD-XXXXX). */}
              <div className="space-y-1.5">
                <label htmlFor="quick-product-sku" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                  SKU
                  <span className="text-xs text-on-surface-variant font-normal">(opcional)</span>
                </label>
                <input
                  id="quick-product-sku"
                  type="text"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder="Se genera solo si lo dejas vacío"
                  className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-3 text-sm text-on-surface uppercase placeholder:normal-case focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

            {/* Código de barras: se escanea con la cámara del celular o se
                escribe (los lectores láser de mostrador teclean en el campo). */}
              <div className="space-y-1.5">
                <label htmlFor="product-barcode" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                  Código de barras
                  <span className="text-xs text-on-surface-variant font-normal">(opcional)</span>
                </label>
                <BarcodeField id="product-barcode" value={barcode} onChange={setBarcode} />
                {searching && (
                  <p className="text-xs text-on-surface-variant flex items-center gap-1.5 pt-1">
                    <span className="inline-block w-3 h-3 border-2 border-on-surface-variant/30 border-t-on-surface-variant rounded-full animate-spin" />
                    Buscando en Open Food Facts…
                  </p>
                )}
                {!searching && lookedUp && (
                  <p className="text-xs text-success flex items-center gap-1 pt-1">
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    Info encontrada: {lookedUp.name}
                  </p>
                )}
              </div>

            {/* Unidad de medida */}
            <Select
              label="Unidad de medida"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
            >
              {PRODUCT_UNITS.map((option) => <option key={option} value={option}>{unitOptionLabel(option)}</option>)}
            </Select>

            {/* Bodega */}
            <Select
              label="Bodega"
              value={bodega}
              onChange={(e) => setBodega(e.target.value)}
            >
              <option value="Principal">Principal</option>
            </Select>
          </div>

          {/* Presentación y stock. Mismo lenguaje que el formulario avanzado:
              el stock se cuenta en unidades sueltas y la caja solo dice cuántas
              trae cada una. */}
          <div className="space-y-3">
              <label className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                Presentación y stock inicial <span className="text-primary">*</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div className="flex gap-3 sm:pt-[26px]">
                  {(["unit", "package"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPresentation(mode)}
                      className={`flex-1 py-2 rounded-lg text-xs font-medium border transition-colors ${
                        presentation === mode
                          ? "border-primary text-primary bg-primary/5"
                          : "border-outline-variant/30 text-on-surface-variant hover:bg-surface-container-low"
                      }`}
                    >
                      {mode === "unit" ? "Unidad" : "Caja"}
                    </button>
                  ))}
                </div>

                <div
                  aria-hidden={presentation !== "package"}
                  className={`space-y-1.5 ${presentation === "package" ? "" : "hidden sm:block invisible pointer-events-none"}`}
                >
                    <label htmlFor="quick-units-per-package" className="text-[13px] font-semibold text-on-surface block">
                      Unidades por caja
                    </label>
                    <input
                      id="quick-units-per-package"
                      disabled={presentation !== "package"}
                      type="number"
                      min="1"
                      value={unitsPerPackage}
                      onChange={(e) => setUnitsPerPackage(e.target.value)}
                      className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-3 text-base sm:text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                      placeholder="Ej. 60"
                    />
                </div>
              </div>
          </div>

          {/* ICUI: impuesto saludable, solo para tienda. Mismo switch que la ficha
              avanzada, para que el alta rápida no deje el producto sin marcar. */}
          {isTienda && (
            <div className="flex items-start justify-between gap-4 rounded-2xl border border-outline-variant/15 bg-surface-container-low/50 p-4">
              <div>
                <p id="quick-icui-label" className="text-sm font-semibold text-on-surface">Aplica ICUI</p>
                <p id="quick-icui-help" className="text-xs text-on-surface-variant mt-0.5">
                  Marca los comestibles ultraprocesados (snacks, embutidos, dulces, galletas). Ya viene en tu costo: solo se registra.
                </p>
              </div>
              <Switch
                aria-labelledby="quick-icui-label"
                checked={icuiApplies}
                onCheckedChange={setIcuiApplies}
              />
            </div>
          )}

          {/* IVA del producto: mismo campo que la ficha avanzada. Se usa al
              vender y al comprar (cada línea de compra lo hereda). */}
          <Select
            id="quick-product-tax-rate"
            label="IVA"
            hint="Se aplica al vender, al comprar y en la calculadora de precios."
            value={productTaxRate}
            onChange={(e) => setProductTaxRate(e.target.value)}
          >
            <option value="">Tasa del negocio ({+(rawRate * 100).toFixed(2)} %)</option>
            <option value="0">Exento (0 %)</option>
            <option value="0.05">5 %</option>
            <option value="0.19">19 %</option>
          </Select>

          {/* Sección de precios. Sin IVA en el negocio: compra y venta son un
              campo cada uno, lado a lado desde `sm`, sin base ni selector. */}
          {!includeTax ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
              <div className="space-y-1.5">
                <label htmlFor="quick-purchase-price" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                  Precio de compra{presentation === "package" ? " por caja" : ""} <span className="text-primary">*</span>
                </label>
                <MoneyInput
                  id="quick-purchase-price"
                  value={packagePrice.total}
                  onChange={setPackagePrice.fromTotal}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="quick-selling-price" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                  Precio de venta {perUnitLabel(unit)} <span className="text-primary">*</span>
                </label>
                <MoneyInput
                  id="quick-selling-price"
                  value={unitPrice.total}
                  onChange={setUnitPrice.fromTotal}
                  required
                />
              </div>
              {presentation === "package" && (
                <div className="space-y-1.5 sm:col-start-2">
                  <label htmlFor="package-price" className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                    Precio de venta por caja de {unitsPerPackage || "1"}
                    <span className="text-on-surface-variant font-normal">(opcional)</span>
                  </label>
                  <MoneyInput
                    id="package-price"
                    value={packageSellingPrice}
                    onChange={setPackageSellingPrice}
                    placeholder="Vacío = no se vende por caja"
                  />
                </div>
              )}
            </div>
          ) : (
          <div className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-on-surface">Precio del paquete (compra)</h3>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Escribe en cualquiera de los dos: el otro se calcula solo.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="space-y-1.5 flex-1 w-full">
                  <label className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                    Precio base <span className="text-primary">*</span>
                  </label>
                  <MoneyInput
                    aria-label="Precio base del paquete"
                    value={packagePrice.base}
                    onChange={setPackagePrice.fromBase}
                    required
                  />
                </div>
                <div className="pb-3 text-primary font-bold text-lg hidden sm:block">+</div>
                <div className="space-y-1.5 flex-1 w-full">
                  <span className="flex items-center gap-1 text-sm font-semibold text-on-surface">IVA</span>
                  <p className="py-3 text-sm text-on-surface-variant">
                    {effectiveRate > 0
                      ? `${taxLabel} → ${fmtMoney(Math.max(parseFloat(packagePrice.total || "0") - parseFloat(packagePrice.base || "0"), 0))}`
                      : taxLabel}
                  </p>
                </div>
                <div className="pb-3 text-primary font-bold text-lg hidden sm:block">=</div>
                <div className="space-y-1.5 flex-1 w-full">
                  <label className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                    Total del paquete <span className="text-primary">*</span>
                  </label>
                  <MoneyInput
                    aria-label="Total del paquete con impuestos"
                    value={packagePrice.total}
                    onChange={setPackagePrice.fromTotal}
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-outline-variant/10 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-on-surface">Precio de venta {perUnitLabel(unit)}</h3>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    {effectiveRate > 0
                      ? `El Total es el precio de vitrina: el ${taxLabel} se desglosa hacia atrás.`
                      : "Producto exento de IVA: el precio de vitrina es la base."}
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                  <div className="space-y-1 flex-1 w-full">
                    <label className="flex items-center gap-1 text-xs font-semibold text-on-surface">
                      Precio base
                    </label>
                    <MoneyInput
                      aria-label="Precio base de venta por unidad"
                      value={unitPrice.base}
                      onChange={setUnitPrice.fromBase}
                    />
                  </div>
                  <div className="pb-3 text-primary font-bold text-lg hidden sm:block">+</div>
                  <div className="space-y-1 flex-1 w-full">
                    <label className="flex items-center gap-1 text-xs font-semibold text-on-surface">IVA</label>
                    <div className="pt-3 text-xs text-on-surface-variant">
                      {effectiveRate > 0
                        ? `${taxLabel} → ${fmtMoney(
                            Math.max(parseFloat(unitPrice.total || "0") - parseFloat(unitPrice.base || "0"), 0),
                          )}`
                        : taxLabel}
                    </div>
                  </div>
                  <div className="pb-3 text-primary font-bold text-lg hidden sm:block">=</div>
                  <div className="space-y-1 flex-1 w-full">
                    <label className="flex items-center gap-1 text-xs font-semibold text-on-surface">
                      Total <span className="text-primary">*</span>
                    </label>
                    <MoneyInput
                      aria-label="Precio final de venta por unidad"
                      value={unitPrice.total}
                      onChange={setUnitPrice.fromTotal}
                      required
                    />
                  </div>
                </div>

                {/* Vender también por caja. Solo tiene sentido si el producto
                    se maneja por caja; si no, el campo sobra. */}
                {presentation === "package" && (
                  <div className="space-y-1 pt-3 border-t border-outline-variant/10">
                    <label htmlFor="package-price" className="flex items-center gap-1 text-xs font-semibold text-on-surface">
                      Precio de venta por caja de {unitsPerPackage || "1"}
                      <span className="text-on-surface-variant font-normal">(opcional)</span>
                    </label>
                    <MoneyInput
                      id="package-price"
                      aria-label="Precio de venta por caja"
                      value={packageSellingPrice}
                      onChange={setPackageSellingPrice}
                      placeholder="Vacío = no se vende por caja"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          <WeighedPriceHint unit={unit} price={parseFloat(unitPrice.total || "0") || 0} />

          <div className="space-y-3">
              <div className="grid grid-cols-1 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="quick-quantity" className="text-[13px] font-semibold text-on-surface block">
                    {presentation === "package"
                      ? "Cajas que estás cargando"
                      : isMeasureUnit(unit)
                        ? `Cantidad en stock (${unit})`
                        : "Unidades en stock"}
                  </label>
                  <input
                    id="quick-quantity"
                    type="number"
                    min="0"
                    // Lo que se pesa entra con decimales (12,5 kg); sin `step`
                    // el navegador rechaza todo lo que no sea entero.
                    step={isMeasureUnit(unit) && presentation !== "package" ? "0.001" : "1"}
                    inputMode={isMeasureUnit(unit) ? "decimal" : "numeric"}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    required
                    className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-3 text-base sm:text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                  />
                </div>

              </div>

              {presentation === "package" && (
                <p className="text-sm text-on-surface">
                  Stock inicial: <strong className="font-mono text-primary">{initialStock}</strong> unidades
                  <span className="text-xs text-on-surface-variant font-normal">
                    {" "}({quantity || "0"} × {unitsPerPackage || "1"})
                  </span>
                </p>
              )}
          </div>

          {submitError && (
            <p
              role="alert"
              className="rounded-xl bg-error/10 border border-error/20 px-4 py-3 text-sm text-error"
            >
              {submitError}
            </p>
          )}

          {/* Botones */}
          <div className="pt-6 flex flex-col sm:flex-row justify-between gap-4 border-t border-outline-variant/10">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                onClose();
                router.push("/dashboard/inventory/product");
              }}
              className="px-6 py-3 rounded-xl border border-outline-variant/30 text-sm font-semibold text-on-surface hover:bg-surface-container-low transition-colors flex justify-center items-center gap-2"
            >
              <IconExternalLink className="w-4 h-4" />
              Ir al formulario avanzado
            </button>
            <button
              type="submit"
              disabled={saving}
              aria-busy={saving}
              className="px-8 py-3 rounded-xl bg-primary hover:bg-primary-dim text-white text-sm font-semibold transition-colors flex justify-center items-center"
            >
              Crear producto
            </button>
          </div>
        </form>

      {categoryModalOpen && (
        <CategoryQuickModal
          onClose={() => setCategoryModalOpen(false)}
          onCreated={(id) => setCategoryId(id)}
        />
      )}
    </Modal>
  );
}
