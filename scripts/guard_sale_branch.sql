-- Prepare a guarded update of the 9-argument sale entry point.
-- Run only after inspecting the active definition and testing on a restored database.
-- psql -v apply=1 -f scripts/guard_sale_branch.sql applies it atomically.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $audit$
DECLARE
  fn regprocedure := to_regprocedure('public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text,bigint)');
  definition text;
BEGIN
  IF fn IS NULL THEN RAISE EXCEPTION 'Sale entry point missing'; END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      (6,'e0f77ccc7e386d9ce6e0007bc43d9e38'),
      (7,'e33b292ce290a287d5e598857a8adbb0'),
      (8,'bb0b245c8513e6422676014bb824341d'),
      (9,'70a2b2c67a2be70350245a6b13802794')
    ) AS expected(argc,hash)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname='crear_venta_completa'
        AND p.pronargs=expected.argc AND md5(pg_get_functiondef(p.oid))=expected.hash
    )
  ) THEN RAISE EXCEPTION 'Sale functions differ from the reviewed database snapshot'; END IF;
  SELECT pg_get_functiondef(fn) INTO definition;
  IF position('MIL_MOLDES_SALE_BRANCH_GUARD_V1' in definition) > 0 THEN
    RAISE EXCEPTION 'Branch guard already installed';
  END IF;
  IF position(E'begin\n  if p_pedido_id is not null then' in replace(definition, E'\r\n', E'\n')) = 0
     OR position('p_idempotency_key||' in definition) = 0
     OR position('public.crear_venta_completa(p_venta,p_items,p_pagos' in definition) = 0 THEN
    RAISE EXCEPTION 'Sale definition differs from reviewed v3; inspect before applying';
  END IF;
  RAISE NOTICE 'Compatible sale entry point found; no change in preview';
END $audit$;
\if :{?apply}
\if :apply
DO $install$
DECLARE
  fn regprocedure := to_regprocedure('public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text,bigint)');
  definition text;
  marker text := E'begin\n  if p_pedido_id is not null then';
  replacement text := $guard$begin
  -- MIL_MOLDES_SALE_BRANCH_GUARD_V1
  perform public.inventory_assert_role(array['admin','administracion','vendedor']);
  if p_sucursal_id is null then
    raise exception using errcode='42501', message='Debe confirmar una sucursal para la venta';
  end if;
  if not exists (select 1 from public.sucursales where id=p_sucursal_id and activa=true) then
    raise exception using errcode='42501', message='Sucursal inexistente o inactiva';
  end if;
  if public.inventory_role() <> 'admin' and not public.user_can_access_sucursal(p_sucursal_id) then
    raise exception using errcode='42501', message='Usuario no asignado a la sucursal';
  end if;
  if p_pedido_id is not null then$guard$;
BEGIN
  SELECT replace(pg_get_functiondef(fn), E'\r\n', E'\n') INTO definition;
  IF position(marker in definition)=0 THEN RAISE EXCEPTION 'Sale definition changed during audit'; END IF;
  IF position($old$    if coalesce(v_order.estado,case when v_order.confirmado_pago then 'confirmado' else 'pendiente' end)<>'pendiente' then$old$ IN definition)=0 THEN
    RAISE EXCEPTION 'Order retry definition differs from reviewed version';
  END IF;
  definition := replace(definition,
    $old$    if coalesce(v_order.estado,case when v_order.confirmado_pago then 'confirmado' else 'pendiente' end)<>'pendiente' then$old$,
    $retry$    if v_order.venta_id is not null and exists (
      select 1 from public.inventory_idempotency i
      where i.key=p_idempotency_key||':pedido:'||p_pedido_id::text
        and i.operation='crear_venta' and i.usuario_id=auth.uid()
        and i.response->>'id'=v_order.venta_id::text
    ) then
      v_result:=public.crear_venta_completa(p_venta,p_items,p_pagos,p_usuario_id,p_usuario_email,p_cashbox_id,p_sucursal_id,
        p_idempotency_key||':pedido:'||p_pedido_id::text);
      return v_result||jsonb_build_object('pedido_id',p_pedido_id);
    end if;
    if coalesce(v_order.estado,case when v_order.confirmado_pago then 'confirmado' else 'pendiente' end)<>'pendiente' then$retry$);
  EXECUTE replace(definition,marker,replacement);
END $install$;
-- Solo se restringe la ejecuci?n directa de las funciones internas de venta.
-- La funci?n de nueve argumentos sigue accesible al vendedor autenticado y
-- llama a las funciones internas como propietario (SECURITY DEFINER).
REVOKE EXECUTE ON FUNCTION public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text,bigint) FROM PUBLIC, anon;
DO $verify$
DECLARE fn record;
BEGIN
  FOR fn IN SELECT p.oid,p.pronargs FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='crear_venta_completa' AND p.pronargs IN (6,7,8,9)
  LOOP
    IF has_function_privilege('anon',fn.oid,'EXECUTE') OR
       (fn.pronargs < 9 AND has_function_privilege('authenticated',fn.oid,'EXECUTE')) OR
       (fn.pronargs = 9 AND NOT has_function_privilege('authenticated',fn.oid,'EXECUTE')) THEN
      RAISE EXCEPTION 'Unexpected effective permissions on sale function with % arguments',fn.pronargs;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='crear_venta_completa' AND p.pronargs IN (6,7,8,9)) <> 4 THEN
    RAISE EXCEPTION 'Unexpected sale overload count';
  END IF;
END $verify$;
\endif
\endif
COMMIT;
