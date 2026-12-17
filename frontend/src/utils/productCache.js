import axios from 'axios';
import { API_URL } from './constants';

const CACHE_KEY = 'madame_pastel_products_cache_v1';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutos

let inMemoryProducts = null;
let inMemoryTimestamp = 0;
let inFlightPromise = null;

const readStorageCache = () => {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.data) || typeof parsed.timestamp !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const writeStorageCache = (data, timestamp) => {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ data, timestamp }));
  } catch {
    // Ignorar errores de cuota de almacenamiento o modo privado
  }
};

/**
 * Devuelve la lista de productos almacenada en caché (memoria o sessionStorage) si existe,
 * incluso si está vencida (útil para mostrar inmediatamente mientras se revalida).
 */
export const getCachedProductsSnapshot = () => {
  if (Array.isArray(inMemoryProducts)) {
    return inMemoryProducts;
  }
  const stored = readStorageCache();
  if (stored) {
    inMemoryProducts = stored.data;
    inMemoryTimestamp = stored.timestamp;
    return stored.data;
  }
  return null;
};

/**
 * Indica si la caché actual sigue fresca (dentro del TTL).
 */
export const isProductsCacheFresh = () => {
  if (!Array.isArray(inMemoryProducts)) {
    const stored = readStorageCache();
    if (!stored) return false;
    inMemoryProducts = stored.data;
    inMemoryTimestamp = stored.timestamp;
  }
  return Date.now() - inMemoryTimestamp < CACHE_TTL_MS;
};

const TRANSIENT_STATUS_CODES = new Set([502, 503, 504]);

const isTransientCatalogError = (err) => {
  if (!err) return false;
  if (!err.response) return true;
  return TRANSIENT_STATUS_CODES.has(err.response.status);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Obtiene todos los productos deduplicando peticiones concurrentes, reintentando ante
 * errores transitorios (por ejemplo cold start en Render Free) y guardando en caché.
 */
export const fetchProductsWithCache = async ({
  forceRefresh = false,
  retries = 2,
  retryDelayMs = 2000
} = {}) => {
  if (!forceRefresh && isProductsCacheFresh()) {
    return inMemoryProducts;
  }

  if (!forceRefresh && inFlightPromise) {
    return inFlightPromise;
  }

  const runRequest = async () => {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const { data } = await axios.get(`${API_URL}/products`);
        const list = Array.isArray(data) ? data : [];
        const now = Date.now();
        inMemoryProducts = list;
        inMemoryTimestamp = now;
        writeStorageCache(list, now);
        return list;
      } catch (err) {
        lastError = err;
        if (attempt < retries && isTransientCatalogError(err)) {
          if (retryDelayMs > 0) {
            await sleep(retryDelayMs * (attempt + 1));
          }
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  };

  inFlightPromise = runRequest().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
};

/**
 * Busca un producto por ID en la caché local (si existe).
 */
export const getCachedProductById = (id) => {
  if (!id) return null;
  const list = getCachedProductsSnapshot();
  if (!Array.isArray(list)) return null;
  return list.find((item) => String(item._id || item.id) === String(id)) || null;
};

/**
 * Limpia la caché de productos en el cliente (por ejemplo, al crear/editar/eliminar desde Admin).
 */
export const invalidateClientProductsCache = () => {
  inMemoryProducts = null;
  inMemoryTimestamp = 0;
  inFlightPromise = null;
  try {
    sessionStorage.removeItem(CACHE_KEY);
  } catch {
    // Ignorar errores de sessionStorage
  }
};
