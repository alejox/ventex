"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { IconShoppingCart, IconWallet, IconTrendingUp, IconSearch } from "@/app/assets/icons/DashboardIcons";
import { usePrintSettingsStore } from "@/stores/print-settings.store";
import { normalizeReceiptSettings } from "@/lib/receipt-settings";
import { useSettingsStore } from "@/stores/settings.store";
import { useSalesStore } from "@/stores/sales.store";
import {
  SALES_PERIODS,
  SALES_PAGE_SIZE,
  resolvePeriod,
  salesExportColumns,
  salesTaxColumnVisible,
  saleCreditOwed,
  fetchItemFilterOptions,
  hasItemFilter,
  itemFilterFromOption,
  NO_ITEM_FILTER,
  type ItemFilterOptions,
  type SaleListItem,
  type SaleVoidImpact,
} from "@/services/sales.service";
import { Select } from "@/components/ui/Select";
import { displayQty, formatQty } from "@/lib/stock";
import { COLOMBIA_TRANSFER_METHODS, getTransferMethodName } from "@/config/transferMethods";
import { getCardMethodName } from "@/config/cardMethods";
import { DataTable, type DataColumn } from "@/components/DataTable";
import { CollectionEmpty, CollectionError, CollectionFilteredEmpty, CollectionLoading } from "@/components/CollectionState";
import type { MoneyFormatter } from "@/lib/money";
import { subMoney } from "@/lib/money-sum";
import { creditBySale } from "@/lib/sale-payments";
import { openDrawerForCash } from "@/lib/ventex-cajon-cash";
import { useFormatMoney } from "@/lib/useMoney";
import { notifySuccess, notifyWarning } from "@/lib/notifications";
import { PosReceipt } from "@/components/PosReceipt";
import { buildReceiptFromSale } from "@/lib/receipt";
import { downloadCsv, downloadXlsx, exportFilename, inclusiveEnd, sheet } from "@/lib/export";
import { toISODate, todayISO } from "@/lib/date";
import { ExportButtons } from "@/components/ui/ExportButtons";
import { Modal } from "@/components/ui/Modal";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { saleTaxLabel } from "@/lib/sale-tax";
import { creditStanding, parseSaleNumberQuery } from "@/lib/sale-search";

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString("es-CO", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const PAYMENT_LABELS: Record<string, string> = {
  efectivo: "Efectivo",
  tarjeta: "Datáfono",
  transferencia: "Transferencia",
  credito: "Crédito / Fiado",
  split: "Pago dividido",
};

/**
 * Etiqueta del medio de pago con su detalle: "Transferencia (Nequi)",
 * "Datáfono (Bold)". Una sola definición para la tabla y para el detalle de la
 * venta, que antes repetían la misma expresión ternaria.
 */
function paymentLabelOf(
  paymentMethod: string,
  transferMethod: string | null,
  cardMethod: string | null,
): string {
  const label = PAYMENT_LABELS[paymentMethod] ?? paymentMethod;
  if (paymentMethod === "transferencia" && transferMethod) {
    return `${label} (${getTransferMethodName(transferMethod)})`;
  }
  if (paymentMethod === "tarjeta" && cardMethod) {
    return `${label} (${getCardMethodName(cardMethod)})`;
  }
  return label;
}

const PAYMENT_FILTERS = [
  { value: "", label: "Todos" },
  { value: "efectivo", label: "Efectivo" },
  { value: "tarjeta", label: "Datáfono" },
  { value: "transferencia", label: "Transferencia" },
  { value: "credito", label: "Crédito / Fiado" },
] as const;

const STATUS_STYLES: Record<string, string> = {
  completed: "bg-success/10 text-success border-success/20",
  refunded: "bg-warning/10 text-warning border-warning/20",
  void: "bg-error-container/20 text-error-dim border-error-container/30",
};

const STATUS_LABELS: Record<string, string> = {
  completed: "Completada",
  refunded: "Reembolsada",
  void: "Anulada",
};

/**
 * Cuánto de cada venta fue del ítem filtrado.
 *
 * Es una columna aparte de "Total" y no un reemplazo: las dos preguntas son
 * legítimas y distintas. Ponerlas juntas es lo que deja ver, de un vistazo, que
 * la venta #8 fue de $1.060.726 y que de la gaseosa filtrada solo hubo $3.000.
 */
const itemColumn = (etiqueta: string, formatMoney: MoneyFormatter): DataColumn<SaleListItem> => ({
  header: etiqueta,
  align: "right",
  mobile: "field",
  sortKey: "delItem",
  sortValue: (s) => s.item_total,
  className: "font-semibold text-primary tabular-nums",
  // El monto arriba y las unidades abajo, y NO "4 × $12.000": esa forma se lee
  // como "cuatro a doce mil cada uno", que son $48.000 que nadie cobró.
  cell: (s) => (
    <>
      <div className="tabular-nums">{formatMoney(s.item_total)}</div>
      <div className="text-[11px] font-normal text-on-surface-variant/70">
        {formatQty(s.item_units)} u
      </div>
    </>
  ),
});

/** Columnas fijas; el formateador trae la moneda del negocio. */
const saleColumns = (formatMoney: MoneyFormatter): DataColumn<SaleListItem>[] => [
  {
    header: "Cliente",
    mobile: "title",
    sortKey: "cliente",
    className: "font-medium text-on-surface",
    cell: (s) => s.customer_name ?? "De Paso",
  },
  {
    header: "Fecha",
    mobile: "subtitle",
    sortKey: "fecha",
    className: "text-on-surface-variant",
    cell: (s) => formatDate(s.created_at),
  },
  {
    header: "Total",
    align: "right",
    mobile: "trailing",
    sortKey: "total",
    className: "font-bold text-on-surface",
    cell: (s) => formatMoney(s.total),
  },
  {
    header: "Estado",
    mobile: "badge",
    cell: (s) => (
      <span className={`inline-flex px-2.5 py-1 rounded-md text-[11px] font-bold border ${STATUS_STYLES[s.status] ?? ""}`}>
        {STATUS_LABELS[s.status] ?? s.status}
      </span>
    ),
  },
  {
    header: "N.º",
    sortKey: "numero",
    className: "pl-6 font-mono text-xs text-on-surface-variant",
    headerClassName: "pl-6",
    cell: (s) => <span className="font-mono text-xs">#{s.sale_number}</span>,
  },
  {
    header: "Artículos",
    align: "center",
    className: "text-on-surface-variant",
    cell: (s) => s.item_count,
  },
  {
    header: "Pago",
    sortKey: "pago",
    className: "text-on-surface-variant",
    // Se ordena por la etiqueta, no por la celda: con el aviso de fiado ya no
    // es un texto.
    sortValue: (s) => paymentLabelOf(s.payment_method, s.transfer_method, s.card_method),
    cell: (s) => <PaymentCell sale={s} formatMoney={formatMoney} />,
  },
];

/** El distintivo ámbar de lo fiado: vendido, pero esa plata no entró. */
const CREDIT_BADGE =
  "inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-bold border bg-warning/10 text-warning border-warning/20 whitespace-nowrap";

/**
 * Medio de pago de la fila. Lo fiado se RESALTA: en una lista de ventas se lee
 * todo como cobrado, y la fiada es justo la que hay que distinguir de un
 * vistazo. Fiada entera → el medio va en ámbar; pago dividido con una parte
 * fiada → se dice cuánto. Una venta anulada no se resalta: ya no debe nada.
 */
function PaymentCell({ sale, formatMoney }: { sale: SaleListItem; formatMoney: MoneyFormatter }) {
  const label = paymentLabelOf(sale.payment_method, sale.transfer_method, sale.card_method);
  const owed = saleCreditOwed(sale);
  if (owed <= 0) return <>{label}</>;
  if (sale.payment_method === "credito") return <span className={CREDIT_BADGE}>{label}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {label}
      <span className={CREDIT_BADGE}>Fiado {formatMoney(owed)}</span>
    </span>
  );
}

