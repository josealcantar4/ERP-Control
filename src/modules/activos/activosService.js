/**
 * Servicio de persistencia en Firestore y caché local para el Inventario de Activos (Bienes Muebles).
 * Suscripciones aisladas al ciclo de vida del módulo para evitar lecturas en segundo plano.
 */

import { db, auth, isFirebaseConfigured } from '../../config/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  getDocs,
  orderBy,
  limit,
  startAfter
} from 'firebase/firestore';

export const ACTIVOS_INITIAL_PAGE_SIZE = 10;
export const ACTIVOS_LOAD_STEP = 10;

const LOCAL_ACTIVOS_KEY = 'erp_control_activos_bienes';
const LOCAL_ETIQUETAS_KEY = 'erp_control_activos_etiquetas';
const LOCAL_SUBAREAS_KEY = 'erp_control_activos_subareas';
const LOCAL_PLANTILLAS_KEY = 'erp_control_activos_plantillas';
const LOCAL_PENDING_OPS_KEY = 'erp_pending_sync_activos';

const inFlightAssetOps = new Map();
let assetRetryTimer = null;

const bienesSessionState = {
  extraDocs: new Map(),
  liveDocs: [],
  lastSnap: null,
  hasMoreRemote: false,
  isPaginatedQuery: false,
  metaListeners: new Set()
};

function notifyBienesMeta() {
  const snapshot = {
    hasMoreRemote: bienesSessionState.hasMoreRemote,
    isPaginatedQuery: bienesSessionState.isPaginatedQuery
  };
  bienesSessionState.metaListeners.forEach((cb) => {
    try { cb(snapshot); } catch (_) {}
  });
}

function loadPendingOpsMap() {
  const map = new Map();
  try {
    const raw = localStorage.getItem(LOCAL_PENDING_OPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([k, val]) => {
          if (val && val.collectionName && val.docId && val.op) {
            map.set(k, val);
          }
        });
      }
    }
  } catch (_) {}
  return map;
}

function savePendingOpsMap(map) {
  try {
    const obj = {};
    map.forEach((val, k) => {
      obj[k] = val;
    });
    if (map.size === 0) {
      localStorage.removeItem(LOCAL_PENDING_OPS_KEY);
    } else {
      localStorage.setItem(LOCAL_PENDING_OPS_KEY, JSON.stringify(obj));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('erp_activos_pending_changed'));
    }
  } catch (e) {
    console.warn('Error guardando cola offline de activos:', e);
  }
}

function getStorageKeyForCollection(collectionName) {
  if (collectionName === 'activos_bienes') return LOCAL_ACTIVOS_KEY;
  if (collectionName === 'activos_etiquetas') return LOCAL_ETIQUETAS_KEY;
  if (collectionName === 'activos_subareas') return LOCAL_SUBAREAS_KEY;
  if (collectionName === 'activos_plantillas') return LOCAL_PLANTILLAS_KEY;
  return null;
}

function findLocalDocByKey(collectionName, docId) {
  const storageKey = getStorageKeyForCollection(collectionName);
  if (!storageKey) return null;
  const list = getLocalData(storageKey, []);
  return Array.isArray(list) ? (list.find(it => it && it.id === docId) || null) : null;
}

function ensureAssetRetryLoop() {
  if (typeof window === 'undefined' || !isFirebaseConfigured) return;
  const map = loadPendingOpsMap();
  if (map.size === 0) {
    if (assetRetryTimer) {
      clearInterval(assetRetryTimer);
      assetRetryTimer = null;
    }
    return;
  }
  if (!assetRetryTimer) {
    assetRetryTimer = setInterval(() => {
      const cur = loadPendingOpsMap();
      if (cur.size === 0) {
        clearInterval(assetRetryTimer);
        assetRetryTimer = null;
        return;
      }
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        activosService.syncOfflineOperations({ force: false });
      }
    }, 30000);
  }
}

function clearPendingOp(collectionName, docId, opTs = Infinity) {
  const key = `${collectionName}:${docId}`;
  const map = loadPendingOpsMap();
  const entry = map.get(key);
  if (!entry) return;
  if ((entry.ts || 0) <= opTs) {
    map.delete(key);
    savePendingOpsMap(map);
    ensureAssetRetryLoop();
  }
}

function executePendingOp(collectionName, docId, opType, payload = null, options = {}) {
  if (!isFirebaseConfigured || !collectionName || !docId) return;
  const key = `${collectionName}:${docId}`;
  const map = loadPendingOpsMap();
  const ts = options.ts || Date.now();

  map.set(key, {
    collectionName,
    docId,
    op: opType,
    ...(opType === 'set' && payload ? { payload: cleanForFirestore(payload) } : {}),
    ts
  });
  savePendingOpsMap(map);
  ensureAssetRetryLoop();

  if (!auth?.currentUser) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const existingInFlight = inFlightAssetOps.get(key);
  const staleMs = options.force ? 4000 : 120000;
  if (existingInFlight && !existingInFlight.settled && Date.now() - existingInFlight.startedAt < staleMs) {
    return;
  }

  inFlightAssetOps.set(key, { ts, startedAt: Date.now(), settled: false });

  const ref = doc(db, collectionName, docId);
  const promise = opType === 'delete'
    ? deleteDoc(ref)
    : setDoc(ref, cleanForFirestore(payload || findLocalDocByKey(collectionName, docId) || {}), { merge: true });

  promise
    .then(() => {
      const cur = inFlightAssetOps.get(key);
      if (cur && cur.ts === ts) inFlightAssetOps.delete(key);
      clearPendingOp(collectionName, docId, ts);

      const remaining = loadPendingOpsMap().get(key);
      if (remaining) {
        const latestPayload = remaining.op === 'set'
          ? (findLocalDocByKey(remaining.collectionName, remaining.docId) || remaining.payload)
          : null;
        executePendingOp(remaining.collectionName, remaining.docId, remaining.op, latestPayload, {
          force: true,
          ts: remaining.ts
        });
      }
    })
    .catch((err) => {
      const cur = inFlightAssetOps.get(key);
      const isPermanent =
        err?.code === 'invalid-argument' ||
        (err?.code === 'permission-denied' && Boolean(auth?.currentUser));
      if (isPermanent) {
        if (cur && cur.ts === ts) inFlightAssetOps.delete(key);
        clearPendingOp(collectionName, docId, Infinity);
        console.error('[Activos Queue] Error permanente descartado:', key, err.code);
      } else {
        if (cur && cur.ts === ts) {
          inFlightAssetOps.set(key, { ...cur, settled: true, failed: true });
        }
        console.warn('[Activos Queue] Operación en cola, se sincronizará al reconectar:', key);
      }
    });
}

function enqueueAssetWrite(collectionName, docId, payload, options = {}) {
  executePendingOp(collectionName, docId, 'set', payload, options);
}

function enqueueAssetDelete(collectionName, docId, options = {}) {
  executePendingOp(collectionName, docId, 'delete', null, options);
}

function reconcileCollectionWithPending(collectionName, remoteList, localList, isFromCache) {
  const pendingMap = loadPendingOpsMap();
  const resultMap = new Map();

  (remoteList || []).forEach((rItem) => {
    if (!rItem || !rItem.id) return;
    const key = `${collectionName}:${rItem.id}`;
    const pending = pendingMap.get(key);

    if (pending?.op === 'delete') {
      if (!isFromCache) {
        enqueueAssetDelete(collectionName, rItem.id, { ts: pending.ts });
      }
      return;
    }

    if (pending?.op === 'set') {
      const localItem = (localList || []).find(l => l.id === rItem.id) || pending.payload;
      if (localItem) {
        const sameUpdated = Boolean(
          localItem.updatedAt &&
          rItem.updatedAt &&
          localItem.updatedAt === rItem.updatedAt &&
          !isFromCache
        );
        if (sameUpdated) {
          clearPendingOp(collectionName, rItem.id, Infinity);
          resultMap.set(rItem.id, rItem);
        } else {
          resultMap.set(rItem.id, localItem);
          if (!isFromCache) {
            enqueueAssetWrite(collectionName, rItem.id, localItem, { ts: pending.ts });
          }
        }
        return;
      }
    }

    resultMap.set(rItem.id, rItem);
  });

  // Conservar registros nuevos creados offline que aún no aparecen en el snapshot remoto
  pendingMap.forEach((pending) => {
    if (pending.collectionName !== collectionName || pending.op !== 'set') return;
    if (!resultMap.has(pending.docId)) {
      const localItem = (localList || []).find(l => l.id === pending.docId) || pending.payload;
      if (localItem) {
        resultMap.set(pending.docId, localItem);
        if (!isFromCache) {
          enqueueAssetWrite(collectionName, pending.docId, localItem, { ts: pending.ts });
        }
      }
    }
  });

  return Array.from(resultMap.values());
}

export const DEFAULT_ASSET_ETIQUETAS = [
  { id: 'etiq-informatico', nombre: 'Informático', createdBy: 'Sistema', createdByNombre: 'Sistema', isDefault: true },
  { id: 'etiq-papeleria', nombre: 'Papelería', createdBy: 'Sistema', createdByNombre: 'Sistema', isDefault: true },
  { id: 'etiq-gestion', nombre: 'Gestión', createdBy: 'Sistema', createdByNombre: 'Sistema', isDefault: true },
  { id: 'etiq-mobiliario', nombre: 'Mobiliario', createdBy: 'Sistema', createdByNombre: 'Sistema', isDefault: true }
];

