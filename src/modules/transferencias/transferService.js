/**
 * Servicio central de transferencias que gestiona creación, actualización de estados, discrepancias, alertas y sincronización con Firestore.
 */

import { db, auth, isFirebaseConfigured } from '../../config/firebase';
import {
  collection, doc, setDoc, getDoc, deleteDoc, onSnapshot, query, orderBy, getDocs, limit, where, writeBatch
} from 'firebase/firestore';
import { catalogService } from '../catalogo/catalogService';
import { soundSettingsService } from '../../shared/soundSettingsService';
import { userService } from '../usuarios/userService';

const LOCAL_STORAGE_KEY = 'erp_control_solicitudes';
const LEGACY_DRAFTS_STORAGE_KEY = 'erp_control_borradores';
const LEGACY_DELETED_DRAFTS_KEY = 'erp_deleted_borradores_ids';
const LEGACY_PENDING_DRAFTS_SYNC_KEY = 'erp_pending_sync_borradores';
const DRAFTS_STORAGE_KEY_PREFIX = 'erp_control_borradores_';
const DELETED_DRAFTS_KEY_PREFIX = 'erp_deleted_borradores_ids_';
const PENDING_DRAFTS_SYNC_KEY_PREFIX = 'erp_pending_sync_borradores_';
const DELETED_SOLICITUDES_STORAGE_KEY = 'erp_deleted_solicitudes_ids';
const PENDING_SYNC_STORAGE_KEY = 'erp_pending_sync_solicitudes';
const PENDING_DRAFT_CLEANUP_ON_SEND_KEY = 'erp_pending_draft_cleanup_on_send';

const activePendingSyncCallbacks = new Set();
const inFlightWrites = new Map();
const pendingDraftTimers = new Map();
const inFlightDraftWrites = new Map();
const lastSyncedDraftSigs = new Map();
const remoteBorradoresIds = new Set();
const migratedDraftOwners = new Set();
const pendingPocaTimers = new Map();
const remoteHasPendingMap = new Map();
const IN_FLIGHT_WRITE_TIMEOUT_MS = 120000;
const FIRST_DRAFT_CLOUD_DEBOUNCE_MS = 3000;
const DRAFT_CLOUD_INTERVAL_MS = 18000;
const POCA_CLOUD_DEBOUNCE_MS = 1200;
let cachedPendingSyncMap = null;
let cachedPendingDraftSyncMap = null;
let cachedDraftsList = null;
let cachedDraftOwnerKey = '';
let pendingSyncRetryTimer = null;

function normalizeDraftUserKey(rawUsername) {
  return String(rawUsername || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '_');
}

function getActiveDraftOwnerKey(explicitUsername = '') {
  if (explicitUsername) return normalizeDraftUserKey(explicitUsername);
  if (cachedActiveUser?.username) return normalizeDraftUserKey(cachedActiveUser.username);
  try {
    const raw = localStorage.getItem('erp_current_user');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.username) return normalizeDraftUserKey(parsed.username);
    }
  } catch (_) {}
  return '';
}

function getDraftOwnerKeyFromObj(draft) {
  if (!draft) return '';
  const rawOwner = isDirectDispatch(draft)
    ? (draft.usuarioDespacho || draft.usuarioSolicitante || '')
    : (draft.usuarioSolicitante || draft.usuarioDespacho || '');
  return normalizeDraftUserKey(rawOwner);
}

function syncDraftOwnerCacheScope(userKey) {
  if (userKey !== cachedDraftOwnerKey) {
    cachedDraftOwnerKey = userKey;
    cachedDraftsList = null;
    cachedPendingDraftSyncMap = null;
  }
}

function computePayloadSignature(sanitized) {
  try {
    return JSON.stringify(sanitized);
  } catch {
    return '';
  }
}

function computeDraftContentSignature(draft) {
  if (!draft) return '';
  try {
    const clean = cleanForFirestore({
      id: draft.id || '',
      folio: draft.folio || '',
      sucursalOrigen: draft.sucursalOrigen || '',
      sucursalDestino: draft.sucursalDestino || '',
      areaOrigen: draft.areaOrigen || '',
      areaDestino: draft.areaDestino || '',
      observaciones: draft.observaciones || '',
      observacionesDespacho: draft.observacionesDespacho || '',
      motivo: draft.motivo || '',
      notas: draft.notas || '',
      tipo: draft.tipo || '',
      sinSolicitud: Boolean(draft.sinSolicitud),
      esDespachoDirecto: Boolean(draft.esDespachoDirecto),
      items: draft.items || []
    });
    return JSON.stringify(clean);
  } catch {
    return '';
  }
}

function isOrderSyncedWithRemote(localItem, remoteItem) {
  if (!localItem || !remoteItem) return false;
  if (String(localItem.estado || '') !== String(remoteItem.estado || '')) return false;
  if ((localItem.folio || '') !== (remoteItem.folio || '')) return false;
  if ((localItem.observaciones || '') !== (remoteItem.observaciones || '')) return false;
  if ((localItem.observacionesDespacho || '') !== (remoteItem.observacionesDespacho || '')) return false;
  if ((localItem.observacionesRecepcion || '') !== (remoteItem.observacionesRecepcion || '')) return false;
  if ((localItem.sucursalDestino || '') !== (remoteItem.sucursalDestino || '')) return false;
  if ((localItem.areaDestino || '') !== (remoteItem.areaDestino || '')) return false;
  if (Boolean(localItem.despachada) !== Boolean(remoteItem.despachada)) return false;
  if (Boolean(localItem.recibida) !== Boolean(remoteItem.recibida)) return false;
  if (Boolean(localItem.enTransito) !== Boolean(remoteItem.enTransito)) return false;
  if ((localItem.recepcionProgreso?.updatedAt || '') !== (remoteItem.recepcionProgreso?.updatedAt || '')) return false;
  if ((localItem.reporteFaltantes?.length || 0) !== (remoteItem.reporteFaltantes?.length || 0)) return false;
  if (Boolean(localItem.resolucionFaltantes) !== Boolean(remoteItem.resolucionFaltantes)) return false;

  const lPoca = Array.isArray(localItem.pocaExistencia) ? localItem.pocaExistencia : [];
  const rPoca = Array.isArray(remoteItem.pocaExistencia) ? remoteItem.pocaExistencia : [];
  if (lPoca.length !== rPoca.length) return false;
  for (let i = 0; i < lPoca.length; i++) {
    if (String(lPoca[i]?.codigo || '') !== String(rPoca[i]?.codigo || '')) return false;
  }

  const lItems = Array.isArray(localItem.items) ? localItem.items : [];
  const rItems = Array.isArray(remoteItem.items) ? remoteItem.items : [];
  if (lItems.length !== rItems.length) return false;

  for (let i = 0; i < lItems.length; i++) {
    const l = lItems[i] || {};
    const r = rItems[i] || {};
    if (String(l.codigo || '') !== String(r.codigo || '')) return false;
    if (Number(l.cantidadSolicitada || 0) !== Number(r.cantidadSolicitada || 0)) return false;
    if (Number(l.cantidadDespachada || 0) !== Number(r.cantidadDespachada || 0)) return false;
    if (Number(l.cantidadRecibida || 0) !== Number(r.cantidadRecibida || 0)) return false;
    if (Boolean(l.atendido) !== Boolean(r.atendido)) return false;
    if (Boolean(l.despachado) !== Boolean(r.despachado)) return false;
    if (Boolean(l.recibido) !== Boolean(r.recibido)) return false;
    if ((l.motivoAjusteDespacho || '') !== (r.motivoAjusteDespacho || '')) return false;
    if ((l.motivo || '') !== (r.motivo || '')) return false;
    if ((l.observacionRecepcion || '') !== (r.observacionRecepcion || '')) return false;
  }
  return true;
}

function isWriteInFlight(solicitudId, maxAgeMs = IN_FLIGHT_WRITE_TIMEOUT_MS, force = false) {
  if (!solicitudId) return false;
  const entry = inFlightWrites.get(solicitudId);
  if (!entry) return false;

  if (!entry.settled) {
    const staleMs = force ? Math.min(maxAgeMs, 4000) : maxAgeMs;
    if (Date.now() - (entry.startedAt || 0) > staleMs) {
      inFlightWrites.delete(solicitudId);
      return false;
    }
    return true;
  }

  if (entry.failed) {
    if (force) return false;
    return Date.now() < (entry.retryAt || 0);
  }

  return false;
}

function loadPendingSyncMap() {
  if (cachedPendingSyncMap instanceof Map) {
    return cachedPendingSyncMap;
  }
  const map = new Map();
  try {
    const raw = localStorage.getItem(PENDING_SYNC_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([id, ts]) => {
          const num = Number(ts);
          if (id && !isNaN(num) && num > 0) {
            map.set(id, num);
          }
        });
      }
    }
  } catch (_) {}
  cachedPendingSyncMap = map;
  return map;
}

function savePendingSyncMap(map) {
  cachedPendingSyncMap = map;
  try {
    const obj = {};
    map.forEach((ts, id) => {
      obj[id] = ts;
    });
    localStorage.setItem(PENDING_SYNC_STORAGE_KEY, JSON.stringify(obj));
  } catch (e) {
    console.warn('Error guardando cola de sincronización pendiente:', e);
  }
}

function getOperationalPendingSyncMap() {
  const pendingMap = loadPendingSyncMap();
  if (pendingMap.size === 0) return new Map();

  const deletedIds = getDeletedSolicitudesIds();
  const localList = getLocalSolicitudes();
  const localById = new Map((localList || []).map(s => [s.id, s]));
  const result = new Map();

  pendingMap.forEach((ts, id) => {
    if (deletedIds.has(id)) return;
    const sol = localById.get(id);
    if (sol && sol.estado && sol.estado !== 'borrador') {
      result.set(id, ts);
    }
  });
  return result;
}

function notifyPendingSyncListeners() {
  const snapshot = new Map(loadPendingSyncMap());
  const operational = getOperationalPendingSyncMap();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('erp_pending_sync_changed', {
      detail: {
        pendingIds: Array.from(operational.keys()),
        count: operational.size
      }
    }));
  }
  activePendingSyncCallbacks.forEach(cb => {
    try {
      cb(operational, snapshot);
    } catch (_) {}
  });
  ensurePendingSyncRetryLoop();
}

function markSolicitudPendingSync(id, timestamp = Date.now()) {
  if (!id) return;
  const map = loadPendingSyncMap();
  const prev = map.get(id) || 0;
  map.set(id, Math.max(prev, timestamp));
  savePendingSyncMap(map);
  notifyPendingSyncListeners();
}

function clearSolicitudPendingSync(id, writeTimestamp = Infinity) {
  if (!id) return;
  const map = loadPendingSyncMap();
  if (!map.has(id)) return;
  const recordedTs = map.get(id) || 0;
  if (recordedTs <= writeTimestamp) {
    map.delete(id);
    savePendingSyncMap(map);
    notifyPendingSyncListeners();
  }
}

function ensurePendingSyncRetryLoop() {
  if (typeof window === 'undefined' || !isFirebaseConfigured) return;
  const pendingMap = loadPendingSyncMap();
  if (pendingMap.size === 0) {
    if (pendingSyncRetryTimer) {
      clearInterval(pendingSyncRetryTimer);
      pendingSyncRetryTimer = null;
    }
    return;
  }
  if (!pendingSyncRetryTimer) {
    pendingSyncRetryTimer = setInterval(() => {
      const currentPending = loadPendingSyncMap();
      if (currentPending.size === 0) {
        clearInterval(pendingSyncRetryTimer);
        pendingSyncRetryTimer = null;
        return;
      }
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        transferService.syncOfflineOrders();
      }
    }, 30000);
  }
}

function getPendingDraftCleanupSet() {
  try {
    const raw = localStorage.getItem(PENDING_DRAFT_CLEANUP_ON_SEND_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function markPendingDraftCleanupOnSend(id) {
  if (!id) return;
  try {
    const set = getPendingDraftCleanupSet();
    set.add(id);
    localStorage.setItem(PENDING_DRAFT_CLEANUP_ON_SEND_KEY, JSON.stringify(Array.from(set)));
  } catch (_) {}
}

function clearPendingDraftCleanupOnSend(id) {
  if (!id) return;
  try {
    const set = getPendingDraftCleanupSet();
    if (set.delete(id)) {
      localStorage.setItem(PENDING_DRAFT_CLEANUP_ON_SEND_KEY, JSON.stringify(Array.from(set)));
    }
  } catch (_) {}
}

function getDeletedDraftsIds(explicitUsername = '') {
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return new Set();
  const key = `${DELETED_DRAFTS_KEY_PREFIX}${userKey}`;
  const merged = new Set();
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) arr.forEach(id => id && merged.add(id));
    }
    const legacyRaw = localStorage.getItem(LEGACY_DELETED_DRAFTS_KEY);
    if (legacyRaw) {
      const legacyArr = JSON.parse(legacyRaw);
      if (Array.isArray(legacyArr)) legacyArr.forEach(id => id && merged.add(id));
    }
  } catch {
    return merged;
  }
  return merged;
}

function markDraftAsDeleted(id, explicitUsername = '') {
  if (!id) return;
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  try {
    const set = getDeletedDraftsIds(userKey);
    set.add(id);
    localStorage.setItem(`${DELETED_DRAFTS_KEY_PREFIX}${userKey}`, JSON.stringify(Array.from(set).slice(-200)));
  } catch (_) {}
}

function unmarkDraftAsDeleted(id, explicitUsername = '') {
  if (!id) return;
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  try {
    const set = getDeletedDraftsIds(userKey);
    if (set.delete(id)) {
      localStorage.setItem(`${DELETED_DRAFTS_KEY_PREFIX}${userKey}`, JSON.stringify(Array.from(set)));
    }
  } catch (_) {}
}

function loadPendingDraftSyncMap(explicitUsername = '') {
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return new Map();
  syncDraftOwnerCacheScope(userKey);

  if (cachedPendingDraftSyncMap instanceof Map) {
    return cachedPendingDraftSyncMap;
  }
  const map = new Map();
  try {
    const raw = localStorage.getItem(`${PENDING_DRAFTS_SYNC_KEY_PREFIX}${userKey}`);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        Object.entries(obj).forEach(([id, ts]) => {
          if (id) map.set(id, Number(ts) || Date.now());
        });
      }
    }
  } catch (_) {}
  cachedPendingDraftSyncMap = map;
  return map;
}

function savePendingDraftSyncMap(map, explicitUsername = '') {
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  syncDraftOwnerCacheScope(userKey);
  cachedPendingDraftSyncMap = map;
  try {
    const obj = {};
    map.forEach((ts, id) => {
      obj[id] = ts;
    });
    localStorage.setItem(`${PENDING_DRAFTS_SYNC_KEY_PREFIX}${userKey}`, JSON.stringify(obj));
  } catch (_) {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('erp_pending_sync_changed', {
      detail: { draftChanged: true, userKey }
    }));
  }
}

function markDraftPendingSync(id, timestamp = Date.now(), explicitUsername = '') {
  if (!id) return;
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  const map = loadPendingDraftSyncMap(userKey);
  const prev = map.get(id) || 0;
  map.set(id, Math.max(prev, timestamp));
  savePendingDraftSyncMap(map, userKey);
}

function clearDraftPendingSync(id, writeTimestamp = Infinity, explicitUsername = '') {
  if (!id) return;
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  const map = loadPendingDraftSyncMap(userKey);
  if (!map.has(id)) return;
  const recordedTs = map.get(id) || 0;
  if (recordedTs <= writeTimestamp) {
    map.delete(id);
    savePendingDraftSyncMap(map, userKey);
  }
}

function cancelDraftFirestoreWrite(solicitudId) {
  if (!solicitudId) return;
  const timerId = pendingDraftTimers.get(solicitudId);
  if (timerId) {
    clearTimeout(timerId);
    pendingDraftTimers.delete(solicitudId);
  }
}

function cancelPocaFirestoreWrite(solicitudId) {
  if (!solicitudId) return;
  const timerId = pendingPocaTimers.get(solicitudId);
  if (timerId) {
    clearTimeout(timerId);
    pendingPocaTimers.delete(solicitudId);
  }
}

function schedulePocaFirestoreWrite(solicitudId) {
  if (!isFirebaseConfigured || !solicitudId) return;
  cancelPocaFirestoreWrite(solicitudId);
  const timerId = setTimeout(() => {
    pendingPocaTimers.delete(solicitudId);
    const localLatest = getLocalSolicitudes().find(s => s.id === solicitudId);
    if (localLatest) {
      queueFirestoreWrite(solicitudId, localLatest);
    }
  }, POCA_CLOUD_DEBOUNCE_MS);
  pendingPocaTimers.set(solicitudId, timerId);
}

function flushDraftToCloud(draftId, fallbackPayload = null, options = {}) {
  if (!isFirebaseConfigured || !draftId) return;
  const localDraft = getLocalDrafts().find(d => d.id === draftId) || fallbackPayload;
  const ownerKey = getDraftOwnerKeyFromObj(localDraft) || getActiveDraftOwnerKey();

  if (
    getDeletedDraftsIds(ownerKey).has(draftId) ||
    getPendingDraftCleanupSet().has(draftId) ||
    getDeletedSolicitudesIds().has(draftId)
  ) {
    clearDraftPendingSync(draftId, Infinity, ownerKey);
    return;
  }

  // Verificar que no exista ya como orden enviada/despachada en solicitudes
  const existingOrder = getLocalSolicitudes().find(s => s.id === draftId && s.estado && s.estado !== 'borrador');
  if (existingOrder) {
    clearDraftPendingSync(draftId, Infinity, ownerKey);
    return;
  }

  if (!localDraft || !Array.isArray(localDraft.items) || localDraft.items.length === 0) {
    clearDraftPendingSync(draftId, Infinity, ownerKey);
    return;
  }

  const contentSig = computeDraftContentSignature(localDraft);
  if (!options.force && lastSyncedDraftSigs.get(draftId) === contentSig) {
    clearDraftPendingSync(draftId, Number(localDraft.draftUpdatedAt || Date.now()), ownerKey);
    return;
  }

  if (!auth?.currentUser || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    markDraftPendingSync(draftId, Number(localDraft.draftUpdatedAt || Date.now()), ownerKey);
    return;
  }

  const inFlight = inFlightDraftWrites.get(draftId);
  if (!options.force && inFlight && !inFlight.settled && inFlight.sig === contentSig && Date.now() - inFlight.startedAt < IN_FLIGHT_WRITE_TIMEOUT_MS) {
    return;
  }

  const writeTs = Number(localDraft.draftUpdatedAt || Date.now());
  const sanitized = cleanForFirestore({
    ...localDraft,
    estado: 'borrador',
    draftUpdatedAt: writeTs
  });

  inFlightDraftWrites.set(draftId, { ts: writeTs, startedAt: Date.now(), settled: false, sig: contentSig });

  setDoc(doc(db, 'borradores_solicitudes', draftId), sanitized, { merge: true })
    .then(() => {
      const cur = inFlightDraftWrites.get(draftId);
      if (cur && cur.ts === writeTs) {
        inFlightDraftWrites.delete(draftId);
      }
      lastSyncedDraftSigs.set(draftId, contentSig);
      remoteBorradoresIds.add(draftId);
      clearDraftPendingSync(draftId, writeTs, ownerKey);
    })
    .catch((err) => {
      const cur = inFlightDraftWrites.get(draftId);
      if (cur && cur.ts === writeTs) {
        inFlightDraftWrites.set(draftId, { ...cur, settled: true, failed: true });
      }
      markDraftPendingSync(draftId, writeTs, ownerKey);
      console.warn('[Draft Sync] Borrador en cola local, se publicará al recuperar conexión:', draftId, err);
    });
}