/** Las consecuencias de anular, en frases. Vacío = solo el stock. */
function voidImpactLines(impact: SaleVoidImpact | null, formatMoney: MoneyFormatter): string[] {
  if (!impact) return [];
  const lines: string[] = [];
  if (impact.cashRefund > 0) {
    lines.push(
      `Devuelve ${formatMoney(impact.cashRefund)} en efectivo al cliente: sale de la caja del turno en que se cobró si sigue abierto; si no, de tu turno abierto.`,
    );
  }
  if (impact.otherRefund > 0) {
    lines.push(
      `${formatMoney(impact.otherRefund)} se cobraron por datáfono o transferencia: esa devolución hazla por el mismo medio, Ventex no la mueve.`,
    );
  }
  if (impact.creditReleased > 0) {
    lines.push(`Se cancela ${formatMoney(impact.creditReleased)} de saldo fiado del cliente.`);
  }
  if (impact.pointsEarned > 0) {
    lines.push(`Se le quitan al cliente ${impact.pointsEarned} puntos que ganó con esta venta.`);
  }
  if (impact.pointsRedeemed > 0) {
    lines.push(`Se le devuelven al cliente ${impact.pointsRedeemed} puntos que canjeó en esta venta.`);
  }
  for (const reward of impact.rewards) {
    lines.push(`El premio «${reward}» vuelve a quedar disponible para el cliente.`);
  }
  return lines;
}

/**
 * `?venta=1234` (el atajo de Ctrl+K "Abrir la venta N.º 1234"): pone el número
 * en el buscador y limpia la URL para que recargar no repita la búsqueda. En
 * su propio componente dentro de `<Suspense>`, como exige `useSearchParams`.
 */
function SaleNumberParam({ onNumber }: { onNumber: (text: string) => void }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const venta = params.get("venta");
  useEffect(() => {
    if (!venta) return;
    if (parseSaleNumberQuery(venta) != null) onNumber(venta);
    router.replace(pathname, { scroll: false });
  }, [venta, onNumber, router, pathname]);
  return null;
}

