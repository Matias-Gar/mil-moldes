import { fetchCompleteQuery } from "../lib/supabasePagination.js";
import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/SupabaseClient';

interface Producto {
  user_id: string;
  nombre: string;
  imagen_url?: string;
  precio: number;
  precio_base?: number;
  precio_compra?: number;
  stock?: number;
  stock_total?: number;
  codigo_barra?: string;
  codigo?: string;
  categoria?: string;
  unidad?: string;
  unidad_base?: string;
  unidades_alternativas?: string[];
  unidades_disponibles?: string[];
  factor_conversion?: number;
  variante_id?: number | string;
  color?: string;
  variantes?: Array<{
    variante_id?: number;
    id?: number;
    color?: string;
    stock?: number;
    stock_decimal?: number;
    precio?: number;
    sku?: string;
    codigo_barra?: string;
    imagen_url?: string;
    activo?: boolean;
  }>;
  categorias?: { categori?: string };
}

interface VarianteBusqueda {
  producto_id: string | number;
  id?: number;
  color?: string;
  stock?: number;
  stock_decimal?: number;
  precio?: number;
  sku?: string;
}

const SUPABASE_IN_CHUNK_SIZE = 200;

function chunkArray<T>(items: T[], size = SUPABASE_IN_CHUNK_SIZE) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function uniqueIds(ids: Array<string | number>) {
  return Array.from(new Set(ids.map((id) => String(id)).filter(Boolean)));
}

// simple util to group images by producto_id
function agruparImagenes(imgs: Array<{ producto_id: string | number; imagen_url?: string }>) {
  const out: Record<string, string[]> = {};
  imgs.forEach(i => {
    const id = String(i.producto_id);
    if (!out[id]) out[id] = [];
    if (i.imagen_url) out[id].push(i.imagen_url);
  });
  return out;
}

async function fetchAllCatalogRows(selectFields: string, sucursalId?: string) {
  let query = supabase.from('v_productos_catalogo').select(selectFields);
    if (sucursalId) query = query.eq('sucursal_id', sucursalId);
  const { data, error } = await fetchCompleteQuery(query, 'producto_id');
    if (error) throw error;
  return data as Array<Record<string, unknown>>;
}

async function fetchImagesForProductIds(ids: Array<string | number>, sucursalId?: string) {
  const { data, error } = await fetchCompleteQuery(() => {
    let query = supabase.from('producto_imagenes').select('producto_id, imagen_url');
      if (sucursalId) query = query.eq('sucursal_id', sucursalId);
    return query;
  }, 'id', { column: 'producto_id', values: ids });
      if (error) throw error;
  return data as Array<{ producto_id: string | number; imagen_url?: string }>;
}

function buildUnidadesDisponibles(unidadBase?: string, unidadesAlternativas?: string[]) {
  const base = String(unidadBase || '').trim();
  const alternativas = Array.isArray(unidadesAlternativas)
    ? unidadesAlternativas.map((u) => String(u || '').trim()).filter(Boolean)
    : [];
  if (!base) return alternativas;
  return [base, ...alternativas.filter((u) => u !== base)];
}

function getEffectiveVariantStock(variant: { stock?: number | null; stock_decimal?: number | null }) {
  const decimal = Number(variant?.stock_decimal);
  const legacy = Number(variant?.stock);
  return Math.max(0, Number.isFinite(decimal) ? decimal : legacy || 0);
}

function isSyntheticSingleVariant(variants: Producto['variantes']) {
  if (!Array.isArray(variants) || variants.length !== 1) return false;
  const label = String(variants[0]?.color || '').trim().toLocaleLowerCase('es');
  return label === 'unico' || label === 'único' || label === 'sin color';
}

