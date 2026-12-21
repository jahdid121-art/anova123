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
import { getEffectiveZanixBaseUrl } from '../providerConfigStore.ts';
import { getCache, setCache } from '../../cache.ts';
import {
  normalizeAnimeFormat,
  scoreStrictTitleMatch,
  type NormalizedFormat,
} from '../../anivault/titleMatch.ts';
import { upsertCanonicalIdentity } from '../../core/canonicalIdentity.ts';
import { buildLocalHlsProxyUrl } from '../../core/hlsProxyUrl.ts';

// ==========================================
// API 4 — ZANIX ANIME API ADAPTER
// Target: VPS2 port 5060, PM2 process `anova-zanix-api`, project `/root/zanix-anime-api`
// Configured via server-side `ZANIX_API_URL` (or Super Admin runtime config).
// Never invents or guesses VPS2 public IP; never exposes keys to frontend.
// ==========================================

export interface ZanixAnimeSummary {
  id: string;
  slug?: string;
  anilistId?: number | null;
  malId?: number | null;
  title: string;
  japaneseTitle?: string;
  poster?: string;
  format?: NormalizedFormat | string;
  year?: number | null;
  subCount?: number | null;
  dubCount?: number | null;
  subAvailable?: boolean;
  dubAvailable?: boolean;
  totalEpisodes?: number | null;
  rating?: string | null;
  rank?: number | null;
  provider: 'zanix';
}

export interface ZanixEpisodeEntry {
  episodeId: string;
  number: number;
  title: string;
  jname?: string;
  isFiller?: boolean;
  subAvailable?: boolean;
  dubAvailable?: boolean;
}

export interface ZanixServerEntry {
  id: string;
  serverId: string;
  serverCode?: string;
  name: string;
  resolver: 'r-cloud' | 'z-cloud' | 'vidplay' | 't-cloud' | 'direct' | 'iframe' | string;
  category: 'sub' | 'dub' | 'raw';
  lang: 'japanese' | 'english' | string;
  language?: string;
  languageCode?: string;
  languageLabel?: string;
  episodeId: string;
  episodeNumber: number;
  cloudflareProtected: boolean;
  playableDirect: boolean;
  playbackMode?: 'direct' | 'iframe' | 'unavailable';
  embedUrl?: string | null;
  embedHost?: string | null;
  isMultiAudio?: boolean;
  status: 'ready' | 'cloudflare_protected' | 'unavailable';
  warning?: string;
}

export interface ZanixResolvedServerItem {
  serverId: string;
  serverCode: string;
  serverName: string;
  resolver: 'r-cloud' | 'z-cloud' | 'vidplay' | 't-cloud' | 'direct' | 'iframe' | string;
  audioType: 'sub' | 'dub' | 'raw';
  language: string;
  languageCode: string;
  languageLabel: string;
  isMultiAudio: boolean;
  playbackMode: 'direct' | 'iframe' | 'unavailable';
  streamType: 'hls' | 'mp4' | 'iframe' | 'none';
  available: boolean;
  verificationStatus: string;
  failureReason: string | null;
  cloudflareProtected?: boolean;
  streamUrl: string | null;
  embedUrl: string | null;
  resolution: string | null;
  subtitles: Array<{ url: string; lang: string; label: string; kind: string; default?: boolean }>;
  thumbnailsUrl: string | null;
  intro: { start: number; end: number } | null;
  outro: { start: number; end: number } | null;
}

export interface ZanixResolvedStream {
  ok: boolean;
  unavailable?: boolean;
  dubUnavailable?: boolean;
  rawUnavailable?: boolean;
  cloudflareProtected?: boolean;
  playableDirect?: boolean;
  playbackMode?: 'hls' | 'mp4' | 'iframe';
  streamUrl?: string;
  rawStreamUrl?: string | null;
  embedUrl?: string | null;
  referer?: string | null;
  serverName?: string;
  resolver?: string;
  provider?: string;
  detectedLanguage?: string;
  languageCode?: string;
  languageLabel?: string;
  audioTracks?: ParsedHlsAudioTrack[];
  subtitles?: Array<{ url: string; lang: string; label?: string; kind?: string }>;
  intro?: { start: number; end: number } | null;
  outro?: { start: number; end: number } | null;
  warning?: string;
  error?: string;
}

const CLOUDFLARE_HTML_PATTERNS = [
  /cf-browser-verification/i,
  /just a moment\.\.\./i,
  /\/cdn-cgi\/challenge-platform/i,
  /challenges\.cloudflare\.com/i,
  /cf-turnstile/i,
  /attention required!\s*\|\s*cloudflare/i,
  /checking if the site connection is secure/i,
];

const CLOUDFLARE_IFRAME_HOST_HINTS = [
  'challenges.cloudflare.com',
];

export function isCloudflareChallengeBody(body: string): boolean {
  if (!body || typeof body !== 'string') return false;
  return CLOUDFLARE_HTML_PATTERNS.some((re) => re.test(body));
}

