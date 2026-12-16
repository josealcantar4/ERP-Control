/**
 * Servicio para la consulta y gestión de sedes, sucursales y estructuras organizacionales en Firestore.
 */

import { db, isFirebaseConfigured } from '../../config/firebase';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  getDocs
} from 'firebase/firestore';

const LOCAL_SEDES_KEY = 'erp_control_sedes';
const LOCAL_AREAS_KEY = 'erp_control_areas';
const LOCAL_SEDES_TS_KEY = 'erp_control_sedes_ts';
const LOCAL_AREAS_TS_KEY = 'erp_control_areas_ts';
const ORG_CACHE_TTL_MS = 8 * 60 * 60 * 1000;

let sedesFetchPromise = null;
let areasFetchPromise = null;

function isOrgCacheFresh(dataKey, tsKey) {
  try {
    if (localStorage.getItem(dataKey) === null) return false;
    const ts = Number(localStorage.getItem(tsKey) || 0);
    return ts > 0 && (Date.now() - ts) < ORG_CACHE_TTL_MS;
  } catch {
    return false;
  }
}

function getLocalSedes() {
  const raw = localStorage.getItem(LOCAL_SEDES_KEY);
  if (raw) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        return list.map(s => ({
          ...s,
          areas: Array.isArray(s.areas) ? s.areas : [],
          esDestino: s.esDestino !== false
        }));
      }
      return [];
    } catch {
      return [];
    }
  }
  return [];
}

function saveLocalSedes(list) {
  localStorage.setItem(LOCAL_SEDES_KEY, JSON.stringify(list));
  try {
    localStorage.setItem(LOCAL_SEDES_TS_KEY, String(Date.now()));
  } catch (_) {}
  window.dispatchEvent(new Event('erp_sedes_changed'));
}

function getLocalAreas() {
  const raw = localStorage.getItem(LOCAL_AREAS_KEY);
  if (raw) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        return list.map(a => ({
          ...a,
          excluirTransferencias: Boolean(a.excluirTransferencias)
        }));
      }
      return [];
    } catch {
      return [];
    }
  }
  return [];
}

function saveLocalAreas(list) {
  localStorage.setItem(LOCAL_AREAS_KEY, JSON.stringify(list));
  try {
    localStorage.setItem(LOCAL_AREAS_TS_KEY, String(Date.now()));
  } catch (_) {}
  window.dispatchEvent(new Event('erp_areas_changed'));
}

async function fetchSedesFromFirestore() {
  if (sedesFetchPromise) return sedesFetchPromise;
  sedesFetchPromise = (async () => {
    try {
      const snap = await getDocs(collection(db, 'sedes'));
      const items = snap.docs.map(d => {
        const data = d.data() || {};
        return {
          id: d.id,
          ...data,
          areas: Array.isArray(data.areas) ? data.areas : [],
          esDestino: data.esDestino !== false
        };
      });
      items.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
      saveLocalSedes(items);
      return items;
    } finally {
      sedesFetchPromise = null;
    }
  })();
  return sedesFetchPromise;
}

async function fetchAreasFromFirestore() {
  if (areasFetchPromise) return areasFetchPromise;
  areasFetchPromise = (async () => {
    try {
      const snap = await getDocs(collection(db, 'areas'));
      const items = snap.docs.map(d => {
        const data = d.data() || {};
        return {
          id: d.id,
          ...data,
          excluirTransferencias: Boolean(data.excluirTransferencias)
        };
      });
      items.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
      saveLocalAreas(items);
      return items;
    } finally {
      areasFetchPromise = null;
    }
  })();
  return areasFetchPromise;
}

