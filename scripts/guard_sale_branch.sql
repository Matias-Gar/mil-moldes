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