function scheduleDraftFirestoreWrite(draftId, payload, options = {}) {
  if (!draftId || !payload) return;
  const updatedAt = Number(payload.draftUpdatedAt || Date.now());
  markDraftPendingSync(draftId, updatedAt);

  if (!isFirebaseConfigured) return;

  if (options.immediate) {
    cancelDraftFirestoreWrite(draftId);
    flushDraftToCloud(draftId, payload, options);
    return;
  }

  const isFirstCloudSync = !lastSyncedDraftSigs.has(draftId) && !remoteBorradoresIds.has(draftId);
  if (isFirstCloudSync) {
    // Primer respaldo rápido (~3s) al iniciar un borrador para que aparezca pronto en Despachar
    cancelDraftFirestoreWrite(draftId);
    const fastTimer = setTimeout(() => {
      pendingDraftTimers.delete(draftId);
      flushDraftToCloud(draftId, payload);
    }, FIRST_DRAFT_CLOUD_DEBOUNCE_MS);
    pendingDraftTimers.set(draftId, fastTimer);
    return;
  }

  // En ediciones continuas: respetar intervalo de 18s sin resetearlo si ya hay uno programado
  if (!pendingDraftTimers.has(draftId)) {
    const intervalTimer = setTimeout(() => {
      pendingDraftTimers.delete(draftId);
      flushDraftToCloud(draftId, payload);
    }, DRAFT_CLOUD_INTERVAL_MS);
    pendingDraftTimers.set(draftId, intervalTimer);
  }
}

function queueFirestoreWrite(solicitudId, payload, options = {}) {
  if (!isFirebaseConfigured || !solicitudId || !payload) return;

  const deletedIds = getDeletedSolicitudesIds();
  if (deletedIds.has(solicitudId)) return;

  cancelDraftFirestoreWrite(solicitudId);
  cancelPocaFirestoreWrite(solicitudId);
  clearDraftPendingSync(solicitudId, Infinity);

  const shouldDeleteDraftInBatch = Boolean(options.deleteDraftInBatch || getPendingDraftCleanupSet().has(solicitudId));
  if (shouldDeleteDraftInBatch) {
    markPendingDraftCleanupOnSend(solicitudId);
  }

  if (!auth?.currentUser) {
    markSolicitudPendingSync(solicitudId, Date.now());
    return;
  }

  try {
    const sanitized = cleanForFirestore(payload);
    const sig = computePayloadSignature(sanitized);
    const prevEntry = inFlightWrites.get(solicitudId);

    if (prevEntry && !prevEntry.settled && prevEntry.sig === sig && Date.now() - (prevEntry.startedAt || 0) < IN_FLIGHT_WRITE_TIMEOUT_MS) {
      return;
    }

    if (!options.force && prevEntry && prevEntry.settled && prevEntry.failed && prevEntry.sig === sig && Date.now() < (prevEntry.retryAt || 0)) {
      return;
    }

    const writeTs = Date.now();
    const prevFailCount = (prevEntry && prevEntry.failed) ? (prevEntry.failCount || 0) : 0;
    markSolicitudPendingSync(solicitudId, writeTs);
    inFlightWrites.set(solicitudId, {
      ts: writeTs,
      startedAt: writeTs,
      settled: false,
      failed: false,
      failCount: prevFailCount,
      retryAt: 0,
      sig
    });

    let writePromise;
    if (shouldDeleteDraftInBatch) {
      const batch = writeBatch(db);
      batch.set(doc(db, 'solicitudes', solicitudId), sanitized, { merge: true });
      batch.delete(doc(db, 'borradores_solicitudes', solicitudId));
      writePromise = batch.commit();
    } else {
      writePromise = setDoc(doc(db, 'solicitudes', solicitudId), sanitized, { merge: true });
    }

    writePromise
      .then(() => {
        const current = inFlightWrites.get(solicitudId);
        if (current && current.ts === writeTs) {
          inFlightWrites.delete(solicitudId);
        }
        clearSolicitudPendingSync(solicitudId, writeTs);
        if (shouldDeleteDraftInBatch) {
          clearPendingDraftCleanupOnSend(solicitudId);
          remoteBorradoresIds.delete(solicitudId);
          lastSyncedDraftSigs.delete(solicitudId);
        }
      })
      .catch((err) => {
        const current = inFlightWrites.get(solicitudId);
        const isPermanentError =
          err?.code === 'invalid-argument' ||
          (err?.code === 'permission-denied' && Boolean(auth?.currentUser));
        if (isPermanentError) {
          if (current && current.ts === writeTs) {
            inFlightWrites.delete(solicitudId);
          }
          clearSolicitudPendingSync(solicitudId, Infinity);
          clearPendingDraftCleanupOnSend(solicitudId);
          console.error('[Firestore Queue] Error permanente descartado:', solicitudId, err.code);
        } else {
          const nextFailCount = (current?.failCount || 0) + 1;
          const backoffMs = Math.min(120000, 15000 * Math.pow(2, Math.min(3, nextFailCount - 1)));
          if (current && current.ts === writeTs) {
            inFlightWrites.set(solicitudId, {
              ...current,
              settled: true,
              failed: true,
              failCount: nextFailCount,
              retryAt: Date.now() + backoffMs
            });
          }
          console.warn('[Firestore Queue] Operación en cola, se sincronizará al recuperar conexión:', solicitudId, err);
        }
      });
  } catch (err) {
    inFlightWrites.delete(solicitudId);
    console.warn('[Firestore Queue] Error preparando escritura en cola:', solicitudId, err);
  }
}

function getDeletedSolicitudesIds() {
  try {
    const raw = localStorage.getItem(DELETED_SOLICITUDES_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function markSolicitudAsDeleted(id) {
  if (!id) return;
  try {
    const set = getDeletedSolicitudesIds();
    set.add(id);
    const arr = Array.from(set).slice(-200);
    localStorage.setItem(DELETED_SOLICITUDES_STORAGE_KEY, JSON.stringify(arr));
  } catch (e) {
    console.warn('Error guardando tombstone de solicitud:', e);
  }
}

function unmarkSolicitudAsDeleted(id) {
  if (!id) return;
  try {
    const set = getDeletedSolicitudesIds();
    if (set.has(id)) {
      set.delete(id);
      localStorage.setItem(DELETED_SOLICITUDES_STORAGE_KEY, JSON.stringify(Array.from(set)));
    }
  } catch (e) {}
}

const activeSolicitudesCallbacks = new Set();
let globalSolicitudesUnsub = null;
let isInitialSolicitudesLoad = true;
let cachedSolicitudesList = null;
let cachedActiveUser = null;
const knownDocStates = new Map();

let cachedUsersMap = new Map();
let usersSubscribed = false;
let usersSubUnsubFn = null;

function ensureUsersSubscription() {
  if (usersSubscribed) return;
  usersSubscribed = true;
  try {
    usersSubUnsubFn = userService.subscribeUsers((list) => {
      const map = new Map();
      (list || []).forEach(data => {
        if (!data) return;
        const username = (data.username || data.id || '').toLowerCase().trim();
        if (username) {
          map.set(username, {
            nombre: data.nombre || data.username || '',
            sede: data.sede || '',
            area: data.area || ''
          });
        }
      });
      cachedUsersMap = map;
    });
  } catch (_) {}
}

const TRANSFER_ACCESS_ROLES = new Set(['admin', 'solicitar', 'despachar', 'recibir']);

function hasTransferAccess(user) {
  if (!user) return false;
  const username = String(user.username || '').trim().toLowerCase();
  if (username === 'administrador') return true;
  const rawRoles = Array.isArray(user.roles) ? user.roles : (user.rol ? [user.rol] : []);
  return rawRoles.some(r => TRANSFER_ACCESS_ROLES.has(String(r || '').trim().toLowerCase()));
}

function hasPendingOfflineTransfers(user = null) {
  try {
    const pendingMap = loadPendingSyncMap();
    if (pendingMap.size > 0) {
      const deletedIds = getDeletedSolicitudesIds();
      for (const id of pendingMap.keys()) {
        if (!deletedIds.has(id)) return true;
      }
    }
    const userKey = getActiveDraftOwnerKey(user?.username || '');
    if (userKey) {
      const draftMap = loadPendingDraftSyncMap(userKey);
      if (draftMap.size > 0) {
        const deletedDrafts = getDeletedDraftsIds(userKey);
        for (const id of draftMap.keys()) {
          if (!deletedDrafts.has(id)) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

export function normalizeStr(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function formatOrderRequestedBy(transfer, externalUsersList = null) {
  if (!transfer) return '';

  ensureUsersSubscription();

  const isDirect = Boolean(transfer.esDespachoDirecto || transfer.sinSolicitud);

  let sede = '';
  if (isDirect) {
    sede = transfer.sucursalDespachadora || transfer.sucursalOrigen || transfer.sucursalDestino || 'Bodega';
  } else {
    sede = transfer.sucursalOrigen || transfer.sucursalReceptora || 'Sucursal';
  }

  const rawUser = (
    transfer.solicitanteNombre ||
    transfer.usuarioSolicitante ||
    (isDirect ? (transfer.usuarioDespacho || transfer.usuarioAtencion) : '') ||
    ''
  ).trim();

  let primerNombre = '';

  if (Array.isArray(externalUsersList) && externalUsersList.length > 0 && rawUser) {
    const found = externalUsersList.find(u =>
      (u.username && u.username.toLowerCase() === rawUser.toLowerCase()) ||
      (u.nombre && u.nombre.toLowerCase() === rawUser.toLowerCase()) ||
      (u.id && u.id.toLowerCase() === rawUser.toLowerCase())
    );
    if (found?.nombre) {
      const parts = found.nombre.trim().split(/\s+/);
      if (parts[0]) primerNombre = parts[0];
    }
  }

  if (!primerNombre && rawUser && cachedUsersMap.size > 0) {
    const found = cachedUsersMap.get(rawUser.toLowerCase());
    if (found?.nombre) {
      const parts = found.nombre.trim().split(/\s+/);
      if (parts[0]) primerNombre = parts[0];
    }
  }

  if (!primerNombre && rawUser) {
    const parts = rawUser.split(/\s+/);
    if (parts.length > 1) {
      primerNombre = parts[0];
    } else {
      primerNombre = rawUser.charAt(0).toUpperCase() + rawUser.slice(1);
    }
  }

  if (!primerNombre) {
    primerNombre = 'Personal';
  }

  return `Pedido por: ${sede} - ${primerNombre}`;
}

const STATUS_WEIGHT = {
  'borrador': 1,
  'enviada': 2,
  'en_despacho': 3,
  'completada': 4,
  'recibida_incompleta': 5,
  'faltantes_despachados': 6,
  'recibida': 7,
  'cerrada_con_faltantes': 8
};

export function resolveSafeRequestedQty(value, fallback = 1, allowZero = false) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (allowZero && parsed === 0) return 0;
  return parsed > 0 ? parsed : fallback;
}

function normalizeItemsOnDispatchStart(order, itemsList) {
  if (!order || order.estado !== 'enviada' || isDirectDispatch(order)) {
    return itemsList;
  }
  return (itemsList || []).map((it) => {
    if (!it || it.esExtra) return it;
    const safeQty = resolveSafeRequestedQty(it.cantidadSolicitada, resolveSafeRequestedQty(it.cantidad, 1, false), false);
    return {
      ...it,
      cantidadSolicitada: safeQty,
      cantidadDespachada: safeQty
    };
  });
}

function cleanForFirestore(data) {
  if (data === undefined || data === null) return null;
  return JSON.parse(JSON.stringify(data, (key, value) => {
    return value === undefined ? null : value;
  }));
}

function getLocalSolicitudes() {
  const deletedIds = getDeletedSolicitudesIds();
  if (cachedSolicitudesList && Array.isArray(cachedSolicitudesList)) {
    return cachedSolicitudesList.filter(s => !deletedIds.has(s.id));
  }
  const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
  if (raw) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const clean = list.filter(s => !deletedIds.has(s.id) && !(s.estado === 'borrador' && (!s.items || s.items.length === 0)));
        cachedSolicitudesList = clean;
        return clean;
      }
      return [];
    } catch {
      return [];
    }
  }
  return [];
}

function saveLocalSolicitudes(list) {
  const deletedIds = getDeletedSolicitudesIds();
  const cleanList = (list || []).filter(s => !deletedIds.has(s.id) && !(s.estado === 'borrador' && (!s.items || s.items.length === 0)));
  cachedSolicitudesList = cleanList;
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(cleanList));
  window.dispatchEvent(new Event('erp_solicitudes_changed'));
  activeSolicitudesCallbacks.forEach(cb => {
    try {
      cb(cleanList);
    } catch (e) {
      console.warn('Error en callback de solicitudes:', e);
    }
  });
}

const activeDispatchDraftCallbacks = new Set();
let globalDispatchDraftsUnsub = null;
let cachedDispatchDraftsList = null;
const userDraftSubscriptions = new Map(); // usernameKey -> { callbacks: Set, unsub: Function | null }

function getLocalDrafts(explicitUsername = '') {
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return [];
  syncDraftOwnerCacheScope(userKey);

  const deletedDraftIds = getDeletedDraftsIds(userKey);
  const deletedSolIds = getDeletedSolicitudesIds();
  const pendingCleanupIds = getPendingDraftCleanupSet();
  const isBlocked = (d) =>
    !d ||
    !d.id ||
    deletedDraftIds.has(d.id) ||
    deletedSolIds.has(d.id) ||
    pendingCleanupIds.has(d.id) ||
    !Array.isArray(d.items) ||
    d.items.length === 0;

  if (Array.isArray(cachedDraftsList)) {
    return cachedDraftsList.filter(d => !isBlocked(d));
  }

  const scopedKey = `${DRAFTS_STORAGE_KEY_PREFIX}${userKey}`;
  let list = [];
  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch (_) {}

  // Migración única segura de claves viejas sin sufijo (<userKey>) y de borradores viejos en erp_control_solicitudes
  if (!migratedDraftOwners.has(userKey)) {
    migratedDraftOwners.add(userKey);
    const existingIds = new Set(list.map(d => d.id));
    let listChanged = false;
    const migratedIds = new Set();

    try {
      const oldRaw = localStorage.getItem(LEGACY_DRAFTS_STORAGE_KEY);
      if (oldRaw) {
        const oldParsed = JSON.parse(oldRaw);
        if (Array.isArray(oldParsed)) {
          const remainingForOthers = [];
          for (const item of oldParsed) {
            if (!item || !item.id || !Array.isArray(item.items) || item.items.length === 0) continue;
            const owner = getDraftOwnerKeyFromObj(item);
            if (!owner || owner === userKey) {
              if (!existingIds.has(item.id) && !isBlocked(item)) {
                list.push(item);
                existingIds.add(item.id);
                listChanged = true;
              }
              migratedIds.add(item.id);
            } else {
              remainingForOthers.push(item);
            }
          }
          if (remainingForOthers.length === 0) {
            localStorage.removeItem(LEGACY_DRAFTS_STORAGE_KEY);
          } else if (remainingForOthers.length !== oldParsed.length) {
            localStorage.setItem(LEGACY_DRAFTS_STORAGE_KEY, JSON.stringify(remainingForOthers));
          }
        } else {
          localStorage.removeItem(LEGACY_DRAFTS_STORAGE_KEY);
        }
      }
    } catch (_) {}

    try {
      const legacyPendingRaw = localStorage.getItem(LEGACY_PENDING_DRAFTS_SYNC_KEY);
      if (legacyPendingRaw) {
        const legacyPendingObj = JSON.parse(legacyPendingRaw);
        if (legacyPendingObj && typeof legacyPendingObj === 'object') {
          const pendingMap = loadPendingDraftSyncMap(userKey);
          let pendingChanged = false;
          const remainingPending = {};
          Object.entries(legacyPendingObj).forEach(([id, ts]) => {
            if (migratedIds.has(id) || existingIds.has(id)) {
              if (!isBlocked({ id, items: [1] })) {
                pendingMap.set(id, Math.max(pendingMap.get(id) || 0, Number(ts) || Date.now()));
                pendingChanged = true;
              }
            } else {
              remainingPending[id] = ts;
            }
          });
          if (pendingChanged) {
            savePendingDraftSyncMap(pendingMap, userKey);
          }
          if (Object.keys(remainingPending).length === 0) {
            localStorage.removeItem(LEGACY_PENDING_DRAFTS_SYNC_KEY);
          } else {
            localStorage.setItem(LEGACY_PENDING_DRAFTS_SYNC_KEY, JSON.stringify(remainingPending));
          }
        }
      }
    } catch (_) {}

    try {
      if (!localStorage.getItem(LEGACY_DRAFTS_STORAGE_KEY)) {
        localStorage.removeItem(LEGACY_DELETED_DRAFTS_KEY);
      }
    } catch (_) {}

    try {
      const legacyRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (legacyRaw) {
        const legacyParsed = JSON.parse(legacyRaw);
        if (Array.isArray(legacyParsed)) {
          for (const item of legacyParsed) {
            if (!item || item.estado !== 'borrador' || !Array.isArray(item.items) || item.items.length === 0) continue;
            const owner = getDraftOwnerKeyFromObj(item);
            if (owner === userKey && !existingIds.has(item.id) && !isBlocked(item)) {
              list.push({
                ...item,
                legacyFromSolicitudes: true,
                draftUpdatedAt: item.draftUpdatedAt || new Date(item.fecha || Date.now()).getTime()
              });
              existingIds.add(item.id);
              listChanged = true;
            }
          }
        }
      }
    } catch (_) {}

    if (listChanged) {
      try {
        localStorage.setItem(scopedKey, JSON.stringify(list));
      } catch (_) {}
    }
  }

  const clean = list.filter(d => !isBlocked(d));
  cachedDraftsList = clean;
  return clean;
}

function notifyDraftListeners(list) {
  const safeList = Array.isArray(list) ? list : getLocalDrafts();
  window.dispatchEvent(new Event('erp_borradores_changed'));
  if (!globalDispatchDraftsUnsub) {
    activeDispatchDraftCallbacks.forEach(cb => {
      try {
        cb(safeList);
      } catch (_) {}
    });
  } else if (Array.isArray(cachedDispatchDraftsList)) {
    const localIds = new Set(safeList.map(d => d.id));
    const mergedDispatch = [
      ...safeList,
      ...cachedDispatchDraftsList.filter(d => !localIds.has(d.id))
    ];
    activeDispatchDraftCallbacks.forEach(cb => {
      try {
        cb(mergedDispatch);
      } catch (_) {}
    });
  }
  userDraftSubscriptions.forEach((entry, userKey) => {
    const filtered = safeList.filter(d =>
      !isDirectDispatch(d) &&
      (d.usuarioSolicitante || '').toLowerCase().trim() === userKey
    );
    entry.callbacks.forEach(cb => {
      try {
        cb(filtered);
      } catch (_) {}
    });
  });
}

function saveLocalDrafts(list, explicitUsername = '') {
  const userKey = getActiveDraftOwnerKey(explicitUsername);
  if (!userKey) return;
  syncDraftOwnerCacheScope(userKey);

  const deletedDraftIds = getDeletedDraftsIds(userKey);
  const deletedSolIds = getDeletedSolicitudesIds();
  const pendingCleanupIds = getPendingDraftCleanupSet();
  const cleanList = (list || []).filter(d => {
    if (!d || !d.id || deletedDraftIds.has(d.id) || deletedSolIds.has(d.id) || pendingCleanupIds.has(d.id)) return false;
    if (!Array.isArray(d.items) || d.items.length === 0) return false;
    const owner = getDraftOwnerKeyFromObj(d);
    return !owner || owner === userKey;
  });
  cachedDraftsList = cleanList;
  try {
    localStorage.setItem(`${DRAFTS_STORAGE_KEY_PREFIX}${userKey}`, JSON.stringify(cleanList));
  } catch (_) {}
  notifyDraftListeners(cleanList);
}

function removeLocalDraftById(draftId) {
  if (!draftId) return;
  const currentDrafts = getLocalDrafts();
  if (currentDrafts.some(d => d.id === draftId)) {
    saveLocalDrafts(currentDrafts.filter(d => d.id !== draftId));
  }
  // Limpiar también si existía como borrador heredado dentro de LOCAL_STORAGE_KEY
  const currentSols = getLocalSolicitudes();
  if (currentSols.some(s => s.id === draftId && s.estado === 'borrador')) {
    saveLocalSolicitudes(currentSols.filter(s => !(s.id === draftId && s.estado === 'borrador')));
  }
}

let sharedAudioCtx = null;
let notificationAudioBuffer = null;
let html5NotificationAudio = null;
let checkAudioBuffer = null;
let html5CheckAudio = null;
let orderSuccessAudioBuffer = null;
let html5OrderSuccessAudio = null;
let isAudioEngineUnlocked = false;
let lastSuccessSoundTime = 0;

function getSharedAudioContext() {
  if (!sharedAudioCtx && typeof window !== 'undefined') {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
  }
  return sharedAudioCtx;
}

function getHtml5Audio() {
  if (!html5NotificationAudio && typeof Audio !== 'undefined') {
    html5NotificationAudio = new Audio('/notification.mp3');
    html5NotificationAudio.preload = 'auto';
  }
  return html5NotificationAudio;
}

function getHtml5CheckAudio() {
  if (!html5CheckAudio && typeof Audio !== 'undefined') {
    html5CheckAudio = new Audio('/check.mp3');
    html5CheckAudio.preload = 'auto';
  }
  return html5CheckAudio;
}

function getHtml5OrderSuccessAudio() {
  if (!html5OrderSuccessAudio && typeof Audio !== 'undefined') {
    html5OrderSuccessAudio = new Audio('/order-success.mp3');
    html5OrderSuccessAudio.preload = 'auto';
  }
  return html5OrderSuccessAudio;
}

async function preloadNotificationBuffer() {
  if (notificationAudioBuffer) return notificationAudioBuffer;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return null;
    const response = await fetch('/notification.mp3');
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    notificationAudioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return notificationAudioBuffer;
  } catch (_err) {
    return null;
  }
}

async function preloadCheckBuffer() {
  if (checkAudioBuffer) return checkAudioBuffer;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return null;
    const response = await fetch('/check.mp3');
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    checkAudioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return checkAudioBuffer;
  } catch (_err) {
    return null;
  }
}

async function preloadOrderSuccessBuffer() {
  if (orderSuccessAudioBuffer) return orderSuccessAudioBuffer;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return null;
    const response = await fetch('/order-success.mp3');
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    orderSuccessAudioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return orderSuccessAudioBuffer;
  } catch (_err) {
    return null;
  }
}

export function unlockAudioEngine() {
  if (isAudioEngineUnlocked) return;

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const silentBuf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silentBuf;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch (_e) {}

  if (!notificationAudioBuffer) {
    preloadNotificationBuffer();
  }
  if (!checkAudioBuffer) {
    preloadCheckBuffer();
  }
  if (!orderSuccessAudioBuffer) {
    preloadOrderSuccessBuffer();
  }

  isAudioEngineUnlocked = true;
}

if (typeof window !== 'undefined') {
  const gestureEvents = ['touchstart', 'pointerdown', 'click', 'keydown'];
  const handleUserGesture = () => {
    unlockAudioEngine();
    gestureEvents.forEach((evt) => {
      window.removeEventListener(evt, handleUserGesture);
    });
  };

  gestureEvents.forEach((evt) => {
    window.addEventListener(evt, handleUserGesture, { passive: true });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const ctx = getSharedAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    }
  });

  setTimeout(() => {
    preloadNotificationBuffer();
    preloadCheckBuffer();
  }, 100);
}

