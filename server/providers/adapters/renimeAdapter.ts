import { performance } from 'perf_hooks';
import type { AdapterHealthCheckResult } from './types.ts';
import {
  isAdapterEnabled,
  recordAdapterFailure,
  recordAdapterSuccess,
  updateAdapterBaseUrl,
} from './telemetry.ts';

const DEFAULT_RENIME_BASE_URL = 'https://api3.anova.cc.cd';
export const ALL_RENIME_PROVIDERS = ['animesalt', 'watchanimeworld', 'tooniboy'] as const;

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

export function resolveRenimeUrl(): string {
  const envUrl = (process.env.RENIME_API_URL || '').trim();
  const base = (isValidUrl(envUrl) ? envUrl : DEFAULT_RENIME_BASE_URL).replace(/\/+$/, '');
  updateAdapterBaseUrl('renime', base);
  return base;
}

export async function fetchRenimeApiJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const baseUrl = resolveRenimeUrl();
  if (!isAdapterEnabled('renime')) {
    return { ok: false, status: 503, data: null, error: 'API 3 (ReNime) disabled by administrator' };
  }

  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 6500);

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

    if (!res.ok || !parsed || parsed.success === false) {
      const errMsg = parsed?.error || parsed?.message || `HTTP ${res.status}`;
      recordAdapterFailure('renime', {
        latencyMs,
        status: res.status,
        endpoint: cleanPath.split('?')[0],
        message: errMsg,
        markUnhealthy: res.status >= 500 || res.status === 0,
      });
      return { ok: false, status: res.status, data: parsed, error: errMsg };
    }

    recordAdapterSuccess('renime', { latencyMs, status: res.status });
    return { ok: true, status: res.status, data: parsed as T };
  } catch (err: any) {
    clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - start);
    const msg = err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Network error');
    recordAdapterFailure('renime', {
      latencyMs,
      status: 0,
      endpoint: cleanPath.split('?')[0],
      message: msg,
      markUnhealthy: true,
    });
    return { ok: false, status: 0, data: null, error: msg };
  }
}

export async function checkRenimeAdapterHealth(): Promise<AdapterHealthCheckResult> {
  const baseUrl = resolveRenimeUrl();
  const start = performance.now();
  const [healthRes, provRes] = await Promise.all([
    fetchRenimeApiJson<any>('/api/health', { timeoutMs: 6500 }),
    fetchRenimeApiJson<any>('/api/providers', { timeoutMs: 6500 }),
  ]);
  const latencyMs = Math.round(performance.now() - start);

  const providersList: string[] = Array.isArray(provRes.data?.data?.providers)
    ? provRes.data.data.providers.map((p: any) => String(typeof p === 'string' ? p : p?.id || p?.name || '').toLowerCase()).filter(Boolean)
    : Array.isArray(provRes.data?.providers)
    ? provRes.data.providers.map((p: any) => String(typeof p === 'string' ? p : p?.id || p?.name || '').toLowerCase()).filter(Boolean)
    : [...ALL_RENIME_PROVIDERS];

  const payload = healthRes.data?.data || healthRes.data;
  const ok = Boolean(healthRes.ok && payload && (payload.status === 'healthy' || payload.status === 'ok' || healthRes.data?.success));

  if (ok) {
    recordAdapterSuccess('renime', { latencyMs, status: healthRes.status, providers: providersList });
  }

  return {
    id: 'renime',
    ok,
    status: healthRes.status,
    latencyMs,
    baseUrl,
    providers: providersList,
    details: { health: healthRes.data, providers: provRes.data },
    error: healthRes.error,
  };
}
