-- Venta por peso: redondear HACIA ARRIBA el total de lo que se pesa.
--
-- Una báscula de precio hace una sola cuenta: precio por kilo × peso. 0,155 kg
-- de tomate a $5.600 son $868. Ese número es exacto y no se puede cobrar: la
-- moneda más chica es de $50. Hasta acá el POS cobraba $868 y el cajero
-- redondeaba de cabeza (o no), así que la caja nunca cuadraba al peso.
--
-- `settings.weight_round_step` es el múltiplo al que sube el total de CADA
-- línea que se vende por peso o medida (50 → $900; 100 → $900; 0 = como antes).
-- Siempre hacia arriba; un total que ya es múltiplo no se toca.
--
-- A qué líneas aplica: producto con `allows_fractions` (unidad kg, g, lb, L,
-- ml, m, cm) vendido suelto. Una caja tiene su precio fijo y un producto por
-- unidad no se pesa: no cambian. Los servicios tampoco.
--
-- Por qué en `create_sale` y no solo en la pantalla: el total lo calcula la
-- base desde precio × cantidad; el cliente no manda el `line_total`. Un
-- redondeo solo en el POS mostraría $900 y cobraría $868 — y un pago dividido
-- por $900 fallaría con "La suma de los pagos no coincide".
--
-- El cambio a `create_sale` es UNA asignación: después de calcular
-- `v_line_total`, se pasa por `round_up_to_step`. Todo lo que viene después
-- (tope del descuento de la línea, ofertas, comisión, IVA, total, pagos) ya
-- trabaja sobre `v_line_total`, así que hereda el redondeo sin tocarse.
-- `sale_items.unit_price` y `quantity` quedan como se pesó; `line_total` es lo
-- cobrado. Espejo en el cliente: `weighedTotalCents` (`lib/weighed-price.ts`)
-- vía `lineGross` (`services/pos.service.ts`). Si cambia uno, cambia el otro.
--
-- Se parcha por reemplazo textual sobre la definición VIVA (mismo método que
-- `20261011100000` con register_manual_movement): reescribir acá las 750
-- líneas de la función desde el repositorio pisaría cualquier ajuste aplicado
-- directo en la base. Si la línea ancla no está exactamente una vez, la
-- migración falla ENTERA (va en una transacción) y no cambia nada.

begin;

alter table public.settings
  add column if not exists weight_round_step integer not null default 0;

alter table public.settings
  drop constraint if exists settings_weight_round_step_check;
alter table public.settings
  add constraint settings_weight_round_step_check
  check (weight_round_step >= 0 and weight_round_step <= 100000);

comment on column public.settings.weight_round_step is
  'Múltiplo al que create_sale redondea HACIA ARRIBA el total de cada línea vendida por peso o medida (products.allows_fractions, suelta). 0 = sin redondeo.';

-- Si los permisos de `settings` son por columna, una columna nueva nace sin
-- ellos; si son por tabla, esto no cambia nada.
grant select (weight_round_step), insert (weight_round_step), update (weight_round_step)
  on public.settings to authenticated;

-- El múltiplo de `p_step` igual o inmediatamente superior a `p_amount`.
-- Sin paso (0 / NULL) o sin monto, devuelve el monto tal cual.
create or replace function public.round_up_to_step(p_amount numeric, p_step numeric)
returns numeric
language sql
immutable
set search_path to ''
as $function$
  select case
    when coalesce(p_step, 0) > 0 and p_amount > 0 then ceil(p_amount / p_step) * p_step
    else p_amount
  end
$function$;

revoke execute on function public.round_up_to_step(numeric, numeric) from public, anon;
grant  execute on function public.round_up_to_step(numeric, numeric) to authenticated;

do $patch$
declare
  v_count  integer;
  v_def    text;
  v_anchor constant text := 'v_line_total := v_unit_price * v_qty;';
  v_hits   integer;
begin
  select count(*) into v_count
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'create_sale';
  if v_count <> 1 then
    raise exception 'create_sale: se esperaba 1 función y hay %', v_count;
  end if;

  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'create_sale';

  -- Idempotente: volver a correr la migración no parcha dos veces.
  if position('round_up_to_step' in v_def) > 0 then
    raise notice 'create_sale ya redondea lo que se pesa: no se toca';
    return;
  end if;

  v_hits := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  if v_hits <> 1 then
    raise exception 'create_sale: la línea "%" aparece % veces (se esperaba 1). No se cambió nada.',
      v_anchor, v_hits;
  end if;

  v_def := replace(
    v_def,
    v_anchor,
    v_anchor || E'\n'
      || E'        -- Venta por peso (20261231100000): el total de la línea sube al\n'
      || E'        -- múltiplo de settings.weight_round_step. Solo lo que se pesa y suelto.\n'
      || E'        if coalesce(v_product.allows_fractions, false) and v_kind is distinct from ''package'' then\n'
      || E'          v_line_total := public.round_up_to_step(\n'
      || E'            v_unit_price * v_qty,\n'
      || E'            (select cfg.weight_round_step from public.settings cfg where cfg.user_id = v_uid)\n'
      || E'          );\n'
      || E'        end if;'
  );

  execute v_def;
end
$patch$;

commit;
