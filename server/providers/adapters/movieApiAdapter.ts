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
import { getEffectiveMovieApiBaseUrl } from '../providerConfigStore.ts';
import { getCache, setCache } from '../../cache.ts';

// ==========================================
// API 5 — EXISTING ANOVA MOVIE & TV API ADAPTER
// Target: VPS2 port 4300, PM2 process `novaverse-movie-api`
// Configured via server-side `MOVIE_API_URL` (or Super Admin runtime config).
// Never invents VPS2 IP; strictly separates Movies and TV Series (Seasons & Episodes).
// ==========================================

export interface NormalizedMovieApiItem {
  id: string;
  slug: string;
  title: string;
  originalTitle?: string;
  tagline: string;
  mediaType: 'movie' | 'series';
  year: number;
  rating: number;
  maturityRating: string;
  runtime: string;
  genres: string[];
  primaryLanguage: string;
  isDubbed: boolean;
  isOriginalAudio: boolean;
  audioVariants: Array<{
    id: string;
    label: string;
    language: string;
    type: 'dub' | 'original';
    quality: '4K HDR' | '4K UHD' | '1080p HD';
    audioFormat: string;
  }>;
  subtitleLanguages: string[];
  description: string;
  director: string;
  cast: string[];
  backdropImage?: string;
  posterImage?: string;
  artworkTheme: {
    primary: string;
    secondary: string;
    accent: string;
    motif: 'horizon' | 'monolith' | 'metropolis' | 'ocean' | 'cosmos' | 'citadel' | 'prism' | 'silhouette';
  };
  releaseStatus: 'released' | 'upcoming';
  trendingRank?: number;
  featuredHero?: boolean;
  isPopular?: boolean;
  isLatest?: boolean;
  isRecommended?: boolean;
  seasons?: Array<{
    seasonNumber: number;
    title: string;
    year: number;
    episodes: Array<{
      id: string;
      episodeNumber: number;
      title: string;
      duration: string;
      synopsis: string;
      releaseDate: string;
      audioLanguages: string[];
    }>;
  }>;
}

export interface MovieResolvedStream {
  ok: boolean;
  configured: boolean;
  playbackMode?: 'hls' | 'mp4';
  streamUrl?: string;
  rawStreamUrl?: string;
  referer?: string | null;
  quality?: string;
  language?: string;
  audioTracks?: ParsedHlsAudioTrack[];
  subtitles?: Array<{ url: string; lang: string; label: string }>;
  servers?: Array<{ id: string; name: string; quality?: string; language?: string; type: 'hls' | 'mp4' }>;
  error?: string;
}

export function resolveMovieApiUrl(): {
  url: string;
  configured: boolean;
  source: 'env' | 'admin_config' | 'unconfigured';
} {
  const eff = getEffectiveMovieApiBaseUrl();
  const configured = Boolean(eff.url);
  updateAdapterBaseUrl('movie_api', eff.url, {
    configured,
    configSource: eff.source,
    docsUrl: eff.url ? `${eff.url}/health` : '',
  });
  return { url: eff.url, configured, source: eff.source };
}

function buildMovieApiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'AnOvA-Web/2.0',
  };
  const apiKey = (process.env.MOVIE_API_KEY || process.env.MOVIES_API_KEY || '').trim();
  if (apiKey) {
    headers['X-API-Key'] = apiKey;
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

export async function fetchMovieApiJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; retries?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; latencyMs: number; error?: string }> {
  const { url: baseUrl, configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      ok: false,
      status: 0,
      data: null,
      latencyMs: 0,
      error: 'AnOvA Movie API (VPS2 port 4300 / novaverse-movie-api) is not configured yet. Set MOVIE_API_URL in Secrets or Admin Monitoring.',
    };
  }
  if (!isAdapterEnabled('movie_api')) {
    return {
      ok: false,
      status: 503,
      data: null,
      latencyMs: 0,
      error: 'API 5 (AnOvA Movie API) is disabled by administrator.',
    };
  }

  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const maxAttempts = Math.max(1, (opts.retries ?? 1) + 1);
  const timeoutMs = opts.timeoutMs ?? 7500;
  let lastResult = { ok: false, status: 0, data: null as T | null, latencyMs: 0, error: 'Request failed' };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${cleanPath}`, {
        headers: buildMovieApiHeaders(),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const parsed: any = await res.json().catch(() => null);

      if (!res.ok || !parsed || parsed.success === false) {
        const errMsg = parsed?.error || parsed?.message || `HTTP ${res.status}`;
        lastResult = { ok: false, status: res.status, data: parsed, latencyMs, error: errMsg };
        if (res.status >= 500 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 * attempt));
          continue;
        }
        recordAdapterFailure('movie_api', {
          latencyMs,
          status: res.status,
          endpoint: cleanPath.split('?')[0],
          message: errMsg,
          markUnhealthy: res.status >= 500 || res.status === 0,
          degraded: res.status >= 400 && res.status < 500,
        });
        return lastResult;
      }

      recordAdapterSuccess('movie_api', { latencyMs, status: res.status });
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
      recordAdapterFailure('movie_api', {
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

async function fetchMovieApiFallback<T = any>(
  paths: string[],
  opts: { timeoutMs?: number; retries?: number } = {}
) {
  let last: any = { ok: false, status: 0, data: null, latencyMs: 0, error: 'Movie API unavailable' };
  for (const p of paths) {
    const res = await fetchMovieApiJson<T>(p, { timeoutMs: opts.timeoutMs ?? 7000, retries: opts.retries ?? 0 });
    if (res.ok && res.data) return res;
    last = res;
    if (res.status === 0 || res.status === 503) return last;
    if (res.status !== 404 && res.status !== 405) return last;
  }
  return last;
}

export async function checkMovieApiAdapterHealth(): Promise<AdapterHealthCheckResult> {
  const { url: baseUrl, configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      id: 'movie_api',
      ok: false,
      configured: false,
      healthState: 'offline',
      status: 0,
      latencyMs: 0,
      baseUrl: '',
      providers: ['novaverse-movie-api'],
      features: ['Movies', 'TV Series', 'Seasons & Episodes', 'Search', 'Details', 'HLS/MP4 Streams'],
      error: 'MOVIE_API_URL not configured (VPS2 port 4300 / novaverse-movie-api). Configure HTTPS reverse proxy URL in Secrets or Admin Monitoring.',
    };
  }

  const start = performance.now();
  const res = await fetchMovieApiFallback<any>(['/health', '/api/health', '/'], { timeoutMs: 6000 });
  const latencyMs = Math.round(performance.now() - start);
  const payload = res.data?.data || res.data || {};
  const ok = Boolean(
    res.ok &&
      res.data &&
      (payload.status === 'ok' || payload.status === 'healthy' || payload.ok === true || res.data?.success === true || typeof payload.name === 'string')
  );
  const healthState = ok ? (latencyMs > 4000 ? 'degraded' : 'online') : res.status >= 400 && res.status < 500 ? 'degraded' : 'offline';

  if (ok) {
    recordAdapterSuccess('movie_api', { latencyMs, status: res.status, degraded: healthState === 'degraded' });
  }

  return {
    id: 'movie_api',
    ok,
    configured: true,
    healthState,
    status: res.status,
    latencyMs,
    baseUrl,
    providers: ['novaverse-movie-api'],
    features: ['Movies', 'TV Series', 'Seasons & Episodes', 'Search', 'Details', 'HLS/MP4 Streams'],
    details: res.data,
    error: ok ? undefined : res.error || 'Movie API health check failed',
  };
}

function normalizeMovieItem(raw: any, forcedType?: 'movie' | 'series'): NormalizedMovieApiItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.tmdbId || raw.slug || '').trim();
  const title = String(raw.title || raw.name || raw.original_title || '').trim();
  if (!id || !title) return null;

  const rawType = String(forcedType || raw.mediaType || raw.media_type || raw.type || '').toLowerCase();
  const mediaType: 'movie' | 'series' =
    rawType === 'tv' || rawType === 'series' || rawType === 'show' || Array.isArray(raw.seasons)
      ? 'series'
      : 'movie';

  const yearRaw = String(raw.year || raw.releaseDate || raw.release_date || raw.first_air_date || '');
  const yearMatch = yearRaw.match(/\d{4}/);
  const year = yearMatch ? Number(yearMatch[0]) : new Date().getFullYear();

  const genres: string[] = Array.isArray(raw.genres)
    ? raw.genres.map((g: any) => String(typeof g === 'string' ? g : g?.name || '')).filter(Boolean)
    : [];

  const primaryLanguage = String(raw.primaryLanguage || raw.language || raw.original_language || 'English').trim();
  const rawAudio: any[] = Array.isArray(raw.audioVariants)
    ? raw.audioVariants
    : Array.isArray(raw.languages)
    ? raw.languages.map((lang: any, idx: number) => ({
        id: `lang-${idx}-${String(lang).toLowerCase()}`,
        label: String(lang),
        language: String(lang),
        type: idx === 0 ? 'original' : 'dub',
        quality: '1080p HD',
        audioFormat: 'Stereo',
      }))
    : [
        {
          id: 'default-audio',
          label: primaryLanguage,
          language: primaryLanguage,
          type: 'original',
          quality: '1080p HD',
          audioFormat: 'Original',
        },
      ];

  const seasons = Array.isArray(raw.seasons)
    ? raw.seasons.map((s: any, idx: number) => ({
        seasonNumber: Number(s?.seasonNumber ?? s?.season_number ?? idx + 1),
        title: String(s?.title || s?.name || `Season ${Number(s?.seasonNumber ?? s?.season_number ?? idx + 1)}`),
        year: Number(s?.year || year),
        episodes: Array.isArray(s?.episodes)
          ? s.episodes.map((ep: any, epIdx: number) => ({
              id: String(ep?.id || `${id}-s${idx + 1}-e${epIdx + 1}`),
              episodeNumber: Number(ep?.episodeNumber ?? ep?.episode_number ?? ep?.number ?? epIdx + 1),
              title: String(ep?.title || ep?.name || `Episode ${epIdx + 1}`),
              duration: String(ep?.duration || ep?.runtime || '45m'),
              synopsis: String(ep?.synopsis || ep?.overview || ''),
              releaseDate: String(ep?.releaseDate || ep?.air_date || ''),
              audioLanguages: Array.isArray(ep?.audioLanguages) ? ep.audioLanguages.map(String) : [primaryLanguage],
            }))
          : [],
      }))
    : undefined;

  return {
    id,
    slug: String(raw.slug || id),
    title,
    originalTitle: raw.originalTitle || raw.original_title || undefined,
    tagline: String(raw.tagline || ''),
    mediaType,
    year,
    rating: Number(raw.rating ?? raw.vote_average ?? 0) || 0,
    maturityRating: String(raw.maturityRating || raw.certification || 'PG-13'),
    runtime: String(raw.runtime || raw.duration || (mediaType === 'series' ? 'Series' : '')),
    genres,
    primaryLanguage,
    isDubbed: Boolean(raw.isDubbed || rawAudio.some((a) => a.type === 'dub')),
    isOriginalAudio: true,
    audioVariants: rawAudio,
    subtitleLanguages: Array.isArray(raw.subtitleLanguages)
      ? raw.subtitleLanguages.map(String)
      : Array.isArray(raw.subtitles)
      ? raw.subtitles.map((s: any) => String(s?.lang || s?.label || s)).filter(Boolean)
      : [],
    description: String(raw.description || raw.overview || ''),
    director: String(raw.director || ''),
    cast: Array.isArray(raw.cast) ? raw.cast.map((c: any) => String(typeof c === 'string' ? c : c?.name || '')).filter(Boolean) : [],
    backdropImage: String(raw.backdropImage || raw.backdrop || raw.backdrop_path || '').trim() || undefined,
    posterImage: String(raw.posterImage || raw.poster || raw.poster_path || raw.image || '').trim() || undefined,
    artworkTheme: {
      primary: '#0ea5e9',
      secondary: '#1e293b',
      accent: '#38bdf8',
      motif: 'horizon',
    },
    releaseStatus: raw.releaseStatus === 'upcoming' ? 'upcoming' : 'released',
    trendingRank: typeof raw.trendingRank === 'number' ? raw.trendingRank : undefined,
    featuredHero: Boolean(raw.featuredHero),
    isPopular: Boolean(raw.isPopular),
    isLatest: Boolean(raw.isLatest),
    isRecommended: Boolean(raw.isRecommended),
    seasons,
  };
}

export async function movieApiGetHome(): Promise<{
  ok: boolean;
  configured: boolean;
  movies: NormalizedMovieApiItem[];
  tvSeries: NormalizedMovieApiItem[];
  trending: NormalizedMovieApiItem[];
  error?: string;
}> {
  const { configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      movies: [],
      tvSeries: [],
      trending: [],
      error: 'AnOvA Movie API is not configured yet (set MOVIE_API_URL).',
    };
  }

  const cacheKey = 'movie_api_home_v1';
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const res = await fetchMovieApiFallback<any>(['/api/home', '/home', '/api/movies/home'], { timeoutMs: 7500, retries: 1 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      configured: true,
      movies: [],
      tvSeries: [],
      trending: [],
      error: res.error || 'Movie API home request failed',
    };
  }

  const d = res.data?.data || res.data;
  const rawMovies: any[] = Array.isArray(d?.movies) ? d.movies : Array.isArray(d?.popularMovies) ? d.popularMovies : [];
  const rawTv: any[] = Array.isArray(d?.tv) ? d.tv : Array.isArray(d?.series) ? d.series : Array.isArray(d?.tvSeries) ? d.tvSeries : [];
  const rawTrending: any[] = Array.isArray(d?.trending) ? d.trending : [];

  const movies = rawMovies.map((m) => normalizeMovieItem(m, 'movie')).filter(Boolean) as NormalizedMovieApiItem[];
  const tvSeries = rawTv.map((s) => normalizeMovieItem(s, 'series')).filter(Boolean) as NormalizedMovieApiItem[];
  const trending = rawTrending.map((t) => normalizeMovieItem(t)).filter(Boolean) as NormalizedMovieApiItem[];

  const out = { ok: true, configured: true, movies, tvSeries, trending };
  setCache(cacheKey, out, 180);
  return out;
}

export async function movieApiSearch(
  query: string,
  opts: { type?: 'all' | 'movie' | 'series' | 'tv'; page?: number } = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  results: NormalizedMovieApiItem[];
  error?: string;
}> {
  const { configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      results: [],
      error: 'AnOvA Movie API is not configured yet (set MOVIE_API_URL).',
    };
  }
  const q = String(query || '').trim();
  const typeParam = opts.type === 'series' ? 'tv' : opts.type || 'all';
  const page = Math.max(1, Number(opts.page) || 1);
  const encQ = encodeURIComponent(q);

  const res = await fetchMovieApiFallback<any>(
    [
      `/api/search?q=${encQ}&type=${encodeURIComponent(typeParam)}&page=${page}`,
      `/search?q=${encQ}&type=${encodeURIComponent(typeParam)}&page=${page}`,
      `/api/movies/search?q=${encQ}&page=${page}`,
    ],
    { timeoutMs: 7500, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return { ok: false, configured: true, results: [], error: res.error || 'Movie API search failed' };
  }

  const d = res.data?.data || res.data;
  const list: any[] =
    (Array.isArray(d?.results) && d.results) ||
    (Array.isArray(d?.items) && d.items) ||
    (Array.isArray(d) && d) ||
    [];

  let results = list.map((item) => normalizeMovieItem(item)).filter(Boolean) as NormalizedMovieApiItem[];
  if (typeParam === 'movie') results = results.filter((r) => r.mediaType === 'movie');
  if (typeParam === 'tv') results = results.filter((r) => r.mediaType === 'series');

  return { ok: true, configured: true, results };
}

export async function movieApiGetDetails(
  id: string,
  mediaType?: 'movie' | 'series'
): Promise<{
  ok: boolean;
  configured: boolean;
  item: NormalizedMovieApiItem | null;
  error?: string;
}> {
  const { configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      item: null,
      error: 'AnOvA Movie API is not configured yet (set MOVIE_API_URL).',
    };
  }

  const encId = encodeURIComponent(String(id || '').trim());
  const paths =
    mediaType === 'series'
      ? [`/api/tv/${encId}`, `/api/series/${encId}`, `/tv/${encId}`, `/api/details/${encId}`]
      : mediaType === 'movie'
      ? [`/api/movie/${encId}`, `/api/movies/${encId}`, `/movie/${encId}`, `/api/details/${encId}`]
      : [`/api/details/${encId}`, `/api/movie/${encId}`, `/api/tv/${encId}`, `/movie/${encId}`, `/tv/${encId}`];

  const res = await fetchMovieApiFallback<any>(paths, { timeoutMs: 7500, retries: 1 });
  if (!res.ok || !res.data) {
    return { ok: false, configured: true, item: null, error: res.error || 'Movie/TV details lookup failed' };
  }

  const item = normalizeMovieItem(res.data?.data || res.data, mediaType);
  return { ok: Boolean(item), configured: true, item, error: item ? undefined : 'Title not found' };
}

export async function movieApiResolveSources(params: {
  id: string;
  mediaType?: 'movie' | 'series';
  season?: number;
  episode?: number;
  language?: string;
}): Promise<MovieResolvedStream> {
  const { configured } = resolveMovieApiUrl();
  if (!configured) {
    return {
      ok: false,
      configured: false,
      error: 'AnOvA Movie API is not configured yet (set MOVIE_API_URL).',
    };
  }

  const encId = encodeURIComponent(String(params.id || '').trim());
  const qs = new URLSearchParams();
  if (params.season) qs.set('season', String(params.season));
  if (params.episode) qs.set('episode', String(params.episode));
  if (params.language) qs.set('lang', String(params.language));
  const qStr = qs.toString() ? `?${qs.toString()}` : '';

  const res = await fetchMovieApiFallback<any>(
    [
      `/api/sources/${encId}${qStr}`,
      `/api/watch/${encId}${qStr}`,
      `/sources/${encId}${qStr}`,
      `/watch/${encId}${qStr}`,
    ],
    { timeoutMs: 9000, retries: 1 }
  );

  if (!res.ok || !res.data) {
    return { ok: false, configured: true, error: res.error || 'No playable stream returned by Movie API' };
  }

  const payload = res.data?.data || res.data;
  const referer = String(payload?.headers?.Referer || payload?.headers?.referer || payload?.referer || '').trim() || null;
  const sourcesList: any[] = Array.isArray(payload?.sources)
    ? payload.sources
    : payload?.streamUrl || payload?.m3u8 || payload?.url
    ? [{ url: payload.streamUrl || payload.m3u8 || payload.url, quality: payload.quality }]
    : [];

  let chosenUrl = '';
  let chosenMode: 'hls' | 'mp4' | null = null;
  let chosenQuality = '1080p HD';

  for (const s of sourcesList) {
    const u = String(s?.url || s?.file || '').trim();
    if (!/^https?:\/\//i.test(u)) continue;
    if (u.toLowerCase().includes('.m3u8') || s?.isM3U8 === true) {
      chosenUrl = u;
      chosenMode = 'hls';
      chosenQuality = String(s?.quality || '1080p HD');
      break;
    }
    if (u.toLowerCase().includes('.mp4')) {
      chosenUrl = u;
      chosenMode = 'mp4';
      chosenQuality = String(s?.quality || '1080p HD');
    }
  }

  if (!chosenUrl || !chosenMode) {
    return { ok: false, configured: true, error: 'Movie API returned no verified HLS or MP4 stream.' };
  }

  let audioTracks: ParsedHlsAudioTrack[] = [];
  if (chosenMode === 'hls') {
    try {
      const mRes = await fetch(chosenUrl, {
        headers: referer ? { Referer: referer } : undefined,
        signal: AbortSignal.timeout(5000),
      });
      const text = await mRes.text();
      if (mRes.ok && text.trim().startsWith('#EXTM3U')) {
        audioTracks = parseHlsAudioTracksFromM3u8(text);
      }
    } catch {
      // non-fatal
    }
  }

  const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
  const proxiedUrl =
    chosenMode === 'hls'
      ? `/api/anivault/proxy/hls?url=${encodeURIComponent(chosenUrl)}${refPart}`
      : `/api/anivault/proxy/video?url=${encodeURIComponent(chosenUrl)}${refPart}`;

  const rawSubs: any[] = Array.isArray(payload?.subtitles) ? payload.subtitles : Array.isArray(payload?.tracks) ? payload.tracks : [];
  const subtitles = rawSubs
    .filter((t) => /^https?:\/\//i.test(String(t?.url || t?.file || '')))
    .map((t) => {
      const u = String(t.url || t.file).trim();
      return {
        url: `/api/anivault/proxy/subtitle?url=${encodeURIComponent(u)}${refPart}`,
        lang: String(t.lang || t.label || 'English'),
        label: String(t.label || t.lang || 'English'),
      };
    });

  return {
    ok: true,
    configured: true,
    playbackMode: chosenMode,
    streamUrl: proxiedUrl,
    rawStreamUrl: chosenUrl,
    referer,
    quality: chosenQuality,
    language: params.language || payload?.language || 'Original',
    audioTracks,
    subtitles,
  };
}
