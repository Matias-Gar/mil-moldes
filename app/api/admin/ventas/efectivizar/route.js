import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/SupabaseAdminClient';
import { getUserIdFromRequest } from '@/lib/authUserFromRequest';

// The RPC still runs with the seller's JWT, never with the service role.
export async function POST(request) {
  const userId = await getUserIdFromRequest(request);
  if (!userId) return NextResponse.json({ error: 'Sesión inválida o vencida.' }, { status: 401 });
  let payload;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: 'Datos de venta inválidos.' }, { status: 400 });
  }
  const branchId = typeof payload?.sucursal_id === 'string' ? payload.sucursal_id : '';
  if (!branchId || !payload?.idempotency_key || !Array.isArray(payload?.items) || !payload.items.length) {
    return NextResponse.json({ error: 'Faltan la sucursal, los productos o la clave de venta.' }, { status: 400 });
  }
  const [{ data: profile, error: profileError }, { data: branch, error: branchError }] = await Promise.all([
    supabaseAdmin.from('perfiles').select('rol').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('sucursales').select('id,activa').eq('id', branchId).maybeSingle(),
  ]);
  if (profileError || branchError) return NextResponse.json({ error: 'No se pudo verificar la sucursal. Reintenta la misma venta.' }, { status: 503 });
  const role = String(profile?.rol || '').toLowerCase();
  if (!['admin', 'administracion', 'vendedor'].includes(role) || !branch || !branch.activa) {
    return NextResponse.json({ error: 'No tienes permiso para vender en esta sucursal.' }, { status: 403 });
  }
  if (role !== 'admin') {
    const { data: assignment, error } = await supabaseAdmin.from('usuario_sucursales')
      .select('usuario_id').eq('usuario_id', userId).eq('sucursal_id', branchId).eq('activo', true).maybeSingle();
    if (error) return NextResponse.json({ error: 'No se pudo verificar la asignación. Reintenta la misma venta.' }, { status: 503 });
    if (!assignment) return NextResponse.json({ error: 'El usuario no está asignado a esta sucursal.' }, { status: 403 });
  }
  const productIds = [...new Set(payload.items.map((item) => String(item?.producto_id || '')).filter(Boolean))];
  if (productIds.length !== new Set(payload.items.map((item) => String(item?.producto_id || ''))).size || productIds.length === 0) {
    return NextResponse.json({ error: 'Hay productos inv?lidos en la venta.' }, { status: 400 });
  }
  for (let offset = 0; offset < productIds.length; offset += 100) {
    const chunk = productIds.slice(offset, offset + 100);
    const { data: products, error } = await supabaseAdmin.from('productos').select('user_id')
      .eq('sucursal_id', branchId).or('archivado.eq.false,archivado.is.null').in('user_id', chunk);
    if (error) return NextResponse.json({ error: 'No se pudieron verificar los productos. Reintenta la misma venta.' }, { status: 503 });
    if (products.length !== chunk.length) return NextResponse.json({ error: 'Un producto no pertenece a la sucursal o est? archivado.' }, { status: 403 });
  }
  const token = request.headers.get('authorization')?.slice(7).trim();
  const userClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await userClient.rpc('crear_venta_completa', {
    p_venta: payload.venta, p_items: payload.items, p_pagos: payload.pagos || [],
    p_usuario_id: userId, p_usuario_email: null, p_cashbox_id: payload.cashbox_id || 'main',
    p_sucursal_id: branchId, p_idempotency_key: payload.idempotency_key, p_pedido_id: payload.pedido_id || null,
  });
  if (error) return NextResponse.json({ error: error.message || 'No se pudo registrar la venta.' }, { status: 400 });
  return NextResponse.json({ data });
}
