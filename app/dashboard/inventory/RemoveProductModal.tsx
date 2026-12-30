"use client";

import { useEffect, useState } from "react";
import { useInventoryStore } from "@/stores/inventory.store";
import { isActiveProduct, type Product, type ProductUsage } from "@/services/inventory.service";
import { productRemovalInfo, stockToClear } from "@/lib/product-removal";
import { displayQty } from "@/lib/stock";
import { notifySuccess } from "@/lib/notifications";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";

/**
 * Sacar un producto del catálogo: archivar o, si nunca se usó, eliminar.
 *
 * Antes era un "¿Archivar?" a secas. Faltaban las dos cosas que la persona
 * necesita decidir en ese momento:
 *
 *  - **Si lo puede borrar del todo.** Un producto creado por error no tiene por
 *    qué quedar para siempre en "Archivados" ocupando su código de barras. Uno
 *    con ventas no se puede borrar: lo dice la base (`delete_product`), no la
 *    pantalla.
 *  - **Qué pasa con las unidades que tiene cargadas.** Archivado ya no se ve en
 *    ningún lado, pero su stock seguía ahí. Si esas unidades no existen (el
 *    típico error de registro) se dejan en 0 acá mismo, con un ajuste que queda
 *    en Movimientos. Apagado por defecto: bajar stock es una decisión, no un
 *    efecto secundario de archivar.
 */