async function enriquecerUnidades(productos: Producto[], sucursalId?: string) {
  const ids = uniqueIds(productos.map((p) => p.user_id).filter(Boolean));
  if (ids.length === 0) return productos;

  const productRows: Array<{
    user_id: string | number;
    imagen_url?: string;
    unidad_base?: string;
    unidades_alternativas?: string[];
    factor_conversion?: number;
    stock?: number;
  }> = [];
  const variantRowsAll: Array<{
    producto_id: string | number;
    id?: number;
    color?: string;
    stock?: number;
    stock_decimal?: number;
    precio?: number;
    sku?: string;
    imagen_url?: string;
  }> = [];

  for (const chunk of chunkArray(ids)) {
    let productosQuery = supabase
        .from('productos')
        .select('user_id, imagen_url, unidad_base, unidades_alternativas, factor_conversion, stock')
        .in('user_id', chunk);
    let variantesQuery = supabase
        .from('producto_variantes')
        .select('producto_id, id, color, stock, stock_decimal, precio, sku, imagen_url')
        .in('producto_id', chunk);
    if (sucursalId) {
      productosQuery = productosQuery.eq('sucursal_id', sucursalId);
      variantesQuery = variantesQuery.eq('sucursal_id', sucursalId);
    }

    const [{ data }, { data: variantRows }] = await Promise.all([fetchCompleteQuery(productosQuery, "user_id"), fetchCompleteQuery(variantesQuery)]);
    productRows.push(...((Array.isArray(data) ? data : []) as typeof productRows));
    variantRowsAll.push(...((Array.isArray(variantRows) ? variantRows : []) as typeof variantRowsAll));
  }

  const byId = new Map(
    productRows.map((row) => [
      String(row.user_id),
      {
        imagen_url: row.imagen_url,
        unidad_base: String(row.unidad_base || '').trim() || 'unidad',
        unidades_alternativas: Array.isArray(row.unidades_alternativas) ? row.unidades_alternativas : [],
        factor_conversion: Number(row.factor_conversion || 0) || undefined,
        stock: Number(row.stock ?? 0)
      }
    ])
  );
  const variantsByProductId = variantRowsAll.reduce<Record<string, Producto['variantes']>>((acc, row) => {
    const key = String(row.producto_id);
    if (!acc[key]) acc[key] = [];
    const effectiveStock = getEffectiveVariantStock(row);
    acc[key]?.push({
      id: row.id,
      variante_id: row.id,
      color: row.color,
      stock: Number(row.stock ?? 0),
      stock_decimal: effectiveStock,
      precio: Number(row.precio ?? 0) || undefined,
      sku: row.sku,
      imagen_url: row.imagen_url,
    });
    return acc;
  }, {});

  return productos.map((producto) => {
    const extra = byId.get(String(producto.user_id));
    if (!extra) return producto;
    const variantesReales = variantsByProductId[String(producto.user_id)];
    const variantes = Array.isArray(variantesReales) && variantesReales.length > 0
      ? variantesReales
      : producto.variantes;
    // "Unico" is an internal stock/SKU row, not a customer-selectable variant.
    // Its legacy price can become stale when the product price is edited, so it
    // must always inherit the product's current base price.
    const variantesConPrecio = isSyntheticSingleVariant(variantes)
      ? variantes?.map((variante) => ({ ...variante, precio: Number(producto.precio ?? 0) }))
      : variantes;
    const variantStock = Array.isArray(variantes) && variantes.length > 0
      ? variantes.reduce((acc, v) => acc + Math.max(0, Number(v.stock_decimal ?? v.stock ?? 0)), 0)
      : 0;
    const productStock = Number.isFinite(extra.stock) ? Math.max(0, extra.stock) : Math.max(0, Number(producto.stock || 0));
    return {
      ...producto,
      variantes: variantesConPrecio,
      imagen_url: extra.imagen_url || producto.imagen_url,
      unidad_base: extra.unidad_base,
      unidades_alternativas: extra.unidades_alternativas,
      unidades_disponibles: buildUnidadesDisponibles(extra.unidad_base, extra.unidades_alternativas),
      factor_conversion: extra.factor_conversion,
      unidad: producto.unidad ?? extra.unidad_base,
      stock: Array.isArray(variantes) && variantes.length > 0 ? variantStock : productStock
    };
  });
}

