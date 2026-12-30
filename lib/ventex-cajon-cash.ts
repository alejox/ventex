/**
 * Abrir el cajón cuando el efectivo se mueve FUERA de una venta.
 *
 * Al vender lo abre el POS (`openAfterSale`). Pero la plata también entra con
 * un abono en efectivo y sale con una devolución o un retiro, y ahí el cajero
 * se quedaba con los billetes en la mano y el cajón cerrado: para abrirlo
 * había que hacer una venta. Mismas reglas que al vender: solo si "Ventex
 * Cajón" está encendido en ESTE dispositivo, sin esperar la respuesta (la
 * operación ya quedó guardada) y, si no abre, un aviso con "Reintentar".
 */
import { saleFailureHint } from "@/lib/ventex-cajon";
import { notifySuccess, notifyWarningWithAction } from "@/lib/notifications";
import { useVentexCajonStore } from "@/stores/ventex-cajon.store";

export function openDrawerForCash(options: { confirm?: boolean } = {}): void {
  void useVentexCajonStore
    .getState()
    .openForCash()
    .then((result) => {
      // null: la opción está apagada acá. Ni se llamó ni hay nada que avisar.
      if (!result) return;
      if (result.ok) {
        // Solo el botón manual lo confirma: después de un abono el cajón que
        // se abre ya es la confirmación.
        if (options.confirm) notifySuccess("Cajón abierto");
        return;
      }
      notifyWarningWithAction("No se pudo abrir el cajón", saleFailureHint(result.error), {
        label: "Reintentar",
        onClick: () => openDrawerForCash(options),
      });
    })
    .catch(() => {
      // Un aviso que falle no puede tumbar la operación que ya se guardó.
    });
}