function playCheckChime() {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(800, now);
    osc.frequency.exponentialRampToValueAtTime(1200, now + 0.08);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  } catch (_e) {}
}

export function playCheckSound() {
  if (!soundSettingsService.canPlayCheck()) {
    return;
  }
  let playedSuccessfully = false;

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (checkAudioBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = checkAudioBuffer;
        const gainNode = ctx.createGain();
        gainNode.gain.setValueAtTime(0.95, ctx.currentTime);
        src.connect(gainNode);
        gainNode.connect(ctx.destination);
        src.start(0);
        playedSuccessfully = true;
      } else {
        preloadCheckBuffer().then((buf) => {
          if (buf && sharedAudioCtx) {
            const s = sharedAudioCtx.createBufferSource();
            s.buffer = buf;
            const g = sharedAudioCtx.createGain();
            g.gain.setValueAtTime(0.95, sharedAudioCtx.currentTime);
            s.connect(g);
            g.connect(sharedAudioCtx.destination);
            s.start(0);
          }
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[Audio] Error al reproducir buffer check:', err);
  }

  if (!playedSuccessfully) {
    try {
      const audio = getHtml5CheckAudio();
      if (audio) {
        audio.currentTime = 0;
        const p = audio.play();
        if (p && p.catch) {
          p.catch(() => {
            playCheckChime();
          });
        }
        playedSuccessfully = true;
      }
    } catch (_e) {
      playCheckChime();
    }
  }

  if (!playedSuccessfully) {
    playCheckChime();
  }
}

export function playOrderSuccessSound() {
  if (!soundSettingsService.canPlaySuccess()) {
    return;
  }
  const now = Date.now();
  if (now - lastSuccessSoundTime < 600) {
    return;
  }
  lastSuccessSoundTime = now;

  let playedSuccessfully = false;

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (orderSuccessAudioBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = orderSuccessAudioBuffer;
        const gainNode = ctx.createGain();
        gainNode.gain.setValueAtTime(1.0, ctx.currentTime);
        src.connect(gainNode);
        gainNode.connect(ctx.destination);
        src.start(0);
        playedSuccessfully = true;
      } else {
        preloadOrderSuccessBuffer().then((buf) => {
          if (buf) {
            const currentCtx = getSharedAudioContext();
            if (currentCtx) {
              const s = currentCtx.createBufferSource();
              s.buffer = buf;
              const g = currentCtx.createGain();
              g.gain.setValueAtTime(1.0, currentCtx.currentTime);
              s.connect(g);
              g.connect(currentCtx.destination);
              s.start(0);
            }
          }
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[Audio] Error al reproducir buffer order-success:', err);
  }

  if (!playedSuccessfully) {
    try {
      const audio = getHtml5OrderSuccessAudio();
      if (audio) {
        audio.currentTime = 0;
        const p = audio.play();
        if (p && p.catch) {
          p.catch(() => {});
        }
        playedSuccessfully = true;
      }
    } catch (_e) {}
  }
}

export const playSuccessSound = playOrderSuccessSound;

function playNotificationChime() {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.2, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.3);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880, now + 0.1);
    gain2.gain.setValueAtTime(0.25, now + 0.1);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.1);
    osc2.stop(now + 0.45);
  } catch (_e) {}
}

export function playNotificationSound() {
  let playedSuccessfully = false;

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (notificationAudioBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = notificationAudioBuffer;
        const gainNode = ctx.createGain();
        gainNode.gain.setValueAtTime(1.0, ctx.currentTime);
        src.connect(gainNode);
        gainNode.connect(ctx.destination);
        src.start(0);
        playedSuccessfully = true;
      } else {
        preloadNotificationBuffer().then((buf) => {
          if (buf && sharedAudioCtx) {
            const s = sharedAudioCtx.createBufferSource();
            s.buffer = buf;
            s.connect(sharedAudioCtx.destination);
            s.start(0);
          }
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[Audio] Error al reproducir buffer Web Audio:', err);
  }

  if (!playedSuccessfully) {
    try {
      const audio = getHtml5Audio();
      if (audio) {
        audio.currentTime = 0;
        const playPromise = audio.play();
        if (playPromise && playPromise.catch) {
          playPromise.catch(() => {
            playNotificationChime();
          });
        }
        playedSuccessfully = true;
      }
    } catch (_e) {
      playNotificationChime();
    }
  }

  if (!playedSuccessfully) {
    playNotificationChime();
  }
}

function showNotification(title, body) {
  playNotificationSound();
  if ('vibrate' in navigator) {
    try {
      navigator.vibrate([150, 75, 150, 75, 200]);
    } catch (_e) {}
  }

  if ('Notification' in window && Notification.permission === 'granted') {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(reg => {
          reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            badge: '/notification-badge-96x96.png',
            sound: '/notification.mp3',
            vibrate: [150, 75, 150, 75, 200],
            tag: 'erp-transfer-' + Date.now(),
            renotify: true,
            data: { url: '/' }
          });
        })
        .catch(() => {
          try {
            new Notification(title, { body, icon: '/pwa-192x192.png' });
          } catch (_) {}
        });
    } else {
      try {
        new Notification(title, { body, icon: '/pwa-192x192.png' });
      } catch (_) {}
    }
  }
}

const NOTIFIED_STORAGE_KEY = 'erp_notified_event_keys';
const DISMISSED_NOTIFS_STORAGE_KEY = 'erp_dismissed_notifications';

export function getDismissedNotifications() {
  try {
    const raw = localStorage.getItem(DISMISSED_NOTIFS_STORAGE_KEY);
    if (raw) return new Set(JSON.parse(raw));
  } catch (_) {}
  return new Set();
}

export function dismissNotification(notifId) {
  if (!notifId) return;
  try {
    const set = getDismissedNotifications();
    set.add(notifId);
    const arr = Array.from(set).slice(-500);
    localStorage.setItem(DISMISSED_NOTIFS_STORAGE_KEY, JSON.stringify(arr));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('erp_notifications_dismissed', { detail: { notifId } }));
    }
  } catch (_) {}
}

export function undismissNotification(notifId) {
  if (!notifId) return;
  try {
    const set = getDismissedNotifications();
    if (set.has(notifId)) {
      set.delete(notifId);
      const arr = Array.from(set);
      localStorage.setItem(DISMISSED_NOTIFS_STORAGE_KEY, JSON.stringify(arr));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('erp_notifications_updated'));
      }
    }
  } catch (_) {}
}

function getNotifiedEventKeys() {
  try {
    const raw = localStorage.getItem(NOTIFIED_STORAGE_KEY);
    if (raw) return new Set(JSON.parse(raw));
  } catch (_) {}
  return new Set();
}

function markEventAsNotified(key) {
  try {
    const keys = getNotifiedEventKeys();
    keys.add(key);
    const arr = Array.from(keys).slice(-400);
    localStorage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify(arr));
  } catch (_) {}
}

function hasEventBeenNotified(key) {
  return getNotifiedEventKeys().has(key);
}

export function isAreaExcludedFromTransfers(areaName) {
  if (!areaName) return false;
  try {
    const raw = localStorage.getItem('erp_control_areas');
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const found = list.find(a => a.nombre?.toLowerCase() === areaName.toLowerCase());
        return Boolean(found?.excluirTransferencias);
      }
    }
  } catch (_) {}
  return false;
}

export function isDirectDispatch(transfer) {
  if (!transfer) return false;
  if (transfer.esDespachoDirecto || transfer.sinSolicitud) return true;
  if (transfer.tipo === 'despacho_directo') return true;
  if (typeof transfer.id === 'string' && transfer.id.startsWith('disp-')) return true;
  return false;
}

export function isNoAreaValue(areaStr) {
  const norm = normalizeStr(areaStr);
  return (
    !norm ||
    norm === 'sin area' ||
    norm === 'general' ||
    norm === 'sin sub-area' ||
    norm === 'sin subarea' ||
    norm === 'ninguna'
  );
}

export function getTransferParticipants(transfer) {
  if (!transfer) {
    return {
      recipientSede: '',
      recipientSedeId: '',
      recipientArea: '',
      recipientAreaId: '',
      recipientUser: '',
      dispatchSede: '',
      dispatchSedeId: '',
      dispatchArea: '',
      dispatchAreaId: '',
      dispatchUser: '',
      isDirect: false
    };
  }

  const isDirect = Boolean(transfer.esDespachoDirecto || transfer.sinSolicitud);

  if (isDirect) {
    const recipientSede = (transfer.sucursalReceptora || transfer.sucursalDestino || '').trim();
    const recipientSedeId = (transfer.sucursalReceptoraId || transfer.sucursalDestinoId || '').trim();
    const recipientArea = (
      transfer.areaReceptora !== undefined && transfer.areaReceptora !== null && transfer.areaReceptora !== ''
        ? transfer.areaReceptora
        : (transfer.areaDestino || '')
    ).trim();
    const recipientAreaId = (transfer.areaReceptoraId || transfer.areaDestinoId || '').trim();
    const recipientUser = (transfer.usuarioDestino || '').trim();

    const dispatchSede = (transfer.sucursalDespachadora || transfer.sucursalOrigen || '').trim();
    const dispatchSedeId = (transfer.sucursalDespachadoraId || transfer.sucursalOrigenId || '').trim();
    const dispatchArea = (
      transfer.areaDespachadora !== undefined && transfer.areaDespachadora !== null && transfer.areaDespachadora !== ''
        ? transfer.areaDespachadora
        : (transfer.areaOrigen || '')
    ).trim();
    const dispatchAreaId = (transfer.areaDespachadoraId || transfer.areaOrigenId || '').trim();
    const dispatchUser = (transfer.usuarioDespacho || transfer.usuarioAtencion || '').trim();

    return {
      recipientSede,
      recipientSedeId,
      recipientArea,
      recipientAreaId,
      recipientUser,
      dispatchSede,
      dispatchSedeId,
      dispatchArea,
      dispatchAreaId,
      dispatchUser,
      isDirect: true
    };
  } else {
    const recipientSede = (transfer.sucursalOrigen || '').trim();
    const recipientSedeId = (transfer.sucursalOrigenId || '').trim();
    const recipientArea = (transfer.areaOrigen || '').trim();
    const recipientAreaId = (transfer.areaOrigenId || '').trim();
    const recipientUser = (transfer.usuarioSolicitante || '').trim();

    const dispatchSede = (transfer.sucursalDestino || '').trim();
    const dispatchSedeId = (transfer.sucursalDestinoId || '').trim();
    const dispatchArea = (transfer.areaDestino || '').trim();
    const dispatchAreaId = (transfer.areaDestinoId || '').trim();
    const dispatchUser = (transfer.usuarioDestino || transfer.usuarioDespacho || '').trim();

    return {
      recipientSede,
      recipientSedeId,
      recipientArea,
      recipientAreaId,
      recipientUser,
      dispatchSede,
      dispatchSedeId,
      dispatchArea,
      dispatchAreaId,
      dispatchUser,
      isDirect: false
    };
  }
}

/**
 * Separa de forma consistente las observaciones escritas por quien solicitó el pedido
 * de las escritas por quien lo despachó o recibió.
 */
export function getTransferObservations(transfer) {
  if (!transfer) {
    return { requestObs: '', dispatchObs: '', receptionObs: '', isDirect: false };
  }

  const isDirect = Boolean(transfer.sinSolicitud || transfer.esDespachoDirecto || isDirectDispatch(transfer));
  const rawReq = transfer.observaciones || transfer.motivo || transfer.notas || '';
  const trimmedReq = typeof rawReq === 'string' ? rawReq.trim() : String(rawReq || '').trim();
  const isGenericDirectObs =
    isDirect &&
    (!trimmedReq ||
      trimmedReq === 'Pedido despachado sin haber sido solicitado' ||
      trimmedReq === 'Pedido despachado sin haber sido solicitado.');

  const requestObs = !isDirect && trimmedReq && !isGenericDirectObs ? trimmedReq : '';

  const rawDisp =
    transfer.observacionesDespacho ||
    (isDirect ? (transfer.motivo || transfer.notas || '') : '');
  const trimmedDisp = typeof rawDisp === 'string' ? rawDisp.trim() : String(rawDisp || '').trim();
  const isGenericDispObs =
    isDirect &&
    (trimmedDisp === 'Pedido despachado sin haber sido solicitado' ||
      trimmedDisp === 'Pedido despachado sin haber sido solicitado.');
  const dispatchObs = trimmedDisp && !isGenericDispObs ? trimmedDisp : '';

  const rawRec = transfer.observacionesRecepcion || transfer.reporteDiscrepancias?.observaciones || '';
  const receptionObs = typeof rawRec === 'string' ? rawRec.trim() : String(rawRec || '').trim();

  return {
    requestObs,
    dispatchObs,
    receptionObs,
    isDirect
  };
}

