"use client";

import { useEffect } from "react";
import { Switch } from "@/components/ui/Switch";
import { Button } from "@/components/ui/Button";
import { SALE_TIMEOUT_MS, testFailureHelp } from "@/lib/ventex-cajon";
import { useVentexCajonStore } from "@/stores/ventex-cajon.store";

/**
 * Ventex Cajón: el programa de Windows que abre el cajón desde el PC de la caja.
 *
 * El interruptor se enciende SOLO después de una prueba que funcionó en esta
 * visita. La primera llamada a localhost hace que Chrome pida permiso de red
 * local, y ese cartel tiene que salir acá, con la persona configurando — no en
 * medio de una venta con el cliente esperando. Apagarlo siempre se puede.
 */
export function VentexCajonCard() {
  const autoOpen = useVentexCajonStore((s) => s.autoOpen);
  const hydrated = useVentexCajonStore((s) => s.hydrated);
  const testing = useVentexCajonStore((s) => s.testing);
  const lastTest = useVentexCajonStore((s) => s.lastTest);
  const init = useVentexCajonStore((s) => s.init);
  const setAutoOpen = useVentexCajonStore((s) => s.setAutoOpen);
  const test = useVentexCajonStore((s) => s.test);

  useEffect(() => {
    init();
  }, [init]);

  const tested = lastTest?.ok === true;

  return (
    <div className="bg-surface-container-lowest border border-outline-variant/10 rounded-3xl p-6 md:p-8 shadow-sm mb-6">
      <h2 className="text-lg font-bold text-on-surface mb-1">Ventex Cajón</h2>
      <p className="text-sm text-on-surface-variant mb-6">
        Si en el PC de la caja tienes abierto el programa Ventex Cajón, el cajón se abre solo al
        cobrar en efectivo, sin imprimir. <strong className="text-on-surface">Esta opción es de
        este dispositivo</strong>: actívala solo en el PC que tiene el cajón.
      </p>

      <div className="flex flex-col gap-4">
        <Switch
          label="Abrir cajón al vender en efectivo"
          description={
            autoOpen
              ? "También en pagos mixtos con efectivo; con tarjeta o transferencia no se abre. Mientras esté activo, la apertura automática de «Cajón monedero» no se usa."
              : tested
                ? "La prueba funcionó. Ya puedes activarlo."
                : "Primero pulsa «Probar cajón»: así el navegador te pide el permiso aquí y no en medio de una venta."
          }
          checked={autoOpen}
          disabled={!hydrated || (!autoOpen && !tested)}
          onCheckedChange={setAutoOpen}
        />

        <div className="flex items-center gap-3 flex-wrap">
          <Button variant="secondary" onClick={() => void test()} loading={testing} disabled={!hydrated}>
            Probar cajón
          </Button>
          {testing && (
            <span className="text-xs text-on-surface-variant">
              Si el navegador te pregunta por acceso a la red local o a este dispositivo, pulsa Permitir.
            </span>
          )}
        </div>

        {lastTest && !testing && (
          <div
            role={lastTest.ok ? "status" : "alert"}
            className="rounded-2xl border border-outline-variant/20 bg-surface-container-low p-4"
          >
            {lastTest.ok ? (
              <p className="text-sm text-on-surface">
                Listo: Ventex Cajón respondió en {(lastTest.ms / 1000).toLocaleString("es-CO", { maximumFractionDigits: 1 })} s
                y mandó a abrir el cajón.
                {lastTest.ms > SALE_TIMEOUT_MS &&
                  " Ojo: al vender se esperan solo 3 s, así que en las ventas puede salir el aviso de que no respondió a tiempo."}
              </p>
            ) : (
              <>
                <p className="text-sm font-semibold text-on-surface mb-1">No se pudo abrir el cajón</p>
                <p className="text-xs text-on-surface-variant leading-relaxed">{testFailureHelp(lastTest)}</p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
