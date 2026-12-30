"use client";

import { useState, useMemo } from "react";
import { useMovementsStore } from "@/stores/inventory-movements.store";
import { useInventoryStore } from "@/stores/inventory.store";
import { isActiveProduct, tracksStock } from "@/services/inventory.service";
import { applyMovement, stockUnitsOf } from "@/lib/stock";
import { StockQuantityFields } from "@/components/StockQuantityFields";
import { Modal } from "@/components/ui/Modal";
import { WITHDRAWAL_REASONS, reasonLabel, type WithdrawalReason } from "@/lib/stock-withdrawal";

interface StockAdjustmentModalProps {
  preselectedProductId?: string;
  /** Con qué tipo abre. Por defecto, Entrada. */
  initialType?: "in" | "out" | "adjust";
  /** Motivo ya elegido al abrir (el botón "Uso personal" abre así). */
  initialReason?: WithdrawalReason;
  onClose: () => void;
  onSuccess?: () => void;
}

const MOVEMENT_TYPES = [
  { value: "in" as const, label: "Entrada" },
  { value: "out" as const, label: "Salida" },
  { value: "adjust" as const, label: "Ajustar a" },
];

export function StockAdjustmentModal({
  preselectedProductId,
  initialType = "in",
  initialReason,
  onClose,
  onSuccess,
}: StockAdjustmentModalProps) {
  const addMovement = useMovementsStore((s) => s.addMovement);
  const submitting = useMovementsStore((s) => s.submitting);
  const error = useMovementsStore((s) => s.error);
  const products = useInventoryStore((s) => s.products);

  const [productSearch, setProductSearch] = useState("");
  const [productId, setProductId] = useState(preselectedProductId ?? "");
  const [type, setType] = useState<"in" | "out" | "adjust">(initialType);
  // Por qué sale. Solo aplica a "Salida": es lo que separa lo que te llevaste
  // para la casa de lo que se dañó, y lo que después se puede sumar.
  const [reason, setReason] = useState<WithdrawalReason | null>(initialReason ?? null);
  // Cajas y unidades sueltas, igual que en el alta del producto. Antes era un
  // solo número que la base multiplicaba SIEMPRE por las unidades por caja, sin
  // decirlo: mover 5 de un producto que viene de a 24 movía 120.
  const [packages, setPackages] = useState("");
  const [loose, setLoose] = useState("");
  const [notes, setNotes] = useState("");

  const selectedProduct = products.find((p) => p.id === productId);

  // "Ajustar a" fija el stock absoluto, así que 0 es un valor legítimo: es como
  // se registra un producto agotado. Pero cero ESCRITO y cero por no haber
  // escrito nada son cosas distintas, y dejar vaciar el inventario sin haber
  // tecleado un número no es un ajuste: es un accidente.
  const touched = packages.trim() !== "" || loose.trim() !== "";

  // El stock vive en unidades sueltas. La caja es solo cómo habla el
  // comerciante, y la conversión ocurre en `lib/stock` —una sola vez— para que
  // el aviso de acá y la cuenta de la base no puedan decir cosas distintas.
  const unitsPerPackage = selectedProduct?.units_per_package ?? 1;
  const unitsMoved = stockUnitsOf(packages, loose, String(unitsPerPackage));
  const projectedStock = selectedProduct
    ? applyMovement(selectedProduct.stock_level, type, unitsMoved)
    : 0;
  const exceedsStock = type === "out" && !!selectedProduct && projectedStock < 0;
  const quantityInRange = type === "adjust" ? touched : unitsMoved > 0;

  // El servidor rechaza dejar el stock en negativo (STOCK_INSUFICIENTE), así
  // que la salida en exceso se bloquea acá en vez de dejar enviar y fallar.
  const quantityValid = quantityInRange && !exceedsStock;

  const filteredProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          // Sin inventario no hay entrada, salida ni ajuste que registrar: el
          // RPC los rechaza, así que ni siquiera se ofrecen.
          tracksStock(p) &&
          // Lo archivado no se busca acá (no está en el catálogo), pero si se
          // abrió DESDE su fila sí se puede ajustar: es como se limpia su stock.
          (isActiveProduct(p) || p.id === productId) &&
          (p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
            p.sku.toLowerCase().includes(productSearch.toLowerCase()))
      ),
    [products, productSearch, productId]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId || !quantityValid) return;

    // Ya convertido a unidades: una fila en el libro por ingreso, y la cuenta
    // que se ve en pantalla es exactamente la que se manda.
    const ok = await addMovement({
      product_id: productId,
      type,
      quantity: unitsMoved,
      unit_mode: "unit",
      notes: notes || undefined,
      reason: type === "out" ? reason ?? undefined : undefined,
    });

    if (ok) {
      onSuccess?.();
      onClose();
    }
  };

  return (
    <Modal
      open
      className="max-w-md!"
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={initialReason ? `Registrar ${reasonLabel(initialReason).toLowerCase()}` : "Ajustar Stock"}
      dismissible={false}
      bodyClassName=""
    >
        <form onSubmit={handleSubmit} className="px-6 pb-6 space-y-5">
          {error && (
            <div className="rounded-xl bg-error-container/20 border border-error-container/30 px-4 py-3 text-sm text-error-dim">
              {error}
            </div>
          )}

          {!preselectedProductId && (
            <div className="space-y-1.5">
              <label className="text-sm font-semibold text-on-surface block">Producto</label>
              <div className="relative">
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => {
                    setProductSearch(e.target.value);
                    setProductId("");
                  }}
                  placeholder="Buscar producto…"
                  className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                  required
                />
                {productSearch && !productId && (
                  <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-surface-container-low border border-outline-variant/20 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                    {filteredProducts.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-on-surface-variant">Sin resultados</div>
                    ) : (
                      filteredProducts.slice(0, 10).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={() => {
                            setProductId(p.id);
                            setProductSearch(p.name);
                          }}
                          className="w-full text-left px-3 py-2 text-sm text-on-surface hover:bg-surface-container-highest transition-colors flex items-center justify-between gap-2"
                        >
                          <span>{p.name}</span>
                          <span className="text-xs text-on-surface-variant font-mono">Stock: {p.stock_level}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
              {productId && selectedProduct && (
                <p className="text-xs text-on-surface-variant mt-1">
                  Stock actual: <strong className="text-on-surface">{selectedProduct.stock_level}</strong>
                </p>
              )}
            </div>
          )}

          {preselectedProductId && selectedProduct && (
            <p className="text-sm text-on-surface-variant">
              Producto: <strong className="text-on-surface">{selectedProduct.name}</strong> — Stock actual: <strong>{selectedProduct.stock_level}</strong>
            </p>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-semibold text-on-surface block">Tipo de movimiento</label>
            <div className="flex gap-2">
              {MOVEMENT_TYPES.map((mt) => (
                <button
                  key={mt.value}
                  type="button"
                  onClick={() => setType(mt.value)}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-medium border transition-colors ${
                    type === mt.value
                      ? "border-primary text-primary bg-primary/5"
                      : "border-outline-variant/30 text-on-surface hover:bg-surface-container-low"
                  }`}
                >
                  {mt.label}
                </button>
              ))}
            </div>
          </div>

          {type === "out" && (
            <div className="space-y-1.5">
              <p id="withdrawal-reason-label" className="text-sm font-semibold text-on-surface">
                ¿Por qué sale? <span className="text-on-surface-variant font-normal">(opcional)</span>
              </p>
              <div role="radiogroup" aria-labelledby="withdrawal-reason-label" className="flex flex-wrap gap-2">
                {WITHDRAWAL_REASONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.id}
                    // Tocar el elegido lo suelta: una salida sin motivo sigue valiendo.
                    onClick={() => setReason(reason === r.id ? null : r.id)}
                    className={`px-3.5 py-2 rounded-full text-sm font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      reason === r.id
                        ? "border-primary text-primary bg-primary/5"
                        : "border-outline-variant/30 text-on-surface hover:bg-surface-container-low"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              {reason && (
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  {WITHDRAWAL_REASONS.find((r) => r.id === reason)?.hint}
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-semibold text-on-surface">
              {type === "adjust" ? "Nuevo stock" : "Cantidad"}
            </p>
            <StockQuantityFields
              packSize={unitsPerPackage}
              packages={packages}
              onPackagesChange={setPackages}
              loose={loose}
              onLooseChange={setLoose}
              allowsFractions={selectedProduct?.allows_fractions ?? false}
              idPrefix="adjust"
            />
            {type === "adjust" && (
              <p className="text-xs text-on-surface-variant">
                El stock queda exactamente en ese total. Escribe 0 para marcar el producto como agotado.
              </p>
            )}
            {/* El número que importa es en cuánto queda el producto: es lo que
                el comerciante va a contar en el estante después de confirmar. */}
            {selectedProduct && quantityInRange && !exceedsStock && (
              <p className="text-sm text-on-surface">
                Queda en <strong className="text-primary font-mono">{projectedStock}</strong> unidades.
              </p>
            )}
          </div>

          {exceedsStock && selectedProduct && (
            <div className="rounded-xl bg-error-container/20 border border-error-container/30 px-4 py-3 text-sm text-error-dim">
              La salida de {unitsMoved} unidades supera el stock actual ({selectedProduct.stock_level}).
              El stock no puede quedar en negativo: corrige la cantidad, o usa
              «Ajustar a» si lo que buscas es fijar el conteo real.
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-semibold text-on-surface block">Notas <span className="text-on-surface-variant font-normal">(opcional)</span></label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-none"
              placeholder={type === "out" && reason ? "Detalle, si quieres dejarlo anotado…" : "Motivo del ajuste…"}
            />
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-5 py-2.5 rounded-xl text-sm font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting || !productId || !quantityValid}
              className="flex-1 px-5 py-2.5 rounded-xl text-sm font-semibold bg-primary hover:bg-primary-dim text-on-primary transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? "Guardando…" : "Confirmar"}
            </button>
          </div>
        </form>
    </Modal>
  );
}
