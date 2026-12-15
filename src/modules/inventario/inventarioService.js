/**
 * Servicio Firestore + IndexedDB para sesiones de Inventario Físico multiusuario.
 * Presupuesto estricto:
 * - Cero escrituras durante el escaneo en anaquel.
 * - Un solo onSnapshot por cliente sobre el documento ligero `inventarios/{codigoSesion}`.
 * - Paquete comprimido en `paquete/chunk_{i}` leído una sola vez al unirse y cacheado en IndexedDB.
 */

import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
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
import { buildCompactInventoryPayload, hydrateInventoryPayload } from './posExcelParser';

const ACTIVE_SESSION_KEY = 'erp_inv_fisico_active_session';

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
    modoConteoCiego = true,
    parsedResult,
    deptSplitConfig = {},
    onProgress
  }) {
    const uid = getCurrentAuthUid(currentUser);
    if (!uid) {
      throw new Error('Tu sesión de Firebase Auth expiró. Vuelve a iniciar sesión.');
    }

    if (onProgress) onProgress({ step: 'Preparando código de sesión...', percent: 10 });
    const codigoSesion = await this.generateUniqueSessionCode();

    if (onProgress) onProgress({ step: 'Empaquetando y comprimiendo catálogo...', percent: 25 });
    const { payload, bloques } = buildCompactInventoryPayload({
      items: parsedResult.items,
      departamentos: parsedResult.departamentos,
      deptSplitConfig
    });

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
      modoConteoCiego: Boolean(modoConteoCiego),
      totalChunks: chunks.length,
      compressedBytes: compressed.byteLength,
      totalCatalogo: parsedResult.stats.totalCatalogo,
      totalConExistencia: parsedResult.stats.totalConExistencia,
      negativeStockCount: parsedResult.stats.negativeStockCount,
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
   * Une al participante a una sesión existente. Si el paquete ya existe en IndexedDB local,
   * no realiza ninguna lectura a `paquete/`.
   */
  async joinSession(rawCode, onProgress) {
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

    // Revisar primero IndexedDB local (0 lecturas a paquete/)
    let payload = await inventarioStorage.getSessionPackage(codigoSesion);
    let loadedFromCache = Boolean(payload);

    if (!payload) {
      if (sessionDoc.estado === 'cerrada') {
        // Si ya cerró y se borraron los chunks temporales, solo permitimos cargar cierre/meta si existe
        const metaSnap = await getDoc(doc(db, 'inventarios', codigoSesion, 'cierre', 'meta'));
        if (!metaSnap.exists()) {
          throw new Error('Esta sesión ya fue cerrada y su paquete temporal fue liberado.');
        }
        this.setSavedActiveSessionCode(codigoSesion);
        return {
          codigoSesion,
          sessionDoc,
          hydratedCatalog: null,
          loadedFromCache: false,
          closedOnly: true
        };
      }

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
      formato: 'gzip_v1',
      totalProductos: compactEntries.length,
      data: Bytes.fromUint8Array(gzBytes)
    });

    await updateDoc(doc(db, 'inventarios', codigoSesion), {
      [`bloques.${bloqueId}.ultimoRespaldoEn`]: nowIso,
      [`bloques.${bloqueId}.tieneRespaldo`]: true,
      [`bloques.${bloqueId}.escaneados`]: compactEntries.length
    });

    const nextDirty = { ...(meta.dirtyBloques || {}), [bloqueId]: false };
    const nextBackups = { ...(meta.lastBackupAtByBloque || {}), [bloqueId]: nowIso };
    await inventarioStorage.saveSessionMeta({
      ...meta,
      dirtyBloques: nextDirty,
      lastBackupAtByBloque: nextBackups
    });

    return { skipped: false, count: compactEntries.length, syncedAt: nowIso };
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
      if (!data.bloques?.[bloqueId]) throw new Error('Bloque no encontrado.');

      tx.update(sessionRef, {
        [`bloques.${bloqueId}.estado`]: 'completado',
        [`bloques.${bloqueId}.completadoEn`]: nowIso,
        [`bloques.${bloqueId}.escaneados`]: backupRes.count ?? (data.bloques[bloqueId].escaneados || 0)
      });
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

    const metaPayload = {
      codigoSesion,
      sucursal: sessionDoc?.sucursal || '',
      cerradoEn: nowIso,
      cerradoPor: currentUser?.nombre || currentUser?.username || 'Anfitrión',
      cerradoPorUid: uid,
      totalInconsistenciasChunks: chunks.length,
      manualAdjustmentsCount,
      kpis: consolidation.kpis,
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

    return {
      meta: metaPayload,
      inconsistencias: consolidation.inconsistencias
    };
  },

  /**
   * Lee `cierre/meta` + `cierre/inconsistencias_*` para consultar o re-exportar una sesión cerrada.
   */
  async loadClosedReport(codigoSesion) {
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

    return { meta, inconsistencias };
  }
};
