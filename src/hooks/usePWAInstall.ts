import { useEffect, useState } from 'react';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type PushNotificationChannel =
  | 'ACTIVE_FIRE_PROXIMITY'
  | 'VILLAGE_GROUP_BUY'
  | 'CHIPPER_DAY_ROUTE'
  | 'ESCROW_RELEASED'
  | 'REGULATORY_DEADLINE';

export interface ResolvedPushDeepLink {
  url: string;
  parcelId: string | null;
  tab: 'today' | 'map' | 'certify' | 'providers' | 'user' | null;
  subMode: string | null;
  channel: PushNotificationChannel | null;
}

const CHANNEL_DEFAULT_ROUTES: Record<
  PushNotificationChannel,
  { tab: 'today' | 'map' | 'certify' | 'providers' | 'user'; subMode?: string }
> = {
  ACTIVE_FIRE_PROXIMITY: { tab: 'map' },
  VILLAGE_GROUP_BUY: { tab: 'certify', subMode: 'quotes' },
  CHIPPER_DAY_ROUTE: { tab: 'certify', subMode: 'chipper' },
  ESCROW_RELEASED: { tab: 'certify', subMode: 'quotes' },
  REGULATORY_DEADLINE: { tab: 'today' },
};

/**
 * Pure parser for Service Worker `NAVIGATE_DEEP_LINK` / `FAIXASEGURA_PUSH_NAVIGATE` payloads (`FS3-024`).
 */
export function parsePushDeepLinkMessage(
  rawPayload: unknown,
  origin = 'https://faixasegura.pt'
): ResolvedPushDeepLink | null {
  if (!rawPayload || typeof rawPayload !== 'object') return null;
  const payload = rawPayload as {
    type?: string;
    url?: string;
    parcelId?: string | null;
    tab?: string | null;
    subMode?: string | null;
    channel?: string | null;
  };
  if (
    payload.type !== 'NAVIGATE_DEEP_LINK' &&
    payload.type !== 'FAIXASEGURA_PUSH_NAVIGATE'
  ) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(payload.url || '/?autostart=1', origin);
  } catch {
    return null;
  }

  const rawChannel = (
    payload.channel ||
    parsedUrl.searchParams.get('channel') ||
    ''
  ).toUpperCase() as PushNotificationChannel;
  const validChannel: PushNotificationChannel | null =
    rawChannel in CHANNEL_DEFAULT_ROUTES ? rawChannel : null;

  const rawTab = (payload.tab || parsedUrl.searchParams.get('tab') || '').toLowerCase();
  const explicitTab =
    rawTab === 'today' ||
    rawTab === 'map' ||
    rawTab === 'certify' ||
    rawTab === 'providers' ||
    rawTab === 'user'
      ? rawTab
      : null;

  const defaultRoute = validChannel ? CHANNEL_DEFAULT_ROUTES[validChannel] : null;
  const resolvedTab = explicitTab ?? defaultRoute?.tab ?? null;
  const resolvedSubMode =
    payload.subMode || parsedUrl.searchParams.get('subMode') || defaultRoute?.subMode || null;
  const resolvedParcelId = payload.parcelId || parsedUrl.searchParams.get('parcel') || null;

  return {
    url: parsedUrl.href,
    parcelId: resolvedParcelId,
    tab: resolvedTab,
    subMode: resolvedSubMode,
    channel: validChannel,
  };
}

/**
 * FS3-024: Subscribes to Service Worker deep-link navigation & VAPID subscription rotation events.
 */
export function usePushDeepLinkListener(onDeepLink: (target: ResolvedPushDeepLink) => void): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return;

    const handleMessage = (ev: MessageEvent) => {
      const data = ev.data as
        | {
            type?: string;
            subscription?: PushSubscriptionJSON;
          }
        | undefined;

      if (
        data?.type === 'FAIXASEGURA_PUSH_SUBSCRIPTION_ROTATED' &&
        data.subscription?.endpoint
      ) {
        void authFetch('/api/notifications/webpush/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: data.subscription }),
        }).catch(() => {});
        return;
      }

      const resolved = parsePushDeepLinkMessage(
        ev.data,
        typeof window !== 'undefined' ? window.location.origin : 'https://faixasegura.pt'
      );
      if (resolved) {
        onDeepLink(resolved);
      }
    };

    navigator.serviceWorker.addEventListener?.('message', handleMessage);
    return () => {
      navigator.serviceWorker.removeEventListener?.('message', handleMessage);
    };
  }, [onDeepLink]);
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