export const DEFAULT_ASSET_PLANTILLAS = [
  {
    id: 'tpl-punto-de-venta',
    nombre: 'Punto de Venta',
    isDefault: true,
    createdBy: 'Sistema',
    createdByNombre: 'Sistema',
    componentes: [
      { nombre: 'PC AIO', marca: '', modelo: '', numeroSerie: '', observaciones: '' },
      { nombre: 'Teclado', marca: '', modelo: '', numeroSerie: '', observaciones: '' },
      { nombre: 'Mouse', marca: '', modelo: '', numeroSerie: '', observaciones: '' },
      { nombre: 'Cajón de dinero', marca: '', modelo: '', numeroSerie: '', observaciones: '' },
      { nombre: 'Impresora de tickets', marca: '', modelo: '', numeroSerie: '', observaciones: '' },
      { nombre: 'Escáner', marca: '', modelo: '', numeroSerie: '', observaciones: '' }
    ]
  }
];

export const CONDICIONES_USO = ['Instalado', 'Nuevo', 'En desuso'];
export const ESTADOS_BIEN = ['En buen estado', 'Dado de baja'];

function getLocalData(key, fallback = []) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocalData(key, data, eventName) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
    if (eventName && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(eventName));
    }
  } catch (e) {
    console.warn(`Error guardando ${key} en localStorage:`, e);
  }
}

function cleanForFirestore(data) {
  if (data === undefined || data === null) return null;
  return JSON.parse(JSON.stringify(data, (_key, value) => (value === undefined ? null : value)));
}

export function normalizeAssetStr(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function getAreasForAssetSede(sedeName, sedesList = [], areasList = [], extraAreas = []) {
  const sedeMatch = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sedeName));
  const baseList = (sedeMatch && Array.isArray(sedeMatch.areas) && sedeMatch.areas.length > 0)
    ? sedeMatch.areas.map(ref => {
        const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
        return found ? found.nombre : ref;
      })
    : areasList.map(a => a.nombre);

  const merged = [...baseList];
  extraAreas.forEach((extra) => {
    const trimmed = String(extra || '').trim();
    if (trimmed && !merged.some(a => normalizeAssetStr(a) === normalizeAssetStr(trimmed))) {
      merged.push(trimmed);
    }
  });
  return merged;
}

export function matchesAssetFilters(b, {
  sede = '',
  area = '',
  subarea = '',
  etiqueta = '',
  estado = 'todos',
  condicion = 'todas',
  search = ''
} = {}) {
  if (!b) return false;
  if (sede && normalizeAssetStr(b.sede) !== normalizeAssetStr(sede)) return false;

  if (area === '__general__') {
    if (normalizeAssetStr(b.area) !== '') return false;
  } else if (area && normalizeAssetStr(b.area) !== normalizeAssetStr(area)) {
    return false;
  }

  if (subarea === '__none__') {
    if (normalizeAssetStr(b.subarea) !== '') return false;
  } else if (subarea && normalizeAssetStr(b.subarea) !== normalizeAssetStr(subarea)) {
    return false;
  }

  if (etiqueta && normalizeAssetStr(b.etiquetaNombre) !== normalizeAssetStr(etiqueta)) return false;

  if (estado === 'En buen estado') {
    if (b.estado !== 'En buen estado' || Number(b.cantidadActiva ?? 0) === 0) return false;
  } else if (estado === 'Dado de baja') {
    if (b.estado !== 'Dado de baja' && Number(b.cantidadBaja ?? 0) === 0) return false;
  } else if (estado === 'parciales') {
    if (!(Number(b.cantidadActiva ?? 0) > 0 && Number(b.cantidadBaja ?? 0) > 0)) return false;
  }

  if (condicion !== 'todas' && b.condicionUso !== condicion) return false;

  const q = String(search || '').trim().toLowerCase();
  if (q) {
    const hay = [
      b.codigoInventario,
      b.nombre,
      b.etiquetaNombre,
      b.sede,
      b.area,
      b.subarea,
      b.marca,
      b.modelo,
      b.numeroSerie,
      b.observaciones,
      ...(Array.isArray(b.componentes)
        ? b.componentes.flatMap(c => [c.nombre, c.marca, c.modelo, c.numeroSerie, c.codigoComponente, c.observaciones])
        : []),
      ...(Array.isArray(b.unidadesDetalle)
        ? b.unidadesDetalle.flatMap(u =>
            Array.isArray(u?.componentes)
              ? u.componentes.flatMap(c => [c.nombre, c.marca, c.modelo, c.numeroSerie, c.codigoComponente, c.observaciones])
              : []
          )
        : [])
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }

  return true;
}

export function isAssetAdmin(user) {
  if (!user) return false;
  const username = (user.username || '').trim().toLowerCase();
  return username === 'administrador';
}

export function canUserAccessActivos(user) {
  if (!user) return false;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  return isAssetAdmin(user) || roles.includes('activos');
}

export function canUserManageAsset(asset, user) {
  if (!asset || !user) return false;
  if (isAssetAdmin(user)) return true;
  const creator = (asset.createdBy || '').trim().toLowerCase();
  const username = (user.username || '').trim().toLowerCase();
  if (!creator || !username) return false;
  return creator === username;
}

export function canUserManageTag(tag, user) {
  if (!tag || !user) return false;
  if (isAssetAdmin(user)) return true;
  const creator = (tag.createdBy || '').trim().toLowerCase();
  const username = (user.username || '').trim().toLowerCase();
  if (!creator || !username || creator === 'sistema') return false;
  return creator === username;
}

export function canUserManageSubarea(subarea, user) {
  if (!subarea || !user) return false;
  if (isAssetAdmin(user)) return true;
  const creator = (subarea.createdBy || '').trim().toLowerCase();
  const username = (user.username || '').trim().toLowerCase();
  if (!creator || !username) return false;
  return creator === username;
}

export function canUserEditSubarea(subarea, user) {
  if (!subarea || !user) return false;
  return isAssetAdmin(user);
}

export function canUserManagePlantilla(plantilla, user) {
  if (!plantilla || !user) return false;
  if (isAssetAdmin(user)) return true;
  if (plantilla.isDefault) return false;
  const creator = (plantilla.createdBy || '').trim().toLowerCase();
  const username = (user.username || '').trim().toLowerCase();
  if (!creator || !username || creator === 'sistema') return false;
  return creator === username;
}

export function generateAssetCode() {
  const tsPart = Date.now().toString(36).slice(-4).toUpperCase();
  const randPart = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `ACT-${tsPart}${randPart}`;
}

function generateId(prefix = 'act') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
}

function filterBienesByUserScope(list = [], currentUser = null) {
  if (!Array.isArray(list)) return [];
  if (!currentUser || isAssetAdmin(currentUser)) return list;
  const userSedeNorm = normalizeAssetStr(currentUser.sede);
  const userSedeId = String(currentUser.sedeId || '').trim();
  return list.filter((b) => {
    if (userSedeId && b.sedeId && String(b.sedeId) === userSedeId) return true;
    return userSedeNorm && normalizeAssetStr(b.sede) === userSedeNorm;
  });
}

function sortBienesByRecent(list = []) {
  return [...list].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
}

function mergeTagsWithDefaults(remoteList = []) {
  const map = new Map();
  DEFAULT_ASSET_ETIQUETAS.forEach(t => map.set(t.id, t));
  remoteList.forEach(t => {
    if (t && t.id) map.set(t.id, t);
  });
  return Array.from(map.values()).sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
}

function mergePlantillasWithDefaults(remoteList = []) {
  const map = new Map();
  DEFAULT_ASSET_PLANTILLAS.forEach(p => map.set(p.id, p));
  remoteList.forEach(p => {
    if (p && p.id) map.set(p.id, p);
  });
  return Array.from(map.values())
    .filter(p => !p.deleted)
    .sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
}

/**
 * Devuelve la lista de componentes correspondiente a una unidad específica (1-based) de un grupo.
 * Mantiene compatibilidad total con grupos antiguos sin `unidadesDetalle`.
 */
export function getAssetUnitComponents(asset, unitNumber = 1) {
  if (!asset || asset.tipoRegistro !== 'grupo') return [];
  const baseComps = Array.isArray(asset.componentes) ? asset.componentes : [];
  const uNum = Math.max(1, Number(unitNumber || 1));

  if (Array.isArray(asset.unidadesDetalle) && asset.unidadesDetalle.length > 0) {
    const unitEntry =
      asset.unidadesDetalle.find(u => Number(u?.numero) === uNum) ||
      asset.unidadesDetalle[uNum - 1];
    if (unitEntry && Array.isArray(unitEntry.componentes)) {
      return unitEntry.componentes;
    }
  }

  return baseComps;
}

