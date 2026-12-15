/**
 * Almacenamiento local dedicado en IndexedDB (`ERP_InventarioFisico_DB`) para operar 100% sin
 * lecturas ni escrituras en Firestore durante el escaneo en anaquel y al recargar el navegador.
 */

const INV_DB_NAME = 'ERP_InventarioFisico_DB';
const INV_DB_VERSION = 1;

const STORE_PACKAGES = 'sesiones_catalogo';
const STORE_COUNTS = 'conteos_locales';
const STORE_META = 'sesion_estado';

function openInvDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(INV_DB_NAME, INV_DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_PACKAGES)) {
        db.createObjectStore(STORE_PACKAGES, { keyPath: 'codigoSesion' });
      }
      if (!db.objectStoreNames.contains(STORE_COUNTS)) {
        const store = db.createObjectStore(STORE_COUNTS, { keyPath: 'key' });
        store.createIndex('codigoSesion', 'codigoSesion', { unique: false });
        store.createIndex('sesionBloque', ['codigoSesion', 'bloqueId'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'codigoSesion' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const inventarioStorage = {
  async saveSessionPackage(codigoSesion, payload) {
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PACKAGES, 'readwrite');
      tx.objectStore(STORE_PACKAGES).put({
        codigoSesion,
        payload,
        cachedAt: new Date().toISOString()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getSessionPackage(codigoSesion) {
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PACKAGES, 'readonly');
      const req = tx.objectStore(STORE_PACKAGES).get(codigoSesion);
      req.onsuccess = () => resolve(req.result?.payload || null);
      req.onerror = () => reject(req.error);
    });
  },

  async getSessionMeta(codigoSesion) {
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(codigoSesion);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async saveSessionMeta(meta) {
    if (!meta?.codigoSesion) return;
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put({
        ...meta,
        updatedAt: new Date().toISOString()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveCountEntry(entry) {
    const db = await openInvDB();
    const key = `${entry.codigoSesion}::${entry.bloqueId}::${entry.ean}`;
    const record = { ...entry, key };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_COUNTS, 'readwrite');
      tx.objectStore(STORE_COUNTS).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveCountEntriesBatch(entries = []) {
    if (!entries.length) return;
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_COUNTS, 'readwrite');
      const store = tx.objectStore(STORE_COUNTS);
      for (const entry of entries) {
        const key = `${entry.codigoSesion}::${entry.bloqueId}::${entry.ean}`;
        store.put({ ...entry, key });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async deleteCountEntry(codigoSesion, bloqueId, ean) {
    const db = await openInvDB();
    const key = `${codigoSesion}::${bloqueId}::${ean}`;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_COUNTS, 'readwrite');
      tx.objectStore(STORE_COUNTS).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getCountsForBloque(codigoSesion, bloqueId) {
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_COUNTS, 'readonly');
      const idx = tx.objectStore(STORE_COUNTS).index('sesionBloque');
      const req = idx.getAll([codigoSesion, bloqueId]);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async getCountsForSession(codigoSesion) {
    const db = await openInvDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_COUNTS, 'readonly');
      const idx = tx.objectStore(STORE_COUNTS).index('codigoSesion');
      const req = idx.getAll(codigoSesion);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async clearSessionData(codigoSesion) {
    const db = await openInvDB();
    const existingCounts = await this.getCountsForSession(codigoSesion);
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_PACKAGES, STORE_META, STORE_COUNTS], 'readwrite');
      tx.objectStore(STORE_PACKAGES).delete(codigoSesion);
      tx.objectStore(STORE_META).delete(codigoSesion);
      const countsStore = tx.objectStore(STORE_COUNTS);
      for (const c of existingCounts) {
        countsStore.delete(c.key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
