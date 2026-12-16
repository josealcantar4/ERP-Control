/**
 * Servicio para la descarga, indexación por lotes en IndexedDB, caché en memoria y búsqueda rápida del catálogo central de productos.
 */

import { doc, getDoc, setDoc, deleteDoc, collection, getDocs, onSnapshot, writeBatch, query, where } from 'firebase/firestore';
import { db, auth, isFirebaseConfigured } from '../../config/firebase';
import * as XLSX from 'xlsx';

const DB_NAME = 'ERP_Catalog_DB';
const DB_VERSION = 3;
const STORE_BASE = 'catalogo_base_local';
const STORE_CLEAN = 'catalogo_limpio_local';
const STORE_RELATED = 'catalogo_relacionados_local';

const DEFAULT_FILE_ID = '1BKAflq-3XwRVvRngQXxYXpSRBDPbcQom';
export const CATALOG_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{25,45}$/;

export function isValidCatalogFileId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('http://') ||
    lower.includes('https://') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    return false;
  }
  return CATALOG_FILE_ID_REGEX.test(trimmed);
}
const STORAGE_KEY_FILE_ID = 'erp_catalog_file_id';
const STORAGE_KEY_SYNCED_ID = 'erp_catalog_synced_id';
const STORAGE_KEY_LAST_SYNC = 'erp_catalog_last_sync_date';
const STORAGE_KEY_TOTAL_RECORDS = 'erp_catalog_total_records';
const STORAGE_KEY_LAST_SIZE = 'erp_catalog_last_size';
const STORAGE_KEY_LAST_MODIFIED = 'erp_catalog_last_modified';
const STORAGE_KEY_LAST_UPLOAD_ID = 'erp_catalog_last_upload_id';
const STORAGE_KEY_LAST_FINGERPRINT = 'erp_catalog_last_fingerprint';
const STORAGE_KEY_EXCEL_ROWS = 'erp_catalog_excel_rows';
const STORAGE_KEY_DUPLICATES = 'erp_catalog_duplicates_count';
const STORAGE_KEY_CODE_VERSION = 'erp_catalog_code_version';
const CURRENT_CODE_VERSION = 'v7_dept_col_p';
const STORAGE_KEY_RELATED = 'erp_catalog_related_codes';
const STORAGE_KEY_RELATED_CURSOR = 'erp_related_codes_last_updated_at';
const STORAGE_KEY_CLEAN_CURSOR = 'erp_clean_catalog_last_updated_at';
const STORAGE_KEY_INACTIVE_CODES = 'erp_catalog_inactive_codes';

let memoryCache = null;
let cachedInactiveCodesSet = null;

function getInactiveCodesSet() {
  if (cachedInactiveCodesSet instanceof Set) {
    return cachedInactiveCodesSet;
  }
  const set = new Set();
  try {
    const raw = localStorage.getItem(STORAGE_KEY_INACTIVE_CODES);
    if (raw) {
      raw.split('|').forEach((code) => {
        if (code) set.add(code);
      });
    }
  } catch (_) {}
  cachedInactiveCodesSet = set;
  return set;
}

function saveInactiveCodesSet(codes = []) {
  const nextSet = new Set(codes.filter(Boolean).map(c => String(c)));
  cachedInactiveCodesSet = nextSet;
  try {
    if (nextSet.size === 0) {
      localStorage.removeItem(STORAGE_KEY_INACTIVE_CODES);
    } else {
      localStorage.setItem(STORAGE_KEY_INACTIVE_CODES, Array.from(nextSet).join('|'));
    }
  } catch (e) {
    console.warn('Error guardando lista local de códigos inactivos:', e);
  }
}

function filterActiveCleanItems(items = []) {
  const inactiveSet = getInactiveCodesSet();
  if (inactiveSet.size === 0) return items;
  return items.filter(it => it && !inactiveSet.has(String(it.codigo || '')));
}
let relatedMemoryCache = null;
let cleanKnownMap = null;
let cleanKnownMapPromise = null;
let cachedCleanCatalogItems = null;
const cleanCatalogCallbacks = new Set();
let globalCleanCatalogUnsub = null;
let cleanSubActive = false;
let cleanSubSubscribersCount = 0;

function getMaxCleanUpdatedAt(items = []) {
  let maxIso = '';
  for (const it of items) {
    if (it && typeof it.updatedAt === 'string' && it.updatedAt > maxIso) {
      maxIso = it.updatedAt;
    }
  }
  return maxIso;
}
function filterActiveRelatedItems(items = []) {
  return (items || []).filter(it => it && !it.eliminado && it.codigo);
}

const relatedCodesCallbacks = new Set();
let globalRelatedCodesUnsub = null;
let globalRelatedAuthUnsub = null;
let relatedSubActive = false;
let relatedSubSubscribersCount = 0;

function getLocalRelatedData(fallback = []) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RELATED);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocalRelatedData(data) {
  try {
    localStorage.setItem(STORAGE_KEY_RELATED, JSON.stringify(data));
  } catch (e) {
    console.warn('Error guardando códigos relacionados en localStorage:', e);
  }
}

