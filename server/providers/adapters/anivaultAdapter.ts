import { performance } from 'perf_hooks';
import type { AdapterHealthCheckResult } from './types.ts';
import {
  isAdapterEnabled,
  recordAdapterFailure,
  recordAdapterSuccess,
  updateAdapterBaseUrl,
} from './telemetry.ts';

const DEFAULT_ANIVAULT_BASE_URL = 'https://api.anova.cc.cd';

function isValidUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (/(?:^|\.)(?:railway\.app|vercel\.app)$/i.test(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function resolveAniVaultUrl(): string {
  const envUrl = (process.env.ANIVAULT_API_URL || '').trim();
  const base = (isValidUrl(envUrl) ? envUrl : DEFAULT_ANIVAULT_BASE_URL).replace(/\/+$/, '');
  updateAdapterBaseUrl('anivault', base);
  return base;
}

export interface AniVaultHttpResponse<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  isPartialDubFallbackToSub: boolean;
  error?: string;
}

/**
 * Typed HTTP caller for API 1 (https://api.anova.cc.cd).
 * Explicitly detects HTTP 206 partial fallback where requested `dub` returned `sub`.
 */
export async function fetchAniVaultApiJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; allowPartial?: boolean } = {}
): Promise<AniVaultHttpResponse<T>> {
  const baseUrl = resolveAniVaultUrl();
  if (!isAdapterEnabled('anivault')) {
    return {
      ok: false,
      status: 503,
      data: null,
      isPartialDubFallbackToSub: false,
      error: 'API 1 (AniVault) disabled by administrator',
    };
  }

  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10000);

  try {
    const res = await fetch(`${baseUrl}${cleanPath}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'AnOvA-Web/2.0',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - start);
    const parsed: any = await res.json().catch(() => null);
    const is206 = res.status === 206;

    if (!res.ok || !parsed) {
      const errMsg = parsed?.error || parsed?.message || `HTTP ${res.status}`;
      recordAdapterFailure('anivault', {
        latencyMs,
        status: res.status,
        endpoint: cleanPath.split('?')[0],
        message: errMsg,
        markUnhealthy: res.status >= 500 || res.status === 0,
      });
      return {
        ok: false,
        status: res.status,
        data: parsed,
        isPartialDubFallbackToSub: false,
        error: errMsg,
      };
    }

    const fallbackFlag =
      is206 ||
      Boolean(parsed?.warning && /dub\s+unavailable|fallback\s+to\s+sub/i.test(String(parsed.warning))) ||
      (typeof parsed?.requestedType === 'string' &&
        parsed.requestedType.toLowerCase() === 'dub' &&
        String(parsed?.type || '').toLowerCase() === 'sub');

    recordAdapterSuccess('anivault', {
      latencyMs,
      status: res.status,
      partialFallback: fallbackFlag,
    });

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
      isPartialDubFallbackToSub: fallbackFlag,
    };
  } catch (err: any) {
    clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - start);
    const msg = err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Network error');
    recordAdapterFailure('anivault', {
      latencyMs,
      status: 0,
      endpoint: cleanPath.split('?')[0],
      message: msg,
      markUnhealthy: true,
    });
    return {
      ok: false,
      status: 0,
      data: null,
      isPartialDubFallbackToSub: false,
      error: msg,
    };
  }
}

export async function checkAniVaultAdapterHealth(): Promise<AdapterHealthCheckResult> {
  const baseUrl = resolveAniVaultUrl();
  const start = performance.now();
  const res = await fetchAniVaultApiJson<any>('/api/health', { timeoutMs: 6500 });
  const latencyMs = Math.round(performance.now() - start);
  const sources = Array.isArray(res.data?.sources)
    ? res.data.sources
    : res.data?.providers && typeof res.data.providers === 'object'
    ? Object.keys(res.data.providers)
    : ['megaplay', 'anikoto', 'desidub', 'zokoanime'];

  if (res.ok) {
    recordAdapterSuccess('anivault', { latencyMs, status: res.status, providers: sources });
  }

  return {
    id: 'anivault',
    ok: res.ok && Boolean(res.data),
    status: res.status,
    latencyMs,
    baseUrl,
    providers: sources,
    details: res.data,
    error: res.error,
  };
}