export function useProductos(_includeCost = false, sucursalId?: string) {
  const branchRef = useRef(sucursalId);
  // Keep asynchronous responses scoped to the branch from the latest render.
  // eslint-disable-next-line react-hooks/refs
  branchRef.current = sucursalId;
  const searchSequence = useRef(0);
  const catalogSequence = useRef(0);
  const [catalogBranch, setCatalogBranch] = useState<string | undefined>();
  const [resultsBranch, setResultsBranch] = useState<string | undefined>();
  const [productos, setProductos] = useState<Producto[]>([]);
  const [imagenes, setImagenes] = useState<Record<string, string[]>>({});
  const [searchResults, setSearchResults] = useState<Producto[]>([]);
  const [imageError, setImageError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchLoading, setSearchLoading] = useState(false);

  const loadImages = useCallback(async (ids: Array<string | number>, replace = false) => {
    try {
      const imgs = ids.length ? await fetchImagesForProductIds(ids, sucursalId) : [];
      const grouped = agruparImagenes(imgs);
      setImagenes(prev => replace ? grouped : { ...prev, ...grouped });
      setImageError(false);
    } catch (error) {
      // An image query failure must not discard the loaded sale products.
      console.error('No se pudieron consultar las imágenes de productos:', error);
      setImageError(true);
      if (replace) setImagenes({});
    }
  }, [sucursalId]);

  const fetchProductos = useCallback(async () => {
    const request = ++catalogSequence.current;
    if (!sucursalId) { setProductos([]); setImagenes({}); setLoading(false); return; }
    const selectFields = 'producto_id, nombre, precio_base, stock_total, codigo_barra, categoria, category_id, variantes';
    try {
      const data = await fetchAllCatalogRows(selectFields, sucursalId);
      const productosBase = Array.isArray(data)
        ? data.map((p) => {
            const variantes = Array.isArray(p.variantes)
              ? (p.variantes as Producto['variantes'])
              : [];
            const precioBase = Number(p.precio_base ?? 0);
            return {
              user_id: String(p.producto_id ?? ''),
              nombre: String(p.nombre ?? ''),
              precio: precioBase,
              precio_base: precioBase,
              precio_compra: undefined,
              stock: Number(p.stock_total ?? 0),
              stock_total: Number(p.stock_total ?? 0),
              codigo_barra: String(p.codigo_barra ?? ''),
              categoria: String(p.categoria ?? ''),
              categorias: { categori: String(p.categoria ?? '') },
              variantes
            } as Producto;
          })
        : [];
      const productosData = await enriquecerUnidades(productosBase, sucursalId);
      if (request !== catalogSequence.current || branchRef.current !== sucursalId) return;
      setCatalogBranch(sucursalId);
      setProductos(productosData);
      const ids = productosData.map(p => p.user_id).filter(Boolean);
      await loadImages(ids, true);
    } catch {
      if (request !== catalogSequence.current || branchRef.current !== sucursalId) return;
      setProductos([]);
      setImagenes({});
    }
    setLoading(false);
  }, [sucursalId, loadImages]);

  const searchProductos = useCallback(async (q: string) => {
    const request = ++searchSequence.current;
    if (!sucursalId) { setSearchResults([]); setSearchLoading(false); return [] as Producto[]; }
    setSearchLoading(true);
    try {
      const term = q.trim();
      let resultados: Producto[] = [];

      const normalizeCode = (value: unknown) => String(value ?? '').replace(/\D/g, '');
      const matchesBarcode = (input: string, stored: unknown) => {
        const a = normalizeCode(input);
        const b = normalizeCode(stored);
        if (!a || !b) return false;
        return a === b || (a.length === 13 && a.slice(0, 12) === b) || (b.length === 13 && b.slice(0, 12) === a);
      };

      // Primero, buscar por código de barras de variante si es numérico
      if (term.match(/^\d+$/) && term.length > 3) {
        const fallbackCode = term.length === 13 ? term.slice(0, -1) : '';
        let variantQuery = supabase
          .from('producto_variantes')
          .select('producto_id, id, color, stock, stock_decimal, precio, sku');
        if (sucursalId) variantQuery = variantQuery.eq('sucursal_id', sucursalId);

        if (fallbackCode) {
          variantQuery = variantQuery.or(`sku.eq.${term},sku.eq.${fallbackCode}`);
        } else {
          variantQuery = variantQuery.eq('sku', term);
        }

        const { data: variantMatches } = await fetchCompleteQuery(variantQuery, "id");

        if (Array.isArray(variantMatches) && variantMatches.length > 0) {
          const matchedVariants = (variantMatches as VarianteBusqueda[]).filter((variant) => matchesBarcode(term, variant.sku));
          
          if (matchedVariants.length > 0) {
            // Obtener los productos de las variantes encontradas
            const productIds = [...new Set(matchedVariants.map(v => v.producto_id))];
            let matchedQuery = supabase
              .from('v_productos_catalogo')
              .select('producto_id, nombre, precio_base, stock_total, codigo_barra, categoria, variantes')
              .in('producto_id', productIds)
              .limit(50);
            if (sucursalId) matchedQuery = matchedQuery.eq('sucursal_id', sucursalId);
            const { data: matchedProducts } = await matchedQuery;

            if (Array.isArray(matchedProducts)) {
              const productosEncontrados = (matchedProducts as Array<Record<string, unknown>>).map((p) => {
                const variantes = Array.isArray(p.variantes)
                  ? (p.variantes as Producto['variantes'])
                  : [];
                const precioBase = Number(p.precio_base ?? 0);
                const matchedVar = matchedVariants.find(v => v.producto_id === p.producto_id);
                return {
                  user_id: String(p.producto_id ?? ''),
                  nombre: String(p.nombre ?? ''),
                  precio: precioBase,
                  precio_base: precioBase,
                  precio_compra: undefined,
                  stock: matchedVar ? getEffectiveVariantStock(matchedVar as any) : Number(p.stock_total ?? 0),
                  stock_total: Number(p.stock_total ?? 0),
                  codigo_barra: String(p.codigo_barra ?? ''),
                  categoria: String(p.categoria ?? ''),
                  categorias: { categori: String(p.categoria ?? '') },
                  variantes,
                  // Preseleccionar la variante encontrada
                  variante_id: matchedVar?.id || matchedVar?.id,
                  color: matchedVar?.color || '',
                  codigo: String(matchedVar?.sku || '')
                } as Producto;
              });
              resultados = await enriquecerUnidades(productosEncontrados, sucursalId);
            }
          }
        }
      }

      const numericMatch = term.match(/^\d+$/);

      // Si no encontramos por sku de variante, buscar por codigo de barra del producto.
      if (resultados.length === 0 && numericMatch) {
        const fallbackCode = term.length === 13 ? term.slice(0, -1) : '';
        let query = supabase
          .from('v_productos_catalogo')
          .select('producto_id, nombre, precio_base, stock_total, codigo_barra, categoria, variantes')
          .limit(50);
        if (sucursalId) query = query.eq('sucursal_id', sucursalId);
        query = fallbackCode
          ? query.or(`codigo_barra.eq.${term},codigo_barra.eq.${fallbackCode}`)
          : query.eq('codigo_barra', term);
        const { data, error } = await query;
        if (error) throw error;
        const exactMatches = (Array.isArray(data) ? data : []).filter((p) => matchesBarcode(term, p.codigo_barra));
        const productosEncontrados = exactMatches.map((p) => {
          const variantes = Array.isArray(p.variantes)
            ? (p.variantes as Producto['variantes'])
            : [];
          const precioBase = Number(p.precio_base ?? 0);
          return {
            user_id: String(p.producto_id ?? ''),
            nombre: String(p.nombre ?? ''),
            precio: precioBase,
            precio_base: precioBase,
            precio_compra: undefined,
            stock: Number(p.stock_total ?? 0),
            stock_total: Number(p.stock_total ?? 0),
            codigo_barra: String(p.codigo_barra ?? ''),
            categoria: String(p.categoria ?? ''),
            categorias: { categori: String(p.categoria ?? '') },
            variantes
          } as Producto;
        });
        resultados = await enriquecerUnidades(productosEncontrados, sucursalId);
      }

      // Si no encontramos por código de variante, buscar por nombre/categoría
      if (resultados.length === 0) {
        const selectFields = 'producto_id, nombre, precio_base, stock_total, codigo_barra, categoria, variantes';
        let query = supabase
          .from('v_productos_catalogo')
          .select(selectFields)
          .order('nombre', { ascending: true })
          .limit(50);
        if (sucursalId) query = query.eq('sucursal_id', sucursalId);
        if (term) {
          query = query.or(`nombre.ilike.%${term}%,categoria.ilike.%${term}%`);
        }
        const { data, error } = await query;
        if (error) throw error;
        const productosEncontrados = Array.isArray(data)
          ? (data as Array<Record<string, unknown>>).map((p) => {
              const variantes = Array.isArray(p.variantes)
                ? (p.variantes as Producto['variantes'])
                : [];
              const precioBase = Number(p.precio_base ?? 0);
              return {
                user_id: String(p.producto_id ?? ''),
                nombre: String(p.nombre ?? ''),
                precio: precioBase,
                precio_base: precioBase,
                precio_compra: undefined,
                stock: Number(p.stock_total ?? 0),
                stock_total: Number(p.stock_total ?? 0),
                codigo_barra: String(p.codigo_barra ?? ''),
                categoria: String(p.categoria ?? ''),
                categorias: { categori: String(p.categoria ?? '') },
                variantes
              } as Producto;
            })
          : [];
        resultados = await enriquecerUnidades(productosEncontrados, sucursalId);
      }

      if (request !== searchSequence.current || branchRef.current !== sucursalId) return [] as Producto[];
      setResultsBranch(sucursalId);
      setSearchResults(resultados);
      // cargar imágenes para resultados
      const ids = resultados.map(r => r.user_id).filter(Boolean);
      await loadImages(ids);
      return resultados;
    } catch (e) {
      // console.error('searchProductos error', e);
      if (request === searchSequence.current && branchRef.current === sucursalId) setSearchResults([]);
      return [] as Producto[];
    } finally {
      if (request === searchSequence.current && branchRef.current === sucursalId) setSearchLoading(false);
    }
  }, [sucursalId, loadImages]);

  useEffect(() => {
    searchSequence.current++;
    // Clear visible suggestions immediately after a branch changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSearchResults([]);
    setSearchLoading(false);
    fetchProductos();
  }, [fetchProductos]);

  return {
    productos: sucursalId && catalogBranch === sucursalId ? productos : [],
    imagenes,
    imageError,
    searchResults: sucursalId && resultsBranch === sucursalId ? searchResults : [],
    loading,
    searchLoading,
    fetchProductos,
    searchProductos
  };
}
