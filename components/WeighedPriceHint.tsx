"use client";

import { Scale } from "lucide-react";
import { useSettingsStore } from "@/stores/settings.store";
import { useFormatMoney } from "@/lib/useMoney";
import { isMeasureUnit } from "@/lib/units";
import { unitName, weighedPrice } from "@/lib/weighed-price";
import { displayQty } from "@/lib/stock";

/**
 * Lo que pasa en el POS con un producto que se vende por peso, dicho al lado
 * del precio que se está escribiendo: la misma cuenta de la báscula, con el
 * precio de ESTE producto y el redondeo del negocio.
 *
 * No renderiza nada si la unidad no mide (Unidad, Caja…): ahí el precio es el
 * del producto y no hay nada que explicar.
 */
export function WeighedPriceHint({ unit, price }: { unit: string; price: number }) {
  const fmtMoney = useFormatMoney();
  const roundStep = useSettingsStore((s) => s.settings?.weight_round_step ?? 0);
  if (!isMeasureUnit(unit)) return null;

  // El ejemplo se lee como una báscula: 0,155 kg — o 155 g si el precio es por gramo.
  const sampleQty = unit === "g" || unit === "ml" || unit === "cm" ? 155 : unit === "lb" ? 0.75 : 0.155;
  const sample = price > 0 ? weighedPrice(price, sampleQty, roundStep) : null;

  return (
    <div className="flex gap-3 rounded-2xl border border-outline-variant/20 bg-surface-container-low/60 px-4 py-3">
      <Scale className="mt-0.5 h-4 w-4 shrink-0 text-on-surface-variant" aria-hidden="true" />
      <div className="min-w-0 space-y-1 text-xs leading-relaxed text-on-surface-variant">
        <p>
          <strong className="text-on-surface">Se vende por {unitName(unit)}.</strong> El precio que escribes es el
          de 1 {unit}. En el POS, al tocar el producto se abre la ventana de pesar y escribes lo que marca la
          báscula.
        </p>
        {sample && (
          <p>
            Ejemplo: {displayQty(sampleQty)} {unit} × {fmtMoney(price)} = {fmtMoney(sample.exact)}
            {sample.rounded ? (
              <>
                {" "}
                → se cobra <strong className="text-on-surface">{fmtMoney(sample.total)}</strong> (redondeado hacia
                arriba a {fmtMoney(roundStep)}).
              </>
            ) : roundStep > 0 ? (
              "."
            ) : (
              <>. El redondeo de lo que se pesa se activa en Ajustes.</>
            )}
          </p>
        )}
        {unit === "lb" && (
          <p>
            La libra se cobra tal como la marque tu báscula: si pesa en kilos, registra el producto en kg con el
            precio del kilo.
          </p>
        )}
      </div>
    </div>
  );
}