function bytesToHex(arr) {
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function parseZipDateTime(bytes) {
  if (!bytes || bytes.length < 14) return null;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4B || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return null;
  }
  const time = bytes[10] | (bytes[11] << 8);
  const date = bytes[12] | (bytes[13] << 8);

  const hours = (time >> 11) & 0x1F;
  const minutes = (time >> 5) & 0x3F;
  const seconds = (time & 0x1F) * 2;

  const year = ((date >> 9) & 0x7F) + 1980;
  const month = (date >> 5) & 0x0F;
  const day = date & 0x1F;

  if (year < 1980 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  return new Date(year, month - 1, day, hours, minutes, seconds);
}

export function normalizeBarcode(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/\s+/g, '').replace(/\//g, '-');
}

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains(STORE_BASE)) {
        database.createObjectStore(STORE_BASE, { keyPath: 'codigo' });
      }
      if (!database.objectStoreNames.contains(STORE_CLEAN)) {
        database.createObjectStore(STORE_CLEAN, { keyPath: 'codigo' });
      }
      if (!database.objectStoreNames.contains(STORE_RELATED)) {
        const store = database.createObjectStore(STORE_RELATED, { keyPath: 'codigo' });
        store.createIndex('codigoMaestro', 'codigoMaestro', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function deleteLocalItem(storeName, key) {
  const database = await openDB();
  if (!database.objectStoreNames.contains(storeName)) {
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getLocalItem(storeName, key) {
  const database = await openDB();
  if (!database.objectStoreNames.contains(storeName)) {
    return null;
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function getAllLocalItems(storeName) {
  const database = await openDB();
  if (!database.objectStoreNames.contains(storeName)) {
    return [];
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function getLocalCount(storeName) {
  const database = await openDB();
  if (!database.objectStoreNames.contains(storeName)) {
    return 0;
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.count();
    request.onsuccess = () => resolve(request.result || 0);
    request.onerror = () => reject(request.error);
  });
}

async function saveLocalBatch(storeName, items) {
  const database = await openDB();
  if (!database.objectStoreNames.contains(storeName)) {
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    items.forEach(item => store.put(item));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearAndSaveBaseCatalog(items, onProgress) {
  const database = await openDB();

  await new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_BASE, 'readwrite');
    const store = tx.objectStore(STORE_BASE);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });

  const BATCH_SIZE = 1000;
  const totalBatches = Math.ceil(items.length / BATCH_SIZE);

  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const currentBatch = Math.floor(i / BATCH_SIZE) + 1;
    const chunk = items.slice(i, i + BATCH_SIZE);

    await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_BASE, 'readwrite');
      const store = tx.objectStore(STORE_BASE);
      chunk.forEach(item => store.put(item));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    const percent = Math.min(98, 70 + Math.round((currentBatch / totalBatches) * 28));
    if (onProgress) {
      onProgress({
        phase: 'saving',
        percent,
        currentBatch,
        totalBatches,
        totalRecords: items.length,
        message: `Guardando registros en memoria local: Lote ${currentBatch} de ${totalBatches}...`
      });
    }

    await new Promise(r => setTimeout(r, 10));
  }
}

async function purgeStaleCleanItem() {
  try {
    const database = await openDB();
    const tx = database.transaction(STORE_CLEAN, 'readwrite');
    const store = tx.objectStore(STORE_CLEAN);
    const req = store.get('1');
    req.onsuccess = () => {
      const item = req.result;
      if (item && item.descripcion && item.descripcion.includes('ATOMIZADOR')) {
        store.delete('1');
      }
    };
  } catch (_e) {}
}

async function ensureCleanKnownMap() {
  if (cleanKnownMap instanceof Map) {
    return cleanKnownMap;
  }
  if (!cleanKnownMapPromise) {
    cleanKnownMapPromise = getAllLocalItems(STORE_CLEAN)
      .then((items) => {
        const map = new Map();
        (items || []).forEach((it) => {
          if (it && it.codigo) {
            const desc = String(it.descripcion || '').trim().toUpperCase();
            map.set(String(it.codigo), desc);
          }
        });
        cleanKnownMap = map;
        return map;
      })
      .catch(() => {
        cleanKnownMap = new Map();
        return cleanKnownMap;
      })
      .finally(() => {
        cleanKnownMapPromise = null;
      });
  }
  return cleanKnownMapPromise;
}

export const catalogService = {
  isValidCatalogFileId,

  getCatalogFileId() {
    const storedId = localStorage.getItem(STORAGE_KEY_FILE_ID);
    if (storedId && isValidCatalogFileId(storedId)) {
      return storedId.trim();
    }
    if (storedId) {
      localStorage.removeItem(STORAGE_KEY_FILE_ID);
    }
    return DEFAULT_FILE_ID;
  },

  setCatalogFileId(newId) {
    const cleanId = typeof newId === 'string' ? newId.trim() : '';
    if (!isValidCatalogFileId(cleanId)) {
      throw new Error(
        'Identificador inválido. Ingresa únicamente el ID del archivo de Google Drive (25 a 45 caracteres alfanuméricos, "_" o "-"), sin URLs ni rutas relativas.'
      );
    }
    localStorage.setItem(STORAGE_KEY_FILE_ID, cleanId);
    memoryCache = null;
    return cleanId;
  },

  getDownloadUrl() {
    const fileId = this.getCatalogFileId();
    if (!isValidCatalogFileId(fileId)) {
      throw new Error('El identificador del archivo de catálogo no es válido.');
    }
    return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(fileId)}/export?format=xlsx`;
  },

  getMetadataUrl() {
    return this.getDownloadUrl();
  },

  getFallbackUrls() {
    const fileId = this.getCatalogFileId();
    if (!isValidCatalogFileId(fileId)) {
      return [];
    }
    return [
      `https://docs.google.com/spreadsheets/d/e/${encodeURIComponent(fileId)}/pub?output=xlsx`
    ];
  },

  async getCatalogStatus(options = {}) {
    let cleanCount = 0;
    if (options?.forceServer) {
      try {
        const snap = await getDocs(collection(db, 'catalogo_limpio'));
        const firestoreItems = snap.docs
          .map(d => ({ codigo: d.id, ...d.data() }))
          .filter(it => it && it.codigo);
        cleanCount = firestoreItems.length;

        const map = new Map();
        firestoreItems.forEach(it => {
          map.set(String(it.codigo), String(it.descripcion || '').trim().toUpperCase());
        });
        cleanKnownMap = map;
        cachedCleanCatalogItems = firestoreItems;

        const database = await openDB();
        await new Promise((resolve, reject) => {
          const tx = database.transaction(STORE_CLEAN, 'readwrite');
          const store = tx.objectStore(STORE_CLEAN);
          const clearReq = store.clear();
          clearReq.onsuccess = () => {
            firestoreItems.forEach(item => store.put(item));
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (_e) {
        cleanCount = await getLocalCount(STORE_CLEAN);
      }
    } else {
      cleanCount = await getLocalCount(STORE_CLEAN);
    }

    const localCount = await getLocalCount(STORE_BASE);
    let relatedCount = 0;
    try {
      relatedCount = await getLocalCount(STORE_RELATED);
    } catch (_) {
      relatedCount = (getLocalRelatedData([])).length;
    }
    const lastSync = localStorage.getItem(STORAGE_KEY_LAST_SYNC) || null;
    const lastModified = localStorage.getItem(STORAGE_KEY_LAST_MODIFIED) || null;
    const fileId = this.getCatalogFileId();
    const totalExcelRows = parseInt(localStorage.getItem(STORAGE_KEY_EXCEL_ROWS) || '0', 10);
    const duplicateCount = parseInt(localStorage.getItem(STORAGE_KEY_DUPLICATES) || '0', 10);

    return {
      localCount,
      cleanCount,
      relatedCount,
      totalCount: localCount,
      lastSync,
      lastModified,
      fileId,
      totalExcelRows,
      duplicateCount
    };
  },

  async getLocalBaseCount() {
    return await getLocalCount(STORE_BASE);
  },

  subscribeCatalogVersion(callback) {
    try {
      return onSnapshot(doc(db, 'catalogo_meta', 'version'), (snapshot) => {
        if (snapshot.exists()) {
          callback(snapshot.data());
        }
      }, (err) => {
        console.warn('Error escuchando versión central del catálogo:', err);
      });
    } catch (e) {
      console.warn('Error iniciando suscripción de versión:', e);
      return () => {};
    }
  },

  async checkServerCatalogVersion() {
    try {
      const localCount = await getLocalCount(STORE_BASE);
      const currentConfiguredId = this.getCatalogFileId();
      const lastSyncedId = localStorage.getItem(STORAGE_KEY_SYNCED_ID);
      const lastFingerprint = localStorage.getItem(STORAGE_KEY_LAST_FINGERPRINT);
      const lastModified = localStorage.getItem(STORAGE_KEY_LAST_MODIFIED);
      const codeVersion = localStorage.getItem(STORAGE_KEY_CODE_VERSION);

      if (localCount === 0 || currentConfiguredId !== lastSyncedId || codeVersion !== CURRENT_CODE_VERSION) {
        return {
          upToDate: false,
          reason: codeVersion !== CURRENT_CODE_VERSION ? 'version_upgrade' : 'empty_or_new_id',
          localCount
        };
      }

      const checkUrl = this.getDownloadUrl();
      let response = null;

      try {
        response = await fetch(checkUrl, { cache: 'no-store' });
      } catch (_err) {
        return { upToDate: true, error: _err.message, offline: true, localCount };
      }

      if (response && response.ok) {
        let currentFingerprint = '';
        let currentModifiedDate = null;

        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          try {
            const { value } = await reader.read();
            if (value && value.length >= 26) {
              currentFingerprint = bytesToHex(value.slice(0, 32));
              currentModifiedDate = parseZipDateTime(value);
            }
          } finally {
            await reader.cancel();
          }
        }

        if (currentFingerprint) {
          const serverIso = currentModifiedDate ? currentModifiedDate.toISOString() : null;

          if (serverIso && lastModified && serverIso !== lastModified) {
            return {
              upToDate: false,
              reason: 'file_version_modified',
              localCount,
              currentModified: serverIso,
              lastModified
            };
          }

          if (lastFingerprint && currentFingerprint !== lastFingerprint) {
            return {
              upToDate: false,
              reason: 'file_fingerprint_changed',
              localCount,
              currentFingerprint,
              lastFingerprint,
              currentModified: serverIso
            };
          }

          if (!lastFingerprint || !lastModified) {
            return {
              upToDate: false,
              reason: 'missing_baseline',
              localCount,
              currentModified: serverIso
            };
          }
        }
      }

      return {
        upToDate: true,
        localCount,
        reason: 'up_to_date'
      };
    } catch (error) {
      const localCount = await getLocalCount(STORE_BASE);
      return { upToDate: true, error: error.message, offline: true, localCount };
    }
  },

  async syncCatalogFromServer(onProgress) {
    memoryCache = null; 

    if (onProgress) {
      onProgress({
        phase: 'connecting',
        percent: 5,
        message: 'Conectando con el Servidor Central...'
      });
    }

    const primaryUrl = this.getDownloadUrl();
    const fallbacks = this.getFallbackUrls();
    const allUrls = [primaryUrl, ...fallbacks];

    let response = null;
    let usedUrl = '';

    for (const url of allUrls) {
      try {
        if (onProgress) {
          onProgress({
            phase: 'downloading',
            percent: 15,
            message: 'Descargando catálogo actualizado desde el Servidor Central...'
          });
        }
        const res = await fetch(url, { method: 'GET' });
        if (res.ok) {
          response = res;
          usedUrl = url;
          break;
        }
      } catch (e) {
        console.warn(`Intento de descarga falló con ${url}:`, e);
      }
    }

    if (!response || !response.ok) {
      throw new Error(`No se pudo descargar el archivo del Servidor Central (${response?.status || 'Error de red'})`);
    }

    const serverContentLength = response.headers.get('content-length') || '';
    const totalBytes = serverContentLength ? parseInt(serverContentLength, 10) : 0;

    let arrayBuffer;

    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks = [];
      let receivedBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        receivedBytes += value.length;

        const downloadPercent = totalBytes > 0
          ? Math.min(60, 15 + Math.round((receivedBytes / totalBytes) * 45))
          : Math.min(60, 15 + Math.round((receivedBytes / 4800000) * 45));

        if (onProgress) {
          const mbReceived = (receivedBytes / (1024 * 1024)).toFixed(1);
          const totalText = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : '';
          onProgress({
            phase: 'downloading',
            percent: downloadPercent,
            message: `Descargando catálogo actualizado (${mbReceived} MB${totalText})...`
          });
        }
      }

      const combined = new Uint8Array(receivedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.length;
      }
      arrayBuffer = combined.buffer;
    } else {
      arrayBuffer = await response.arrayBuffer();
    }

    const headerBytes = new Uint8Array(arrayBuffer.slice(0, 32));
    const finalFingerprint = bytesToHex(headerBytes);
    const finalModifiedDate = parseZipDateTime(headerBytes);
    const finalModifiedIso = finalModifiedDate ? finalModifiedDate.toISOString() : new Date().toISOString();

    if (onProgress) {
      onProgress({
        phase: 'parsing',
        percent: 65,
        message: 'Estructurando y optimizando registros del catálogo...'
      });
    }

    await new Promise(r => setTimeout(r, 60));

    const workbook = XLSX.read(arrayBuffer, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json(worksheet, { header: 1 });

    const validItems = [];
    const seenCodes = new Set();
    const inactiveCodesSet = new Set();
    let duplicateCount = 0;

    const startRow = (rawRows[0] && typeof rawRows[0][0] === 'string' && /c[oó]digo/i.test(rawRows[0][0])) ? 1 : 0;
    const totalExcelDataRows = Math.max(0, rawRows.length - startRow);

    let activoColIdx = -1;
    let deptColIdx = -1;
    const normHdr = (v) =>
      typeof v === 'string'
        ? v.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        : '';

    if (startRow === 1 && Array.isArray(rawRows[0])) {
      activoColIdx = rawRows[0].findIndex(h => normHdr(h) === 'activo');
      deptColIdx = rawRows[0].findIndex(h => normHdr(h) === 'departamento');
    }
    if (activoColIdx === -1) {
      const hasColOStatus = rawRows
        .slice(startRow, startRow + 100)
        .some(r => Array.isArray(r) && r.length > 14 && /^[AI]$/i.test(String(r[14] ?? '').trim()));
      if (hasColOStatus) {
        activoColIdx = 14;
      }
    }
    if (deptColIdx === -1) {
      const hasColPDept = rawRows
        .slice(startRow, startRow + 100)
        .some(r => Array.isArray(r) && r.length > 15 && String(r[15] ?? '').trim().length > 0);
      if (hasColPDept) {
        deptColIdx = 15;
      }
    }

    for (let i = startRow; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (!row || row.length === 0) continue;

      const rawCode = row[0];
      const rawDesc = row[1];
      if (rawCode === undefined || rawCode === null || !rawDesc) continue;

      const cellAddress = XLSX.utils.encode_cell({ c: 0, r: i });
      const cell = worksheet ? worksheet[cellAddress] : null;

      let codeStr = '';
      if (cell) {
        if (cell.t === 's') {
          codeStr = String(cell.v ?? '');
        } else if (cell.w && !cell.w.includes('E') && !cell.w.includes('e') && !cell.w.includes(',')) {
          codeStr = String(cell.w).trim();
        } else if (cell.v !== undefined && cell.v !== null) {
          codeStr = String(cell.v).trim();
        }
      } else {
        codeStr = String(rawCode).trim();
      }

      const cleanCode = normalizeBarcode(codeStr);
      if (!cleanCode) continue;

      const cleanDesc = String(rawDesc).trim().toUpperCase();
      const rawDept = deptColIdx >= 0 ? String(row[deptColIdx] ?? '').trim() : '';

      if (activoColIdx >= 0) {
        const statusVal = String(row[activoColIdx] ?? '').trim().toUpperCase();
        if (statusVal !== 'A') {
          if (statusVal === 'I') {
            inactiveCodesSet.add(cleanCode);
          }
          continue;
        }
      }

      if (cleanCode && cleanDesc) {
        if (seenCodes.has(cleanCode)) {
          duplicateCount++;
        } else {
          seenCodes.add(cleanCode);
          validItems.push({
            codigo: cleanCode,
            descripcion: cleanDesc,
            departamento: rawDept
          });
        }
      }
    }

    saveInactiveCodesSet(Array.from(inactiveCodesSet).filter(c => !seenCodes.has(c)));
    if (cachedCleanCatalogItems && cleanCatalogCallbacks.size > 0) {
      const visibleClean = filterActiveCleanItems(cachedCleanCatalogItems);
      cleanCatalogCallbacks.forEach(cb => {
        try {
          cb(visibleClean);
        } catch (_) {}
      });
    }
    await clearAndSaveBaseCatalog(validItems, onProgress);

    const finalSize = String(arrayBuffer.byteLength);
    localStorage.setItem(STORAGE_KEY_SYNCED_ID, this.getCatalogFileId());
    localStorage.setItem(STORAGE_KEY_LAST_SYNC, new Date().toISOString());
    localStorage.setItem(STORAGE_KEY_TOTAL_RECORDS, String(validItems.length));
    localStorage.setItem(STORAGE_KEY_LAST_SIZE, finalSize);
    localStorage.setItem(STORAGE_KEY_LAST_MODIFIED, finalModifiedIso);
    localStorage.setItem(STORAGE_KEY_LAST_FINGERPRINT, finalFingerprint);
    localStorage.setItem(STORAGE_KEY_EXCEL_ROWS, String(totalExcelDataRows));
    localStorage.setItem(STORAGE_KEY_DUPLICATES, String(duplicateCount));
    localStorage.setItem(STORAGE_KEY_CODE_VERSION, CURRENT_CODE_VERSION);

    try {
      await setDoc(doc(db, 'catalogo_meta', 'version'), {
        fileId: this.getCatalogFileId(),
        fingerprint: finalFingerprint,
        lastModified: finalModifiedIso,
        lastSize: finalSize,
        lastSync: new Date().toISOString(),
        totalRecords: validItems.length,
        versionId: `${finalFingerprint}_${finalSize}`
      }, { merge: true });
    } catch (_pubErr) {
      console.warn('No fue posible publicar versión central en Firestore:', _pubErr);
    }

    if (onProgress) {
      onProgress({
        phase: 'done',
        percent: 100,
        totalRecords: validItems.length,
        totalExcelRows: totalExcelDataRows,
        duplicateCount,
        message: `Sincronización completada con éxito (${validItems.length.toLocaleString()} productos disponibles).`
      });
    }

    return {
      success: true,
      totalRecords: validItems.length,
      totalExcelRows: totalExcelDataRows,
      duplicateCount
    };
  },

  async findByBarcode(rawBarcode) {
    const cleanBarcode = normalizeBarcode(rawBarcode);
    if (!cleanBarcode) return null;

    const inactiveSet = getInactiveCodesSet();
    if (inactiveSet.has(cleanBarcode)) return null;

    // 1. Catálogo limpio local
    const localLimpio = await getLocalItem(STORE_CLEAN, cleanBarcode);
    if (localLimpio) {
      if (!(localLimpio.codigo === '1' && String(localLimpio.descripcion).includes('ATOMIZADOR'))) {
        return localLimpio;
      }
    }

    // 2. Catálogo base local
    const localBase = await getLocalItem(STORE_BASE, cleanBarcode);
    if (localBase) return localBase;

    // 3. Códigos relacionados locales
    const related = await this.getRelatedCode(cleanBarcode);
    if (related && related.codigoMaestro) {
      if (inactiveSet.has(String(related.codigoMaestro))) return null;
      let master = null;
      try {
        const masterClean = await getLocalItem(STORE_CLEAN, related.codigoMaestro);
        if (masterClean && !(masterClean.codigo === '1' && String(masterClean.descripcion).includes('ATOMIZADOR'))) {
          master = masterClean;
        } else {
          const masterBase = await getLocalItem(STORE_BASE, related.codigoMaestro);
          if (masterBase) master = masterBase;
        }
      } catch (_) {}

      const desc = master?.descripcion || related.descripcion;
      return {
        ...(master || {}),
        codigo: related.codigoMaestro,
        descripcion: desc,
        esRelacionado: true,
        codigoRelacionado: cleanBarcode,
        codigoEscaneado: cleanBarcode,
        codigoMaestro: related.codigoMaestro,
        relacionInfo: related
      };
    }

    // 4. Búsqueda remota en Firebase si está en línea
    if (!isFirebaseConfigured || !db || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return null;
    }

    let timeoutId = null;
    try {
      // Consultar en catalogo_limpio
      const limpioRef = doc(db, 'catalogo_limpio', cleanBarcode);
      const limpioSnap = await Promise.race([
        getDoc(limpioRef),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('CATALOG_LOOKUP_TIMEOUT')), 1500);
        })
      ]);
      if (limpioSnap && limpioSnap.exists()) {
        const data = limpioSnap.data();
        if (!(cleanBarcode === '1' && String(data.descripcion).includes('ATOMIZADOR'))) {
          await saveLocalBatch(STORE_CLEAN, [data]);
          return data;
        }
      }

      // Consultar en codigos_relacionados
      const relRef = doc(db, 'codigos_relacionados', cleanBarcode);
      const relSnap = await Promise.race([
        getDoc(relRef),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('RELATED_LOOKUP_TIMEOUT')), 1500);
        })
      ]);
      if (relSnap && relSnap.exists()) {
        const relData = { codigo: relSnap.id, ...relSnap.data() };
        if (relData.eliminado) {
          await deleteLocalItem(STORE_RELATED, cleanBarcode).catch(() => {});
          const currentList = getLocalRelatedData([]);
          const filtered = currentList.filter(r => r.codigo !== cleanBarcode);
          if (filtered.length !== currentList.length) {
            saveLocalRelatedData(filtered);
            relatedMemoryCache = filtered;
          }
          return null;
        }
        await saveLocalBatch(STORE_RELATED, [relData]).catch(() => {});
        const currentList = getLocalRelatedData([]);
        saveLocalRelatedData([relData, ...currentList.filter(r => r.codigo !== cleanBarcode)]);

        let master = null;
        try {
          master = await this.findByBarcode(relData.codigoMaestro);
        } catch (_) {}

        return {
          ...(master || {}),
          codigo: relData.codigoMaestro,
          descripcion: master?.descripcion || relData.descripcion,
          esRelacionado: true,
          codigoRelacionado: cleanBarcode,
          codigoEscaneado: cleanBarcode,
          codigoMaestro: relData.codigoMaestro,
          relacionInfo: relData
        };
      }
    } catch (_e) {
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    return null;
  },

  async getRelatedCodes() {
    try {
      const dbItems = await getAllLocalItems(STORE_RELATED);
      if (dbItems && dbItems.length > 0) {
        const activeItems = filterActiveRelatedItems(dbItems);
        relatedMemoryCache = activeItems;
        saveLocalRelatedData(activeItems);
        return activeItems.sort((a, b) => (a.descripcion || '').localeCompare(b.descripcion || ''));
      }
    } catch (_) {}
    const local = filterActiveRelatedItems(getLocalRelatedData([]));
    relatedMemoryCache = local;
    return local.sort((a, b) => (a.descripcion || '').localeCompare(b.descripcion || ''));
  },

  async getRelatedCode(rawBarcode) {
    const clean = normalizeBarcode(rawBarcode);
    if (!clean) return null;

    if (relatedMemoryCache) {
      const found = relatedMemoryCache.find(r => r.codigo === clean && !r.eliminado);
      if (found) return found;
    }

    try {
      const item = await getLocalItem(STORE_RELATED, clean);
      if (item && !item.eliminado) return item;
    } catch (_) {}

    const localList = getLocalRelatedData([]);
    const foundLocal = localList.find(r => r.codigo === clean && !r.eliminado);
    if (foundLocal) return foundLocal;

    if (isFirebaseConfigured && db && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      try {
        const docRef = doc(db, 'codigos_relacionados', clean);
        const snap = await getDoc(docRef);
        if (snap && snap.exists()) {
          const data = { codigo: snap.id, ...snap.data() };
          if (data.eliminado) {
            await deleteLocalItem(STORE_RELATED, clean).catch(() => {});
            const current = getLocalRelatedData([]);
            const cleaned = current.filter(c => c.codigo !== clean);
            if (cleaned.length !== current.length) {
              saveLocalRelatedData(cleaned);
            }
            relatedMemoryCache = filterActiveRelatedItems(cleaned);
            return null;
          }
          await saveLocalBatch(STORE_RELATED, [data]).catch(() => {});
          const current = getLocalRelatedData([]);
          const updated = [data, ...current.filter(c => c.codigo !== clean && !c.eliminado)];
          saveLocalRelatedData(updated);
          relatedMemoryCache = updated;
          return data;
        }
      } catch (_) {}
    }

    return null;
  },

  async getRelatedCodesForMaster(rawMasterBarcode) {
    const cleanMaster = normalizeBarcode(rawMasterBarcode);
    if (!cleanMaster) return [];
    const all = await this.getRelatedCodes();
    return all.filter(r => r.codigoMaestro === cleanMaster);
  },

  async validateRelatedCode(rawBarcode, masterBarcode, currentEditCode = null) {
    const cleanCodigo = normalizeBarcode(rawBarcode);
    const cleanMaster = normalizeBarcode(masterBarcode);

    if (!cleanCodigo) {
      return { valid: false, error: 'Ingresa un código de barras válido.' };
    }

    if (cleanMaster && cleanCodigo === cleanMaster) {
      return {
        valid: false,
        error: `El código "${cleanCodigo}" no puede ser idéntico al código maestro del producto.`
      };
    }

    // 1. Verificar si ya está en la lista de códigos relacionados
    const existing = await this.getRelatedCode(cleanCodigo);
    if (existing) {
      // Si estamos editando y es exactamente el mismo código asignado, es válido
      if (currentEditCode && cleanCodigo === normalizeBarcode(currentEditCode)) {
        return { valid: true, existing, isSelf: true };
      }

      if (cleanMaster && existing.codigoMaestro === cleanMaster) {
        return {
          valid: false,
          alreadyRelated: true,
          sameMaster: true,
          error: `El código "${cleanCodigo}" ya está relacionado a este mismo producto (${existing.descripcion || 'Producto'}).`,
          existing
        };
      } else {
        return {
          valid: false,
          alreadyRelated: true,
          sameMaster: false,
          error: `El código "${cleanCodigo}" ya está relacionado con otro producto: "${existing.codigoMaestro} - ${existing.descripcion || 'Producto'}".`,
          existing
        };
      }
    }

    // 2. Verificar si el código ya existe como producto maestro oficial en el catálogo
    const masterProduct = await this.findByBarcode(cleanCodigo);
    if (masterProduct && !masterProduct.esRelacionado && String(masterProduct.codigo) === cleanCodigo) {
      if (cleanMaster && cleanCodigo !== cleanMaster) {
        return {
          valid: false,
          isMasterProduct: true,
          error: `El código "${cleanCodigo}" ya existe en el catálogo maestro como el producto oficial "${masterProduct.descripcion}". No puede relacionarse como código alterno.`,
          masterProduct
        };
      }
    }

    return { valid: true };
  },

  async saveRelatedCodes(payload, currentUser) {
    const cleanCodigoMaestro = normalizeBarcode(payload.codigoMaestro);
    const descripcion = String(payload.descripcion || '').trim().toUpperCase();
    const notas = String(payload.notas || '').trim();

    const rawCodigos = Array.isArray(payload.codigos)
      ? payload.codigos
      : (payload.codigo ? [payload.codigo] : []);

    const cleanCodigos = Array.from(new Set(
      rawCodigos
        .map(c => normalizeBarcode(c))
        .filter(Boolean)
    ));

    if (cleanCodigos.length === 0) {
      throw new Error('Debes ingresar al menos un código de barras para relacionar.');
    }
    if (!cleanCodigoMaestro) {
      throw new Error('El código maestro es obligatorio.');
    }
    if (!descripcion) {
      throw new Error('La descripción del producto maestro es obligatoria.');
    }

    // Validar cada código antes de guardar
    for (const c of cleanCodigos) {
      if (c === cleanCodigoMaestro) {
        throw new Error(`El código "${c}" no puede ser idéntico al código maestro del producto.`);
      }
      const existing = await this.getRelatedCode(c);
      if (existing && existing.codigoMaestro !== cleanCodigoMaestro) {
        throw new Error(`El código "${c}" ya está relacionado con otro producto maestro: "${existing.codigoMaestro} - ${existing.descripcion}".`);
      }
      const masterProduct = await this.findByBarcode(c);
      if (masterProduct && !masterProduct.esRelacionado && String(masterProduct.codigo) === c && c !== cleanCodigoMaestro) {
        throw new Error(`El código "${c}" ya existe en el catálogo maestro como el producto oficial "${masterProduct.descripcion}".`);
      }
    }

    const now = new Date().toISOString();
    const itemsToSave = [];

    for (const c of cleanCodigos) {
      let existing = null;
      try {
        existing = await getLocalItem(STORE_RELATED, c);
      } catch (_) {}
      if (!existing) {
        const localList = getLocalRelatedData([]);
        existing = localList.find(r => r.codigo === c);
      }

      itemsToSave.push({
        codigo: c,
        codigoMaestro: cleanCodigoMaestro,
        descripcion,
        notas,
        eliminado: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: existing?.createdAt || now,
        createdBy: existing?.createdBy || currentUser?.username || 'sistema',
        createdByName: existing?.createdByName || currentUser?.nombre || 'Personal',
        updatedAt: now,
        updatedBy: currentUser?.username || 'sistema'
      });
    }

    try {
      await saveLocalBatch(STORE_RELATED, itemsToSave);
    } catch (e) {
      console.warn('Error guardando en IndexedDB (usando fallback local):', e);
    }

    const current = getLocalRelatedData([]);
    const codeSet = new Set(cleanCodigos);
    const updated = filterActiveRelatedItems([...itemsToSave, ...current.filter(r => !codeSet.has(r.codigo))]);
    saveLocalRelatedData(updated);
    relatedMemoryCache = updated;
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      try {
        const batch = writeBatch(db);
        itemsToSave.forEach(it => {
          const docRef = doc(db, 'codigos_relacionados', it.codigo);
          batch.set(docRef, it, { merge: true });
        });
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          batch.commit().catch((err) => {
            console.warn('Guardado de códigos relacionados encolado (offline):', err);
          });
        } else {
          await batch.commit();
        }
      } catch (err) {
        console.warn('Error guardando códigos relacionados en Firestore (modo offline):', err);
      }
    }

    window.dispatchEvent(new CustomEvent('erp_related_codes_changed', { detail: { items: itemsToSave } }));
    return itemsToSave;
  },

  async saveRelatedCode(payload, currentUser) {
    const results = await this.saveRelatedCodes(payload, currentUser);
    return results[0] || null;
  },

  async deleteRelatedCode(rawBarcode, currentUser) {
    const cleanCodigo = normalizeBarcode(rawBarcode);
    if (!cleanCodigo) throw new Error('Código no válido.');

    const username = (currentUser?.username || '').trim().toLowerCase();
    const isRootAdmin = username === 'administrador';
    const isAdminRole = Array.isArray(currentUser?.roles) && currentUser.roles.includes('admin');
    if (!isRootAdmin && !isAdminRole) {
      throw new Error('Solo el usuario Administrador tiene permisos para eliminar códigos relacionados.');
    }

    try {
      await deleteLocalItem(STORE_RELATED, cleanCodigo);
    } catch (e) {
      console.warn('Error eliminando de IndexedDB (usando fallback local):', e);
    }
    const current = getLocalRelatedData([]);
    const updated = filterActiveRelatedItems(current.filter(r => r.codigo !== cleanCodigo));
    saveLocalRelatedData(updated);
    relatedMemoryCache = updated;
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      const now = new Date().toISOString();
      const softDeletePayload = {
        codigo: cleanCodigo,
        eliminado: true,
        updatedAt: now,
        deletedAt: now,
        deletedBy: currentUser?.username || 'admin'
      };
      try {
        const docRef = doc(db, 'codigos_relacionados', cleanCodigo);
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setDoc(docRef, softDeletePayload, { merge: true }).catch((err) => {
            console.warn('Eliminación lógica de código relacionado encolada (offline):', err);
          });
        } else {
          await setDoc(docRef, softDeletePayload, { merge: true });
        }
      } catch (err) {
        console.warn('Error eliminando código relacionado de Firestore:', err);
      }
    }

    window.dispatchEvent(new CustomEvent('erp_related_codes_changed', { detail: { codigo: cleanCodigo } }));
    return true;
  },

  async syncRelatedCodesFromFirestore() {
    if (!isFirebaseConfigured || !db || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return await this.getRelatedCodes();
    }
    try {
      if (auth && typeof auth.authStateReady === 'function') {
        await auth.authStateReady().catch(() => {});
      }
      if (!auth?.currentUser) {
        return await this.getRelatedCodes();
      }

      const syncStartedAt = new Date().toISOString();
      const snap = await getDocs(collection(db, 'codigos_relacionados'));
      const allDocs = snap.docs.map(d => ({ codigo: d.id, ...d.data() }));
      const items = filterActiveRelatedItems(allDocs);

      try {
        const database = await openDB();
        if (database.objectStoreNames.contains(STORE_RELATED)) {
          await new Promise((resolve, reject) => {
            const tx = database.transaction(STORE_RELATED, 'readwrite');
            const store = tx.objectStore(STORE_RELATED);
            const clearReq = store.clear();
            clearReq.onsuccess = () => {
              items.forEach(it => store.put(it));
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
        }
      } catch (idbErr) {
        console.warn('Error guardando códigos relacionados en IndexedDB:', idbErr);
      }

      const maxCursor = getMaxCleanUpdatedAt(allDocs) || syncStartedAt;
      try {
        localStorage.setItem(STORAGE_KEY_RELATED_CURSOR, maxCursor);
      } catch (_) {}

      saveLocalRelatedData(items);
      relatedMemoryCache = items;
      memoryCache = null;
      return items;
    } catch (err) {
      if (err?.code !== 'permission-denied') {
        console.warn('Error sincronizando códigos relacionados de Firestore:', err);
      }
      return await this.getRelatedCodes();
    }
  },

  subscribeRelatedCodes(onUpdate) {
    relatedSubSubscribersCount += 1;
    let unsubscribed = false;

    if (typeof onUpdate === 'function') {
      relatedCodesCallbacks.add(onUpdate);
    }

    this.getRelatedCodes().then(initial => {
      if (typeof onUpdate === 'function' && initial.length > 0 && relatedCodesCallbacks.has(onUpdate)) {
        onUpdate(initial);
      }
    });

    const setupFirestoreSub = async () => {
      if (!relatedSubActive || globalRelatedCodesUnsub || !isFirebaseConfigured || !db) return;
      try {
        let localItems = [];
        try {
          const idbItems = await getAllLocalItems(STORE_RELATED);
          if (Array.isArray(idbItems) && idbItems.length > 0) {
            localItems = filterActiveRelatedItems(idbItems);
          }
        } catch (_) {}

        if (localItems.length === 0) {
          localItems = filterActiveRelatedItems(getLocalRelatedData([]));
        }

        if (!relatedSubActive || globalRelatedCodesUnsub) return;

        if (localItems.length > 0) {
          relatedMemoryCache = localItems;
        }

        let hasLocalMarker = false;
        let storedCursor = '';
        try {
          hasLocalMarker = localStorage.getItem(STORAGE_KEY_RELATED) !== null;
          storedCursor = localStorage.getItem(STORAGE_KEY_RELATED_CURSOR) || '';
        } catch (_) {}

        const inferredCursor = storedCursor || getMaxCleanUpdatedAt(localItems);
        const isIncremental = Boolean(inferredCursor && (localItems.length > 0 || (storedCursor && hasLocalMarker)));
        const syncStartedAt = new Date().toISOString();

        const relatedQuery = isIncremental
          ? query(collection(db, 'codigos_relacionados'), where('updatedAt', '>', inferredCursor))
          : collection(db, 'codigos_relacionados');

        let handledInitialFullSync = isIncremental;
        let knownCursor = inferredCursor || '';

        globalRelatedCodesUnsub = onSnapshot(
          relatedQuery,
          async (snap) => {
            if (!relatedSubActive) return;

            let nextItems = null;
            let maxDocUpdatedAt = '';
            const allSnapDocs = snap.docs.map(d => ({ codigo: d.id, ...d.data() }));
            allSnapDocs.forEach((docObj) => {
              if (docObj?.updatedAt && typeof docObj.updatedAt === 'string' && docObj.updatedAt > maxDocUpdatedAt) {
                maxDocUpdatedAt = docObj.updatedAt;
              }
            });

            if (!handledInitialFullSync) {
              handledInitialFullSync = true;
              const activeFull = filterActiveRelatedItems(allSnapDocs);
              try {
                const database = await openDB();
                if (database.objectStoreNames.contains(STORE_RELATED)) {
                  await new Promise((resolve, reject) => {
                    const tx = database.transaction(STORE_RELATED, 'readwrite');
                    const store = tx.objectStore(STORE_RELATED);
                    const clearReq = store.clear();
                    clearReq.onsuccess = () => {
                      activeFull.forEach(it => store.put(it));
                    };
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => reject(tx.error);
                  });
                }
              } catch (_) {}
              nextItems = activeFull;
            } else {
              const changes = snap.docChanges();
              if (changes.length > 0) {
                const baseList = relatedMemoryCache || localItems || [];
                const baseMap = new Map();
                baseList.forEach(it => {
                  if (it && !it.eliminado && it.codigo) {
                    baseMap.set(String(it.codigo), it);
                  }
                });

                try {
                  const database = await openDB();
                  if (database.objectStoreNames.contains(STORE_RELATED)) {
                    await new Promise((resolve, reject) => {
                      const tx = database.transaction(STORE_RELATED, 'readwrite');
                      const store = tx.objectStore(STORE_RELATED);
                      changes.forEach(change => {
                        const it = { codigo: change.doc.id, ...change.doc.data() };
                        if (it.updatedAt && typeof it.updatedAt === 'string' && it.updatedAt > maxDocUpdatedAt) {
                          maxDocUpdatedAt = it.updatedAt;
                        }
                        if (change.type === 'removed' || it.eliminado) {
                          store.delete(change.doc.id);
                          baseMap.delete(String(change.doc.id));
                        } else {
                          store.put(it);
                          baseMap.set(String(change.doc.id), it);
                        }
                      });
                      tx.oncomplete = () => resolve();
                      tx.onerror = () => reject(tx.error);
                    });
                  } else {
                    changes.forEach(change => {
                      const it = { codigo: change.doc.id, ...change.doc.data() };
                      if (it.updatedAt && typeof it.updatedAt === 'string' && it.updatedAt > maxDocUpdatedAt) {
                        maxDocUpdatedAt = it.updatedAt;
                      }
                      if (change.type === 'removed' || it.eliminado) {
                        baseMap.delete(String(change.doc.id));
                      } else {
                        baseMap.set(String(change.doc.id), it);
                      }
                    });
                  }
                } catch (_) {
                  changes.forEach(change => {
                    const it = { codigo: change.doc.id, ...change.doc.data() };
                    if (change.type === 'removed' || it.eliminado) {
                      baseMap.delete(String(change.doc.id));
                    } else {
                      baseMap.set(String(change.doc.id), it);
                    }
                  });
                }

                nextItems = filterActiveRelatedItems(Array.from(baseMap.values()));
              } else {
                const candidateCursor = maxDocUpdatedAt || knownCursor || syncStartedAt;
                if (candidateCursor > knownCursor) {
                  knownCursor = candidateCursor;
                  try {
                    localStorage.setItem(STORAGE_KEY_RELATED_CURSOR, knownCursor);
                  } catch (_) {}
                }
                return;
              }
            }

            if (nextItems) {
              nextItems.sort((a, b) => (a.descripcion || '').localeCompare(b.descripcion || ''));
              saveLocalRelatedData(nextItems);
              relatedMemoryCache = nextItems;
              localItems = nextItems;
              memoryCache = null;

              const nextCursor = [knownCursor, maxDocUpdatedAt, !isIncremental ? syncStartedAt : '']
                .filter(Boolean)
                .sort()
                .pop() || new Date().toISOString();
              knownCursor = nextCursor;
              try {
                localStorage.setItem(STORAGE_KEY_RELATED_CURSOR, knownCursor);
              } catch (_) {}

              relatedCodesCallbacks.forEach(cb => {
                try {
                  cb(nextItems);
                } catch (_) {}
              });
            }
          },
          (err) => {
            if (err?.code !== 'permission-denied') {
              console.warn('Error en suscripción de códigos relacionados:', err);
            }
          }
        );
      } catch (e) {
        console.warn('Error iniciando snap de codigos_relacionados:', e);
      }
    };

    if (isFirebaseConfigured && db && !globalRelatedCodesUnsub) {
      relatedSubActive = true;
      if (auth?.currentUser) {
        setupFirestoreSub();
      } else if (auth && typeof auth.onAuthStateChanged === 'function' && !globalRelatedAuthUnsub) {
        globalRelatedAuthUnsub = auth.onAuthStateChanged((user) => {
          if (user && relatedSubSubscribersCount > 0 && relatedSubActive) {
            setupFirestoreSub();
          }
        });
      }
    }

    const handler = () => {
      this.getRelatedCodes().then(list => {
        if (typeof onUpdate === 'function' && relatedCodesCallbacks.has(onUpdate)) {
          onUpdate(list);
        }
      });
    };
    window.addEventListener('erp_related_codes_changed', handler);
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      window.removeEventListener('erp_related_codes_changed', handler);
      relatedSubSubscribersCount = Math.max(0, relatedSubSubscribersCount - 1);
      if (typeof onUpdate === 'function') {
        relatedCodesCallbacks.delete(onUpdate);
      }
      if (relatedSubSubscribersCount === 0) {
        relatedSubActive = false;
        if (typeof globalRelatedCodesUnsub === 'function') {
          globalRelatedCodesUnsub();
          globalRelatedCodesUnsub = null;
        }
        if (typeof globalRelatedAuthUnsub === 'function') {
          globalRelatedAuthUnsub();
          globalRelatedAuthUnsub = null;
        }
      }
    };
  },

  async saveToCleanCatalog(barcode, descripcion) {
    const cleanBarcode = normalizeBarcode(barcode);
    if (!cleanBarcode || !descripcion) return null;

    const upperDesc = String(descripcion).trim().toUpperCase();
    if (!upperDesc) return null;

    const knownMap = await ensureCleanKnownMap();
    if (knownMap.get(cleanBarcode) === upperDesc) {
      return { codigo: cleanBarcode, descripcion: upperDesc };
    }

    const now = new Date().toISOString();
    let existing = null;
    try {
      existing = await getLocalItem(STORE_CLEAN, cleanBarcode);
    } catch (_) {}

    if (existing && String(existing.descripcion || '').trim().toUpperCase() === upperDesc) {
      knownMap.set(cleanBarcode, upperDesc);
      return existing;
    }

    const cleanItem = {
      codigo: cleanBarcode,
      descripcion: upperDesc,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    knownMap.set(cleanBarcode, upperDesc);
    if (cachedCleanCatalogItems) {
      const idx = cachedCleanCatalogItems.findIndex(m => String(m.codigo) === cleanBarcode);
      if (idx >= 0) {
        cachedCleanCatalogItems[idx] = cleanItem;
      } else {
        cachedCleanCatalogItems.push(cleanItem);
      }
    }

    try {
      await saveLocalBatch(STORE_CLEAN, [cleanItem]);
    } catch (e) {
      console.warn('Error guardando producto limpio en IndexedDB:', e);
    }
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      try {
        const limpioRef = doc(db, 'catalogo_limpio', cleanBarcode);
        setDoc(limpioRef, cleanItem, { merge: true }).catch(e => {
          console.warn('Producto guardado localmente, pendiente de sincronizar en catalogo_limpio:', e);
        });
      } catch (e) {
        console.warn('Error preparando guardado en Firestore catalogo_limpio:', e);
      }
    }

    return cleanItem;
  },

  async saveBatchToCleanCatalog(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const now = new Date().toISOString();
    const knownMap = await ensureCleanKnownMap();
    const cleanList = [];
    const seen = new Set();

    for (const it of items) {
      if (!it) continue;
      const cleanBarcode = normalizeBarcode(it.codigo);
      const desc = String(it.descripcion || '').trim().toUpperCase();
      if (!cleanBarcode || !desc || seen.has(cleanBarcode)) continue;
      if (cleanBarcode === '1' && desc.includes('ATOMIZADOR')) continue;

      seen.add(cleanBarcode);

      // Solo escribir si es nuevo o cambió su descripción respecto al catálogo limpio local
      if (knownMap.get(cleanBarcode) === desc) {
        continue;
      }

      cleanList.push({
        codigo: cleanBarcode,
        descripcion: desc,
        updatedAt: now
      });
    }

    if (cleanList.length === 0) return [];

    cleanList.forEach(item => {
      knownMap.set(item.codigo, item.descripcion);
      if (cachedCleanCatalogItems) {
        const idx = cachedCleanCatalogItems.findIndex(m => String(m.codigo) === item.codigo);
        if (idx >= 0) {
          cachedCleanCatalogItems[idx] = item;
        } else {
          cachedCleanCatalogItems.push(item);
        }
      }
    });

    try {
      await saveLocalBatch(STORE_CLEAN, cleanList);
    } catch (e) {
      console.warn('Error guardando lote en IndexedDB:', e);
    }
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      try {
        const batchSize = 400;
        for (let i = 0; i < cleanList.length; i += batchSize) {
          const chunk = cleanList.slice(i, i + batchSize);
          const batch = writeBatch(db);
          chunk.forEach(item => {
            const docRef = doc(db, 'catalogo_limpio', item.codigo);
            batch.set(docRef, item, { merge: true });
          });
          batch.commit().catch(err => {
            console.warn('Error guardando lote en Firestore catalogo_limpio (offline):', err);
          });
        }
      } catch (e) {
        console.warn('Error preparando lote en Firestore catalogo_limpio:', e);
      }
    }

    return cleanList;
  },

  async syncFromOperationsHistory() {
    try {
      const snap = await getDocs(collection(db, 'solicitudes'));
      const allItems = [];
      snap.docs.forEach(d => {
        const data = d.data();
        if (Array.isArray(data.items)) {
          data.items.forEach(it => {
            if (it && it.codigo && it.descripcion) {
              allItems.push({ codigo: it.codigo, descripcion: it.descripcion });
            }
          });
        }
      });

      if (allItems.length > 0) {
        await this.saveBatchToCleanCatalog(allItems);
      }
      return await this.getCatalogStatus();
    } catch (err) {
      console.warn('Error al sincronizar catalogo_limpio desde historial de operaciones:', err);
      return null;
    }
  },

  async updateCleanCatalogItem(barcode, newDesc) {
    const cleanBarcode = normalizeBarcode(barcode);
    if (!cleanBarcode || !newDesc?.trim()) return;

    const cleanItem = {
      codigo: cleanBarcode,
      descripcion: String(newDesc).trim().toUpperCase(),
      updatedAt: new Date().toISOString()
    };

    const knownMap = await ensureCleanKnownMap();
    knownMap.set(cleanBarcode, cleanItem.descripcion);
    if (cachedCleanCatalogItems) {
      const idx = cachedCleanCatalogItems.findIndex(m => String(m.codigo) === cleanBarcode);
      if (idx >= 0) cachedCleanCatalogItems[idx] = cleanItem;
      else cachedCleanCatalogItems.push(cleanItem);
    }

    await saveLocalBatch(STORE_CLEAN, [cleanItem]);
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      try {
        const limpioRef = doc(db, 'catalogo_limpio', cleanBarcode);
        setDoc(limpioRef, cleanItem, { merge: true }).catch(e => {
          console.warn('Actualización en catalogo_limpio encolada (offline):', e);
        });
      } catch (e) {
        console.warn('Error preparando actualización en Firestore catalogo_limpio:', e);
      }
    }

    return cleanItem;
  },

  async deleteFromCleanCatalog(barcode) {
    const cleanBarcode = normalizeBarcode(barcode);
    if (!cleanBarcode) return;

    const knownMap = await ensureCleanKnownMap();
    knownMap.delete(cleanBarcode);
    if (cachedCleanCatalogItems) {
      cachedCleanCatalogItems = cachedCleanCatalogItems.filter(m => String(m.codigo) !== cleanBarcode);
    }

    const database = await openDB();
    await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_CLEAN, 'readwrite');
      const store = tx.objectStore(STORE_CLEAN);
      store.delete(cleanBarcode);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    memoryCache = null;

    if (isFirebaseConfigured && db) {
      try {
        const limpioRef = doc(db, 'catalogo_limpio', cleanBarcode);
        deleteDoc(limpioRef).catch(e => {
          console.warn('Eliminación de catalogo_limpio encolada (offline):', e);
        });
      } catch (e) {
        console.warn('Error preparando eliminación en Firestore catalogo_limpio:', e);
      }
    }

    return true;
  },

  async getCleanCatalogItems(options = {}) {
    if (!options?.forceServer) {
      try {
        const localItems = cachedCleanCatalogItems || await getAllLocalItems(STORE_CLEAN);
        if (localItems && localItems.length > 0) {
          return filterActiveCleanItems([...localItems]).sort((a, b) => (a.codigo || '').localeCompare(b.codigo || ''));
        }
      } catch (_) {}
    }

    try {
      const snap = await getDocs(collection(db, 'catalogo_limpio'));
      const items = snap.docs
        .map(d => ({ codigo: d.id, ...d.data() }))
        .filter(it => it && it.codigo);

      const map = new Map();
      items.forEach(it => {
        map.set(String(it.codigo), String(it.descripcion || '').trim().toUpperCase());
      });
      cleanKnownMap = map;
      cachedCleanCatalogItems = items;

      const database = await openDB();
      await new Promise((resolve, reject) => {
        const tx = database.transaction(STORE_CLEAN, 'readwrite');
        const store = tx.objectStore(STORE_CLEAN);
        const clearReq = store.clear();
        clearReq.onsuccess = () => {
          items.forEach(item => store.put(item));
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      const maxUpdated = getMaxCleanUpdatedAt(items);
      if (maxUpdated) {
        try {
          localStorage.setItem(STORAGE_KEY_CLEAN_CURSOR, maxUpdated);
        } catch (_) {}
      }

      return filterActiveCleanItems(items).sort((a, b) => (a.codigo || '').localeCompare(b.codigo || ''));
    } catch (e) {
      const fallback = await getAllLocalItems(STORE_CLEAN);
      return filterActiveCleanItems(fallback);
    }
  },

  async syncCleanCatalogFromFirestore() {
    try {
      const snap = await getDocs(collection(db, 'catalogo_limpio'));
      const items = snap.docs
        .map(d => ({ codigo: d.id, ...d.data() }))
        .filter(it => it && it.codigo);

      const map = new Map();
      items.forEach(it => {
        map.set(String(it.codigo), String(it.descripcion || '').trim().toUpperCase());
      });
      cleanKnownMap = map;
      cachedCleanCatalogItems = items;

      const database = await openDB();
      await new Promise((resolve, reject) => {
        const tx = database.transaction(STORE_CLEAN, 'readwrite');
        const store = tx.objectStore(STORE_CLEAN);
        const clearReq = store.clear();
        clearReq.onsuccess = () => {
          items.forEach(item => store.put(item));
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      const maxUpdated = getMaxCleanUpdatedAt(items);
      if (maxUpdated) {
        try {
          localStorage.setItem(STORAGE_KEY_CLEAN_CURSOR, maxUpdated);
        } catch (_) {}
      }

      memoryCache = null;
      return items.length;
    } catch (err) {
      console.warn('Sincronización de catalogo_limpio desde Firebase no disponible:', err);
      return await getLocalCount(STORE_CLEAN);
    }
  },

  subscribeCleanCatalog(onUpdate) {
    cleanSubSubscribersCount += 1;
    let unsubscribed = false;

    if (typeof onUpdate === 'function') {
      cleanCatalogCallbacks.add(onUpdate);
      if (cachedCleanCatalogItems) {
        try {
          onUpdate(filterActiveCleanItems(cachedCleanCatalogItems));
        } catch (_) {}
      } else {
        getAllLocalItems(STORE_CLEAN).then((localItems) => {
          if (localItems && localItems.length > 0 && cleanCatalogCallbacks.has(onUpdate)) {
            cachedCleanCatalogItems = localItems;
            onUpdate(filterActiveCleanItems(localItems));
          }
        }).catch(() => {});
      }
    }

    if (!cleanSubActive && !globalCleanCatalogUnsub && isFirebaseConfigured && db) {
      cleanSubActive = true;
      (async () => {
        try {
          const localItems = cachedCleanCatalogItems || await getAllLocalItems(STORE_CLEAN);
          if (!cleanSubActive) return;

          if (localItems && localItems.length > 0) {
            if (!cleanKnownMap) {
              const map = new Map();
              localItems.forEach((it) => {
                if (it && it.codigo) {
                  map.set(String(it.codigo), String(it.descripcion || '').trim().toUpperCase());
                }
              });
              cleanKnownMap = map;
            }
            if (!cachedCleanCatalogItems) {
              cachedCleanCatalogItems = localItems;
            }
          }

          const storedCursor = localStorage.getItem(STORAGE_KEY_CLEAN_CURSOR) || '';
          const inferredCursor = storedCursor || getMaxCleanUpdatedAt(localItems);
          const isIncremental = Boolean(localItems && localItems.length > 0 && inferredCursor);

          const cleanQuery = isIncremental
            ? query(collection(db, 'catalogo_limpio'), where('updatedAt', '>', inferredCursor))
            : collection(db, 'catalogo_limpio');

          globalCleanCatalogUnsub = onSnapshot(
            cleanQuery,
            async (snap) => {
              const changes = snap.docChanges();
              if (changes.length > 0) {
                const baseMap = new Map();
                (cachedCleanCatalogItems || []).forEach((it) => {
                  if (it && it.codigo) baseMap.set(String(it.codigo), it);
                });
                const known = await ensureCleanKnownMap();

                const database = await openDB();
                await new Promise((resolve, reject) => {
                  const tx = database.transaction(STORE_CLEAN, 'readwrite');
                  const store = tx.objectStore(STORE_CLEAN);

                  if (!isIncremental && cachedCleanCatalogItems?.length === 0) {
                    // Carga inicial completa
                  }

                  changes.forEach(change => {
                    const docData = change.doc.data();
                    const item = { codigo: change.doc.id, ...docData };
                    if (change.type === 'removed') {
                      if (!isIncremental) {
                        store.delete(change.doc.id);
                        baseMap.delete(String(change.doc.id));
                        known.delete(String(change.doc.id));
                        if (memoryCache) {
                          memoryCache = memoryCache.filter(m => String(m.codigo) !== String(change.doc.id));
                        }
                      }
                    } else {
                      store.put(item);
                      baseMap.set(String(item.codigo), item);
                      known.set(String(item.codigo), String(item.descripcion || '').trim().toUpperCase());
                      if (memoryCache) {
                        const idx = memoryCache.findIndex(m => String(m.codigo) === String(item.codigo));
                        if (idx >= 0) {
                          memoryCache[idx] = item;
                        } else {
                          memoryCache.push(item);
                        }
                      }
                    }
                  });

                  tx.oncomplete = () => resolve();
                  tx.onerror = () => reject(tx.error);
                });

                const mergedList = Array.from(baseMap.values());
                cachedCleanCatalogItems = mergedList;

                const latestCursor = getMaxCleanUpdatedAt(mergedList) || new Date().toISOString();
                try {
                  localStorage.setItem(STORAGE_KEY_CLEAN_CURSOR, latestCursor);
                } catch (_) {}

                const visibleMerged = filterActiveCleanItems(mergedList);
                cleanCatalogCallbacks.forEach(cb => {
                  try {
                    cb(visibleMerged);
                  } catch (_) {}
                });
              } else if (!isIncremental && snap.docs.length > 0 && !cachedCleanCatalogItems?.length) {
                const allDocs = snap.docs.map(d => ({ codigo: d.id, ...d.data() }));
                cachedCleanCatalogItems = allDocs;
                const latestCursor = getMaxCleanUpdatedAt(allDocs) || new Date().toISOString();
                try {
                  localStorage.setItem(STORAGE_KEY_CLEAN_CURSOR, latestCursor);
                } catch (_) {}
                const visibleDocs = filterActiveCleanItems(allDocs);
                cleanCatalogCallbacks.forEach(cb => {
                  try {
                    cb(visibleDocs);
                  } catch (_) {}
                });
              }
            },
            (err) => {
              console.warn('Fallback suscripción catalogo_limpio:', err);
            }
          );
        } catch (e) {
          console.warn('Error suscribiendo a catalogo_limpio en Firebase:', e);
        }
      })();
    }

    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      cleanSubSubscribersCount = Math.max(0, cleanSubSubscribersCount - 1);
      if (typeof onUpdate === 'function') {
        cleanCatalogCallbacks.delete(onUpdate);
      }
      if (cleanSubSubscribersCount === 0) {
        cleanSubActive = false;
        if (typeof globalCleanCatalogUnsub === 'function') {
          globalCleanCatalogUnsub();
          globalCleanCatalogUnsub = null;
        }
      }
    };
  },

  async searchMedicines(query) {
    try {
      const rawTrimmed = String(query || '').trim();
      if (!rawTrimmed) return [];

      const q = rawTrimmed.toLowerCase();
      const cleanSearchCode = normalizeBarcode(rawTrimmed);
      const isNumeric = /^\d+$/.test(cleanSearchCode);

      if (!isNumeric && q.length < 2) return [];

      const inactiveSet = getInactiveCodesSet();

      let exactMatch = null;
      if (cleanSearchCode) {
        exactMatch = await this.findByBarcode(cleanSearchCode);
        if (exactMatch && inactiveSet.has(String(exactMatch.codigo || ''))) {
          exactMatch = null;
        }
      }

      if (!memoryCache) {
        const cleanItems = await getAllLocalItems(STORE_CLEAN);
        const baseItems = await getAllLocalItems(STORE_BASE);

        const itemMap = new Map();
        baseItems.forEach(item => {
          if (item && item.codigo !== undefined && item.codigo !== null) {
            itemMap.set(String(item.codigo), item);
          }
        });
        cleanItems.forEach(item => {
          if (item && item.codigo !== undefined && item.codigo !== null) {
            if (String(item.codigo) === '1' && String(item.descripcion).includes('ATOMIZADOR')) return;
            itemMap.set(String(item.codigo), item);
          }
        });

        memoryCache = Array.from(itemMap.values());
      }

      const searchCod = cleanSearchCode.toLowerCase();

      let results = memoryCache.filter(med => {
        if (!med || inactiveSet.has(String(med.codigo || ''))) return false;
        const desc = med.descripcion ? String(med.descripcion).toLowerCase() : '';
        const cod = med.codigo ? String(med.codigo).toLowerCase() : '';

        if (desc.includes(q)) return true;

        if (searchCod) {
          if (cod.startsWith(searchCod)) return true;
        }

        return false;
      });

      // Incluir productos cuyos códigos relacionados coincidan con la búsqueda
      if (searchCod || q.length >= 2) {
        try {
          const relatedItems = await this.getRelatedCodes();
          for (const rel of relatedItems) {
            const relCode = String(rel.codigo || '').toLowerCase();
            const relDesc = String(rel.descripcion || '').toLowerCase();
            const relNotas = String(rel.notas || '').toLowerCase();

            const matchCode = searchCod && relCode.startsWith(searchCod);
            const matchDesc = q.length >= 2 && (relDesc.includes(q) || relNotas.includes(q));

            if (matchCode || matchDesc) {
              const masterCode = String(rel.codigoMaestro || '');
              if (inactiveSet.has(masterCode) || inactiveSet.has(String(rel.codigo || ''))) {
                continue;
              }
              if (!results.some(r => String(r.codigo) === masterCode) && (!exactMatch || String(exactMatch.codigo) !== masterCode)) {
                const master = memoryCache.find(m => String(m.codigo) === masterCode);
                results.push({
                  ...(master || {}),
                  codigo: masterCode,
                  descripcion: master?.descripcion || rel.descripcion || 'Producto',
                  esRelacionado: true,
                  codigoRelacionado: rel.codigo,
                  codigoMaestro: masterCode,
                  relacionInfo: rel
                });
              }
            }
          }
        } catch (_) {}
      }

      results.sort((a, b) => {
        const aCod = String(a.codigo || '').toLowerCase();
        const bCod = String(b.codigo || '').toLowerCase();

        if (aCod === searchCod && bCod !== searchCod) return -1;
        if (bCod === searchCod && aCod !== searchCod) return 1;

        const aStarts = aCod.startsWith(searchCod);
        const bStarts = bCod.startsWith(searchCod);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;

        if (aStarts && bStarts && aCod.length !== bCod.length) {
          return aCod.length - bCod.length;
        }

        const aDesc = String(a.descripcion || '').toLowerCase();
        const bDesc = String(b.descripcion || '').toLowerCase();
        if (aDesc === q && bDesc !== q) return -1;
        if (bDesc === q && aDesc !== q) return 1;

        const aDescStarts = aDesc.startsWith(q);
        const bDescStarts = bDesc.startsWith(q);
        if (aDescStarts && !bDescStarts) return -1;
        if (!aDescStarts && bDescStarts) return 1;

        return 0;
      });

      if (exactMatch) {
        results = results.filter(r => String(r.codigo) !== String(exactMatch.codigo));
        results.unshift(exactMatch);
      }

      return results.slice(0, 30);
    } catch (error) {
      console.error('Error ejecutando searchMedicines localmente:', error);
      return [];
    }
  },

  /**
   * Construye un índice rápido en memoria (EAN -> departamento + descripción y códigos relacionados)
   * para cruces masivos locales sin consultar Firestore.
   */
  async getBaseDepartmentIndex() {
    const [baseItems, relatedItems] = await Promise.all([
      getAllLocalItems(STORE_BASE),
      this.getRelatedCodes().catch(() => [])
    ]);

    const baseMap = new Map();
    for (const item of baseItems) {
      if (!item || !item.codigo) continue;
      baseMap.set(String(item.codigo), {
        descripcion: item.descripcion || '',
        departamento: item.departamento || ''
      });
    }

    const relatedMap = new Map();
    for (const rel of relatedItems) {
      if (!rel || !rel.codigo || !rel.codigoMaestro) continue;
      relatedMap.set(String(rel.codigo), {
        codigoMaestro: String(rel.codigoMaestro),
        descripcion: rel.descripcion || ''
      });
    }

    return { baseMap, relatedMap };
  }
};
