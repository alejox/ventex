-- Salidas de inventario con motivo: uso personal, dañado, vencido, regalo.
--
-- El dueño de una tienda se lleva productos para la casa. Hasta acá las dos
-- formas de sacarlos del sistema mentían: venderlos en $0 infla las ventas y
-- baja el ticket promedio; fiárselos a sí mismo deja una deuda en Cuentas por
-- cobrar que nadie va a cobrar. Lo que pasó es que salió mercancía sin que
-- entrara plata: eso es una SALIDA de inventario, y lo único que le faltaba
-- era poder decir por qué — y sumar cuánto se ha ido por cada motivo.
--
-- `inventory_movements.reason` es ese motivo. Solo lo llevan las salidas
-- manuales; ventas, compras, recetas y ajustes ya dicen por qué movieron stock
-- en `reference_type`.
--
-- No se toca `register_manual_movement` (permiso, bloqueo del producto, tope
-- de stock, kardex): `register_stock_withdrawal` la llama tal cual y después
-- le pone el motivo al movimiento que acaba de escribir, en la misma
-- transacción. Es aditivo: sin esta migración la app guarda el motivo como
-- prefijo de la nota y todo lo demás funciona igual.

begin;

alter table public.inventory_movements
  add column if not exists reason text;

alter table public.inventory_movements
  drop constraint if exists inventory_movements_reason_check;
alter table public.inventory_movements
  add constraint inventory_movements_reason_check
  check (reason is null or reason in ('uso_personal', 'danado', 'vencido', 'regalo', 'otro'));

comment on column public.inventory_movements.reason is
  'Motivo de una salida manual que no es venta (uso_personal, danado, vencido, regalo, otro). NULL en todo lo demás.';

-- "Cuánto se fue por uso personal este mes": por negocio, motivo y fecha.
create index if not exists inventory_movements_reason_idx
  on public.inventory_movements (user_id, reason, created_at desc)
  where reason is not null;

-- Si los permisos de la tabla son por columna, la nueva nace sin lectura.
grant select (reason) on public.inventory_movements to authenticated;

create or replace function public.register_stock_withdrawal(
  p_product_id uuid,
  p_quantity   numeric,
  p_reason     text,
  p_notes      text default null,
  p_unit_mode  text default 'unit'
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid   uuid := public.get_effective_user_id();
  v_actor uuid := (select auth.uid());
  v_id    uuid;
begin
  if v_actor is null then
    raise exception 'No autenticado';
  end if;

  if p_reason is null or p_reason not in ('uso_personal', 'danado', 'vencido', 'regalo', 'otro') then
    raise exception 'MOTIVO_INVALIDO: el motivo de la salida no es válido' using errcode = '22023';
  end if;

  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La cantidad tiene que ser mayor que cero' using errcode = '22023';
  end if;

  -- Toda la validación de siempre (permiso inventory_stock, producto del
  -- negocio, cantidad entera, stock suficiente) y la escritura del kardex.
  perform public.register_manual_movement(p_product_id, 'out', p_quantity, p_notes, p_unit_mode);

  -- El movimiento que acaba de escribir esa llamada: mismo negocio, producto y
  -- persona, en ESTA transacción (`created_at` toma now(), que es la hora de
  -- inicio de la transacción) y todavía sin motivo.
  select m.id into v_id
    from public.inventory_movements m
   where m.user_id = v_uid
     and m.product_id = p_product_id
     and m.type = 'out'
     and m.reference_type = 'manual'
     and m.created_by is not distinct from v_actor
     and m.created_at = now()
     and m.reason is null
   order by m.id
   limit 1;

  if v_id is null then
    raise exception 'No se pudo registrar el motivo de la salida';
  end if;

  update public.inventory_movements set reason = p_reason where id = v_id;
end;
$function$;

revoke all on function public.register_stock_withdrawal(uuid, numeric, text, text, text) from public;
revoke all on function public.register_stock_withdrawal(uuid, numeric, text, text, text) from anon;
grant execute on function public.register_stock_withdrawal(uuid, numeric, text, text, text) to authenticated, service_role;

commit;
