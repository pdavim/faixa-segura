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

const STALE_REACT_MISMATCH_PATTERNS = [
  /invalid hook call/i,
  /cannot read properties of null \(reading 'use[a-z0-9_]+'\)/i,
  /null is not an object \(evaluating '[^']*use[a-z0-9_]+'\)/i,
  /reading 'reactcurrentdispatcher'/i,
  /dispatcher is null/i,
];

const VITE_REACT_ENTRYPOINT_RE =
  /\/node_modules\/\.vite\/deps\/(react|react-dom|react-dom_client|react_jsx-dev-runtime|react_jsx-runtime)\.js\?(?:[^#]*&)?v=([a-z0-9]+)/i;

const VITE_REACT_CORE_CHUNK_RE =
  /\/node_modules\/\.vite\/deps\/(react-(?!dom\b|dom[-_]|is\b|is[-_])[a-z0-9_-]+\.js\?(?:[^#]*&)?v=[a-z0-9]+)/i;

export function isStaleReactModuleMismatchError(error: unknown): boolean {
  if (!error) return false;
  const message =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'object' &&
          'message' in error &&
          typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
  return STALE_REACT_MISMATCH_PATTERNS.some((re) => re.test(message));
}

export function detectDuplicateViteReactDepHash(resourceUrls: readonly string[]): boolean {
  // In Vite 8 (Rolldown), optimized entrypoints (react.js, react-dom_client.js, react_jsx-dev-runtime.js)
  // carry ?v=<browserHash> while internal shared chunks (react-4hkZzRew.js) carry ?v=<depHash>.
  // A true dual-React split happens when either:
  //  1) Multiple ?v= hashes appear across React entrypoints, OR
  //  2) Multiple distinct React core chunk URLs (react-<chunk>.js?v=...) are loaded in the same document.
  const entrypointHashes = new Set<string>();
  const coreChunkUrls = new Set<string>();

  for (const rawUrl of resourceUrls) {
    const entryMatch = VITE_REACT_ENTRYPOINT_RE.exec(rawUrl);
    if (entryMatch?.[2]) {
      entrypointHashes.add(entryMatch[2].toLowerCase());
      if (entrypointHashes.size > 1) {
        return true;
      }
      continue;
    }

    const coreChunkMatch = VITE_REACT_CORE_CHUNK_RE.exec(rawUrl);
    if (coreChunkMatch?.[1]) {
      coreChunkUrls.add(coreChunkMatch[1].toLowerCase());
      if (coreChunkUrls.size > 1) {
        return true;
      }
    }
  }
  return false;
}

function getLoadedBrowserResourceUrls(): string[] {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return [];
  }
  try {
    return performance.getEntriesByType('resource').map((entry) => entry.name);
  } catch {
    return [];
  }
}

function triggerSafePageReloadOnce(
  reloadFn?: () => void,
  storageOverride?: Pick<Storage, 'getItem' | 'setItem'> | null
): boolean {
  if (typeof window === 'undefined' && !reloadFn) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const storage =
    storageOverride !== undefined
      ? storageOverride
      : (() => {
          try {
            return window.sessionStorage;
          } catch {
            return null;
          }
        })();
  if (!shouldAttemptStaleChunkPageReload(storage)) {
    return false;
  }
  if (reloadFn) {
    reloadFn();
  } else {
    window.location.reload();
  }
  return true;
}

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
    getResourceUrlsFn?: () => readonly string[];
    reloadFn?: () => void;
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  }
): Promise<T> {
  const maxRetries = options?.retries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 400;
  const sleepFn = options?.sleepFn ?? defaultSleep;
  const getResourceUrls = options?.getResourceUrlsFn ?? getLoadedBrowserResourceUrls;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const loaded = await importer();
      if (detectDuplicateViteReactDepHash(getResourceUrls())) {
        if (triggerSafePageReloadOnce(options?.reloadFn, options?.storage)) {
          return await new Promise<T>(() => {
            // Keep Suspense fallback mounted while the page cleanly reloads with a single React instance
          });
        }
        throw new Error(
          'A aplicação foi atualizada em segundo plano. Recarregue a página para sincronizar os módulos React.'
        );
      }
      return loaded;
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
    triggerSafePageReloadOnce();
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

  componentDidCatch(error: Error): void {
    if (isStaleReactModuleMismatchError(error) || isDynamicImportFailure(error)) {
      triggerSafePageReloadOnce();
    }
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
    if (this.state.error && isStaleReactModuleMismatchError(this.state.error)) {
      this.handleHardReload();
      return;
    }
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
    const isReactMismatch = isStaleReactModuleMismatchError(this.state.error);
    return (
      <div
        role="alert"
        data-testid="lazy-module-recovery-card"
        className="my-6 rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-[#161E2E] p-6 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
          {isReactMismatch
            ? `Atualização detetada ao abrir ${this.props.moduleLabelPt}`
            : isChunkErr
              ? `Ligação interrompida ao carregar ${this.props.moduleLabelPt}`
              : `Ocorreu um erro ao abrir ${this.props.moduleLabelPt}`}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {isReactMismatch
            ? 'A aplicação recebeu uma atualização em segundo plano. Recarregue a página para sincronizar todos os módulos sem perder os seus dados.'
            : isChunkErr
              ? 'O servidor esteve momentaneamente a retomar atividade ou a rede oscilou. Clique abaixo para retomar sem perder os seus dados.'
              : this.state.error.message}
        </p>
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {!isReactMismatch && (
            <button
              type="button"
              onClick={this.handleRetryClick}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors"
            >
              Tentar Novamente
            </button>
          )}
          <button
            type="button"
            onClick={this.handleHardReload}
            className={
              isReactMismatch
                ? 'min-h-[40px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors'
                : 'min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition-colors'
            }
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