function buildGroupComponentsAndUnits({
  codigoInventario,
  cantidad,
  rawComponentes,
  rawUnidadesDetalle,
  fallbackCondicion
}) {
  const normalizeComp = (c, defaultCode, idFallback = null) => ({
    id: c.id || idFallback || generateId('comp'),
    codigoComponente: c.codigoComponente || defaultCode,
    nombre: c.nombre.trim(),
    cantidadPorGrupo: Math.max(1, Number(c.cantidadPorGrupo || 1)),
    marca: String(c.marca || '').trim(),
    modelo: String(c.modelo || '').trim(),
    numeroSerie: String(c.numeroSerie || '').trim(),
    observaciones: String(c.observaciones || '').trim(),
    condicionUso: CONDICIONES_USO.includes(c.condicionUso) ? c.condicionUso : (fallbackCondicion || 'Instalado'),
    estado: c.estado || 'En buen estado'
  });

  const hasPerUnitPayload = Array.isArray(rawUnidadesDetalle) && rawUnidadesDetalle.length > 0;
  const totalUnits = Math.max(1, Number(cantidad || 1));
  const unidadesDetalle = [];

  if (hasPerUnitPayload) {
    for (let uIdx = 0; uIdx < totalUnits; uIdx++) {
      const unitNum = uIdx + 1;
      const rawUnitEntry =
        rawUnidadesDetalle.find(u => Number(u?.numero) === unitNum) ||
        rawUnidadesDetalle[uIdx];
      const rawUnitComps = Array.isArray(rawUnitEntry?.componentes) ? rawUnitEntry.componentes : [];

      const unitComps = rawUnitComps
        .filter(c => c && c.nombre && c.nombre.trim())
        .map((c, compIdx) =>
          normalizeComp(c, `${codigoInventario}-U${unitNum}-C${compIdx + 1}`)
        );

      unidadesDetalle.push({
        numero: unitNum,
        componentes: unitComps
      });
    }

    const unionMap = new Map();
    unidadesDetalle.forEach((u) => {
      (u.componentes || []).forEach((c) => {
        if (!unionMap.has(c.id)) {
          unionMap.set(c.id, {
            ...c,
            codigoComponente: `${codigoInventario}-C${unionMap.size + 1}`
          });
        }
      });
    });

    const mergedMasterComps = Array.from(unionMap.values());
    if (mergedMasterComps.length === 0) {
      return { componentes: [], unidadesDetalle: [] };
    }

    return { componentes: mergedMasterComps, unidadesDetalle };
  }

  const baseComps = (Array.isArray(rawComponentes) ? rawComponentes : [])
    .filter(c => c && c.nombre && c.nombre.trim())
    .map((c, idx) => normalizeComp(c, `${codigoInventario}-C${idx + 1}`));

  if (baseComps.length === 0) {
    return { componentes: [], unidadesDetalle: [] };
  }

  for (let uIdx = 0; uIdx < totalUnits; uIdx++) {
    const unitNum = uIdx + 1;
    unidadesDetalle.push({
      numero: unitNum,
      componentes: baseComps.map((baseComp, compIdx) => ({
        ...baseComp,
        codigoComponente: `${codigoInventario}-U${unitNum}-C${compIdx + 1}`
      }))
    });
  }

  return { componentes: baseComps, unidadesDetalle };
}

/**
 * Resuelve un código escaneado (código de inventario general, de unidad -U#, de componente -U#-C# o número de serie)
 * contra la lista de activos visibles para el usuario.
 */
export function findAssetByScannedCode(rawCode, assetsList = []) {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (!clean || !Array.isArray(assetsList)) return null;

  // 1. Coincidencia exacta con codigoInventario o numeroSerie del bien
  const exactAsset = assetsList.find(a =>
    String(a.codigoInventario || '').trim().toUpperCase() === clean ||
    (a.numeroSerie && String(a.numeroSerie).trim().toUpperCase() === clean)
  );
  if (exactAsset) {
    return { asset: exactAsset, unitIndex: null, component: null };
  }

  // 2. Coincidencia con patrón de etiqueta por unidad o componente: ACT-XXXX-U2 o ACT-XXXX-U2-C3
  const tagMatch = clean.match(/^(ACT-[A-Z0-9]+)(?:-U(\d+))?(?:-C(\d+))?$/);
  if (tagMatch) {
    const baseCode = tagMatch[1];
    const unitNum = tagMatch[2] ? Number(tagMatch[2]) : null;
    const compNum = tagMatch[3] ? Number(tagMatch[3]) : null;

    const matched = assetsList.find(a =>
      String(a.codigoInventario || '').trim().toUpperCase() === baseCode
    );
    if (matched) {
      let component = null;
      if (compNum) {
        const unitComps = unitNum ? getAssetUnitComponents(matched, unitNum) : (matched.componentes || []);
        if (unitComps[compNum - 1]) {
          component = unitComps[compNum - 1];
        }
      }
      return { asset: matched, unitIndex: unitNum, component };
    }
  }

  // 3. Coincidencia con numeroSerie o codigoComponente dentro de cada unidad o en componentes generales
  for (const a of assetsList) {
    if (Array.isArray(a.unidadesDetalle)) {
      for (let uIdx = 0; uIdx < a.unidadesDetalle.length; uIdx++) {
        const uEntry = a.unidadesDetalle[uIdx];
        const unitComps = Array.isArray(uEntry?.componentes) ? uEntry.componentes : [];
        const comp = unitComps.find(c =>
          (c.numeroSerie && String(c.numeroSerie).trim().toUpperCase() === clean) ||
          (c.codigoComponente && String(c.codigoComponente).trim().toUpperCase() === clean)
        );
        if (comp) {
          return { asset: a, unitIndex: Number(uEntry?.numero || (uIdx + 1)), component: comp };
        }
      }
    }

    if (Array.isArray(a.componentes)) {
      const comp = a.componentes.find(c =>
        (c.numeroSerie && String(c.numeroSerie).trim().toUpperCase() === clean) ||
        (c.codigoComponente && String(c.codigoComponente).trim().toUpperCase() === clean)
      );
      if (comp) {
        return { asset: a, unitIndex: null, component: comp };
      }
    }
  }

  return null;
}

