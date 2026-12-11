# PowerSync — configuración

Plan y decisiones: `odd/tasks/apps-nativas-offline.md`.

## 1. Supabase (SQL Editor, una sola vez)

La contraseña se escribe SOLO en el editor de Supabase y en el panel de
PowerSync. Nunca en el repo ni en un chat.

```sql
-- Usuario de solo lectura para la replicación de PowerSync.
create role powersync_role with replication bypassrls login password '<CONTRASEÑA_LARGA>';

-- Tablas de la prueba técnica + membresías (para saber de qué negocio es cada usuario).
grant select on public.products, public.customers, public.workspace_memberships to powersync_role;

-- La publicación TIENE que llamarse "powersync".
create publication powersync for table public.products, public.customers, public.workspace_memberships;
```

Si ya se creó la publicación sin `workspace_memberships`:

```sql
grant select on public.workspace_memberships to powersync_role;
alter publication powersync add table public.workspace_memberships;
```

Cada tabla que se sume a la sincronización va al `grant` Y a la publicación.

## 2. Reglas de sincronización

Pegar `sync-rules.yaml` en el panel de PowerSync (instancia → Sync Rules) y
desplegar.

## 3. Vigilar la replicación

PowerSync usa una ranura de replicación lógica. Si la instancia se apaga sin
borrarse, Postgres acumula WAL para ella y el disco se llena. Revisar:

```sql
select slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) as retenido
from pg_replication_slots;
```

Una ranura `active = false` con mucho retenido y sin instancia que la use se
borra con `select pg_drop_replication_slot('<slot_name>');`.
