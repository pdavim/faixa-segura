// FaixaSegura RFC 8291 Web Push Service Worker Listener
self.addEventListener('push', (event) => {
  let payload = {
    title: 'FaixaSegura SGIFR',
    body: 'Novo alerta preventivo nos seus terrenos registados.',
    url: '/?autostart=1',
    tag: 'faixasegura-hazard',
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    }
  } catch {
    // Fallback to plain text if non-JSON push payload
    try {
      payload.body = event.data ? event.data.text() : payload.body;
    } catch {
      // Keep default message
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: payload.tag,
      data: { url: payload.url || '/?autostart=1' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || '/?autostart=1';
  const targetUrl = new URL(rawTarget, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          try {
            client.postMessage({
              type: 'FAIXASEGURA_PUSH_NAVIGATE',
              url: targetUrl,
            });
            if ('navigate' in client && typeof client.navigate === 'function' && client.url !== targetUrl) {
              await client.navigate(targetUrl);
            }
          } catch {
            // Ignore cross-state navigation restrictions; SPA handles postMessage
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

// FS-021: Automatic VAPID subscription rotation handler (iOS Safari / Chrome Push)
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keyResp = await fetch('/api/notifications/webpush/vapid-public-key');
        if (!keyResp.ok) return;
        const { publicKey } = await keyResp.json();
        if (!publicKey || !self.registration?.pushManager) return;

        const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
        const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = atob(base64);
        const appServerKey = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
          appServerKey[i] = raw.charCodeAt(i);
        }

        const newSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey,
        });

        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({
            type: 'FAIXASEGURA_PUSH_SUBSCRIPTION_ROTATED',
            subscription: newSub.toJSON(),
          });
        }
      } catch {
        // Silent retry on next user session open
      }
    })()
  );
});

