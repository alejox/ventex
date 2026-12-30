"use client";

import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { IconPlus, IconTrash } from "@/app/assets/icons/DashboardIcons";
import { Select } from "@/components/ui/Select";
import { ProductModal } from "@/components/ProductModal";
import { DistributorQuickModal } from "@/components/DistributorQuickModal";
import { CategoryQuickModal } from "@/components/CategoryQuickModal";
import { useInventoryStore } from "@/stores/inventory.store";
import { useDistributorsStore } from "@/stores/distributors.store";
import { usePurchasesStore } from "@/stores/purchases.store";
import { useProfile } from "@/components/ProfileProvider";
import { can } from "@/lib/permissions";
import { useBusinessTax } from "@/lib/useBusinessTax";
import { purchaseLineTax, purchaseTotalsByLine } from "@/lib/purchase-totals";
import { toCents, fromCents } from "@/lib/money-sum";
import { icuiRateFor, icuiAmountFor } from "@/lib/icui";
import { bestOtherPrice, purchaseLineUnitCost, type DistributorPrice } from "@/lib/price-comparison";
import type { Product } from "@/services/inventory.service";
import { getUnitCost, isActiveProduct, isServiceItem, tracksStock } from "@/services/inventory.service";
import { needsRestock } from "@/lib/stock";
import type { PurchaseInvoice } from "@/services/purchases.service";
import { totalUnitsOf, lineTotalOf } from "@/services/purchases.service";
import { fetchProductPricesByDistributor } from "@/services/purchases.service";
import { useFormatMoney } from "@/lib/useMoney";
import { toMessage } from "@/lib/errors";
import { useSearchParam } from "@/lib/useUrlState";
import { isSafeNext } from "@/lib/safe-next";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import {
  validatePurchaseForm,
  hasErrors,
  lineFieldId,
  FIELD_IDS,
  applyLastPurchase,
  hasFilledLines,
  vatRateLabel,
  vatRateOptions,
} from "../purchase-form-validation";
import { useUnsavedChangesGuard } from "@/lib/unsaved-changes";

/** Fecha de hoy en horario local. `toISOString()` da UTC y adelanta un día por la tarde. */
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface PurchaseLineForm {
  product_id: string;
  product_name: string;
  description: string;
  /** Cajas recibidas. */
  package_quantity: number;
  /** Unidades sueltas recibidas, ADEMÁS de las cajas. */
  loose_quantity: number;
  /**
   * Costo de UNA unidad suelta.
   *
   * Independiente de `package_price`: son dos campos libres. El proveedor cobra
   * la caja a un precio y la unidad suelta a otro, y derivar uno del otro
   * inventaría un número que nadie facturó.
   */
  unit_price: number;
  /** Costo de UNA caja. Solo aplica si el producto tiene `units_per_package > 1`. */
  package_price: number;
  /** Unidades por caja que se congelan en la línea al guardar. */
  units_per_package: number;
  /** Snapshot del flag del producto: aporta (o no) al ICUI de la compra. */
  icui_applies?: boolean;
  /** Descuento individual de la línea, restado de su total. */
  discount_amount: number;
  /**
   * Tasa de IVA de ESTA línea (0..1; 0 = exenta). Al elegir producto hereda
   * `product.tax_rate ?? tasa del negocio`, y se puede cambiar a mano: una
   * misma factura de proveedor mezcla productos con 19 %, 5 % y exentos.
   */
  tax_rate: number;
}

interface DropdownRect {
  top: number;
  left: number;
  width: number;
  /** Si se abre hacia arriba porque abajo no entraba. */
  up: boolean;
}

/** Alto estimado del panel, para decidir hacia qué lado abrirlo. */
const PANEL_MAX_HEIGHT = 268;

function rectFor(el: HTMLElement): DropdownRect {
  const box = el.getBoundingClientRect();
  const below = window.innerHeight - box.bottom;
  const up = below < PANEL_MAX_HEIGHT && box.top > below;
  return {
    top: up ? box.top - PANEL_MAX_HEIGHT - 4 : box.bottom + 4,
    left: box.left,
    width: box.width,
    up,
  };
}

/** Una fila vacía. Arranca con la tasa de IVA del negocio; elegir producto la re-deriva. */
const emptyLine = (taxRate: number): PurchaseLineForm => ({
  product_id: "",
  product_name: "",
  description: "",
  package_quantity: 0,
  loose_quantity: 1,
  unit_price: 0,
  package_price: 0,
  units_per_package: 1,
  icui_applies: false,
  discount_amount: 0,
  tax_rate: taxRate,
});

interface PurchaseFormProps {
  /** `null` para un alta; la factura cuando se está editando. */
  editingInvoice: PurchaseInvoice | null;
  initialLines: PurchaseLineForm[];
}

const inputClass =
  "w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-3 text-base lg:text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/40";
const labelClass = "text-[13px] font-semibold text-on-surface block mb-1.5";
const cellClass =
  "w-full bg-surface-container-lowest border border-outline-variant/30 rounded-lg py-2 px-2.5 text-base lg:text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/40";

/**
 * Alta y edición de una compra, a página completa.
 *
 * Es una página y no un modal porque una factura de compra no es un formulario
 * corto: cabecera, proveedor, N líneas de producto, notas y totales. En un modal
 * con scroll propio los totales quedan fuera de la vista justo cuando se cargan
 * las líneas, que es el momento en que hay que mirarlos.
 */
