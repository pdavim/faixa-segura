// FaixaSegura RFC 8291 Web Push Service Worker Listener & Deep-Link Router (FS3-024)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'FaixaSegura SGIFR',
    body: 'Novo alerta preventivo nos seus terrenos registados.',
    url: '/?autostart=1',
    tag: 'faixasegura-hazard',
    parcelId: null,
    tab: null,
    subMode: null,
    channel: 'ACTIVE_FIRE_PROXIMITY',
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
      data: {
        url: payload.url || '/?autostart=1',
        parcelId: payload.parcelId || null,
        tab: payload.tab || null,
        subMode: payload.subMode || null,
        channel: payload.channel || null,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const rawTarget = data.url || '/?autostart=1';
  const targetUrlObj = new URL(rawTarget, self.location.origin);
  if (data.parcelId && !targetUrlObj.searchParams.get('parcel')) {
    targetUrlObj.searchParams.set('parcel', String(data.parcelId));
  }
  if (data.tab && !targetUrlObj.searchParams.get('tab')) {
    targetUrlObj.searchParams.set('tab', String(data.tab));
  }
  if (data.subMode && !targetUrlObj.searchParams.get('subMode')) {
    targetUrlObj.searchParams.set('subMode', String(data.subMode));
  }
  if (data.channel && !targetUrlObj.searchParams.get('channel')) {
    targetUrlObj.searchParams.set('channel', String(data.channel));
  }
  const targetUrl = targetUrlObj.href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          try {
            const deepLinkMsg = {
              url: targetUrl,
              parcelId: data.parcelId || targetUrlObj.searchParams.get('parcel') || null,
              tab: data.tab || targetUrlObj.searchParams.get('tab') || null,
              subMode: data.subMode || targetUrlObj.searchParams.get('subMode') || null,
              channel: data.channel || targetUrlObj.searchParams.get('channel') || null,
            };
            client.postMessage({
              type: 'NAVIGATE_DEEP_LINK',
              ...deepLinkMsg,
            });
            client.postMessage({
              type: 'FAIXASEGURA_PUSH_NAVIGATE',
              ...deepLinkMsg,
            });
          } catch {
            // Ignore cross-state message errors; fallback to client.focus()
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

// FS3-024: Automatic VAPID subscription rotation handler (iOS Safari / Chrome Push)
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