export function detectCloudflareProtectedServer(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (
    raw.cloudflareProtected === true ||
    raw.cfProtected === true ||
    raw.cloudflare === true ||
    raw.requiresCaptcha === true ||
    raw.captchaRequired === true ||
    raw.challengeRequired === true
  ) {
    return true;
  }
  const warningText = String(raw.warning || raw.note || raw.reason || raw.error || raw.protection || '');
  if (/cloudflare|turnstile|captcha|cf-protected|bot\s+protection/i.test(warningText)) {
    return true;
  }
  const urlCandidate = String(raw.embedUrl || raw.iframeUrl || raw.url || '');
  if (urlCandidate) {
    try {
      const parsed = new URL(urlCandidate);
      if (CLOUDFLARE_IFRAME_HOST_HINTS.some((h) => parsed.hostname.toLowerCase().includes(h))) {
        return true;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return false;
}

export function detectZanixResolverKind(
  rawName: string,
  rawResolver?: string
): 'r-cloud' | 'z-cloud' | 'vidplay' | 't-cloud' | 'direct' | 'iframe' | string {
  const combined = `${rawResolver || ''} ${rawName || ''}`.toLowerCase();
  if (/\br[\s_-]?cloud\b|rapidcloud|rcloud|novuscloud/i.test(combined)) return 'r-cloud';
  if (/\bz[\s_-]?cloud\b|zcloud/i.test(combined)) return 'z-cloud';
  if (/\bvidplay\b|vidstream/i.test(combined)) return 'vidplay';
  if (/\bt[\s_-]?cloud\b|tcloud/i.test(combined)) return 't-cloud';
  if (/iframe|embed/i.test(combined)) return 'iframe';
  return (rawResolver || 'direct').toLowerCase().trim() || 'direct';
}

export function resolveZanixUrl(): {
  url: string;
  configured: boolean;
  source: 'env' | 'admin_config' | 'default' | 'unconfigured';
} {
  const eff = getEffectiveZanixBaseUrl();
  const configured = Boolean(eff.url);
  updateAdapterBaseUrl('zanix', eff.url, {
    configured,
    configSource: eff.source,
    docsUrl: eff.url ? `${eff.url}/health` : '',
  });
  return { url: eff.url, configured, source: eff.source };
}

function buildZanixHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'AnOvA-Web/2.0',
  };
  const apiKey = (process.env.ZANIX_API_KEY || process.env.ZANIX_API_SECRET || '').trim();
  if (apiKey) {
    headers['X-API-Key'] = apiKey;
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

export async function fetchZanixApiJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; retries?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; latencyMs: number; error?: string; cloudflareBlocked?: boolean }> {
  const { url: baseUrl, configured } = resolveZanixUrl();
  if (!configured) {
    return {
      ok: false,
      status: 0,
      data: null,
      latencyMs: 0,
      error: 'Zanix Anime API (port 5060 / anova-zanix-api) is not configured yet. Set ZANIX_API_URL in server environment or Admin API Monitoring.',
    };
  }
  if (!isAdapterEnabled('zanix')) {
    return {
      ok: false,
      status: 503,
      data: null,
      latencyMs: 0,
      error: 'API 4 (Zanix Anime API) is disabled by administrator.',
    };
  }

  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const maxAttempts = Math.max(1, (opts.retries ?? 1) + 1);
  const timeoutMs = opts.timeoutMs ?? 7000;
  let lastResult: { ok: boolean; status: number; data: T | null; latencyMs: number; error?: string; cloudflareBlocked?: boolean } = {
    ok: false,
    status: 0,
    data: null,
    latencyMs: 0,
    error: 'Request failed',
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${cleanPath}`, {
        headers: buildZanixHeaders(),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const text = await res.text();

      if (isCloudflareChallengeBody(text)) {
        const errMsg = 'Upstream Zanix endpoint returned a Cloudflare challenge page (not bypassed).';
        recordAdapterFailure('zanix', {
          latencyMs,
          status: res.status || 403,
          endpoint: cleanPath.split('?')[0],
          message: errMsg,
          degraded: true,
        });
        return {
          ok: false,
          status: res.status || 403,
          data: null,
          latencyMs,
          error: errMsg,
          cloudflareBlocked: true,
        };
      }

      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }

      if (!res.ok || !parsed || parsed.success === false) {
        const errMsg = parsed?.error || parsed?.message || `HTTP ${res.status}`;
        lastResult = { ok: false, status: res.status, data: parsed, latencyMs, error: errMsg };
        if (res.status >= 500 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 * attempt));
          continue;
        }
        recordAdapterFailure('zanix', {
          latencyMs,
          status: res.status,
          endpoint: cleanPath.split('?')[0],
          message: errMsg,
          markUnhealthy: res.status >= 500 || res.status === 0,
          degraded: res.status >= 400 && res.status < 500,
        });
        return lastResult;
      }

      recordAdapterSuccess('zanix', { latencyMs, status: res.status });
      return { ok: true, status: res.status, data: parsed as T, latencyMs };
    } catch (err: any) {
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const msg = err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Network error');
      lastResult = { ok: false, status: 0, data: null, latencyMs, error: msg };
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      recordAdapterFailure('zanix', {
        latencyMs,
        status: 0,
        endpoint: cleanPath.split('?')[0],
        message: msg,
        markUnhealthy: true,
      });
      return lastResult;
    }
  }

  return lastResult;
}

/**
 * Tries candidate endpoint paths in order so Zanix works seamlessly whether mounted at
 * `/api/v1/*`, `/api/*`, or root routes (`/*`).
 */
async function fetchZanixWithPathFallback<T = any>(
  paths: string[],
  opts: { timeoutMs?: number; retries?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; latencyMs: number; matchedPath?: string; error?: string; cloudflareBlocked?: boolean }> {
  let lastRes: any = { ok: false, status: 0, data: null, latencyMs: 0, error: 'No endpoint responded' };
  for (const p of paths) {
    const res = await fetchZanixApiJson<T>(p, {
      timeoutMs: opts.timeoutMs ?? 6500,
      retries: opts.retries ?? 0,
    });
    if (res.ok && res.data) {
      return { ...res, matchedPath: p };
    }
    lastRes = res;
    // Stop immediately on network failure, unconfigured, disabled, or Cloudflare block
    if (res.status === 0 || res.status === 503 || res.cloudflareBlocked) {
      return lastRes;
    }
    // Only try alternate route path when upstream returned 404/405
    if (res.status !== 404 && res.status !== 405) {
      return lastRes;
    }
  }
  return lastRes;
}

export async function checkZanixAdapterHealth(): Promise<AdapterHealthCheckResult> {
  const { url: baseUrl, configured } = resolveZanixUrl();
  if (!configured) {
    return {
      id: 'zanix',
      ok: false,
      configured: false,
      healthState: 'offline',
      status: 0,
      latencyMs: 0,
      baseUrl: '',
      providers: ['r-cloud', 't-cloud'],
      features: [
        'Search',
        'Details',
        'Episodes',
        'Per-Episode Servers',
        'SUB/DUB',
        'R-Cloud Resolver',
        'T-Cloud Resolver',
        'CF-Iframe Guard',
      ],
      error: 'ZANIX_API_URL not configured (VPS2 port 5060 / anova-zanix-api). Configure HTTPS reverse proxy URL in Secrets or Admin Monitoring.',
    };
  }

  const start = performance.now();
  const res = await fetchZanixWithPathFallback<any>(['/health', '/api/health', '/api/v1/health', '/'], {
    timeoutMs: 6000,
    retries: 0,
  });
  const latencyMs = Math.round(performance.now() - start);
  const payload = res.data?.data || res.data || {};
  const providers: string[] = Array.isArray(payload?.resolvers)
    ? payload.resolvers.map((r: any) => String(r).toLowerCase())
    : Array.isArray(payload?.servers)
    ? payload.servers.map((s: any) => String(s).toLowerCase())
    : Array.isArray(payload?.providers)
    ? payload.providers.map((p: any) => String(typeof p === 'string' ? p : p?.id || p?.name || '').toLowerCase()).filter(Boolean)
    : ['r-cloud', 't-cloud'];

  const ok = Boolean(
    res.ok &&
      res.data &&
      (payload.status === 'ok' ||
        payload.status === 'healthy' ||
        payload.status === 'online' ||
        payload.ok === true ||
        res.data?.ok === true ||
        res.data?.success === true ||
        typeof payload.name === 'string' ||
        Array.isArray(payload.routes))
  );

  const healthState = ok ? (latencyMs > 4000 ? 'degraded' : 'online') : res.status >= 400 && res.status < 500 ? 'degraded' : 'offline';

  if (ok) {
    recordAdapterSuccess('zanix', {
      latencyMs,
      status: res.status,
      providers,
      degraded: healthState === 'degraded',
    });
  }

  return {
    id: 'zanix',
    ok,
    configured: true,
    healthState,
    status: res.status,
    latencyMs,
    baseUrl,
    providers,
    features: [
      'Search',
      'Details',
      'Episodes',
      'Per-Episode Servers',
      'SUB/DUB',
      'R-Cloud Resolver',
      'T-Cloud Resolver',
      'CF-Iframe Guard',
    ],
    details: res.data,
    error: ok ? undefined : res.error || 'Zanix health probe failed',
  };
}

function normalizeZanixAnimeItem(raw: any): ZanixAnimeSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.animeId || raw.slug || '').trim();
  const slug = String(raw.slug || '').trim() || undefined;
  const title = String(raw.title || raw.name || raw.englishTitle || raw.romajiTitle || '').trim();
  if (!id || !title) return null;

  const episodesObj = raw.episodes && typeof raw.episodes === 'object' ? raw.episodes : {};
  const subCount = Number(episodesObj.sub ?? raw.subCount ?? raw.sub ?? 0) || null;
  const dubCount = Number(episodesObj.dub ?? raw.dubCount ?? raw.dub ?? 0) || null;
  const totalEpisodes =
    Number(episodesObj.total ?? episodesObj.eps ?? raw.totalEpisodes ?? raw.episodeCount ?? subCount ?? 0) || null;
  const rawFormat = String(raw.type || raw.format || '').trim();
  const normFmt = normalizeAnimeFormat(rawFormat) || rawFormat || 'TV';
  const anilistId = Number(raw.anilistId || raw.alId || 0) || null;
  const malId = Number(raw.malId || 0) || null;
  const year = Number(raw.year || raw.releaseDate || raw.airedYear || 0) || null;
  const rank = Number(raw.rank || 0) || null;

  return {
    id,
    slug,
    anilistId,
    malId,
    title,
    japaneseTitle: String(raw.jname || raw.japaneseTitle || raw.nativeTitle || '').trim() || undefined,
    poster: String(raw.poster || raw.image || raw.coverImage || '').trim() || undefined,
    format: normFmt,
    year: year && year > 1950 && year < 2100 ? year : null,
    subCount,
    dubCount,
    subAvailable: subCount !== null ? subCount > 0 : Boolean(raw.hasSub ?? raw.subAvailable ?? true),
    dubAvailable: dubCount !== null ? dubCount > 0 : Boolean(raw.hasDub ?? raw.dubAvailable ?? false),
    totalEpisodes,
    rating: raw.rating ? String(raw.rating) : null,
    rank,
    provider: 'zanix',
  };
}

export async function zanixGetHome(): Promise<{
  ok: boolean;
  configured: boolean;
  spotlight: ZanixAnimeSummary[];
  newAdded: ZanixAnimeSummary[];
  top10: ZanixAnimeSummary[];
  genres: string[];
  error?: string;
}> {
  const cacheKey = 'zanix_home_v1';
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      spotlight: [],
      newAdded: [],
      top10: [],
      genres: [],
      error: 'Zanix Anime API is not configured.',
    };
  }

  const res = await fetchZanixWithPathFallback<any>(['/api/home', '/api/v1/home', '/home'], {
    timeoutMs: 8000,
    retries: 1,
  });

  if (!res.ok || !res.data) {
    return {
      ok: false,
      configured: true,
      spotlight: [],
      newAdded: [],
      top10: [],
      genres: [],
      error: res.error || 'Zanix homepage discovery failed',
    };
  }

  const payload = res.data?.data || res.data || {};
  const mapList = (list: any): ZanixAnimeSummary[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: ZanixAnimeSummary[] = [];
    for (const item of list) {
      const norm = normalizeZanixAnimeItem(item);
      if (norm && !seen.has(norm.id)) {
        seen.add(norm.id);
        out.push(norm);
      }
    }
    return out;
  };

  const out = {
    ok: true,
    configured: true,
    spotlight: mapList(payload.spotlight),
    newAdded: mapList(payload.newAdded || payload.latest || payload.recent),
    top10: mapList(payload.top10 || payload.trending),
    genres: Array.isArray(payload.genres) ? payload.genres.map((g: any) => String(g || '').trim()).filter(Boolean) : [],
  };
  setCache(cacheKey, out, 180);
  return out;
}

export async function zanixSearch(query: string, page: number = 1): Promise<{
  ok: boolean;
  configured: boolean;
  results: ZanixAnimeSummary[];
  page: number;
  hasNextPage: boolean;
  error?: string;
}> {
  const q = String(query || '').trim();
  if (!q) {
    return { ok: true, configured: resolveZanixUrl().configured, results: [], page: 1, hasNextPage: false };
  }

  const cacheKey = `zanix_search_v2:${q.toLowerCase()}:${page}`;
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      results: [],
      page,
      hasNextPage: false,
      error: 'Zanix Anime API is not configured (set ZANIX_API_URL).',
    };
  }

  const encQ = encodeURIComponent(q);
  const encP = encodeURIComponent(String(Math.max(1, page)));
  const res = await fetchZanixWithPathFallback<any>(
    [
      `/api/search?q=${encQ}&page=${encP}`,
      `/api/v1/search?q=${encQ}&page=${encP}`,
      `/api/anime/search?q=${encQ}&page=${encP}`,
      `/search?q=${encQ}&page=${encP}`,
    ],
    { timeoutMs: 7500, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      configured: true,
      results: [],
      page,
      hasNextPage: false,
      error: res.error || 'Zanix search failed',
    };
  }

  const payload = res.data?.data || res.data;
  const rawList: any[] =
    (Array.isArray(payload?.items) && payload.items) ||
    (Array.isArray(payload?.animes) && payload.animes) ||
    (Array.isArray(payload?.results) && payload.results) ||
    (Array.isArray(payload) && payload) ||
    [];

  const seen = new Set<string>();
  const results: ZanixAnimeSummary[] = [];
  for (const item of rawList) {
    const norm = normalizeZanixAnimeItem(item);
    if (norm && !seen.has(norm.id)) {
      seen.add(norm.id);
      results.push(norm);
    }
  }

  const out = {
    ok: true,
    configured: true,
    results,
    page: Math.max(1, page),
    hasNextPage: Boolean(payload?.hasNextPage),
  };
  setCache(cacheKey, out, 180);
  return out;
}