export const activosService = {
  getLocalBienes(currentUser = null) {
    const raw = getLocalData(LOCAL_ACTIVOS_KEY, []);
    return sortBienesByRecent(filterBienesByUserScope(raw, currentUser));
  },

  subscribeBienes(onUpdate, currentUser = null, onPaginationMeta = null) {
    const initial = this.getLocalBienes(currentUser);
    onUpdate(initial);

    bienesSessionState.extraDocs.clear();
    bienesSessionState.liveDocs = [];
    bienesSessionState.lastSnap = null;
    bienesSessionState.hasMoreRemote = false;
    bienesSessionState.isPaginatedQuery = false;

    if (typeof onPaginationMeta === 'function') {
      bienesSessionState.metaListeners.add(onPaginationMeta);
      onPaginationMeta({ hasMoreRemote: false, isPaginatedQuery: false });
    }

    let unsubSnap = null;
    if (isFirebaseConfigured && currentUser) {
      try {
        const isAdmin = isAssetAdmin(currentUser);
        const usePaginated = isAdmin || !currentUser.sede;
        bienesSessionState.isPaginatedQuery = usePaginated;

        const q = usePaginated
          ? query(collection(db, 'activos_bienes'), orderBy('createdAt', 'desc'), limit(ACTIVOS_INITIAL_PAGE_SIZE + 1))
          : query(collection(db, 'activos_bienes'), where('sede', '==', currentUser.sede));

        unsubSnap = onSnapshot(
          q,
          (snap) => {
            const rawDocs = snap.docs || [];
            const displayDocs = usePaginated ? rawDocs.slice(0, ACTIVOS_INITIAL_PAGE_SIZE) : rawDocs;
            const list = displayDocs.map(d => ({ id: d.id, ...d.data() }));
            bienesSessionState.liveDocs = list;

            if (usePaginated && bienesSessionState.extraDocs.size === 0) {
              bienesSessionState.hasMoreRemote = rawDocs.length > ACTIVOS_INITIAL_PAGE_SIZE;
              bienesSessionState.lastSnap = displayDocs[displayDocs.length - 1] || null;
              notifyBienesMeta();
            }

            const mergedMap = new Map();
            bienesSessionState.extraDocs.forEach((docItem, docId) => mergedMap.set(docId, docItem));
            list.forEach((docItem) => mergedMap.set(docItem.id, docItem));

            const reconciled = reconcileCollectionWithPending(
              'activos_bienes',
              Array.from(mergedMap.values()),
              getLocalData(LOCAL_ACTIVOS_KEY, []),
              Boolean(snap.metadata?.fromCache)
            );
            const sorted = sortBienesByRecent(filterBienesByUserScope(reconciled, currentUser));
            saveLocalData(LOCAL_ACTIVOS_KEY, sorted, 'erp_activos_bienes_changed');
            onUpdate(sorted);
            if (!snap.metadata?.fromCache) {
              this.syncOfflineOperations({ force: false });
            }
          },
          (err) => {
            console.warn('Error suscribiendo a activos_bienes:', err);
            onUpdate(this.getLocalBienes(currentUser));
          }
        );
      } catch (err) {
        console.warn('Error iniciando suscripción de activos_bienes:', err);
      }
    }

    const handler = () => onUpdate(this.getLocalBienes(currentUser));
    if (typeof window !== 'undefined') {
      window.addEventListener('erp_activos_bienes_changed', handler);
    }

    return () => {
      if (typeof onPaginationMeta === 'function') {
        bienesSessionState.metaListeners.delete(onPaginationMeta);
      }
      if (typeof unsubSnap === 'function') {
        try { unsubSnap(); } catch (_) {}
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('erp_activos_bienes_changed', handler);
      }
    };
  },

  async loadMoreBienes(currentUser = null, step = ACTIVOS_LOAD_STEP) {
    if (
      !isFirebaseConfigured ||
      !currentUser ||
      !bienesSessionState.isPaginatedQuery ||
      !bienesSessionState.hasMoreRemote ||
      !bienesSessionState.lastSnap
    ) {
      return { loadedCount: 0, hasMoreRemote: false };
    }

    const safeStep = Math.max(1, Number(step || ACTIVOS_LOAD_STEP));
    const qNext = query(
      collection(db, 'activos_bienes'),
      orderBy('createdAt', 'desc'),
      startAfter(bienesSessionState.lastSnap),
      limit(safeStep + 1)
    );
    const snap = await getDocs(qNext);
    const rawDocs = snap.docs || [];
    const pageDocs = rawDocs.slice(0, safeStep);

    pageDocs.forEach((d) => {
      bienesSessionState.extraDocs.set(d.id, { id: d.id, ...d.data() });
    });
    if (pageDocs.length > 0) {
      bienesSessionState.lastSnap = pageDocs[pageDocs.length - 1];
    }
    bienesSessionState.hasMoreRemote = rawDocs.length > safeStep;
    notifyBienesMeta();

    const mergedMap = new Map();
    bienesSessionState.extraDocs.forEach((docItem, docId) => mergedMap.set(docId, docItem));
    bienesSessionState.liveDocs.forEach((docItem) => mergedMap.set(docItem.id, docItem));

    const reconciled = reconcileCollectionWithPending(
      'activos_bienes',
      Array.from(mergedMap.values()),
      getLocalData(LOCAL_ACTIVOS_KEY, []),
      Boolean(snap.metadata?.fromCache)
    );
    const sorted = sortBienesByRecent(filterBienesByUserScope(reconciled, currentUser));
    saveLocalData(LOCAL_ACTIVOS_KEY, sorted, 'erp_activos_bienes_changed');

    return { loadedCount: pageDocs.length, hasMoreRemote: bienesSessionState.hasMoreRemote };
  },

  async loadAllRemainingBienes(currentUser = null) {
    if (
      !isFirebaseConfigured ||
      !currentUser ||
      !bienesSessionState.isPaginatedQuery ||
      !bienesSessionState.hasMoreRemote ||
      !bienesSessionState.lastSnap
    ) {
      return this.getLocalBienes(currentUser);
    }

    const qRest = query(
      collection(db, 'activos_bienes'),
      orderBy('createdAt', 'desc'),
      startAfter(bienesSessionState.lastSnap)
    );
    const snap = await getDocs(qRest);
    const rawDocs = snap.docs || [];

    rawDocs.forEach((d) => {
      bienesSessionState.extraDocs.set(d.id, { id: d.id, ...d.data() });
    });
    if (rawDocs.length > 0) {
      bienesSessionState.lastSnap = rawDocs[rawDocs.length - 1];
    }
    bienesSessionState.hasMoreRemote = false;
    notifyBienesMeta();

    const mergedMap = new Map();
    bienesSessionState.extraDocs.forEach((docItem, docId) => mergedMap.set(docId, docItem));
    bienesSessionState.liveDocs.forEach((docItem) => mergedMap.set(docItem.id, docItem));

    const reconciled = reconcileCollectionWithPending(
      'activos_bienes',
      Array.from(mergedMap.values()),
      getLocalData(LOCAL_ACTIVOS_KEY, []),
      Boolean(snap.metadata?.fromCache)
    );
    const sorted = sortBienesByRecent(filterBienesByUserScope(reconciled, currentUser));
    saveLocalData(LOCAL_ACTIVOS_KEY, sorted, 'erp_activos_bienes_changed');

    return sorted;
  },

  async findAssetByCodeOnDemand(rawCode, currentUser = null) {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean) return null;

    const currentLocal = this.getLocalBienes(currentUser);
    const localHit = findAssetByScannedCode(clean, currentLocal);
    if (localHit) return localHit;

    if (!isFirebaseConfigured || !currentUser || !bienesSessionState.hasMoreRemote) {
      return null;
    }

    const tagMatch = clean.match(/^(ACT-[A-Z0-9]+)(?:-U(\d+))?(?:-C(\d+))?$/);
    if (tagMatch) {
      const baseCode = tagMatch[1];
      try {
        const qByCode = query(
          collection(db, 'activos_bienes'),
          where('codigoInventario', '==', baseCode),
          limit(1)
        );
        const snap = await getDocs(qByCode);
        if (!snap.empty) {
          snap.docs.forEach((d) => {
            bienesSessionState.extraDocs.set(d.id, { id: d.id, ...d.data() });
          });
          const mergedMap = new Map();
          currentLocal.forEach(item => mergedMap.set(item.id, item));
          bienesSessionState.extraDocs.forEach((docItem, docId) => mergedMap.set(docId, docItem));
          const sorted = sortBienesByRecent(filterBienesByUserScope(Array.from(mergedMap.values()), currentUser));
          saveLocalData(LOCAL_ACTIVOS_KEY, sorted, 'erp_activos_bienes_changed');
          return findAssetByScannedCode(clean, sorted);
        }
      } catch (err) {
        console.warn('Error buscando activo por código en Firestore:', err);
      }
    }

    // Respaldo: si el código escaneado es un número de serie en registros aún no paginados
    try {
      const all = await this.loadAllRemainingBienes(currentUser);
      return findAssetByScannedCode(clean, all);
    } catch {
      return null;
    }
  },

  async createBien(payload, currentUser) {
    if (!currentUser || !canUserAccessActivos(currentUser)) {
      throw new Error('No tienes permisos para registrar bienes en Inventario de Activos.');
    }

    const isAdmin = isAssetAdmin(currentUser);
    const targetSede = isAdmin ? (payload.sede || currentUser.sede || '') : (currentUser.sede || '');
    const targetSedeId = isAdmin ? (payload.sedeId || '') : (currentUser.sedeId || '');
    const targetArea = (payload.area !== undefined ? String(payload.area || '') : (currentUser.area || '')).trim();
    const targetAreaId = payload.areaId !== undefined
      ? (payload.areaId || '')
      : (payload.area !== undefined ? '' : (currentUser.areaId || ''));

    if (!targetSede) {
      throw new Error('Debes seleccionar la sede donde se ubica el bien.');
    }
    if (!payload.nombre || !payload.nombre.trim()) {
      throw new Error('El nombre o descripción del bien es obligatorio.');
    }
    if (!payload.isReplacement && (!payload.etiquetaId || !payload.etiquetaNombre || payload.etiquetaNombre === 'Sin etiqueta')) {
      throw new Error('Debes escoger una etiqueta o categoría para el bien.');
    }

    const id = payload.id || generateId('act');
    const codigoInventario = (payload.codigoInventario || generateAssetCode()).trim().toUpperCase();
    const nowIso = new Date().toISOString();
    const cantidad = Math.max(1, Number(payload.cantidadInicial || payload.cantidad || 1));

    const tipoRegistro = payload.tipoRegistro === 'grupo' ? 'grupo' : 'individual';
    const fallbackCondicion = CONDICIONES_USO.includes(payload.condicionUso) ? payload.condicionUso : 'Instalado';
    const { componentes, unidadesDetalle } = tipoRegistro === 'grupo'
      ? buildGroupComponentsAndUnits({
          codigoInventario,
          cantidad,
          rawComponentes: payload.componentes,
          rawUnidadesDetalle: payload.unidadesDetalle,
          fallbackCondicion
        })
      : { componentes: [], unidadesDetalle: [] };

    if (tipoRegistro === 'grupo' && componentes.length === 0) {
      throw new Error('Un grupo o paquete debe incluir al menos un componente.');
    }

    const item = {
      id,
      codigoInventario,
      tipoRegistro,
      nombre: payload.nombre.trim(),
      etiquetaId: payload.etiquetaId || '',
      etiquetaNombre: (payload.etiquetaNombre || 'Sin etiqueta').trim(),
      sede: targetSede,
      sedeId: targetSedeId,
      area: targetArea,
      areaId: targetAreaId,
      subarea: (payload.subarea || '').trim(),
      subareaId: payload.subareaId || '',
      cantidadInicial: cantidad,
      cantidadActiva: cantidad,
      cantidadBaja: 0,
      estado: ESTADOS_BIEN.includes(payload.estado) ? payload.estado : 'En buen estado',
      condicionUso: fallbackCondicion,
      marca: (payload.marca || '').trim(),
      modelo: (payload.modelo || '').trim(),
      numeroSerie: (payload.numeroSerie || '').trim(),
      observaciones: (payload.observaciones || '').trim(),
      componentes,
      unidadesDetalle,
      bajas: Array.isArray(payload.bajas) ? payload.bajas : [],
      reemplazoDeId: payload.reemplazoDeId || '',
      reemplazoDeCodigo: payload.reemplazoDeCodigo || '',
      createdBy: currentUser.username || '',
      createdByNombre: currentUser.nombre || currentUser.username || '',
      createdAt: nowIso,
      updatedAt: nowIso,
      fechaBaja: null
    };

    const existingLocal = getLocalData(LOCAL_ACTIVOS_KEY, []);
    const updatedLocal = sortBienesByRecent([item, ...existingLocal.filter(b => b.id !== id)]);
    saveLocalData(LOCAL_ACTIVOS_KEY, updatedLocal, 'erp_activos_bienes_changed');

    enqueueAssetWrite('activos_bienes', id, item);

    return item;
  },

  async updateBien(id, payload, currentUser) {
    if (!id) throw new Error('ID de bien requerido.');
    const existingList = getLocalData(LOCAL_ACTIVOS_KEY, []);
    const existing = existingList.find(b => b.id === id);
    if (!existing) throw new Error('El bien no fue encontrado.');

    if (!canUserManageAsset(existing, currentUser)) {
      throw new Error('Solo el Administrador o quien registró este bien puede editarlo.');
    }

    const isAdmin = isAssetAdmin(currentUser);
    const targetSede = isAdmin ? (payload.sede || existing.sede) : existing.sede;
    const targetSedeId = isAdmin ? (payload.sedeId !== undefined ? payload.sedeId : existing.sedeId) : existing.sedeId;

    if (payload.nombre !== undefined && !String(payload.nombre).trim()) {
      throw new Error('El nombre o descripción del bien es obligatorio.');
    }
    if (payload.etiquetaId !== undefined && (!payload.etiquetaId || payload.etiquetaNombre === 'Sin etiqueta')) {
      throw new Error('Debes escoger una etiqueta o categoría para el bien.');
    }

    const tipoRegistro = payload.tipoRegistro === 'grupo' ? 'grupo' : 'individual';
    const nextCantidadInicial = payload.cantidadInicial !== undefined
      ? Math.max(existing.cantidadBaja || 0, Number(payload.cantidadInicial || 1))
      : existing.cantidadInicial;
    const nextCantidadActiva = Math.max(0, nextCantidadInicial - (existing.cantidadBaja || 0));

    const nextCondicionUso = CONDICIONES_USO.includes(payload.condicionUso)
      ? payload.condicionUso
      : (existing.condicionUso || 'Instalado');

    const { componentes, unidadesDetalle } = tipoRegistro === 'grupo'
      ? buildGroupComponentsAndUnits({
          codigoInventario: existing.codigoInventario,
          cantidad: nextCantidadInicial,
          rawComponentes: payload.componentes,
          rawUnidadesDetalle: payload.unidadesDetalle !== undefined ? payload.unidadesDetalle : existing.unidadesDetalle,
          fallbackCondicion: nextCondicionUso
        })
      : { componentes: [], unidadesDetalle: [] };

    if (tipoRegistro === 'grupo' && componentes.length === 0) {
      throw new Error('Un grupo o paquete debe incluir al menos un componente.');
    }

    const updatedItem = {
      ...existing,
      tipoRegistro,
      nombre: (payload.nombre || existing.nombre).trim(),
      etiquetaId: payload.etiquetaId !== undefined ? payload.etiquetaId : existing.etiquetaId,
      etiquetaNombre: (payload.etiquetaNombre || existing.etiquetaNombre || 'Sin etiqueta').trim(),
      sede: targetSede,
      sedeId: targetSedeId,
      area: payload.area !== undefined ? payload.area.trim() : existing.area,
      areaId: payload.areaId !== undefined ? payload.areaId : existing.areaId,
      subarea: payload.subarea !== undefined ? payload.subarea.trim() : existing.subarea,
      subareaId: payload.subareaId !== undefined ? payload.subareaId : existing.subareaId,
      cantidadInicial: nextCantidadInicial,
      cantidadActiva: nextCantidadActiva,
      estado: nextCantidadActiva === 0 ? 'Dado de baja' : (ESTADOS_BIEN.includes(payload.estado) ? payload.estado : existing.estado),
      condicionUso: nextCondicionUso,
      marca: payload.marca !== undefined ? payload.marca.trim() : existing.marca,
      modelo: payload.modelo !== undefined ? payload.modelo.trim() : existing.modelo,
      numeroSerie: payload.numeroSerie !== undefined ? payload.numeroSerie.trim() : existing.numeroSerie,
      observaciones: payload.observaciones !== undefined ? payload.observaciones.trim() : existing.observaciones,
      componentes,
      unidadesDetalle,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.username || ''
    };

    if (bienesSessionState.extraDocs.has(id)) {
      bienesSessionState.extraDocs.set(id, updatedItem);
    }

    const nextLocal = existingList.map(b => (b.id === id ? updatedItem : b));
    saveLocalData(LOCAL_ACTIVOS_KEY, nextLocal, 'erp_activos_bienes_changed');

    enqueueAssetWrite('activos_bienes', id, updatedItem);

    return updatedItem;
  },

  /**
   * Registra una baja parcial, total o reemplazo sin eliminar nunca el bien del historial.
   * tipoBaja: 'solo_baja' | 'baja_y_reemplazo' | 'solo_reemplazo'
   */
  async registrarBajaBien(assetId, bajaPayload, currentUser) {
    if (!assetId) throw new Error('ID de bien requerido.');
    const list = getLocalData(LOCAL_ACTIVOS_KEY, []);
    const existing = list.find(b => b.id === assetId);
    if (!existing) throw new Error('El bien no fue encontrado.');

    if (!canUserManageAsset(existing, currentUser)) {
      throw new Error('Solo el Administrador o quien registró este bien puede darlo de baja.');
    }

    const motivo = String(bajaPayload?.motivo || '').trim();
    if (!motivo) {
      throw new Error('El motivo de la baja o reemplazo es obligatorio.');
    }

    const tipoBaja = ['solo_baja', 'baja_y_reemplazo', 'solo_reemplazo'].includes(bajaPayload?.tipoBaja)
      ? bajaPayload.tipoBaja
      : 'solo_baja';

    const scopeTipo = bajaPayload?.scopeTipo === 'componente' ? 'componente' : 'bien';
    const nowIso = new Date().toISOString();
    const maxActivos = Math.max(0, Number(existing.cantidadActiva ?? existing.cantidadInicial ?? 0));

    let cantidadAfectada = Math.max(1, Number(bajaPayload?.cantidadAfectada || 1));
    if (scopeTipo === 'bien' && tipoBaja !== 'solo_reemplazo') {
      if (maxActivos <= 0) {
        throw new Error('Este bien ya fue dado de baja en su totalidad.');
      }
      cantidadAfectada = Math.min(maxActivos, cantidadAfectada);
    }

    const bajaEntry = {
      id: generateId('baja'),
      fechaBaja: nowIso,
      tipoBaja,
      scopeTipo,
      motivo,
      cantidadAfectada,
      juegoNumero: bajaPayload?.juegoNumero ? Number(bajaPayload.juegoNumero) : null,
      componenteId: bajaPayload?.componenteId || '',
      componenteNombre: bajaPayload?.componenteNombre || '',
      reemplazoMarca: String(bajaPayload?.reemplazoMarca || '').trim(),
      reemplazoModelo: String(bajaPayload?.reemplazoModelo || '').trim(),
      reemplazoSerie: String(bajaPayload?.reemplazoSerie || '').trim(),
      reemplazoObservaciones: String(bajaPayload?.reemplazoObservaciones || '').trim(),
      reemplazoCondicion: CONDICIONES_USO.includes(bajaPayload?.reemplazoCondicion) ? bajaPayload.reemplazoCondicion : 'Nuevo',
      usuarioBaja: currentUser?.username || '',
      usuarioBajaNombre: currentUser?.nombre || currentUser?.username || ''
    };

    let nextCantidadActiva = maxActivos;
    let nextCantidadBaja = Number(existing.cantidadBaja || 0);
    let nextEstado = existing.estado || 'En buen estado';
    let nextFechaBaja = existing.fechaBaja || null;
    let nextComponentes = Array.isArray(existing.componentes) ? [...existing.componentes] : [];
    let nextUnidadesDetalle = Array.isArray(existing.unidadesDetalle) ? existing.unidadesDetalle.map(u => ({
      ...u,
      componentes: Array.isArray(u.componentes) ? [...u.componentes] : []
    })) : [];
    let nextBrand = existing.marca;
    let nextModel = existing.modelo;
    let nextSerie = existing.numeroSerie;
    let nextObs = existing.observaciones;
    let nextCond = existing.condicionUso;

    if (scopeTipo === 'bien') {
      if (tipoBaja === 'solo_baja' || tipoBaja === 'baja_y_reemplazo') {
        nextCantidadActiva = Math.max(0, maxActivos - cantidadAfectada);
        nextCantidadBaja += cantidadAfectada;
        if (nextCantidadActiva === 0) {
          nextEstado = 'Dado de baja';
          nextFechaBaja = nowIso;
        }
      } else if (tipoBaja === 'solo_reemplazo') {
        if (bajaEntry.reemplazoMarca) nextBrand = bajaEntry.reemplazoMarca;
        if (bajaEntry.reemplazoModelo) nextModel = bajaEntry.reemplazoModelo;
        if (bajaEntry.reemplazoSerie) nextSerie = bajaEntry.reemplazoSerie;
        if (bajaEntry.reemplazoObservaciones) nextObs = bajaEntry.reemplazoObservaciones;
        if (bajaPayload?.reemplazoCondicion) nextCond = bajaEntry.reemplazoCondicion;
      }
    } else if (scopeTipo === 'componente' && bajaPayload?.componenteId) {
      const targetJuego = bajaEntry.juegoNumero ? Number(bajaEntry.juegoNumero) : null;
      const applyComponentUpdate = (comp) => {
        if (comp.id !== bajaPayload.componenteId) return comp;
        if (tipoBaja === 'solo_reemplazo' || tipoBaja === 'baja_y_reemplazo') {
          return {
            ...comp,
            marca: bajaEntry.reemplazoMarca || comp.marca || '',
            modelo: bajaEntry.reemplazoModelo || comp.modelo || '',
            numeroSerie: bajaEntry.reemplazoSerie || comp.numeroSerie || '',
            observaciones: bajaEntry.reemplazoObservaciones || comp.observaciones || '',
            condicionUso: bajaEntry.reemplazoCondicion || comp.condicionUso || 'Nuevo',
            estado: 'En buen estado',
            fechaBaja: null
          };
        }
        return {
          ...comp,
          estado: 'Dado de baja',
          fechaBaja: nowIso,
          bajasRegistradas: (comp.bajasRegistradas || 0) + cantidadAfectada
        };
      };

      if (nextUnidadesDetalle.length === 0 && targetJuego && existing.tipoRegistro === 'grupo' && nextComponentes.length > 0) {
        const totalUnits = Math.max(1, Number(existing.cantidadInicial || 1));
        for (let u = 1; u <= totalUnits; u++) {
          nextUnidadesDetalle.push({
            numero: u,
            componentes: nextComponentes.map((c, cIdx) => ({
              ...c,
              codigoComponente: `${existing.codigoInventario}-U${u}-C${cIdx + 1}`
            }))
          });
        }
      }

      if (!targetJuego || targetJuego === 1) {
        nextComponentes = nextComponentes.map(applyComponentUpdate);
      }

      if (nextUnidadesDetalle.length > 0) {
        nextUnidadesDetalle = nextUnidadesDetalle.map((u, idx) => {
          const unitNum = Number(u?.numero || (idx + 1));
          if (!targetJuego || unitNum === targetJuego) {
            return {
              ...u,
              numero: unitNum,
              componentes: (u.componentes || []).map(applyComponentUpdate)
            };
          }
          return u;
        });
      }
    }

    let createdReplacement = null;
    if (tipoBaja === 'baja_y_reemplazo' && scopeTipo === 'bien') {
      const unitSourceComps = existing.tipoRegistro === 'grupo'
        ? (existing.unidadesDetalle?.length > 0
            ? existing.componentes.map(c => ({ ...c, marca: '', modelo: '', numeroSerie: '', observaciones: '' }))
            : existing.componentes)
        : [];
      const replacementPayload = {
        isReplacement: true,
        tipoRegistro: existing.tipoRegistro || 'individual',
        nombre: String(bajaPayload?.reemplazoNombre || existing.nombre).trim(),
        etiquetaId: existing.etiquetaId,
        etiquetaNombre: existing.etiquetaNombre,
        sede: existing.sede,
        sedeId: existing.sedeId,
        area: existing.area,
        areaId: existing.areaId,
        subarea: existing.subarea,
        subareaId: existing.subareaId,
        cantidadInicial: cantidadAfectada,
        estado: 'En buen estado',
        condicionUso: bajaEntry.reemplazoCondicion,
        marca: bajaEntry.reemplazoMarca || existing.marca || '',
        modelo: bajaEntry.reemplazoModelo || existing.modelo || '',
        numeroSerie: bajaEntry.reemplazoSerie || '',
        observaciones: bajaEntry.reemplazoObservaciones || `Reemplazo de ${existing.codigoInventario}`,
        componentes: unitSourceComps,
        reemplazoDeId: existing.id,
        reemplazoDeCodigo: existing.codigoInventario
      };
      createdReplacement = await this.createBien(replacementPayload, currentUser);
      bajaEntry.reemplazoBienId = createdReplacement.id;
      bajaEntry.reemplazoBienCodigo = createdReplacement.codigoInventario;
    }

    const updatedAsset = {
      ...existing,
      cantidadActiva: nextCantidadActiva,
      cantidadBaja: nextCantidadBaja,
      estado: nextEstado,
      fechaBaja: nextFechaBaja,
      marca: nextBrand,
      modelo: nextModel,
      numeroSerie: nextSerie,
      observaciones: nextObs,
      condicionUso: nextCond,
      componentes: nextComponentes,
      unidadesDetalle: nextUnidadesDetalle,
      bajas: [bajaEntry, ...(Array.isArray(existing.bajas) ? existing.bajas : [])],
      updatedAt: nowIso,
      updatedBy: currentUser?.username || ''
    };

    if (bienesSessionState.extraDocs.has(assetId)) {
      bienesSessionState.extraDocs.set(assetId, updatedAsset);
    }

    const latestLocal = getLocalData(LOCAL_ACTIVOS_KEY, []);
    const nextLocal = latestLocal.map(b => (b.id === assetId ? updatedAsset : b));
    saveLocalData(LOCAL_ACTIVOS_KEY, nextLocal, 'erp_activos_bienes_changed');

    enqueueAssetWrite('activos_bienes', assetId, updatedAsset);

    return { updatedAsset, createdReplacement, bajaEntry };
  },

  // ---------------- ETIQUETAS (CATEGORÍAS) ----------------

  getLocalEtiquetas() {
    const raw = getLocalData(LOCAL_ETIQUETAS_KEY, []);
    return mergeTagsWithDefaults(raw);
  },

  subscribeEtiquetas(onUpdate) {
    onUpdate(this.getLocalEtiquetas());

    let unsubSnap = null;
    if (isFirebaseConfigured) {
      try {
        const q = query(collection(db, 'activos_etiquetas'));
        unsubSnap = onSnapshot(
          q,
          (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            const reconciled = reconcileCollectionWithPending(
              'activos_etiquetas',
              list,
              getLocalData(LOCAL_ETIQUETAS_KEY, []),
              Boolean(snap.metadata?.fromCache)
            );
            const merged = mergeTagsWithDefaults(reconciled);
            saveLocalData(LOCAL_ETIQUETAS_KEY, merged, 'erp_activos_etiquetas_changed');
            onUpdate(merged);
            if (!snap.metadata?.fromCache) {
              this.syncOfflineOperations({ force: false });
            }
          },
          (err) => {
            console.warn('Error suscribiendo a activos_etiquetas:', err);
            onUpdate(this.getLocalEtiquetas());
          }
        );
      } catch (err) {
        console.warn('Error iniciando snap de activos_etiquetas:', err);
      }
    }

    const handler = () => onUpdate(this.getLocalEtiquetas());
    if (typeof window !== 'undefined') {
      window.addEventListener('erp_activos_etiquetas_changed', handler);
    }

    return () => {
      if (typeof unsubSnap === 'function') {
        try { unsubSnap(); } catch (_) {}
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('erp_activos_etiquetas_changed', handler);
      }
    };
  },

  async createEtiqueta(nombre, currentUser) {
    const cleanNombre = (nombre || '').trim();
    if (!cleanNombre) throw new Error('El nombre de la etiqueta es obligatorio.');

    const current = this.getLocalEtiquetas();
    if (current.some(t => normalizeAssetStr(t.nombre) === normalizeAssetStr(cleanNombre))) {
      throw new Error(`La etiqueta "${cleanNombre}" ya existe.`);
    }

    const slug = normalizeAssetStr(cleanNombre).replace(/[^a-z0-9]+/g, '-');
    const id = `etiq-${slug || Date.now()}-${Math.random().toString(36).substring(2, 5)}`;

    const nowIso = new Date().toISOString();
    const newTag = {
      id,
      nombre: cleanNombre,
      createdBy: currentUser?.username || '',
      createdByNombre: currentUser?.nombre || currentUser?.username || '',
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const updated = mergeTagsWithDefaults([...current, newTag]);
    saveLocalData(LOCAL_ETIQUETAS_KEY, updated, 'erp_activos_etiquetas_changed');

    enqueueAssetWrite('activos_etiquetas', id, newTag);
    return newTag;
  },

  async updateEtiqueta(id, nombre, currentUser) {
    if (!id) throw new Error('ID no válido.');
    const cleanNombre = (nombre || '').trim();
    if (!cleanNombre) throw new Error('El nombre de la etiqueta es obligatorio.');

    const current = this.getLocalEtiquetas();
    const existing = current.find(t => t.id === id);
    if (!existing) throw new Error('La etiqueta no fue encontrada.');

    if (!canUserManageTag(existing, currentUser)) {
      throw new Error('Solo quien creó esta etiqueta o un Administrador puede modificarla.');
    }

    if (current.some(t => t.id !== id && normalizeAssetStr(t.nombre) === normalizeAssetStr(cleanNombre))) {
      throw new Error(`Ya existe otra etiqueta con el nombre "${cleanNombre}".`);
    }

    const updatedTag = {
      ...existing,
      nombre: cleanNombre,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.username || ''
    };

    const updatedList = mergeTagsWithDefaults(current.map(t => (t.id === id ? updatedTag : t)));
    saveLocalData(LOCAL_ETIQUETAS_KEY, updatedList, 'erp_activos_etiquetas_changed');
    enqueueAssetWrite('activos_etiquetas', id, updatedTag);

    if (existing.nombre !== cleanNombre) {
      const bienes = getLocalData(LOCAL_ACTIVOS_KEY, []);
      const affected = bienes.filter(b => b.etiquetaId === id || b.etiquetaNombre === existing.nombre);
      if (affected.length > 0) {
        const nextAll = bienes.map(item => (
          item.etiquetaId === id || item.etiquetaNombre === existing.nombre
            ? { ...item, etiquetaId: id, etiquetaNombre: cleanNombre, updatedAt: new Date().toISOString() }
            : item
        ));
        saveLocalData(LOCAL_ACTIVOS_KEY, nextAll, 'erp_activos_bienes_changed');
        affected.forEach(b => {
          const nextBien = nextAll.find(x => x.id === b.id);
          if (nextBien) {
            enqueueAssetWrite('activos_bienes', b.id, nextBien);
          }
        });
      }
    }

    return updatedTag;
  },

  async deleteEtiqueta(id, currentUser) {
    if (!id) return;
    const current = this.getLocalEtiquetas();
    const existing = current.find(t => t.id === id);
    if (!existing) return;

    if (!canUserManageTag(existing, currentUser)) {
      throw new Error('Solo quien creó esta etiqueta o un Administrador puede eliminarla.');
    }

    const updated = current.filter(t => t.id !== id);
    saveLocalData(LOCAL_ETIQUETAS_KEY, updated, 'erp_activos_etiquetas_changed');
    enqueueAssetDelete('activos_etiquetas', id);
  },

  // ---------------- SUB-ÁREAS OPCIONALES DEL MÓDULO ----------------

  getLocalSubareas(currentUser = null) {
    const raw = getLocalData(LOCAL_SUBAREAS_KEY, []);
    const scoped = !currentUser || isAssetAdmin(currentUser)
      ? raw
      : raw.filter(s =>
          (currentUser.sedeId && s.sedeId && String(s.sedeId) === String(currentUser.sedeId)) ||
          normalizeAssetStr(s.sede) === normalizeAssetStr(currentUser.sede)
        );
    return [...scoped].sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
  },

  subscribeSubareas(onUpdate, currentUser = null) {
    onUpdate(this.getLocalSubareas(currentUser));

    let unsubSnap = null;
    if (isFirebaseConfigured && currentUser) {
      try {
        const isAdmin = isAssetAdmin(currentUser);
        const q = isAdmin || !currentUser.sede
          ? query(collection(db, 'activos_subareas'))
          : query(collection(db, 'activos_subareas'), where('sede', '==', currentUser.sede));

        unsubSnap = onSnapshot(
          q,
          (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            const reconciled = reconcileCollectionWithPending(
              'activos_subareas',
              list,
              getLocalData(LOCAL_SUBAREAS_KEY, []),
              Boolean(snap.metadata?.fromCache)
            );
            saveLocalData(LOCAL_SUBAREAS_KEY, reconciled, 'erp_activos_subareas_changed');
            onUpdate(this.getLocalSubareas(currentUser));
            if (!snap.metadata?.fromCache) {
              this.syncOfflineOperations({ force: false });
            }
          },
          (err) => {
            console.warn('Error suscribiendo a activos_subareas:', err);
            onUpdate(this.getLocalSubareas(currentUser));
          }
        );
      } catch (err) {
        console.warn('Error iniciando snap de activos_subareas:', err);
      }
    }

    const handler = () => onUpdate(this.getLocalSubareas(currentUser));
    if (typeof window !== 'undefined') {
      window.addEventListener('erp_activos_subareas_changed', handler);
    }

    return () => {
      if (typeof unsubSnap === 'function') {
        try { unsubSnap(); } catch (_) {}
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('erp_activos_subareas_changed', handler);
      }
    };
  },

  async createSubarea({ nombre, sede, sedeId = '', area = '', areaId = '' }, currentUser) {
    const cleanNombre = (nombre || '').trim();
    if (!cleanNombre) throw new Error('El nombre de la sub-área es obligatorio.');
    const isAdmin = isAssetAdmin(currentUser);
    const targetSede = isAdmin ? (sede || currentUser?.sede || '') : (currentUser?.sede || '');
    const targetSedeId = isAdmin ? (sedeId || '') : (currentUser?.sedeId || '');
    const targetArea = (area !== undefined ? String(area || '') : (currentUser?.area || '')).trim();
    const targetAreaId = areaId !== undefined
      ? (areaId || '')
      : (area !== undefined ? '' : (currentUser?.areaId || ''));

    if (!targetSede) throw new Error('Debes indicar la sede para la sub-área.');

    const current = getLocalData(LOCAL_SUBAREAS_KEY, []);
    const duplicate = current.find(s =>
      normalizeAssetStr(s.sede) === normalizeAssetStr(targetSede) &&
      normalizeAssetStr(s.area) === normalizeAssetStr(targetArea) &&
      normalizeAssetStr(s.nombre) === normalizeAssetStr(cleanNombre)
    );
    if (duplicate) {
      throw new Error(`La sub-área "${cleanNombre}" ya existe en esa ubicación.`);
    }

    const id = generateId('sub');
    const nowIso = new Date().toISOString();
    const item = {
      id,
      nombre: cleanNombre,
      sede: targetSede,
      sedeId: targetSedeId,
      area: targetArea,
      areaId: targetAreaId,
      createdBy: currentUser?.username || '',
      createdByNombre: currentUser?.nombre || currentUser?.username || '',
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const updated = [...current, item];
    saveLocalData(LOCAL_SUBAREAS_KEY, updated, 'erp_activos_subareas_changed');

    enqueueAssetWrite('activos_subareas', id, item);
    return item;
  },

  async updateSubarea(id, { nombre, sede, sedeId = '', area = '', areaId = '' }, currentUser) {
    if (!id) throw new Error('ID de sub-área requerido.');
    if (!isAssetAdmin(currentUser)) {
      throw new Error('Solo el Administrador puede editar sub-áreas.');
    }

    const current = getLocalData(LOCAL_SUBAREAS_KEY, []);
    const existing = current.find(s => s.id === id);
    if (!existing) {
      throw new Error('La sub-área no fue encontrada.');
    }

    const cleanNombre = (nombre !== undefined ? String(nombre) : (existing.nombre || '')).trim();
    if (!cleanNombre) {
      throw new Error('El nombre de la sub-área es obligatorio.');
    }

    const targetSede = (sede !== undefined ? String(sede) : (existing.sede || '')).trim();
    if (!targetSede) {
      throw new Error('Debes seleccionar una sede para la sub-área.');
    }
    const targetSedeId = sedeId !== undefined ? (sedeId || '') : (existing.sedeId || '');
    const targetArea = (area !== undefined ? String(area || '') : (existing.area || '')).trim();
    const targetAreaId = areaId !== undefined ? (areaId || '') : (existing.areaId || '');

    const duplicate = current.find(s =>
      s.id !== id &&
      normalizeAssetStr(s.sede) === normalizeAssetStr(targetSede) &&
      normalizeAssetStr(s.area) === normalizeAssetStr(targetArea) &&
      normalizeAssetStr(s.nombre) === normalizeAssetStr(cleanNombre)
    );
    if (duplicate) {
      throw new Error(`Ya existe una sub-área llamada "${cleanNombre}" en esa sede y área.`);
    }

    const updatedItem = {
      ...existing,
      nombre: cleanNombre,
      sede: targetSede,
      sedeId: targetSedeId,
      area: targetArea,
      areaId: targetAreaId,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.username || ''
    };

    const updated = current.map(s => (s.id === id ? updatedItem : s));
    saveLocalData(LOCAL_SUBAREAS_KEY, updated, 'erp_activos_subareas_changed');

    enqueueAssetWrite('activos_subareas', id, updatedItem);
    return updatedItem;
  },

  async deleteSubarea(id, currentUser) {
    if (!id) return;
    const current = getLocalData(LOCAL_SUBAREAS_KEY, []);
    const existing = current.find(s => s.id === id);
    if (!existing) return;

    if (!canUserManageSubarea(existing, currentUser)) {
      throw new Error('Solo quien creó esta sub-área o un Administrador puede eliminarla.');
    }

    const updated = current.filter(s => s.id !== id);
    saveLocalData(LOCAL_SUBAREAS_KEY, updated, 'erp_activos_subareas_changed');
    enqueueAssetDelete('activos_subareas', id);
  },

  // ---------------- PLANTILLAS DE COMPONENTES ----------------

  getLocalPlantillas() {
    const raw = getLocalData(LOCAL_PLANTILLAS_KEY, []);
    return mergePlantillasWithDefaults(raw);
  },

  subscribePlantillas(onUpdate) {
    onUpdate(this.getLocalPlantillas());

    let unsubSnap = null;
    if (isFirebaseConfigured) {
      try {
        const q = query(collection(db, 'activos_plantillas'));
        unsubSnap = onSnapshot(
          q,
          (snap) => {
            const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            const reconciled = reconcileCollectionWithPending(
              'activos_plantillas',
              list,
              getLocalData(LOCAL_PLANTILLAS_KEY, []),
              Boolean(snap.metadata?.fromCache)
            );
            const rawMergedMap = new Map();
            DEFAULT_ASSET_PLANTILLAS.forEach(p => rawMergedMap.set(p.id, p));
            reconciled.forEach(p => { if (p && p.id) rawMergedMap.set(p.id, p); });
            const rawMerged = Array.from(rawMergedMap.values());
            saveLocalData(LOCAL_PLANTILLAS_KEY, rawMerged, 'erp_activos_plantillas_changed');
            onUpdate(mergePlantillasWithDefaults(rawMerged));
            if (!snap.metadata?.fromCache) {
              this.syncOfflineOperations({ force: false });
            }
          },
          (err) => {
            console.warn('Error suscribiendo a activos_plantillas:', err);
            onUpdate(this.getLocalPlantillas());
          }
        );
      } catch (err) {
        console.warn('Error iniciando snap de activos_plantillas:', err);
      }
    }

    const handler = () => onUpdate(this.getLocalPlantillas());
    if (typeof window !== 'undefined') {
      window.addEventListener('erp_activos_plantillas_changed', handler);
    }

    return () => {
      if (typeof unsubSnap === 'function') {
        try { unsubSnap(); } catch (_) {}
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('erp_activos_plantillas_changed', handler);
      }
    };
  },

  async createPlantilla(data, currentUser) {
    const cleanNombre = (data?.nombre || '').trim();
    if (!cleanNombre) throw new Error('El nombre de la plantilla es obligatorio.');

    const cleanComps = (Array.isArray(data?.componentes) ? data.componentes : [])
      .filter(c => String(c?.nombre || '').trim())
      .map((c, idx) => ({
        id: c.id || `tplc-${Date.now()}-${idx}`,
        nombre: String(c.nombre || '').trim(),
        marca: String(c.marca || '').trim(),
        modelo: String(c.modelo || '').trim(),
        numeroSerie: String(c.numeroSerie || '').trim(),
        observaciones: String(c.observaciones || '').trim()
      }));

    if (cleanComps.length === 0) {
      throw new Error('Agrega al menos una pieza válida a la plantilla.');
    }

    const currentVisible = this.getLocalPlantillas();
    if (currentVisible.some(p => normalizeAssetStr(p.nombre) === normalizeAssetStr(cleanNombre))) {
      throw new Error(`La plantilla "${cleanNombre}" ya existe.`);
    }

    const slug = normalizeAssetStr(cleanNombre).replace(/[^a-z0-9]+/g, '-');
    const id = `tpl-${slug || Date.now()}-${Math.random().toString(36).substring(2, 5)}`;

    const newTpl = {
      id,
      nombre: cleanNombre,
      componentes: cleanComps,
      deleted: false,
      createdBy: currentUser?.username || '',
      createdByNombre: currentUser?.nombre || currentUser?.username || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const raw = getLocalData(LOCAL_PLANTILLAS_KEY, []);
    const updatedRaw = [...raw.filter(p => p.id !== id), newTpl];
    saveLocalData(LOCAL_PLANTILLAS_KEY, updatedRaw, 'erp_activos_plantillas_changed');
    enqueueAssetWrite('activos_plantillas', id, newTpl);

    return newTpl;
  },

  async updatePlantilla(id, data, currentUser) {
    if (!id) throw new Error('ID de plantilla no válido.');
    const cleanNombre = (data?.nombre || '').trim();
    if (!cleanNombre) throw new Error('El nombre de la plantilla es obligatorio.');

    const cleanComps = (Array.isArray(data?.componentes) ? data.componentes : [])
      .filter(c => String(c?.nombre || '').trim())
      .map((c, idx) => ({
        id: c.id || `tplc-${Date.now()}-${idx}`,
        nombre: String(c.nombre || '').trim(),
        marca: String(c.marca || '').trim(),
        modelo: String(c.modelo || '').trim(),
        numeroSerie: String(c.numeroSerie || '').trim(),
        observaciones: String(c.observaciones || '').trim()
      }));

    if (cleanComps.length === 0) {
      throw new Error('Agrega al menos una pieza válida a la plantilla.');
    }

    const currentVisible = this.getLocalPlantillas();
    const existing = currentVisible.find(p => p.id === id);
    if (!existing) throw new Error('La plantilla no fue encontrada.');

    if (!canUserManagePlantilla(existing, currentUser)) {
      throw new Error('Solo quien creó esta plantilla o un Administrador puede modificarla.');
    }

    if (currentVisible.some(p => p.id !== id && normalizeAssetStr(p.nombre) === normalizeAssetStr(cleanNombre))) {
      throw new Error(`Ya existe otra plantilla con el nombre "${cleanNombre}".`);
    }

    const updatedTpl = {
      ...existing,
      nombre: cleanNombre,
      componentes: cleanComps,
      deleted: false,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.username || ''
    };

    const raw = getLocalData(LOCAL_PLANTILLAS_KEY, []);
    const updatedRaw = [...raw.filter(p => p.id !== id), updatedTpl];
    saveLocalData(LOCAL_PLANTILLAS_KEY, updatedRaw, 'erp_activos_plantillas_changed');
    enqueueAssetWrite('activos_plantillas', id, updatedTpl);

    return updatedTpl;
  },

  async deletePlantilla(id, currentUser) {
    if (!id) return;
    const currentVisible = this.getLocalPlantillas();
    const existing = currentVisible.find(p => p.id === id);
    if (!existing) return;

    if (!canUserManagePlantilla(existing, currentUser)) {
      throw new Error('Solo quien creó esta plantilla o un Administrador puede eliminarla.');
    }

    const raw = getLocalData(LOCAL_PLANTILLAS_KEY, []);
    if (existing.isDefault) {
      const tombstone = {
        ...existing,
        deleted: true,
        deletedAt: new Date().toISOString(),
        deletedBy: currentUser?.username || ''
      };
      const updatedRaw = [...raw.filter(p => p.id !== id), tombstone];
      saveLocalData(LOCAL_PLANTILLAS_KEY, updatedRaw, 'erp_activos_plantillas_changed');
      enqueueAssetWrite('activos_plantillas', id, tombstone);
    } else {
      const updatedRaw = raw.filter(p => p.id !== id);
      saveLocalData(LOCAL_PLANTILLAS_KEY, updatedRaw, 'erp_activos_plantillas_changed');
      enqueueAssetDelete('activos_plantillas', id);
    }
  },

  async syncOfflineOperations(options = {}) {
    if (!isFirebaseConfigured || !auth?.currentUser) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const pendingMap = loadPendingOpsMap();
    if (pendingMap.size === 0) {
      ensureAssetRetryLoop();
      return;
    }

    const force = Boolean(options?.force);
    pendingMap.forEach((entry) => {
      const payload = entry.op === 'set'
        ? (findLocalDocByKey(entry.collectionName, entry.docId) || entry.payload)
        : null;
      if (entry.op === 'set' && !payload) {
        clearPendingOp(entry.collectionName, entry.docId, Infinity);
        return;
      }
      executePendingOp(entry.collectionName, entry.docId, entry.op, payload, { force, ts: entry.ts });
    });
  },

  async refreshAll(currentUser = null) {
    if (!isFirebaseConfigured || !currentUser || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return {
        bienes: this.getLocalBienes(currentUser),
        etiquetas: this.getLocalEtiquetas(),
        subareas: this.getLocalSubareas(currentUser),
        plantillas: this.getLocalPlantillas()
      };
    }

    try {
      await this.syncOfflineOperations({ force: true });

      const isAdmin = isAssetAdmin(currentUser);
      const qBienes = isAdmin || !currentUser.sede
        ? query(collection(db, 'activos_bienes'))
        : query(collection(db, 'activos_bienes'), where('sede', '==', currentUser.sede));
      const qSub = isAdmin || !currentUser.sede
        ? query(collection(db, 'activos_subareas'))
        : query(collection(db, 'activos_subareas'), where('sede', '==', currentUser.sede));

      const [bienesSnap, etiqSnap, subSnap, plantillasSnap] = await Promise.all([
        getDocs(qBienes),
        getDocs(collection(db, 'activos_etiquetas')),
        getDocs(qSub),
        getDocs(collection(db, 'activos_plantillas'))
      ]);

      const bienes = sortBienesByRecent(filterBienesByUserScope(
        reconcileCollectionWithPending(
          'activos_bienes',
          bienesSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          getLocalData(LOCAL_ACTIVOS_KEY, []),
          Boolean(bienesSnap.metadata?.fromCache)
        ),
        currentUser
      ));
      const etiquetas = mergeTagsWithDefaults(
        reconcileCollectionWithPending(
          'activos_etiquetas',
          etiqSnap.docs.map(d => ({ id: d.id, ...d.data() })),
          getLocalData(LOCAL_ETIQUETAS_KEY, []),
          Boolean(etiqSnap.metadata?.fromCache)
        )
      );
      const subareas = reconcileCollectionWithPending(
        'activos_subareas',
        subSnap.docs.map(d => ({ id: d.id, ...d.data() })),
        getLocalData(LOCAL_SUBAREAS_KEY, []),
        Boolean(subSnap.metadata?.fromCache)
      );
      const reconciledPlantillas = reconcileCollectionWithPending(
        'activos_plantillas',
        plantillasSnap.docs.map(d => ({ id: d.id, ...d.data() })),
        getLocalData(LOCAL_PLANTILLAS_KEY, []),
        Boolean(plantillasSnap.metadata?.fromCache)
      );
      const rawPlantillasMap = new Map();
      DEFAULT_ASSET_PLANTILLAS.forEach(p => rawPlantillasMap.set(p.id, p));
      reconciledPlantillas.forEach(p => { if (p && p.id) rawPlantillasMap.set(p.id, p); });
      const rawPlantillas = Array.from(rawPlantillasMap.values());
      const plantillas = mergePlantillasWithDefaults(rawPlantillas);

      saveLocalData(LOCAL_ACTIVOS_KEY, bienes, 'erp_activos_bienes_changed');
      saveLocalData(LOCAL_ETIQUETAS_KEY, etiquetas, 'erp_activos_etiquetas_changed');
      saveLocalData(LOCAL_SUBAREAS_KEY, subareas, 'erp_activos_subareas_changed');
      saveLocalData(LOCAL_PLANTILLAS_KEY, rawPlantillas, 'erp_activos_plantillas_changed');

      return { bienes, etiquetas, subareas, plantillas };
    } catch (err) {
      console.warn('Error actualizando Inventario de Activos desde Firebase:', err);
    return {
        bienes: this.getLocalBienes(currentUser),
        etiquetas: this.getLocalEtiquetas(),
        subareas: this.getLocalSubareas(currentUser),
        plantillas: this.getLocalPlantillas()
      };
    }
  },

  getPendingSyncCount() {
    return loadPendingOpsMap().size;
  },

  subscribePendingSync(onUpdate) {
    if (typeof onUpdate !== 'function') return () => {};
    onUpdate(this.getPendingSyncCount());
    const handler = () => onUpdate(this.getPendingSyncCount());
    if (typeof window !== 'undefined') {
      window.addEventListener('erp_activos_pending_changed', handler);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('erp_activos_pending_changed', handler);
      }
    };
  }
};

if (typeof window !== 'undefined') {
  const triggerAssetSync = (force = false) => {
    activosService.syncOfflineOperations({ force });
  };
  window.addEventListener('online', () => triggerAssetSync(true));
  window.addEventListener('focus', () => triggerAssetSync(false));
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        triggerAssetSync(false);
      }
    });
  }
  if (isFirebaseConfigured && auth) {
    onAuthStateChanged(auth, (firebaseUser) => {
      if (firebaseUser && loadPendingOpsMap().size > 0) {
        triggerAssetSync(true);
      }
    });
  }
  ensureAssetRetryLoop();
}