export default function SalesPage() {
  const fmtMoney = useFormatMoney();
  const sales = useSalesStore((s) => s.sales);
  const loading = useSalesStore((s) => s.loading);
  const error = useSalesStore((s) => s.error);
  const detail = useSalesStore((s) => s.detail);
  const detailLoading = useSalesStore((s) => s.detailLoading);
  const fetchSales = useSalesStore((s) => s.fetchSales);
  const openDetail = useSalesStore((s) => s.openDetail);
  const closeDetail = useSalesStore((s) => s.closeDetail);
  const voidSale = useSalesStore((s) => s.voidSale);
  const voidImpact = useSalesStore((s) => s.voidImpact);
  const receiptExtras = useSalesStore((s) => s.receiptExtras);
  // Lo que la venta abierta dejó fiado (0 si se cobró toda o está anulada).
  const detailCredit = detail
    ? saleCreditOwed({
        status: detail.status,
        credit_amount:
          creditBySale(
            [detail],
            (receiptExtras?.payments ?? [])
              .filter((p) => p.payment_method === "credito")
              .map((p) => ({ sale_id: detail.id, amount: p.amount })),
          ).get(detail.id) ?? 0,
      })
    : 0;
  const voiding = useSalesStore((s) => s.voiding);
  const voidError = useSalesStore((s) => s.voidError);
  const clearVoidError = useSalesStore((s) => s.clearVoidError);

  const [voidConfirm, setVoidConfirm] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const summary = useSalesStore((s) => s.summary);
  const period = useSalesStore((s) => s.period);
  const customFrom = useSalesStore((s) => s.customFrom);
  const customTo = useSalesStore((s) => s.customTo);
  const setPeriod = useSalesStore((s) => s.setPeriod);
  const setCustomRange = useSalesStore((s) => s.setCustomRange);
  const total = useSalesStore((s) => s.total);
  const page = useSalesStore((s) => s.page);
  const setPage = useSalesStore((s) => s.setPage);
  const customerQuery = useSalesStore((s) => s.customerQuery);
  const setCustomerQuery = useSalesStore((s) => s.setCustomerQuery);
  const paperWidth = usePrintSettingsStore((s) => s.paperWidth);
  const initPrintSettings = usePrintSettingsStore((s) => s.init);
  useEffect(() => { initPrintSettings(); }, [initPrintSettings]);
  const settings = useSettingsStore((s) => s.settings);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const transferMethodsEnabled = settings?.transfer_methods_enabled;
  const paymentMethod = useSalesStore((s) => s.paymentMethod);
  const setPaymentMethod = useSalesStore((s) => s.setPaymentMethod);
  const transferMethod = useSalesStore((s) => s.transferMethod);
  const setTransferMethod = useSalesStore((s) => s.setTransferMethod);
  const itemFilter = useSalesStore((s) => s.itemFilter);
  const setItemFilter = useSalesStore((s) => s.setItemFilter);

  // Opciones de los dos selectores. Se piden una vez: el catálogo no cambia
  // mientras se mira el historial.
  const [opciones, setOpciones] = useState<ItemFilterOptions>({ items: [], categories: [] });
  useEffect(() => {
    fetchItemFilterOptions().then(setOpciones).catch(() => {});
  }, []);

  const filtrandoItem = hasItemFilter(itemFilter);
  const itemElegido = itemFilter.productId
    ? `p:${itemFilter.productId}`
    : itemFilter.serviceId
      ? `s:${itemFilter.serviceId}`
      : "";

  // Elegida una categoría, el selector de ítem se acota a ella: buscar un
  // producto entre cientos es el trabajo que la categoría vino a evitar.
  const itemsDelSelector = useMemo(
    () =>
      itemFilter.categoryId
        ? opciones.items.filter((i) => i.categoryId === itemFilter.categoryId)
        : opciones.items,
    [opciones.items, itemFilter.categoryId],
  );

  const nombreDelItem = useMemo(() => {
    if (itemElegido) return opciones.items.find((i) => i.value === itemElegido)?.label ?? "el ítem";
    if (itemFilter.categoryId)
      return opciones.categories.find((c) => c.id === itemFilter.categoryId)?.name ?? "la categoría";
    return "";
  }, [itemElegido, itemFilter.categoryId, opciones]);

  // La columna del ítem se inserta junto a "Total": el punto de esta pantalla es
  // poder comparar las dos cifras sin mover los ojos por toda la fila.
  const columnas = useMemo(() => {
    const cols = saleColumns(fmtMoney);
    if (!filtrandoItem) return cols;
    const iTotal = cols.findIndex((c) => c.header === "Total");
    cols.splice(iTotal + 1, 0, itemColumn(nombreDelItem ? `De ${nombreDelItem}` : "Del ítem", fmtMoney));
    return cols;
  }, [filtrandoItem, nombreDelItem, fmtMoney]);

  // Lo que se está tecleando, que va por delante de la búsqueda aplicada.
  const [searchInput, setSearchInput] = useState(customerQuery);
  // Un número en el buscador es el N.º de la venta (el del recibo): se busca
  // en todo el historial y el período y los filtros dejan de aplicar.
  const searchedNumber = parseSaleNumberQuery(customerQuery);
  const byNumber = searchedNumber != null;
  const hasActiveFilters =
    period !== "all" || Boolean(customerQuery || paymentMethod || transferMethod) || filtrandoItem;

  // Desde el atajo `?venta=`: va directo al buscador aplicado, sin esperar el
  // debounce de lo que se teclea.
  const searchSaleNumber = useCallback(
    (text: string) => {
      setSearchInput(text);
      void setCustomerQuery(text);
    },
    [setCustomerQuery],
  );

  const clearFilters = () => {
    setPeriod("all");
    setCustomerQuery("");
    setSearchInput("");
    setPaymentMethod("");
    setTransferMethod("");
    setItemFilter(NO_ITEM_FILTER);
  };

  useEffect(() => {
    if (!settings) fetchSettings();
    fetchSales();
  }, [fetchSales, fetchSettings, settings]);

  // Debounce: cada tecla dispararía dos consultas (listado + resumen).
  useEffect(() => {
    if (searchInput === customerQuery) return;
    const timer = setTimeout(() => setCustomerQuery(searchInput), 350);
    return () => clearTimeout(timer);
  }, [searchInput, customerQuery, setCustomerQuery]);

  const closeSaleDetail = () => {
    // Mientras se anula no se cierra: el resultado (éxito o error) se muestra
    // en este mismo modal.
    if (voiding) return;
    closeDetail();
    setVoidConfirm(false);
    setVoidReason("");
  };

  // Esc cierra el detalle, igual que tocar el fondo.
  const detailOpen = Boolean(detail);
  useEffect(() => {
    if (!detailOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useSalesStore.getState().voiding) return;
      useSalesStore.getState().closeDetail();
      setVoidConfirm(false);
      setVoidReason("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailOpen]);

  // Mismo constructor que usa el POS para reimprimir (`lib/receipt.ts`): el
  // papel sale igual desde las dos pantallas.
  const receipt = useMemo(
    () =>
      detail && receiptExtras
        ? buildReceiptFromSale({
            sale: detail,
            extras: receiptExtras,
            business: settings?.business_profile ?? {},
            // Mismo default que el POS y `create_sale`: sin fila en
            // `settings`, el negocio desglosa IVA.
            includeTax: settings?.include_tax ?? true,
          })
        : null,
    [detail, receiptExtras, settings?.business_profile, settings?.include_tax],
  );

  const confirmVoid = async () => {
    if (!detail || !voidReason.trim()) return;
    const cash = voidImpact?.cashRefund ?? 0;
    const result = await voidSale(detail.id, voidReason);
    if (!result) return;
    setVoidConfirm(false);
    setVoidReason("");
    // Hay que devolverle efectivo al cliente: el cajón se abre solo.
    if ((result.cashRefund || cash) > 0) openDrawerForCash();
    if (result.cashRefundUnrecorded) {
      // El turno de la venta ya cerró y quien anuló no tenía turno abierto: la
      // base anuló igual, pero esa plata no salió de ninguna caja en Ventex.
      notifyWarning(
        `Venta #${detail.sale_number} anulada`,
        `La devolución en efectivo (${fmtMoney(result.cashRefund || cash)}) no quedó registrada en ninguna caja. El stock volvió al inventario.`,
      );
      return;
    }
    notifySuccess(
      `Venta #${detail.sale_number} anulada`,
      cash > 0
        ? `Entrégale ${fmtMoney(cash)} en efectivo al cliente. El stock volvió al inventario.`
        : "El stock volvió al inventario.",
    );
  };

  const fetchExportRows = useSalesStore((s) => s.fetchExportRows);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  /**
   * Exporta TODAS las ventas de los filtros activos (período, cliente, medio
   * de pago, ítem), no solo las 50 de la página: se piden de nuevo, completas.
   */
  const exportSales = async (kind: "csv" | "xlsx") => {
    setExporting(true);
    setExportError(null);
    try {
      const rows = await fetchExportRows();
      const cols = salesExportColumns(
        (s) => paymentLabelOf(s.payment_method, s.transfer_method, s.card_method),
        filtrandoItem ? nombreDelItem || "el ítem" : undefined,
        salesTaxColumnVisible(settings?.include_tax ?? true, rows),
        rows.some((r) => saleCreditOwed(r) > 0),
      );
      const range = resolvePeriod(period, customFrom, customTo);
      const name = exportFilename(
        "ventas",
        kind,
        {
          from: range.from ? toISODate(new Date(range.from)) : null,
          to: range.to ? inclusiveEnd(toISODate(new Date(range.to))) : null,
        },
        todayISO(),
      );
      if (kind === "csv") downloadCsv(name, cols, rows);
      else await downloadXlsx(name, [sheet({ name: "Ventas", columns: cols, rows })]);
    } catch {
      setExportError("No se pudo generar la exportación. Intenta de nuevo.");
    } finally {
      setExporting(false);
    }
  };

  const firstRow = total === 0 ? 0 : page * SALES_PAGE_SIZE + 1;
  const lastRow = Math.min((page + 1) * SALES_PAGE_SIZE, total);

  return (
    <>
    {/* Al reimprimir solo sale el recibo: la pantalla entera se oculta. */}
    <div className="space-y-6 print:hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-on-surface">Historial de Ventas</h1>
          <p className="text-sm text-on-surface-variant mt-1">Consulta las ventas registradas desde el punto de venta.</p>
        </div>
        <ExportButtons disabled={loading || total === 0} busy={exporting} onExport={exportSales} />
      </div>
      {exportError && (
        <p role="alert" className="-mt-3 text-xs text-error">{exportError}</p>
      )}

      <Suspense fallback={null}>
        <SaleNumberParam onNumber={searchSaleNumber} />
      </Suspense>

      {/* Búsqueda por N.º de venta o por cliente. Filtra en el servidor, no
          sobre la página cargada: buscar solo entre 50 filas daría resultados
          que mienten. */}
      <div className="relative max-w-sm">
        <IconSearch className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none" />
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={(e) => {
            // Enter con la venta ya encontrada la abre: número, Enter, y listo.
            if (e.key === "Enter" && byNumber && searchInput === customerQuery && sales.length === 1 && !loading) {
              // Sin esto el mismo Enter sigue de largo: el foco ya pasó al
              // modal y "aprieta" su botón de cerrar.
              e.preventDefault();
              openDetail(sales[0].id);
            }
          }}
          aria-label="Buscar por número de venta o por cliente"
          placeholder="N.º de venta o nombre del cliente…"
          className="w-full pl-10 pr-4 py-2.5 bg-surface-container border border-outline-variant/20 rounded-xl text-sm text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:ring-2 focus:ring-primary/50 transition-shadow"
        />
      </div>

      {byNumber && (
        <p className="text-xs text-on-surface-variant -mt-3" role="status">
          Buscando la venta N.º {searchedNumber} en todo el historial: el período y los demás filtros no
          aplican.{sales.length === 1 && !loading ? " Presiona Enter para abrirla." : ""}
        </p>
      )}

      {customerQuery && !byNumber && (
        <p className="text-xs text-on-surface-variant -mt-3">
          Mostrando solo ventas de clientes que coinciden con «{customerQuery}». Las ventas sin
          cliente asignado (De Paso) quedan fuera.
        </p>
      )}

      {/* Buscando por número no hay período ni filtros que elegir, ni un
          resumen que mostrar: quedarían ahí sin efecto y confundirían. */}
      {!byNumber && (<>
      {/* Período. Manda sobre las tarjetas Y sobre la tabla: los totales salen
          del servidor para el período completo, no de las filas visibles. */}
      <div className="flex flex-wrap items-center gap-2">
        {SALES_PERIODS.map((p) => (
          <button
            key={p.id}
            onClick={() => setPeriod(p.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
              period === p.id
                ? "bg-primary/10 border-primary/40 text-primary"
                : "bg-surface-container border-outline-variant/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Filtro por método de pago */}
      <div className="flex flex-wrap items-center gap-2">
        {PAYMENT_FILTERS.map((f) => (
          <button
            key={f.value}
            onClick={() => setPaymentMethod(f.value)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
              paymentMethod === f.value
                ? "bg-primary/10 border-primary/40 text-primary"
                : "bg-surface-container border-outline-variant/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Filtro por ítem del catálogo. Es lo que convierte esta pantalla en una
          herramienta de análisis: sin él, "¿cómo se vende la gaseosa?" había que
          contestarlo abriendo venta por venta. */}
      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="sm:w-56">
          <label className="block text-xs font-semibold text-on-surface-variant mb-1.5">Categoría</label>
          <Select
            value={itemFilter.categoryId}
            onChange={(e) =>
              // Cambiar de categoría SUELTA el ítem elegido: si no, queda un
              // producto de otra categoría filtrando junto a ella y el resultado
              // es cero ventas sin que se entienda por qué.
              setItemFilter({ ...NO_ITEM_FILTER, categoryId: e.target.value })
            }
          >
            <option value="">Todas las categorías</option>
            {opciones.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="sm:w-72">
          <label className="block text-xs font-semibold text-on-surface-variant mb-1.5">
            Producto o servicio
          </label>
          <Select
            // Con buscador: un catálogo de cientos de productos no se recorre
            // opción por opción, y es exactamente para lo que existe la prop.
            searchable
            searchPlaceholder="Buscar producto o servicio…"
            value={itemElegido}
            onChange={(e) => {
              const elegido = itemFilterFromOption(e.target.value);
              // Sin ítem se vuelve a la categoría sola, que sigue siendo un
              // filtro válido; con ítem, manda el ítem.
              setItemFilter(
                e.target.value
                  ? elegido
                  : { ...NO_ITEM_FILTER, categoryId: itemFilter.categoryId },
              );
            }}
          >
            <option value="">
              {itemFilter.categoryId ? "Todos los de la categoría" : "Todos"}
            </option>
            {itemsDelSelector.map((i) => (
              <option key={i.value} value={i.value}>
                {i.label}
              </option>
            ))}
          </Select>
        </div>

        {filtrandoItem && (
          <button
            type="button"
            onClick={() => setItemFilter(NO_ITEM_FILTER)}
            className="text-xs font-semibold text-primary hover:underline pb-2.5"
          >
            Quitar filtro
          </button>
        )}
      </div>

      {filtrandoItem && (
        <p className="text-xs text-on-surface-variant -mt-3">
          Las tarjetas miden <strong className="text-on-surface">{nombreDelItem}</strong>, no el
          total de las ventas donde aparece. La tabla lista esas ventas completas.
        </p>
      )}

      {/* Sub-filtro por método de transferencia (solo cuando se filtra por Transferencia) */}
      {paymentMethod === "transferencia" && (
        <div className="flex flex-wrap items-center gap-1.5 ml-1">
          <span className="text-[11px] text-on-surface-variant font-semibold mr-1 uppercase tracking-wider">Canal:</span>
          <button
            onClick={() => setTransferMethod("")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              !transferMethod
                ? "bg-primary/10 border-primary/40 text-primary"
                : "bg-surface-container border-outline-variant/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
            }`}
          >
            Todas
          </button>
          {(transferMethodsEnabled ?? ["nequi", "daviplata", "bancolombia"]).map((id) => {
            const m = COLOMBIA_TRANSFER_METHODS.find((x) => x.id === id);
            if (!m) return null;
            return (
            <button
              key={m.id}
              onClick={() => setTransferMethod(m.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                transferMethod === m.id
                  ? "bg-primary/10 border-primary/40 text-primary"
                  : "bg-surface-container border-outline-variant/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
              }`}
            >
              {m.shortName}
            </button>
            );
          })}
        </div>
      )}

      {period === "custom" && (
        <div className="flex flex-wrap items-end gap-3 bg-surface-container rounded-2xl border border-outline-variant/10 p-4">
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1.5">Desde</label>
            <input
              type="date"
              value={customFrom}
              max={customTo || undefined}
              onChange={(e) => setCustomRange(e.target.value, customTo)}
              className="px-3 py-2 bg-surface-container-low border border-outline-variant/20 rounded-xl text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1.5">Hasta</label>
            <input
              type="date"
              value={customTo}
              min={customFrom || undefined}
              onChange={(e) => setCustomRange(customFrom, e.target.value)}
              className="px-3 py-2 bg-surface-container-low border border-outline-variant/20 rounded-xl text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
          </div>
        </div>
      )}

      {/* Tarjetas resumen.
          Con un ítem filtrado CAMBIAN de significado, y es a propósito: medir la
          venta entera cuando se está preguntando por un producto es la trampa
          que esta pantalla tiene que evitar. En esta misma base, filtrar
          "GASEOSA 1.5L" da $1.117.726 en ventas y $12.000 en gaseosa — un factor
          de 93. El aviso de arriba dice cuál de los dos se está mostrando. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {(filtrandoItem
          ? [
              { label: "Unidades vendidas", value: summary ? formatQty(summary.item_units) : "—", tint: "bg-primary/10 text-primary-ink", Icon: IconShoppingCart },
              { label: `Vendido de ${nombreDelItem}`, value: summary ? fmtMoney(summary.item_revenue) : "—", tint: "bg-[#3b82f6]/10 text-[#3b82f6]", Icon: IconWallet },
              { label: "Ventas que lo incluyen", value: summary ? summary.completed_count : "—", tint: "bg-success/10 text-success", Icon: IconWallet },
              { label: "Precio promedio", value: summary ? fmtMoney(summary.item_avg_price) : "—", tint: "bg-warning/10 text-warning", Icon: IconTrendingUp },
            ]
          : [
              { label: "Ventas totales", value: summary ? summary.sales_count : "—", tint: "bg-primary/10 text-primary-ink", Icon: IconShoppingCart },
              { label: "Completadas", value: summary ? summary.completed_count : "—", tint: "bg-success/10 text-success", Icon: IconWallet },
              // "Vendido", no "Ingresos": incluye lo fiado, que no es plata
              // recibida. Si hubo fiado en el período se dice cuánto se cobró.
              {
                label: "Vendido (completadas)",
                value: summary ? fmtMoney(summary.revenue) : "—",
                note:
                  summary && summary.credit_total != null && summary.credit_total > 0
                    ? `Cobrado ${fmtMoney(subMoney(summary.revenue, summary.credit_total))} · Fiado ${fmtMoney(summary.credit_total)}`
                    : undefined,
                tint: "bg-[#3b82f6]/10 text-[#3b82f6]",
                Icon: IconWallet,
              },
              { label: "Ticket promedio", value: summary ? fmtMoney(summary.avg_ticket) : "—", tint: "bg-warning/10 text-warning", Icon: IconTrendingUp },
            ]
        ).map(({ label, value, tint, Icon, note }: { label: string; value: string | number; tint: string; Icon: typeof IconWallet; note?: string }) => (
          <div
            key={label}
            className="bg-surface-container p-5 rounded-2xl border border-outline-variant/10 shadow-sm flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="text-xs text-on-surface-variant font-medium truncate">{label}</p>
              {/* Cifra larga: baja de tamaño en vez de comerse el ícono. */}
              <p className="text-xl lg:text-2xl font-black text-on-surface mt-1 tabular-nums tracking-tight truncate">
                {value}
              </p>
              {note && <p className="text-[11px] text-on-surface-variant mt-0.5">{note}</p>}
            </div>
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${tint}`}>
              <Icon className="w-6 h-6" />
            </div>
          </div>
        ))}
      </div>

      </>)}

      {/* Tabla */}
      <div className="bg-surface-container rounded-3xl border border-outline-variant/10 shadow-sm overflow-hidden">
        {error && <div className="m-5"><CollectionError message={error} onRetry={fetchSales} /></div>}
        {loading ? (
          <CollectionLoading label="Cargando ventas…" />
        ) : sales.length === 0 ? (
          byNumber ? (
            <CollectionFilteredEmpty
              title={`No hay ninguna venta con el N.º ${searchedNumber}`}
              action={{ label: "Limpiar búsqueda", onClick: () => { setSearchInput(""); setCustomerQuery(""); } }}
            />
          ) : hasActiveFilters ? (
            <CollectionFilteredEmpty title="No hay ventas con estos filtros" action={{ label: "Limpiar filtros", onClick: clearFilters }} />
          ) : (
            <CollectionEmpty icon={<IconShoppingCart className="h-8 w-8" />} title="Aún no hay ventas" description="Registra una venta desde el Punto de Venta para verla en este historial." />
          )
        ) : (
          <DataTable
            rows={sales}
            rowKey={(s) => s.id}
            minWidth={820}
            caption="Historial de ventas"
            onRowClick={(s) => openDetail(s.id)}
            columns={columnas}
          />
        )}

        {/* Paginación */}
        {total > SALES_PAGE_SIZE && (
          <div className="flex items-center justify-between gap-4 px-6 py-4 border-t border-outline-variant/10">
            <p className="text-xs text-on-surface-variant">
              {firstRow}–{lastRow} de {total}
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage(page - 1)}
                disabled={page === 0 || loading}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-outline-variant/20 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Anterior
              </button>
              <button
                onClick={() => setPage(page + 1)}
                disabled={lastRow >= total || loading}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-outline-variant/20 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Siguiente
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal de detalle */}
      {detail && (
        <Modal
          open
          onClose={closeSaleDetail}
          title={`Venta #${detail.sale_number}`}
          description={
            <>
              <span className="block text-xs">
                {formatDate(detail.created_at)} · {detail.customer_name ?? "De Paso"}
              </span>
              {/* Quién atendió. Se muestra solo si hay alguien atribuido: un
                  "Atendido por: —" no le dice nada al dueño. */}
              {detail.staff_name && (
                <span className="block text-xs mt-0.5">
                  Atendido por: <span className="font-semibold text-on-surface">{detail.staff_name}</span>
                </span>
              )}
            </>
          }
          bodyClassName="border-t border-outline-variant/10"
        >
            {/* Reimprimir solo una venta vigente: el recibo de una anulada
                se leería como un comprobante válido. */}
            {detail.status === "completed" && receipt && (
              <div className="px-6 pt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest transition-colors"
                >
                  Reimprimir
                </button>
              </div>
            )}

            {detailLoading ? (
              <div className="p-12 text-center text-sm text-on-surface-variant">Cargando detalle…</div>
            ) : (
              <div className="p-6 space-y-5">
                <div className="space-y-3">
                  {detail.items.map((item) => (
                    <div key={item.id} className="flex justify-between items-start gap-3">
                      <div>
                        <p className="text-sm font-medium text-on-surface">{item.product_name}</p>
                        <p className="text-[11px] text-on-surface-variant mt-0.5">
                          {displayQty(item.quantity)} × {fmtMoney(item.unit_price)}
                          {item.unit_kind === "package"
                            ? ` · Caja x${item.units_per_item} u. (${item.quantity * item.units_per_item} uds.)`
                            : item.sku
                              ? ` · ${item.sku}`
                              : ""}
                        </p>
                        {/* El vendedor por línea solo se nombra cuando difiere
                            del de la cabecera: repetirlo en cada ítem no aporta
                            y esconde el caso que sí importa. La comisión se
                            muestra siempre que exista, porque es plata. */}
                        {(item.staff_name && item.staff_name !== detail.staff_name) || item.commission_amount > 0 ? (
                          <p className="text-[11px] text-on-surface-variant mt-0.5">
                            {item.staff_name && item.staff_name !== detail.staff_name && (
                              <span>Vendió: {item.staff_name}</span>
                            )}
                            {item.staff_name && item.staff_name !== detail.staff_name && item.commission_amount > 0 && " · "}
                            {item.commission_amount > 0 && (
                              <>
                                <span className="text-success font-medium">
                                  Comisión {fmtMoney(item.commission_amount)}
                                </span>
                                {/* Si la comisión ya se liquidó, anular esta
                                    venta implica plata que ya salió: decirlo acá
                                    es lo que evita el descuadre silencioso. */}
                                <span className={item.commission_settlement_id ? "text-success" : "text-warning"}>
                                  {item.commission_settlement_id ? " · pagada" : " · sin liquidar"}
                                </span>
                              </>
                            )}
                          </p>
                        ) : null}
                      </div>
                      <span className="text-sm font-bold text-on-surface shrink-0">{fmtMoney(item.line_total)}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-4 border-t border-outline-variant/10 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-on-surface-variant">Subtotal</span>
                    <span className="text-on-surface font-medium">{fmtMoney(detail.subtotal)}</span>
                  </div>
                  {detail.discount_amount > 0 && (
                    <div className="flex justify-between text-sm">
                      <span className="text-on-surface-variant">Descuento</span>
                      <span className="text-success font-medium">-{fmtMoney(detail.discount_amount)}</span>
                    </div>
                  )}
                  {/* Sin IVA en el negocio no se habla de impuesto, salvo que esta
                      venta (vieja) lo haya cobrado de verdad. */}
                  {((settings?.include_tax ?? true) || Number(detail.tax_amount) > 0) && (
                    <div className="flex justify-between text-sm">
                      <span className="text-on-surface-variant">{saleTaxLabel(detail.tax_rate, detail.items.map((i) => i.tax_rate))}</span>
                      <span className="text-on-surface font-medium">{fmtMoney(detail.tax_amount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center pt-3 border-t border-outline-variant/10">
                    <span className="text-base font-bold text-on-surface">Total</span>
                    <span className="text-2xl font-black text-primary-ink">{fmtMoney(detail.total)}</span>
                  </div>
                </div>

                <div className="flex justify-between gap-3 text-xs text-on-surface-variant">
                  <span>
                    Pago: {paymentLabelOf(detail.payment_method, detail.transfer_method, detail.card_method)}
                    {/* En un pago dividido el medio solo no dice nada: se
                        muestra cuánto entró por cada uno. */}
                    {detail.payment_method === "split" && (receiptExtras?.payments.length ?? 0) > 0 && (
                      <span className="block mt-0.5">
                        {receiptExtras!.payments
                          .map((p) => `${paymentLabelOf(p.payment_method, p.transfer_method, p.card_method)} ${fmtMoney(p.amount)}`)
                          .join(" · ")}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0">{STATUS_LABELS[detail.status] ?? detail.status}</span>
                </div>
                {detailCredit > 0 && (
                  <div className="rounded-xl border border-warning/20 bg-warning/10 px-3 py-2 text-xs text-on-surface space-y-1">
                    <p>
                      <span className="font-bold text-warning">Fiado {fmtMoney(detailCredit)}.</span>{" "}
                      {detailCredit < detail.total
                        ? "Esa parte no entró a caja al vender: quedó en la cuenta del cliente."
                        : "No entró a caja al vender: quedó en la cuenta del cliente."}
                    </p>
                    {/* "¿Ya me pagaron?" Los abonos bajan el saldo del cliente,
                        no una venta puntual: lo que se puede decir con certeza
                        es cuánto debe HOY. */}
                    {creditStanding(receiptExtras?.customerBalance) === "settled" && (
                      <p>
                        <span className="font-bold text-success">Ya está paga:</span>{" "}
                        {detail.customer_name ?? "el cliente"} hoy no debe nada.
                      </p>
                    )}
                    {creditStanding(receiptExtras?.customerBalance) === "owes" && (
                      <p>
                        Hoy {detail.customer_name ?? "el cliente"} debe en total{" "}
                        <span className="font-bold">{fmtMoney(receiptExtras?.customerBalance ?? 0)}</span> (puede incluir
                        otras ventas).{" "}
                        <Link href="/dashboard/credits" className="font-semibold text-primary-ink underline-offset-2 hover:underline">
                          Ver cuentas por cobrar
                        </Link>
                      </p>
                    )}
                  </div>
                )}
                {detail.status === "completed" && detailCredit === 0 && !detailLoading && (
                  <p className="rounded-xl border border-success/20 bg-success/10 px-3 py-2 text-xs text-on-surface">
                    <span className="font-bold text-success">Cobrada.</span>{" "}
                    {Number(detail.total) > 0
                      ? "Toda la venta se pagó al momento de vender."
                      : "Venta de total cero: no había nada que cobrar."}
                  </p>
                )}
                {detail.status !== "completed" && !detailLoading && (
                  <p className="rounded-xl border border-outline-variant/20 bg-surface-container-low px-3 py-2 text-xs text-on-surface-variant">
                    Esta venta está {(STATUS_LABELS[detail.status] ?? detail.status).toLowerCase()}: no cuenta como vendida ni
                    como deuda.
                  </p>
                )}

                {detail.status === "completed" && (
                  <div className="pt-3 border-t border-outline-variant/10">
                    {voidConfirm ? (
                      <div className="space-y-3">
                        <p className="text-sm text-on-surface font-medium">
                          ¿Anular esta venta?
                        </p>
                        <ul className="text-xs text-on-surface-variant space-y-1 list-disc pl-4">
                          <li>Se devuelve el stock al inventario. Esta acción no se puede deshacer.</li>
                          {voidImpactLines(voidImpact, fmtMoney).map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                        {/* La comisión ya liquidada NO se reversa sola: esa plata
                            ya se le entregó a la persona. Anular igual es válido
                            —la venta puede estar mal de verdad—, pero el dueño
                            tiene que saber que queda un saldo a favor suyo. */}
                        {voidImpact && voidImpact.paidCommission > 0 && (
                          <p role="alert" className="text-xs rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-on-surface">
                            <strong className="font-bold">Ojo:</strong> {fmtMoney(voidImpact.paidCommission)} de comisión de
                            esta venta ya se liquidaron y se pagaron. Anularla no devuelve ese dinero:
                            descuéntalo en la próxima liquidación.
                          </p>
                        )}
                        <div>
                          <label htmlFor="void-reason" className="block text-xs font-semibold text-on-surface mb-1.5">
                            Motivo de la anulación <span className="text-error">*</span>
                          </label>
                          <textarea
                            id="void-reason"
                            rows={2}
                            maxLength={300}
                            value={voidReason}
                            onChange={(e) => {
                              setVoidReason(e.target.value);
                              if (voidError) clearVoidError();
                            }}
                            placeholder="Ej.: cobro duplicado, el cliente devolvió el producto…"
                            className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2 px-3 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-none placeholder:text-on-surface-variant/50"
                          />
                        </div>
                        {/* El error va ACÁ y no en la tabla: detrás del modal
                            no se veía y la anulación parecía no hacer nada. */}
                        {voidError && (
                          <p role="alert" className="text-xs rounded-lg border border-error-container/30 bg-error-container/20 px-3 py-2 text-error-dim">
                            No se pudo anular: {voidError}
                          </p>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={confirmVoid}
                            disabled={voiding || !voidReason.trim()}
                            className="px-4 py-2 rounded-xl text-xs font-bold bg-error-container/20 text-error hover:bg-error hover:text-on-error transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {voiding ? "Anulando…" : "Sí, anular venta"}
                          </button>
                          <button
                            type="button"
                            disabled={voiding}
                            onClick={() => {
                              setVoidConfirm(false);
                              setVoidReason("");
                              clearVoidError();
                            }}
                            className="px-4 py-2 rounded-xl text-xs font-semibold bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors disabled:opacity-50"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setVoidConfirm(true)}
                        className="w-full py-2.5 rounded-xl text-xs font-bold border border-error-container/30 text-error hover:bg-error hover:text-on-error transition-colors"
                      >
                        Anular venta
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
        </Modal>
      )}
    </div>
    <PosReceipt data={receipt} settings={normalizeReceiptSettings(settings?.business_profile.receiptSettings)} paperWidth={paperWidth} />
    </>
  );
}