export function canUserViewInSolicitar(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  const username = (currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';

  if (currentUser.excluirDestinatario) return false;
  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) return false;

  const uRoles = currentUser.roles || [];
  if (!uRoles.includes('solicitar') && !isRootAdmin) return false;

  if (isDirectDispatch(transfer)) return false;
  if (
    transfer.estado === 'borrador' &&
    typeof transfer.observaciones === 'string' &&
    transfer.observaciones.startsWith('Pedido despachado sin haber sido solicitado')
  ) {
    return false;
  }

  if (transfer.usuarioSolicitante && transfer.usuarioSolicitante.toLowerCase() === username) {
    return true;
  }

  if (transfer.estado === 'borrador') {
    return transfer.usuarioSolicitante && transfer.usuarioSolicitante.toLowerCase() === username;
  }

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = (currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = (currentUser.areaId || '').trim();

  const { recipientSede, recipientSedeId, recipientArea, recipientAreaId } = getTransferParticipants(transfer);
  const solSede = normalizeStr(recipientSede);
  const solArea = normalizeStr(recipientArea);

  const isSedeMatch = (userSede && solSede === userSede) || (userSedeId && recipientSedeId && userSedeId === recipientSedeId);
  if (!isSedeMatch) {
    if (isRootAdmin && !userSede) return true;
    return false;
  }

  if (isNoAreaValue(solArea) && isNoAreaValue(userArea)) {
    return true;
  }

  if (isNoAreaValue(solArea) && (!solArea || solArea === 'sin area' || solArea === 'sin sub-area' || solArea === 'sin subarea')) {
    return true;
  }

  if (recipientAreaId && userAreaId && recipientAreaId === userAreaId) {
    return true;
  }

  if (solArea && userArea && !isNoAreaValue(solArea) && !isNoAreaValue(userArea)) {
    return solArea === userArea || solArea.includes(userArea) || userArea.includes(solArea);
  }

  return !userArea || !solArea;
}

export function canUserDispatch(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  const username = (currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';

  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) {
    return false;
  }

  const uRoles = currentUser.roles || [];
  if (!uRoles.includes('despachar') && !isRootAdmin) return false;

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = (currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = (currentUser.areaId || '').trim();
  const isPatente = userArea.includes('patente');
  const isGenerico = userArea.includes('generic') || userArea.includes('generic');

  const { dispatchSede, dispatchSedeId, dispatchArea, dispatchAreaId, dispatchUser } = getTransferParticipants(transfer);

  if (dispatchUser && dispatchUser.toLowerCase() === username) {
    return true;
  }

  if (transfer.usuarioDestino && transfer.usuarioDestino.toLowerCase() === username) {
    return true;
  }

  const dSede = normalizeStr(dispatchSede);
  const dArea = normalizeStr(dispatchArea);

  const matchesSede = !dSede
    ? (userSede.includes('matriz') || userSede === '' || isRootAdmin)
    : (dSede === userSede || (userSedeId && dispatchSedeId && userSedeId === dispatchSedeId));

  if (!matchesSede) {
    if (isRootAdmin && !userSede) return true;
    return false;
  }

  if (isNoAreaValue(dArea) && isNoAreaValue(userArea)) {
    return true;
  }

  if (dispatchAreaId && userAreaId && dispatchAreaId === userAreaId) {
    return true;
  }

  if (dArea && userArea && !isNoAreaValue(dArea) && !isNoAreaValue(userArea)) {
    if (isPatente) return dArea.includes('patente');
    if (isGenerico) return dArea.includes('generic') || dArea.includes('generic');
    return dArea === userArea || dArea.includes(userArea) || userArea.includes(dArea);
  }

  return !dArea || isNoAreaValue(dArea) || !userArea;
}

export function canUserReceive(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  if (transfer.estado !== 'completada' && transfer.estado !== 'faltantes_despachados') {
    return false;
  }

  if (currentUser.excluirDestinatario) {
    return false;
  }

  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) {
    return false;
  }

  const username = (currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';
  const uRoles = currentUser.roles || [];

  const hasReceiveRole = uRoles.includes('solicitar') || uRoles.includes('recibir');
  if (!hasReceiveRole && !isRootAdmin) {
    return false;
  }

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = (currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = (currentUser.areaId || '').trim();

  const {
    recipientSede,
    recipientSedeId,
    recipientArea,
    recipientAreaId,
    recipientUser,
    dispatchSede,
    dispatchArea,
    isDirect
  } = getTransferParticipants(transfer);

  const rSede = normalizeStr(recipientSede);
  const rArea = normalizeStr(recipientArea);

  if (recipientUser && recipientUser.toLowerCase() === username) {
    return true;
  }

  const isSedeMatch =
    (userSede && rSede === userSede) ||
    (userSedeId && recipientSedeId && userSedeId === recipientSedeId) ||
    (isDirect && userSede && (
      normalizeStr(transfer.sucursalDestino) === userSede ||
      normalizeStr(transfer.sucursalReceptora) === userSede
    ));

  if (!isSedeMatch) {
    if (isRootAdmin && !userSede) return true;
    return false;
  }

  const isErroneousSenderAreaFallback = Boolean(
    isDirect &&
    dispatchArea &&
    (
      rArea === normalizeStr(dispatchArea) ||
      rArea.includes(normalizeStr(dispatchArea)) ||
      normalizeStr(dispatchArea).includes(rArea)
    ) &&
    rSede !== normalizeStr(dispatchSede)
  );

  // Si tanto el pedido como el usuario están "Sin área" / "General" / vacío, comparten recepción en la misma sede
  if (isNoAreaValue(rArea) && isNoAreaValue(userArea)) {
    return true;
  }

  // Si el pedido no tiene un área específica ("Sin área", vacío o fallback erróneo), cualquier receptor válido de esa sede puede recibirlo
  if (
    !rArea ||
    !recipientArea ||
    rArea === 'sin area' ||
    rArea === 'sin sub-area' ||
    rArea === 'sin subarea' ||
    isErroneousSenderAreaFallback
  ) {
    return true;
  }

  if (recipientAreaId && userAreaId && recipientAreaId === userAreaId) {
    return true;
  }

  if (rArea && userArea && !isNoAreaValue(rArea) && !isNoAreaValue(userArea)) {
    if (rArea === userArea || rArea.includes(userArea) || userArea.includes(rArea)) {
      return true;
    }
  }

  if (!userArea) {
    return true;
  }

  if (isDirect && rSede && userSede === rSede && normalizeStr(dispatchSede) !== rSede) {
    return true;
  }

  return false;
}

export function canUserViewInRecibirHistory(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  const isReceived = transfer.estado === 'recibida' ||
                     transfer.estado === 'recibida_incompleta' ||
                     transfer.estado === 'cerrada_con_faltantes';
  if (!isReceived) return false;

  const username = (currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';
  if (isRootAdmin) return true;

  if (currentUser.excluirDestinatario) {
    return false;
  }

  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) {
    return false;
  }

  const uRoles = currentUser.roles || [];
  const hasReceiveRole = uRoles.includes('solicitar') || uRoles.includes('recibir');
  if (!hasReceiveRole) {
    return false;
  }

  const receptor = (transfer.usuarioReceptor || transfer.usuarioRecepcion || transfer.reporteDiscrepancias?.usuarioReceptor || '').toLowerCase().trim();
  if (receptor && receptor === username) {
    return true;
  }

  const { recipientSede, recipientSedeId, recipientArea, recipientAreaId, recipientUser } = getTransferParticipants(transfer);
  if (recipientUser && recipientUser.toLowerCase().trim() === username) {
    return true;
  }

  if (receptor && receptor !== 'sucursal' && receptor !== username) {
    return false;
  }

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = (currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = (currentUser.areaId || '').trim();
  const rSede = normalizeStr(recipientSede);
  const rArea = normalizeStr(recipientArea);

  const isSedeMatch = (userSede && rSede === userSede) || (userSedeId && recipientSedeId && userSedeId === recipientSedeId);
  if (!isSedeMatch) {
    return false;
  }

  if (isNoAreaValue(rArea) && isNoAreaValue(userArea)) {
    return true;
  }

  if (!rArea || rArea === 'sin area' || rArea === 'sin sub-area' || rArea === 'sin subarea') {
    return true;
  }

  if (recipientAreaId && userAreaId && recipientAreaId === userAreaId) {
    return true;
  }

  if (rArea && userArea && !isNoAreaValue(rArea) && !isNoAreaValue(userArea)) {
    return rArea === userArea || rArea.includes(userArea) || userArea.includes(rArea);
  }

  return !userArea;
}

function getActiveUserForNotifications() {
  try {
    const raw = localStorage.getItem('erp_current_user');
    if (raw) {
      const u = JSON.parse(raw);
      if (u && u.username) return u;
    }
  } catch {}
  return cachedActiveUser || {};
}

const SOLICITUDES_RECENT_LIMIT = 80;
const SOLICITUDES_REFRESH_LIMIT = 80;
const ACTIVE_ESTADOS = [
  'enviada',
  'en_despacho',
  'completada',
  'recibida_incompleta',
  'faltantes_despachados',
];
const ACTIVE_ESTADOS_SET = new Set(ACTIVE_ESTADOS);

function reconcileRemoteSolicitudes(docsIterable, isFromCache, purgeFn) {
  const deletedIds = getDeletedSolicitudesIds();
  const remoteMap = new Map();
  const validItems = [];
  const emptyDraftIds = [];

  docsIterable.forEach((d) => {
    const hasPending = typeof d.data === 'function' ? Boolean(d.metadata?.hasPendingWrites) : false;
    remoteHasPendingMap.set(d.id, hasPending);
    const item = typeof d.data === 'function' ? { id: d.id, ...d.data() } : d;

    if (deletedIds.has(item.id)) {
      if (!isFromCache && isFirebaseConfigured) {
        deleteDoc(doc(db, 'solicitudes', item.id)).catch(() => {});
      }
      return;
    }

    if (item.estado === 'borrador' && (!item.items || item.items.length === 0)) {
      emptyDraftIds.push(item.id);
    } else {
      remoteMap.set(item.id, item);
    }
  });

  if (!isFromCache && emptyDraftIds.length > 0 && typeof purgeFn === 'function') {
    purgeFn(emptyDraftIds);
  }

  const localList = getLocalSolicitudes();
  const localMap = new Map((localList || []).map(s => [s.id, s]));
  const pendingSyncMap = loadPendingSyncMap();

  remoteMap.forEach((remoteItem, id) => {
    if (deletedIds.has(id)) return;
    const localItem = localMap.get(id);
    if (!localItem) {
      validItems.push(remoteItem);
      return;
    }

    const docHasPending = Boolean(remoteHasPendingMap.get(id));
    const localWeight = STATUS_WEIGHT[localItem.estado] || 0;
    const remoteWeight = STATUS_WEIGHT[remoteItem.estado] || 0;

    if (localWeight > remoteWeight) {
      const merged = {
        ...remoteItem,
        ...localItem,
        solicitada: Boolean(localItem.solicitada || remoteItem.solicitada),
        solicitado: Boolean(localItem.solicitado || remoteItem.solicitado),
        atendida: Boolean(localItem.atendida || remoteItem.atendida),
        atendido: Boolean(localItem.atendido || remoteItem.atendido),
        despachada: Boolean(localItem.despachada || remoteItem.despachada),
        despachado: Boolean(localItem.despachado || remoteItem.despachado),
        recibida: Boolean(localItem.recibida || remoteItem.recibida),
        recibido: Boolean(localItem.recibido || remoteItem.recibido)
      };
      validItems.push(merged);
      if (!isFromCache && !docHasPending && isFirebaseConfigured && !isWriteInFlight(id)) {
        queueFirestoreWrite(id, merged);
      }
    } else if (localWeight === remoteWeight && (pendingSyncMap.has(id) || pendingPocaTimers.has(id) || pendingDraftTimers.has(id))) {
      if (!isFromCache && !docHasPending && !pendingPocaTimers.has(id) && !pendingDraftTimers.has(id) && isOrderSyncedWithRemote(localItem, remoteItem)) {
        inFlightWrites.delete(id);
        clearSolicitudPendingSync(id, Infinity);
        validItems.push(remoteItem);
      } else {
        const mergedPending = {
          ...remoteItem,
          ...localItem,
          ...(Array.isArray(localItem.items) ? { items: localItem.items } : {})
        };
        validItems.push(mergedPending);
        if (!isFromCache && !docHasPending && !pendingPocaTimers.has(id) && !pendingDraftTimers.has(id) && isFirebaseConfigured && !isWriteInFlight(id)) {
          queueFirestoreWrite(id, mergedPending);
        }
      }
    } else if (localWeight === remoteWeight) {
      const localRecTime = new Date(localItem?.recepcionProgreso?.updatedAt || 0).getTime();
      const remoteRecTime = new Date(remoteItem?.recepcionProgreso?.updatedAt || 0).getTime();
      const keepLocalRecepcion = Boolean(localItem?.recepcionProgreso) && localRecTime >= remoteRecTime;

      const isSameDraftPhase = remoteItem.estado === 'borrador' && localItem.estado === 'borrador' && !isDirectDispatch(remoteItem);
      const localItemsArr = Array.isArray(localItem.items) ? localItem.items : [];
      const usedLocalIndexes = new Set();

      const findMatchingLocalItem = (rItem, idx) => {
        const rCode = String(rItem?.codigo || '').trim();
        const rExtra = Boolean(rItem?.esExtra);
        const atSameIdx = localItemsArr[idx];
        if (
          atSameIdx &&
          !usedLocalIndexes.has(idx) &&
          String(atSameIdx.codigo || '').trim() === rCode &&
          Boolean(atSameIdx.esExtra) === rExtra
        ) {
          usedLocalIndexes.add(idx);
          return atSameIdx;
        }
        if (!rCode) return null;
        const matchedIdx = localItemsArr.findIndex((candidate, cIdx) =>
          !usedLocalIndexes.has(cIdx) &&
          String(candidate?.codigo || '').trim() === rCode &&
          Boolean(candidate?.esExtra) === rExtra
        );
        if (matchedIdx >= 0) {
          usedLocalIndexes.add(matchedIdx);
          return localItemsArr[matchedIdx];
        }
        return null;
      };

      const mergedItems = (remoteItem.items || localItemsArr).map((rItem, idx) => {
        const lItem = findMatchingLocalItem(rItem, idx);
        if (!lItem) return rItem;
        const safeDraftQty = isSameDraftPhase
          ? resolveSafeRequestedQty(rItem.cantidadSolicitada, resolveSafeRequestedQty(rItem.cantidadDespachada, 1))
          : undefined;
        return {
          ...rItem,
          solicitado: lItem.solicitado !== undefined ? (lItem.solicitado || rItem.solicitado) : rItem.solicitado,
          atendido: lItem.atendido !== undefined ? (lItem.atendido || rItem.atendido) : rItem.atendido,
          despachado: lItem.despachado !== undefined ? (lItem.despachado || rItem.despachado) : rItem.despachado,
          recibido: lItem.recibido !== undefined ? (lItem.recibido || rItem.recibido) : rItem.recibido,
          cantidadRecibida: lItem.cantidadRecibida !== undefined ? lItem.cantidadRecibida : rItem.cantidadRecibida,
          cantidadDespachada: isSameDraftPhase
            ? safeDraftQty
            : (lItem.cantidadDespachada !== undefined ? lItem.cantidadDespachada : rItem.cantidadDespachada),
          motivoAjusteDespacho: lItem.motivoAjusteDespacho !== undefined ? lItem.motivoAjusteDespacho : rItem.motivoAjusteDespacho,
          motivo: lItem.motivo !== undefined ? lItem.motivo : rItem.motivo,
          observacionRecepcion: lItem.observacionRecepcion !== undefined ? lItem.observacionRecepcion : rItem.observacionRecepcion
        };
      });

      const merged = {
        ...remoteItem,
        folio: localItem.folio || remoteItem.folio,
        observacionesDespacho: localItem.observacionesDespacho !== undefined ? (localItem.observacionesDespacho || remoteItem.observacionesDespacho) : remoteItem.observacionesDespacho,
        pocaExistencia: Array.isArray(localItem.pocaExistencia) && localItem.pocaExistencia.length > 0 ? localItem.pocaExistencia : remoteItem.pocaExistencia,
        solicitada: localItem.solicitada !== undefined ? (localItem.solicitada || remoteItem.solicitada) : remoteItem.solicitada,
        solicitado: localItem.solicitado !== undefined ? (localItem.solicitado || remoteItem.solicitado) : remoteItem.solicitado,
        atendida: localItem.atendida !== undefined ? (localItem.atendida || remoteItem.atendida) : remoteItem.atendida,
        atendido: localItem.atendido !== undefined ? (localItem.atendido || remoteItem.atendido) : remoteItem.atendido,
        despachada: localItem.despachada !== undefined ? (localItem.despachada || remoteItem.despachada) : remoteItem.despachada,
        despachado: localItem.despachado !== undefined ? (localItem.despachado || remoteItem.despachado) : remoteItem.despachado,
        recibida: localItem.recibida !== undefined ? (localItem.recibida || remoteItem.recibida) : remoteItem.recibida,
        recibido: localItem.recibido !== undefined ? (localItem.recibido || remoteItem.recibido) : remoteItem.recibido,
        enTransito: localItem.enTransito !== undefined ? localItem.enTransito : remoteItem.enTransito,
        items: mergedItems,
        recepcionProgreso: keepLocalRecepcion ? localItem.recepcionProgreso : (remoteItem.recepcionProgreso || localItem.recepcionProgreso)
      };
      validItems.push(merged);
    } else if (
      pendingSyncMap.has(id) &&
      localItem.estado === 'recibida_incompleta' &&
      remoteItem.estado === 'faltantes_despachados' &&
      localItem.reReenvioRequerido
    ) {
      validItems.push(localItem);
      if (!isFromCache && !docHasPending && isFirebaseConfigured && !isWriteInFlight(id)) {
        queueFirestoreWrite(id, localItem);
      }
    } else {
      if (pendingSyncMap.has(id)) {
        inFlightWrites.delete(id);
        clearSolicitudPendingSync(id, Infinity);
      }
      validItems.push(remoteItem);
    }
  });

  localMap.forEach((localItem, id) => {
    if (deletedIds.has(id)) return;
    if (!remoteMap.has(id)) {
      if (pendingSyncMap.has(id)) {
        validItems.push(localItem);
        if (!isFromCache && isFirebaseConfigured && !pendingDraftTimers.has(id) && !isWriteInFlight(id)) {
          queueFirestoreWrite(id, localItem);
        }
      } else if (localItem.estado !== 'borrador' && !ACTIVE_ESTADOS_SET.has(localItem.estado)) {
        // Pedido cerrado antiguo fuera de la ventana reciente: se conserva localmente sin reescribir en Firestore
        validItems.push(localItem);
      } else if (isFromCache && ACTIVE_ESTADOS_SET.has(localItem.estado)) {
        validItems.push(localItem);
      }
    }
  });

  validItems.sort((a, b) => new Date(b.fecha || 0).getTime() - new Date(a.fecha || 0).getTime());

  return { isFromCache, validItems };
}

const recentDocsMap = new Map();
const activeDocsMap = new Map();
const extraResolvedDocsMap = new Map();
let recentHistoryLoadedInSession = false;
let recentHistoryLoadPromise = null;
let emitSolicitudesCombinedFn = null;

function processSingleSolicitudDocNotification(docSnap, changeType = 'modified') {
  if (!docSnap) return;
  const activeUser = getActiveUserForNotifications();
  const uName = (activeUser.username || '').toLowerCase();
  const data = typeof docSnap.data === 'function' ? docSnap.data() : docSnap;
  const docId = docSnap.id;
  if (!data || data.estado === 'borrador') return;

  const prevStatus = knownDocStates.get(docId);
  knownDocStates.set(docId, data.estado);

  if (changeType === 'modified' && prevStatus === data.estado) {
    return;
  }

  const notifKey = `solicitud_${docId}_${data.estado}`;
  if (hasEventBeenNotified(notifKey)) {
    return;
  }

  const folioTxt = data.folio || 'Sin Folio';
  const solUser = (data.usuarioSolicitante || '').toLowerCase();
  const { recipientSede, recipientArea, dispatchSede, dispatchArea, isDirect } = getTransferParticipants(data);

  if (data.estado === 'enviada' || data.estado === 'en_despacho') {
    const isForMe = canUserDispatch(data, activeUser) && solUser !== uName;
    if (isForMe) {
      markEventAsNotified(notifKey);
      const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
      const destTxt = dispatchArea ? ` para ${dispatchArea}` : '';
      showNotification('Nueva Solicitud Recibida', `${fromTxt} ha solicitado el pedido ${folioTxt}${destTxt}.`);
    }
  }

  if (data.estado === 'completada') {
    const isForMe = canUserReceive(data, activeUser) && (data.usuarioDespacho || '').toLowerCase() !== uName;
    if (isForMe) {
      markEventAsNotified(notifKey);
      const originSender = dispatchSede
        ? `${dispatchSede}${dispatchArea ? ` (${dispatchArea})` : ''}`
        : (dispatchArea || 'Bodega');
      const msg = isDirect
        ? `${originSender} envió un pedido directo (${folioTxt}) para tu área.`
        : `Tu pedido ${folioTxt} ha sido enviado por ${originSender}. Listo para recibir.`;
      showNotification('Pedido Despachado en Camino', msg);
    }
  }

  if (data.estado === 'recibida_incompleta') {
    const isForMe = canUserDispatch(data, activeUser);
    if (isForMe) {
      markEventAsNotified(notifKey);
      const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
      showNotification('Reporte de Inconsistencia', `${fromTxt} reportó faltantes en el pedido ${folioTxt}.`);
    }
  }

  if (data.estado === 'faltantes_despachados') {
    const isForMe = canUserReceive(data, activeUser);
    if (isForMe) {
      markEventAsNotified(notifKey);
      showNotification('Faltantes Despachados', `Se enviaron los productos faltantes del pedido ${folioTxt}. Revisa la caja entrante.`);
    }
  }

  if ((data.estado === 'recibida' || data.estado === 'cerrada_con_faltantes') && (data.reporteFaltantes?.length > 0 || data.resolucionFaltantes)) {
    const isForMe = canUserDispatch(data, activeUser);
    if (isForMe) {
      markEventAsNotified(notifKey);
      const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
      const msg = data.estado === 'cerrada_con_faltantes'
        ? `${fromTxt} finalizó la recepción de faltantes con observaciones. El pedido quedó cerrado.`
        : `${fromTxt} confirmó la recepción de faltantes del pedido ${folioTxt}.`;
      showNotification(data.estado === 'cerrada_con_faltantes' ? 'Recepción Finalizada' : 'Faltantes Entregados', msg);
    }
  }
}

function notifySolicitudDocChanges(snap) {
  snap.docChanges().forEach(change => {
    if (change.type !== 'added' && change.type !== 'modified') return;
    processSingleSolicitudDocNotification(change.doc, change.type);
  });
}

function ensureGlobalSolicitudesSubscription() {
  if (globalSolicitudesUnsub || !isFirebaseConfigured) return;

  try {
    const qActive = query(collection(db, 'solicitudes'), where('estado', 'in', ACTIVE_ESTADOS));

    let activeReady = false;
    let activeFromCache = true;

    const emitCombined = () => {
      if (!activeReady) return;

      const combinedMap = new Map();
      extraResolvedDocsMap.forEach((docSnap, id) => combinedMap.set(id, docSnap));
      recentDocsMap.forEach((docSnap, id) => combinedMap.set(id, docSnap));
      activeDocsMap.forEach((docSnap, id) => combinedMap.set(id, docSnap));

      if (isInitialSolicitudesLoad) {
        combinedMap.forEach((d) => {
          const data = typeof d.data === 'function' ? d.data() : d;
          if (data && data.estado) {
            knownDocStates.set(d.id, data.estado);
            markEventAsNotified(`solicitud_${d.id}_${data.estado}`);
          }
        });
        isInitialSolicitudesLoad = false;
      }

      const isFromCache = activeFromCache;
      const { validItems } = reconcileRemoteSolicitudes(combinedMap.values(), isFromCache, (ids) => {
        transferService.purgeEmptyDrafts(ids);
      });

      cachedSolicitudesList = validItems;
      saveLocalSolicitudes(validItems);

      activeSolicitudesCallbacks.forEach(cb => {
        try {
          cb(validItems);
        } catch (e) {
          console.warn('Error en callback de solicitudes:', e);
        }
      });

      if (!isFromCache) {
        transferService.syncOfflineOrders();
      }
    };

    emitSolicitudesCombinedFn = emitCombined;

    const handleSubError = (err) => {
      console.warn('Fallback a almacenamiento local de solicitudes en Firebase:', err);
      const fallback = getLocalSolicitudes();
      activeSolicitudesCallbacks.forEach(cb => {
        try {
          cb(fallback);
        } catch (_) {}
      });
    };

    const unsubActive = onSnapshot(
      qActive,
      { includeMetadataChanges: true },
      (snap) => {
        if (!isInitialSolicitudesLoad) {
          notifySolicitudDocChanges(snap);
          snap.docChanges().forEach((change) => {
            if (change.type === 'removed') {
              const docId = change.doc.id;
              getDoc(doc(db, 'solicitudes', docId)).then((freshSnap) => {
                if (freshSnap.exists()) {
                  extraResolvedDocsMap.set(docId, freshSnap);
                  if (recentDocsMap.has(docId)) {
                    recentDocsMap.set(docId, freshSnap);
                  }
                  processSingleSolicitudDocNotification(freshSnap, 'modified');
                } else {
                  extraResolvedDocsMap.delete(docId);
                  recentDocsMap.delete(docId);
                }
                emitCombined();
              }).catch(() => {});
            }
          });
        }
        activeDocsMap.clear();
        snap.docs.forEach((d) => activeDocsMap.set(d.id, d));
        activeFromCache = Boolean(snap.metadata?.fromCache);
        activeReady = true;
        emitCombined();
      },
      handleSubError
    );

    globalSolicitudesUnsub = () => {
      try { unsubActive(); } catch (_) {}
    };
  } catch (err) {
    console.warn('Error iniciando suscripción global de solicitudes en Firebase:', err);
  }
}

export const transferService = {
  getLocalSolicitudes() {
    return cachedSolicitudesList || getLocalSolicitudes();
  },

  getLocalDrafts() {
    return getLocalDrafts();
  },

  flushPendingDraftsOnLogout() {
    try {
      const userKey = getActiveDraftOwnerKey();
      if (!userKey) return;
      const pendingDraftMap = loadPendingDraftSyncMap(userKey);
      const localDraftsById = new Map(getLocalDrafts(userKey).map(d => [d.id, d]));

      pendingDraftTimers.forEach((timerId, id) => {
        clearTimeout(timerId);
        pendingDraftTimers.delete(id);
        const draftObj = localDraftsById.get(id);
        if (draftObj) {
          flushDraftToCloud(id, draftObj, { immediate: true, force: true });
        }
      });

      pendingDraftMap.forEach((_, id) => {
        const draftObj = localDraftsById.get(id);
        if (draftObj) {
          flushDraftToCloud(id, draftObj, { immediate: true, force: true });
        } else {
          clearDraftPendingSync(id, Infinity, userKey);
        }
      });
    } catch (_) {}
  },

  resetSolicitudesSubscription() {
    if (globalSolicitudesUnsub) {
      try {
        globalSolicitudesUnsub();
      } catch (_) {}
      globalSolicitudesUnsub = null;
    }
    if (globalDispatchDraftsUnsub) {
      try {
        globalDispatchDraftsUnsub();
      } catch (_) {}
      globalDispatchDraftsUnsub = null;
    }
    userDraftSubscriptions.forEach((entry) => {
      if (entry.unsub) {
        try {
          entry.unsub();
        } catch (_) {}
      }
    });
    userDraftSubscriptions.clear();
    activeDispatchDraftCallbacks.clear();
    activeSolicitudesCallbacks.clear();
    recentDocsMap.clear();
    activeDocsMap.clear();
    extraResolvedDocsMap.clear();
    recentHistoryLoadedInSession = false;
    recentHistoryLoadPromise = null;
    emitSolicitudesCombinedFn = null;
    if (usersSubUnsubFn) {
      try { usersSubUnsubFn(); } catch (_) {}
      usersSubUnsubFn = null;
    }
    usersSubscribed = false;
    isInitialSolicitudesLoad = true;
    cachedSolicitudesList = null;
    cachedDraftsList = null;
    cachedDispatchDraftsList = null;
    cachedPendingDraftSyncMap = null;
    cachedDraftOwnerKey = '';
    cachedActiveUser = null;
    knownDocStates.clear();
    remoteHasPendingMap.clear();
    inFlightWrites.clear();
    inFlightDraftWrites.clear();
    lastSyncedDraftSigs.clear();
    remoteBorradoresIds.clear();
    pendingDraftTimers.forEach((timerId) => clearTimeout(timerId));
    pendingDraftTimers.clear();
    pendingPocaTimers.forEach((timerId) => clearTimeout(timerId));
    pendingPocaTimers.clear();
    if (pendingSyncRetryTimer) {
      clearInterval(pendingSyncRetryTimer);
      pendingSyncRetryTimer = null;
    }
  },

  async deleteEmptyDraft(solicitudId) {
    if (!solicitudId) return;
    cancelDraftFirestoreWrite(solicitudId);
    markDraftAsDeleted(solicitudId);
    clearDraftPendingSync(solicitudId, Infinity);
    inFlightDraftWrites.delete(solicitudId);
    lastSyncedDraftSigs.delete(solicitudId);
    remoteBorradoresIds.delete(solicitudId);

    const existingSol = getLocalSolicitudes().find(s => s.id === solicitudId);
    const hasActiveNonDraftOrder = Boolean(existingSol && existingSol.estado && existingSol.estado !== 'borrador');
    removeLocalDraftById(solicitudId);

    if (isFirebaseConfigured) {
      deleteDoc(doc(db, 'borradores_solicitudes', solicitudId))
        .catch(err => console.warn('Error eliminando borrador vacío en borradores_solicitudes:', err));

      // Solo limpiar de solicitudes si era un borrador heredado (nunca tocar órdenes enviadas)
      if (!hasActiveNonDraftOrder && existingSol?.estado === 'borrador') {
        markSolicitudAsDeleted(solicitudId);
        inFlightWrites.delete(solicitudId);
        clearSolicitudPendingSync(solicitudId, Infinity);
        deleteDoc(doc(db, 'solicitudes', solicitudId))
          .catch(err => console.warn('Error eliminando borrador vacío heredado:', err));
      }
    }
  },

  async purgeEmptyDrafts(ids) {
    if (!ids || ids.length === 0) return;
    ids.forEach(id => {
      cancelDraftFirestoreWrite(id);
      markDraftAsDeleted(id);
      markSolicitudAsDeleted(id);
      clearDraftPendingSync(id, Infinity);
      inFlightWrites.delete(id);
      inFlightDraftWrites.delete(id);
      clearSolicitudPendingSync(id, Infinity);
      removeLocalDraftById(id);
    });

    if (isFirebaseConfigured) {
      ids.forEach(id => {
        deleteDoc(doc(db, 'borradores_solicitudes', id)).catch(() => {});
        deleteDoc(doc(db, 'solicitudes', id))
          .catch(e => console.warn('Error purgando borrador basura de Firebase (offline):', id, e));
      });
    }
  },

  isRecentHistoryLoaded() {
    return recentHistoryLoadedInSession;
  },

  async ensureRecentSolicitudesLoaded(options = {}) {
    const force = Boolean(options?.force);
    if (recentHistoryLoadedInSession && !force) {
      return { loaded: true, items: cachedSolicitudesList || getLocalSolicitudes() };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { loaded: recentHistoryLoadedInSession, items: cachedSolicitudesList || getLocalSolicitudes() };
    }
    if (!isFirebaseConfigured || !db) {
      return { loaded: recentHistoryLoadedInSession, items: cachedSolicitudesList || getLocalSolicitudes() };
    }
    if (recentHistoryLoadPromise && !force) {
      return recentHistoryLoadPromise;
    }

    const task = (async () => {
      let timeoutId = null;
      try {
        const qRecent = query(collection(db, 'solicitudes'), orderBy('fecha', 'desc'), limit(SOLICITUDES_RECENT_LIMIT));
        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('FIREBASE_HISTORY_TIMEOUT')), 5500);
        });
        const snap = await Promise.race([getDocs(qRecent), timeoutPromise]);
        recentDocsMap.clear();
        snap.docs.forEach((d) => {
          recentDocsMap.set(d.id, d);
          const data = d.data();
          if (data && data.estado && !knownDocStates.has(d.id)) {
            knownDocStates.set(d.id, data.estado);
            markEventAsNotified(`solicitud_${d.id}_${data.estado}`);
          }
        });
        const isFromCache = Boolean(snap.metadata?.fromCache);
        if (!isFromCache) {
          recentHistoryLoadedInSession = true;
        }

        if (emitSolicitudesCombinedFn) {
          emitSolicitudesCombinedFn();
        } else {
          const combined = new Map();
          extraResolvedDocsMap.forEach((d, id) => combined.set(id, d));
          recentDocsMap.forEach((d, id) => combined.set(id, d));
          activeDocsMap.forEach((d, id) => combined.set(id, d));
          const { validItems } = reconcileRemoteSolicitudes(combined.values(), isFromCache, (ids) => {
            this.purgeEmptyDrafts(ids);
          });
          cachedSolicitudesList = validItems;
          saveLocalSolicitudes(validItems);
          activeSolicitudesCallbacks.forEach(cb => {
            try { cb(validItems); } catch (_) {}
          });
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('erp_solicitudes_history_loaded', {
            detail: { loaded: recentHistoryLoadedInSession }
          }));
        }
        return { loaded: recentHistoryLoadedInSession, items: cachedSolicitudesList || getLocalSolicitudes() };
      } catch (err) {
        if (err?.message !== 'FIREBASE_HISTORY_TIMEOUT') {
          console.warn('Error cargando historial reciente de solicitudes:', err);
        }
        return { loaded: recentHistoryLoadedInSession, items: cachedSolicitudesList || getLocalSolicitudes() };
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (recentHistoryLoadPromise === task) {
          recentHistoryLoadPromise = null;
        }
      }
    })();

    recentHistoryLoadPromise = task;
    return task;
  },

  async refreshSolicitudes() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return getLocalSolicitudes();
    }

    if (isFirebaseConfigured) {
      let timeoutId = null;
      try {
        const qActive = query(collection(db, 'solicitudes'), where('estado', 'in', ACTIVE_ESTADOS));
        const includeRecent = recentHistoryLoadedInSession;
        const qRecent = includeRecent
          ? query(collection(db, 'solicitudes'), orderBy('fecha', 'desc'), limit(SOLICITUDES_REFRESH_LIMIT))
          : null;

        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('FIREBASE_REFRESH_TIMEOUT')), 4500);
        });

        let activeSnap = null;
        let recentSnap = null;
        if (qRecent) {
          [recentSnap, activeSnap] = await Promise.race([
            Promise.all([getDocs(qRecent), getDocs(qActive)]),
            timeoutPromise
          ]);
        } else {
          activeSnap = await Promise.race([getDocs(qActive), timeoutPromise]);
        }

        const combinedDocsMap = new Map();
        extraResolvedDocsMap.forEach((d, id) => combinedDocsMap.set(id, d));
        if (recentSnap) {
          recentDocsMap.clear();
          recentSnap.docs.forEach((d) => {
            recentDocsMap.set(d.id, d);
            combinedDocsMap.set(d.id, d);
          });
        } else {
          recentDocsMap.forEach((d, id) => combinedDocsMap.set(id, d));
        }
        activeDocsMap.clear();
        activeSnap.docs.forEach((d) => {
          activeDocsMap.set(d.id, d);
          combinedDocsMap.set(d.id, d);
        });

        const isFromCache = Boolean(activeSnap.metadata?.fromCache || recentSnap?.metadata?.fromCache);
        const { validItems } = reconcileRemoteSolicitudes(combinedDocsMap.values(), isFromCache, (ids) => {
          this.purgeEmptyDrafts(ids);
        });

        cachedSolicitudesList = validItems;
        saveLocalSolicitudes(validItems);
        if (!isFromCache) {
          this.syncOfflineOrders({ force: true });
        }
        return validItems;
      } catch (err) {
        if (err?.message !== 'FIREBASE_REFRESH_TIMEOUT') {
          console.warn('Error al verificar nuevas solicitudes en Firebase:', err);
        }
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    }
    return getLocalSolicitudes();
  },

  subscribeSolicitudes(onUpdate, userParam = null) {
    if (userParam && userParam.username) {
      cachedActiveUser = userParam;
    }

    const initial = cachedSolicitudesList || getLocalSolicitudes();
    if (initial && initial.length >= 0) {
      try {
        onUpdate(initial);
      } catch (_) {}
    }

    activeSolicitudesCallbacks.add(onUpdate);

    ensureGlobalSolicitudesSubscription();

    return () => {
      activeSolicitudesCallbacks.delete(onUpdate);
    };
  },

  /**
   * Suscripción acotada a `borradores_solicitudes` únicamente para los borradores del usuario actual
   * mientras SolicitarModule está montado. Reconcilia por draftUpdatedAt sin pisar ediciones locales recientes.
   */
  subscribeUserDrafts(currentUser, onUpdate) {
    const rawUsername = String(currentUser?.username || '').trim();
    const userKey = rawUsername.toLowerCase();
    if (!userKey || typeof onUpdate !== 'function') return () => {};

    const filterForUser = (drafts) =>
      (drafts || []).filter(
        d => !isDirectDispatch(d) && (d.usuarioSolicitante || '').toLowerCase().trim() === userKey
      );

    try {
      onUpdate(filterForUser(getLocalDrafts()));
    } catch (_) {}

    let entry = userDraftSubscriptions.get(userKey);
    if (!entry) {
      entry = { callbacks: new Set(), unsub: null };
      userDraftSubscriptions.set(userKey, entry);
    }
    entry.callbacks.add(onUpdate);

    if (!entry.unsub && isFirebaseConfigured && auth?.currentUser) {
      const qUserDrafts = query(
        collection(db, 'borradores_solicitudes'),
        where('usuarioSolicitante', '==', rawUsername)
      );
      entry.unsub = onSnapshot(
        qUserDrafts,
        { includeMetadataChanges: true },
        (snap) => {
          const isFromCache = Boolean(snap.metadata?.fromCache);
          const deletedDraftIds = getDeletedDraftsIds();
          const deletedSolIds = getDeletedSolicitudesIds();
          const pendingMap = loadPendingDraftSyncMap();
          const localAll = getLocalDrafts();
          const localById = new Map(localAll.map(d => [d.id, d]));
          const sentOrdersMap = new Map(
            getLocalSolicitudes()
              .filter(s => s.estado && s.estado !== 'borrador')
              .map(s => [s.id, s])
          );

          const remoteUserMap = new Map();
          snap.docs.forEach(d => {
            const data = { id: d.id, ...d.data(), estado: 'borrador' };
            if (deletedDraftIds.has(d.id) || deletedSolIds.has(d.id) || sentOrdersMap.has(d.id)) {
              if (!isFromCache && isFirebaseConfigured) {
                deleteDoc(doc(db, 'borradores_solicitudes', d.id)).catch(() => {});
              }
              return;
            }
            if (!Array.isArray(data.items) || data.items.length === 0) {
              return;
            }
            remoteBorradoresIds.add(d.id);
            remoteUserMap.set(d.id, data);
          });

          const nextAll = [];
          const processedIds = new Set();

          // Mantener borradores de otros tipos/usuarios en local intactos
          for (const loc of localAll) {
            const locOwner = (loc.usuarioSolicitante || '').toLowerCase().trim();
            if (isDirectDispatch(loc) || locOwner !== userKey) {
              nextAll.push(loc);
              processedIds.add(loc.id);
              continue;
            }
            if (sentOrdersMap.has(loc.id)) {
              processedIds.add(loc.id);
              continue;
            }
            const rem = remoteUserMap.get(loc.id);
            if (!rem) {
              if (pendingMap.has(loc.id) || isFromCache || loc.legacyFromSolicitudes) {
                nextAll.push(loc);
                if (!isFromCache && pendingMap.has(loc.id) && !pendingDraftTimers.has(loc.id)) {
                  flushDraftToCloud(loc.id, loc);
                }
              }
              processedIds.add(loc.id);
              continue;
            }

            const localTs = Number(loc.draftUpdatedAt || new Date(loc.fecha || 0).getTime() || 0);
            const remoteTs = Number(rem.draftUpdatedAt || new Date(rem.fecha || 0).getTime() || 0);
            if (pendingMap.has(loc.id) || localTs > remoteTs) {
              nextAll.push(loc);
              if (!isFromCache && !pendingDraftTimers.has(loc.id)) {
                flushDraftToCloud(loc.id, loc);
              }
            } else {
              lastSyncedDraftSigs.set(rem.id, computeDraftContentSignature(rem));
              nextAll.push(rem);
            }
            processedIds.add(loc.id);
          }

          remoteUserMap.forEach((rem, id) => {
            if (!processedIds.has(id)) {
              lastSyncedDraftSigs.set(id, computeDraftContentSignature(rem));
              nextAll.push(rem);
            }
          });

          saveLocalDrafts(nextAll);
        },
        (err) => {
          console.warn('Error en suscripción de borradores de usuario:', err);
        }
      );
    }

    return () => {
      const currentEntry = userDraftSubscriptions.get(userKey);
      if (!currentEntry) return;
      currentEntry.callbacks.delete(onUpdate);
      if (currentEntry.callbacks.size === 0) {
        if (currentEntry.unsub) {
          try {
            currentEntry.unsub();
          } catch (_) {}
        }
        userDraftSubscriptions.delete(userKey);
      }
    };
  },

  /**
   * Suscripción acotada a `borradores_solicitudes` exclusivamente mientras DespacharModule
   * o DespachoDirectoModal están montados (monitoreo en vivo sin cargar al resto del ERP).
   */
  subscribeDispatchDrafts(onUpdate) {
    if (typeof onUpdate !== 'function') return () => {};

    try {
      onUpdate(getLocalDrafts());
    } catch (_) {}

    activeDispatchDraftCallbacks.add(onUpdate);

    if (!globalDispatchDraftsUnsub && isFirebaseConfigured && auth?.currentUser) {
      globalDispatchDraftsUnsub = onSnapshot(
        collection(db, 'borradores_solicitudes'),
        { includeMetadataChanges: true },
        (snap) => {
          const isFromCache = Boolean(snap.metadata?.fromCache);
          const deletedDraftIds = getDeletedDraftsIds();
          const deletedSolIds = getDeletedSolicitudesIds();
          const pendingMap = loadPendingDraftSyncMap();
          const localAll = getLocalDrafts();
          const sentOrdersMap = new Map(
            getLocalSolicitudes()
              .filter(s => s.estado && s.estado !== 'borrador')
              .map(s => [s.id, s])
          );

          const remoteMap = new Map();
          snap.docs.forEach(d => {
            const data = { id: d.id, ...d.data(), estado: 'borrador' };
            if (deletedDraftIds.has(d.id) || deletedSolIds.has(d.id) || sentOrdersMap.has(d.id)) {
              if (!isFromCache && isFirebaseConfigured) {
                deleteDoc(doc(db, 'borradores_solicitudes', d.id)).catch(() => {});
              }
              return;
            }
            if (!Array.isArray(data.items) || data.items.length === 0) return;
            remoteBorradoresIds.add(d.id);
            remoteMap.set(d.id, data);
          });

          const nextOwnLocal = [];
          const nextDispatchView = [];
          const processedIds = new Set();
          const currentUserKey = getActiveDraftOwnerKey();

          for (const loc of localAll) {
            if (sentOrdersMap.has(loc.id)) {
              processedIds.add(loc.id);
              continue;
            }
            const rem = remoteMap.get(loc.id);
            if (!rem) {
              if (pendingMap.has(loc.id) || isFromCache || loc.legacyFromSolicitudes) {
                nextOwnLocal.push(loc);
                nextDispatchView.push(loc);
                if (!isFromCache && pendingMap.has(loc.id) && !pendingDraftTimers.has(loc.id)) {
                  flushDraftToCloud(loc.id, loc);
                }
              }
              processedIds.add(loc.id);
              continue;
            }
            const localTs = Number(loc.draftUpdatedAt || new Date(loc.fecha || 0).getTime() || 0);
            const remoteTs = Number(rem.draftUpdatedAt || new Date(rem.fecha || 0).getTime() || 0);
            const chosen = (pendingMap.has(loc.id) || localTs > remoteTs) ? loc : rem;
            nextOwnLocal.push(chosen);
            nextDispatchView.push(chosen);
            processedIds.add(loc.id);
          }

          remoteMap.forEach((rem, id) => {
            if (!processedIds.has(id)) {
              nextDispatchView.push(rem);
              if (currentUserKey && getDraftOwnerKeyFromObj(rem) === currentUserKey) {
                nextOwnLocal.push(rem);
              }
            }
          });

          cachedDispatchDraftsList = nextDispatchView;
          saveLocalDrafts(nextOwnLocal);
          activeDispatchDraftCallbacks.forEach(cb => {
            try {
              cb(nextDispatchView);
            } catch (_) {}
          });
        },
        (err) => {
          console.warn('Error en monitoreo en vivo de borradores:', err);
        }
      );
    }

    return () => {
      activeDispatchDraftCallbacks.delete(onUpdate);
      if (activeDispatchDraftCallbacks.size === 0 && globalDispatchDraftsUnsub) {
        try {
          globalDispatchDraftsUnsub();
        } catch (_) {}
        globalDispatchDraftsUnsub = null;
      }
    };
  },

  async getActiveDraft(username) {
    if (!username) return null;
    const targetUser = String(username).toLowerCase().trim();
    const drafts = getLocalDrafts();
    const fromDrafts = drafts.find(s =>
      s.estado === 'borrador' &&
      !isDirectDispatch(s) &&
      !(typeof s.observaciones === 'string' && s.observaciones.startsWith('Pedido despachado sin haber sido solicitado')) &&
      (s.usuarioSolicitante || '').toLowerCase().trim() === targetUser &&
      s.items && s.items.length > 0
    );
    if (fromDrafts) return fromDrafts;

    const legacyList = getLocalSolicitudes();
    return legacyList.find(s =>
      s.estado === 'borrador' &&
      !isDirectDispatch(s) &&
      !(typeof s.observaciones === 'string' && s.observaciones.startsWith('Pedido despachado sin haber sido solicitado')) &&
      (s.usuarioSolicitante || '').toLowerCase().trim() === targetUser &&
      s.items && s.items.length > 0
    ) || null;
  },

  async saveDraft(solicitud, options = {}) {
    if (!solicitud || isDirectDispatch(solicitud)) {
      return null;
    }

    const existingSent = solicitud?.id
      ? getLocalSolicitudes().find(s => s.id === solicitud.id && s.estado && s.estado !== 'borrador')
      : null;
    if (existingSent) {
      return existingSent;
    }

    if (!solicitud.items || solicitud.items.length === 0) {
      if (solicitud && solicitud.id) {
        await this.deleteEmptyDraft(solicitud.id);
      }
      return null;
    }

    if (solicitud.id) {
      unmarkSolicitudAsDeleted(solicitud.id);
      unmarkDraftAsDeleted(solicitud.id);
    }

    const nowMs = Date.now();
    const docData = {
      id: solicitud.id,
      folio: solicitud.folio || '',
      sucursalOrigen: solicitud.sucursalOrigen || '',
      sucursalOrigenId: solicitud.sucursalOrigenId || '',
      areaOrigen: solicitud.areaOrigen || '',
      areaOrigenId: solicitud.areaOrigenId || '',
      sucursalDestino: solicitud.sucursalDestino || '',
      sucursalDestinoId: solicitud.sucursalDestinoId || '',
      areaDestino: solicitud.areaDestino || '',
      areaDestinoId: solicitud.areaDestinoId || '',
      usuarioSolicitante: solicitud.usuarioSolicitante || '',
      solicitanteNombre: solicitud.solicitanteNombre || '',
      usuarioDestino: solicitud.usuarioDestino || '',
      observaciones: solicitud.observaciones || '',
      motivo: solicitud.motivo || solicitud.observaciones || '',
      notas: solicitud.notas || solicitud.observaciones || '',
      esTransferenciaInterna: Boolean(solicitud.esTransferenciaInterna || (solicitud.sucursalOrigen && solicitud.sucursalOrigen === solicitud.sucursalDestino)),
      estado: 'borrador',
      solicitada: false,
      solicitado: false,
      estadoSolicitud: 'borrador',
      despachada: false,
      despachado: false,
      atendida: false,
      atendido: false,
      estadoDespacho: 'pendiente',
      recibida: false,
      recibido: false,
      enTransito: false,
      estadoRecepcion: 'pendiente',
      fecha: solicitud.fecha || new Date(nowMs).toISOString(),
      draftUpdatedAt: nowMs,
      items: solicitud.items || []
    };

    const drafts = getLocalDrafts();
    const idx = drafts.findIndex(s => s.id === docData.id);
    let updated;
    if (idx >= 0) {
      updated = [...drafts];
      updated[idx] = docData;
    } else {
      updated = [docData, ...drafts];
    }
    saveLocalDrafts(updated);

    if (Array.isArray(docData.items) && docData.items.length > 0) {
      catalogService.saveBatchToCleanCatalog(docData.items).catch(() => {});
    }

    scheduleDraftFirestoreWrite(docData.id, docData, { immediate: Boolean(options?.immediate) });

    return docData;
  },

  async sendSolicitud(solicitud) {
    if (!solicitud || !solicitud.items || solicitud.items.length === 0) return null;

    const solicitudId = solicitud.id || ('sol-' + Date.now());
    const now = new Date().toISOString();

    const ownerKey = getDraftOwnerKeyFromObj(solicitud);
    cancelDraftFirestoreWrite(solicitudId);
    markDraftAsDeleted(solicitudId, ownerKey);
    clearDraftPendingSync(solicitudId, Infinity, ownerKey);
    inFlightDraftWrites.delete(solicitudId);
    lastSyncedDraftSigs.delete(solicitudId);
    remoteBorradoresIds.delete(solicitudId);
    removeLocalDraftById(solicitudId);

    if (solicitudId) {
      unmarkSolicitudAsDeleted(solicitudId);
    }

    const isDirect = isDirectDispatch(solicitud);
    const docData = {
      ...solicitud,
      id: solicitudId,
      folio: solicitud.folio || '',
      sucursalOrigen: solicitud.sucursalOrigen || '',
      sucursalOrigenId: solicitud.sucursalOrigenId || '',
      areaOrigen: solicitud.areaOrigen || '',
      areaOrigenId: solicitud.areaOrigenId || '',
      sucursalDestino: solicitud.sucursalDestino || '',
      sucursalDestinoId: solicitud.sucursalDestinoId || '',
      areaDestino: solicitud.areaDestino || '',
      areaDestinoId: solicitud.areaDestinoId || '',
      usuarioSolicitante: solicitud.usuarioSolicitante || '',
      solicitanteNombre: solicitud.solicitanteNombre || solicitud.usuarioSolicitante || '',
      usuarioDestino: solicitud.usuarioDestino || '',
      esTransferenciaInterna: Boolean(
        solicitud.esTransferenciaInterna ||
        (solicitud.sucursalOrigen && solicitud.sucursalDestino && solicitud.sucursalOrigen.toLowerCase() === solicitud.sucursalDestino.toLowerCase())
      ),
      estado: 'enviada',
      solicitada: true,
      solicitado: true,
      estadoSolicitud: 'solicitada',
      fechaSolicitud: now,
      despachada: false,
      despachado: false,
      estadoDespacho: 'pendiente',
      fechaDespacho: null,
      usuarioDespacho: null,
      atendida: false,
      atendido: false,
      estadoAtencion: 'pendiente',
      fechaAtencion: null,
      usuarioAtencion: null,
      recibida: false,
      recibido: false,
      enTransito: false,
      estadoRecepcion: 'pendiente',
      fechaRecepcion: null,
      usuarioRecepcion: null,
      observaciones: solicitud.observaciones || solicitud.motivo || '',
      motivo: solicitud.motivo || solicitud.observaciones || '',
      notas: solicitud.notas || solicitud.observaciones || '',
      fecha: solicitud.fecha || now,
      fechaEnvio: now,
      items: (solicitud.items || []).map(item => {
        if (!item?.esExtra && !isDirect) {
          const safeQty = resolveSafeRequestedQty(item?.cantidadSolicitada, resolveSafeRequestedQty(item?.cantidad, 1, false), false);
          return {
            ...item,
            cantidadSolicitada: safeQty,
            cantidadDespachada: safeQty,
            solicitado: true,
            despachado: false,
            atendido: false,
            recibido: false
          };
        }
        return {
          ...item,
          solicitado: true,
          despachado: false,
          atendido: false,
          recibido: false
        };
      })
    };

    const list = getLocalSolicitudes();
    const idx = list.findIndex(s => s.id === docData.id);
    let updated;
    if (idx >= 0) {
      updated = [...list];
      updated[idx] = docData;
    } else {
      updated = [docData, ...list];
    }
    saveLocalSolicitudes(updated);

    undismissNotification(`tr-env-${solicitudId}`);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('erp_notifications_updated'));
    }

    if (Array.isArray(docData.items) && docData.items.length > 0) {
      catalogService.saveBatchToCleanCatalog(docData.items).catch(() => {});
    }

    playOrderSuccessSound();

    queueFirestoreWrite(solicitudId, docData, { deleteDraftInBatch: true });

    return docData;
  },

  async submitSolicitud(solicitudId) {
    if (!solicitudId) return false;
    const list = getLocalSolicitudes();
    const draftExisting = getLocalDrafts().find(d => d.id === solicitudId);
    const existing = list.find(s => s.id === solicitudId) || draftExisting;
    const ownerKey = getDraftOwnerKeyFromObj(existing);

    cancelDraftFirestoreWrite(solicitudId);
    markDraftAsDeleted(solicitudId, ownerKey);
    clearDraftPendingSync(solicitudId, Infinity, ownerKey);
    inFlightDraftWrites.delete(solicitudId);
    lastSyncedDraftSigs.delete(solicitudId);
    remoteBorradoresIds.delete(solicitudId);
    const nowIso = new Date().toISOString();
    const isDirect = isDirectDispatch(existing);
    const normalizedItems = Array.isArray(existing?.items)
      ? existing.items.map(item => {
          if (!item?.esExtra && !isDirect) {
            const safeQty = resolveSafeRequestedQty(item?.cantidadSolicitada, resolveSafeRequestedQty(item?.cantidad, 1, false), false);
            return {
              ...item,
              cantidadSolicitada: safeQty,
              cantidadDespachada: safeQty,
              solicitado: true,
              despachado: false,
              atendido: false,
              recibido: false
            };
          }
          return item;
        })
      : existing?.items;

    const updateData = {
      estado: 'enviada',
      solicitada: true,
      solicitado: true,
      estadoSolicitud: 'solicitada',
      fechaSolicitud: existing?.fechaSolicitud || nowIso,
      despachada: false,
      despachado: false,
      estadoDespacho: 'pendiente',
      atendida: false,
      atendido: false,
      estadoAtencion: 'pendiente',
      recibida: false,
      recibido: false,
      enTransito: false,
      estadoRecepcion: 'pendiente',
      fechaEnvio: nowIso,
      ...(normalizedItems ? { items: normalizedItems } : {})
    };
    const fullPayload = existing ? { ...existing, ...updateData } : { id: solicitudId, ...updateData };

    removeLocalDraftById(solicitudId);
    unmarkSolicitudAsDeleted(solicitudId);

    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? { ...s, ...updateData } : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    queueFirestoreWrite(solicitudId, fullPayload, { deleteDraftInBatch: true });
    return true;
  },

  async toggleItemAtendido(solicitudId, itemIndex, explicitValue = undefined, fullItems = null) {
    const list = getLocalSolicitudes();
    let currentItems = fullItems;
    let newEstado = 'en_despacho';

    const updatedList = list.map(s => {
      if (s.id === solicitudId) {
        const baseItems = fullItems
          ? [...fullItems]
          : normalizeItemsOnDispatchStart(s, [...(s.items || [])]);
        const items = fullItems
          ? baseItems.map((it, idx) => (idx === itemIndex || it?.esExtra || s.estado !== 'enviada' || isDirectDispatch(s))
              ? it
              : (() => {
                  const safeQty = resolveSafeRequestedQty(it?.cantidadSolicitada, resolveSafeRequestedQty(it?.cantidad, 1, false), false);
                  return { ...it, cantidadSolicitada: safeQty, cantidadDespachada: safeQty };
                })())
          : baseItems;
        if (!fullItems && items[itemIndex]) {
          const newVal = explicitValue !== undefined ? explicitValue : !items[itemIndex].atendido;
          items[itemIndex] = { ...items[itemIndex], atendido: newVal };
        }
        currentItems = items;
        newEstado = s.estado === 'enviada' ? 'en_despacho' : s.estado;
        return { ...s, items, estado: newEstado };
      }
      return s;
    });

    saveLocalSolicitudes(updatedList);

    if (currentItems) {
      const target = updatedList.find(s => s.id === solicitudId);
      const fullPayload = target || { id: solicitudId, items: currentItems, estado: newEstado };
      queueFirestoreWrite(solicitudId, fullPayload);
    }
    return true;
  },

  async updateItemDespachoQty(solicitudId, itemIndex, cantidadDespachada, motivoAjuste = undefined, fullItems = null) {
    const list = getLocalSolicitudes();
    let currentItems = fullItems;
    let newEstado = 'en_despacho';

    const updatedList = list.map(s => {
      if (s.id === solicitudId) {
        const baseItems = fullItems
          ? [...fullItems]
          : normalizeItemsOnDispatchStart(s, [...(s.items || [])]);
        const items = fullItems
          ? baseItems.map((it, idx) => (idx === itemIndex || it?.esExtra || s.estado !== 'enviada' || isDirectDispatch(s))
              ? it
              : (() => {
                  const safeQty = resolveSafeRequestedQty(it?.cantidadSolicitada, resolveSafeRequestedQty(it?.cantidad, 1, false), false);
                  return { ...it, cantidadSolicitada: safeQty, cantidadDespachada: safeQty };
                })())
          : baseItems;
        if (!fullItems && items[itemIndex]) {
          const shouldAtendido = Number(cantidadDespachada) > 0 ? true : items[itemIndex].atendido;
          items[itemIndex] = {
            ...items[itemIndex],
            cantidadDespachada,
            atendido: shouldAtendido,
            ...(motivoAjuste !== undefined ? { motivoAjusteDespacho: motivoAjuste, motivo: motivoAjuste } : {})
          };
        }
        currentItems = items;
        newEstado = s.estado === 'enviada' ? 'en_despacho' : s.estado;
        return { ...s, items, estado: newEstado };
      }
      return s;
    });

    saveLocalSolicitudes(updatedList);

    if (currentItems) {
      const target = updatedList.find(s => s.id === solicitudId);
      const fullPayload = target || { id: solicitudId, items: currentItems, estado: newEstado };
      queueFirestoreWrite(solicitudId, fullPayload);
    }
    return true;
  },

  async addExtraItem(solicitudId, extraItem) {
    if (!solicitudId) return false;
    const newItem = {
      codigo: extraItem.codigo,
      descripcion: extraItem.descripcion,
      cantidadSolicitada: 0,
      cantidadDespachada: Number(extraItem.cantidad || 1),
      esExtra: true,
      atendido: true,
      esRelacionado: Boolean(extraItem.esRelacionado),
      codigoRelacionado: extraItem.codigoRelacionado || ''
    };

    if (extraItem?.codigo && extraItem?.descripcion) {
      catalogService.saveToCleanCatalog(extraItem.codigo, extraItem.descripcion).catch(() => {});
    }

    const list = getLocalSolicitudes();
    let target = null;
    const updatedList = list.map(s => {
      if (s.id === solicitudId) {
        target = { ...s, items: [...(s.items || []), newItem] };
        return target;
      }
      return s;
    });
    saveLocalSolicitudes(updatedList);

    if (target) {
      queueFirestoreWrite(solicitudId, target);
    }
    return true;
  },
  
  async removeExtraItem(solicitudId, itemIndex, fullItems = null) {
    if (!solicitudId) return false;
    const list = getLocalSolicitudes();
    let target = null;
    const updatedList = list.map(s => {
      if (s.id === solicitudId) {
        let items;
        if (Array.isArray(fullItems)) {
          items = [...fullItems];
        } else {
          items = [...(s.items || [])];
          if (items[itemIndex] && items[itemIndex].esExtra) {
            items.splice(itemIndex, 1);
          }
        }
        target = { ...s, items };
        return target;
      }
      return s;
    });
    saveLocalSolicitudes(updatedList);

    if (target) {
      queueFirestoreWrite(solicitudId, target);
    }
    return true;
  },

  async updateExtraItemQty(solicitudId, itemIndex, newQty, fullItems = null) {
    if (!solicitudId) return false;
    const qty = Number(newQty);
    if (qty <= 0) {
      return this.removeExtraItem(solicitudId, itemIndex);
    }

    const list = getLocalSolicitudes();
    let target = null;
    const updatedList = list.map(s => {
      if (s.id === solicitudId) {
        let items;
        if (Array.isArray(fullItems)) {
          items = [...fullItems];
        } else {
          items = [...(s.items || [])];
          if (items[itemIndex] && items[itemIndex].esExtra) {
            items[itemIndex] = { ...items[itemIndex], cantidadDespachada: qty };
          }
        }
        target = { ...s, items };
        return target;
      }
      return s;
    });
    saveLocalSolicitudes(updatedList);

    if (target) {
      queueFirestoreWrite(solicitudId, target);
    }
    return true;
  },

  async completeSolicitud(solicitudId, folio = null, dispatchDetails = null) {
    if (!solicitudId) return false;

    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    const nowIso = new Date().toISOString();

    const updateData = {
      estado: 'completada',
      solicitada: true,
      solicitado: true,
      despachada: true,
      despachado: true,
      estadoDespacho: 'despachada',
      atendida: true,
      atendido: true,
      estadoAtencion: 'atendida',
      fechaAtencion: nowIso,
      fechaDespacho: nowIso,
      enTransito: true,
      recibida: false,
      recibido: false,
      estadoRecepcion: 'pendiente'
    };
    if (folio) {
      updateData.folio = folio;
    }
    if (dispatchDetails) {
      if (dispatchDetails.items) {
        updateData.items = dispatchDetails.items.map(it => ({
          ...it,
          solicitado: true,
          atendido: true,
          despachado: true,
          recibido: false
        }));
      }
      if (dispatchDetails.ajustesDespacho) {
        updateData.ajustesDespacho = dispatchDetails.ajustesDespacho;
      }
      if (dispatchDetails.usuarioDespachador) {
        updateData.usuarioDespachador = dispatchDetails.usuarioDespachador;
        updateData.usuarioDespacho = dispatchDetails.usuarioDespachador;
        updateData.usuarioAtencion = dispatchDetails.usuarioDespachador;
      }
      if (dispatchDetails.observacionesDespacho !== undefined) {
        updateData.observacionesDespacho = String(dispatchDetails.observacionesDespacho || '').trim();
      }
      if (Array.isArray(dispatchDetails.pocaExistencia)) {
        updateData.pocaExistencia = dispatchDetails.pocaExistencia;
      }
    }

    cancelPocaFirestoreWrite(solicitudId);

    const fullPayload = existing ? { ...existing, ...updateData } : { id: solicitudId, ...updateData };
    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? fullPayload : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    queueFirestoreWrite(solicitudId, fullPayload);
    return true;
  },

  async createDirectDispatch(dispatchData) {
    const dispatchId = dispatchData.id || ('disp-' + Date.now());
    const ownerKey = getDraftOwnerKeyFromObj(dispatchData);
    cancelDraftFirestoreWrite(dispatchId);
    markDraftAsDeleted(dispatchId, ownerKey);
    clearDraftPendingSync(dispatchId, Infinity, ownerKey);
    inFlightDraftWrites.delete(dispatchId);
    lastSyncedDraftSigs.delete(dispatchId);
    remoteBorradoresIds.delete(dispatchId);
    removeLocalDraftById(dispatchId);

    if (dispatchData.id) {
      unmarkSolicitudAsDeleted(dispatchData.id);
    }
    const nowIso = new Date().toISOString();
    const docData = {
      id: dispatchId,
      folio: dispatchData.folio || '',
      sucursalOrigen: dispatchData.sucursalOrigen || '',
      sucursalOrigenId: dispatchData.sucursalOrigenId || '',
      areaOrigen: dispatchData.areaOrigen || '',
      areaOrigenId: dispatchData.areaOrigenId || '',
      sucursalDestino: dispatchData.sucursalDestino || dispatchData.sucursalReceptora || '',
      sucursalDestinoId: dispatchData.sucursalDestinoId || dispatchData.sucursalReceptoraId || '',
      areaDestino: dispatchData.areaDestino || dispatchData.areaReceptora || '',
      areaDestinoId: dispatchData.areaDestinoId || dispatchData.areaReceptoraId || '',
      sucursalReceptora: dispatchData.sucursalReceptora || dispatchData.sucursalDestino || '',
      sucursalReceptoraId: dispatchData.sucursalReceptoraId || dispatchData.sucursalDestinoId || '',
      areaReceptora: dispatchData.areaReceptora || dispatchData.areaDestino || '',
      areaReceptoraId: dispatchData.areaReceptoraId || dispatchData.areaDestinoId || '',
      sucursalDespachadora: dispatchData.sucursalDespachadora || dispatchData.sucursalOrigen || '',
      sucursalDespachadoraId: dispatchData.sucursalDespachadoraId || dispatchData.sucursalOrigenId || '',
      areaDespachadora: dispatchData.areaDespachadora || dispatchData.areaOrigen || '',
      areaDespachadoraId: dispatchData.areaDespachadoraId || dispatchData.areaOrigenId || '',
      tipo: 'despacho_directo',
      usuarioSolicitante: '',
      solicitanteNombre: '',
      usuarioDestino: dispatchData.usuarioDestino || '',
      usuarioDespacho: dispatchData.usuarioDespacho || '',
      usuarioAtencion: dispatchData.usuarioDespacho || '',
      esTransferenciaInterna: Boolean(
        dispatchData.esTransferenciaInterna ||
        (dispatchData.sucursalOrigen && dispatchData.sucursalDestino && dispatchData.sucursalOrigen === dispatchData.sucursalDestino)
      ),
      estado: 'completada',
      solicitada: true,
      solicitado: true,
      estadoSolicitud: 'solicitada',
      fechaSolicitud: nowIso,
      despachada: true,
      despachado: true,
      estadoDespacho: 'despachada',
      atendida: true,
      atendido: true,
      estadoAtencion: 'atendida',
      fechaAtencion: nowIso,
      enTransito: true,
      recibida: false,
      recibido: false,
      estadoRecepcion: 'pendiente',
      fechaRecepcion: null,
      usuarioRecepcion: null,
      sinSolicitud: true,
      esDespachoDirecto: true,
      observaciones: dispatchData.observaciones || 'Pedido despachado sin haber sido solicitado',
      observacionesDespacho: String(dispatchData.observacionesDespacho || dispatchData.motivo || dispatchData.notas || '').trim(),
      motivo: dispatchData.motivo || dispatchData.observaciones || '',
      notas: dispatchData.notas || '',
      fecha: nowIso,
      fechaDespacho: nowIso,
      items: (dispatchData.items || []).map(item => ({
        codigo: item.codigo,
        descripcion: item.descripcion,
        cantidadSolicitada: 0,
        cantidadDespachada: Number(item.cantidad || item.cantidadDespachada || 1),
        solicitado: true,
        atendido: true,
        despachado: true,
        recibido: false,
        esExtra: false,
        esRelacionado: Boolean(item.esRelacionado),
        codigoRelacionado: item.codigoRelacionado || ''
      }))
    };

    const list = getLocalSolicitudes();
    const idx = list.findIndex(s => s.id === docData.id);
    let updated;
    if (idx >= 0) {
      updated = [...list];
      updated[idx] = docData;
    } else {
      updated = [docData, ...list];
    }
    saveLocalSolicitudes(updated);

    playOrderSuccessSound();

    if (Array.isArray(docData.items) && docData.items.length > 0) {
      catalogService.saveBatchToCleanCatalog(docData.items).catch(() => {});
    }

    queueFirestoreWrite(docData.id, docData, { deleteDraftInBatch: Boolean(dispatchData.id) });

    return docData;
  },

  async saveDirectDispatchDraft(draft, options = {}) {
    const existingSent = draft?.id
      ? getLocalSolicitudes().find(s => s.id === draft.id && s.estado && s.estado !== 'borrador')
      : null;
    if (existingSent) {
      return existingSent;
    }

    if (!draft || !draft.items || draft.items.length === 0) {
      if (draft && draft.id) {
        await this.deleteEmptyDraft(draft.id);
      }
      return null;
    }

    if (draft.id) {
      unmarkSolicitudAsDeleted(draft.id);
      unmarkDraftAsDeleted(draft.id);
    }

    const nowMs = Date.now();
    const docData = {
      id: draft.id || ('disp-draft-' + nowMs),
      folio: draft.folio || '',
      sucursalOrigen: draft.sucursalOrigen || '',
      sucursalOrigenId: draft.sucursalOrigenId || '',
      areaOrigen: draft.areaOrigen || '',
      areaOrigenId: draft.areaOrigenId || '',
      sucursalDestino: draft.sucursalDestino || draft.sucursalReceptora || '',
      sucursalDestinoId: draft.sucursalDestinoId || draft.sucursalReceptoraId || '',
      areaDestino: draft.areaDestino || draft.areaReceptora || '',
      areaDestinoId: draft.areaDestinoId || draft.areaReceptoraId || '',
      sucursalReceptora: draft.sucursalReceptora || draft.sucursalDestino || '',
      sucursalReceptoraId: draft.sucursalReceptoraId || draft.sucursalDestinoId || '',
      areaReceptora: draft.areaReceptora || draft.areaDestino || '',
      areaReceptoraId: draft.areaReceptoraId || draft.areaDestinoId || '',
      sucursalDespachadora: draft.sucursalDespachadora || draft.sucursalOrigen || '',
      sucursalDespachadoraId: draft.sucursalDespachadoraId || draft.sucursalOrigenId || '',
      areaDespachadora: draft.areaDespachadora || draft.areaOrigen || '',
      areaDespachadoraId: draft.areaDespachadoraId || draft.areaOrigenId || '',
      tipo: 'despacho_directo',
      usuarioSolicitante: '',
      solicitanteNombre: '',
      usuarioDestino: draft.usuarioDestino || '',
      usuarioDespacho: draft.usuarioDespacho || '',
      esTransferenciaInterna: Boolean(
        draft.esTransferenciaInterna ||
        (draft.sucursalOrigen && draft.sucursalDestino && draft.sucursalOrigen === draft.sucursalDestino)
      ),
      estado: 'borrador',
      sinSolicitud: true,
      esDespachoDirecto: true,
      observaciones: draft.observaciones || 'Pedido despachado sin haber sido solicitado',
      observacionesDespacho: String(draft.observacionesDespacho || draft.motivo || draft.notas || '').trim(),
      notas: draft.notas || '',
      fecha: draft.fecha || new Date(nowMs).toISOString(),
      draftUpdatedAt: nowMs,
      items: (draft.items || []).map(item => ({
        codigo: item.codigo,
        descripcion: item.descripcion,
        cantidadSolicitada: 0,
        cantidadDespachada: Number(item.cantidad || item.cantidadDespachada || 1),
        atendido: true,
        esExtra: false,
        esRelacionado: Boolean(item.esRelacionado),
        codigoRelacionado: item.codigoRelacionado || ''
      }))
    };

    if (Array.isArray(docData.items) && docData.items.length > 0) {
      catalogService.saveBatchToCleanCatalog(docData.items).catch(() => {});
    }

    const drafts = getLocalDrafts();
    const idx = drafts.findIndex(s => s.id === docData.id);
    let updated;
    if (idx >= 0) {
      updated = [...drafts];
      updated[idx] = docData;
    } else {
      updated = [docData, ...drafts];
    }
    saveLocalDrafts(updated);

    scheduleDraftFirestoreWrite(docData.id, docData, { immediate: Boolean(options?.immediate) });

    return docData;
  },

  async updateFolio(solicitudId, folio) {
    if (!solicitudId) return;
    const cleanFolio = folio || '';
    const updateData = { folio: cleanFolio };

    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    if (existing && (existing.folio || '') === cleanFolio) {
      return true;
    }
    saveLocalSolicitudes(list.map(s => s.id === solicitudId ? { ...s, ...updateData } : s));

    const fullPayload = existing ? { ...existing, ...updateData } : { id: solicitudId, ...updateData };
    queueFirestoreWrite(solicitudId, fullPayload);
    return true;
  },

  async updateDispatchObservaciones(solicitudId, observacionesDespacho) {
    if (!solicitudId) return;
    const cleanObs = String(observacionesDespacho || '');
    const updateData = { observacionesDespacho: cleanObs };

    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    if (existing && (existing.observacionesDespacho || '') === cleanObs) {
      return true;
    }
    saveLocalSolicitudes(list.map(s => s.id === solicitudId ? { ...s, ...updateData } : s));

    const fullPayload = existing ? { ...existing, ...updateData } : { id: solicitudId, ...updateData };
    queueFirestoreWrite(solicitudId, fullPayload);
    return true;
  },

  async updatePocaExistencia(solicitudId, pocaExistencia = [], options = {}) {
    if (!solicitudId) return false;
    const normalized = Array.isArray(pocaExistencia) ? pocaExistencia : [];
    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);

    const prevSig = JSON.stringify((existing?.pocaExistencia || []).map(i => String(i?.codigo || '')));
    const nextSig = JSON.stringify(normalized.map(i => String(i?.codigo || '')));
    if (prevSig === nextSig && !options?.flush) {
      return true;
    }

    const updatedOrder = existing
      ? { ...existing, pocaExistencia: normalized }
      : { id: solicitudId, pocaExistencia: normalized };
    saveLocalSolicitudes(
      existing
        ? list.map(s => s.id === solicitudId ? updatedOrder : s)
        : [updatedOrder, ...list]
    );

    if (options?.flush) {
      cancelPocaFirestoreWrite(solicitudId);
      queueFirestoreWrite(solicitudId, updatedOrder);
    } else {
      markSolicitudPendingSync(solicitudId, Date.now());
      schedulePocaFirestoreWrite(solicitudId);
    }
    return true;
  },

  flushPocaExistenciaWrite(solicitudId) {
    if (!solicitudId) return;
    if (pendingPocaTimers.has(solicitudId)) {
      cancelPocaFirestoreWrite(solicitudId);
      const localLatest = getLocalSolicitudes().find(s => s.id === solicitudId);
      if (localLatest) {
        queueFirestoreWrite(solicitudId, localLatest);
      }
    }
  },

  async updateReceivingProgress(solicitudId, progressData = {}) {
    if (!solicitudId) return false;
    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    if (!existing) return false;

    const recepcionProgreso = {
      ...(existing.recepcionProgreso || {}),
      checkedItems: progressData.checkedItems !== undefined ? progressData.checkedItems : (existing.recepcionProgreso?.checkedItems || {}),
      receivedQuantities: progressData.receivedQuantities !== undefined ? progressData.receivedQuantities : (existing.recepcionProgreso?.receivedQuantities || {}),
      checkedNewFaltantes: progressData.checkedNewFaltantes !== undefined ? progressData.checkedNewFaltantes : (existing.recepcionProgreso?.checkedNewFaltantes || {}),
      newFaltantesQuantities: progressData.newFaltantesQuantities !== undefined ? progressData.newFaltantesQuantities : (existing.recepcionProgreso?.newFaltantesQuantities || {}),
      updatedAt: new Date().toISOString()
    };

    let updatedItems = existing.items ? [...existing.items] : [];
    if (Array.isArray(progressData.items)) {
      updatedItems = progressData.items;
    } else if (progressData.checkedItems || progressData.receivedQuantities || progressData.itemObservations) {
      const checked = recepcionProgreso.checkedItems;
      const quantities = recepcionProgreso.receivedQuantities;
      updatedItems = updatedItems.map((it, idx) => {
        const expected = Number(it.cantidadDespachada || it.cantidadSolicitada || it.cantidad || 1);
        const qty = quantities[idx] !== undefined ? Number(quantities[idx]) : (it.cantidadRecibida !== undefined && Number(it.cantidadRecibida) >= 0 ? Number(it.cantidadRecibida) : expected);
        const obs = progressData.itemObservations?.[idx] !== undefined ? progressData.itemObservations[idx] : it.observacionRecepcion;
        return {
          ...it,
          recibido: checked[idx] !== undefined ? Boolean(checked[idx]) : Boolean(it.recibido),
          cantidadRecibida: qty,
          ...(obs !== undefined ? { observacionRecepcion: obs } : {})
        };
      });
    }

    const updatedOrder = {
      ...existing,
      items: updatedItems,
      recepcionProgreso
    };

    const updatedList = list.map(s => s.id === solicitudId ? updatedOrder : s);
    saveLocalSolicitudes(updatedList);

    queueFirestoreWrite(solicitudId, updatedOrder);
    return true;
  },

  async receiveSolicitud(solicitudId, faltantes = [], itemsActualizados = null, usuarioReceptor = '') {
    if (!solicitudId) return false;
    const estado = faltantes.length > 0 ? 'recibida_incompleta' : 'recibida';
    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    const nowIso = new Date().toISOString();

    let finalItems = itemsActualizados;
    if (!finalItems && existing?.items) {
      finalItems = existing.items.map(it => ({
        ...it,
        recibido: true,
        atendido: true,
        cantidadRecibida: it.cantidadDespachada ?? it.cantidadSolicitada ?? 1
      }));
    }

    const updateData = {
      estado,
      atendida: true,
      atendido: true,
      recibida: true,
      recibido: true,
      enTransito: false,
      estadoRecepcion: estado,
      reporteFaltantes: faltantes,
      fechaRecepcion: nowIso,
      usuarioReceptor: usuarioReceptor || existing?.usuarioReceptor || '',
      usuarioRecepcion: usuarioReceptor || existing?.usuarioReceptor || '',
      ...(finalItems ? { items: finalItems } : {})
    };
    const fullPayload = existing ? { ...existing, ...updateData } : { id: solicitudId, ...updateData };
    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? fullPayload : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    if (faltantes.length > 0) {
      undismissNotification(`tr-falt-${solicitudId}`);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('erp_notifications_updated'));
      }
    }

    queueFirestoreWrite(solicitudId, fullPayload);
    return true;
  },

  async receiveWithDiscrepancies(solicitudId, discrepancyPayload = {}) {
    if (!solicitudId) return false;
    const {
      discrepancias = [],
      observaciones = '',
      usuarioReceptor = '',
      itemsActualizados = null
    } = discrepancyPayload;

    const faltantes = discrepancias
      .filter(d => d.tipo === 'faltante' || d.tipo === 'ausencia_total')
      .map(d => ({
        codigo: d.codigo,
        descripcion: d.descripcion,
        cantidadSolicitada: d.cantidadEsperada,
        cantidadDespachada: d.cantidadEsperada,
        cantidadRecibida: d.cantidadRecibida,
        cantidadFaltante: Math.abs(d.diferencia),
        esAusenciaTotal: d.tipo === 'ausencia_total',
        observacion: d.observacion || '',
        motivoRecepcion: d.observacion || '',
        motivo: d.observacion || '',
        esRelacionado: Boolean(d.esRelacionado),
        codigoRelacionado: d.codigoRelacionado || ''
      }));

    const extras = discrepancias
      .filter(d => d.tipo === 'extra')
      .map(d => ({
        codigo: d.codigo,
        descripcion: d.descripcion,
        cantidadEsperada: d.cantidadEsperada,
        cantidadRecibida: d.cantidadRecibida,
        cantidadExtra: d.diferencia,
        observacion: d.observacion || '',
        motivoRecepcion: d.observacion || '',
        motivo: d.observacion || '',
        esRelacionado: Boolean(d.esRelacionado),
        codigoRelacionado: d.codigoRelacionado || ''
      }));

    const estado = faltantes.length > 0 ? 'recibida_incompleta' : 'recibida';
    const nowIso = new Date().toISOString();

    const updatePayload = {
      estado,
      atendida: true,
      atendido: true,
      recibida: true,
      recibido: true,
      enTransito: false,
      estadoRecepcion: estado,
      fechaRecepcion: nowIso,
      usuarioReceptor: usuarioReceptor || '',
      usuarioRecepcion: usuarioReceptor || '',
      observacionesRecepcion: observaciones || '',
      reporteFaltantes: faltantes,
      reporteDiscrepancias: {
        fecha: nowIso,
        usuarioReceptor: usuarioReceptor || '',
        observaciones: observaciones || '',
        discrepancias: discrepancias.map(d => ({
          ...d,
          observacion: d.observacion || '',
          motivoRecepcion: d.observacion || ''
        })),
        totalFaltantes: faltantes.reduce((sum, f) => sum + (f.cantidadFaltante || 0), 0),
        totalExtras: extras.reduce((sum, e) => sum + (e.cantidadExtra || 0), 0),
        resuelto: false
      },
      fechaReporteFaltantes: nowIso
    };

    if (Array.isArray(itemsActualizados) && itemsActualizados.length > 0) {
      updatePayload.items = itemsActualizados.map(it => ({
        ...it,
        recibido: true,
        atendido: true
      }));
    }

    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    const fullPayload = existing ? { ...existing, ...updatePayload } : { id: solicitudId, ...updatePayload };
    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? fullPayload : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    undismissNotification(`tr-falt-${solicitudId}`);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('erp_notifications_updated'));
    }

    queueFirestoreWrite(solicitudId, fullPayload);
    return true;
  },

  async resolveReporteFaltantes(solicitudId, resolutionData) {
    if (!solicitudId) return false;
    const hasDispatchedItems = resolutionData?.itemsResolucion?.some(
      i => i.despachado && Number(i.cantidadDespachada || 0) > 0
    );
    const nuevoEstado = hasDispatchedItems ? 'faltantes_despachados' : 'cerrada_con_faltantes';

    const currentSol = getLocalSolicitudes().find(s => s.id === solicitudId);

    const updatePayload = {
      estado: nuevoEstado,
      enTransito: Boolean(hasDispatchedItems),
      recibida: !hasDispatchedItems,
      recibido: !hasDispatchedItems,
      estadoRecepcion: hasDispatchedItems ? 'pendiente' : 'cerrada_con_faltantes',
      resolucionFaltantes: {
        fechaResolucion: new Date().toISOString(),
        usuarioResolucion: resolutionData.usuarioResolucion || '',
        folioEnvio: resolutionData.folioEnvio || '',
        notas: resolutionData.notas || '',
        itemsResolucion: resolutionData.itemsResolucion || []
      },
      fechaDespachoFaltantes: hasDispatchedItems ? new Date().toISOString() : null
    };

    if (currentSol?.reporteDiscrepancias) {
      updatePayload.reporteDiscrepancias = {
        ...currentSol.reporteDiscrepancias,
        resuelto: true,
        fechaResolucion: new Date().toISOString(),
        usuarioResolucion: resolutionData.usuarioResolucion || ''
      };
    }

    const list = getLocalSolicitudes();
    const fullPayload = currentSol ? { ...currentSol, ...updatePayload } : { id: solicitudId, ...updatePayload };
    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? fullPayload : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    queueFirestoreWrite(solicitudId, fullPayload);

    dismissNotification(`tr-falt-${solicitudId}`);

    return true;
  },

  async receiveFaltantes(solicitudId, receptionData = {}) {
    if (!solicitudId) return false;
    const itemsAunFaltantes = receptionData.itemsAunFaltantes || [];
    const reReportToBodega = Boolean(receptionData.reReportToBodega && itemsAunFaltantes.length > 0);
    const nuevoEstado = itemsAunFaltantes.length === 0
      ? 'recibida'
      : (reReportToBodega ? 'recibida_incompleta' : 'cerrada_con_faltantes');

    const list = getLocalSolicitudes();
    const existing = list.find(s => s.id === solicitudId);
    const nowIso = new Date().toISOString();

    const updatedItems = (existing?.items || []).map(it => {
      const recItem = receptionData.itemsRecibidos?.find(r => r.codigo && it.codigo && String(r.codigo) === String(it.codigo));
      const aunFaltItem = itemsAunFaltantes.find(af => af.codigo && it.codigo && String(af.codigo) === String(it.codigo));

      const prevRec = Number(it.cantidadRecibida ?? 0);
      const newRec = recItem ? Number(recItem.cantidadRecibida || 0) : 0;
      const totalRec = recItem !== undefined ? prevRec + newRec : prevRec;
      const obs = aunFaltItem?.observacion || recItem?.observacion || it.observacionRecepcion || '';

      return {
        ...it,
        recibido: true,
        atendido: true,
        cantidadRecibida: recItem !== undefined ? totalRec : it.cantidadRecibida,
        observacionRecepcion: obs || it.observacionRecepcion || ''
      };
    });

    const updatePayload = {
      estado: nuevoEstado,
      atendida: true,
      atendido: true,
      recibida: true,
      recibido: true,
      enTransito: false,
      estadoRecepcion: nuevoEstado,
      fechaRecepcion: nowIso,
      items: updatedItems
    };

    if (reReportToBodega) {
      const resolucionesPrevias = Array.isArray(existing?.resolucionesPrevias)
        ? [...existing.resolucionesPrevias]
        : [];
      if (existing?.resolucionFaltantes) {
        resolucionesPrevias.push(existing.resolucionFaltantes);
      }

      const nuevoReporteFaltantes = itemsAunFaltantes.map(af => ({
        codigo: af.codigo,
        descripcion: af.descripcion,
        cantidadSolicitada: af.cantidadSolicitada || af.cantidadEsperadaReenvio || af.cantidadAunFaltante,
        cantidadDespachada: af.cantidadEsperadaReenvio || af.cantidadAunFaltante,
        cantidadRecibida: af.cantidadRecibidaReenvio || 0,
        cantidadFaltante: af.cantidadAunFaltante,
        diferencia: -af.cantidadAunFaltante,
        observacion: af.observacion || af.motivoRecepcion || '',
        motivo: af.observacion || af.motivoRecepcion || '',
        esRelacionado: Boolean(af.esRelacionado),
        codigoRelacionado: af.codigoRelacionado || ''
      }));

      const notasSucursal = receptionData.notas || itemsAunFaltantes.map(af => af.observacion).filter(Boolean).join('; ') || existing?.observacionesRecepcion || '';

      updatePayload.resolucionesPrevias = resolucionesPrevias;
      updatePayload.resolucionFaltantes = null;
      updatePayload.reporteFaltantes = nuevoReporteFaltantes;
      updatePayload.fechaReporteFaltantes = nowIso;
      updatePayload.observacionesRecepcion = notasSucursal;
      updatePayload.reporteDiscrepancias = {
        ...(existing?.reporteDiscrepancias || {}),
        fechaReporte: nowIso,
        usuarioReceptor: receptionData.usuarioRecepcion || existing?.reporteDiscrepancias?.usuarioReceptor || 'sucursal',
        observaciones: notasSucursal,
        resuelto: false
      };
      updatePayload.reReenvioRequerido = true;

      undismissNotification(`tr-falt-${solicitudId}`);
      dismissNotification(`tr-falt-env-${solicitudId}`);
    } else {
      updatePayload.recepcionFaltantes = {
        fechaRecepcion: nowIso,
        usuarioRecepcion: receptionData.usuarioRecepcion || '',
        itemsRecibidos: receptionData.itemsRecibidos || [],
        itemsAunFaltantes: itemsAunFaltantes,
        notas: receptionData.notas || ''
      };

      dismissNotification(`tr-falt-env-${solicitudId}`);
      dismissNotification(`tr-falt-${solicitudId}`);
    }

    dismissNotification(`tr-comp-${solicitudId}`);

    const fullPayload = existing ? { ...existing, ...updatePayload } : { id: solicitudId, ...updatePayload };
    const updatedList = list.some(s => s.id === solicitudId)
      ? list.map(s => s.id === solicitudId ? fullPayload : s)
      : [fullPayload, ...list];
    saveLocalSolicitudes(updatedList);

    playOrderSuccessSound();

    queueFirestoreWrite(solicitudId, fullPayload);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('erp_notifications_updated'));
    }

    return true;
  },

  async deleteDraft(solicitudId, currentUser) {
    if (!solicitudId) throw new Error('ID de solicitud requerido.');

    const localDraft = getLocalDrafts().find(d => d.id === solicitudId);
    const localSol = getLocalSolicitudes().find(s => s.id === solicitudId);
    if (localSol && localSol.estado && localSol.estado !== 'borrador') {
      throw new Error('Está estrictamente prohibido eliminar transferencias que no sean borradores.');
    }

    let targetObj = localDraft || localSol || null;
    let shouldDeleteLegacyFromSolicitudes = Boolean(localSol && localSol.estado === 'borrador');

    if (isFirebaseConfigured && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      let timeoutId = null;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('FIREBASE_GET_TIMEOUT')), 1500);
        });
        const [draftSnap, solSnap] = await Promise.race([
          Promise.all([
            getDoc(doc(db, 'borradores_solicitudes', solicitudId)),
            getDoc(doc(db, 'solicitudes', solicitudId))
          ]),
          timeoutPromise
        ]);
        if (solSnap && solSnap.exists()) {
          const solData = solSnap.data();
          if (solData?.estado && solData.estado !== 'borrador') {
            throw new Error('Está estrictamente prohibido eliminar transferencias que no sean borradores.');
          }
          if (solData?.estado === 'borrador') {
            shouldDeleteLegacyFromSolicitudes = true;
            if (!targetObj) targetObj = solData;
          }
        }
        if (!targetObj && draftSnap && draftSnap.exists()) {
          targetObj = draftSnap.data();
        }
      } catch (e) {
        if (e?.message?.includes('estrictamente prohibido')) {
          throw e;
        }
        if (e?.message !== 'FIREBASE_GET_TIMEOUT') {
          console.warn('Error leyendo borrador para eliminación:', e);
        }
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    }

    if (targetObj) {
      if (targetObj.estado && targetObj.estado !== 'borrador') {
        throw new Error('Está estrictamente prohibido eliminar transferencias que no sean borradores.');
      }

      const adminRoles = ['admin', 'administrador'];
      const currentRoles = Array.isArray(currentUser?.roles) ? currentUser.roles.map(r => String(r).toLowerCase()) : [];
      const currentUserName = (currentUser?.username || '').toLowerCase().trim();
      const isAdmin =
        currentUserName === 'administrador' ||
        currentRoles.some(r => adminRoles.includes(r));
      const solOwner = (
        isDirectDispatch(targetObj)
          ? (targetObj.usuarioDespacho || targetObj.usuarioSolicitante || '')
          : (targetObj.usuarioSolicitante || '')
      ).toLowerCase().trim();
      const isOwner = solOwner === currentUserName;

      if (!isAdmin && !isOwner) {
        throw new Error('Solo el creador original o el Administrador pueden eliminar este borrador.');
      }
    }

    cancelDraftFirestoreWrite(solicitudId);
    markDraftAsDeleted(solicitudId);
    clearDraftPendingSync(solicitudId, Infinity);
    inFlightDraftWrites.delete(solicitudId);
    lastSyncedDraftSigs.delete(solicitudId);
    remoteBorradoresIds.delete(solicitudId);
    removeLocalDraftById(solicitudId);

    if (isFirebaseConfigured) {
      deleteDoc(doc(db, 'borradores_solicitudes', solicitudId))
        .catch(err => console.warn('Error eliminando borrador en borradores_solicitudes (offline):', err));

      // Solo borrar en solicitudes si se confirmó que existe ahí como borrador heredado
      if (shouldDeleteLegacyFromSolicitudes) {
        markSolicitudAsDeleted(solicitudId);
        inFlightWrites.delete(solicitudId);
        clearSolicitudPendingSync(solicitudId, Infinity);
        deleteDoc(doc(db, 'solicitudes', solicitudId))
          .catch(err => console.warn('Error eliminando borrador heredado en solicitudes (offline):', err));
      }
    }

    return true;
  },

  calculateTransferNotifications(solicitudes = [], currentUser = null) {
    if (!currentUser || !Array.isArray(solicitudes)) return [];

    const username = (currentUser.username || '').toLowerCase().trim();
    const notifs = [];

    solicitudes.forEach(s => {
      if (!s || s.estado === 'borrador') return;

      const solFolio = s.folio || 'Sin Folio';
      const itemsCount = s.items?.length || 0;
      const { recipientSede, recipientArea, dispatchSede, dispatchArea, isDirect } = getTransferParticipants(s);
      const solUser = (s.usuarioSolicitante || '').toLowerCase().trim();

      if (s.estado === 'enviada' || s.estado === 'en_despacho') {
        const isForMe = canUserDispatch(s, currentUser) && solUser !== username;

        if (isForMe) {
          const fromTxt = recipientArea
            ? `${recipientSede} (${recipientArea})`
            : (recipientSede || 'Sucursal');
          const destTxt = dispatchArea ? ` para ${dispatchArea}` : '';
          const isSurtido = s.estado === 'en_despacho';

          notifs.push({
            id: `tr-env-${s.id}`,
            solicitudId: s.id,
            categoria: 'transferencia',
            tipo: 'nueva_solicitud',
            titulo: isSurtido ? `En Surtido: ${fromTxt}` : `Solicitud de ${fromTxt}`,
            subtitulo: `Folio: ${solFolio}`,
            mensaje: isSurtido
              ? `${fromTxt} tiene un pedido en proceso de surtido (${itemsCount} productos)${destTxt}.`
              : `${fromTxt} solicita ${itemsCount} producto(s) para surtido${destTxt}.`,
            fecha: s.fecha || new Date().toISOString(),
            solicitud: s,
            actionScreen: 'despachar',
            actionText: isSurtido ? 'Continuar Despacho' : 'Atender en Despacho'
          });
        }
      }

      if (s.estado === 'completada') {
        const isForMyBranch = canUserReceive(s, currentUser) && (s.usuarioDespacho || '').toLowerCase() !== username;

        if (isForMyBranch) {
          const originSender = dispatchSede
            ? `${dispatchSede}${dispatchArea ? ` (${dispatchArea})` : ''}`
            : (dispatchArea || 'Bodega');

          notifs.push({
            id: `tr-comp-${s.id}`,
            solicitudId: s.id,
            categoria: 'transferencia',
            tipo: 'caja_despachada',
            titulo: isDirect ? `Despacho Directo (${solFolio})` : `Pedido Despachado (${solFolio})`,
            subtitulo: isDirect ? 'Envío sin solicitud previa' : `De: ${originSender}`,
            mensaje: isDirect
              ? `${originSender} envió un pedido directo con ${itemsCount} producto(s) (${solFolio}). Listo para recibir.`
              : `Tu pedido con folio ${solFolio} (${itemsCount} productos) está en camino desde ${originSender}. Listo para recibir.`,
            fecha: s.fechaDespacho || s.fecha || new Date().toISOString(),
            solicitud: s,
            actionScreen: 'recibir',
            actionText: 'Recibir Caja'
          });
        }
      }

      const hasUnresolvedDiscrepancy = Boolean(
        s.estado === 'recibida_incompleta' ||
        (s.reporteFaltantes && s.reporteFaltantes.length > 0 && !s.resolucionFaltantes) ||
        (s.reporteDiscrepancias && !s.reporteDiscrepancias.resuelto && !s.resolucionFaltantes)
      );

      const isAlreadyResolved = Boolean(
        s.resolucionFaltantes ||
        s.estado === 'faltantes_despachados' ||
        s.estado === 'cerrada_con_faltantes' ||
        (s.reporteDiscrepancias && s.reporteDiscrepancias.resuelto === true)
      );

      const isPendienteAtencion = hasUnresolvedDiscrepancy && !isAlreadyResolved;

      if (isPendienteAtencion) {
        const isForMe = canUserDispatch(s, currentUser);

        if (isForMe) {
          const fromTxt = recipientArea
            ? `${recipientSede} (${recipientArea})`
            : (recipientSede || 'Sucursal');

          const hasDiscrepancy = Boolean(s.reporteDiscrepancias);
          const totalFalt = s.reporteDiscrepancias?.totalFaltantes ?? s.reporteFaltantes?.length ?? 0;
          const totalExt = s.reporteDiscrepancias?.totalExtras ?? 0;

          let diffDetails = [];
          if (totalFalt > 0) diffDetails.push(`${totalFalt} faltantes`);
          if (totalExt > 0) diffDetails.push(`${totalExt} extras`);
          const diffSummaryText = diffDetails.length > 0 ? ` (${diffDetails.join(', ')})` : '';

          notifs.push({
            id: `tr-falt-${s.id}`,
            solicitudId: s.id,
            categoria: 'transferencia',
            tipo: 'reporte_faltantes',
            titulo: hasDiscrepancy ? `Discrepancias: ${fromTxt}` : `Faltantes: ${fromTxt}`,
            subtitulo: `Folio: ${solFolio}${diffSummaryText}`,
            mensaje: hasDiscrepancy
              ? `${fromTxt} reportó diferencias en el folio ${solFolio}${diffSummaryText}. Revisa el reporte para aclaración o re-despacho.`
              : `${fromTxt} reportó productos faltantes en el folio ${solFolio}. Requiere re-despacho de faltantes.`,
            fecha: s.reporteDiscrepancias?.fecha || s.fechaReporteFaltantes || s.fecha || new Date().toISOString(),
            solicitud: s,
            actionScreen: 'despachar',
            actionText: hasDiscrepancy ? 'Ver Discrepancias' : 'Revisar Faltantes'
          });
        }
      }

      if (s.estado === 'faltantes_despachados') {
        const isForMyBranch = canUserReceive(s, currentUser);

        if (isForMyBranch) {
          notifs.push({
            id: `tr-falt-env-${s.id}`,
            solicitudId: s.id,
            categoria: 'transferencia',
            tipo: 'faltantes_despachados',
            titulo: `Faltantes en Camino (${solFolio})`,
            subtitulo: `Pedido: ${solFolio}`,
            mensaje: `Se enviaron los productos pendientes del folio ${solFolio}. Revisa la caja entrante.`,
            fecha: s.resolucionFaltantes?.fechaDespacho || s.fechaDespacho || s.fecha || new Date().toISOString(),
            solicitud: s,
            actionScreen: 'recibir',
            actionText: 'Verificar Faltantes'
          });
        }
      }

      if ((s.estado === 'recibida' || s.estado === 'cerrada_con_faltantes') && (s.reporteFaltantes?.length > 0 || s.resolucionFaltantes)) {
        const isForMe = canUserDispatch(s, currentUser);

        if (isForMe) {
          const fromTxt = recipientArea
            ? `${recipientSede} (${recipientArea})`
            : (recipientSede || 'Sucursal');

          const esCerrada = s.estado === 'cerrada_con_faltantes';

          notifs.push({
            id: `tr-falt-entregados-${s.id}`,
            solicitudId: s.id,
            categoria: 'transferencia',
            tipo: 'faltantes_entregados',
            titulo: esCerrada ? `Recepción Cerrada (${solFolio})` : `Faltantes Entregados (${solFolio})`,
            subtitulo: `Confirmado por: ${fromTxt}`,
            mensaje: esCerrada
              ? `${fromTxt} finalizó la recepción de faltantes con observaciones. El pedido ha concluido y fue cerrado.`
              : `${fromTxt} confirmó la recepción de faltantes del pedido ${solFolio}. El pedido ha concluido y fue cerrado con éxito.`,
            fecha: s.recepcionFaltantes?.fechaRecepcion || s.recepcionFaltantes?.fecha || s.fechaRecepcion || s.fecha || new Date().toISOString(),
            solicitud: s,
            actionScreen: 'despachar',
            actionText: 'Ver Detalle'
          });
        }
      }
    });

    const dismissedSet = getDismissedNotifications();
    return notifs
      .filter(n => !dismissedSet.has(n.id))
      .sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
  },

  async syncOfflineOrders(options = {}) {
    if (!isFirebaseConfigured || !auth?.currentUser) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const force = Boolean(options?.force);
    try {
      const localList = getLocalSolicitudes();
      const localById = new Map((localList || []).map(s => [s.id, s]));
      const deletedIds = getDeletedSolicitudesIds();
      const pendingMap = loadPendingSyncMap();

      pendingMap.forEach((_, id) => {
        if (deletedIds.has(id)) {
          clearSolicitudPendingSync(id, Infinity);
          return;
        }
        const order = localById.get(id);
        if (!order) {
          clearSolicitudPendingSync(id, Infinity);
          return;
        }
        if (order.estado === 'borrador' && (!Array.isArray(order.items) || order.items.length === 0)) {
          clearSolicitudPendingSync(id, Infinity);
          return;
        }
        if (pendingDraftTimers.has(id)) {
          return;
        }
        if (!force && pendingPocaTimers.has(id)) {
          return;
        }
        if (!force && remoteHasPendingMap.get(id) === true) {
          return;
        }
        if (!isWriteInFlight(id, IN_FLIGHT_WRITE_TIMEOUT_MS, force)) {
          queueFirestoreWrite(id, order, { force });
        }
      });

      // Sincronizar también borradores locales pendientes del usuario actual hacia borradores_solicitudes
      const pendingDraftMap = loadPendingDraftSyncMap();
      if (pendingDraftMap.size > 0) {
        const deletedDraftIds = getDeletedDraftsIds();
        const pendingCleanupIds = getPendingDraftCleanupSet();
        const localDraftsById = new Map(getLocalDrafts().map(d => [d.id, d]));
        pendingDraftMap.forEach((_, id) => {
          if (pendingDraftTimers.has(id) && !force) return;
          if (deletedDraftIds.has(id) || pendingCleanupIds.has(id) || deletedIds.has(id)) {
            clearDraftPendingSync(id, Infinity);
            return;
          }
          const existingSent = localById.get(id);
          if (existingSent && existingSent.estado && existingSent.estado !== 'borrador') {
            clearDraftPendingSync(id, Infinity);
            return;
          }
          const draftObj = localDraftsById.get(id);
          if (!draftObj) {
            clearDraftPendingSync(id, Infinity);
            return;
          }
          if (force) cancelDraftFirestoreWrite(id);
          flushDraftToCloud(id, draftObj, { force });
        });
      }

      ensurePendingSyncRetryLoop();
    } catch (err) {
      console.warn('[Sync Offline] Error en syncOfflineOrders:', err);
    }
  },

  subscribePendingSync(onUpdate) {
    if (typeof onUpdate !== 'function') return () => {};
    activePendingSyncCallbacks.add(onUpdate);
    try {
      onUpdate(getOperationalPendingSyncMap(), new Map(loadPendingSyncMap()));
    } catch (_) {}
    ensurePendingSyncRetryLoop();
    return () => {
      activePendingSyncCallbacks.delete(onUpdate);
    };
  },

  getOperationalPendingSyncMap() {
    return getOperationalPendingSyncMap();
  },

  getPendingSyncIds() {
    return Array.from(getOperationalPendingSyncMap().keys());
  },

  isPendingSync(solicitudId) {
    if (!solicitudId) return false;
    return getOperationalPendingSyncMap().has(solicitudId);
  },

  canUserViewInSolicitar,
  canUserDispatch,
  canUserReceive,
  canUserViewInRecibirHistory,
  hasTransferAccess,
  hasPendingOfflineTransfers,
  getTransferParticipants,
  formatOrderRequestedBy,
  isDirectDispatch,

  playNotificationSound,
  playCheckSound,
  playOrderSuccessSound,
  playSuccessSound,
  unlockAudioEngine,
  dismissNotification,
  undismissNotification,
  getDismissedNotifications
};

if (typeof window !== 'undefined') {
  const triggerPendingSync = (force = false) => {
    transferService.syncOfflineOrders({ force });
  };

  window.addEventListener('online', () => {
    console.log('[ERP Control] Conexión recuperada. Sincronizando órdenes locales...');
    triggerPendingSync(true);
  });

  window.addEventListener('focus', () => triggerPendingSync(false));

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        triggerPendingSync(false);
      }
    });
  }

  if (typeof navigator !== 'undefined' && navigator.connection && typeof navigator.connection.addEventListener === 'function') {
    navigator.connection.addEventListener('change', () => triggerPendingSync(true));
  }
}

export function formatTransferFolio(solicitud) {
  if (!solicitud) return '';
  if (solicitud.folio && typeof solicitud.folio === 'string' && solicitud.folio.trim()) {
    return solicitud.folio.trim();
  }
  if (solicitud.fecha) {
    try {
      const d = new Date(solicitud.fecha);
      if (!isNaN(d.getTime())) {
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        return `${day}/${month}/${year} ${hours}:${minutes}`;
      }
    } catch {}
  }
  return 'Sin folio';
}
