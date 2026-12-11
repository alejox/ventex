# Apps nativas (escritorio, iOS, Android) con trabajo sin conexión

## Objetivo
Ventex en escritorio (macOS para pruebas, Windows como plataforma principal),
iOS y Android, con trabajo sin conexión durante caídas largas de internet: vender,
recibir la factura de un proveedor, facturar a clientes y crear clientes, y que
todo se suba solo al volver la red. La web sigue igual.

## Decisiones (etapa 1)

### D1. Base local para LEER, la nube DECIDE
- Cada equipo tiene una base SQLite local con la copia de los datos de SU negocio,
  sincronizada desde Supabase. La UI lee siempre de ahí.
- Las escrituras se guardan en la base local (se ven al instante) y en una cola de
  subida. Al volver la red, la cola se envía por **los mismos RPC de hoy**
  (`create_sale`, `save_purchase_invoice`, …). La base sigue siendo la única
  autoridad sobre totales, stock, numeración, comisiones, turnos y permisos.
- Descartado: que el cliente decida (lógica duplicada en dos lugares, conflictos
  de plata entre cajas, reglas saltables del lado del cliente).
- Consecuencias aceptadas: stock sin conexión = estimación; número de factura
  provisional hasta sincronizar; dos cajas que venden la última unidad sin red →
  una queda en conflicto para revisar; el primer inicio de sesión de un equipo
  necesita internet.

### D2. Motor de sincronización: PowerSync (a validar en la prueba técnica)
- Modelo exactamente igual a D1: sincroniza hacia abajo (Postgres → SQLite) y deja
  las escrituras en una cola que nuestro código sube por los RPC.
- Integración oficial con Supabase; "Sync Streams" filtran por negocio.
- Servicio: plan Cloud gratuito para empezar, o Open Edition autoalojada (licencia
  FSL). SDKs cliente Apache-2.0.
- Descartado por ahora: ElectricSQL (solo camino de lectura; la cola de escritura
  habría que escribirla a mano igual, y el plugin de PGlite está en alpha).
- Riesgos a medir en la prueba:
  - SDK de Capacitor: anunciado en alpha (nov. 2025); usa SQLite nativo.
  - SDK de Tauri: alpha (mar. 2026), sobre el SDK de Rust también alpha. En un
    WebView de Tauri, IndexedDB/OPFS NO sobreviven a una actualización de la app
    (lo dice PowerSync): no sirve el SDK web dentro de Tauri.
- Reglas de sincronización: replicar el alcance de RLS. Nada que el usuario no
  pueda leer hoy (p. ej. `products.purchase_price`, que no tiene GRANT de SELECT).

### D3. Contenedores nativos
- **iOS / Android: Capacitor** (8+). Ecosistema maduro, SDK de PowerSync con
  SQLite nativo. Requisitos: iOS 15+, Android API 24+.
- **Escritorio: a decidir en la prueba técnica** entre:
  - Tauri 2: instalador chico (~10 MB, WebView del sistema). Depende del SDK
    alpha de PowerSync para Tauri.
  - Electron: más pesado (~100 MB), pero Chromium igual en Mac y Windows y
    almacenamiento estable.
  Tauri también hace móvil, pero su soporte móvil es más nuevo que el de
  Capacitor; por eso no se usa para iOS/Android.

### D4. La interfaz va DENTRO de la app (no se carga de la web)
Una app que carga la URL de Ventex no puede ARRANCAR sin internet. Hoy el
dashboard depende del servidor de Next:
- `app/dashboard/layout.tsx` es Server Component (perfil, espacio de trabajo,
  licencia, onboarding) y hay ~16 páginas/layouts de servidor bajo
  `app/dashboard/` (Panel, Reportes, Gastos, Pedidos, Ajustes, Personal…).
- Login/registro son Server Actions (`utils/supabase/actions.ts`).
- Rutas dinámicas: `purchases/[id]`, `school/estudiantes/[id]`.
- Rutas API (`app/api/billing`, `worker`, `school`) siguen en el servidor; las
  apps las llaman por URL absoluta y sin conexión no están.

Hace falta un **build de app** (export estático de Next, `output: "export"`) que
las apps empaquetan: los gates de servidor pasan a cliente (la seguridad real ya
la ponen RLS y los RPC), login con el cliente de Supabase, y las rutas `[id]`
pasan a `?id=`. La web puede seguir con el build actual mientras tanto.

### D5. Tiendas de apps
- Apple rechaza apps que son solo un sitio web envuelto (guía 4.2): D4 + el modo
  sin conexión ayudan.
- Comprar o renovar el plan de Ventex DENTRO de la app de iOS (ePayco) puede
  chocar con la guía 3.1.1 (compras in-app). Plan: en iOS/Android no se ofrece
  comprar; "Mi plan" informa y remite a la web.

## Etapas
- [ ] E1 Diseño (este archivo) + prueba técnica: PowerSync con productos y
      clientes, en macOS (escritorio) y simulador iOS. Mide: sincronización por
      negocio, persistencia tras actualizar la app, tamaño de la base local.
- [ ] E2 Build de app (D4): export estático del dashboard, gates en cliente.
- [ ] E3 Contenedores: escritorio (macOS para pruebas, Windows por GitHub
      Actions), iOS y Android con Capacitor.
- [ ] E4 Lectura sin conexión: catálogo, clientes, proveedores desde SQLite.
- [ ] E5 Escrituras sin conexión, una por una: ventas (migrando
      `services/offline-queue.service.ts`), compras/factura de proveedor,
      facturas a clientes, clientes nuevos.
- [ ] E6 Conflictos y estado de sincronización ("X pendientes por subir").
- [ ] E7 Funciones nativas: impresora térmica, cajón de dinero.

## Pendiente del dueño del producto
- Cuenta de PowerSync (Cloud gratis) o decisión de autoalojarlo.
- Operaciones sin conexión además de ventas, compras, facturas y clientes.
- Cuántos equipos por negocio trabajan sin conexión a la vez.
- URL de producción.

## Fuentes (consultadas 2026-12-11)
- PowerSync Tauri SDK alpha: https://releases.powersync.com/announcements/introducing-the-powersync-tauri-sdk-alpha
- PowerSync Capacitor SDK: https://docs.powersync.com/client-sdks/reference/capacitor
- PowerSync precios / Open Edition: https://powersync.com/pricing
- ElectricSQL escrituras: https://electric-sql.com/docs/guides/writes
- Tauri 2 estable: https://v2.tauri.app/blog/tauri-20/
