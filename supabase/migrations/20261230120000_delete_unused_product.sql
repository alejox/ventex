-- Eliminar un producto que NUNCA se usó (creado por error).
--
-- Hasta acá un producto solo se podía archivar. Archivar es lo correcto cuando
-- el producto tiene historial —las ventas, las compras y el kardex lo siguen
-- nombrando—, pero para el que se creó por error (nombre repetido, código mal
-- escaneado) dejaba basura para siempre en "Archivados" y, peor, su código de
-- barras seguía ocupado: `products_barcode_per_tenant` no deja crear el
-- producto bueno con ese mismo código.
--
-- Por qué un RPC y no un DELETE desde el cliente: `sale_items.product_id` y
-- `purchase_order_items.product_id` son ON DELETE SET NULL. Un borrado directo
-- NO falla: deja las ventas viejas sin producto, en silencio, y los reportes
-- por producto pierden esas líneas. Esta función revisa el historial con el
-- producto bloqueado y solo borra cuando no hay nada.
--
-- `p_dry_run = true` devuelve el mismo detalle sin borrar ni bloquear: es lo
-- que la pantalla consulta para decidir si ofrece "Eliminar" o solo "Archivar".
--
-- Qué cuenta como historial (cualquiera impide borrar):
--   sales      ventas que lo incluyen, o que lo consumieron como insumo
--   purchases  compras / facturas / cotizaciones con una línea suya
--   orders     pedidos a proveedor con una línea suya
--   recipes    recetas de OTROS productos que lo usan como insumo
--   batches    lotes de producción suyos o que lo consumieron
--   movements  movimientos de inventario que no son manuales (red de
--              seguridad: una venta o compra borrada deja su kardex)
--
-- Lo que SÍ se va con el producto, por CASCADE: sus movimientos manuales (el
-- stock inicial y los ajustes de un producto que nunca se vendió no son
-- historia de nada) y su propia receta.
--
-- Orden de bloqueo: recetas → productos, igual que el resto del módulo.

create or replace function public.delete_product(
  p_product_id uuid,
  p_dry_run    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid       uuid := public.get_effective_user_id();
  v_sales     integer;
  v_purchases integer;
  v_orders    integer;
  v_recipes   integer;
  v_batches   integer;
  v_movements integer;
  v_can       boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  if not public.worker_can('inventory_edit') then
    raise exception 'SIN_PERMISO: no tienes permiso para editar el inventario'
      using errcode = '42501';
  end if;

  if coalesce(p_dry_run, false) then
    perform 1 from public.products where id = p_product_id and user_id = v_uid;
  else
    -- La receta propia cae por CASCADE: se bloquea ANTES que el producto para
    -- respetar el orden recetas → productos de save_recipe / create_sale.
    perform 1 from public.recipes
     where product_id = p_product_id and user_id = v_uid
     order by id
       for update;
    perform 1 from public.products
     where id = p_product_id and user_id = v_uid
       for update;
  end if;

  if not found then
    raise exception 'PRODUCTO_INEXISTENTE: el producto ya no existe'
      using errcode = 'P0002';
  end if;

  select count(distinct si.sale_id) into v_sales
    from public.sale_items si
   where si.product_id = p_product_id
      or exists (
        select 1 from public.sale_item_consumptions c
         where c.sale_item_id = si.id and c.ingredient_id = p_product_id
      );

  select count(distinct ii.invoice_id) into v_purchases
    from public.invoice_items ii
   where ii.product_id = p_product_id;

  select count(distinct poi.purchase_order_id) into v_orders
    from public.purchase_order_items poi
   where poi.product_id = p_product_id;

  select count(distinct ri.recipe_id) into v_recipes
    from public.recipe_items ri
   where ri.ingredient_id = p_product_id;

  select count(*) into v_batches
    from public.production_batches b
   where b.product_id = p_product_id
      or exists (
        select 1 from public.production_batch_items bi
         where bi.batch_id = b.id and bi.ingredient_id = p_product_id
      );

  select count(*) into v_movements
    from public.inventory_movements m
   where m.product_id = p_product_id
     and coalesce(m.reference_type, 'manual') <> 'manual';

  v_can := (v_sales + v_purchases + v_orders + v_recipes + v_batches + v_movements) = 0;

  if v_can and not coalesce(p_dry_run, false) then
    delete from public.products where id = p_product_id and user_id = v_uid;
  end if;

  return jsonb_build_object(
    'deleted',    v_can and not coalesce(p_dry_run, false),
    'can_delete', v_can,
    'sales',      v_sales,
    'purchases',  v_purchases,
    'orders',     v_orders,
    'recipes',    v_recipes,
    'batches',    v_batches,
    'movements',  v_movements
  );
end;
$function$;

revoke execute on function public.delete_product(uuid, boolean) from public, anon;
grant  execute on function public.delete_product(uuid, boolean) to authenticated;
