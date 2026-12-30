"use client";

import { useEffect, useState, useMemo, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { IconBox, IconPlus } from "@/app/assets/icons/DashboardIcons";
import { useMovementsStore } from "@/stores/inventory-movements.store";
import { useInventoryStore } from "@/stores/inventory.store";
import { StockAdjustmentModal } from "@/components/StockAdjustmentModal";
import { DataTable, type DataColumn } from "@/components/DataTable";
import { useProfile } from "@/components/ProfileProvider";
import { can } from "@/lib/permissions";
import type { InventoryMovement } from "@/services/inventory-movements.service";
import { CollectionEmpty, CollectionError, CollectionFilteredEmpty, CollectionLoading } from "@/components/CollectionState";
import { getUnitCost } from "@/services/inventory.service";
import { useFormatMoney } from "@/lib/useMoney";
import { displayQty } from "@/lib/stock";
import {
  WITHDRAWAL_REASONS,
  inWithdrawalPeriod,
  movementNoteText,
  movementReason,
  reasonLabel,
  summarizeWithdrawals,
  type WithdrawalPeriod,
  type WithdrawalReason,
} from "@/lib/stock-withdrawal";

const typeLabel: Record<string, string> = {
  in: "Entrada",
  out: "Salida",
  adjust: "Ajuste",
};

const typeColor: Record<string, string> = {
  in: "bg-success/10 text-success",
  out: "bg-error/10 text-error",
  adjust: "bg-amber-100 text-amber-700",
};

/** Origen de cada movimiento, tal como lo escribe la base en `reference_type`. */
const REFERENCE_LABELS: Record<string, string> = {
  purchase: "Compra",
  cancellation: "Anulación de compra",
  manual: "Manual",
  sale: "Venta",
  sale_void: "Anulación de venta",
  production: "Producción",
  production_void: "Anulación de lote",
  recipe_conversion: "Paso a receta",
};

const WITHDRAWAL_PERIODS: { id: WithdrawalPeriod; label: string }[] = [
  { id: "month", label: "Este mes" },
  { id: "previous", label: "Mes anterior" },
  { id: "all", label: "Todo" },
];

const MOVEMENT_COLUMNS: DataColumn<InventoryMovement>[] = [
  {
    header: "Producto",
    mobile: "title",
    className: "font-medium text-on-surface",
    cell: (mov) => (
      <Link
        href={`/dashboard/inventory/movements?product_id=${mov.product_id}`}
        className="hover:text-primary transition-colors"
      >
        {mov.products?.name ?? "—"}
      </Link>
    ),
  },
  {
    header: "Fecha",
    mobile: "subtitle",
    className: "pl-6 text-on-surface-variant whitespace-nowrap",
    headerClassName: "pl-6",
    cell: (mov) =>
      new Date(mov.created_at).toLocaleDateString("es-CO", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
  },
  {
    header: "Cantidad",
    align: "right",
    mobile: "trailing",
    className: "font-semibold font-mono",
    cell: (mov) => (
      <span className="font-mono">
        {mov.type === "in" ? "+" : mov.type === "out" ? "-" : "→"}
        {mov.quantity}
      </span>
    ),
  },
  {
    header: "Tipo",
    align: "center",
    mobile: "badge",
    cell: (mov) => (
      <span className={`text-[11px] font-bold border rounded-md px-2.5 py-1 ${typeColor[mov.type] || ""}`}>
        {typeLabel[mov.type] || mov.type}
      </span>
    ),
  },
  {
    header: "SKU",
    className: "text-on-surface-variant font-mono text-xs",
    cell: (mov) => <span className="font-mono text-xs">{mov.products?.sku ?? "—"}</span>,
  },
  {
    header: "Referencia",
    className: "text-xs text-on-surface-variant font-mono",
    cell: (mov) => {
      const origin = REFERENCE_LABELS[mov.reference_type ?? ""] ?? mov.reference_type ?? "—";
      // Una salida manual con motivo lo dice acá: "Manual" solo no distingue
      // lo que se dañó de lo que se llevó el dueño.
      const reason = movementReason(mov);
      return reason ? <span className="font-sans font-semibold text-on-surface">{reasonLabel(reason)}</span> : origin;
    },
  },
  {
    header: "Responsable",
    className: "text-xs text-on-surface-variant",
    // Los movimientos anteriores a la columna `created_by` no tienen actor: se
    // muestran como "—" en vez de atribuirlos a alguien que quizá no fue.
    cell: (mov) => mov.author?.full_name ?? (mov.created_by ? "Otro usuario" : "—"),
  },
  {
    header: "Notas",
    className: "text-xs text-on-surface-variant max-w-[200px] truncate",
    cell: (mov) => movementNoteText(mov) ?? "—",
  },
];

function MovementsContent() {
  const searchParams = useSearchParams();
  const filterProductId = searchParams.get("product_id");

  const profile = useProfile();
  const canMoveStock = can(profile, "inventory_stock");

  const movements = useMovementsStore((s) => s.movements);
  const loading = useMovementsStore((s) => s.loading);
  const error = useMovementsStore((s) => s.error);
  const fetchMovements = useMovementsStore((s) => s.fetchMovements);
  const fetchInventory = useInventoryStore((s) => s.fetchInventory);
  const products = useInventoryStore((s) => s.products);

  const fmtMoney = useFormatMoney();
  const withdrawals = useMovementsStore((s) => s.withdrawals);
  const withdrawalsLoading = useMovementsStore((s) => s.withdrawalsLoading);
  const fetchWithdrawals = useMovementsStore((s) => s.fetchWithdrawals);

  // null = cerrado; si no, con qué abre ("uso_personal" abre ya en Salida).
  const [adjustModal, setAdjustModal] = useState<{ reason?: WithdrawalReason } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  // Vista "salidas por motivo": qué motivo y de qué período. Sale de una
  // lectura aparte (todas las salidas manuales), no de la lista de arriba, que
  // trae solo lo más reciente y daría una suma cortada.
  const [reasonFilter, setReasonFilter] = useState<WithdrawalReason | null>(null);
  const [period, setPeriod] = useState<WithdrawalPeriod>("month");

  const pickReason = (reason: WithdrawalReason | null) => {
    setReasonFilter(reason);
    if (reason && withdrawals === null && !withdrawalsLoading) void fetchWithdrawals();
  };

  useEffect(() => {
    // Sin permiso la RLS devolvería cero filas igual; no se pide para no
    // disparar una consulta que ya sabemos que no corresponde.
    if (!canMoveStock) return;
    fetchMovements(filterProductId ?? undefined);
    fetchInventory();
  }, [canMoveStock, fetchMovements, fetchInventory, filterProductId]);

  // Con un motivo elegido la tabla muestra esas salidas del período; sin
  // motivo, el historial de siempre.
  const reasonRows = useMemo(() => {
    if (!reasonFilter) return [];
    const now = new Date();
    return (withdrawals ?? []).filter(
      (m) =>
        movementReason(m) === reasonFilter &&
        inWithdrawalPeriod(m.created_at, period, now) &&
        (!filterProductId || m.product_id === filterProductId),
    );
  }, [withdrawals, reasonFilter, period, filterProductId]);

  const baseRows = reasonFilter ? reasonRows : movements;

  const filteredMovements = useMemo(
    () =>
      !searchQuery
        ? baseRows
        : baseRows.filter((m) =>
            m.products?.name?.toLowerCase().includes(searchQuery.toLowerCase())
          ),
    [baseRows, searchQuery]
  );

  // Valor al costo ACTUAL de cada producto. Sin permiso de costos el inventario
  // llega sin `purchase_price` y el resumen simplemente no muestra plata.
  const reasonSummary = useMemo(() => {
    const byId = new Map(products.map((p) => [p.id, p]));
    return summarizeWithdrawals(reasonRows, (id) => {
      const product = byId.get(id);
      return product ? getUnitCost(product) : null;
    });
  }, [reasonRows, products]);

  const refreshAll = () => {
    fetchMovements(filterProductId ?? undefined);
    if (withdrawals !== null) void fetchWithdrawals();
  };

  // La página entera es historial de stock: sin el permiso no hay nada que
  // mostrar, y mostrar una tabla vacía haría pensar que no hubo movimientos.
  if (!canMoveStock) {
    return (
      <div className="flex flex-col items-center justify-center text-center gap-4 py-20 px-6">
        <div className="w-16 h-16 rounded-full bg-surface-container flex items-center justify-center text-on-surface-variant">
          <IconBox className="w-8 h-8" />
        </div>
        <div>
          <h1 className="text-lg font-bold text-on-surface">Sin acceso a movimientos</h1>
          <p className="text-sm text-on-surface-variant mt-1 max-w-sm">
            Tu cuenta no tiene el permiso para ver el historial de stock. Pedíselo al dueño del
            negocio si lo necesitas para tu trabajo.
          </p>
        </div>
        <Link
          href="/dashboard/inventory"
          className="h-11 px-5 inline-flex items-center rounded-xl border border-outline-variant/30 text-sm font-semibold text-on-surface hover:bg-surface-container-low transition-colors"
        >
          Volver a inventario
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 w-full animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-on-surface">Movimientos de Inventario</h1>
          <p className="text-sm text-on-surface-variant mt-1">Historial de entradas, salidas y ajustes de stock.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard/inventory"
            className="text-sm font-semibold text-on-surface-variant hover:text-primary transition-colors px-4 py-2.5"
          >
            ← Volver a inventario
          </Link>
          <button
            type="button"
            onClick={() => setAdjustModal({ reason: "uso_personal" })}
            className="text-sm font-semibold py-2.5 px-4 rounded-xl border border-outline-variant/30 text-on-surface hover:bg-surface-container-low transition-colors"
          >
            Uso personal
          </button>
          <button
            onClick={() => setAdjustModal({})}
            className="bg-primary hover:bg-primary-dim text-white text-sm font-semibold py-2.5 px-4 rounded-xl shadow-lg shadow-primary/20 transition-colors flex items-center justify-center gap-2"
          >
            <IconPlus className="w-4 h-4" />
            <span>Ajustar Stock</span>
          </button>
        </div>
      </div>

      {filterProductId && products.find((p) => p.id === filterProductId) && (
        <div className="bg-surface-container-low border border-outline-variant/10 rounded-xl px-4 py-3 text-sm text-on-surface-variant">
          Mostrando movimientos de: <strong className="text-on-surface">{products.find((p) => p.id === filterProductId)?.name}</strong>
          <Link href="/dashboard/inventory/movements" className="ml-2 text-primary hover:text-primary-dim text-xs font-semibold">
            [Limpiar filtro]
          </Link>
        </div>
      )}

      {/* Salidas que no son ventas, por motivo. "Todos" es el historial completo. */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Ver salidas por motivo">
          {[{ id: null, label: "Todos los movimientos" }, ...WITHDRAWAL_REASONS].map((r) => (
            <button
              key={r.id ?? "all"}
              type="button"
              aria-pressed={reasonFilter === r.id}
              onClick={() => pickReason(r.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                reasonFilter === r.id
                  ? "bg-primary/10 border-primary/40 text-primary"
                  : "bg-surface-container border-outline-variant/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        {reasonFilter && (
          <div className="rounded-2xl border border-outline-variant/15 bg-surface-container px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Período">
              {WITHDRAWAL_PERIODS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={period === p.id}
                  onClick={() => setPeriod(p.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    period === p.id
                      ? "bg-primary/10 border-primary/40 text-primary"
                      : "border-outline-variant/20 text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {withdrawalsLoading || withdrawals === null ? (
              <p className="text-sm text-on-surface-variant">Sumando salidas…</p>
            ) : (
              <div className="flex flex-wrap items-end gap-x-8 gap-y-2" aria-live="polite">
                <div>
                  <p className="text-xs text-on-surface-variant">{reasonLabel(reasonFilter)}</p>
                  <p className="text-2xl font-black text-on-surface tabular-nums">
                    {reasonSummary.cost != null ? fmtMoney(reasonSummary.cost) : `${reasonSummary.count} salida${reasonSummary.count === 1 ? "" : "s"}`}
                  </p>
                </div>
                <p className="text-xs text-on-surface-variant leading-relaxed max-w-md">
                  {reasonSummary.count === 0
                    ? "No hay salidas con este motivo en el período."
                    : `${reasonSummary.count} salida${reasonSummary.count === 1 ? "" : "s"} · ${displayQty(reasonSummary.units)} unidad${reasonSummary.units === 1 ? "" : "es"}.`}
                  {reasonSummary.cost != null && " Valorado al costo actual de cada producto: es lo que te costó esa mercancía, no lo que habrías cobrado."}
                  {reasonSummary.cost != null && reasonSummary.withoutCost > 0 &&
                    ` ${reasonSummary.withoutCost} sin costo cargado no entra${reasonSummary.withoutCost === 1 ? "" : "n"} en la suma.`}
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {error && <CollectionError message={error} onRetry={fetchMovements} />}

      {loading ? (
        <CollectionLoading label="Cargando movimientos…" />
      ) : movements.length === 0 && !reasonFilter ? (
        filterProductId ? (
          <CollectionFilteredEmpty title="No hay movimientos para este producto" action={{ label: "Limpiar filtro", href: "/dashboard/inventory/movements" }} />
        ) : (
          <CollectionEmpty icon={<IconBox className="h-8 w-8" />} title="Aún no hay movimientos" description="Los movimientos se registran automáticamente con cada compra o venta. También puedes hacer ajustes manuales." action={{ label: "Hacer ajuste manual", onClick: () => setAdjustModal({}) }} />
        )
      ) : (
        <div className="bg-surface-container rounded-3xl border border-outline-variant/10 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-outline-variant/10">
            <div className="relative max-w-xs">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por producto…"
                className="w-full bg-surface-container-lowest border border-outline-variant/20 rounded-xl py-2 pl-9 pr-3 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/40"
              />
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant/60" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.35-4.35" />
              </svg>
            </div>
          </div>
          {filteredMovements.length === 0 ? (
            reasonFilter && !searchQuery ? (
              <CollectionFilteredEmpty
                title={`No hay salidas por «${reasonLabel(reasonFilter)}» en este período`}
                action={{ label: "Ver todos los movimientos", onClick: () => pickReason(null) }}
              />
            ) : (
              <CollectionFilteredEmpty title="Ningún movimiento coincide con la búsqueda" action={{ label: "Limpiar búsqueda", onClick: () => setSearchQuery("") }} />
            )
          ) : (
            <DataTable rows={filteredMovements} rowKey={(m) => m.id} minWidth={700} caption="Movimientos de inventario" columns={MOVEMENT_COLUMNS} />
          )}
        </div>
      )}

      {adjustModal && (
        <StockAdjustmentModal
          preselectedProductId={filterProductId ?? undefined}
          initialType={adjustModal.reason ? "out" : "in"}
          initialReason={adjustModal.reason}
          onClose={() => setAdjustModal(null)}
          onSuccess={refreshAll}
        />
      )}
    </div>
  );
}

export default function MovementsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-on-surface-variant">Cargando…</div>}>
      <MovementsContent />
    </Suspense>
  );
}
