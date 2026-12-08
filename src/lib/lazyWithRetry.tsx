import React from 'react';

const DYNAMIC_IMPORT_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /chunkloaderror/i,
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
  /failed to fetch/i,
  /load failed/i,
  /networkerror when attempting to fetch resource/i,
];

const STALE_CHUNK_RELOAD_STORAGE_KEY = 'faixasegura_chunk_reload_ts_v1';

export function isDynamicImportFailure(error: unknown): boolean {
  if (!error) return false;
  const name =
    typeof error === 'object' && 'name' in error && typeof (error as { name?: unknown }).name === 'string'
      ? (error as { name: string }).name
      : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'object' &&
          'message' in error &&
          typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
  const combined = `${name}: ${message}`;
  return DYNAMIC_IMPORT_ERROR_PATTERNS.some((re) => re.test(combined));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function importWithRetry<T>(
  importer: () => Promise<T>,
  options?: {
    retries?: number;
    baseDelayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  }
): Promise<T> {
  const maxRetries = options?.retries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 400;
  const sleepFn = options?.sleepFn ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await importer();
    } catch (err) {
      lastError = err;
      if (!isDynamicImportFailure(err) || attempt >= maxRetries) {
        throw err;
      }
      const jitterMs = Math.min(2500, Math.round(baseDelayMs * Math.pow(2.1, attempt)));
      await sleepFn(jitterMs);
    }
  }
  throw lastError;
}

export function shouldAttemptStaleChunkPageReload(
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
  nowMs: number = Date.now(),
  cooldownMs = 25_000
): boolean {
  if (!storage) return false;
  try {
    const prevRaw = storage.getItem(STALE_CHUNK_RELOAD_STORAGE_KEY);
    const prevTs = prevRaw ? Number(prevRaw) : 0;
    if (Number.isFinite(prevTs) && prevTs > 0 && nowMs - prevTs < cooldownMs) {
      return false;
    }
    storage.setItem(STALE_CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
    return true;
  } catch {
    return false;
  }
}

let vitePreloadListenerInstalled = false;

export function installVitePreloadErrorRecovery(): void {
  if (vitePreloadListenerInstalled || typeof window === 'undefined') return;
  vitePreloadListenerInstalled = true;

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    const storage = (() => {
      try {
        return window.sessionStorage;
      } catch {
        return null;
      }
    })();
    if (navigator.onLine !== false && shouldAttemptStaleChunkPageReload(storage)) {
      window.location.reload();
    }
  });
}

interface LazyChunkErrorBoundaryProps {
  moduleLabelPt: string;
  onRetry: () => void;
  children: React.ReactNode;
}

interface LazyChunkErrorBoundaryState {
  error: Error | null;
}

class LazyChunkErrorBoundary extends React.Component<
  LazyChunkErrorBoundaryProps,
  LazyChunkErrorBoundaryState
> {
  state: LazyChunkErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): LazyChunkErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error ?? 'Erro ao carregar módulo')),
    };
  }

  componentDidMount(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnlineRecovery);
    }
  }

  componentWillUnmount(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnlineRecovery);
    }
  }

  private handleOnlineRecovery = (): void => {
    if (this.state.error && isDynamicImportFailure(this.state.error)) {
      this.handleRetryClick();
    }
  };

  private handleRetryClick = (): void => {
    this.setState({ error: null });
    this.props.onRetry();
  };

  private handleHardReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const isChunkErr = isDynamicImportFailure(this.state.error);
    return (
      <div
        role="alert"
        data-testid="lazy-module-recovery-card"
        className="my-6 rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-[#161E2E] p-6 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
          {isChunkErr
            ? `Ligação interrompida ao carregar ${this.props.moduleLabelPt}`
            : `Ocorreu um erro ao abrir ${this.props.moduleLabelPt}`}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {isChunkErr
            ? 'O servidor esteve momentaneamente a retomar atividade ou a rede oscilou. Clique abaixo para retomar sem perder os seus dados.'
            : this.state.error.message}
        </p>
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={this.handleRetryClick}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors"
          >
            Tentar Novamente
          </button>
          <button
            type="button"
            onClick={this.handleHardReload}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition-colors"
          >
            Recarregar Página
          </button>
        </div>
      </div>
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  moduleLabelPt = 'este módulo'
): React.ComponentType<React.ComponentProps<T>> {
  let activeLazy = React.lazy(() => importWithRetry(importer));

  const RecoverableLazyComponent: React.FC<React.ComponentProps<T>> = (props) => {
    const [retryEpoch, setRetryEpoch] = React.useState(0);
    const LazyTarget = React.useMemo(() => {
      if (retryEpoch === 0) return activeLazy;
      activeLazy = React.lazy(() => importWithRetry(importer));
      return activeLazy;
    }, [retryEpoch]);

    return (
      <LazyChunkErrorBoundary
        moduleLabelPt={moduleLabelPt}
        onRetry={() => setRetryEpoch((n) => n + 1)}
      >
        <LazyTarget {...props} />
      </LazyChunkErrorBoundary>
    );
  };

  RecoverableLazyComponent.displayName = `LazyWithRetry(${moduleLabelPt})`;
  return RecoverableLazyComponent;
}
