-- Ventas: separar lo fiado de lo vendido.
--
-- La tarjeta de la pantalla de Ventas sumaba `revenue` (el total de las ventas
-- completadas) y lo llamaba "Ingresos". Una venta fiada es una venta —salió
-- mercadería, hay comisión— pero no es plata que entró: con fiados en el día,
-- ese número no cuadra con la caja ni con Reportes (que ya van por lo cobrado).
--
-- `sales_summary` suma una clave, `credit_total`: lo que quedó fiado dentro de
-- `revenue`. La pantalla muestra "Vendido" y, si hubo fiado, "Cobrado X · Fiado
-- Y". Nada más cambia: `revenue`, los conteos y el ticket promedio son los
-- mismos, y los filtros aplican igual. El cliente tolera que la clave no exista
-- (antes de aplicar esta migración no muestra el desglose).
--
-- Mismo cuerpo que 20261007150100 salvo `credit_total`. Sigue siendo SECURITY
-- INVOKER: el alcance por negocio lo pone la RLS de sales y sale_payments.

create or replace function public.sales_summary(p_from timestamp with time zone default null::timestamp with time zone, p_to timestamp with time zone default null::timestamp with time zone, p_customer text default null::text, p_payment_method text default null::text, p_transfer_method text default null::text, p_product_id uuid default null::uuid, p_service_id uuid default null::uuid, p_category_id uuid default null::uuid)
 returns json
 language sql
 stable
 set search_path to ''
as $function$
  with filtro as (
    select case
      when p_customer is null or btrim(p_customer) = '' then null
      else '%' || replace(replace(replace(btrim(p_customer), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    end as patron
  ),
  scoped as (
    select s.id, s.status, s.total, s.payment_method
    from public.sales s
    left join public.customers c on c.id = s.customer_id
    cross join filtro f
    where (p_from is null or s.created_at >= p_from)
      and (p_to   is null or s.created_at <  p_to)
      and (f.patron is null or c.full_name ilike f.patron)
      and (p_payment_method is null or s.payment_method = p_payment_method)
      and (p_transfer_method is null or s.transfer_method = p_transfer_method)
      and (
        (p_product_id is null and p_service_id is null and p_category_id is null)
        or exists (
          select 1
          from public.sale_items li
          left join public.products pr on pr.id = li.product_id
          left join public.services sv on sv.id = li.service_id
          where li.sale_id = s.id
            and (p_product_id  is null or li.product_id = p_product_id)
            and (p_service_id  is null or li.service_id = p_service_id)
            and (p_category_id is null or coalesce(pr.category_id, sv.category_id) = p_category_id)
        )
      )
  ),
  completadas as (
    select id, total, payment_method from scoped where status = 'completed'
  ),
  -- Lo fiado de cada venta completada: con filas en sale_payments manda el
  -- detalle (un pago dividido solo fía su tramo 'credito'); una venta sin
  -- filas se fió entera solo si su método es 'credito'. Mismo criterio que
  -- `received` en finance_overview, visto del otro lado.
  fiado as (
    select coalesce(sum(
      case
        when pay.n > 0 then pay.credit
        when cp.payment_method = 'credito' then cp.total
        else 0
      end
    ), 0) as total
    from completadas cp
    left join lateral (
      select count(*) as n,
             coalesce(sum(p.amount) filter (where p.payment_method = 'credito'), 0) as credit
      from public.sale_payments p
      where p.sale_id = cp.id
    ) pay on true
  ),
  lineas as (
    select li.quantity, li.line_total
    from public.sale_items li
    join completadas cp on cp.id = li.sale_id
    left join public.products pr on pr.id = li.product_id
    left join public.services sv on sv.id = li.service_id
    where (p_product_id is not null or p_service_id is not null or p_category_id is not null)
      and (p_product_id  is null or li.product_id = p_product_id)
      and (p_service_id  is null or li.service_id = p_service_id)
      and (p_category_id is null or coalesce(pr.category_id, sv.category_id) = p_category_id)
  )
  select json_build_object(
    'sales_count',     (select count(*) from scoped),
    'revenue',         (select coalesce(sum(total), 0) from completadas),
    -- Cuánto de `revenue` quedó fiado: vendido, pero no cobrado al vender.
    'credit_total',    (select total from fiado),
    'completed_count', (select count(*) from completadas),
    -- Las ventas de total 0 (premio canjeado entero) no entran al promedio.
    'ticket_count',    (select count(*) from completadas where total > 0),
    'avg_ticket',      (select coalesce(avg(total) filter (where total > 0), 0) from completadas),
    'item_units',      (select coalesce(sum(quantity), 0) from lineas),
    'item_revenue',    (select coalesce(sum(line_total), 0) from lineas),
    'item_avg_price',  (select case when coalesce(sum(quantity), 0) > 0
                                    then sum(line_total) / sum(quantity)
                                    else 0 end
                        from lineas)
  );
$function$;