export function PurchaseForm({ editingInvoice, initialLines }: PurchaseFormProps) {
  const fmtMoney = useFormatMoney();
  const router = useRouter();

  const distributors = useDistributorsStore((s) => s.distributors);
  const products = useInventoryStore((s) => s.products);
  const fetchInventory = useInventoryStore((s) => s.fetchInventory);
  const fetchDistributors = useDistributorsStore((s) => s.fetchDistributors);

  const submitting = usePurchasesStore((s) => s.submitting);
  const error = usePurchasesStore((s) => s.error);
  const createInvoice = usePurchasesStore((s) => s.createInvoice);
  const updateInvoice = usePurchasesStore((s) => s.updateInvoice);
  const fetchLastPurchase = usePurchasesStore((s) => s.fetchLastPurchase);
  const { confirm, dialog: confirmDialog } = useConfirm();
  // Vuelve al listado TAL COMO ESTABA (filtros, búsqueda, página). Solo rutas
  // del propio listado: el parámetro viene de la URL y no se sigue a ciegas.
  const backParam = useSearchParam("back");
  const backTo =
    backParam && isSafeNext(backParam) && backParam.startsWith("/dashboard/purchases")
      ? backParam
      : "/dashboard/purchases";

  const profile = useProfile();
  const canSeeCosts = can(profile, "inventory_costs");
  const isTienda = profile?.businessType === "tienda";
  const {
    rawRate: businessTaxRate,
    icuiRate: businessIcuiRate,
    icuiPercentLabel,
  } = useBusinessTax();

  const [distributorId, setDistributorId] = useState(editingInvoice?.distributor_id ?? "");
  const [issueDate, setIssueDate] = useState(() => editingInvoice?.issue_date ?? todayISO());
  const [dueDate, setDueDate] = useState(editingInvoice?.due_date ?? "");
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState(
    editingInvoice?.supplier_invoice_number ?? ""
  );
  const [status, setStatus] = useState(editingInvoice?.status ?? "paid");
  /**
   * El IVA es POR LÍNEA (`PurchaseLineForm.tax_rate`): ya no hay un selector
   * de cabecera que lo aplique al subtotal entero, porque una factura de
   * proveedor mezcla productos gravados y exentos.
   *
   * La tasa de la CABECERA (`invoices.tax_rate`) se sigue guardando como la
   * tasa por defecto de esa compra: editando se conserva la guardada (si el
   * negocio cambió su IVA después, reabrir una compra vieja no se la cambia);
   * en una compra nueva es la configurada. Un negocio no responsable igual
   * PAGA IVA a sus proveedores (ver `useBusinessTax`): por eso `rawRate`.
   */
  const headerTaxRate = editingInvoice ? editingInvoice.tax_rate ?? 0 : businessTaxRate;
  /**
   * ICUI: individual, por producto. El monto se calcula SOLO sobre las líneas
   * cuyo producto tiene `icui_applies`; este selector decide si la compra lleva
   * ICUI (sobre esas líneas) o no. Editando manda lo guardado, como el IVA.
   */
  const [icuiOption, setIcuiOption] = useState(() => {
    if (editingInvoice) return editingInvoice.icui_rate > 0 ? "ICUI" : "Ninguno";
    return "Ninguno";
  });
  const [notes, setNotes] = useState(editingInvoice?.notes ?? "");
  const [lines, setLines] = useState<PurchaseLineForm[]>(
    initialLines.length > 0 ? initialLines : [emptyLine(businessTaxRate)]
  );
  /** Precios por proveedor (historial de compras), para la alerta de "más caro". */
  const [priceRows, setPriceRows] = useState<DistributorPrice[]>([]);

  const [productSearch, setProductSearch] = useState("");
  const [showDropdown, setShowDropdown] = useState<number | null>(null);
  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);
  const productInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [loadingLastPurchase, setLoadingLastPurchase] = useState(false);
  const [distributorDrawerOpen, setDistributorDrawerOpen] = useState(false);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [productModalLineIdx, setProductModalLineIdx] = useState<number | null>(null);
  const productModalLineIdxRef = useRef<number | null>(null);
  /** Después del primer intento de guardar, los errores se recalculan en vivo. */
  const [showErrors, setShowErrors] = useState(false);
  /** Última compra traída, esperando que elijan Reemplazar o Agregar. */
  const [pendingLastLines, setPendingLastLines] = useState<PurchaseLineForm[] | null>(null);
  const [lastPurchaseMessage, setLastPurchaseMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  /** Se levanta al guardar con éxito, para que el aviso de salida no salte. */
  const savedRef = useRef(false);

  const selectedDistributor = distributors.find((d) => d.id === distributorId) ?? null;

  /**
   * D18: ¿hay cambios sin guardar? Se compara contra una foto del estado con
   * el que abrió el formulario (tomada una sola vez, en el primer render).
   */
  const snapshot = JSON.stringify({
    distributorId, issueDate, dueDate, supplierInvoiceNumber, status, icuiOption, notes, lines,
  });
  const [initialSnapshot] = useState(snapshot);
  const dirty = snapshot !== initialSnapshot;
  useUnsavedChangesGuard(dirty);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (savedRef.current) return;
      e.preventDefault();
      // Algunos navegadores lo exigen para mostrar el aviso nativo.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** Volver al listado, preguntando antes si hay algo sin guardar. */
  const leave = async () => {
    if (
      dirty &&
      !(await confirm({
        title: "¿Salir sin guardar?",
        description: "Los cambios de esta compra se van a perder.",
        confirmLabel: "Salir sin guardar",
        cancelLabel: "Seguir editando",
        tone: "danger",
      }))
    ) {
      return;
    }
    router.push(backTo);
  };

  // Identificación y teléfono son un espejo del proveedor elegido, no campos de
  // la compra: se muestran para confirmar que se eligió al proveedor correcto.
  const distributorDocument = selectedDistributor?.rfc_rut
    ? [selectedDistributor.doc_type, selectedDistributor.rfc_rut].filter(Boolean).join(" ") +
      (selectedDistributor.dv ? `-${selectedDistributor.dv}` : "")
    : "";

  const openProductDropdown = (idx: number) => {
    const el = productInputRefs.current[idx];
    if (el) setDropdownRect(rectFor(el));
    setShowDropdown(idx);
    setProductSearch("");
  };

  const closeProductDropdown = () => {
    setShowDropdown(null);
    setDropdownRect(null);
  };

  /**
   * El panel es `fixed`, así que hay que reubicarlo cuando la vista se mueve o
   * queda flotando lejos de su campo. El contenedor que scrollea es el `<main>`
   * del shell, no la ventana: por eso el listener va con `capture: true`, que es
   * la única forma de enterarse del scroll de un descendiente.
   */
  useEffect(() => {
    if (showDropdown === null) return;
    const reposition = () => {
      const el = productInputRefs.current[showDropdown];
      if (el) setDropdownRect(rectFor(el));
    };
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [showDropdown]);

  // Precios por proveedor para la alerta "estás pagando más que otro proveedor".
  // Se leen UNA vez: el historial no cambia mientras cargás la compra.
  useEffect(() => {
    let active = true;
    fetchProductPricesByDistributor()
      .then((rows) => {
        if (active) setPriceRows(rows);
      })
      .catch(() => {
        // La alerta es un extra: si falla, la compra sigue sin ella.
      });
    return () => {
      active = false;
    };
  }, []);

  /** Cómo llama el negocio a la unidad suelta de ese producto ("Unidad", "Litro"…). */
  const unitLabel = (productId: string) =>
    products.find((p) => p.id === productId)?.unit || "Unidad";

  const handleAddLine = () => setLines((prev) => [...prev, emptyLine(businessTaxRate)]);

  /**
   * Inserta una fila JUSTO DEBAJO de aquella cuyo "+" se tocó, no al final.
   * El botón vive en una fila concreta: mandar la nueva al fondo de una lista
   * larga obliga a buscar dónde apareció.
   */
  const handleInsertLineAfter = (idx: number) =>
    setLines((prev) => [...prev.slice(0, idx + 1), emptyLine(businessTaxRate), ...prev.slice(idx + 1)]);

  /**
   * Abre el modal de alta apuntando a la primera fila vacía; si no hay ninguna,
   * agrega una y apunta a esa. Así "Crear producto" siempre deja el producto
   * nuevo cargado en la compra, que es para lo que se lo abre.
   */
  const handleCreateProduct = () => {
    const emptyIdx = lines.findIndex((l) => !l.product_id);
    const targetIdx = emptyIdx === -1 ? lines.length : emptyIdx;
    if (emptyIdx === -1) handleAddLine();
    productModalLineIdxRef.current = targetIdx;
    setProductModalLineIdx(targetIdx);
  };

  const handleRemoveLine = (idx: number) =>
    setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));

  const handleLineChange = (idx: number, field: keyof PurchaseLineForm, value: string | number) =>
    setLines((prev) => prev.map((line, i) => (i === idx ? { ...line, [field]: value } : line)));

  // Una compra ingresa mercadería al inventario. Un servicio no se le compra a
  // un proveedor ni suma existencias, así que no aparece en el selector.
  // Lo archivado tampoco: para volver a comprarlo primero se activa.
  const filteredProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          !isServiceItem(p) &&
          isActiveProduct(p) &&
          (p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
            p.sku.toLowerCase().includes(productSearch.toLowerCase()))
      ),
    [products, productSearch]
  );

  const selectProduct = useCallback((idx: number, product: Product) => {
    setLines((prev) =>
      prev.map((line, i) =>
        i === idx
          ? {
              ...line,
              product_id: product.id,
              product_name: product.name,
              description: line.description || `Compra: ${product.name}`,
              // Valores de arranque tomados del producto, NO un vínculo: el
              // costo de la caja se propone como el unitario por su contenido,
              // y desde ahí cada campo se edita por su cuenta.
              unit_price: getUnitCost(product) || product.price,
              package_price: product.purchase_price ?? product.price,
              units_per_package: Math.max(product.units_per_package ?? 1, 1),
              // ICUI: heredado del flag del producto (individual, por producto).
              icui_applies: product.icui_applies === true,
              // IVA: el del producto si lo tiene (exento, 5 %…); si no, el del negocio.
              tax_rate: product.tax_rate ?? businessTaxRate,
              // Un producto recién elegido arranca sin descuento.
              discount_amount: 0,
            }
          : line
      )
    );
    setShowDropdown(null);
    setProductSearch("");
  }, [businessTaxRate]);


  // El descuento vive en cada línea: el subtotal ya lo descuenta. Acá se suma
  // solo para mostrarlo como total de descuentos.
  const discountsTotal = lines.reduce((s, l) => s + (l.discount_amount || 0), 0);
  // IVA POR LÍNEA, redondeado línea a línea como lo imprime el proveedor
  // (espejo de `recompute_purchase_invoice_totals` en la base).
  const { subtotal, total: ivaTotal } = useMemo(
    () => purchaseTotalsByLine(lines.map((l) => ({ lineTotal: lineTotalOf(l), taxRate: l.tax_rate }))),
    [lines]
  );
  /**
   * IVA desglosado por tasa ("IVA 19 %", "IVA 5 %"), como la factura del
   * proveedor. Se acumula en centavos; las exentas no generan fila.
   */
  const ivaByRate = useMemo(() => {
    const cents = new Map<number, number>();
    for (const l of lines) {
      const rate = l.tax_rate || 0;
      if (rate <= 0) continue;
      cents.set(rate, (cents.get(rate) ?? 0) + toCents(purchaseLineTax(lineTotalOf(l), rate)));
    }
    return [...cents.entries()]
      .sort(([a], [b]) => b - a)
      .map(([rate, c]) => ({ rate, amount: fromCents(c) }));
  }, [lines]);
  // Opciones del selector de IVA: exento, 5 %, la del negocio y cualquier tasa
  // que ya traiga alguna línea (una compra vieja con otra tasa).
  const lineRates = lines.map((l) => l.tax_rate);
  const vatOptions = vatRateOptions(businessTaxRate, [headerTaxRate, ...lineRates]);
  const applyVatToAll = (rate: number) =>
    setLines((prev) => prev.map((l) => ({ ...l, tax_rate: rate })));
  // ICUI: SOLO las líneas de productos marcados. Individual, no sobre el total.
  const icuiMultiplier = icuiRateFor(icuiOption, editingInvoice?.icui_rate, businessIcuiRate);
  // Editando manda la tasa GUARDADA, igual que el IVA; si no, la configurada.
  const icuiLabel =
    editingInvoice && editingInvoice.icui_rate > 0
      ? `${+(editingInvoice.icui_rate * 100).toFixed(2)}%`
      : icuiPercentLabel;
  const icuiBase = useMemo(
    () => lines.filter((l) => l.icui_applies).reduce((s, l) => s + lineTotalOf(l), 0),
    [lines]
  );
  const icuiAmount = icuiAmountFor(icuiBase, icuiMultiplier);
  const total = ivaTotal + icuiAmount;

  // Columnas de la grilla de líneas: en tienda hay una columna extra para el
  // checkbox de ICUI por línea. El descuento por línea va entre costo unidad y
  // observaciones; el IVA por línea, después de observaciones (todos los rubros).
  const lineGridCols = isTienda
    ? "lg:grid-cols-[minmax(0,1.5fr)_80px_115px_90px_115px_90px_minmax(0,1fr)_112px_44px_115px_76px]"
    : "lg:grid-cols-[minmax(0,1.5fr)_80px_115px_90px_115px_90px_minmax(0,1fr)_112px_115px_76px]";

  /**
   * D14: "Última compra" ya no pisa en silencio lo que estaba cargado. Si hay
   * líneas con producto, pregunta Reemplazar o Agregar; y si la lectura falla
   * lo dice (antes un `catch {}` vacío dejaba el botón sin hacer nada).
   */
  const handleLoadLastPurchase = async () => {
    if (!distributorId) return;
    setLoadingLastPurchase(true);
    setLastPurchaseMessage(null);
    try {
      const last = await fetchLastPurchase(distributorId);
      if (!last || last.items.length === 0) {
        setLastPurchaseMessage({ tone: "info", text: "Todavía no hay compras anteriores a este proveedor." });
        return;
      }
      const incoming: PurchaseLineForm[] = last.items.map((i) => ({
        product_id: i.product_id,
        product_name: i.product_name,
        description: `Compra: ${i.product_name}`,
        package_quantity: i.package_quantity,
        loose_quantity: i.loose_quantity,
        unit_price: i.unit_price,
        package_price: i.package_price,
        units_per_package: i.units_per_package,
        discount_amount: i.discount_amount ?? 0,
        // ICUI e IVA re-derivados del producto HOY, no del snapshot de la compra vieja.
        icui_applies: products.find((p) => p.id === i.product_id)?.icui_applies === true,
        tax_rate: products.find((p) => p.id === i.product_id)?.tax_rate ?? businessTaxRate,
      }));
      if (hasFilledLines(lines)) setPendingLastLines(incoming);
      else setLines(applyLastPurchase(lines, incoming, "replace"));
    } catch (e) {
      setLastPurchaseMessage({ tone: "error", text: `No se pudo cargar la última compra: ${toMessage(e)}` });
    } finally {
      setLoadingLastPurchase(false);
    }
  };

  const resolveLastPurchase = (mode: "replace" | "append") => {
    if (pendingLastLines) setLines((prev) => applyLastPurchase(prev, pendingLastLines, mode));
    setPendingLastLines(null);
  };

  /**
   * El N° de factura del proveedor es OBLIGATORIO.
   *
   * Es el único dato que ata esta compra al papel que emitió el proveedor. Sin
   * él, dos compras al mismo proveedor por el mismo monto son indistinguibles:
   * no se puede auditar contra el remito, ni detectar que se cargó dos veces.
   * El `invoice_number` interno no sirve para eso — lo genera Ventex.
   */
  const supplierNumber = supplierInvoiceNumber.trim();

  // D5: Guardar está SIEMPRE activo (salvo mientras guarda). Validar es decir
  // qué falta y dónde, no apagar el botón sin explicación. Y ninguna línea se
  // descarta en silencio: una incompleta es un error que se muestra.
  const validation = validatePurchaseForm({
    supplierNumber,
    distributorId,
    issueDate,
    dueDate,
    subtotal,
    lines,
  });
  const errors = showErrors ? validation : null;
  const lineErrors = (idx: number) => errors?.lines[idx];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (hasErrors(validation)) {
      setShowErrors(true);
      const id = validation.firstFieldId;
      // Después del render que pinta los errores.
      requestAnimationFrame(() => {
        const el = id ? document.getElementById(id) : null;
        el?.focus();
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
      return;
    }

    const payload = {
      distributor_id: distributorId,
      issue_date: issueDate,
      supplier_invoice_number: supplierNumber,
      status,
      // `description` es NOT NULL: si no escribieron observación, cae al
      // nombre del producto en vez de romper el insert.
      items: lines.map((l) => ({
        ...l,
        description: l.description || l.product_name,
      })),
      // Tasa por defecto/snapshot de la compra; el IVA real va en cada línea.
      tax_rate: headerTaxRate,
      icui_rate: isTienda ? icuiMultiplier : 0,
      due_date: dueDate,
      notes,
    };

    const ok = editingInvoice
      ? await updateInvoice(editingInvoice.id, payload)
      : await createInvoice(payload);

    if (ok) {
      savedRef.current = true;
      router.push(backTo);
    }
  };

  const errClass = (bad: unknown) => (bad ? " border-error focus:border-error focus:ring-error" : "");

  return (
    <>
      {/* `pb-24`: el botón flotante de Soporte está fijo abajo a la derecha,
          justo donde cae "Guardar". Sin ese colchón lo tapa. */}
      <form onSubmit={handleSubmit} className="flex flex-col gap-5 w-full pb-24 animate-in fade-in duration-500">
        <div>
          <Link
            href={backTo}
            onClick={(e) => {
              if (!dirty) return;
              e.preventDefault();
              leave();
            }}
            className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:text-primary-dim transition-colors"
          >
            <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-4 h-4">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            Compras
          </Link>
          <h1 className="text-2xl font-bold text-on-surface mt-1">
            {editingInvoice ? `Editar compra #${editingInvoice.invoice_number}` : "Nueva compra"}
          </h1>
        </div>

        {error && (
          <div role="alert" className="rounded-xl bg-error-container/20 border border-error-container/30 px-4 py-3 text-sm text-error-dim">
            {error}
          </div>
        )}

        {errors && hasErrors(errors) && (
          <div role="alert" className="rounded-xl bg-error/10 border border-error/30 px-4 py-3 text-sm text-error">
            <p className="font-semibold">
              Revisa {errors.messages.length === 1 ? "este dato" : `estos ${errors.messages.length} datos`} antes de guardar:
            </p>
            <ul className="mt-1 list-disc pl-5 space-y-0.5">
              {errors.messages.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="bg-surface-container-lowest border border-outline-variant/10 rounded-3xl shadow-sm p-4 sm:p-6 space-y-6">
          {/* Cabecera: número de factura del proveedor y fecha */}
          {/* En móvil la etiqueta va ARRIBA: "Factura de compra N°" mide casi el
              ancho de la tarjeta y en fila dejaba el campo cortado contra el borde. */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 min-w-0">
              <label htmlFor="supplier-number" className="text-lg font-semibold text-on-surface sm:shrink-0">
                Factura de compra N°
                <span className="text-error" aria-hidden="true"> *</span>
              </label>
              <input
                id="supplier-number"
                type="text"
                aria-required="true"
                aria-invalid={errors?.supplierNumber ? true : undefined}
                aria-describedby={errors?.supplierNumber ? "supplier-number-error" : undefined}
                value={supplierInvoiceNumber}
                // Se pasa a mayúsculas mientras se escribe. `toUpperCase()` no
                // cambia el largo del texto, así que el cursor no salta.
                onChange={(e) => setSupplierInvoiceNumber(e.target.value.toUpperCase())}
                className={`${inputClass} sm:w-48${errClass(errors?.supplierNumber)}`}
                placeholder="N° del proveedor"
              />
              {errors?.supplierNumber && (
                <p id="supplier-number-error" className="text-xs text-error">{errors.supplierNumber}</p>
              )}
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 min-w-0">
              <label htmlFor="issue-date" className="text-sm font-medium text-on-surface-variant sm:shrink-0">
                Fecha de compra:
              </label>
              <input
                id="issue-date"
                type="date"
                aria-required="true"
                aria-invalid={errors?.issueDate ? true : undefined}
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className={`${inputClass} sm:w-44${errClass(errors?.issueDate)}`}
              />
              {errors?.issueDate && <p className="text-xs text-error">{errors.issueDate}</p>}
            </div>
          </div>

          {/* Información general */}
          <section className="space-y-4">
            <h2 className="text-base font-semibold text-on-surface">Información general</h2>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-1">
                <Select
                  id={FIELD_IDS.distributor}
                  label="Proveedor *"
                  value={distributorId}
                  onChange={(e) => {
                    setDistributorId(e.target.value);
                    setLastPurchaseMessage(null);
                  }}
                  error={errors?.distributor}
                  searchable
                  searchPlaceholder="Buscar proveedor"
                >
                  <option value="">Seleccionar</option>
                  {distributors
                    .filter((d) => d.status === "active" || d.id === distributorId)
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.business_name}
                      </option>
                    ))}
                </Select>
                <div className="flex flex-wrap items-center gap-3 mt-2">
                  <button
                    type="button"
                    onClick={() => setDistributorDrawerOpen(true)}
                    className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:text-primary-dim transition-colors"
                  >
                    <IconPlus className="w-3.5 h-3.5" />
                    Nuevo proveedor
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadLastPurchase}
                    disabled={!distributorId || loadingLastPurchase}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-on-surface-variant hover:text-on-surface transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title={distributorId ? "Cargar los productos de la última compra a este proveedor" : "Elige primero un proveedor"}
                  >
                    <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" className="w-3.5 h-3.5">
                      <polyline points="23 4 23 10 17 10" />
                      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                    </svg>
                    {loadingLastPurchase ? "Cargando…" : "Última compra"}
                  </button>
                </div>
                {lastPurchaseMessage && (
                  <p
                    role={lastPurchaseMessage.tone === "error" ? "alert" : "status"}
                    className={`mt-1.5 text-xs ${lastPurchaseMessage.tone === "error" ? "text-error" : "text-on-surface-variant"}`}
                  >
                    {lastPurchaseMessage.text}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="dist-doc" className={labelClass}>Identificación</label>
                <input
                  id="dist-doc"
                  type="text"
                  readOnly
                  value={distributorDocument}
                  placeholder="—"
                  className={`${inputClass} bg-surface-container-low text-on-surface-variant font-mono cursor-default`}
                />
              </div>

              <div>
                <label htmlFor="dist-phone-view" className={labelClass}>Teléfono</label>
                <input
                  id="dist-phone-view"
                  type="text"
                  readOnly
                  value={selectedDistributor?.phone ?? ""}
                  placeholder="—"
                  className={`${inputClass} bg-surface-container-low text-on-surface-variant cursor-default`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Sin "Anulada": anular devuelve stock y deja movimiento, cosa que
                  este submit no hace. Se anula desde Acciones en el listado. */}
              <Select label="Estado" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="paid">Pagada</option>
                <option value="pending">Pendiente</option>
              </Select>

              <div>
                <label htmlFor="due-date" className={labelClass}>Fecha de vencimiento</label>
                <input
                  id="due-date"
                  type="date"
                  value={dueDate}
                  min={issueDate || undefined}
                  aria-invalid={errors?.dueDate ? true : undefined}
                  onChange={(e) => setDueDate(e.target.value)}
                  className={`${inputClass}${errClass(errors?.dueDate)}`}
                />
                {errors?.dueDate && <p className="mt-1 text-xs text-error">{errors.dueDate}</p>}
              </div>

              {/* Acción, no estado: el IVA vive en cada línea. Esto solo pone
                  la misma tasa en todas de una vez (p. ej. una factura toda
                  exenta) y vuelve a quedar en blanco. */}
              <Select
                label="Aplicar IVA a todas las líneas"
                value=""
                onChange={(e) => {
                  if (e.target.value !== "") applyVatToAll(Number(e.target.value));
                }}
                hint="Cada línea tiene su IVA; aquí lo cambias en todas a la vez."
              >
                <option value="">Elegir tasa…</option>
                {vatOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>

              {/* ICUI: impuesto individual, solo sobre los productos marcados.
                  Se muestra únicamente en tienda, el rubro que maneja alimentos
                  ultraprocesados. */}
              {isTienda && (
                <Select label="ICUI" value={icuiOption} onChange={(e) => setIcuiOption(e.target.value)}>
                  <option value="Ninguno">Ninguno</option>
                  <option value="ICUI">ICUI {icuiLabel}</option>
                </Select>
              )}
            </div>
          </section>

          {/* Productos comprados */}
          <section className="space-y-3">
            {/* "Agregar producto" vive ACÁ ARRIBA, no debajo de la tabla.
                Debajo quedaba justo en la trayectoria del desplegable de la
                última fila y el panel lo tapaba siempre que hubiera lugar hacia
                abajo. Moverlo es lo único que elimina la colisión de raíz;
                achicar el panel o forzarlo hacia arriba solo la corre de lugar. */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-on-surface">Productos comprados</h2>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setCategoryModalOpen(true)}
                  className="text-xs font-semibold text-on-surface-variant hover:text-primary transition-colors"
                >
                  + Categoría
                </button>
                {/* Antes decía "Agregar producto" y agregaba una FILA vacía:
                    dos cosas distintas con el mismo nombre. Ahora este botón
                    crea el producto en el catálogo (abre el modal) y agregar
                    filas es el "+" del final de cada fila, que es donde se lo
                    busca. */}
                <button
                  type="button"
                  onClick={handleCreateProduct}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary hover:bg-primary-dim text-on-primary text-sm font-semibold transition-colors"
                >
                  <IconPlus className="w-4 h-4" />
                  Crear producto
                </button>
              </div>
            </div>

            {/* SIN `overflow-hidden`: recortaba el desplegable de producto, que
                es `absolute` y se sale de la tabla. Es la misma trampa que
                documenta `components/ui/Select.tsx`. Las esquinas superiores
                las redondea la cabecera por su cuenta (15px = 16 del contenedor
                menos su borde de 1px). */}
            <div className="border border-outline-variant/20 rounded-2xl">
              <div className={`hidden lg:grid ${lineGridCols} gap-3 px-3 py-2.5 bg-surface-container-low rounded-t-[15px] border-b border-outline-variant/20 text-xs font-semibold text-on-surface-variant`}>
                <span>Producto</span>
                <span className="text-center">Cajas</span>
                <span className="text-right">Costo caja</span>
                <span className="text-center">Unidades</span>
                <span className="text-right">Costo unidad</span>
                <span className="text-right">Descuento</span>
                <span>Observaciones</span>
                <span>IVA</span>
                {isTienda && <span className="text-center">ICUI</span>}
                <span className="text-right">Total</span>
                <span className="sr-only">Acciones</span>
              </div>

              <div className="divide-y divide-outline-variant/10">
                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className={`grid grid-cols-1 ${lineGridCols} gap-3 p-3 items-start`}
                  >
                    {/* Producto */}
                    <div className="relative min-w-0">
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Producto
                      </span>
                      <div className="relative">
                        <input
                          ref={(el) => {
                            productInputRefs.current[idx] = el;
                          }}
                          id={lineFieldId(idx, "product")}
                          type="text"
                          placeholder="Buscar o seleccionar…"
                          aria-label={`Producto de la línea ${idx + 1}`}
                          aria-invalid={lineErrors(idx)?.product ? true : undefined}
                          value={showDropdown === idx ? productSearch : line.product_name}
                          onFocus={() => openProductDropdown(idx)}
                          onChange={(e) => {
                            setProductSearch(e.target.value);
                            if (showDropdown !== idx) openProductDropdown(idx);
                          }}
                          onBlur={() => setTimeout(closeProductDropdown, 200)}
                          className={`${cellClass} pr-8${errClass(lineErrors(idx)?.product)}`}
                        />
                        <svg
                          aria-hidden="true"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          viewBox="0 0 24 24"
                          className={`pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-on-surface-variant transition-transform ${
                            showDropdown === idx ? "rotate-180" : ""
                          }`}
                        >
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </div>

                      {/* Se abre al hacer foco, NO solo al teclear: un
                          desplegable que no muestra nada al abrirlo parece roto.
                          Con la búsqueda vacía lista el catálogo (recortado).

                          Va por PORTAL a <body> con `position: fixed`, no
                          `absolute` dentro de la fila: así se abre hacia arriba
                          cuando abajo no hay lugar —antes tapaba "Agregar
                          producto" y la etiqueta "Notas"— y ningún `overflow`
                          de un ancestro lo puede recortar. Mismo patrón que
                          `components/ui/Select.tsx`. */}
                      {showDropdown === idx && dropdownRect && createPortal(
                        <div
                          style={{
                            top: dropdownRect.top,
                            left: dropdownRect.left,
                            width: dropdownRect.width,
                            maxHeight: PANEL_MAX_HEIGHT,
                          }}
                          className="fixed z-[120] flex flex-col overflow-hidden bg-surface-container-lowest border border-outline-variant/20 rounded-xl shadow-2xl animate-in fade-in duration-100"
                        >
                          {/* El que scrollea es ESTA lista, no el panel: así el
                              pie "Crear producto" queda afuera del área
                              desplazable y no puede solaparse con la última
                              fila. Antes el pie era `sticky bottom-0` dentro del
                              scroll: un sticky flota por encima del contenido
                              que va tapando, y su fondo opaco lo disimulaba
                              hasta que el hover (`bg-primary/10`) lo reemplazaba
                              por un tinte del 10% y se transparentaba la fila de
                              abajo. */}
                          <div className="min-h-0 flex-1 overflow-y-auto">
                          {products.length === 0 ? (
                            <p className="px-3 py-2 text-xs text-on-surface-variant">
                              Todavía no tienes productos.
                            </p>
                          ) : filteredProducts.length === 0 ? (
                            <p className="px-3 py-2 text-xs text-on-surface-variant">Sin resultados</p>
                          ) : (
                            filteredProducts.slice(0, 10).map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onMouseDown={() => selectProduct(idx, p)}
                                className="w-full text-left px-3 py-2 text-sm text-on-surface hover:bg-surface-container-high transition-colors"
                              >
                                <span className="flex items-center justify-between gap-2">
                                  <span className="font-medium">{p.name}</span>
                                  <span className="text-xs text-on-surface-variant font-mono">{p.sku}</span>
                                </span>
                                <span className="flex items-center gap-3 mt-0.5 text-xs text-on-surface-variant">
                                  <span>
                                    Stock:{" "}
                                    <strong className={needsRestock(p) ? "text-error" : "text-on-surface"}>
                                      {tracksStock(p) ? p.stock_level : "—"}
                                    </strong>
                                  </span>
                                  {canSeeCosts && (
                                    <span>
                                      Compra: <strong className="text-on-surface">{fmtMoney(Number(p.purchase_price ?? 0))}</strong>
                                    </span>
                                  )}
                                  <span>
                                    Venta: <strong className="text-on-surface">{fmtMoney(Number(p.price))}</strong>
                                  </span>
                                </span>
                              </button>
                            ))
                          )}
                          {filteredProducts.length > 10 && (
                            <p className="px-3 py-2 text-[11px] text-on-surface-variant border-t border-outline-variant/10">
                              Mostrando 10 de {filteredProducts.length}. Escribe para filtrar.
                            </p>
                          )}
                          </div>

                          {/* Reemplaza al botón "+" que estaba al lado del campo:
                              se confundía con "Agregar producto", que agrega una
                              FILA. Acá está donde se lo necesita —cuando buscaste
                              y no aparece— y no compite visualmente con nada. */}
                          <button
                            type="button"
                            onMouseDown={() => {
                              productModalLineIdxRef.current = idx;
                              setProductModalLineIdx(idx);
                              closeProductDropdown();
                            }}
                            className="w-full shrink-0 flex items-center gap-2 px-3 py-2.5 text-sm font-semibold text-primary hover:bg-primary/10 transition-colors border-t border-outline-variant/10"
                          >
                            <IconPlus className="w-3.5 h-3.5" />
                            Crear producto{productSearch ? ` "${productSearch}"` : " nuevo"}
                          </button>
                        </div>,
                        document.body,
                      )}

                      {(() => {
                        const le = lineErrors(idx);
                        const msgs = [le?.product, le?.quantity, le?.cost].filter(Boolean);
                        return msgs.length > 0 ? <p className="text-xs text-error mt-1">{msgs.join(" ")}</p> : null;
                      })()}

                      {/* Lo que de verdad entra al inventario. Cajas y sueltas
                          se tipean por separado, pero el stock se mueve en
                          unidades: esa cuenta tiene que estar a la vista ANTES
                          de guardar, no después. */}
                      {line.product_id && line.package_quantity > 0 && line.units_per_package > 1 && (
                        <p className="text-[11px] text-on-surface-variant mt-1">
                          Entran <strong className="text-on-surface">{totalUnitsOf(line)}</strong>{" "}
                          {unitLabel(line.product_id)} ({line.package_quantity} × {line.units_per_package}
                          {line.loose_quantity > 0 ? ` + ${line.loose_quantity}` : ""})
                        </p>
                      )}

                      {/* Alerta de precio: si lo que cargaste sale más caro que
                          el mejor precio de OTRO proveedor, lo avisamos. Solo
                          informa; nunca bloquea. */}
                      {(() => {
                        const cost = purchaseLineUnitCost(line);
                        const best = line.product_id
                          ? bestOtherPrice(priceRows, line.product_id, distributorId)
                          : null;
                        if (cost == null || best == null || cost <= best.unit_cost) return null;
                        return (
                          <p className="text-[11px] text-on-surface-variant mt-1">
                            💡 {best.distributor_name} vende esto a{" "}
                            <strong className="text-on-surface">{fmtMoney(best.unit_cost)}</strong> por unidad.
                          </p>
                        );
                      })()}
                    </div>

                    {/* Cajas: solo tiene sentido si el producto viene por caja */}
                    <div>
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Cajas
                      </span>
                      {line.units_per_package > 1 ? (
                        <input
                          type="number"
                          min={0}
                          step={1}
                          placeholder="0"
                          aria-label={`Cajas de la línea ${idx + 1}`}
                          aria-invalid={lineErrors(idx)?.quantity ? true : undefined}
                          title={`1 caja = ${line.units_per_package} ${unitLabel(line.product_id)}`}
                          value={line.package_quantity || ""}
                          onChange={(e) =>
                            handleLineChange(idx, "package_quantity", Math.max(0, Number(e.target.value)))
                          }
                          className={`${cellClass} text-center`}
                        />
                      ) : (
                        <p className="h-10 flex items-center justify-center text-xs text-on-surface-variant/50">
                          —
                        </p>
                      )}
                    </div>

                    {/* Costo de la caja: SOLO si el producto se creó por caja.
                        Es un campo libre, sin vínculo con el costo unitario: el
                        proveedor cobra la caja a un precio y la unidad suelta a
                        otro, y derivar uno del otro inventaría un número. */}
                    <div>
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Costo caja
                      </span>
                      {line.units_per_package > 1 ? (
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          placeholder="0"
                          id={lineFieldId(idx, "boxcost")}
                          aria-label={`Costo por caja de la línea ${idx + 1}`}
                          aria-invalid={lineErrors(idx)?.cost ? true : undefined}
                          value={line.package_price || ""}
                          onChange={(e) =>
                            handleLineChange(idx, "package_price", Number(e.target.value))
                          }
                          className={`${cellClass} text-right font-mono`}
                        />
                      ) : (
                        <p className="h-10 flex items-center justify-end text-xs text-on-surface-variant/50">
                          —
                        </p>
                      )}
                    </div>

                    {/* Unidades sueltas */}
                    <div>
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Unidades
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        placeholder="0"
                        id={lineFieldId(idx, "qty")}
                        aria-label={`Unidades sueltas de la línea ${idx + 1}`}
                        aria-invalid={lineErrors(idx)?.quantity ? true : undefined}
                        value={line.loose_quantity || ""}
                        onChange={(e) =>
                          handleLineChange(idx, "loose_quantity", Math.max(0, Number(e.target.value)))
                        }
                        className={`${cellClass} text-center${errClass(lineErrors(idx)?.quantity)}`}
                      />
                    </div>

                    {/* Precio, con la aclaración de a QUÉ se refiere */}
                    <div>
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Costo por unidad
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        placeholder="0"
                        id={lineFieldId(idx, "cost")}
                        aria-label={`Costo por unidad de la línea ${idx + 1}`}
                        aria-invalid={lineErrors(idx)?.cost ? true : undefined}
                        value={line.unit_price || ""}
                        onChange={(e) => handleLineChange(idx, "unit_price", Number(e.target.value))}
                        className={`${cellClass} text-right font-mono`}
                      />
                    </div>

                    {/* Descuento individual de la línea */}
                    <div>
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Descuento
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        placeholder="0"
                        id={lineFieldId(idx, "discount")}
                        aria-label={`Descuento de la línea ${idx + 1}`}
                        aria-invalid={lineErrors(idx)?.discount ? true : undefined}
                        value={line.discount_amount || ""}
                        onChange={(e) =>
                          handleLineChange(idx, "discount_amount", Math.max(0, Number(e.target.value)))
                        }
                        className={`${cellClass} text-right font-mono${errClass(lineErrors(idx)?.discount)}`}
                      />
                    </div>

                    {/* Observaciones */}
                    <div className="min-w-0">
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        Observaciones
                      </span>
                      <input
                        type="text"
                        placeholder="Observaciones"
                        aria-label={`Observaciones de la línea ${idx + 1}`}
                        value={line.description}
                        onChange={(e) => handleLineChange(idx, "description", e.target.value)}
                        className={cellClass}
                      />
                    </div>

                    {/* IVA por línea: hereda la tasa del producto (o la del
                        negocio) al elegirlo, y se cambia a mano. Todos los
                        rubros: el IVA no es solo de tienda. */}
                    <div className="min-w-0">
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                        IVA
                      </span>
                      <Select
                        aria-label={`IVA de la línea ${idx + 1}`}
                        value={String(vatOptions.find((o) => Number(o.value) === (line.tax_rate || 0))?.value ?? "0")}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, tax_rate: Number(e.target.value) } : l))
                          )
                        }
                      >
                        {vatOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.value === "0" ? "Exento" : o.label}
                          </option>
                        ))}
                      </Select>
                    </div>

                    {/* ICUI por línea: hereda del flag del producto al elegirlo,
                        pero se puede cambiar a mano (por si el producto se creó
                        sin el flag). Solo tienda. */}
                    {isTienda && (
                      <div>
                        <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant block mb-1">
                          ICUI
                        </span>
                        <div className="flex lg:justify-center items-center lg:h-10">
                          <Switch
                            aria-label={`Aplica ICUI en la línea ${idx + 1}`}
                            checked={line.icui_applies === true}
                            onCheckedChange={(on) =>
                              setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, icui_applies: on } : l)))
                            }
                          />
                        </div>
                      </div>
                    )}

                    {/* Total de la línea */}
                    <div className="flex lg:justify-end items-center lg:h-10">
                      <span className="lg:hidden text-[11px] font-semibold text-on-surface-variant mr-2">
                        Total
                      </span>
                      <span className="text-sm font-semibold text-on-surface font-mono tabular-nums">
                        {fmtMoney(lineTotalOf(line))}
                      </span>
                    </div>

                    {/* Acciones de la fila: agregar otra debajo y quitar esta.
                        El "+" va en TODAS las filas; el basurero desaparece en
                        la última que queda, porque una compra sin ninguna línea
                        no es un estado al que se pueda llegar. */}
                    <div className="flex lg:justify-center items-center gap-1 lg:h-10">
                      <button
                        type="button"
                        onClick={() => handleInsertLineAfter(idx)}
                        className="w-10 h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg text-on-surface-variant hover:text-primary hover:bg-primary/10 transition-colors"
                        aria-label={`Agregar una línea debajo de la ${idx + 1}`}
                        title="Agregar otra línea"
                      >
                        <IconPlus className="w-4 h-4" />
                      </button>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(idx)}
                          className="w-10 h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg text-error hover:bg-error/10 transition-colors"
                          aria-label={`Quitar la línea ${idx + 1}`}
                          title="Quitar esta línea"
                        >
                          <IconTrash className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

          </section>

          {/* Notas + totales */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <div>
              <label htmlFor="purchase-notes" className={labelClass}>Notas</label>
              <textarea
                id="purchase-notes"
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className={`${inputClass} resize-y`}
                placeholder="Condiciones, remisión, quién recibió…"
              />
            </div>

            {/* `role="group"` explícito: `<dl>` no expone un rol estable en el
                árbol de accesibilidad, y sin nombre accesible el panel de
                totales no se puede acotar ni leer con lector de pantalla. */}
            <dl
              role="group"
              aria-label="Totales de la compra"
              className="bg-surface-container-low border border-outline-variant/20 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-4 text-sm">
                <dt className="text-on-surface-variant">Subtotal</dt>
                <dd className="font-mono tabular-nums text-on-surface">{fmtMoney(subtotal)}</dd>
              </div>

              {discountsTotal > 0 && (
                <div className="flex items-center justify-between gap-4 text-sm">
                  <dt className="text-on-surface-variant">Descuentos</dt>
                  <dd className="font-mono tabular-nums text-on-surface">-{fmtMoney(discountsTotal)}</dd>
                </div>
              )}

              {/* Una fila por tasa, como la factura del proveedor. */}
              {ivaByRate.map(({ rate, amount }) => (
                <div key={rate} className="flex items-center justify-between gap-4 text-sm">
                  <dt className="text-on-surface-variant">IVA {vatRateLabel(rate)}</dt>
                  <dd className="font-mono tabular-nums text-on-surface">{fmtMoney(amount)}</dd>
                </div>
              ))}

              {isTienda && icuiMultiplier > 0 && (
                <div className="flex items-center justify-between gap-4 text-sm">
                  <dt className="text-on-surface-variant">ICUI (solo productos marcados)</dt>
                  <dd className="font-mono tabular-nums text-on-surface">{fmtMoney(icuiAmount)}</dd>
                </div>
              )}

              <div className="flex items-center justify-between gap-4 pt-3 border-t border-outline-variant/20">
                <dt className="text-sm font-semibold text-on-surface">Total</dt>
                <dd className="text-xl font-bold text-on-surface font-mono tabular-nums">{fmtMoney(total)}</dd>
              </div>
            </dl>
          </div>
        </div>

        {/* D18: en móvil la barra de acciones queda fija abajo: el formulario es
            largo y "Guardar" no puede quedar a tres pantallas de distancia. */}
        <div className="sticky bottom-0 z-20 -mx-4 sm:mx-0 px-4 py-3 sm:px-0 bg-surface/95 backdrop-blur border-t border-outline-variant/20 lg:static lg:bg-transparent lg:backdrop-blur-none lg:border-0 lg:p-0 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3">
          {dirty && (
            <p className="text-xs text-on-surface-variant sm:mr-auto" aria-live="polite">
              Tienes cambios sin guardar.
            </p>
          )}
          <button
            type="button"
            onClick={leave}
            className="px-6 py-2.5 rounded-xl text-sm font-semibold border border-outline-variant/30 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className="px-8 py-2.5 rounded-xl text-sm font-semibold bg-primary hover:bg-primary-dim text-on-primary transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </form>

      {distributorDrawerOpen && (
        <DistributorQuickModal
          onClose={() => setDistributorDrawerOpen(false)}
          onCreated={(id) => {
            // El drawer ya metió la fila en el store; acá solo la dejamos elegida.
            if (id) setDistributorId(id);
            else fetchDistributors();
          }}
        />
      )}

      {categoryModalOpen && <CategoryQuickModal onClose={() => setCategoryModalOpen(false)} />}

      {confirmDialog}

      <Modal
        open={pendingLastLines !== null}
        onClose={() => setPendingLastLines(null)}
        title="¿Reemplazar o agregar?"
        description={`Ya tienes productos cargados. La última compra a este proveedor trae ${pendingLastLines?.length ?? 0} ${pendingLastLines?.length === 1 ? "línea" : "líneas"}.`}
        size="sm"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="ghost" onClick={() => setPendingLastLines(null)}>Cancelar</Button>
            <Button variant="secondary" onClick={() => resolveLastPurchase("append")}>Agregar a las actuales</Button>
            <Button onClick={() => resolveLastPurchase("replace")}>Reemplazar</Button>
          </div>
        }
      >
        <p className="text-sm text-on-surface-variant">
          <strong className="text-on-surface">Reemplazar</strong> quita las líneas actuales.{" "}
          <strong className="text-on-surface">Agregar</strong> suma las de la última compra debajo de las que ya cargaste.
        </p>
      </Modal>

      {productModalLineIdx !== null && (
        <ProductModal
          onClose={() => {
            setProductModalLineIdx(null);
            productModalLineIdxRef.current = null;
          }}
          onCreated={async (productId, productName) => {
            const idx = productModalLineIdxRef.current;
            productModalLineIdxRef.current = null;
            setProductModalLineIdx(null);

            // Se recarga el catálogo ANTES de llenar la línea, y después se usa
            // el MISMO camino que al elegir de la lista (`selectProduct`).
            //
            // El modal solo devuelve el id y el texto crudo que se tipeó: no el
            // producto guardado. Y `addProduct` normaliza el nombre a mayúsculas
            // (services/inventory.service.ts) y calcula/guarda los costos, así
            // que llenar la línea con lo tipeado la dejaba en minúscula, con
            // costo unidad en 0 y sin unidades por caja — mientras que elegir
            // ese mismo producto de la lista traía todo bien.
            await fetchInventory();
            if (idx === null) return;

            const created = useInventoryStore
              .getState()
              .products.find((p) => p.id === productId);

            if (created) {
              selectProduct(idx, created);
              return;
            }

            // Respaldo: un servicio puede volver sin id utilizable. Al menos
            // queda el nombre, como antes.
            setLines((prev) =>
              prev.map((line, i) =>
                i === idx
                  ? {
                      ...line,
                      product_id: productId,
                      product_name: productName,
                      description: line.description || `Compra: ${productName}`,
                    }
                  : line
              )
            );
          }}
        />
      )}
    </>
  );
}
