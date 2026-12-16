/**
 * Servicio Firestore + IndexedDB para sesiones de Inventario Físico multiusuario.
 * Presupuesto estricto:
 * - Cero escrituras durante el escaneo en anaquel.
 * - Un solo onSnapshot por cliente sobre el documento ligero `inventarios/{codigoSesion}`.
 * - Paquete comprimido en `paquete/chunk_{i}` leído una sola vez al unirse y cacheado en IndexedDB.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
  query,
  where,
  limit,
  Bytes
} from 'firebase/firestore';
import { db, auth } from '../../config/firebase';
import {
  gzipJsonPayload,
  gunzipJsonPayload,
  splitIntoChunks,
  concatChunks,
  CHUNK_MAX_BYTES
} from './inventarioCompression';
import { inventarioStorage } from './inventarioStorage';
import {
  buildCompactInventoryPayload,
  buildScopeLettersMap,
  hydrateInventoryPayload
} from './posExcelParser';
import { computeTimingMetrics } from './inventarioConsolidation';

const ACTIVE_SESSION_KEY = 'erp_inv_fisico_active_session';
const HOST_HISTORY_KEY_PREFIX = 'erp_inv_fisico_host_history_';
const closedReportMemCache = new Map();

function getHostHistoryKey(user) {
  const identity = String(user?.username || user?.uid || 'anon')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_');
  return `${HOST_HISTORY_KEY_PREFIX}${identity}`;
}

export function isUserSessionHost(sessionDoc, currentUser) {
  if (!sessionDoc || !currentUser) return false;
  const uid = auth?.currentUser?.uid || currentUser?.uid || '';
  const isAdmin =
    currentUser?.username?.toLowerCase() === 'administrador' ||
    (Array.isArray(currentUser?.roles) && currentUser.roles.includes('admin'));
  if (isAdmin) return true;
  if (uid && sessionDoc.hostUid === uid) return true;
  if (
    currentUser?.username &&
    sessionDoc.creadoPorUsername &&
    currentUser.username.toLowerCase() === String(sessionDoc.creadoPorUsername).toLowerCase()
  ) {
    return true;
  }
  return false;
}

export const COUNT_MODE_LABELS = {
  abierto: 'Conteo abierto',
  ciego: 'Conteo ciego',
  totalmente_ciego: 'Conteo totalmente ciego'
};

export function resolveCountMode(docOrSummary) {
  const mode = docOrSummary?.modoConteo;
  if (mode === 'abierto' || mode === 'ciego' || mode === 'totalmente_ciego') {
    return mode;
  }
  if (docOrSummary?.modoConteoCiego === false) return 'abierto';
  return 'ciego';
}

function buildClosedSummaryItem(docData) {
  if (!docData?.codigoSesion) return null;
  const modoConteo = resolveCountMode(docData);
  return {
    codigoSesion: docData.codigoSesion,
    sucursal: docData.sucursal || '',
    estado: docData.estado || 'cerrada',
    creadoPor: docData.creadoPor || '',
    creadoPorUsername: docData.creadoPorUsername || '',
    hostUid: docData.hostUid || '',
    creadoEn: docData.creadoEn || '',
    cerradoEn: docData.cerradoEn || '',
    cerradoPor: docData.cerradoPor || docData.creadoPor || '',
    modoConteo,
    modoConteoCiego: modoConteo !== 'abierto',
    totalCatalogo: Number(docData.totalCatalogo || 0),
    totalConExistencia: Number(docData.totalConExistencia || 0),
    departamentosIncluidos: docData.departamentosIncluidos || [],
    departamentosExcluidos: docData.departamentosExcluidos || [],
    departamentosTotalPos: Number(docData.departamentosTotalPos || (docData.departamentosIncluidos || []).length || 0),
    alcanceLetras: docData.alcanceLetras || buildScopeLettersMap(docData.bloques)
  };
}

export function canUserAccessInventario(user) {
  if (!user) return false;
  const isRootAdmin = user.username?.toLowerCase() === 'administrador';
  const roles = Array.isArray(user.roles) ? user.roles : [];
  return isRootAdmin || roles.includes('admin') || roles.includes('inventario_fisico');
}

export function normalizeSessionCodeInput(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!clean) return '';
  if (clean.startsWith('INV-')) return clean;
  if (/^\d{4,6}$/.test(clean)) return `INV-${clean}`;
  return clean;
}

function getCurrentAuthUid(currentUser) {
  return auth?.currentUser?.uid || currentUser?.uid || '';
}

function bytesFieldToUint8Array(dataField) {
  if (!dataField) return new Uint8Array(0);
  if (typeof dataField.toUint8Array === 'function') {
    return dataField.toUint8Array();
  }
  if (dataField instanceof Uint8Array) return dataField;
  if (Array.isArray(dataField)) return new Uint8Array(dataField);
  return new Uint8Array(0);
}

export const inventarioService = {
  getSavedActiveSessionCode() {
    try {
      return localStorage.getItem(ACTIVE_SESSION_KEY) || '';
    } catch {
      return '';
    }
  },

  setSavedActiveSessionCode(codigoSesion) {
    try {
      if (codigoSesion) localStorage.setItem(ACTIVE_SESSION_KEY, codigoSesion);
      else localStorage.removeItem(ACTIVE_SESSION_KEY);
    } catch (_) {}
  },

  async generateUniqueSessionCode() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const num = Math.floor(1000 + Math.random() * 9000);
      const code = `INV-${num}`;
      const existing = await getDoc(doc(db, 'inventarios', code));
      if (!existing.exists()) {
        return code;
      }
    }
    const suffix = String(Date.now()).slice(-5);
    return `INV-${suffix}`;
  },

  /**
   * Publica los chunks comprimidos del catálogo POS y crea el documento de sesión.
   */
  async createSession({
    currentUser,
    sucursal,
    modoConteo = 'ciego',
    modoConteoCiego = true,
    parsedResult,
    deptSplitConfig = {},
    selectedDepts = null,
    onProgress
  }) {
    const uid = getCurrentAuthUid(currentUser);
    if (!uid) {
      throw new Error('Tu sesión de Firebase Auth expiró. Vuelve a iniciar sesión.');
    }

    if (onProgress) onProgress({ step: 'Preparando código de sesión...', percent: 10 });
    const codigoSesion = await this.generateUniqueSessionCode();

    if (onProgress) onProgress({ step: 'Empaquetando y comprimiendo catálogo...', percent: 25 });
    const { payload, bloques, stats: filteredStats } = buildCompactInventoryPayload({
      items: parsedResult.items,
      departamentos: parsedResult.departamentos,
      deptSplitConfig,
      selectedDepts
    });

    if (bloques.length === 0) {
      throw new Error('No hay productos en los departamentos o letras seleccionadas.');
    }

    const compressed = await gzipJsonPayload(payload);
    const chunks = splitIntoChunks(compressed, CHUNK_MAX_BYTES);

    // Construir mapa inicial de bloques para el doc ligero
    const bloquesMap = {};
    for (const b of bloques) {
      bloquesMap[b.id] = {
        id: b.id,
        label: b.label,
        dept: b.dept,
        letras: b.letras,
        esperados: b.esperados,
        totalItems: b.totalItems,
        estado: 'disponible',
        asignadoA: '',
        asignadoUid: '',
        asignadoNombre: '',
        ultimoRespaldoEn: null,
        tieneRespaldo: false,
        escaneados: 0
      };
    }

    const allDeptNames = (parsedResult.departamentos || []).map(d => d.departamento || 'Sin departamento');
    const includedSet = new Set(filteredStats.departamentosIncluidos || allDeptNames);
    const departamentosExcluidos = allDeptNames.filter(name => !includedSet.has(name));

    const resolvedMode = resolveCountMode({ modoConteo, modoConteoCiego });
    const sessionRef = doc(db, 'inventarios', codigoSesion);
    const sessionDocData = {
      codigoSesion,
      sucursal: String(sucursal || currentUser?.sede || '').trim(),
      estado: 'activa',
      creadoPor: currentUser?.nombre || currentUser?.username || 'Usuario',
      creadoPorUsername: currentUser?.username || '',
      creadoPorUid: uid,
      hostUid: uid,
      creadoEn: new Date().toISOString(),
      modoConteo: resolvedMode,
      modoConteoCiego: resolvedMode !== 'abierto',
      totalChunks: chunks.length,
      compressedBytes: compressed.byteLength,
      totalCatalogo: filteredStats.totalCatalogo,
      totalConExistencia: filteredStats.totalConExistencia,
      negativeStockCount: filteredStats.negativeStockCount,
      departamentosIncluidos: filteredStats.departamentosIncluidos || allDeptNames,
      departamentosExcluidos,
      departamentosTotalPos: allDeptNames.length,
      alcanceLetras: buildScopeLettersMap(bloquesMap),
      bloques: bloquesMap
    };

    // Guardar documento principal primero para que las reglas de subcolección resuelvan hostUid en write
    await setDoc(sessionRef, sessionDocData);

    // Escribir los chunks en paquete/chunk_{i}
    for (let i = 0; i < chunks.length; i++) {
      if (onProgress) {
        const pct = 35 + Math.round(((i + 1) / Math.max(1, chunks.length)) * 55);
        onProgress({
          step: `Subiendo paquete ${i + 1} de ${chunks.length} (${(chunks[i].byteLength / 1024).toFixed(0)} KB)...`,
          percent: pct
        });
      }
      await setDoc(doc(db, 'inventarios', codigoSesion, 'paquete', `chunk_${i}`), {
        index: i,
        sizeBytes: chunks[i].byteLength,
        data: Bytes.fromUint8Array(chunks[i])
      });
    }

    // Guardar inmediatamente en IndexedDB del anfitrión (0 lecturas futuras a paquete/)
    await inventarioStorage.saveSessionPackage(codigoSesion, payload);
    this.setSavedActiveSessionCode(codigoSesion);

    if (onProgress) onProgress({ step: 'Sesión publicada y lista.', percent: 100 });

    return {
      codigoSesion,
      sessionDoc: sessionDocData,
      hydratedCatalog: hydrateInventoryPayload(payload),
      compressedBytes: compressed.byteLength,
      chunkSizes: chunks.map(c => c.byteLength)
    };
  },

  /**
   * Lee el historial local de sesiones cerradas por el organizador (0 lecturas en Firestore).
   */
  getLocalHostHistory(currentUser) {
    try {
      const raw = localStorage.getItem(getHostHistoryKey(currentUser));
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  saveToLocalHostHistory(currentUser, summary) {
    if (!summary?.codigoSesion) return;
    try {
      const key = getHostHistoryKey(currentUser);
      const current = this.getLocalHostHistory(currentUser);
      const filtered = current.filter(item => item?.codigoSesion !== summary.codigoSesion);
      const next = [summary, ...filtered]
        .sort((a, b) => String(b.cerradoEn || b.creadoEn || '').localeCompare(String(a.cerradoEn || a.creadoEn || '')))
        .slice(0, 50);
      localStorage.setItem(key, JSON.stringify(next));
    } catch (_) {}
  },

  /**
   * Consulta en Firestore las sesiones cerradas organizadas por el usuario (o todas si es Admin),
   * usando filtros de igualdad simple (sin requerir índices compuestos) y sincroniza la caché local.
   */
  async fetchHostClosedSessions(currentUser) {
    const uid = getCurrentAuthUid(currentUser);
    const localList = this.getLocalHostHistory(currentUser);
    if (!uid) return localList;

    const isAdmin =
      currentUser?.username?.toLowerCase() === 'administrador' ||
      (Array.isArray(currentUser?.roles) && currentUser.roles.includes('admin'));

    const q = isAdmin
      ? query(collection(db, 'inventarios'), where('estado', '==', 'cerrada'), limit(40))
      : query(collection(db, 'inventarios'), where('hostUid', '==', uid), limit(40));

    const snap = await getDocs(q);
    const remoteMap = new Map();
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data?.estado !== 'cerrada') return;
      const summary = buildClosedSummaryItem({ ...data, codigoSesion: data.codigoSesion || docSnap.id });
      if (summary) remoteMap.set(summary.codigoSesion, summary);
    });

    for (const item of localList) {
      if (item?.codigoSesion && !remoteMap.has(item.codigoSesion)) {
        remoteMap.set(item.codigoSesion, item);
      }
    }

    const merged = Array.from(remoteMap.values())
      .sort((a, b) => String(b.cerradoEn || b.creadoEn || '').localeCompare(String(a.cerradoEn || a.creadoEn || '')))
      .slice(0, 50);

    try {
      localStorage.setItem(getHostHistoryKey(currentUser), JSON.stringify(merged));
    } catch (_) {}

    return merged;
  },

  /**
   * Une al participante a una sesión existente. Si el paquete ya existe en IndexedDB local,
   * no realiza ninguna lectura a `paquete/`.
   */
  async joinSession(rawCode, onProgress, options = {}) {
    const { allowClosed = false, isRestore = false } = options || {};
    const codigoSesion = normalizeSessionCodeInput(rawCode);
    if (!codigoSesion) {
      throw new Error('Ingresa un código de sesión válido (ej. INV-4829).');
    }

    if (onProgress) onProgress({ step: `Buscando sesión ${codigoSesion}...`, percent: 15 });
    const sessionSnap = await getDoc(doc(db, 'inventarios', codigoSesion));
    if (!sessionSnap.exists()) {
      throw new Error(`No existe ninguna sesión con el código ${codigoSesion}.`);
    }

    const sessionDoc = sessionSnap.data();

    if (sessionDoc.estado === 'cerrada') {
      if (!allowClosed) {
        if (isRestore) {
          this.setSavedActiveSessionCode('');
          await inventarioStorage.clearSessionData(codigoSesion).catch(() => {});
          return {
            codigoSesion,
            sessionDoc,
            hydratedCatalog: null,
            loadedFromCache: false,
            closedOnly: false,
            alreadyClosed: true
          };
        }
        throw new Error(`La sesión ${codigoSesion} ya finalizó. Quien la organizó puede consultarla en la pestaña Historial.`);
      }

      const metaSnap = await getDoc(doc(db, 'inventarios', codigoSesion, 'cierre', 'meta'));
      if (!metaSnap.exists()) {
        throw new Error('No se encontró el reporte de cierre para esta sesión.');
      }
      return {
        codigoSesion,
        sessionDoc,
        hydratedCatalog: null,
        loadedFromCache: false,
        closedOnly: true
      };
    }

    // Revisar primero IndexedDB local (0 lecturas a paquete/)
    let payload = await inventarioStorage.getSessionPackage(codigoSesion);
    let loadedFromCache = Boolean(payload);

    if (!payload) {
      const totalChunks = Number(sessionDoc.totalChunks || 0);
      if (totalChunks <= 0) {
        throw new Error('El paquete de la sesión no está disponible todavía.');
      }

      if (onProgress) {
        onProgress({ step: `Descargando ${totalChunks} fragmento(s) desde Firestore...`, percent: 45 });
      }

      const chunkSnaps = await Promise.all(
        Array.from({ length: totalChunks }, (_, idx) =>
          getDoc(doc(db, 'inventarios', codigoSesion, 'paquete', `chunk_${idx}`))
        )
      );

      const byteArrays = chunkSnaps.map((snap, idx) => {
        if (!snap.exists()) {
          throw new Error(`Falta el fragmento ${idx} del paquete de inventario.`);
        }
        return bytesFieldToUint8Array(snap.data()?.data);
      });

      if (onProgress) onProgress({ step: 'Descomprimiendo catálogo en memoria local...', percent: 80 });
      const merged = concatChunks(byteArrays);
      payload = await gunzipJsonPayload(merged);
      await inventarioStorage.saveSessionPackage(codigoSesion, payload);
    }

    this.setSavedActiveSessionCode(codigoSesion);
    if (onProgress) onProgress({ step: 'Catálogo listo en IndexedDB.', percent: 100 });

    return {
      codigoSesion,
      sessionDoc,
      hydratedCatalog: hydrateInventoryPayload(payload),
      loadedFromCache,
      closedOnly: false
    };
  },

  /**
   * Suscripción ligera única sobre `inventarios/{codigoSesion}` (cero datos de catálogo).
   */
  subscribeSession(codigoSesion, onData, onError) {
    if (!codigoSesion) return () => {};
    const ref = doc(db, 'inventarios', codigoSesion);
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          onData(snap.data());
        } else {
          onData(null);
        }
      },
      (err) => {
        if (typeof onError === 'function') onError(err);
      }
    );
  },

  /**
   * Toma un bloque disponible mediante runTransaction y restaura respaldo previo si existía.
   */
  async takeBlock(codigoSesion, bloqueId, currentUser) {
    const uid = getCurrentAuthUid(currentUser);
    if (!uid) throw new Error('Sesión de Firebase Auth no activa.');

    const sessionRef = doc(db, 'inventarios', codigoSesion);
    const displayName = currentUser?.nombre || currentUser?.username || 'Usuario';

    const txResult = await runTransaction(db, async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists()) throw new Error('La sesión ya no existe.');
      const data = snap.data();
      if (data.estado !== 'activa') throw new Error('La sesión ya fue cerrada por el anfitrión.');

      const blk = data.bloques?.[bloqueId];
      if (!blk) throw new Error('Bloque no encontrado.');
      if (blk.estado === 'completado') {
        throw new Error('Este bloque ya fue marcado como completado.');
      }
      if (blk.estado === 'en_progreso' && blk.asignadoUid !== uid) {
        throw new Error(`El bloque ya está siendo contado por ${blk.asignadoNombre || 'otro usuario'}.`);
      }

      tx.update(sessionRef, {
        [`bloques.${bloqueId}.estado`]: 'en_progreso',
        [`bloques.${bloqueId}.asignadoA`]: currentUser?.username || '',
        [`bloques.${bloqueId}.asignadoUid`]: uid,
        [`bloques.${bloqueId}.asignadoNombre`]: displayName
      });

      return blk;
    });

    // Si el bloque fue liberado antes y tenía respaldo remoto, lo restauramos una sola vez a IndexedDB
    let restoredCount = 0;
    if (txResult?.tieneRespaldo || txResult?.ultimoRespaldoEn) {
      const existingLocal = await inventarioStorage.getCountsForBloque(codigoSesion, bloqueId);
      if (existingLocal.length === 0) {
        const backupSnap = await getDoc(doc(db, 'inventarios', codigoSesion, 'conteos_bloques', bloqueId));
        if (backupSnap.exists()) {
          const bytes = bytesFieldToUint8Array(backupSnap.data()?.data);
          if (bytes.byteLength > 0) {
            const entries = await gunzipJsonPayload(bytes);
            if (Array.isArray(entries) && entries.length > 0) {
              const batch = entries.map(row => ({
                codigoSesion,
                bloqueId,
                ean: String(row[0]),
                contado: Number(row[1] || 0),
                primerConteo: row[2] ?? Number(row[1] || 0),
                reconteo: Boolean(row[3]),
                esParcial: Boolean(row[4]),
                fueraDeBloque: Boolean(row[5]),
                nota: String(row[6] || ''),
                etiqueta: String(row[7] || ''),
                updatedAt: new Date().toISOString()
              }));
              await inventarioStorage.saveCountEntriesBatch(batch);
              restoredCount = batch.length;
            }
          }
        }
      }
    }

    const meta = (await inventarioStorage.getSessionMeta(codigoSesion)) || { codigoSesion };
    await inventarioStorage.saveSessionMeta({ ...meta, activeBloqueId: bloqueId });

    return { restoredCount };
  },

  /**
   * Libera un bloque estancado dejándolo disponible (conserva el último respaldo en conteos_bloques).
   */
  async releaseBlock(codigoSesion, bloqueId) {
    const sessionRef = doc(db, 'inventarios', codigoSesion);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists()) return;
      const data = snap.data();
      if (!data.bloques?.[bloqueId]) return;

      tx.update(sessionRef, {
        [`bloques.${bloqueId}.estado`]: 'disponible',
        [`bloques.${bloqueId}.asignadoA`]: '',
        [`bloques.${bloqueId}.asignadoUid`]: '',
        [`bloques.${bloqueId}.asignadoNombre`]: ''
      });
    });
  },

  /**
   * Comprime todos los conteos locales del bloque actual y sobrescribe 1 documento `conteos_bloques/{bloqueId}`.
   */
  async backupBlockProgress(codigoSesion, bloqueId, currentUser, { onlyIfDirty = false } = {}) {
    const uid = getCurrentAuthUid(currentUser);
    if (!uid || !codigoSesion || !bloqueId) return { skipped: true };

    const meta = (await inventarioStorage.getSessionMeta(codigoSesion)) || {
      codigoSesion,
      dirtyBloques: {},
      lastBackupAtByBloque: {}
    };

    if (onlyIfDirty && !meta.dirtyBloques?.[bloqueId]) {
      return { skipped: true };
    }

    const localEntries = await inventarioStorage.getCountsForBloque(codigoSesion, bloqueId);
    let minEntryIso = '';
    let maxEntryIso = '';
    for (const entry of localEntries) {
      if (entry?.updatedAt) {
        if (!minEntryIso || entry.updatedAt < minEntryIso) minEntryIso = entry.updatedAt;
        if (!maxEntryIso || entry.updatedAt > maxEntryIso) maxEntryIso = entry.updatedAt;
      }
    }

    const primerEscaneoEn = meta.firstScanAtByBloque?.[bloqueId] || minEntryIso || '';
    const ultimoEscaneoEn = meta.lastScanAtByBloque?.[bloqueId] || maxEntryIso || '';

    const compactEntries = localEntries.map(e => [
      e.ean,
      Number(e.contado || 0),
      e.primerConteo ?? Number(e.contado || 0),
      Boolean(e.reconteo),
      Boolean(e.esParcial),
      Boolean(e.fueraDeBloque),
      String(e.nota || ''),
      String(e.etiqueta || '')
    ]);

    const gzBytes = await gzipJsonPayload(compactEntries);
    const nowIso = new Date().toISOString();

    await setDoc(doc(db, 'inventarios', codigoSesion, 'conteos_bloques', bloqueId), {
      bloqueId,
      actualizadoPor: currentUser?.nombre || currentUser?.username || 'Usuario',
      actualizadoPorUid: uid,
      actualizadoEn: nowIso,
      primerEscaneoEn,
      ultimoEscaneoEn,
      formato: 'gzip_v1',
      totalProductos: compactEntries.length,
      data: Bytes.fromUint8Array(gzBytes)
    });

    const sessionUpdateFields = {
      [`bloques.${bloqueId}.ultimoRespaldoEn`]: nowIso,
      [`bloques.${bloqueId}.tieneRespaldo`]: true,
      [`bloques.${bloqueId}.escaneados`]: compactEntries.length
    };
    if (primerEscaneoEn) {
      sessionUpdateFields[`bloques.${bloqueId}.primerEscaneoEn`] = primerEscaneoEn;
    }
    if (ultimoEscaneoEn) {
      sessionUpdateFields[`bloques.${bloqueId}.ultimoEscaneoEn`] = ultimoEscaneoEn;
    }

    await updateDoc(doc(db, 'inventarios', codigoSesion), sessionUpdateFields);

    const nextDirty = { ...(meta.dirtyBloques || {}), [bloqueId]: false };
    const nextBackups = { ...(meta.lastBackupAtByBloque || {}), [bloqueId]: nowIso };
    await inventarioStorage.saveSessionMeta({
      ...meta,
      dirtyBloques: nextDirty,
      lastBackupAtByBloque: nextBackups
    });

    return {
      skipped: false,
      count: compactEntries.length,
      syncedAt: nowIso,
      primerEscaneoEn,
      ultimoEscaneoEn
    };
  },

  /**
   * Guarda el respaldo final del bloque y marca su estado como 'completado' en `inventarios/{codigoSesion}`.
   */
  async completeBlock(codigoSesion, bloqueId, currentUser) {
    const backupRes = await this.backupBlockProgress(codigoSesion, bloqueId, currentUser, { onlyIfDirty: false });
    const sessionRef = doc(db, 'inventarios', codigoSesion);
    const nowIso = new Date().toISOString();

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists()) throw new Error('Sesión no encontrada.');
      const data = snap.data();
      const blk = data.bloques?.[bloqueId];
      if (!blk) throw new Error('Bloque no encontrado.');

      const finalCount = backupRes.count ?? (blk.escaneados || 0);
      const startIso = blk.primerEscaneoEn || backupRes.primerEscaneoEn || '';
      const lastScanIso = blk.ultimoEscaneoEn || backupRes.ultimoEscaneoEn || nowIso;

      let duracionMs = 0;
      if (startIso) {
        const sMs = Date.parse(startIso);
        const eMs = Date.parse(nowIso);
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
          duracionMs = eMs - sMs;
        }
      }
      const promedioSegPorProducto = finalCount > 0 && duracionMs > 0
        ? Number((duracionMs / 1000 / finalCount).toFixed(2))
        : 0;

      const updateFields = {
        [`bloques.${bloqueId}.estado`]: 'completado',
        [`bloques.${bloqueId}.completadoEn`]: nowIso,
        [`bloques.${bloqueId}.ultimoEscaneoEn`]: lastScanIso,
        [`bloques.${bloqueId}.escaneados`]: finalCount,
        [`bloques.${bloqueId}.duracionMs`]: duracionMs,
        [`bloques.${bloqueId}.promedioSegPorProducto`]: promedioSegPorProducto
      };
      if (startIso) {
        updateFields[`bloques.${bloqueId}.primerEscaneoEn`] = startIso;
      }

      tx.update(sessionRef, updateFields);
    });

    const meta = (await inventarioStorage.getSessionMeta(codigoSesion)) || { codigoSesion };
    if (meta.activeBloqueId === bloqueId) {
      await inventarioStorage.saveSessionMeta({ ...meta, activeBloqueId: '' });
    }
    return backupRes;
  },

  /**
   * Descarga los conteos comprimidos de todos los bloques (1 lectura por bloque) para la consolidación global del anfitrión.
   */
  async fetchAllBlockCountsForConsolidation(codigoSesion, bloquesMap = {}) {
    const blockIds = Object.keys(bloquesMap || {});
    const targetIds = blockIds.filter((id) => {
      const b = bloquesMap[id];
      return b && (b.tieneRespaldo || b.ultimoRespaldoEn || b.estado === 'completado' || Number(b.escaneados || 0) > 0);
    });

    const snaps = await Promise.all(
      targetIds.map(id => getDoc(doc(db, 'inventarios', codigoSesion, 'conteos_bloques', id)))
    );

    const results = [];
    for (let i = 0; i < snaps.length; i++) {
      const snap = snaps[i];
      const blkId = targetIds[i];
      if (!snap.exists()) continue;
      const data = snap.data();
      const bytes = bytesFieldToUint8Array(data?.data);
      let entries = [];
      if (bytes.byteLength > 0) {
        const decoded = await gunzipJsonPayload(bytes);
        if (Array.isArray(decoded)) entries = decoded;
      }
      results.push({
        bloqueId: blkId,
        bloqueLabel: bloquesMap[blkId]?.label || blkId,
        updatedBy: data.actualizadoPor || bloquesMap[blkId]?.asignadoNombre || '',
        entries
      });
    }

    return results;
  },

  /**
   * Cierre final del inventario: escribe `cierre/meta`, `cierre/inconsistencias_{i}`, marca sesión cerrada
   * y elimina los documentos temporales `paquete/chunk_*` para liberar almacenamiento.
   */
  async closeInventorySession({
    codigoSesion,
    currentUser,
    sessionDoc,
    consolidation,
    manualAdjustmentsCount = 0
  }) {
    const uid = getCurrentAuthUid(currentUser);
    const nowIso = new Date().toISOString();

    // Comprimir inconsistencias en chunks de <= 700 KB
    const compactInconsistencias = (consolidation?.inconsistencias || []).map(it => ({
      e: it.ean,
      d: it.descripcion,
      dp: it.departamento,
      b: it.bloqueId,
      ex: it.existenciaPos,
      c: it.contadoGlobal,
      df: it.diferencia,
      t: it.tipo,
      et: it.etiquetas,
      n: it.notas,
      fb: it.hadFueraDeBloque ? 1 : 0,
      pr: it.hadParcial ? 1 : 0,
      aj: it.ajusteManual ? 1 : 0
    }));

    const gzIncons = await gzipJsonPayload(compactInconsistencias);
    const chunks = splitIntoChunks(gzIncons, CHUNK_MAX_BYTES);

    for (let i = 0; i < chunks.length; i++) {
      await setDoc(doc(db, 'inventarios', codigoSesion, 'cierre', `inconsistencias_${i}`), {
        index: i,
        sizeBytes: chunks[i].byteLength,
        data: Bytes.fromUint8Array(chunks[i])
      });
    }

    const timingMetrics = computeTimingMetrics({
      sessionDoc,
      consolidation,
      closedAtIso: nowIso
    });

    const metaPayload = {
      codigoSesion,
      sucursal: sessionDoc?.sucursal || '',
      cerradoEn: nowIso,
      cerradoPor: currentUser?.nombre || currentUser?.username || 'Anfitrión',
      cerradoPorUid: uid,
      totalInconsistenciasChunks: chunks.length,
      manualAdjustmentsCount,
      departamentosIncluidos: sessionDoc?.departamentosIncluidos || (consolidation.resumenDepartamentos || []).map(d => d.departamento),
      departamentosExcluidos: sessionDoc?.departamentosExcluidos || [],
      departamentosTotalPos: sessionDoc?.departamentosTotalPos || (consolidation.resumenDepartamentos || []).length,
      alcanceLetras: sessionDoc?.alcanceLetras || buildScopeLettersMap(sessionDoc?.bloques),
      kpis: consolidation.kpis,
      tiempos: timingMetrics.tiempos,
      resumenBloques: timingMetrics.resumenBloques,
      resumenDepartamentos: consolidation.resumenDepartamentos
    };

    await setDoc(doc(db, 'inventarios', codigoSesion, 'cierre', 'meta'), metaPayload);

    // Actualizar estado a cerrada y marcar bloques abiertos como cerrados si fue cierre forzado
    const sessionRef = doc(db, 'inventarios', codigoSesion);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists()) throw new Error('Sesión no encontrada.');
      const data = snap.data();
      const updatedBloques = { ...(data.bloques || {}) };
      for (const id of Object.keys(updatedBloques)) {
        if (updatedBloques[id].estado !== 'completado') {
          updatedBloques[id] = {
            ...updatedBloques[id],
            estado: 'completado',
            cerradoForzado: true
          };
        }
      }
      tx.update(sessionRef, {
        estado: 'cerrada',
        cerradoEn: nowIso,
        cerradoPor: metaPayload.cerradoPor,
        bloques: updatedBloques
      });
    });

    // Eliminar fragmentos temporales paquete/chunk_* para liberar almacenamiento
    const totalChunks = Number(sessionDoc?.totalChunks || 0);
    if (totalChunks > 0) {
      await Promise.all(
        Array.from({ length: totalChunks }, (_, idx) =>
          deleteDoc(doc(db, 'inventarios', codigoSesion, 'paquete', `chunk_${idx}`)).catch(() => {})
        )
      );
    }

    const closedSummary = buildClosedSummaryItem({
      ...sessionDoc,
      codigoSesion,
      estado: 'cerrada',
      cerradoEn: nowIso,
      cerradoPor: metaPayload.cerradoPor,
      alcanceLetras: metaPayload.alcanceLetras
    });
    if (closedSummary) {
      this.saveToLocalHostHistory(currentUser, closedSummary);
    }
    this.setSavedActiveSessionCode('');
    await inventarioStorage.clearSessionData(codigoSesion).catch(() => {});

    const resultPayload = {
      meta: metaPayload,
      inconsistencias: consolidation.inconsistencias
    };
    closedReportMemCache.set(codigoSesion, resultPayload);
    return resultPayload;
  },

  /**
   * Lee `cierre/meta` + `cierre/inconsistencias_*` para consultar o re-exportar una sesión cerrada.
   * Cachea el resultado en memoria durante la sesión del navegador para evitar lecturas repetidas al exportar PDF y Excel.
   */
  async loadClosedReport(codigoSesion, { forceRefresh = false } = {}) {
    if (!forceRefresh && closedReportMemCache.has(codigoSesion)) {
      return closedReportMemCache.get(codigoSesion);
    }
    const metaSnap = await getDoc(doc(db, 'inventarios', codigoSesion, 'cierre', 'meta'));
    if (!metaSnap.exists()) return null;

    const meta = metaSnap.data();
    const numChunks = Number(meta.totalInconsistenciasChunks || 0);
    let inconsistencias = [];

    if (numChunks > 0) {
      const snaps = await Promise.all(
        Array.from({ length: numChunks }, (_, i) =>
          getDoc(doc(db, 'inventarios', codigoSesion, 'cierre', `inconsistencias_${i}`))
        )
      );
      const parts = snaps
        .filter(s => s.exists())
        .map(s => bytesFieldToUint8Array(s.data()?.data));

      if (parts.length > 0) {
        const merged = concatChunks(parts);
        const decoded = await gunzipJsonPayload(merged);
        if (Array.isArray(decoded)) {
          inconsistencias = decoded.map(it => ({
            ean: it.e,
            descripcion: it.d,
            departamento: it.dp,
            bloqueId: it.b,
            existenciaPos: Number(it.ex || 0),
            contadoGlobal: Number(it.c || 0),
            diferencia: Number(it.df || 0),
            tipo: it.t,
            etiquetas: it.et || [],
            notas: it.n || [],
            hadFueraDeBloque: Boolean(it.fb),
            hadParcial: Boolean(it.pr),
            ajusteManual: Boolean(it.aj)
          }));
        }
      }
    }

    const result = { meta, inconsistencias };
    closedReportMemCache.set(codigoSesion, result);
    return result;
  }
};
