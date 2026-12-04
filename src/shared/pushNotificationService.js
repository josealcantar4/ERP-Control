/**
 * Servicio de notificaciones Web Push mediante Firebase Cloud Messaging (FCM).
 * Registra el token del dispositivo en Firestore (`fcm_tokens`) únicamente cuando
 * cambia el token o la información de sesión del usuario, evitando escrituras innecesarias.
 */

import { doc, setDoc, deleteDoc } from 'firebase/firestore';
import app, { auth, db, isFirebaseConfigured } from '../config/firebase';

const FCM_CACHE_KEY = 'erp_fcm_token_info';
const TOKEN_COLLECTION = 'fcm_tokens';

let cachedMessagingPromise = null;
let warnedMissingVapid = false;
let foregroundListenerAttached = false;

function getVapidKey() {
  const key = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  return typeof key === 'string' ? key.trim() : '';
}

async function computeTokenDocId(token) {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoded = new TextEncoder().encode(String(token));
      const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
      const hex = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return hex.slice(0, 40);
    }
  } catch (_) {}
  return String(token).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

async function getMessagingInstance() {
  if (typeof window === 'undefined' || !isFirebaseConfigured) return null;
  if (cachedMessagingPromise) return cachedMessagingPromise;

  cachedMessagingPromise = (async () => {
    try {
      const mod = await import('firebase/messaging');
      const supported = await mod.isSupported();
      if (!supported) return null;
      const messaging = mod.getMessaging(app);
      if (!foregroundListenerAttached && typeof mod.onMessage === 'function') {
        foregroundListenerAttached = true;
        // En primer plano las alertas ya se muestran mediante onSnapshot en transferService.js
        mod.onMessage(messaging, () => {});
      }
      return { messaging, mod };
    } catch (err) {
      console.warn('Firebase Messaging no disponible en este navegador:', err);
      return null;
    }
  })();

  return cachedMessagingPromise;
}

function readCachedTokenInfo() {
  try {
    const raw = localStorage.getItem(FCM_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCachedTokenInfo(info) {
  try {
    if (!info) {
      localStorage.removeItem(FCM_CACHE_KEY);
    } else {
      localStorage.setItem(FCM_CACHE_KEY, JSON.stringify(info));
    }
  } catch (_) {}
}

export const pushNotificationService = {
  isPushConfigured() {
    return Boolean(getVapidKey());
  },

  async syncPushToken(currentUser) {
    if (typeof window === 'undefined' || !isFirebaseConfigured) return null;
    if (!('Notification' in window) || Notification.permission !== 'granted') return null;
    if (!('serviceWorker' in navigator)) return null;
    if (!auth?.currentUser || !currentUser?.username) return null;

    const vapidKey = getVapidKey();
    if (!vapidKey) {
      if (!warnedMissingVapid) {
        warnedMissingVapid = true;
        console.info(
          '[Push] Falta VITE_FIREBASE_VAPID_KEY en las variables de entorno para activar notificaciones push con la app cerrada.'
        );
      }
      return null;
    }

    try {
      const ctx = await getMessagingInstance();
      if (!ctx) return null;

      const swRegistration = await navigator.serviceWorker.ready;
      if (!swRegistration) return null;

      const token = await ctx.mod.getToken(ctx.messaging, {
        vapidKey,
        serviceWorkerRegistration: swRegistration
      });
      if (!token) return null;

      const docId = await computeTokenDocId(token);
      const roles = Array.isArray(currentUser.roles)
        ? currentUser.roles
        : (currentUser.rol ? [currentUser.rol] : ['solicitar']);

      const signaturePayload = {
        docId,
        token,
        authUid: auth.currentUser.uid,
        username: String(currentUser.username || '').trim(),
        sede: String(currentUser.sede || '').trim(),
        sedeId: String(currentUser.sedeId || '').trim(),
        area: String(currentUser.area || '').trim(),
        areaId: String(currentUser.areaId || '').trim(),
        roles: [...roles].sort(),
        excluirDestinatario: Boolean(currentUser.excluirDestinatario)
      };

      const cached = readCachedTokenInfo();
      if (cached && JSON.stringify(cached) === JSON.stringify(signaturePayload)) {
        return token;
      }

      await setDoc(
        doc(db, TOKEN_COLLECTION, docId),
        {
          ...signaturePayload,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );

      writeCachedTokenInfo(signaturePayload);
      return token;
    } catch (err) {
      console.warn('[Push] No se pudo registrar el token FCM:', err);
      return null;
    }
  },

  async requestAndRegisterPush(currentUser) {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    try {
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission === 'granted' && currentUser?.username) {
        await this.syncPushToken(currentUser);
      }
      return permission;
    } catch (err) {
      console.warn('[Push] Error solicitando permiso de notificaciones:', err);
      return 'default';
    }
  },

  async unregisterPushToken() {
    const cached = readCachedTokenInfo();
    writeCachedTokenInfo(null);
    if (!cached?.docId || !isFirebaseConfigured || !auth?.currentUser) return;

    try {
      await Promise.race([
        deleteDoc(doc(db, TOKEN_COLLECTION, cached.docId)),
        new Promise((resolve) => setTimeout(resolve, 1200))
      ]);
    } catch (err) {
      console.warn('[Push] No se pudo eliminar el token FCM al cerrar sesión:', err);
    }
  }
};
