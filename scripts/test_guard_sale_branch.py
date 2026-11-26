import json, socket, subprocess, tempfile
from pathlib import Path
b = Path(r'C:\Program Files\PostgreSQL\18\bin')
r = Path(tempfile.mkdtemp(prefix='sale-branch-test-')); data=r/'db'
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0)); port=sock.getsockname()[1]
def run(args, **kwargs):
    if Path(args[0]).name == 'pg_ctl.exe':
        return subprocess.run([str(x) for x in args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0), timeout=60, **kwargs)
    return subprocess.run([str(x) for x in args], capture_output=True, text=True, encoding='utf-8', creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0), timeout=60, **kwargs)
def check(p):
    if p.returncode: raise RuntimeError((p.stderr or 'PostgreSQL command failed')[-2000:])
check(run([b/'initdb.exe','-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']))
check(run([b/'pg_ctl.exe','-D',data,'-l',r/'server.log','-o',f'-h 127.0.0.1 -p {port}','-w','start']))
psql=[b/'psql.exe','-X','-h','127.0.0.1','-p',str(port),'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-At']
try:
    original=Path('scripts/inventory_integrity_v3_operations.sql').read_text(encoding='utf-8')
    start=original.index('create or replace function public.crear_venta_completa(')
    end=original.index('end $$;',start)+len('end $$;')
    fixture='''
CREATE ROLE anon; CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE TABLE sucursales(id uuid,activa bool);
INSERT INTO sucursales VALUES ('00000000-0000-0000-0000-000000000011',true),('00000000-0000-0000-0000-000000000012',true);
CREATE TABLE carritos_pendientes(id bigint,sucursal_id uuid,estado text,confirmado_pago bool,venta_id bigint,procesado_at timestamptz,procesado_por uuid);
CREATE TABLE business_audit_events(event_type text,entity_type text,entity_id text,usuario_id uuid,usuario_email text,sucursal_id uuid,metadata jsonb);
CREATE FUNCTION inventory_assert_role(text[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE FUNCTION inventory_role() RETURNS text LANGUAGE sql AS $$ SELECT 'vendedor'::text $$;
CREATE FUNCTION user_can_access_sucursal(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='00000000-0000-0000-0000-000000000011'::uuid $$;
CREATE FUNCTION crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{"id":42}'::jsonb $$;
CREATE FUNCTION crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT public.crear_venta_completa($1,$2,$3,$4,$5,$6) $$;
CREATE FUNCTION crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT public.crear_venta_completa($1,$2,$3,$4,$5,$6,$7) $$;
''' + original[start:end]
    check(run(psql,input=fixture))
    check(run(psql,input='GRANT EXECUTE ON FUNCTION public.crear_venta_completa(jsonb,jsonb,jsonb,uuid,text,text,uuid,text,bigint) TO authenticated;'))
    check(run(psql+['-f','scripts/guard_sale_branch.sql']))
    check(run(psql+['-v','apply=1','-f','scripts/guard_sale_branch.sql']))
    base="SELECT crear_venta_completa('{}'::jsonb,'[]'::jsonb,'[]'::jsonb,NULL,NULL,'main',%s::uuid,'test',NULL)"
    for branch, allowed in [('NULL',False),("'00000000-0000-0000-0000-000000000012'",False),("'00000000-0000-0000-0000-000000000011'",True)]:
        out=run(psql+['-c',base%branch]); assert (out.returncode==0)==allowed,(branch,out.stderr)
    check(run(psql, input="GRANT USAGE ON SCHEMA public TO anon, authenticated;"))
    allowed = run(psql, input="SET ROLE authenticated; " + base%"'00000000-0000-0000-0000-000000000011'")
    assert allowed.returncode == 0, allowed.stderr
    for role in ['anon', 'authenticated']:
        denied = run(psql, input=f"SET ROLE {role}; SELECT crear_venta_completa('{{}}'::jsonb,'[]'::jsonb,'[]'::jsonb,NULL,NULL,'main')")
        assert denied.returncode != 0 and 'permission denied' in denied.stderr, denied.stderr
    assert run(psql+['-v','apply=1','-f','scripts/guard_sale_branch.sql']).returncode != 0
    print(json.dumps({'resultado':'PASS','preview':'sin cambios','sucursal_vacia':'rechazada','sucursal_ajena':'rechazada','sucursal_asignada':'aceptada','reinstalacion':'rechazada','base':'temporal aislada'}))
finally:
    stop=run([b/'pg_ctl.exe','-D',data,'-m','fast','-w','stop'])
    print(json.dumps({'servidor_temporal_detenido':stop.returncode==0}))
