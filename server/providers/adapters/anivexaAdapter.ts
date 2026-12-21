import { performance } from 'perf_hooks';
import {
  parseHlsAudioTracksFromM3u8,
  type AdapterHealthCheckResult,
  type ParsedHlsAudioTrack,
} from './types.ts';
import {
  isAdapterEnabled,
  recordAdapterFailure,
  recordAdapterSuccess,
  updateAdapterBaseUrl,
} from './telemetry.ts';

const DEFAULT_ANIVEXA_BASE_URL = 'https://api2.anova.cc.cd';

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

export function resolveAnivexaUrl(): string {
  const envUrl = (process.env.ANIVEXA_API_URL || '').trim();
  const base = (isValidUrl(envUrl) ? envUrl : DEFAULT_ANIVEXA_BASE_URL).replace(/\/+$/, '');
  updateAdapterBaseUrl('anivexa', base);
  return base;
}

// Verified capabilities discovered from API 2 live probes:
// - animedunya returns 404 for dub ("AnimeDunya only provides sub streams")
// - animeonsen returns DASH (.mpd + Bearer auth headers), not HLS
// - reanime & animesalt expose direct `/stream/:provider/...` `#EXTM3U` multi-audio playlists
export const ANIVEXA_PROVIDER_CAPABILITIES: Record<
  string,
  { subOnly?: boolean; playbackKind: 'hls' | 'dash' | 'mixed'; supportsDirectStreamEndpoint?: boolean }
> = {
  reanime: { playbackKind: 'hls', supportsDirectStreamEndpoint: true },
  animesalt: { playbackKind: 'hls', supportsDirectStreamEndpoint: true },
  kaa: { playbackKind: 'hls' },
  mmani: { playbackKind: 'hls' },
  animedunya: { subOnly: true, playbackKind: 'hls' },
  animegg: { playbackKind: 'mixed' },
  anihq: { playbackKind: 'hls' },
  anikoto: { playbackKind: 'hls' },
  animenosub: { playbackKind: 'hls' },
  anizone: { playbackKind: 'hls' },
  aniwaves: { playbackKind: 'hls' },
  pahenime: { playbackKind: 'hls' },
  animeonsen: { playbackKind: 'dash' },
  anipm: { playbackKind: 'hls' },
  animeheaven: { playbackKind: 'mixed' },
};

export async function fetchAnivexaApiJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const baseUrl = resolveAnivexaUrl();
  if (!isAdapterEnabled('anivexa')) {
    return { ok: false, status: 503, data: null, error: 'API 2 (Anivexa) disabled by administrator' };
  }

  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 6000);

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

    if (!res.ok || !parsed || parsed.error) {
      const errMsg = parsed?.error || parsed?.message || `HTTP ${res.status}`;
      recordAdapterFailure('anivexa', {
        latencyMs,
        status: res.status,
        endpoint: cleanPath.split('?')[0],
        message: errMsg,
        markUnhealthy: res.status >= 500 || res.status === 0,
      });
      return { ok: false, status: res.status, data: parsed, error: errMsg };
    }

    recordAdapterSuccess('anivexa', { latencyMs, status: res.status });
    return { ok: true, status: res.status, data: parsed as T };
  } catch (err: any) {
    clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - start);
    const msg = err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Network error');
    recordAdapterFailure('anivexa', {
      latencyMs,
      status: 0,
      endpoint: cleanPath.split('?')[0],
      message: msg,
      markUnhealthy: true,
    });
    return { ok: false, status: 0, data: null, error: msg };
  }
}

/**
 * Fetches API 2 direct `/stream/reanime/:id/:audio/:ep` or `/stream/animesalt/:slug/:audio` endpoint.
 * Note: Returns raw `#EXTM3U` playlist text (NOT JSON). Extracts genuine `#EXT-X-MEDIA:TYPE=AUDIO` tracks.
 */