export function RemoveProductModal({
  product,
  canMoveStock,
  onClose,
}: {
  product: Product;
  canMoveStock: boolean;
  onClose: () => void;
}) {
  const fetchProductUsage = useInventoryStore((s) => s.fetchProductUsage);
  const archiveProductOrError = useInventoryStore((s) => s.archiveProductOrError);
  const deleteProductOrError = useInventoryStore((s) => s.deleteProductOrError);
  const clearProductStockOrError = useInventoryStore((s) => s.clearProductStockOrError);
  // El stock se lee del store, no de la prop: "Dejar stock en 0" lo cambia con
  // el diálogo abierto y el número en pantalla tiene que seguirlo.
  const liveStock = useInventoryStore((s) => s.products.find((p) => p.id === product.id)?.stock_level);

  // Ya archivado: acá solo queda eliminarlo (si se puede) o limpiar su stock.
  const archived = !isActiveProduct(product);

  // `undefined` = revisando; `null` = no se pudo saber (se ofrece solo archivar).
  const [usage, setUsage] = useState<ProductUsage | null | undefined>(undefined);
  const [clearStock, setClearStock] = useState(false);
  const [busy, setBusy] = useState<"archive" | "delete" | "stock" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchProductUsage(product.id).then((result) => {
      if (alive) setUsage(result);
    });
    return () => {
      alive = false;
    };
  }, [product.id, fetchProductUsage]);

  const info = usage ? productRemovalInfo(usage) : null;
  const units = stockToClear({ ...product, stock_level: liveStock ?? product.stock_level });
  const submitting = busy !== null;

  const close = () => {
    if (!submitting) onClose();
  };

  const handleArchive = async () => {
    setBusy("archive");
    setError(null);
    const clearing = clearStock && units !== 0 && canMoveStock;
    const err = await archiveProductOrError(product.id, { clearStock: clearing });
    setBusy(null);
    if (err) {
      setError(err);
      return;
    }
    notifySuccess(
      "Producto archivado",
      clearing ? "Su stock quedó en 0 y ya no sale en el POS." : "Ya no sale en el POS, compras ni pedidos.",
    );
    onClose();
  };

  const handleClearStock = async () => {
    setBusy("stock");
    setError(null);
    const err = await clearProductStockOrError(product.id);
    setBusy(null);
    if (err) {
      setError(err);
      return;
    }
    notifySuccess("Stock en 0", "Quedó un ajuste en Movimientos.");
  };

  const handleDelete = async () => {
    setBusy("delete");
    setError(null);
    const result = await deleteProductOrError(product.id);
    setBusy(null);
    if (result.error) {
      // Lo vendieron o compraron mientras el diálogo estaba abierto: se muestra
      // el historial nuevo y la salida pasa a ser archivar.
      if (result.usage) setUsage(result.usage);
      setError(result.error);
      return;
    }
    notifySuccess("Producto eliminado", `${product.name} ya no está en tu catálogo.`);
    onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      role="alertdialog"
      size="sm"
      placement="sheet"
      title={archived ? "Producto archivado" : "Sacar producto del catálogo"}
      description={product.name}
      dismissible={!submitting}
      closeOnEscape={!submitting}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={close} disabled={submitting}>
            {archived && !info?.canDelete ? "Cerrar" : "Cancelar"}
          </Button>
          {info?.canDelete && (
            <Button
              variant="danger"
              onClick={handleDelete}
              loading={busy === "delete"}
              loadingLabel="Eliminando…"
              disabled={submitting}
            >
              Eliminar
            </Button>
          )}
          {!archived && (
            <Button
              variant={info?.canDelete ? "secondary" : "primary"}
              onClick={handleArchive}
              loading={busy === "archive"}
              loadingLabel="Archivando…"
              disabled={submitting}
            >
              Archivar
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-on-surface-variant">
          {archived
            ? "Ya está archivado: no sale en el POS, en compras, en pedidos ni en las alertas de stock. Sus ventas anteriores quedan intactas y lo puedes activar cuando quieras."
            : "Archivado deja de salir en el POS, en compras, en pedidos y en las alertas de stock. Sus ventas anteriores quedan intactas y lo puedes activar cuando quieras."}
        </p>

        {usage === undefined ? (
          <p className="text-on-surface-variant" role="status">
            Revisando si tiene ventas o compras…
          </p>
        ) : info === null ? null : info.canDelete ? (
          <div className="rounded-xl border border-outline-variant/30 bg-surface-container px-3 py-2.5">
            <p className="font-semibold text-on-surface">Nunca se vendió ni se compró.</p>
            <p className="mt-1 text-on-surface-variant">
              Si lo creaste por error, puedes eliminarlo del todo: desaparece del catálogo y libera su código
              de barras. Eliminar no se puede deshacer.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-outline-variant/30 bg-surface-container px-3 py-2.5">
            <p className="font-semibold text-on-surface">No se puede eliminar: tiene historial.</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-on-surface-variant">
              {info.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {usage && usage.recipes > 0 && (
              <p className="mt-2 text-warning">
                Las recetas que lo usan lo seguirán descontando aunque esté archivado. Quítalo de esas recetas si
                ya no lo usas.
              </p>
            )}
          </div>
        )}

        {units !== 0 && archived && canMoveStock && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-on-surface-variant">
              Stock actual: <strong className="text-on-surface">{displayQty(units)}</strong>. Si esas unidades no
              existen, déjalo en 0: queda un ajuste en Movimientos.
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleClearStock}
              loading={busy === "stock"}
              loadingLabel="Ajustando…"
              disabled={submitting}
              className="shrink-0"
            >
              Dejar en 0
            </Button>
          </div>
        )}

        {units !== 0 &&
          !archived &&
          (canMoveStock ? (
            <Switch
              checked={clearStock}
              onCheckedChange={setClearStock}
              disabled={submitting}
              label="Dejar su stock en 0 al archivar"
              description={
                <>
                  Stock actual: <strong className="text-on-surface">{displayQty(units)}</strong>. Enciéndelo si
                  esas unidades no existen (un error de registro, o ya no las tienes): queda un ajuste en
                  Movimientos. Si las tienes guardadas, déjalo apagado y vuelven cuando lo actives.
                </>
              }
            />
          ) : (
            <p className="text-on-surface-variant">
              Stock actual: <strong className="text-on-surface">{displayQty(units)}</strong>. Queda guardado en
              el producto archivado; para dejarlo en 0 hace falta el permiso de mover stock.
            </p>
          ))}

        {error && (
          <p role="alert" className="rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
