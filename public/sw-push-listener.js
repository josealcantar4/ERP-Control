// ============================================================================
// Service Worker Push & Notification Listener para ERP Control
// Maneja notificaciones del sistema y Web Push (FCM) en segundo plano
// ============================================================================

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const notif = (payload && typeof payload.notification === 'object' && payload.notification) || {};
  const dataObj = (payload && typeof payload.data === 'object' && payload.data) || {};

  const title = notif.title || dataObj.title || payload.title || 'ERP Control - Notificación';
  const body = notif.body || dataObj.body || payload.body || 'Tienes una nueva actualización en ERP Control';
  const screen = dataObj.screen || payload.screen || '';
  const orderId = dataObj.orderId || payload.orderId || '';
  const defaultUrl = (screen && orderId)
    ? `/?screen=${encodeURIComponent(screen)}&orderId=${encodeURIComponent(orderId)}`
    : '/';
  const targetUrl = dataObj.url || payload.url || defaultUrl;
  const tag = dataObj.tag || payload.tag || ('erp-transfer-' + (orderId || Date.now()));

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/notification-badge-96x96.png',
    sound: '/notification.mp3',
    vibrate: [150, 75, 150, 75, 200],
    data: {
      url: targetUrl,
      screen,
      orderId
    },
    tag,
    renotify: true
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// Manejador de clic/toque en notificación del sistema
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = (event.notification && event.notification.data) || {};
  const urlToOpen = notifData.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // 1. Si la app ya está abierta en segundo plano, traerla al frente y avisar navegación
      for (const client of windowClients) {
        if ('focus' in client) {
          if (typeof client.postMessage === 'function') {
            client.postMessage({
              type: 'ERP_PUSH_CLICK',
              screen: notifData.screen || '',
              orderId: notifData.orderId || '',
              url: urlToOpen
            });
          }
          return client.focus();
        }
      }
      // 2. Si la app estaba cerrada, abrirla con parámetros de navegación directa
      if (self.clients.openWindow) {
        return self.clients.openWindow(urlToOpen);
      }
    })
  );
});
