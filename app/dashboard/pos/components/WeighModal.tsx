"use client";

import { useRef, useState } from "react";
import type { CatalogItem } from "@/services/pos.service";
import {
  formatWeightInput,
  parseWeight,
  toProductUnit,
  unitName,
  weighedPrice,
  weightEntryUnits,
  weightShortcuts,
} from "@/lib/weighed-price";
import { displayQty } from "@/lib/stock";
import { useFormatMoney } from "@/lib/useMoney";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

/**
 * Pesar: la báscula del mostrador, en pantalla.
 *
 * Un producto que se vende por peso no se "agrega": se pesa. Antes el POS lo
 * metía a la cuenta como "1 kg" y había que corregir la cantidad a mano en un
 * campo chico del carrito — con una fila esperando, el tomate de 155 g se
 * cobraba como un kilo. Acá se escribe lo que marca la báscula y se ve, ANTES
 * de agregarlo, la misma cuenta que hace ella: precio × peso, y lo que se
 * cobra si el negocio redondea.
 *
 * El total que se muestra es el de la LÍNEA completa (lo que ya había de ese
 * producto + este peso), porque así redondea la base: una línea por producto.
 */
export function WeighModal({
  item,
  price,
  priceKnown,
  currentQuantity,
  mode,
  maxQuantity,
  onConfirm,
  onClose,
}: {
  item: CatalogItem;
  /** Precio por unidad de medida que se va a cobrar (`linePrice`). */
  price: number;
  /** false = precio abierto todavía sin asignar: no hay total que mostrar. */
  priceKnown: boolean;
  /** Lo que ya hay de este producto en la cuenta (0 si nada). */
  currentQuantity: number;
  /** `add` suma al peso que ya había; `replace` lo cambia (se volvió a pesar). */
  mode: "add" | "replace";
  /** Tope por stock cuando la sobreventa está apagada; undefined = sin tope. */
  maxQuantity?: number;
  onConfirm: (quantity: number) => void;
  onClose: () => void;
}) {
  const fmtMoney = useFormatMoney();
  const unit = item.unit ?? "";
  const entryUnits = weightEntryUnits(unit);
  const [entryUnit, setEntryUnit] = useState(entryUnits[0] ?? unit);
  const [text, setText] = useState(() => (mode === "replace" && currentQuantity > 0 ? formatWeightInput(currentQuantity) : ""));
  const inputRef = useRef<HTMLInputElement>(null);

  const typed = parseWeight(text);
  const weight = typed == null ? null : toProductUnit(typed, entryUnit, unit);
  const lineQuantity =
    weight == null ? null : mode === "add" ? Math.round((currentQuantity + weight) * 1000) / 1000 : weight;
  const step = item.round_step ?? 0;
  const thisWeight = weight == null ? null : weighedPrice(price, weight, 0);
  const line = lineQuantity == null ? null : weighedPrice(price, lineQuantity, step);
  const overStock = maxQuantity != null && lineQuantity != null && lineQuantity > maxQuantity;
  const adding = mode === "add" && currentQuantity > 0;
  const canConfirm = weight != null && !overStock;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (weight != null && !overStock) onConfirm(weight);
  };

  const setShortcut = (quantity: number) => {
    setEntryUnit(unit);
    setText(formatWeightInput(quantity));
    inputRef.current?.focus();
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      placement="sheet"
      title={item.name}
      description={
        priceKnown ? `${fmtMoney(price)} por ${unitName(unit)}` : `Se vende por ${unitName(unit)} · precio abierto`
      }
      initialFocusRef={inputRef}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="weigh-input" className="text-sm font-semibold text-on-surface">
              {mode === "replace" ? "Peso correcto" : "Lo que marca la báscula"}
            </label>
            {entryUnits.length > 1 && (
              <div
                role="radiogroup"
                aria-label="Unidad del peso"
                className="flex rounded-lg border border-outline-variant/30 bg-surface-container-lowest p-0.5"
              >
                {entryUnits.map((u) => (
                  <button
                    key={u}
                    type="button"
                    role="radio"
                    aria-checked={entryUnit === u}
                    onClick={() => {
                      setEntryUnit(u);
                      inputRef.current?.focus();
                    }}
                    className={`min-w-10 rounded-md px-2.5 py-1 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      entryUnit === u
                        ? "bg-primary text-on-primary"
                        : "text-on-surface-variant hover:text-on-surface"
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container-lowest px-4 focus-within:border-primary">
            <input
              id="weigh-input"
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              enterKeyHint="done"
              placeholder={entryUnit === unit ? "0,000" : "0"}
              aria-describedby="weigh-help"
              className="h-16 w-full min-w-0 bg-transparent text-3xl font-bold tabular-nums text-on-surface outline-none placeholder:text-on-surface-variant/40"
            />
            <span className="shrink-0 text-lg font-semibold text-on-surface-variant">{entryUnit}</span>
          </div>
          <p id="weigh-help" className="text-xs text-on-surface-variant">
            {text.trim() !== "" && typed == null
              ? "Escribe solo el número, por ejemplo 0,155."
              : entryUnit === unit
                ? `Tal como sale en la báscula, con coma o punto: 0,155 ${unit}.`
                : `En ${unitName(entryUnit)}s: 155 ${entryUnit} son 0,155 ${unit}.`}
          </p>
        </div>

        {weightShortcuts(unit).length > 0 && (
          <div className="flex flex-wrap gap-2">
            {weightShortcuts(unit).map((s) => (
              <button
                key={s.label}
                type="button"
                onClick={() => setShortcut(s.quantity)}
                className="rounded-full border border-outline-variant/30 bg-surface-container px-3.5 py-2 text-sm font-semibold text-on-surface transition-colors hover:bg-surface-container-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {s.label}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-2xl border border-outline-variant/30 bg-surface-container px-4 py-3" aria-live="polite">
          {weight == null || line == null || thisWeight == null ? (
            <p className="text-sm text-on-surface-variant">Escribe el peso para ver cuánto se cobra.</p>
          ) : !priceKnown ? (
            <p className="text-sm text-on-surface-variant">
              {displayQty(weight)} {unit}. El precio se asigna en la cuenta.
            </p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3 text-sm text-on-surface-variant">
                <span>
                  {displayQty(weight)} {unit} × {fmtMoney(price)}
                </span>
                <span className="tabular-nums">{fmtMoney(thisWeight.exact)}</span>
              </div>
              {adding && lineQuantity != null && (
                <div className="mt-1 flex items-baseline justify-between gap-3 text-sm text-on-surface-variant">
                  <span>
                    Con lo que ya hay ({displayQty(currentQuantity)} {unit}): {displayQty(lineQuantity)} {unit}
                  </span>
                  <span className="tabular-nums">{fmtMoney(line.exact)}</span>
                </div>
              )}
              <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-outline-variant/20 pt-2">
                <span className="text-sm font-semibold text-on-surface">Se cobra</span>
                <span className="text-2xl font-bold tabular-nums text-on-surface">{fmtMoney(line.total)}</span>
              </div>
              {line.rounded && (
                <p className="mt-0.5 text-right text-xs text-on-surface-variant">
                  Redondeado hacia arriba a {fmtMoney(step)}
                </p>
              )}
            </>
          )}
        </div>

        {overStock && maxQuantity != null && (
          <p role="alert" className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
            Solo hay {displayQty(maxQuantity)} {unit} en inventario.
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!canConfirm}>
            {mode === "replace" ? "Guardar peso" : adding ? "Sumar a la cuenta" : "Agregar a la cuenta"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