export async function fetchAnivexaDirectM3u8Stream(params: {
  provider: 'reanime' | 'animesalt';
  anilistId?: number | null;
  episodeSlug?: string;
  ep: number;
  audio: 'sub' | 'dub';
}): Promise<{
  ok: boolean;
  playlistUrl: string;
  audioTracks: ParsedHlsAudioTrack[];
  error?: string;
}> {
  const baseUrl = resolveAnivexaUrl();
  if (!isAdapterEnabled('anivexa')) {
    return { ok: false, playlistUrl: '', audioTracks: [], error: 'API 2 disabled' };
  }

  const audioSeg = params.audio === 'dub' ? 'dub' : 'sub';
  const path =
    params.provider === 'reanime'
      ? `/stream/reanime/${Number(params.anilistId)}/${audioSeg}/${Math.max(1, params.ep)}`
      : `/stream/animesalt/${encodeURIComponent(params.episodeSlug || '')}/${audioSeg}`;

  const playlistUrl = `${baseUrl}${path}`;
  const start = performance.now();
  try {
    const res = await fetch(playlistUrl, {
      headers: { Accept: 'application/vnd.apple.mpegurl, text/plain, */*', 'User-Agent': 'AnOvA-Web/2.0' },
      signal: AbortSignal.timeout(7000),
    });
    const latencyMs = Math.round(performance.now() - start);
    const body = await res.text();

    if (!res.ok || !body.trim().startsWith('#EXTM3U')) {
      const msg = body.includes('{') ? 'Non-playlist JSON response' : `HTTP ${res.status}`;
      recordAdapterFailure('anivexa', {
        latencyMs,
        status: res.status,
        endpoint: `/stream/${params.provider}`,
        message: msg,
      });
      return { ok: false, playlistUrl, audioTracks: [], error: msg };
    }

    const tracks = parseHlsAudioTracksFromM3u8(body);
    recordAdapterSuccess('anivexa', { latencyMs, status: res.status });
    return { ok: true, playlistUrl, audioTracks: tracks };
  } catch (err: any) {
    const latencyMs = Math.round(performance.now() - start);
    const msg = err?.message || 'Direct stream fetch failed';
    recordAdapterFailure('anivexa', {
      latencyMs,
      status: 0,
      endpoint: `/stream/${params.provider}`,
      message: msg,
    });
    return { ok: false, playlistUrl, audioTracks: [], error: msg };
  }
}

export async function checkAnivexaAdapterHealth(): Promise<AdapterHealthCheckResult> {
  const baseUrl = resolveAnivexaUrl();
  const start = performance.now();
  // Real API 2 health route is `/health` (NOT `/api/health`)
  const [healthRes, provRes] = await Promise.all([
    fetchAnivexaApiJson<any>('/health', { timeoutMs: 6500 }),
    fetchAnivexaApiJson<any>('/providers', { timeoutMs: 6500 }),
  ]);
  const latencyMs = Math.round(performance.now() - start);

  const providersFromEndpoint: string[] = Array.isArray(provRes.data?.providers)
    ? provRes.data.providers.map((p: any) => String(typeof p === 'string' ? p : p?.name || p?.id || '').toLowerCase()).filter(Boolean)
    : Array.isArray(healthRes.data?.providers)
    ? healthRes.data.providers.map((p: any) => String(p).toLowerCase())
    : Object.keys(ANIVEXA_PROVIDER_CAPABILITIES);

  if (healthRes.ok) {
    recordAdapterSuccess('anivexa', {
      latencyMs,
      status: healthRes.status,
      providers: providersFromEndpoint,
    });
  }

  return {
    id: 'anivexa',
    ok: healthRes.ok && Boolean(healthRes.data),
    status: healthRes.status,
    latencyMs,
    baseUrl,
    providers: providersFromEndpoint,
    details: { health: healthRes.data, providers: provRes.data },
    error: healthRes.error,
  };
}