export async function zanixGetInfo(animeId: string): Promise<{
  ok: boolean;
  configured: boolean;
  data: any | null;
  error?: string;
}> {
  const cleanId = String(animeId || '').trim().replace(/^zanix-/i, '');
  if (!cleanId) {
    return { ok: false, configured: resolveZanixUrl().configured, data: null, error: 'Missing animeId' };
  }
  const cacheKey = `zanix_info_v2:${cleanId}`;
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return { ok: false, configured: false, data: null, error: 'Zanix Anime API is not configured.' };
  }

  const encId = encodeURIComponent(cleanId);
  const res = await fetchZanixWithPathFallback<any>(
    [
      `/api/anime/${encId}`,
      `/api/v1/anime/${encId}`,
      `/api/info/${encId}`,
      `/info/${encId}`,
    ],
    { timeoutMs: 7500, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return { ok: false, configured: true, data: null, error: res.error || 'Zanix info lookup failed' };
  }

  const payload = res.data?.data || res.data;
  const out = { ok: true, configured: true, data: payload };
  setCache(cacheKey, out, 300);
  return out;
}

export async function zanixGetEpisodes(animeId: string): Promise<{
  ok: boolean;
  configured: boolean;
  animeId?: string;
  slug?: string;
  animeTitle?: string;
  anilistId?: number | null;
  malId?: number | null;
  totalEpisodes?: number;
  episodes: ZanixEpisodeEntry[];
  error?: string;
}> {
  const cleanId = String(animeId || '').trim().replace(/^zanix-/i, '');
  if (!cleanId) {
    return { ok: false, configured: resolveZanixUrl().configured, episodes: [], error: 'Missing animeId' };
  }
  const cacheKey = `zanix_eps_v2:${cleanId}`;
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return { ok: false, configured: false, episodes: [], error: 'Zanix Anime API is not configured.' };
  }

  const encId = encodeURIComponent(cleanId);
  const res = await fetchZanixWithPathFallback<any>(
    [
      `/api/anime/${encId}/episodes`,
      `/api/v1/episodes/${encId}`,
      `/api/episodes/${encId}`,
      `/episodes/${encId}`,
    ],
    { timeoutMs: 8000, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return { ok: false, configured: true, episodes: [], error: res.error || 'Zanix episodes lookup failed' };
  }

  const payload = res.data?.data || res.data;
  const rawList: any[] =
    (Array.isArray(payload?.episodes) && payload.episodes) ||
    (Array.isArray(payload?.results) && payload.results) ||
    (Array.isArray(payload) && payload) ||
    [];

  const episodes: ZanixEpisodeEntry[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const ep = rawList[i];
    if (!ep || typeof ep !== 'object') continue;
    const epId = String(ep.episodeId || ep.id || ep.slug || '').trim();
    const num = Number(ep.episodeNumber ?? ep.number ?? ep.ep ?? i + 1);
    if (!epId || !Number.isFinite(num) || num < 1) continue;
    episodes.push({
      episodeId: epId,
      number: num,
      title: String(ep.title || ep.name || `Episode ${num}`).trim(),
      jname: typeof ep.jname === 'string' && ep.jname.trim() ? ep.jname.trim() : undefined,
      isFiller: Boolean(ep.isFiller || ep.filler),
      subAvailable:
        ep.hasSub !== undefined
          ? Boolean(ep.hasSub)
          : ep.subAvailable !== undefined
          ? Boolean(ep.subAvailable)
          : undefined,
      dubAvailable:
        ep.hasDub !== undefined
          ? Boolean(ep.hasDub)
          : ep.dubAvailable !== undefined
          ? Boolean(ep.dubAvailable)
          : undefined,
    });
  }

  const out = {
    ok: true,
    configured: true,
    animeId: String(payload?.animeId || cleanId),
    slug: typeof payload?.slug === 'string' ? payload.slug : undefined,
    animeTitle: typeof payload?.animeTitle === 'string' ? payload.animeTitle : undefined,
    anilistId: Number(payload?.anilistId || 0) || null,
    malId: Number(payload?.malId || 0) || null,
    totalEpisodes: Number(payload?.totalEpisodes || episodes.length) || episodes.length,
    episodes,
  };
  setCache(cacheKey, out, 300);
  return out;
}