function generateCleanId(prefix, text) {
  const slug = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}-${slug || Date.now()}`;
}

export function normalizeStr(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function generateAutoAreaId() {
  if (isFirebaseConfigured) {
    try {
      return doc(collection(db, 'areas')).id;
    } catch (_) {}
  }
  return 'ar_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
}

export function resolveAreaObj(areaRef, areasList = []) {
  if (!areaRef) return null;
  if (typeof areaRef === 'object' && areaRef !== null) {
    if (areaRef.id || areaRef.nombre) {
      const match = (areasList || []).find(a => (areaRef.id && a.id === areaRef.id) || (areaRef.nombre && normalizeStr(a.nombre) === normalizeStr(areaRef.nombre)));
      return match || areaRef;
    }
  }
  const str = String(areaRef).trim();
  if (!str) return null;

  const list = Array.isArray(areasList) ? areasList : [];
  const byId = list.find(a => a.id === str);
  if (byId) return byId;

  const norm = normalizeStr(str);
  const byName = list.find(a => normalizeStr(a.nombre) === norm);
  if (byName) return byName;

  return { id: str, nombre: str, excluirTransferencias: false };
}

export const organizationService = {
  subscribeSedes(onUpdate, options = {}) {
    const realtime = Boolean(options?.realtime);
    const initialLocal = getLocalSedes();
    if (initialLocal.length > 0 && typeof onUpdate === 'function') {
      onUpdate(initialLocal);
    }

    const handler = () => {
      if (typeof onUpdate === 'function') {
        onUpdate(getLocalSedes());
      }
    };
    window.addEventListener('erp_sedes_changed', handler);

    let firebaseUnsub = null;
    if (isFirebaseConfigured) {
      if (realtime) {
        try {
          const q = query(collection(db, 'sedes'));
          firebaseUnsub = onSnapshot(
            q,
            (snap) => {
              const items = snap.docs.map(d => {
                const data = d.data() || {};
                return {
                  id: d.id,
                  ...data,
                  areas: Array.isArray(data.areas) ? data.areas : [],
                  esDestino: data.esDestino !== false
                };
              });
              items.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
              saveLocalSedes(items);
            },
            (err) => {
              console.error('Error suscribiendo a sedes en Firebase:', err);
              handler();
            }
          );
        } catch (err) {
          console.error('Error inicializando snap de sedes:', err);
        }
      } else if (!isOrgCacheFresh(LOCAL_SEDES_KEY, LOCAL_SEDES_TS_KEY) && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        fetchSedesFromFirestore().catch((err) => {
          console.warn('Error cargando caché de sedes en Firebase:', err);
          handler();
        });
      }
    }

    return () => {
      window.removeEventListener('erp_sedes_changed', handler);
      if (typeof firebaseUnsub === 'function') {
        firebaseUnsub();
      }
    };
  },

  async refreshSedesAndAreas() {
    const result = { sedes: [], areas: [] };
    if (isFirebaseConfigured) {
      try {
        const [snapSedes, snapAreas] = await Promise.all([
          getDocs(collection(db, 'sedes')),
          getDocs(collection(db, 'areas'))
        ]);
        const sedes = snapSedes.docs.map(d => {
          const data = d.data() || {};
          return {
            id: d.id,
            ...data,
            areas: Array.isArray(data.areas) ? data.areas : [],
            esDestino: data.esDestino !== false
          };
        });
        sedes.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
        saveLocalSedes(sedes);
        result.sedes = sedes;

        const areas = snapAreas.docs.map(d => {
          const data = d.data() || {};
          return {
            id: d.id,
            ...data,
            excluirTransferencias: Boolean(data.excluirTransferencias)
          };
        });
        areas.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
        saveLocalAreas(areas);
        result.areas = areas;
      } catch (err) {
        console.warn('Error refrescando sedes y áreas desde Firebase:', err);
      }
    }
    return result;
  },

  async createSede(nombre, tipo = 'Sucursal', areas = [], esDestino = true) {
    const cleanNombre = nombre.trim();
    if (!cleanNombre) throw new Error('El nombre de la sede es obligatorio.');

    const cleanAreas = Array.isArray(areas)
      ? areas.map(a => String(a || '').trim()).filter(Boolean)
      : [];

    const id = generateCleanId('sede', cleanNombre);
    const docData = {
      id,
      nombre: cleanNombre,
      tipo: tipo || 'Sucursal',
      areas: cleanAreas,
      esDestino: esDestino !== false,
      createdAt: new Date().toISOString()
    };

    if (isFirebaseConfigured) {
      await setDoc(doc(db, 'sedes', id), docData, { merge: true });
    }

    const current = getLocalSedes();
    const filtered = current.filter(s => s.id !== id);
    const updated = [...filtered, docData].sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
    saveLocalSedes(updated);
    return id;
  },

  async updateSede(id, nombre, tipo, areas = null, esDestino = undefined) {
    if (!id) throw new Error('El ID de la sede es obligatorio.');
    const cleanNombre = nombre.trim();
    if (!cleanNombre) throw new Error('El nombre de la sede es obligatorio.');

    const updateData = {
      id,
      nombre: cleanNombre,
      tipo: tipo || 'Sucursal',
      updatedAt: new Date().toISOString()
    };

    if (areas !== null && Array.isArray(areas)) {
      updateData.areas = areas.map(a => String(a || '').trim()).filter(Boolean);
    }

    if (esDestino !== undefined) {
      updateData.esDestino = Boolean(esDestino);
    }

    if (isFirebaseConfigured) {
      await setDoc(doc(db, 'sedes', id), updateData, { merge: true });
    }

    const current = getLocalSedes();
    const updated = current.map(s => (s.id === id ? { ...s, ...updateData } : s));
    saveLocalSedes(updated);
    return true;
  },

  async addAreaToSede(sedeId, areaNombre) {
    if (!sedeId) throw new Error('ID de sede requerido.');
    const cleanArea = String(areaNombre || '').trim();
    if (!cleanArea) throw new Error('El nombre del área es requerido.');

    const sedes = getLocalSedes();
    const target = sedes.find(s => s.id === sedeId);
    if (!target) throw new Error('Sede no encontrada.');

    const currentAreas = Array.isArray(target.areas) ? target.areas : [];
    if (!currentAreas.includes(cleanArea)) {
      const newAreas = [...currentAreas, cleanArea];
      await this.updateSede(sedeId, target.nombre, target.tipo, newAreas);
    }
    return true;
  },

  async removeAreaFromSede(sedeId, areaNombre) {
    if (!sedeId) throw new Error('ID de sede requerido.');
    const cleanArea = String(areaNombre || '').trim();

    const sedes = getLocalSedes();
    const target = sedes.find(s => s.id === sedeId);
    if (!target) return false;

    const currentAreas = Array.isArray(target.areas) ? target.areas : [];
    const newAreas = currentAreas.filter(a => a !== cleanArea);
    await this.updateSede(sedeId, target.nombre, target.tipo, newAreas);
    return true;
  },

  getSedeAreas(sedeNombreOrId) {
    if (!sedeNombreOrId) return [];
    const sedes = getLocalSedes();
    const norm = normalizeStr(sedeNombreOrId);
    const found = sedes.find(
      s => s.id === sedeNombreOrId || normalizeStr(s.nombre) === norm
    );
    return Array.isArray(found?.areas) ? found.areas : [];
  },

  async deleteSede(id) {
    if (!id) throw new Error('El ID de la sede es obligatorio.');

    if (isFirebaseConfigured) {
      await deleteDoc(doc(db, 'sedes', id));
    }

    const current = getLocalSedes();
    saveLocalSedes(current.filter(s => s.id !== id));
    return true;
  },

  subscribeAreas(onUpdate, options = {}) {
    const realtime = Boolean(options?.realtime);
    const initialLocal = getLocalAreas();
    if (initialLocal.length > 0 && typeof onUpdate === 'function') {
      onUpdate(initialLocal);
    }

    const handler = () => {
      if (typeof onUpdate === 'function') {
        onUpdate(getLocalAreas());
      }
    };
    window.addEventListener('erp_areas_changed', handler);

    let firebaseUnsub = null;
    if (isFirebaseConfigured) {
      if (realtime) {
        try {
          const q = query(collection(db, 'areas'));
          firebaseUnsub = onSnapshot(
            q,
            (snap) => {
              const items = snap.docs.map(d => {
                const data = d.data() || {};
                return {
                  id: d.id,
                  ...data,
                  excluirTransferencias: Boolean(data.excluirTransferencias)
                };
              });
              items.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
              saveLocalAreas(items);
            },
            (err) => {
              console.error('Error suscribiendo a áreas en Firebase:', err);
              handler();
            }
          );
        } catch (err) {
          console.error('Error inicializando snap de áreas:', err);
        }
      } else if (!isOrgCacheFresh(LOCAL_AREAS_KEY, LOCAL_AREAS_TS_KEY) && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        fetchAreasFromFirestore().catch((err) => {
          console.warn('Error cargando caché de áreas en Firebase:', err);
          handler();
        });
      }
    }

    return () => {
      window.removeEventListener('erp_areas_changed', handler);
      if (typeof firebaseUnsub === 'function') {
        firebaseUnsub();
      }
    };
  },

  async createArea(nombre, excluirTransferencias = false) {
    const cleanNombre = nombre.trim();
    if (!cleanNombre) throw new Error('El nombre del área es obligatorio.');

    const id = generateAutoAreaId();
    const docData = {
      id,
      nombre: cleanNombre,
      excluirTransferencias: Boolean(excluirTransferencias),
      createdAt: new Date().toISOString()
    };

    if (isFirebaseConfigured) {
      await setDoc(doc(db, 'areas', id), docData, { merge: true });
    }

    const current = getLocalAreas();
    const filtered = current.filter(a => a.id !== id);
    const updated = [...filtered, docData].sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
    saveLocalAreas(updated);
    return id;
  },

  async updateArea(id, nombre, excluirTransferencias = false) {
    if (!id) throw new Error('El ID del área es obligatorio.');
    const cleanNombre = nombre.trim();
    if (!cleanNombre) throw new Error('El nombre del área es obligatorio.');

    const updateData = {
      id,
      nombre: cleanNombre,
      excluirTransferencias: Boolean(excluirTransferencias),
      updatedAt: new Date().toISOString()
    };

    if (isFirebaseConfigured) {
      await setDoc(doc(db, 'areas', id), updateData, { merge: true });
    }

    const current = getLocalAreas();
    const updated = current.map(a => (a.id === id ? { ...a, ...updateData } : a));
    saveLocalAreas(updated);
    return true;
  },

  getOperativeAreas() {
    return getLocalAreas().filter(a => !a.excluirTransferencias);
  },

  async deleteArea(id) {
    if (!id) throw new Error('El ID del área es obligatorio.');

    if (isFirebaseConfigured) {
      await deleteDoc(doc(db, 'areas', id));
    }

    const current = getLocalAreas();
    saveLocalAreas(current.filter(a => a.id !== id));
    return true;
  }
};