export async function zanixGetEpisodeServers(
  episodeId: string,
  episodeNumber: number = 1
): Promise<{
  ok: boolean;
  configured: boolean;
  provenance?: any;
  sub: ZanixServerEntry[];
  dub: ZanixServerEntry[];
  raw: ZanixServerEntry[];
  error?: string;
}> {
  const cleanEpId = String(episodeId || '').trim();
  if (!cleanEpId) {
    return { ok: false, configured: resolveZanixUrl().configured, sub: [], dub: [], raw: [], error: 'Missing episodeId' };
  }

  const cacheKey = `zanix_srv_v3:${cleanEpId}`;
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return { ok: false, configured: false, sub: [], dub: [], raw: [], error: 'Zanix Anime API is not configured.' };
  }

  const encEpId = encodeURIComponent(cleanEpId);
  const res = await fetchZanixWithPathFallback<any>(
    [
      `/api/episode/${encEpId}/servers`,
      `/api/v1/servers?episodeId=${encEpId}`,
      `/api/servers?episodeId=${encEpId}`,
      `/api/episode/servers?animeEpisodeId=${encEpId}`,
      `/servers?episodeId=${encEpId}`,
    ],
    { timeoutMs: 7500, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return { ok: false, configured: true, sub: [], dub: [], raw: [], error: res.error || 'Zanix server discovery failed' };
  }

  const payload = res.data?.data || res.data;
  const subRaw: any[] = Array.isArray(payload?.sub)
    ? payload.sub
    : Array.isArray(payload?.servers?.sub)
    ? payload.servers.sub
    : [];
  const dubRaw: any[] = Array.isArray(payload?.dub)
    ? payload.dub
    : Array.isArray(payload?.servers?.dub)
    ? payload.servers.dub
    : [];
  const rawList: any[] = Array.isArray(payload?.raw)
    ? payload.raw
    : Array.isArray(payload?.servers?.raw)
    ? payload.servers.raw
    : [];

  if (Array.isArray(payload?.servers)) {
    const needSubDub = subRaw.length === 0 && dubRaw.length === 0;
    const needRaw = rawList.length === 0;
    if (needSubDub || needRaw) {
      for (const s of payload.servers) {
        const cat = String(s?.audioType || s?.category || s?.type || 'sub').trim().toLowerCase();
        if (cat === 'raw') {
          if (needRaw) rawList.push(s);
        } else if (cat === 'dub') {
          if (needSubDub) dubRaw.push(s);
        } else if (needSubDub) {
          subRaw.push(s);
        }
      }
    }
  }

  const mapList = (list: any[], cat: 'sub' | 'dub' | 'raw'): ZanixServerEntry[] => {
    const out: ZanixServerEntry[] = [];
    const seen = new Set<string>();
    list.forEach((raw, idx) => {
      const rawName = String(
        typeof raw === 'string'
          ? raw
          : raw?.serverName || raw?.name || raw?.resolver || raw?.serverCode || raw?.id || `Server ${idx + 1}`
      ).trim();
      const rawServerCode = String(
        typeof raw === 'string' ? raw : raw?.serverCode || raw?.resolver || rawName
      )
        .trim()
        .toLowerCase();
      const rawServerId = String(
        typeof raw === 'string' ? raw : raw?.serverId || raw?.id || rawServerCode || rawName
      )
        .trim()
        .toLowerCase();
      if (!rawName) return;

      const dedupeKey = `${cat}:${rawServerId}:${rawServerCode}:${rawName.toLowerCase()}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);

      const resolver = detectZanixResolverKind(rawName, typeof raw === 'object' ? raw?.resolver || raw?.serverCode : undefined);
      const cfProtected = detectCloudflareProtectedServer(raw);
      const embedUrl =
        typeof raw === 'object' &&
        typeof (raw.embedUrl || raw.iframeUrl) === 'string' &&
        /^https?:\/\//i.test(raw.embedUrl || raw.iframeUrl)
          ? String(raw.embedUrl || raw.iframeUrl).trim()
          : null;
      const embedHost =
        typeof raw === 'object' && typeof raw.embedHost === 'string' ? raw.embedHost.trim() : null;
      const hasDirectUrl = Boolean(
        typeof raw === 'object' &&
          typeof (raw.directStreamUrl || raw.streamUrl) === 'string' &&
          /^https?:\/\//i.test(raw.directStreamUrl || raw.streamUrl)
      );

      // R-Cloud supports direct HLS via /resolve; Z-Cloud and VidPlay are iframe embeds;
      // RAW sources with only an embedUrl (such as T-Cloud RAW) must remain iframe-only without fabricating HLS/MP4.
      const isKnownIframeServer = resolver === 'z-cloud' || resolver === 'vidplay' || resolver === 'iframe';
      const isRawEmbedOnly = cat === 'raw' && Boolean(embedUrl) && !hasDirectUrl;
      const isIframeOnly =
        cfProtected ||
        isKnownIframeServer ||
        isRawEmbedOnly ||
        Boolean(typeof raw === 'object' && (raw?.iframeOnly === true || raw?.playbackType === 'iframe' || raw?.direct === false));

      const labelPrefix =
        resolver === 'r-cloud'
          ? 'Zanix • R-Cloud'
          : resolver === 'z-cloud'
          ? 'Zanix • Z-Cloud'
          : resolver === 'vidplay'
          ? 'Zanix • VidPlay'
          : resolver === 't-cloud'
          ? 'Zanix • T-Cloud'
          : `Zanix • ${rawName}`;

      const rawMetaLanguage =
        typeof raw === 'object' && typeof raw.language === 'string' && raw.language.trim()
          ? raw.language.trim()
          : undefined;
      const rawMetaLangCode =
        typeof raw === 'object' && typeof raw.languageCode === 'string' && raw.languageCode.trim()
          ? raw.languageCode.trim().toLowerCase()
          : undefined;
      const rawMetaLangLabel =
        typeof raw === 'object' && typeof raw.languageLabel === 'string' && raw.languageLabel.trim()
          ? raw.languageLabel.trim()
          : undefined;

      // Never assume Japanese for RAW unless actual source metadata confirms Japanese
      const resolvedLang =
        cat === 'raw'
          ? rawMetaLangCode === 'ja' || (rawMetaLanguage && /^japanese$/i.test(rawMetaLanguage))
            ? 'japanese'
            : rawMetaLangCode || (rawMetaLanguage ? rawMetaLanguage.toLowerCase() : 'unknown')
          : cat === 'dub'
          ? 'english'
          : 'japanese';

      const languageLabel =
        rawMetaLangLabel ||
        (cat === 'raw'
          ? rawMetaLanguage
            ? `${rawMetaLanguage} (RAW)`
            : 'RAW'
          : cat === 'dub'
          ? 'English (DUB)'
          : 'Japanese (SUB)');

      const isMultiAudio = Boolean(
        typeof raw === 'object' &&
          raw?.audio?.isMultiAudio === true &&
          Array.isArray(raw?.audio?.audioTracks) &&
          raw.audio.audioTracks.length > 1
      );

      out.push({
        id: `zanix-${rawServerId.replace(/[^a-z0-9]+/g, '-')}-${cat}-${idx}`,
        serverId: rawServerId || rawName.toLowerCase(),
        serverCode: rawServerCode || resolver,
        name: cfProtected ? `${labelPrefix} (CF Protected)` : labelPrefix,
        resolver,
        category: cat,
        lang: resolvedLang,
        ...(rawMetaLanguage ? { language: rawMetaLanguage } : {}),
        ...(rawMetaLangCode ? { languageCode: rawMetaLangCode } : {}),
        languageLabel,
        episodeId: cleanEpId,
        episodeNumber: Number(payload?.provenance?.episodeNumber || episodeNumber || 1),
        cloudflareProtected: cfProtected,
        playableDirect: !isIframeOnly,
        playbackMode: cfProtected ? 'unavailable' : isIframeOnly ? 'iframe' : 'direct',
        embedUrl,
        embedHost,
        isMultiAudio,
        status: cfProtected ? 'cloudflare_protected' : 'ready',
        warning: cfProtected
          ? 'Cloudflare-protected iframe server — cannot be marked as a direct playable stream.'
          : undefined,
      });
    });
    return out;
  };

  const out = {
    ok: true,
    configured: true,
    provenance: payload?.provenance || null,
    sub: mapList(subRaw, 'sub'),
    dub: mapList(dubRaw, 'dub'),
    raw: mapList(rawList, 'raw'),
  };
  setCache(cacheKey, out, 180);
  return out;
}

export function buildZanixHlsProxyUrl(targetUrl: string, referer?: string | null): string {
  const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
  return `/api/zanix/proxy/hls?url=${encodeURIComponent(targetUrl)}${refPart}`;
}

export function buildZanixVideoProxyUrl(targetUrl: string, referer?: string | null): string {
  const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
  return `/api/zanix/proxy/video?url=${encodeURIComponent(targetUrl)}${refPart}`;
}

export function buildZanixSubtitleProxyUrl(targetUrl: string, referer?: string | null): string {
  const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
  return `/api/zanix/proxy/subtitle?url=${encodeURIComponent(targetUrl)}${refPart}`;
}

/**
 * Lightweight single-shot verification for unverified direct HLS streams (e.g. HD-1 AES-128 nodes).
 * Checks master -> first variant -> AES-128 key (if present) + first segment.
 * Never retries permanent 400/404 endlessly; returns an honest verdict so broken direct streams
 * don't hang playback at 0:00.
 */
async function probeZanixDirectHlsPlayable(
  rawDirectUrl: string,
  referer?: string | null
): Promise<{ playable: boolean; reason?: string }> {
  const headers: Record<string, string> = {
    Accept: '*/*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };
  if (referer) headers.Referer = referer;

  const fetchText = async (u: string, timeoutMs = 4500) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs);
    try {
      const r = await fetch(u, { headers, signal: c.signal });
      clearTimeout(t);
      return { ok: r.ok, status: r.status, text: r.ok ? await r.text() : '' };
    } catch (e: any) {
      clearTimeout(t);
      return { ok: false, status: 0, text: '', err: e?.message || 'probe failed' };
    }
  };

  const fetchProbe = async (u: string, timeoutMs = 4500) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs);
    try {
      const r = await fetch(u, {
        headers: { ...headers, Range: 'bytes=0-1023' },
        signal: c.signal,
      });
      clearTimeout(t);
      // Consume tiny body or cancel cleanly
      try { await r.body?.cancel(); } catch {}
      return { ok: r.ok || r.status === 206, status: r.status };
    } catch {
      clearTimeout(t);
      return { ok: false, status: 0 };
    }
  };

  const m1 = await fetchText(rawDirectUrl);
  if (!m1.ok || !m1.text.trimStart().startsWith('#EXTM3U')) {
    return { playable: false, reason: `Master playlist returned HTTP ${m1.status || 'error'}` };
  }

  let mediaText = m1.text;
  let mediaBase = rawDirectUrl;

  // If master playlist, descend into first variant
  if (m1.text.includes('#EXT-X-STREAM-INF')) {
    const firstVar = m1.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (!firstVar) return { playable: false, reason: 'Master playlist has no variants' };
    const varUrl = new URL(firstVar, rawDirectUrl).toString();
    const m2 = await fetchText(varUrl);
    if (!m2.ok || !m2.text.trimStart().startsWith('#EXTM3U')) {
      return { playable: false, reason: `Variant playlist returned HTTP ${m2.status || 'error'}` };
    }
    mediaText = m2.text;
    mediaBase = varUrl;
  }

  // If AES-128 key exists, verify key URI is actually reachable
  const keyMatch = mediaText.match(/#EXT-X-KEY:[^\n]*URI="([^"]+)"/i);
  if (keyMatch?.[1]) {
    const keyUrl = new URL(keyMatch[1], mediaBase).toString();
    const keyRes = await fetchProbe(keyUrl);
    if (!keyRes.ok) {
      return { playable: false, reason: `Upstream HLS AES-128 key returned HTTP ${keyRes.status || 'error'}` };
    }
  }

  // Verify first media segment is actually reachable
  const firstSeg = mediaText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (firstSeg) {
    const segUrl = new URL(firstSeg, mediaBase).toString();
    const segRes = await fetchProbe(segUrl);
    if (!segRes.ok) {
      return { playable: false, reason: `Upstream HLS segment returned HTTP ${segRes.status || 'error'}` };
    }
  }

  return { playable: true };
}

function isVerifiedVideoStreamUrl(url: string): { valid: boolean; mode: 'hls' | 'mp4' | 'invalid' } {
  const s = String(url || '').trim();
  if (!s || !/^https?:\/\//i.test(s)) return { valid: false, mode: 'invalid' };
  const lower = s.toLowerCase();
  if (lower.includes('.m3u8') || lower.includes('/hls/') || lower.includes('master.txt')) {
    return { valid: true, mode: 'hls' };
  }
  if (lower.includes('.mp4') || lower.includes('video/mp4')) {
    return { valid: true, mode: 'mp4' };
  }
  return { valid: false, mode: 'invalid' };
}

function normalizeResolvedServerFromLivePayload(
  raw: any,
  requestedCategory: 'sub' | 'dub' | 'raw'
): ZanixResolvedServerItem | null {
  if (!raw || typeof raw !== 'object') return null;

  const rawAudioType = String(
    raw.audioType || raw.audio?.primaryAudioType || raw.type || ''
  )
    .trim()
    .toLowerCase();

  // Strictly enforce SUB / DUB / RAW isolation: never mix audio categories
  if (rawAudioType && rawAudioType !== requestedCategory) {
    return null;
  }

  const serverName = String(raw.serverName || raw.name || raw.serverCode || 'Server').trim();
  const serverCode = String(raw.serverCode || raw.resolver || serverName).trim().toLowerCase();
  const serverId = String(raw.serverId || serverCode || serverName).trim();
  const resolver = detectZanixResolverKind(serverName, serverCode);

  const referer =
    typeof (raw.headersRequired?.Referer || raw.headersRequired?.referer || raw.referer) === 'string'
      ? String(raw.headersRequired?.Referer || raw.headersRequired?.referer || raw.referer).trim()
      : null;

  const rawDirectUrl =
    typeof raw.directStreamUrl === 'string' && /^https?:\/\//i.test(raw.directStreamUrl.trim())
      ? raw.directStreamUrl.trim()
      : null;
  const rawEmbedUrl =
    typeof raw.embedUrl === 'string' && /^https?:\/\//i.test(raw.embedUrl.trim())
      ? raw.embedUrl.trim()
      : null;

  const cfProtected = detectCloudflareProtectedServer(raw);
  const failureReason =
    typeof raw.failureReason === 'string' && raw.failureReason.trim()
      ? raw.failureReason.trim()
      : cfProtected
      ? 'Cloudflare-protected server'
      : null;

  const rawStreamType = String(raw.streamType || '').toLowerCase();
  const rawPlaybackMode = String(raw.playbackMode || '').toLowerCase();
  const rawVerificationStatus = String(raw.verificationStatus || '').toLowerCase();

  let playbackMode: 'direct' | 'iframe' | 'unavailable' = 'unavailable';
  let streamType: 'hls' | 'mp4' | 'iframe' | 'none' = 'none';
  let streamUrl: string | null = null;
  let embedUrl: string | null = null;
  let available = false;
  let verificationStatus = String(raw.verificationStatus || 'unavailable');

  const isBrowserIframeFallback =
    (requestedCategory !== 'raw' || !cfProtected) &&
    Boolean(rawEmbedUrl) &&
    (rawPlaybackMode === 'iframe' ||
      rawStreamType === 'iframe' ||
      resolver === 'z-cloud' ||
      resolver === 'vidplay' ||
      rawVerificationStatus === 'cloudflare-protected-embed');

  const isRawIframeFallback =
    requestedCategory === 'raw' &&
    !cfProtected &&
    Boolean(rawEmbedUrl) &&
    !rawDirectUrl &&
    (rawStreamType === 'unknown' ||
      rawStreamType === 'iframe' ||
      rawVerificationStatus === 'resolver-error' ||
      rawVerificationStatus === 'all-sources-failed' ||
      resolver === 't-cloud');

  if (!cfProtected && rawDirectUrl && !failureReason) {
    const isMp4 = rawStreamType === 'mp4' || /\.mp4(\?|$)/i.test(rawDirectUrl);
    playbackMode = 'direct';
    streamType = isMp4 ? 'mp4' : 'hls';
    streamUrl = isMp4
      ? buildZanixVideoProxyUrl(rawDirectUrl, referer)
      : buildZanixHlsProxyUrl(rawDirectUrl, referer);
    embedUrl = rawEmbedUrl;
    available = true;
    verificationStatus = String(raw.verificationStatus || 'verified');
  } else if (isBrowserIframeFallback && rawEmbedUrl) {
    // Browser iframe fallback (e.g. Z-Cloud / VidPlay): never marked as direct HLS, plays via browser iframe
    playbackMode = 'iframe';
    streamType = 'iframe';
    embedUrl = rawEmbedUrl;
    available = true;
    verificationStatus = String(raw.verificationStatus || 'verified');
  } else if (isRawIframeFallback && rawEmbedUrl) {
    // RAW embed-only reference (e.g. T-Cloud RAW where direct resolver aborted but non-CF embedUrl exists)
    // Never fabricate a direct HLS/MP4 URL; expose actual iframe embedUrl honestly.
    playbackMode = 'iframe';
    streamType = 'iframe';
    streamUrl = null;
    embedUrl = rawEmbedUrl;
    available = true;
    verificationStatus =
      rawVerificationStatus === 'resolver-error' || rawVerificationStatus === 'all-sources-failed'
        ? 'embed-reference'
        : String(raw.verificationStatus || 'iframe');
  } else {
    playbackMode = 'unavailable';
    streamType = 'none';
    embedUrl = rawEmbedUrl;
    available = false;
  }

  // Genuine subtitle tracks (strictly filter out thumbnails/sprites)
  const rawSubs: any[] = Array.isArray(raw.subtitleTracks)
    ? raw.subtitleTracks
    : Array.isArray(raw.subtitles)
    ? raw.subtitles
    : [];
  const subtitles = rawSubs
    .filter((t) => {
      const kind = String(t?.kind || '').toLowerCase();
      const label = String(t?.label || t?.lang || '').toLowerCase();
      const u = String(t?.url || t?.file || t?.src || '').trim();
      if (!u || !/^https?:\/\//i.test(u)) return false;
      if (kind === 'thumbnails' || label.includes('thumbnail') || /thumbnails?\.vtt|sprite/i.test(u)) {
        return false;
      }
      return true;
    })
    .map((t) => {
      const u = String(t.url || t.file || t.src).trim();
      const label = String(t.label || t.lang || 'English').trim();
      return {
        url: buildZanixSubtitleProxyUrl(u, referer),
        lang: label,
        label,
        kind: 'subtitles',
        default: Boolean(t.default),
      };
    });

  const isMultiAudio = Boolean(
    raw.audio?.isMultiAudio === true &&
      Array.isArray(raw.audio?.audioTracks) &&
      raw.audio.audioTracks.length > 1
  );
  const rawLangVal = typeof raw.language === 'string' && raw.language.trim()
    ? raw.language.trim()
    : typeof raw.audio?.primaryLanguage === 'string' && raw.audio.primaryLanguage.trim()
    ? raw.audio.primaryLanguage.trim()
    : '';
  const rawLangCodeVal = typeof raw.languageCode === 'string' && raw.languageCode.trim()
    ? raw.languageCode.trim().toLowerCase()
    : '';
  const rawLangLabelVal = typeof raw.languageLabel === 'string' && raw.languageLabel.trim()
    ? raw.languageLabel.trim()
    : '';

  // Never label RAW as Japanese unless the actual source metadata confirms it
  const language =
    requestedCategory === 'raw'
      ? rawLangVal || 'Unknown'
      : rawLangVal || (requestedCategory === 'dub' ? 'English' : 'Japanese');
  const languageCode =
    requestedCategory === 'raw'
      ? rawLangCodeVal
      : rawLangCodeVal || (requestedCategory === 'dub' ? 'en' : 'ja');
  const languageLabel =
    rawLangLabelVal ||
    (requestedCategory === 'raw'
      ? rawLangVal
        ? `${rawLangVal} (RAW)`
        : 'RAW'
      : requestedCategory === 'dub'
      ? 'English (DUB)'
      : 'Japanese (SUB)');

  return {
    serverId,
    serverCode,
    serverName,
    resolver,
    audioType: requestedCategory,
    language,
    languageCode,
    languageLabel,
    isMultiAudio,
    playbackMode,
    streamType,
    available,
    verificationStatus,
    failureReason: available ? null : failureReason || `${serverName} is currently unavailable`,
    ...(cfProtected ? { cloudflareProtected: true } : {}),
    streamUrl,
    embedUrl,
    resolution: typeof raw.resolution === 'string' && raw.resolution.trim() ? raw.resolution.trim() : null,
    subtitles,
    thumbnailsUrl:
      typeof raw.thumbnailsUrl === 'string' && /^https?:\/\//i.test(raw.thumbnailsUrl.trim())
        ? raw.thumbnailsUrl.trim()
        : null,
    intro: raw.intro && typeof raw.intro.start === 'number' ? raw.intro : null,
    outro: raw.outro && typeof raw.outro.start === 'number' ? raw.outro : null,
  };
}

/**
 * Resolves all Zanix servers for an episode + strict audio category ('sub' | 'dub').
 * - Always passes `?type=sub` or `?type=dub` upstream so Sub and Dub are isolated.
 * - Never silently falls back from Dub to Sub or vice versa.
 * - Rewrites R-Cloud direct HLS and VTT subtitles to local `/api/zanix/proxy/*` endpoints.
 * - Exposes Z-Cloud / VidPlay iframe URLs when available and marks T-Cloud honestly if unavailable.
 */
const zanixResolveInFlight = new Map<string, Promise<any>>();

export async function zanixResolveEpisodeAll(
  episodeId: string,
  category: 'sub' | 'dub' | 'raw',
  opts: { bypassCache?: boolean } = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  episodeId: string;
  audioType: 'sub' | 'dub' | 'raw';
  dubUnavailable?: boolean;
  subUnavailable?: boolean;
  rawUnavailable?: boolean;
  provenance?: any;
  servers: ZanixResolvedServerItem[];
  recommendedServerCode: string | null;
  error?: string;
}> {
  const epId = String(episodeId || '').trim();
  const requestedCategory: 'sub' | 'dub' | 'raw' =
    category === 'dub' ? 'dub' : category === 'raw' ? 'raw' : 'sub';
  if (!epId) {
    return {
      ok: false,
      configured: resolveZanixUrl().configured,
      episodeId: '',
      audioType: requestedCategory,
      servers: [],
      recommendedServerCode: null,
      error: 'Missing episodeId',
    };
  }

  const cacheKey = `zanix_resolve_all_v2:${epId}:${requestedCategory}`;
  if (!opts.bypassCache) {
    const cached = getCache<any>(cacheKey);
    if (cached) return cached;
    const inflight = zanixResolveInFlight.get(cacheKey);
    if (inflight) return inflight;
  }

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      episodeId: epId,
      audioType: requestedCategory,
      servers: [],
      recommendedServerCode: null,
      error: 'Zanix Anime API is not configured.',
    };
  }

  const runPromise = (async () => {

  const encEp = encodeURIComponent(epId);
  const fetchResolveOnce = () =>
    fetchZanixApiJson<any>(`/api/episode/${encEp}/resolve?type=${requestedCategory}`, {
      timeoutMs: 18000,
      retries: 0,
    });

  let res = await fetchResolveOnce();

  if (!res.ok || !res.data) {
    if (requestedCategory === 'raw') {
      const srvFallback = await zanixGetEpisodeServers(epId, 1);
      if (srvFallback.ok && srvFallback.raw.length > 0) {
        const fallbackServers: ZanixResolvedServerItem[] = srvFallback.raw.map((entry) => {
          const cf = Boolean(entry.cloudflareProtected);
          const hasEmbed = Boolean(entry.embedUrl && /^https?:\/\//i.test(entry.embedUrl));
          const origLang = String(entry.language || '').trim();
          const origLangCode = String(entry.languageCode || '').trim().toLowerCase();
          const origLangLabel = String(entry.languageLabel || '').trim();
          const isConfirmedJa = origLangCode === 'ja' || /^japanese$/i.test(origLang);
          const language = origLang || (isConfirmedJa ? 'Japanese' : 'Unknown');
          const languageCode = origLangCode || (isConfirmedJa ? 'ja' : '');
          const languageLabel = origLangLabel || (origLang ? `${origLang} (RAW)` : 'RAW');
          const available = !cf && hasEmbed;
          const cleanName = String(entry.name || 'Server').replace(/^Zanix\s*[•·-]\s*/i, '').trim() || 'Server';
          return {
            serverId: entry.serverId,
            serverCode: String(entry.serverCode || entry.resolver || cleanName || 't-cloud').trim().toLowerCase(),
            serverName: cleanName,
            resolver: entry.resolver,
            audioType: 'raw',
            language,
            languageCode,
            languageLabel,
            isMultiAudio: false,
            playbackMode: available ? 'iframe' : 'unavailable',
            streamType: available ? 'iframe' : 'none',
            available,
            verificationStatus: cf ? 'cloudflare-protected-embed' : available ? 'embed-reference' : 'unavailable',
            failureReason: available ? null : cf ? 'Cloudflare-protected server' : res.error || `${cleanName} is currently unavailable`,
            ...(cf ? { cloudflareProtected: true } : {}),
            streamUrl: null,
            embedUrl: entry.embedUrl || null,
            resolution: null,
            subtitles: [],
            thumbnailsUrl: null,
            intro: null,
            outro: null,
          };
        });
        const playableFallback = fallbackServers.find((s) => s.available);
        const fallbackOut = {
          ok: Boolean(playableFallback),
          configured: true,
          episodeId: epId,
          audioType: 'raw' as const,
          dubUnavailable: false,
          subUnavailable: false,
          rawUnavailable: !playableFallback,
          provenance: null,
          servers: fallbackServers,
          recommendedServerCode: playableFallback ? playableFallback.serverCode : null,
          error: playableFallback ? undefined : res.error || 'No working RAW server on Zanix for this episode.',
        };
        if (playableFallback) {
          setCache(cacheKey, fallbackOut, 30);
        }
        return fallbackOut;
      }
    }
    return {
      ok: false,
      configured: true,
      episodeId: epId,
      audioType: requestedCategory,
      servers: [],
      recommendedServerCode: null,
      error: res.error || 'Zanix episode resolution failed',
    };
  }

  let payload = res.data?.data || res.data || {};
  let rawServers: any[] = Array.isArray(payload.servers) ? payload.servers : [];

  let servers: ZanixResolvedServerItem[] = [];
  for (const s of rawServers) {
    const norm = normalizeResolvedServerFromLivePayload(s, requestedCategory);
    if (norm) servers.push(norm);
  }

  // Verify unverified direct HLS nodes (e.g. HD-1 AES-128 with hls.segmentVerified === false)
  const verifyDirectServersInList = async (
    rawList: any[],
    normList: ZanixResolvedServerItem[]
  ): Promise<{ hadFailedProbe: boolean }> => {
    let hadFailedProbe = false;
    for (const norm of normList) {
      if (!norm.available || norm.playbackMode !== 'direct' || norm.streamType !== 'hls') continue;
      const rawMatch = rawList.find(
        (r) =>
          String(r?.serverId || r?.serverCode || r?.serverName || '').trim().toLowerCase() ===
            norm.serverId.toLowerCase() ||
          String(r?.serverCode || '').trim().toLowerCase() === norm.serverCode.toLowerCase()
      );
      if (!rawMatch || rawMatch.hls?.segmentVerified !== false) continue;
      const rawDirect = String(rawMatch.directStreamUrl || '').trim();
      const ref =
        typeof (rawMatch.headersRequired?.Referer || rawMatch.headersRequired?.referer || rawMatch.referer) === 'string'
          ? String(rawMatch.headersRequired?.Referer || rawMatch.headersRequired?.referer || rawMatch.referer).trim()
          : null;
      if (!rawDirect || /^http:\/\/127\.0\.0\.1/i.test(rawDirect)) continue;
      const verdict = await probeZanixDirectHlsPlayable(rawDirect, ref);
      if (!verdict.playable) {
        hadFailedProbe = true;
        norm.available = false;
        norm.playbackMode = 'unavailable';
        norm.streamType = 'none';
        norm.streamUrl = null;
        norm.verificationStatus = 'segment-check-failed';
        norm.failureReason = `${verdict.reason || 'Upstream HLS stream failed verification'}. Try Z-Cloud or VidPlay fallback.`;
      }
    }
    return { hadFailedProbe };
  };

  const probe1 = await verifyDirectServersInList(rawServers, servers);

  // If R-Cloud (or another direct server) hit a transient 502/503/504 OR an unverified broken rotating node (HD-1),
  // retry up to 2 times to obtain a verified working node (e.g. HD-2) without ever looping endlessly.
  let hasDirectPlayable = servers.some((s) => s.available && s.playbackMode === 'direct');
  const hadRotatableDirectFailure =
    probe1.hadFailedProbe ||
    servers.some((s) => !s.available && /http\s*50[234]|timeout|temporarily/i.test(String(s.failureReason || '')));
  if (!hasDirectPlayable && hadRotatableDirectFailure) {
    for (let retryIdx = 0; retryIdx < 2 && !hasDirectPlayable; retryIdx++) {
      const retryRes = await fetchResolveOnce();
      if (retryRes.ok && retryRes.data) {
        const retryPayload = retryRes.data?.data || retryRes.data || {};
        const retryRaw: any[] = Array.isArray(retryPayload.servers) ? retryPayload.servers : [];
        const retryNormalized: ZanixResolvedServerItem[] = [];
        for (const s of retryRaw) {
          const norm = normalizeResolvedServerFromLivePayload(s, requestedCategory);
          if (norm) retryNormalized.push(norm);
        }
        await verifyDirectServersInList(retryRaw, retryNormalized);
        if (retryNormalized.some((s) => s.available && s.playbackMode === 'direct')) {
          payload = retryPayload;
          rawServers = retryRaw;
          servers = retryNormalized;
          hasDirectPlayable = true;
        }
      }
    }
  }

  // Sort: direct R-Cloud first, then available direct, then available iframe (Z-Cloud, VidPlay), then unavailable (e.g. T-Cloud)
  servers.sort((a, b) => {
    const score = (item: ZanixResolvedServerItem) => {
      if (item.available && item.playbackMode === 'direct' && item.resolver === 'r-cloud') return 100;
      if (item.available && item.playbackMode === 'direct') return 90;
      if (item.available && item.playbackMode === 'iframe' && item.resolver === 'z-cloud') return 70;
      if (item.available && item.playbackMode === 'iframe' && item.resolver === 'vidplay') return 60;
      if (item.available && item.playbackMode === 'iframe') return 50;
      return 10;
    };
    return score(b) - score(a);
  });

  const playable = servers.find((s) => s.available);
  const provenance = payload.provenance || null;

  if (servers.length === 0) {
    return {
      ok: false,
      configured: true,
      episodeId: epId,
      audioType: requestedCategory,
      dubUnavailable: requestedCategory === 'dub',
      subUnavailable: requestedCategory === 'sub',
      rawUnavailable: requestedCategory === 'raw',
      provenance,
      servers: [],
      recommendedServerCode: null,
      error:
        requestedCategory === 'dub'
          ? 'English (DUB) is not available on Zanix for this episode.'
          : requestedCategory === 'raw'
          ? 'RAW is not available on Zanix for this episode.'
          : 'Japanese (SUB) is not available on Zanix for this episode.',
    };
  }

  const out = {
    ok: Boolean(playable),
    configured: true,
    episodeId: epId,
    audioType: requestedCategory,
    dubUnavailable: requestedCategory === 'dub' && !playable,
    subUnavailable: requestedCategory === 'sub' && !playable,
    rawUnavailable: requestedCategory === 'raw' && !playable,
    provenance,
    servers,
    recommendedServerCode: playable ? playable.serverCode : null,
    error: playable ? undefined : `No working ${requestedCategory.toUpperCase()} server on Zanix for this episode.`,
  };

  // Cache verified direct HLS/MP4 for 120s; keep degraded iframe-only fallback short (15s) so a rotating node can recover quickly
  if (hasDirectPlayable) {
    setCache(cacheKey, out, 120);
  } else if (playable) {
    setCache(cacheKey, out, 15);
  }
  return out;
  })().finally(() => {
    zanixResolveInFlight.delete(cacheKey);
  });

  if (!opts.bypassCache) {
    zanixResolveInFlight.set(cacheKey, runPromise);
  }
  return runPromise;
}

/**
 * Resolves a Zanix episode stream (preserving R-Cloud, Z-Cloud, VidPlay & T-Cloud resolvers).
 * - Never bypasses Cloudflare/CAPTCHA/auth protections.
 * - Never marks Cloudflare-protected iframe servers as direct playable streams.
 * - Never silently switches DUB to SUB.
 * - Parses actual HLS `#EXT-X-MEDIA:TYPE=AUDIO` tracks when available (never invents tracks).
 */
export async function zanixResolveSources(params: {
  episodeId: string;
  server?: string;
  resolver?: string;
  category: 'sub' | 'dub' | 'raw';
  serverName?: string;
}): Promise<ZanixResolvedStream> {
  const epId = String(params.episodeId || '').trim();
  if (!epId) {
    return { ok: false, unavailable: true, error: 'Missing episodeId for Zanix stream resolution.' };
  }

  const requestedCategory: 'sub' | 'dub' | 'raw' =
    params.category === 'dub' ? 'dub' : params.category === 'raw' ? 'raw' : 'sub';
  const serverParam = String(params.server || params.resolver || (requestedCategory === 'raw' ? 't-cloud' : 'r-cloud')).trim().toLowerCase();
  const resolverKind = detectZanixResolverKind(params.serverName || serverParam, params.resolver || serverParam);

  // 1. Try live api4.anova.cc.cd `/api/episode/:id/resolve?type=sub|dub|raw` first
  const liveAttempt = await zanixResolveEpisodeAll(epId, requestedCategory);
  if (liveAttempt.servers.length > 0) {
    const hasExplicitServer = Boolean(params.server || params.resolver || params.serverName);
    const matched =
      liveAttempt.servers.find(
        (s) =>
          (resolverKind !== 'generic' && s.resolver === resolverKind) ||
          s.serverCode === serverParam ||
          s.serverId.toLowerCase() === serverParam ||
          s.serverName.toLowerCase() === serverParam
      ) || (!hasExplicitServer ? liveAttempt.servers.find((s) => s.available && (s.playbackMode === 'direct' || (requestedCategory === 'raw' && s.playbackMode === 'iframe'))) : undefined);

    if (matched) {
      const detectedLang =
        requestedCategory === 'raw'
          ? matched.languageCode === 'ja' || /^japanese$/i.test(matched.language)
            ? 'japanese'
            : matched.languageCode || (matched.language && !/^unknown$/i.test(matched.language) ? matched.language.toLowerCase() : 'unknown')
          : requestedCategory === 'dub'
          ? 'english'
          : 'japanese';

      if (matched.available && matched.playbackMode === 'direct' && matched.streamUrl) {
        return {
          ok: true,
          unavailable: false,
          cloudflareProtected: false,
          playableDirect: true,
          playbackMode: matched.streamType === 'mp4' ? 'mp4' : 'hls',
          streamUrl: matched.streamUrl,
          rawStreamUrl: null,
          embedUrl: matched.embedUrl,
          referer: null,
          serverName: `Zanix • ${matched.serverName}`,
          resolver: matched.resolver,
          provider: `zanix:${matched.resolver}:${requestedCategory}`,
          detectedLanguage: detectedLang,
          ...(matched.languageCode ? { languageCode: matched.languageCode } : {}),
          languageLabel: matched.languageLabel,
          audioTracks: [],
          subtitles: matched.subtitles,
          intro: matched.intro,
          outro: matched.outro,
        };
      }
      if (matched.available && matched.playbackMode === 'iframe' && matched.embedUrl) {
        return {
          ok: true,
          unavailable: false,
          cloudflareProtected: false,
          playableDirect: false,
          playbackMode: 'iframe',
          streamUrl: matched.embedUrl,
          rawStreamUrl: null,
          embedUrl: matched.embedUrl,
          referer: null,
          serverName: `Zanix • ${matched.serverName}`,
          resolver: matched.resolver,
          provider: `zanix:${matched.resolver}:${requestedCategory}`,
          detectedLanguage: detectedLang,
          ...(matched.languageCode ? { languageCode: matched.languageCode } : {}),
          languageLabel: matched.languageLabel,
          audioTracks: [],
          subtitles: [],
          intro: matched.intro,
          outro: matched.outro,
        };
      }
      return {
        ok: false,
        unavailable: true,
        cloudflareProtected: Boolean(matched.cloudflareProtected),
        rawUnavailable: requestedCategory === 'raw',
        dubUnavailable: requestedCategory === 'dub',
        playableDirect: false,
        embedUrl: matched.embedUrl,
        resolver: matched.resolver,
        serverName: `Zanix • ${matched.serverName}`,
        error: matched.failureReason || `${matched.serverName} is currently unavailable.`,
      };
    }
  } else if (liveAttempt.dubUnavailable && requestedCategory === 'dub' && liveAttempt.provenance) {
    return {
      ok: false,
      unavailable: true,
      dubUnavailable: true,
      resolver: resolverKind,
      error: 'English (DUB) is unavailable on Zanix for this episode (refusing silent fallback to SUB).',
    };
  } else if (liveAttempt.rawUnavailable && requestedCategory === 'raw' && liveAttempt.provenance) {
    return {
      ok: false,
      unavailable: true,
      rawUnavailable: true,
      resolver: resolverKind,
      error: 'RAW is unavailable on Zanix for this episode (refusing silent fallback to SUB/DUB).',
    };
  }

  // 2. Legacy `/api/v1/sources` fallback (preserves backwards compatibility & unit tests)
  const encEp = encodeURIComponent(epId);
  const encSrv = encodeURIComponent(serverParam);
  const encCat = encodeURIComponent(requestedCategory);

  const res = await fetchZanixWithPathFallback<any>(
    [
      `/api/v1/sources?episodeId=${encEp}&server=${encSrv}&category=${encCat}`,
      `/api/sources?episodeId=${encEp}&server=${encSrv}&category=${encCat}`,
      `/api/episode/sources?animeEpisodeId=${encEp}&server=${encSrv}&category=${encCat}`,
      `/api/watch?episodeId=${encEp}&server=${encSrv}&category=${encCat}`,
    ],
    { timeoutMs: 9500, retries: 1 }
  );

  if (res.cloudflareBlocked) {
    return {
      ok: false,
      unavailable: true,
      cloudflareProtected: true,
      playableDirect: false,
      playbackMode: 'iframe',
      resolver: resolverKind,
      serverName: params.serverName || `Zanix • ${resolverKind.toUpperCase()}`,
      provider: `zanix:${resolverKind}:${requestedCategory}`,
      warning: 'Cloudflare-protected server detected — direct playback disabled without bypassing protection.',
      error: res.error || 'Server is protected by Cloudflare.',
    };
  }

  if (!res.ok || !res.data) {
    return {
      ok: false,
      unavailable: true,
      rawUnavailable: requestedCategory === 'raw',
      resolver: resolverKind,
      error: res.error || `Zanix ${resolverKind} source resolution failed.`,
    };
  }

  const payload = res.data?.data || res.data;

  // Strict DUB/RAW isolation guard: never silently substitute opposite audio category
  const returnedCat = String(payload?.audioType || payload?.category || payload?.type || payload?.audio || '').toLowerCase();
  if (
    requestedCategory === 'dub' &&
    (payload?.dubUnavailable === true ||
      payload?.fallbackToSub === true ||
      (returnedCat && (returnedCat === 'sub' || returnedCat === 'japanese' || returnedCat === 'raw')))
  ) {
    return {
      ok: false,
      unavailable: true,
      dubUnavailable: true,
      resolver: resolverKind,
      error: 'DUB stream is unavailable on Zanix for this episode (refusing silent fallback to SUB).',
    };
  }
  if (
    requestedCategory === 'raw' &&
    (payload?.rawUnavailable === true ||
      payload?.fallbackToSub === true ||
      (returnedCat && (returnedCat === 'sub' || returnedCat === 'dub')))
  ) {
    return {
      ok: false,
      unavailable: true,
      rawUnavailable: true,
      resolver: resolverKind,
      error: 'RAW stream is unavailable on Zanix for this episode (refusing silent fallback to SUB/DUB).',
    };
  }

  // Cloudflare-protected iframe guard: NEVER mark as direct playable stream
  const cfProtected = detectCloudflareProtectedServer(payload);
  const embedUrl =
    typeof (payload?.embedUrl || payload?.iframeUrl) === 'string' &&
    /^https?:\/\//i.test(payload.embedUrl || payload.iframeUrl)
      ? String(payload.embedUrl || payload.iframeUrl).trim()
      : null;

  if (cfProtected) {
    return {
      ok: false,
      unavailable: true,
      cloudflareProtected: true,
      playableDirect: false,
      playbackMode: 'iframe',
      embedUrl,
      resolver: resolverKind,
      serverName: params.serverName || `Zanix • ${resolverKind.toUpperCase()}`,
      provider: `zanix:${resolverKind}:${requestedCategory}`,
      warning: 'Cloudflare-protected iframe server cannot be exposed as a direct playable stream.',
      error: 'This Zanix server is Cloudflare-protected (iframe only) and not directly playable.',
    };
  }

  const sourcesArr: any[] = Array.isArray(payload?.sources)
    ? payload.sources
    : payload?.m3u8 || payload?.streamUrl || payload?.url
    ? [{ url: payload.m3u8 || payload.streamUrl || payload.url, isM3U8: Boolean(payload.m3u8 || payload.isM3U8) }]
    : [];

  const referer =
    typeof (payload?.headers?.Referer || payload?.headers?.referer || payload?.referer) === 'string'
      ? String(payload?.headers?.Referer || payload?.headers?.referer || payload?.referer).trim()
      : null;

  // Pick first verified HLS or MP4 stream (never unsupported/invalid formats)
  let chosenUrl = '';
  let chosenMode: 'hls' | 'mp4' | null = null;
  for (const src of sourcesArr) {
    const candidateUrl = String(src?.url || src?.file || '').trim();
    if (!candidateUrl) continue;
    if (detectCloudflareProtectedServer(src)) continue;
    const check = isVerifiedVideoStreamUrl(candidateUrl);
    if (check.valid && check.mode !== 'invalid') {
      chosenUrl = candidateUrl;
      chosenMode = check.mode;
      if (check.mode === 'hls') break;
    } else if (src?.isM3U8 === true && /^https?:\/\//i.test(candidateUrl)) {
      chosenUrl = candidateUrl;
      chosenMode = 'hls';
      break;
    }
  }

  if (!chosenUrl || !chosenMode) {
    return {
      ok: false,
      unavailable: true,
      playableDirect: false,
      embedUrl,
      resolver: resolverKind,
      error: embedUrl
        ? 'No direct verified HLS/MP4 stream available from this Zanix resolver.'
        : 'Zanix returned no supported HLS or MP4 stream for this episode.',
    };
  }

  let parsedAudioTracks: ParsedHlsAudioTrack[] = [];
  if (chosenMode === 'hls') {
    try {
      const probeHeaders: Record<string, string> = {
        Accept: 'application/vnd.apple.mpegurl, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      };
      if (referer) probeHeaders.Referer = referer;
      const manifestRes = await fetch(chosenUrl, {
        headers: probeHeaders,
        signal: AbortSignal.timeout(5500),
      });
      const manifestText = await manifestRes.text();
      if (isCloudflareChallengeBody(manifestText)) {
        return {
          ok: false,
          unavailable: true,
          cloudflareProtected: true,
          playableDirect: false,
          resolver: resolverKind,
          error: 'Resolved HLS manifest is blocked by Cloudflare protection.',
        };
      }
      if (!manifestRes.ok || !manifestText.trim().startsWith('#EXTM3U')) {
        return {
          ok: false,
          unavailable: true,
          playableDirect: false,
          resolver: resolverKind,
          error: `Upstream HLS stream failed verification (HTTP ${manifestRes.status}).`,
        };
      }
      parsedAudioTracks = parseHlsAudioTracksFromM3u8(manifestText);
    } catch {
      // Allow proxy to attempt fetch if direct probe timed out due to upstream latency
    }
  }

  const rawTracks: any[] = Array.isArray(payload?.tracks)
    ? payload.tracks
    : Array.isArray(payload?.subtitles)
    ? payload.subtitles
    : [];
  const subtitles = rawTracks
    .filter((t) => {
      const kind = String(t?.kind || '').toLowerCase();
      const label = String(t?.label || t?.lang || '').toLowerCase();
      const url = String(t?.file || t?.url || t?.src || '').trim();
      if (!url || !/^https?:\/\//i.test(url)) return false;
      if (kind === 'thumbnails' || label.includes('thumbnail') || /thumbnails?\.vtt|sprite/i.test(url)) {
        return false;
      }
      return true;
    })
    .map((t) => {
      const rawSubUrl = String(t.file || t.url || t.src).trim();
      return {
        url: buildZanixSubtitleProxyUrl(rawSubUrl, referer),
        lang: String(t.label || t.lang || 'English').trim(),
        label: String(t.label || t.lang || 'English').trim(),
        kind: 'subtitles',
      };
    });

  const proxiedUrl =
    chosenMode === 'hls'
      ? buildLocalHlsProxyUrl(chosenUrl, referer || undefined)
      : `/api/anivault/proxy/video?url=${encodeURIComponent(chosenUrl)}${referer ? `&ref=${encodeURIComponent(referer)}` : ''}`;

  return {
    ok: true,
    unavailable: false,
    cloudflareProtected: false,
    playableDirect: true,
    playbackMode: chosenMode,
    streamUrl: proxiedUrl,
    rawStreamUrl: chosenUrl,
    embedUrl,
    referer,
    serverName:
      params.serverName ||
      (resolverKind === 'r-cloud'
        ? 'Zanix • R-Cloud'
        : resolverKind === 't-cloud'
        ? 'Zanix • T-Cloud'
        : `Zanix • ${serverParam.toUpperCase()}`),
    resolver: resolverKind,
    provider: `zanix:${resolverKind}:${requestedCategory}`,
    detectedLanguage:
      requestedCategory === 'raw'
        ? String(payload?.languageCode || payload?.language || 'unknown').trim().toLowerCase()
        : requestedCategory === 'dub'
        ? 'english'
        : 'japanese',
    audioTracks: parsedAudioTracks,
    subtitles,
    intro: payload?.intro && typeof payload.intro.start === 'number' ? payload.intro : null,
    outro: payload?.outro && typeof payload.outro.start === 'number' ? payload.outro : null,
  };
}

/**
 * Canonical episode matcher for Zanix:
 * - Supports direct `zanixId` OR searches by title + verifies canonical AniList/MAL IDs
 *   against Zanix's `/api/anime/:id/episodes` metadata.
 * - NEVER matches by title alone when AniList or MAL IDs conflict!
 */
export async function matchZanixEpisode(params: {
  zanixId?: string | null;
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  format?: string;
  episode: number;
}): Promise<{
  ok: boolean;
  configured: boolean;
  matched: boolean;
  animeId: string | null;
  slug: string | null;
  animeTitle: string | null;
  anilistId: number | null;
  malId: number | null;
  totalEpisodes: number;
  episodeId: string | null;
  episodeNumber: number;
  hasSub: boolean;
  hasDub: boolean;
  hasRaw: boolean;
  sub: ZanixServerEntry[];
  dub: ZanixServerEntry[];
  raw: ZanixServerEntry[];
  error?: string;
}> {
  const { configured } = resolveZanixUrl();
  const ep = Math.max(1, Number(params.episode) || 1);
  const empty = (ok: boolean, error?: string) => ({
    ok,
    configured,
    matched: false,
    animeId: null,
    slug: null,
    animeTitle: null,
    anilistId: null,
    malId: null,
    totalEpisodes: 0,
    episodeId: null,
    episodeNumber: ep,
    hasSub: false,
    hasDub: false,
    hasRaw: false,
    sub: [] as ZanixServerEntry[],
    dub: [] as ZanixServerEntry[],
    raw: [] as ZanixServerEntry[],
    error,
  });

  if (!configured || !isAdapterEnabled('zanix')) {
    return empty(false, 'Zanix Anime API is unavailable.');
  }

  let verifiedEpPayload: Awaited<ReturnType<typeof zanixGetEpisodes>> | null = null;
  let matchedAnimeId: string | null = null;
  let matchedTitle: string | null = null;

  const cleanZanixId = String(params.zanixId || '').trim().replace(/^zanix-/i, '');
  if (cleanZanixId) {
    const epRes = await zanixGetEpisodes(cleanZanixId);
    if (epRes.ok && epRes.episodes.length > 0) {
      // Even when zanixId was passed, reject explicit ID conflict if caller also passed anilistId/malId
      const alConflict =
        params.anilistId && epRes.anilistId && Number(params.anilistId) !== Number(epRes.anilistId);
      const malConflict =
        params.malId && epRes.malId && Number(params.malId) !== Number(epRes.malId);
      if (!alConflict && !malConflict) {
        verifiedEpPayload = epRes;
        matchedAnimeId = epRes.animeId || cleanZanixId;
        matchedTitle = epRes.animeTitle || params.title || null;
      }
    }
  }

  if (!verifiedEpPayload) {
    const candidateTitles = Array.from(
      new Set([params.title || '', ...(params.titles || [])].map((t) => String(t || '').trim()).filter(Boolean))
    );
    if (candidateTitles.length === 0) {
      return empty(true, 'Title or zanixId is required to match Zanix episode.');
    }

    // Try up to 3 distinct candidate titles (e.g., English, Romaji, synonym) until a canonically valid Zanix match is found
    const searchQueries = candidateTitles.slice(0, 3);
    const seenCandIds = new Set<string>();
    const allResults: ZanixAnimeSummary[] = [];
    let lastSearchOk = true;
    let lastSearchError: string | undefined;

    for (const qTitle of searchQueries) {
      const searchRes = await zanixSearch(qTitle, 1);
      lastSearchOk = searchRes.ok;
      if (searchRes.error) lastSearchError = searchRes.error;
      if (!searchRes.ok || searchRes.results.length === 0) continue;

      for (const r of searchRes.results) {
        if (r?.id && !seenCandIds.has(r.id)) {
          seenCandIds.add(r.id);
          allResults.push(r);
        }
      }

      // Stop querying alternate titles early if we already found a strong candidate
      const hasStrongHit = searchRes.results.some((cand) => {
        if (params.anilistId && cand.anilistId && Number(cand.anilistId) === Number(params.anilistId)) return true;
        if (params.malId && cand.malId && Number(cand.malId) === Number(params.malId)) return true;
        const sc = scoreStrictTitleMatch(cand.title, candidateTitles, {
          formatA: cand.format ? String(cand.format) : undefined,
          formatB: params.format,
        });
        return sc >= 80;
      });
      if (hasStrongHit) break;
    }

    if (allResults.length === 0) {
      return empty(lastSearchOk, lastSearchError || 'No matching anime found on Zanix.');
    }

    // Score candidates strictly by IDs (if present) and title+format similarity
    const scoredCandidates = allResults
      .map((cand) => {
        if (params.anilistId && cand.anilistId && Number(cand.anilistId) !== Number(params.anilistId)) {
          return { cand, score: -1 };
        }
        if (params.malId && cand.malId && Number(cand.malId) !== Number(params.malId)) {
          return { cand, score: -1 };
        }
        if (params.anilistId && cand.anilistId && Number(cand.anilistId) === Number(params.anilistId)) {
          return { cand, score: 100 };
        }
        if (params.malId && cand.malId && Number(cand.malId) === Number(params.malId)) {
          return { cand, score: 96 };
        }
        const sc = scoreStrictTitleMatch(cand.title, candidateTitles, {
          formatA: cand.format ? String(cand.format) : undefined,
          formatB: params.format,
        });
        return { cand, score: sc };
      })
      .filter((x) => x.score >= 70)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    const topCandidates = scoredCandidates.slice(0, 3);
    const epPayloads = await Promise.all(
      topCandidates.map(async ({ cand, score }) => ({
        cand,
        score,
        epRes: await zanixGetEpisodes(cand.id).catch(() => null),
      }))
    );

    for (const { cand, score, epRes } of epPayloads) {
      if (!epRes || !epRes.ok || epRes.episodes.length === 0) continue;

      const alMatch = Boolean(params.anilistId && epRes.anilistId && Number(params.anilistId) === Number(epRes.anilistId));
      const malMatch = Boolean(params.malId && epRes.malId && Number(params.malId) === Number(epRes.malId));
      const alConflict = Boolean(params.anilistId && epRes.anilistId && Number(params.anilistId) !== Number(epRes.anilistId));
      const malConflict = Boolean(params.malId && epRes.malId && Number(params.malId) !== Number(epRes.malId));

      // CRITICAL: Never accept a title-only match when AniList or MAL IDs conflict!
      if (alConflict || malConflict) continue;

      if (alMatch || malMatch || score >= 75) {
        verifiedEpPayload = epRes;
        matchedAnimeId = epRes.animeId || cand.id;
        matchedTitle = epRes.animeTitle || cand.title;
        break;
      }
    }
  }

  if (!verifiedEpPayload || !matchedAnimeId) {
    return empty(true, 'No canonically verified Zanix match found for this anime.');
  }

  upsertCanonicalIdentity({
    anilistId: params.anilistId ?? verifiedEpPayload.anilistId ?? null,
    malId: params.malId ?? verifiedEpPayload.malId ?? null,
    title: matchedTitle || params.title || '',
    format: params.format,
    providerKey: 'zanix',
    providerItemId: matchedAnimeId,
  });

  const targetEp = verifiedEpPayload.episodes.find((e) => e.number === ep);
  if (!targetEp) {
    return {
      ok: true,
      configured: true,
      matched: true,
      animeId: matchedAnimeId,
      slug: verifiedEpPayload.slug || null,
      animeTitle: matchedTitle,
      anilistId: verifiedEpPayload.anilistId ?? null,
      malId: verifiedEpPayload.malId ?? null,
      totalEpisodes: verifiedEpPayload.totalEpisodes || verifiedEpPayload.episodes.length,
      episodeId: null,
      episodeNumber: ep,
      hasSub: false,
      hasDub: false,
      hasRaw: false,
      sub: [],
      dub: [],
      raw: [],
      error: `Episode ${ep} is not available on Zanix yet.`,
    };
  }

  const srvRes = await zanixGetEpisodeServers(targetEp.episodeId, ep);
  const hasSub = targetEp.subAvailable !== undefined ? targetEp.subAvailable : srvRes.sub.length > 0;
  const hasDub = targetEp.dubAvailable !== undefined ? targetEp.dubAvailable : srvRes.dub.length > 0;
  const hasRaw = Array.isArray(srvRes.raw) && srvRes.raw.length > 0;

  return {
    ok: srvRes.ok,
    configured: true,
    matched: true,
    animeId: matchedAnimeId,
    slug: verifiedEpPayload.slug || null,
    animeTitle: matchedTitle,
    anilistId: verifiedEpPayload.anilistId ?? null,
    malId: verifiedEpPayload.malId ?? null,
    totalEpisodes: verifiedEpPayload.totalEpisodes || verifiedEpPayload.episodes.length,
    episodeId: targetEp.episodeId,
    episodeNumber: ep,
    hasSub,
    hasDub,
    hasRaw,
    sub: srvRes.sub,
    dub: srvRes.dub,
    raw: srvRes.raw || [],
  };
}

/**
 * Discovers Zanix servers for a canonical AnOvA anime + episode.
 * Enforces strict canonical AniList/MAL/title/format matching before returning any server.
 */
export async function discoverZanixServersForEpisode(params: {
  zanixId?: string | null;
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  format?: string;
  ep: number;
}): Promise<{
  connected: boolean;
  animeId: string | null;
  episodeId: string | null;
  sub: ZanixServerEntry[];
  dub: ZanixServerEntry[];
  raw: ZanixServerEntry[];
}> {
  const matched = await matchZanixEpisode({
    zanixId: params.zanixId,
    anilistId: params.anilistId,
    malId: params.malId,
    title: params.title,
    titles: params.titles,
    format: params.format,
    episode: params.ep,
  });
  return {
    connected: matched.configured && matched.ok,
    animeId: matched.animeId,
    episodeId: matched.episodeId,
    sub: matched.sub,
    dub: matched.dub,
    raw: matched.raw,
  };
}
