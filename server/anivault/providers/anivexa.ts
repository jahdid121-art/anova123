import { buildLocalHlsProxyUrl } from '../../core/hlsProxyUrl.ts';
import {
  ANIVEXA_PROVIDER_CAPABILITIES,
  checkAnivexaAdapterHealth,
  fetchAniVaultApiJson,
  fetchAnivexaApiJson,
  fetchAnivexaDirectM3u8Stream,
  isAdapterEnabled,
  resolveAnivexaUrl,
} from '../../providers/adapters/index.ts';
import {
  detectLanguageFromSignals,
  getSpecForLangOrCategory,
  buildDubGroupsFromCategories,
  type DubGroupSummary,
} from '../languageUtils.ts';
import {
  titlesMatchStrictly as strictTitleMatch,
  scoreStrictTitleMatch,
  isPlaceholderTitle,
  normalizeAnimeFormat,
} from '../titleMatch.ts';

// ==========================================
// ANIVEXA BACKUP PROVIDER CLIENT
// Additive failover source configured via ANIVEXA_API_URL
// Never overwrites existing AniVault/local servers; validates identity & episode strictly.
// Preserves ALL discovered dubs/languages cleanly.
// ==========================================

export function getAnivexaBaseUrl(): string {
  return resolveAnivexaUrl();
}

export async function anivexaGetHealth(): Promise<{
  ok: boolean;
  status: number;
  backendUrl: string;
  data: any | null;
  error?: string;
}> {
  if (!isAdapterEnabled('anivexa')) {
    return {
      ok: false,
      status: 503,
      backendUrl: getAnivexaBaseUrl(),
      data: null,
      error: 'Anivexa disabled by administrator',
    };
  }
  const h = await checkAnivexaAdapterHealth();
  return {
    ok: h.ok,
    status: h.status,
    backendUrl: h.baseUrl,
    data: h.details?.health || h.details || null,
    error: h.error,
  };
}

const FAST_ANIVEXA_PROVIDERS = ['reanime', 'animesalt', 'kaa', 'mmani', 'animedunya', 'anipm', 'animegg', 'animeheaven', 'anikoto'] as const;
const BLOCKED_ANIVEXA_PROVIDERS = new Set([
  'aniwaves',
  'anizone',
  'pahenime',
  'animenosub',
  'animeonsen', // DASH manifest (.mpd + Bearer auth) incompatible with raw HLS.js
  'anihq', // Verified upstream HTTP 500 ("AniHQ watch request failed")
  'unknown',
]);

const PROVIDER_DISPLAY_LABELS: Record<string, string> = {
  reanime: 'ReAnime',
  animesalt: 'AnimeSalt',
  kaa: 'KAA Stream',
  mmani: 'MMani HD',
  animegg: 'AnimeGG',
  animeheaven: 'AnimeHeaven',
  anipm: 'Ani.pm',
  animedunya: 'AnimeDunya',
  anihq: 'AniHQ',
  anikoto: 'AniKoto (v2)',
};

export interface AnivexaDownloadLink {
  label: string;
  url: string;
  quality?: string;
}

export interface AnivexaCategorizedItem {
  id: string;
  name: string;
  category: string;
  provider: string;
  railwaySource: 'external';
  type: 'sub' | 'dub';
  lang: string;
  playbackType: 'hls' | 'iframe' | 'mp4';
  isAv?: boolean;
  status: 'ready';
  tag?: string;
  embedUrl?: string | null;
  streamUrl?: string | null;
  downloadUrl?: string | null;
  downloads?: AnivexaDownloadLink[];
  audioLang?: string;
  audioLanguage?: string;
  audioLabel?: string;
  detectedLanguage?: string;
  audioTrack?: string | number | null;
  audioLanguages?: string[];
  isMultiAudio?: boolean;
  originalCategory?: string;
}

export interface AnivexaResolvedStream {
  anilistId?: number | null;
  malId?: number | null;
  animeTitle?: string;
  episode: number;
  streamUrl: string;
  m3u8?: string | null;
  mp4?: string | null;
  embedUrl?: string | null;
  downloadUrl?: string | null;
  downloads?: AnivexaDownloadLink[];
  playbackMode: 'hls' | 'mp4' | 'iframe';
  serverName: string;
  provider: string;
  subtitles: Array<{ url: string; lang: string; label?: string; default?: boolean }>;
  intro?: { start: number; end: number } | null;
  outro?: { start: number; end: number } | null;
  detectedLanguage: string;
  audioLanguages?: string[];
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const avxCache = new Map<string, CacheEntry<any>>();
const avxInFlight = new Map<string, Promise<any>>();

function getCached<T>(key: string): T | null {
  const hit = avxCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    avxCache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCached<T>(key: string, data: T, ttlSec: number): void {
  if (avxCache.size > 1200) {
    const oldest = avxCache.keys().next().value;
    if (oldest) avxCache.delete(oldest);
  }
  avxCache.set(key, { data, expiresAt: Date.now() + ttlSec * 1000 });
}

export function isPlaceholderAnivexaName(raw?: string | null): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^(?:anivexa(?:\s+api)?\s+unknown|api\s+unknown|unknown(?:\s+(?:title|server|api|source|provider))?|loading(?:\s+anime)?\.{0,3}|anime\s+stream|anime\s*#?\s*\d+|title\s*#?\s*\d+|undefined|null|none|n\/a)$/i.test(
    trimmed
  );
}

export function sanitizeAnivexaServerLabel(
  rawName: any,
  fallbackProvider?: string | null,
  langTag?: string | null
): string {
  const rawTag = String(langTag || '').trim();
  const safeLangTag =
    rawTag && !/^(?:unknown|unknown\s*audio|unverified|und|unspecified)$/i.test(rawTag)
      ? rawTag
      : '';
  const candidates = [rawName];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const cleaned = cand
      .replace(/anivexa\s*api\s*unknown/gi, '')
      .replace(/\s*\((?:sub|dub|unknown(?:\s*audio)?)\)\s*/gi, ' ')
      .replace(/\s*\(\s*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned && !isPlaceholderAnivexaName(cleaned)) {
      if (safeLangTag && !cleaned.toLowerCase().includes(safeLangTag.toLowerCase())) {
        return `${cleaned} (${safeLangTag})`;
      }
      return cleaned;
    }
  }
  const provKey = String(fallbackProvider || '').trim().toLowerCase();
  const baseLabel = PROVIDER_DISPLAY_LABELS[provKey] || (provKey && !isPlaceholderAnivexaName(provKey) ? provKey.toUpperCase() : 'Backup Stream');
  return safeLangTag ? `${baseLabel} (${safeLangTag})` : baseLabel;
}

function safeHttpUrl(val: any): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/anivexa\s*api\s*unknown|undefined|null$/i.test(trimmed) && !trimmed.includes('?')) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
  } catch {}
  return null;
}

function isBrokenUpstreamUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  const low = url.toLowerCase();
  return (
    low.includes('gdmirror') ||
    low.includes('gd_mirror') ||
    low.includes('error=224003') ||
    low.includes('anikoto') ||
    (low.includes('animeheaven.me') && /[?&](?:error\d*|bot)(?:=|$|&)/i.test(low)) ||
    low.includes('anihq')
  );
}

function titlesMatchStrictly(
  a?: string | null,
  b?: string | null,
  options?: { formatA?: string | null; formatB?: string | null }
): boolean {
  if (!a || !b) return false;
  if (isPlaceholderAnivexaName(a) || isPlaceholderAnivexaName(b) || isPlaceholderTitle(a) || isPlaceholderTitle(b)) {
    return false;
  }
  return strictTitleMatch(a, b, options);
}

interface AnivexaFetchDetailedResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  timedOut: boolean;
  failed: boolean;
  error?: string;
}

const avxInFlightDetailed = new Map<string, Promise<AnivexaFetchDetailedResult<any>>>();

function isTimeoutOrTransientError(status: number, error?: string): { timedOut: boolean; failed: boolean } {
  const errStr = String(error || '');
  const timedOut = status === 408 || /timed?\s*out|abort/i.test(errStr);
  const failed = timedOut || status === 0 || status === 429 || status >= 500;
  return { timedOut, failed };
}

async function fetchAnivexaJsonDetailed<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number } = {}
): Promise<AnivexaFetchDetailedResult<T>> {
  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const ttlSec = opts.ttlSec ?? 0;
  if (ttlSec > 0) {
    const cached = getCached<T>(cleanPath);
    if (cached !== null) {
      return { ok: true, status: 200, data: cached, timedOut: false, failed: false };
    }
  }

  const existing = avxInFlightDetailed.get(cleanPath);
  if (existing) return existing as Promise<AnivexaFetchDetailedResult<T>>;

  const run = (async (): Promise<AnivexaFetchDetailedResult<T>> => {
    try {
      const res = await fetchAnivexaApiJson<T>(cleanPath, { timeoutMs: opts.timeoutMs ?? 5000 });
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        const flags = isTimeoutOrTransientError(res.status || 0, res.error);
        return {
          ok: false,
          status: res.status || 0,
          data: null,
          timedOut: flags.timedOut,
          failed: flags.failed,
          error: res.error,
        };
      }
      if (ttlSec > 0) setCached(cleanPath, res.data, ttlSec);
      return { ok: true, status: res.status || 200, data: res.data, timedOut: false, failed: false };
    } catch (err: any) {
      const msg = err?.message || 'Network error';
      const flags = isTimeoutOrTransientError(0, msg);
      return { ok: false, status: 0, data: null, timedOut: flags.timedOut, failed: true, error: msg };
    }
  })().finally(() => {
    avxInFlightDetailed.delete(cleanPath);
    avxInFlight.delete(cleanPath);
  });

  avxInFlightDetailed.set(cleanPath, run);
  avxInFlight.set(
    cleanPath,
    run.then((r) => r.data)
  );
  return run;
}

async function fetchAnivexaJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number } = {}
): Promise<T | null> {
  const res = await fetchAnivexaJsonDetailed<T>(pathWithQuery, opts);
  return res.data;
}

function normalizeWatchPath(rawId: string, provider: string, alId: number, audioKey: string): string {
  const clean = String(rawId || '').trim().replace(/^\/+/, '');
  if (clean.startsWith('watch/')) return `/${clean}`;
  return `/watch/${encodeURIComponent(provider)}/${alId}/${encodeURIComponent(audioKey)}/${encodeURIComponent(clean)}`;
}

export function verifyAnivexaBlockIdentity(
  meta: any,
  expected: { alId: number; malId?: number | null; titles?: string[]; format?: string | null; matchedByAniListMapping?: boolean }
): boolean {
  if (!meta || typeof meta !== 'object') return Boolean(expected.matchedByAniListMapping);
  const metaAl = meta.anilistId ?? meta.aniId;
  const hasMatchingAl = metaAl !== undefined && metaAl !== null && /^\d+$/.test(String(metaAl)) && Number(metaAl) === expected.alId;
  if (metaAl !== undefined && metaAl !== null && /^\d+$/.test(String(metaAl))) {
    if (Number(metaAl) !== expected.alId) return false;
  }
  const metaMal = meta.malId;
  const hasMatchingMal = Boolean(expected.malId && metaMal !== undefined && metaMal !== null && /^\d+$/.test(String(metaMal)) && Number(metaMal) === expected.malId);
  if (expected.malId && metaMal !== undefined && metaMal !== null && /^\d+$/.test(String(metaMal))) {
    if (Number(metaMal) !== expected.malId) return false;
  }
  const expFmt = normalizeAnimeFormat(expected.format);
  const metaFmt = normalizeAnimeFormat(meta.format || meta.type);
  if (expFmt && metaFmt && expFmt !== metaFmt) {
    if (expFmt === 'MOVIE' || metaFmt === 'MOVIE') return false;
  }
  // When Anivexa matched this block by exact AniList/MAL ID mapping, preserve across cross-language/script titles
  if (hasMatchingAl || hasMatchingMal || (expected.matchedByAniListMapping && (!metaAl || String(meta.matchedBy || '').toLowerCase() === 'anilist-id'))) {
    return true;
  }
  const metaTitle = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (metaTitle && expected.titles && expected.titles.length > 0 && !isPlaceholderAnivexaName(metaTitle)) {
    const validTitles = expected.titles.filter((t) => t && t !== 'Anime Stream');
    if (validTitles.length > 0) {
      return validTitles.some((t) => titlesMatchStrictly(metaTitle, t, { formatA: metaFmt, formatB: expFmt }));
    }
  }
  return Boolean(expected.matchedByAniListMapping);
}

export function verifyAnivexaWatchPayload(
  payload: any,
  expected: { alId?: number | null; malId?: number | null; ep: number; titles?: string[]; format?: string | null; trustedMapping?: boolean }
): boolean {
  if (!payload || typeof payload !== 'object' || payload.error) return false;
  const pAl = payload.anilistId !== undefined && payload.anilistId !== null && /^\d+$/.test(String(payload.anilistId))
    ? Number(payload.anilistId)
    : null;
  if (expected.alId && pAl && pAl !== expected.alId) return false;

  const pMal = payload.malId !== undefined && payload.malId !== null && /^\d+$/.test(String(payload.malId))
    ? Number(payload.malId)
    : null;
  if (expected.malId && pMal && pMal !== expected.malId) return false;

  const expFmt = normalizeAnimeFormat(expected.format);
  const pFmt = normalizeAnimeFormat(payload.format || payload.type);
  if (expFmt && pFmt && expFmt !== pFmt) {
    if (expFmt === 'MOVIE' || pFmt === 'MOVIE') return false;
  }

  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && String(pEp).trim() !== '') {
    const parsedEp = Number(pEp);
    if (!Number.isFinite(parsedEp) || !Number.isInteger(parsedEp) || parsedEp !== expected.ep) {
      return false;
    }
  }

  const idConfirmed = Boolean((expected.alId && pAl && pAl === expected.alId) || (expected.malId && pMal && pMal === expected.malId));
  if (idConfirmed) return true;

  const pTitle = typeof payload.anime === 'string' ? payload.anime : (typeof payload.title === 'string' ? payload.title : '');
  const validTitles = Array.isArray(expected.titles)
    ? expected.titles.filter((t) => t && t !== 'Anime Stream' && !isPlaceholderAnivexaName(t))
    : [];
  if (pTitle && !isPlaceholderAnivexaName(pTitle)) {
    if (validTitles.length > 0) {
      return validTitles.some((t) => titlesMatchStrictly(pTitle, t, { formatA: pFmt, formatB: expFmt }));
    }
    // Explicit title present in payload without ID confirmation or expected titles cannot be trusted blindly
    return false;
  }

  // Accept missing optional metadata ONLY when parent episode mapping independently proved requested anime ID & episode
  return Boolean(expected.trustedMapping && (expected.alId || expected.malId) && Number.isInteger(expected.ep) && expected.ep >= 1);
}

function pickOriginalAudioMeta(src: any): Partial<AnivexaCategorizedItem> {
  if (!src || typeof src !== 'object') return {};
  const meta: Partial<AnivexaCategorizedItem> = {};
  if (typeof src.audioLang === 'string' && src.audioLang.trim()) meta.audioLang = src.audioLang.trim();
  if (typeof src.audioLanguage === 'string' && src.audioLanguage.trim()) meta.audioLanguage = src.audioLanguage.trim();
  if (typeof src.audioLabel === 'string' && src.audioLabel.trim()) meta.audioLabel = src.audioLabel.trim();
  if (typeof src.detectedLanguage === 'string' && src.detectedLanguage.trim()) meta.detectedLanguage = src.detectedLanguage.trim();
  if (src.audioTrack !== undefined && src.audioTrack !== null && src.audioTrack !== '') meta.audioTrack = src.audioTrack;
  if (Array.isArray(src.audioLanguages) && src.audioLanguages.length > 0) meta.audioLanguages = src.audioLanguages;
  if (src.isMultiAudio === true || src.multilingual === true) meta.isMultiAudio = true;
  if (typeof src.category === 'string' && src.category.trim()) meta.originalCategory = src.category.trim();
  return meta;
}

function classifyAnivexaStreamLanguage(streamObj: any, defaultAudio: string): string {
  const detected = detectLanguageFromSignals(
    {
      audioLanguage: streamObj?.audioLanguage,
      audioLang: streamObj?.audioLang,
      audioLabel: streamObj?.audioLabel,
      detectedLanguage: streamObj?.detectedLanguage,
      audioTrack: streamObj?.audioTrack,
      languageCode: streamObj?.languageCode,
      language: streamObj?.language,
      lang: streamObj?.lang,
      dub: streamObj?.dub,
      dubGroup: streamObj?.dubGroup,
      audio: streamObj?.audio,
      audioType: streamObj?.audioType,
      audioLanguages: streamObj?.audioLanguages,
      isMultiAudio: streamObj?.isMultiAudio,
      multilingual: streamObj?.multilingual,
      isDub: streamObj?.isDub,
      locale: streamObj?.locale,
      version: streamObj?.version,
      category: streamObj?.category,
      tag: streamObj?.tag,
      label: streamObj?.label,
      server: streamObj?.server,
      name: streamObj?.name,
      title: streamObj?.title,
      streamUrl: streamObj?.streamUrl || streamObj?.url,
      playbackType: streamObj?.playbackType || streamObj?.type,
    },
    { defaultType: defaultAudio.toLowerCase() === 'sub' ? 'sub' : 'dub' }
  );
  return detected.lang;
}

function buildProxiedStreamInfo(
  streamObj: any,
  rootPayload: any,
  provider: string,
  lang: string
): {
  streamUrl: string;
  embedUrl: string | null;
  m3u8: string | null;
  mp4: string | null;
  playbackMode: 'hls' | 'mp4' | 'iframe';
  downloads: AnivexaDownloadLink[];
} | null {
  const rawType = String(streamObj?.type || '').toLowerCase();
  const rawUrl = safeHttpUrl(streamObj?.url);
  const rawEmbed = safeHttpUrl(streamObj?.embed);
  const referer =
    safeHttpUrl(streamObj?.headers?.Referer || streamObj?.headers?.referer || streamObj?.referer || rootPayload?.headers?.Referer) ||
    '';

  const downloads: AnivexaDownloadLink[] = [];
  const backupUrl = safeHttpUrl(streamObj?.backup);
  if (backupUrl && !isBrokenUpstreamUrl(backupUrl)) {
    downloads.push({
      label: streamObj?.quality ? `Download (${streamObj.quality})` : 'Backup Download',
      url: backupUrl,
      quality: streamObj?.quality ? String(streamObj.quality) : undefined,
    });
  }

  if (rawUrl && !isBrokenUpstreamUrl(rawUrl)) {
    // Reject DASH manifests unless wrapped cleanly — HLS.js cannot play .mpd manifests directly
    if (rawType === 'dash' || /\.mpd(?:$|\?)/i.test(rawUrl)) {
      return null;
    }
    const hasEncryptedPlaylist = Boolean(streamObj?.playlist_key || streamObj?.key);
    const isEmbedOnly =
      rawType === 'embed' ||
      hasEncryptedPlaylist ||
      (!rawUrl.includes('.m3u8') && !rawUrl.includes('/stream/') && !rawUrl.includes('.mp4') && Boolean(rawEmbed && rawEmbed === rawUrl));
    if (isEmbedOnly) {
      const targetEmbed = (hasEncryptedPlaylist ? rawEmbed : (rawEmbed || rawUrl)) || '';
      if (!targetEmbed || isBrokenUpstreamUrl(targetEmbed)) return null;
      return {
        streamUrl: targetEmbed,
        embedUrl: targetEmbed,
        m3u8: null,
        mp4: null,
        playbackMode: 'iframe',
        downloads,
      };
    }

    if (rawType === 'mp4' || /\.mp4(?:$|\?)/i.test(rawUrl)) {
      const mp4Playable = referer
        ? `/api/anivault/proxy/video?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(referer)}`
        : rawUrl;
      return {
        streamUrl: mp4Playable,
        embedUrl: rawEmbed,
        m3u8: null,
        mp4: rawUrl,
        playbackMode: 'mp4',
        downloads: downloads.length > 0 ? downloads : [{ label: streamObj?.quality ? `MP4 ${streamObj.quality}` : 'MP4 Download', url: rawUrl }],
      };
    }

    const effectivePreferLang = lang === 'multi' ? 'hindi' : lang;
    const proxiedHls = buildLocalHlsProxyUrl(rawUrl, referer, effectivePreferLang);
    return {
      streamUrl: proxiedHls,
      embedUrl: rawEmbed,
      m3u8: rawUrl,
      mp4: null,
      playbackMode: 'hls',
      downloads,
    };
  }

  if (rawEmbed && !isBrokenUpstreamUrl(rawEmbed)) {
    return {
      streamUrl: rawEmbed,
      embedUrl: rawEmbed,
      m3u8: null,
      mp4: null,
      playbackMode: 'iframe',
      downloads,
    };
  }

  return null;
}

function normalizeAnivexaSubtitles(rawSubs: any, referer?: string): Array<{ url: string; lang: string; label?: string; default?: boolean }> {
  if (!Array.isArray(rawSubs)) return [];
  const out: Array<{ url: string; lang: string; label?: string; default?: boolean }> = [];
  const seen = new Set<string>();
  for (const s of rawSubs) {
    const url = safeHttpUrl(s?.url || s?.src || s?.file);
    if (!url || seen.has(url.toLowerCase())) continue;
    const lowUrl = url.toLowerCase();
    if (/thumbnails?\.vtt|\/preview\/|sprite/i.test(lowUrl)) continue;
    const lang = String(s?.lang || s?.label || s?.language || '').trim();
    if (/thumbnails?/i.test(lang)) continue;
    if (/^(?:unknown|thumb|thumbnails?)$/i.test(lang) && lowUrl.includes('thumb')) continue;
    seen.add(lowUrl);
    const displayLang = lang && !/^unknown$/i.test(lang) ? lang : 'English';
    const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
    out.push({
      url: `/api/anivault/proxy/subtitle?url=${encodeURIComponent(url)}${refPart}`,
      lang: displayLang,
      label: displayLang,
      default: /eng/i.test(displayLang),
    });
  }
  return out;
}

export async function discoverAnivexaServers(params: {
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  format?: string | null;
  ep: number;
}): Promise<{
  sub: AnivexaCategorizedItem[];
  englishDub: AnivexaCategorizedItem[];
  hindiDub: AnivexaCategorizedItem[];
  koreanDub: AnivexaCategorizedItem[];
  embed: AnivexaCategorizedItem[];
  byCategory: Record<string, AnivexaCategorizedItem[]>;
  dubGroups: DubGroupSummary<AnivexaCategorizedItem>[];
  partial?: boolean;
  incompleteProviders?: string[];
  diagnostics?: {
    failedBatches: string[];
    timedOutTasks: string[];
    completedTasks: number;
    totalTasks: number;
    elapsedMs: number;
  };
}> {
  const discStart = Date.now();
  const empty = {
    sub: [],
    englishDub: [],
    hindiDub: [],
    koreanDub: [],
    embed: [],
    byCategory: {} as Record<string, AnivexaCategorizedItem[]>,
    dubGroups: [] as DubGroupSummary<AnivexaCategorizedItem>[],
    partial: false,
    incompleteProviders: [] as string[],
    diagnostics: {
      failedBatches: [] as string[],
      timedOutTasks: [] as string[],
      completedTasks: 0,
      totalTasks: 0,
      elapsedMs: 0,
    },
  };
  const alId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : null;
  if (!alId || alId <= 0) return empty;
  const ep = Math.max(1, Number(params.ep) || 1);
  const titleList = params.titles?.length ? params.titles : (params.title ? [params.title] : []);
  const cleanTitleList = titleList.filter((t) => t && !isPlaceholderAnivexaName(t));
  const normExpectedFmt = normalizeAnimeFormat(params.format) || '';

  const cacheKey = `avx_disc_v5:${alId}:${ep}:${normExpectedFmt}`;
  const cached = getCached<typeof empty>(cacheKey);
  if (cached && !cached.partial) return cached;

  // Isolate slower/mixed providers into separate batches so verified providers never block or time out fast multi-language bundles
  const providerBatchConfigs: Array<{ providers: string[]; timeoutMs: number }> = [
    { providers: ['reanime', 'animesalt'], timeoutMs: 6500 },
    { providers: ['mmani', 'animedunya'], timeoutMs: 6500 },
    { providers: ['anipm', 'animeheaven'], timeoutMs: 6500 },
    { providers: ['animegg'], timeoutMs: 6500 },
    { providers: ['kaa'], timeoutMs: 9000 },
  ];

  const incompleteProviders = new Set<string>();
  const failedBatches: string[] = [];
  const runBatchQueries = async (idToQuery: number) => {
    const detailed = await Promise.all(
      providerBatchConfigs.map(({ providers, timeoutMs }) =>
        fetchAnivexaJsonDetailed<any>(`/episodes/${providers.join('/')}/${idToQuery}`, { timeoutMs, ttlSec: 240 })
          .then((res) => ({ providers, res }))
      )
    );
    const bundles: Record<string, any>[] = [];
    for (const { providers, res } of detailed) {
      if (res.ok && res.data && typeof res.data === 'object') {
        bundles.push(res.data);
      } else if (res.timedOut || res.failed) {
        const batchName = providers.join(',');
        failedBatches.push(batchName);
        incompleteProviders.add(batchName);
      }
    }
    return bundles;
  };

  let targetAlId = alId;
  let validBundles = await runBatchQueries(targetAlId);

  // If direct AniList ID returned no valid bundles, locate strict title-verified AniList ID via API 1 /api/search (API 2 has no /search route)
  if (validBundles.length === 0 && cleanTitleList.length > 0) {
    const searchRes = await fetchAniVaultApiJson<any>(`/api/search?q=${encodeURIComponent(cleanTitleList[0])}&limit=10`, {
      timeoutMs: 3600,
    });
    const rawSearch = searchRes.data;
    const candidates: any[] = Array.isArray(rawSearch?.results)
      ? rawSearch.results
      : Array.isArray(rawSearch?.data)
      ? rawSearch.data
      : Array.isArray(rawSearch)
      ? rawSearch
      : [];
    const strictHit = candidates
      .map((c) => {
        const cAl = Number(c?.anilistId ?? c?.aniId ?? c?.id);
        const cTitle = String(c?.title || c?.englishTitle || c?.romajiTitle || c?.name || '').trim();
        const cFormat = c?.format || c?.type;
        if (!Number.isFinite(cAl) || cAl <= 0 || cAl === targetAlId) return { c, score: 0 };
        if (!cTitle || isPlaceholderAnivexaName(cTitle) || isPlaceholderTitle(cTitle)) return { c, score: 0 };
        const score = scoreStrictTitleMatch(cTitle, cleanTitleList, { formatA: cFormat, formatB: params.format });
        return { c, score };
      })
      .filter((x) => x.score >= 85)
      .sort((a, b) => b.score - a.score)[0]?.c;
    const altAlId = strictHit ? Number(strictHit.anilistId ?? strictHit.aniId ?? strictHit.id) : 0;
    if (altAlId > 0) {
      targetAlId = altAlId;
      incompleteProviders.clear();
      failedBatches.length = 0;
      validBundles = await runBatchQueries(targetAlId);
    }
  }

  if (validBundles.length === 0) {
    return {
      ...empty,
      partial: incompleteProviders.size > 0 || failedBatches.length > 0,
      incompleteProviders: Array.from(incompleteProviders),
      diagnostics: {
        failedBatches,
        timedOutTasks: [],
        completedTasks: 0,
        totalTasks: 0,
        elapsedMs: Date.now() - discStart,
      },
    };
  }

  const primaryMappingsBundle = validBundles.find((b) => b.mappings && typeof b.mappings === 'object') || validBundles[0];
  const mappings = primaryMappingsBundle.mappings && typeof primaryMappingsBundle.mappings === 'object' ? primaryMappingsBundle.mappings : null;
  const mappingAlId = mappings?.id ?? mappings?.aniId;
  const matchedByAlId = Boolean(mappingAlId !== undefined && mappingAlId !== null && /^\d+$/.test(String(mappingAlId)) && Number(mappingAlId) === targetAlId);
  if (mappingAlId !== undefined && mappingAlId !== null && /^\d+$/.test(String(mappingAlId)) && Number(mappingAlId) !== targetAlId) {
    return empty;
  }
  const matchedByMalId = Boolean(params.malId && mappings?.malId && /^\d+$/.test(String(mappings.malId)) && Number(mappings.malId) === params.malId);
  if (params.malId && mappings?.malId && Number(mappings.malId) !== params.malId) {
    return empty;
  }
  const mappingFmt = normalizeAnimeFormat(mappings?.format || mappings?.type);
  if (normExpectedFmt && mappingFmt && normExpectedFmt !== mappingFmt) {
    if (normExpectedFmt === 'MOVIE' || mappingFmt === 'MOVIE') return empty;
  }

  const mappingTitles = [
    typeof mappings?.title === 'string' ? mappings.title : '',
    typeof mappings?.english === 'string' ? mappings.english : '',
    typeof mappings?.romaji === 'string' ? mappings.romaji : '',
    typeof mappings?.native === 'string' ? mappings.native : '',
    ...(Array.isArray(mappings?.synonyms) ? mappings.synonyms.filter((s: any) => typeof s === 'string') : []),
  ].filter((t) => t && !isPlaceholderAnivexaName(t));

  const expandedTitles = Array.from(
    new Set([...titleList, ...mappingTitles].filter((t) => t && !isPlaceholderAnivexaName(t)))
  );

  const parentMatchedByTitle = Boolean(
    titleList.length > 0 &&
    mappingTitles.length > 0 &&
    titleList.some((t) => mappingTitles.some((mt) => titlesMatchStrictly(t, mt, { formatA: normExpectedFmt, formatB: mappingFmt })))
  );

  // Preserve valid AniList/MAL ID match even when the caller and provider use different script/language titles;
  // only enforce strict title match when neither ID was confirmed in mappings.
  if (
    !matchedByAlId &&
    !matchedByMalId &&
    titleList.length > 0 &&
    mappingTitles.length > 0 &&
    !parentMatchedByTitle
  ) {
    return empty;
  }

  const blockMap = new Map<string, { provider: string; meta?: any; episodes?: any; error?: any }>();
  for (const epBundle of validBundles) {
    if (Array.isArray(epBundle.providers)) {
      for (const b of epBundle.providers) {
        const pKey = String(b?.provider || '').trim().toLowerCase();
        if (pKey && !blockMap.has(pKey)) blockMap.set(pKey, { ...b, provider: pKey });
      }
    }
    for (const pKey of FAST_ANIVEXA_PROVIDERS) {
      if (epBundle[pKey] && typeof epBundle[pKey] === 'object' && !blockMap.has(pKey)) {
        blockMap.set(pKey, { provider: pKey, ...epBundle[pKey] });
      }
    }
  }
  const providerBlocks = Array.from(blockMap.values());

  const byCategory: Record<string, AnivexaCategorizedItem[]> = {
    sub: [],
    englishDub: [],
    hindiDub: [],
    koreanDub: [],
    embed: [],
  };
  const pushToCat = (catKey: string, item: AnivexaCategorizedItem) => {
    if (!byCategory[catKey]) byCategory[catKey] = [];
    if (!byCategory[catKey].some((x) => x.id === item.id)) {
      byCategory[catKey].push(item);
    }
  };

  let unpackTimedOut = false;
  const multiLangWatchTasks: Array<Promise<void>> = [];
  const taskNames: string[] = [];
  const taskDone = new Set<number>();
  let completedTasks = 0;

  for (const block of providerBlocks) {
    if (!block || block.error) continue;
    const prov = String(block.provider || '').trim().toLowerCase();
    if (!prov || BLOCKED_ANIVEXA_PROVIDERS.has(prov)) continue;
    if (
      !verifyAnivexaBlockIdentity(block.meta, {
        alId: targetAlId,
        malId: params.malId,
        titles: expandedTitles,
        format: params.format,
        matchedByAniListMapping: matchedByAlId || matchedByMalId,
      })
    ) {
      continue;
    }

    const blockMetaAl = block.meta?.anilistId ?? block.meta?.aniId;
    const blockMetaMal = block.meta?.malId;
    const blockMatchedByCanonicalId = Boolean(
      (blockMetaAl !== undefined && blockMetaAl !== null && /^\d+$/.test(String(blockMetaAl)) && Number(blockMetaAl) === targetAlId) ||
      (params.malId && blockMetaMal !== undefined && blockMetaMal !== null && /^\d+$/.test(String(blockMetaMal)) && Number(blockMetaMal) === params.malId)
    );
    const parentIdentityProvenForBlock = Boolean(matchedByAlId || matchedByMalId || blockMatchedByCanonicalId || parentMatchedByTitle);

    const epsObj = block.episodes || {};
    const caps = ANIVEXA_PROVIDER_CAPABILITIES[prov];
    const audioKeys = Object.keys(epsObj).filter((k) => {
      if (!Array.isArray(epsObj[k]) || epsObj[k].length === 0) return false;
      if (caps?.subOnly && k.toLowerCase() === 'dub') return false;
      return true;
    });
    for (const audioKey of audioKeys) {
      const epArr = Array.isArray(epsObj[audioKey]) ? epsObj[audioKey] : [];
      const matchEp = epArr.find((e: any) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string' && e.id.trim());
      if (!matchEp) continue;
      const epFmt = normalizeAnimeFormat(matchEp?.format || matchEp?.type);
      if (normExpectedFmt && epFmt && epFmt !== normExpectedFmt && (normExpectedFmt === 'MOVIE' || epFmt === 'MOVIE')) {
        continue;
      }

      const watchPath = normalizeWatchPath(matchEp.id, prov, targetAlId, audioKey);
      const episodeIdentityProven = Boolean(
        parentIdentityProvenForBlock && targetAlId > 0 && Number(matchEp.number ?? matchEp.ep) === ep
      );
      // Remember valid watchPath in cache alongside provenance so explicit resolve never trusts unverified mappings
      setCached(
        `avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`,
        {
          watchPath,
          mappingTitles: expandedTitles,
          parentIdentityProven: episodeIdentityProven,
          alId: targetAlId,
          format: params.format || mappingFmt || null,
        },
        180
      );

      // Probe raw #EXTM3U multi-audio tracks on ReAnime/AnimeSalt direct endpoints so all real audio tracks surface cleanly
      if (caps?.supportsDirectStreamEndpoint && (prov === 'reanime' || prov === 'animesalt')) {
        const epSlug = String(matchEp.id).split('/').pop() || '';
        const audioMode = audioKey.toLowerCase() === 'sub' ? 'sub' : 'dub';
        const directTaskIdx = taskNames.length;
        taskNames.push(`${prov}:direct:${audioKey}`);
        multiLangWatchTasks.push(
          (async () => {
            const directM3u = await fetchAnivexaDirectM3u8Stream({
              provider: prov,
              anilistId: alId,
              episodeSlug: epSlug,
              ep,
              audio: audioMode,
            }).catch((err: any) => {
              if (!unpackTimedOut) incompleteProviders.add(`${prov}:direct`);
              return { ok: false, playlistUrl: '', audioTracks: [] as any[], error: err?.message || 'error' };
            });
            if (unpackTimedOut) return;
            taskDone.add(directTaskIdx);
            completedTasks++;
            if (!directM3u.ok && /timed?\s*out|abort|network/i.test(String((directM3u as any).error || ''))) {
              incompleteProviders.add(`${prov}:direct`);
            }
            if (directM3u.ok && directM3u.audioTracks.length > 0) {
              const langsSeen = new Set<string>();
              for (const tr of directM3u.audioTracks) {
                const det = detectLanguageFromSignals(
                  { audioLang: tr.lang, audioLabel: tr.name, lang: tr.lang, name: tr.name },
                  { defaultType: audioMode }
                );
                if (!det.lang || langsSeen.has(det.lang)) continue;
                langsSeen.add(det.lang);
                if (unpackTimedOut) return;
                pushToCat(det.category, {
                  id: `anivexa-direct-${prov}-${audioMode}-${det.lang}`,
                  name: `${PROVIDER_DISPLAY_LABELS[prov] || prov} Direct (${det.shortLabel})`,
                  category: det.category,
                  provider: `anivexa:${prov}:${audioKey}:${ep}:${det.lang}`,
                  railwaySource: 'external',
                  type: det.type,
                  lang: det.lang,
                  playbackType: 'hls',
                  isAv: true,
                  status: 'ready',
                  tag: 'Direct Master HLS',
                  streamUrl: buildLocalHlsProxyUrl(directM3u.playlistUrl, '', det.lang),
                  audioLang: tr.lang || undefined,
                  audioLabel: tr.name || undefined,
                  detectedLanguage: det.lang,
                });
              }
              if (langsSeen.size >= 2 && !unpackTimedOut) {
                const arrLangs = Array.from(langsSeen);
                pushToCat('multiAudio', {
                  id: `anivexa-direct-${prov}-${audioMode}-multi`,
                  name: `${PROVIDER_DISPLAY_LABELS[prov] || prov} Multi-Audio (${langsSeen.size} Tracks)`,
                  category: 'multiAudio',
                  provider: `anivexa:${prov}:${audioKey}:${ep}:multi`,
                  railwaySource: 'external',
                  type: 'dub',
                  lang: 'multi',
                  playbackType: 'hls',
                  isAv: true,
                  status: 'ready',
                  tag: `${arrLangs.length} Tracks HLS`,
                  streamUrl: buildLocalHlsProxyUrl(directM3u.playlistUrl, '', arrLangs[0]),
                  audioLanguages: arrLangs,
                  isMultiAudio: true,
                });
              }
            }
          })()
        );
      }

      // Unpack watch streams for multi-language buckets and mixed/metadata-rich providers (reanime, anipm audioLang, animegg mp4+embed, animeheaven mp4)
      const shouldUnpackWatch =
        prov === 'reanime' ||
        prov === 'animesalt' ||
        prov === 'animedunya' ||
        prov === 'anipm' ||
        prov === 'animegg' ||
        prov === 'animeheaven' ||
        /^(multi|all|hindi|indian)$/i.test(audioKey);

      if (shouldUnpackWatch) {
        const watchTaskIdx = taskNames.length;
        taskNames.push(`${prov}:watch:${audioKey}`);
        multiLangWatchTasks.push(
          (async () => {
            const watchRes = await fetchAnivexaJsonDetailed<any>(watchPath, { timeoutMs: 6200, ttlSec: 180 });
            if (unpackTimedOut) return;
            taskDone.add(watchTaskIdx);
            completedTasks++;
            if (!watchRes.ok && (watchRes.timedOut || watchRes.failed)) {
              incompleteProviders.add(`${prov}:watch:${audioKey}`);
            }
            const watchData = watchRes.data;
            if (
              !watchData ||
              !verifyAnivexaWatchPayload(watchData, {
                alId: targetAlId,
                malId: params.malId,
                ep,
                titles: expandedTitles,
                format: params.format,
                trustedMapping: episodeIdentityProven,
              })
            ) {
              return;
            }
            const streams: any[] = Array.isArray(watchData.streams) ? watchData.streams : [];
            if (streams.length === 0 && watchData.stream_url) {
              streams.push({
                url: watchData.stream_url,
                type: String(watchData.stream_url).includes('.mp4') ? 'mp4' : 'hls',
                server: watchData.server,
              });
            }
            const hlsPerM3u8 = new Map<string, { langs: Set<string>; idx: number; st: any; info: any; cleanBase: string }>();

            streams.forEach((st, idx) => {
              if (unpackTimedOut) return;
              const lang = classifyAnivexaStreamLanguage(st, audioKey);
              const spec = getSpecForLangOrCategory(lang);
              const info = buildProxiedStreamInfo(st, watchData, prov, lang);
              if (!info) return;

              const rawServer = st?.server || st?.name || st?.label;
              const hasKnownLangDisplay =
                Boolean(spec.shortLabel) &&
                spec.lang !== 'unknown' &&
                !/^unknown$/i.test(spec.shortLabel.trim());
              const langDisplay = hasKnownLangDisplay ? spec.shortLabel : '';
              const cleanName = sanitizeAnivexaServerLabel(rawServer, prov, langDisplay);
              const langCat = spec.category;
              const primaryCat = info.playbackMode === 'iframe' ? 'embed' : langCat;
              const itemId = `anivexa-${prov}-${audioKey}-${lang}-${idx}-${info.playbackMode}`;
              const entry: AnivexaCategorizedItem = {
                ...pickOriginalAudioMeta(st),
                id: itemId,
                name: cleanName,
                category: primaryCat,
                provider: `anivexa:${prov}:${audioKey}:${ep}:${lang}:${idx}`,
                railwaySource: 'external',
                type: spec.type,
                lang,
                playbackType: info.playbackMode,
                isAv: info.playbackMode !== 'iframe',
                status: 'ready',
                tag:
                  info.playbackMode === 'iframe'
                    ? (langDisplay ? `${langDisplay} Embed` : 'Embed')
                    : st?.quality
                    ? `${info.playbackMode.toUpperCase()} ${st.quality}`
                    : info.playbackMode.toUpperCase(),
                embedUrl: info.embedUrl,
                streamUrl: info.streamUrl,
                downloadUrl: info.downloads[0]?.url || null,
                downloads: info.downloads.length > 0 ? info.downloads : undefined,
                detectedLanguage: lang,
              };

              if (info.playbackMode === 'iframe') {
                pushToCat('embed', entry);
                // Also expose in the specific language bucket so any dub with an embed is discoverable cleanly
                pushToCat(langCat, {
                  ...entry,
                  id: `anivexa-${prov}-${audioKey}-${lang}-emb-${idx}`,
                  category: langCat,
                });
              } else {
                pushToCat(langCat, entry);
                if (info.playbackMode === 'hls' && info.m3u8) {
                  const key = info.m3u8.split('#')[0];
                  const grp = hlsPerM3u8.get(key) || {
                    langs: new Set<string>(),
                    idx,
                    st,
                    info,
                    cleanBase: sanitizeAnivexaServerLabel(rawServer, prov, null),
                  };
                  const extraTracks = Array.isArray(st?.audioTracks)
                    ? st.audioTracks
                    : Array.isArray(st?.audioLanguages)
                    ? st.audioLanguages
                    : Array.isArray(st?.languages)
                    ? st.languages
                    : [];
                  if (lang && lang !== 'multi' && lang !== 'unknown') grp.langs.add(lang);
                  for (const tr of extraTracks) {
                    const trLang = detectLanguageFromSignals(
                      typeof tr === 'string' ? { lang: tr, name: tr } : tr,
                      { defaultType: 'dub' }
                    ).lang;
                    if (trLang && trLang !== 'multi' && trLang !== 'unknown') grp.langs.add(trLang);
                  }
                  hlsPerM3u8.set(key, grp);
                }
              }
            });

            // Expose a Multi-Audio HLS card when a single HLS master playlist carries >= 2 languages
            for (const [, grp] of hlsPerM3u8.entries()) {
              if (unpackTimedOut) return;
              if (grp.langs.size >= 2) {
                const multiId = `anivexa-${prov}-${audioKey}-multi-${grp.idx}-hls`;
                const multiInfo = buildProxiedStreamInfo(grp.st, watchData, prov, 'multi');
                if (multiInfo) {
                  pushToCat('multiAudio', {
                    id: multiId,
                    name: `${grp.cleanBase} Multi-Audio (${grp.langs.size} Tracks)`,
                    category: 'multiAudio',
                    provider: `anivexa:${prov}:${audioKey}:${ep}:multi:${grp.idx}`,
                    railwaySource: 'external',
                    type: 'dub',
                    lang: 'multi',
                    playbackType: 'hls',
                    isAv: true,
                    status: 'ready',
                    tag: `${grp.langs.size} Tracks HLS`,
                    embedUrl: multiInfo.embedUrl,
                    streamUrl: multiInfo.streamUrl,
                    downloadUrl: multiInfo.downloads[0]?.url || null,
                    downloads: multiInfo.downloads.length > 0 ? multiInfo.downloads : undefined,
                  });
                }
              }
            }
          })()
        );
        continue;
      }

      const detected = detectLanguageFromSignals(
        {
          category: audioKey,
          audioLanguage: matchEp.audioLanguage || epsObj.audioLanguage,
          audioLang: matchEp.audioLang || epsObj.audioLang,
          audioLabel: matchEp.audioLabel || epsObj.audioLabel,
          detectedLanguage: matchEp.detectedLanguage,
          audioTrack: matchEp.audioTrack,
          lang: matchEp.lang || matchEp.language || matchEp.languageCode || epsObj.lang,
          dub: matchEp.dub,
          audio: matchEp.audio || matchEp.audioType,
          audioLanguages: matchEp.audioLanguages || epsObj.audioLanguages,
          isMultiAudio: matchEp.isMultiAudio || matchEp.multilingual,
          locale: matchEp.locale,
          version: matchEp.version,
          isDub: matchEp.isDub,
          title: matchEp.title,
        },
        { defaultType: audioKey.toLowerCase() === 'sub' ? 'sub' : 'dub' }
      );
      const spec = getSpecForLangOrCategory(detected.lang);
      const baseDisplay = PROVIDER_DISPLAY_LABELS[prov] || sanitizeAnivexaServerLabel(prov, prov);
      const isSub = spec.type === 'sub';
      const hasKnownLabel =
        Boolean(spec.shortLabel) &&
        spec.lang !== 'unknown' &&
        !/^unknown$/i.test(spec.shortLabel.trim());
      const item: AnivexaCategorizedItem = {
        ...pickOriginalAudioMeta(matchEp),
        id: `anivexa-${prov}-${audioKey}-${spec.lang}`,
        name: isSub || !hasKnownLabel ? baseDisplay : `${baseDisplay} (${spec.shortLabel})`,
        category: spec.category,
        provider: `anivexa:${prov}:${audioKey}:${ep}:${spec.lang}`,
        railwaySource: 'external',
        type: spec.type,
        lang: spec.lang,
        playbackType: prov === 'animegg' || prov === 'animeheaven' ? 'mp4' : 'hls',
        isAv: true,
        status: 'ready',
        tag: prov === 'animegg' || prov === 'animeheaven' ? 'MP4' : 'Backup HLS',
        detectedLanguage: spec.lang,
      };
      pushToCat(spec.category, item);
    }
  }

  const timedOutTasks: string[] = [];
  if (multiLangWatchTasks.length > 0) {
    let allSettled = false;
    let watchTimer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      Promise.allSettled(multiLangWatchTasks).then(() => {
        allSettled = true;
      }),
      new Promise<void>((resolve) => {
        watchTimer = setTimeout(() => {
          unpackTimedOut = true;
          resolve();
        }, 8000);
      }),
    ]).finally(() => {
      if (watchTimer) clearTimeout(watchTimer);
    });
    if (!allSettled) {
      unpackTimedOut = true;
      taskNames.forEach((tName, idx) => {
        if (!taskDone.has(idx)) {
          timedOutTasks.push(tName);
          incompleteProviders.add(`watch_timeout:${tName}`);
        }
      });
      incompleteProviders.add('watch_tasks_timeout');
    }
  }

  // Snapshot arrays so late-resolving background watch tasks cannot mutate the returned payload
  const snapByCategory: Record<string, AnivexaCategorizedItem[]> = {};
  for (const [k, arr] of Object.entries(byCategory)) {
    snapByCategory[k] = [...arr];
  }

  const dubGroups = buildDubGroupsFromCategories(snapByCategory);
  const isPartial = incompleteProviders.size > 0 || failedBatches.length > 0 || timedOutTasks.length > 0;
  const out = {
    sub: snapByCategory.sub || [],
    englishDub: snapByCategory.englishDub || [],
    hindiDub: snapByCategory.hindiDub || [],
    koreanDub: snapByCategory.koreanDub || [],
    embed: snapByCategory.embed || [],
    byCategory: snapByCategory,
    dubGroups,
    partial: isPartial,
    incompleteProviders: Array.from(incompleteProviders),
    diagnostics: {
      failedBatches,
      timedOutTasks,
      completedTasks,
      totalTasks: taskNames.length,
      elapsedMs: Date.now() - discStart,
    },
  };
  if (!isPartial && Object.values(snapByCategory).some((arr) => arr.length > 0)) {
    setCached(cacheKey, out, 240);
  }
  return out;
}

export async function resolveAnivexaServer(params: {
  provider: string;
  serverId?: string;
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  format?: string | null;
  ep: number;
  type: 'sub' | 'dub';
  lang?: string;
}): Promise<AnivexaResolvedStream | { unavailable: true; error: string } | null> {
  const alId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : null;
  const ep = Math.max(1, Number(params.ep) || 1);
  if (!alId) {
    return { unavailable: true, error: 'Anivexa backup requires a valid AniList ID.' };
  }

  // Format: anivexa:<prov>:<audioKey>:<ep>[:<lang>:<idx>]
  const parts = String(params.provider || '').split(':');
  const prov = (parts[1] || '').toLowerCase();
  const audioKey: string = parts[2] || params.type;
  const requestedSpec = getSpecForLangOrCategory(parts[4] || params.lang || (audioKey.toLowerCase() === 'sub' ? 'japanese' : 'unknown'));
  const requestedLang = requestedSpec.lang;
  const explicitIdx = parts[5] !== undefined && /^\d+$/.test(parts[5]) ? Number(parts[5]) : null;
  const titleList = params.titles?.length ? params.titles : (params.title ? [params.title] : []);

  if (!prov || BLOCKED_ANIVEXA_PROVIDERS.has(prov)) {
    return { unavailable: true, error: 'Selected backup source is disabled.' };
  }

  // Direct #EXTM3U multi-audio endpoint resolution (reanime / animesalt direct master playlists)
  const cleanServerId = String(params.serverId || '').trim().toLowerCase();
  if (cleanServerId.startsWith('anivexa-direct-') && (prov === 'reanime' || prov === 'animesalt')) {
    const directMode: 'sub' | 'dub' = audioKey.toLowerCase() === 'sub' ? 'sub' : 'dub';
    let epSlug = '';
    if (prov === 'animesalt') {
      const epBundle = await fetchAnivexaJson<any>(`/episodes/${encodeURIComponent(prov)}/${alId}`, {
        timeoutMs: 5000,
        ttlSec: 240,
      });
      const block = Array.isArray(epBundle?.providers)
        ? epBundle.providers.find((b: any) => String(b?.provider || '').toLowerCase() === prov && !b.error)
        : epBundle?.[prov] && typeof epBundle[prov] === 'object' && !epBundle[prov].error
        ? { provider: prov, ...epBundle[prov] }
        : null;
      const epArr = Array.isArray(block?.episodes?.[audioKey])
        ? block.episodes[audioKey]
        : Array.isArray(block?.episodes?.[directMode])
        ? block.episodes[directMode]
        : [];
      const matchEp = epArr.find((e: any) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string');
      epSlug = matchEp ? String(matchEp.id).split('/').pop() || '' : '';
    }

    const directM3u = await fetchAnivexaDirectM3u8Stream({
      provider: prov,
      anilistId: alId,
      episodeSlug: epSlug,
      ep,
      audio: directMode,
    });

    if (directM3u.ok && directM3u.playlistUrl) {
      const trackLangs = Array.from(
        new Set(
          directM3u.audioTracks
            .map((t) => detectLanguageFromSignals({ lang: t.lang, name: t.name }, { defaultType: directMode }).lang)
            .filter((l) => l && l !== 'multi')
        )
      );
      const hasRequestedTrack =
        requestedLang === 'multi'
          ? trackLangs.length >= 2 || directM3u.audioTracks.length >= 2
          : trackLangs.includes(requestedLang);

      if (hasRequestedTrack) {
        const preferLangForProxy = requestedLang === 'multi' ? (trackLangs[0] || 'hindi') : requestedLang;
        const labelSuffix = requestedLang === 'multi' ? `Multi-Audio (${Math.max(2, trackLangs.length)} Tracks)` : `Direct (${requestedSpec.shortLabel})`;
        return {
          anilistId: alId,
          malId: params.malId || null,
          animeTitle: params.title,
          episode: ep,
          streamUrl: buildLocalHlsProxyUrl(directM3u.playlistUrl, '', preferLangForProxy),
          m3u8: directM3u.playlistUrl,
          mp4: null,
          embedUrl: null,
          downloadUrl: null,
          playbackMode: 'hls',
          serverName: `${PROVIDER_DISPLAY_LABELS[prov] || prov} ${labelSuffix}`,
          provider: params.provider,
          subtitles: [],
          detectedLanguage: requestedLang,
          ...(trackLangs.length > 0 ? { audioLanguages: trackLangs } : {}),
        };
      }
    }
  }

  const normExpFmt = normalizeAnimeFormat(params.format);
  const cachedWatchEntry = getCached<{ watchPath: string; mappingTitles?: string[]; parentIdentityProven?: boolean; alId?: number; format?: string | null }>(`avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`);
  const cachedFmt = normalizeAnimeFormat(cachedWatchEntry?.format);
  const cachedFmtConflict = Boolean(
    normExpFmt && cachedFmt && normExpFmt !== cachedFmt && (normExpFmt === 'MOVIE' || cachedFmt === 'MOVIE')
  );
  let watchPath =
    cachedWatchEntry &&
    typeof cachedWatchEntry === 'object' &&
    cachedWatchEntry.watchPath &&
    cachedWatchEntry.alId === alId &&
    cachedWatchEntry.parentIdentityProven === true &&
    !cachedFmtConflict
      ? cachedWatchEntry.watchPath
      : null;
  let knownMappingTitles: string[] = watchPath && cachedWatchEntry?.mappingTitles ? cachedWatchEntry.mappingTitles : [];
  let parentIdentityProven = Boolean(watchPath && cachedWatchEntry?.parentIdentityProven === true);

  if (!watchPath) {
    const epBundle = await fetchAnivexaJson<any>(`/episodes/${encodeURIComponent(prov)}/${alId}`, {
      timeoutMs: prov === 'kaa' ? 8200 : 4800,
      ttlSec: 240,
    });
    const mappingAlId = epBundle?.mappings?.id ?? epBundle?.mappings?.aniId;
    const matchedByAl = Boolean(mappingAlId && /^\d+$/.test(String(mappingAlId)) && Number(mappingAlId) === alId);
    if (mappingAlId && Number(mappingAlId) !== alId) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match AniList ID ${alId}.` };
    }
    const matchedByMal = Boolean(params.malId && epBundle?.mappings?.malId && Number(epBundle.mappings.malId) === params.malId);
    if (params.malId && epBundle?.mappings?.malId && Number(epBundle.mappings.malId) !== params.malId) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match MAL ID ${params.malId}.` };
    }
    const mappingFmt = normalizeAnimeFormat(epBundle?.mappings?.format || epBundle?.mappings?.type);
    if (normExpFmt && mappingFmt && normExpFmt !== mappingFmt && (normExpFmt === 'MOVIE' || mappingFmt === 'MOVIE')) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} format (${mappingFmt}) conflicted with ${normExpFmt}.` };
    }
    const block = Array.isArray(epBundle?.providers)
      ? epBundle.providers.find((b: any) => String(b?.provider || '').toLowerCase() === prov && !b.error)
      : epBundle?.[prov] && typeof epBundle[prov] === 'object' && !epBundle[prov].error
      ? { provider: prov, ...epBundle[prov] }
      : null;
    const mappingTitles = [
      typeof epBundle?.mappings?.title === 'string' ? epBundle.mappings.title.trim() : '',
      typeof epBundle?.mappings?.english === 'string' ? epBundle.mappings.english.trim() : '',
      typeof epBundle?.mappings?.romaji === 'string' ? epBundle.mappings.romaji.trim() : '',
      typeof epBundle?.mappings?.native === 'string' ? epBundle.mappings.native.trim() : '',
      ...(Array.isArray(epBundle?.mappings?.synonyms) ? epBundle.mappings.synonyms.filter((s: any) => typeof s === 'string') : []),
    ].filter((t) => t && !isPlaceholderAnivexaName(t));

    const matchedByTitle = Boolean(
      titleList.length > 0 &&
      mappingTitles.length > 0 &&
      titleList.some((t) => mappingTitles.some((mt) => titlesMatchStrictly(t, mt, { formatA: normExpFmt, formatB: mappingFmt })))
    );
    if (!matchedByAl && !matchedByMal && titleList.length > 0 && mappingTitles.length > 0 && !matchedByTitle) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match "${titleList[0]}".` };
    }
    knownMappingTitles = Array.from(
      new Set([...titleList, ...mappingTitles].filter((t) => t && !isPlaceholderAnivexaName(t)))
    );
    if (
      !block ||
      !verifyAnivexaBlockIdentity(block.meta, {
        alId,
        malId: params.malId,
        titles: knownMappingTitles,
        format: params.format,
        matchedByAniListMapping: matchedByAl || matchedByMal,
      })
    ) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match this anime.` };
    }
    const blockMetaAl = block.meta?.anilistId ?? block.meta?.aniId;
    const blockMetaMal = block.meta?.malId;
    const blockMatchedById = Boolean(
      (blockMetaAl !== undefined && blockMetaAl !== null && /^\d+$/.test(String(blockMetaAl)) && Number(blockMetaAl) === alId) ||
      (params.malId && blockMetaMal !== undefined && blockMetaMal !== null && /^\d+$/.test(String(blockMetaMal)) && Number(blockMetaMal) === params.malId)
    );
    const epArr = Array.isArray(block.episodes?.[audioKey])
      ? block.episodes[audioKey]
      : Array.isArray(block.episodes?.[params.type])
      ? block.episodes[params.type]
      : [];
    const matchEp = epArr.find((e: any) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string');
    if (!matchEp) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} does not have Episode ${ep}.` };
    }
    const epFmt = normalizeAnimeFormat(matchEp?.format || matchEp?.type);
    if (normExpFmt && epFmt && epFmt !== normExpFmt && (normExpFmt === 'MOVIE' || epFmt === 'MOVIE')) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} episode format conflicted with ${normExpFmt}.` };
    }
    parentIdentityProven = Boolean(
      (matchedByAl || matchedByMal || blockMatchedById || matchedByTitle) &&
      alId > 0 &&
      Number(matchEp.number ?? matchEp.ep) === ep
    );
    watchPath = normalizeWatchPath(matchEp.id, prov, alId, audioKey);
    setCached(
      `avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`,
      {
        watchPath,
        mappingTitles: knownMappingTitles,
        parentIdentityProven,
        alId,
        format: params.format || mappingFmt || null,
      },
      180
    );
  }

  const watchData = await fetchAnivexaJson<any>(watchPath, { timeoutMs: prov === 'kaa' ? 8200 : 5800, ttlSec: 180 });
  if (!watchData) {
    return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} stream timed out.` };
  }
  const explicitCallerTitle = params.title && params.title !== 'Anime Stream' && !isPlaceholderAnivexaName(params.title)
    ? params.title.trim()
    : '';
  const effectiveTitlesForMatch = Array.from(
    new Set([...titleList, ...knownMappingTitles, ...(explicitCallerTitle ? [explicitCallerTitle] : [])].filter((t) => t && !isPlaceholderAnivexaName(t)))
  );
  const wAl = watchData.anilistId !== undefined && watchData.anilistId !== null && /^\d+$/.test(String(watchData.anilistId)) ? Number(watchData.anilistId) : null;
  const wMal = watchData.malId !== undefined && watchData.malId !== null && /^\d+$/.test(String(watchData.malId)) ? Number(watchData.malId) : null;
  const watchIdConfirmed = Boolean((alId && wAl && wAl === alId) || (params.malId && wMal && wMal === params.malId));
  const watchTitle = typeof watchData.anime === 'string' ? watchData.anime : (typeof watchData.title === 'string' ? watchData.title : '');
  const titleMismatchWhenExplicit =
    !watchIdConfirmed &&
    Boolean(effectiveTitlesForMatch.length > 0 && watchTitle && !isPlaceholderAnivexaName(watchTitle)) &&
    !effectiveTitlesForMatch.some((t) => titlesMatchStrictly(t, watchTitle, { formatA: normExpFmt, formatB: normalizeAnimeFormat(watchData.format || watchData.type) }));
  if (
    titleMismatchWhenExplicit ||
    !verifyAnivexaWatchPayload(watchData, {
      alId,
      malId: params.malId,
      ep,
      titles: effectiveTitlesForMatch,
      format: params.format,
      trustedMapping: parentIdentityProven,
    })
  ) {
    return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} returned a mismatched show or episode.` };
  }

  const streams: any[] = Array.isArray(watchData.streams) ? watchData.streams : [];
  const chosenRaw =
    explicitIdx !== null && streams[explicitIdx]
      ? [streams[explicitIdx]]
      : streams.filter((s) => {
          const cLang = classifyAnivexaStreamLanguage(s, audioKey);
          if (requestedLang === 'multi') {
            return cLang === 'multi' || cLang === 'hindi' || cLang === 'english' || String(s?.type || '').toLowerCase() !== 'embed';
          }
          if (requestedLang === 'unknown') {
            return audioKey.toLowerCase() === 'sub' ? true : cLang !== 'japanese';
          }
          if (requestedLang) {
            return cLang === requestedLang;
          }
          return true;
        });

  // Respect requested language strictly — never silently substitute a mismatched dub language stream[0]
  const candidates: any[] =
    chosenRaw.length > 0
      ? chosenRaw
      : explicitIdx === null &&
        streams.length > 0 &&
        requestedLang === 'multi'
      ? streams
      : explicitIdx === null
      ? streams.filter((s) => {
          const cLang = classifyAnivexaStreamLanguage(s, audioKey);
          if (requestedLang === 'unknown') {
            return audioKey.toLowerCase() === 'sub' ? true : cLang !== 'japanese';
          }
          return cLang === 'multi' || cLang === requestedLang;
        })
      : [];
  if (candidates.length === 0 && watchData.stream_url && explicitIdx === null && streams.length === 0) {
    candidates.push({
      url: watchData.stream_url,
      type: String(watchData.stream_url).includes('.mp4') ? 'mp4' : 'hls',
      server: watchData.server,
      subtitles: watchData.subtitles,
      intro: watchData.intro,
      outro: watchData.outro,
    });
  }

  for (const st of candidates) {
    const lang = classifyAnivexaStreamLanguage(st, audioKey);
    const langSpec = getSpecForLangOrCategory(lang);
    const info = buildProxiedStreamInfo(st, watchData, prov, lang);
    if (!info) continue;

    const referer =
      safeHttpUrl(st?.headers?.Referer || st?.headers?.referer || st?.referer || watchData?.headers?.Referer) || '';
    const subs = normalizeAnivexaSubtitles(st?.subtitles || watchData?.subtitles, referer);
    const intro =
      st?.intro && typeof st.intro.start === 'number' && typeof st.intro.end === 'number'
        ? st.intro
        : watchData?.intro && typeof watchData.intro.start === 'number'
        ? watchData.intro
        : null;
    const outro =
      st?.outro && typeof st.outro.start === 'number' && typeof st.outro.end === 'number'
        ? st.outro
        : watchData?.outro && typeof watchData.outro.start === 'number'
        ? watchData.outro
        : null;

    const cleanServer = sanitizeAnivexaServerLabel(
      st?.server || st?.name || st?.label || watchData?.server,
      prov,
      langSpec.shortLabel
    );

    const resolvedLang = requestedLang === 'multi' ? 'multi' : lang;
    const rawTracks = Array.isArray(st?.audioTracks)
      ? st.audioTracks
      : Array.isArray(st?.audioLanguages)
      ? st.audioLanguages
      : Array.isArray(st?.languages)
      ? st.languages
      : [];
    const audioLanguages = Array.from(
      new Set(
        rawTracks
          .map((t: any) =>
            detectLanguageFromSignals(typeof t === 'string' ? { lang: t, name: t } : t, { defaultType: 'dub' }).lang
          )
          .filter((l: string) => l && l !== 'multi')
      )
    ) as string[];

    return {
      anilistId: alId,
      malId: params.malId || null,
      animeTitle: typeof watchData.anime === 'string' && !isPlaceholderAnivexaName(watchData.anime) ? watchData.anime : params.title,
      episode: ep,
      streamUrl: info.streamUrl,
      m3u8: info.m3u8,
      mp4: info.mp4,
      embedUrl: info.embedUrl,
      downloadUrl: info.downloads[0]?.url || null,
      downloads: info.downloads.length > 0 ? info.downloads : undefined,
      playbackMode: info.playbackMode,
      serverName: cleanServer,
      provider: params.provider,
      subtitles: subs,
      intro,
      outro,
      detectedLanguage: resolvedLang,
      ...(audioLanguages.length > 0 ? { audioLanguages } : {}),
    };
  }

  return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} has no playable ${requestedSpec.label} stream for Episode ${ep}.` };
}

export async function resolveAnivexaFallbackStream(params: {
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  format?: string | null;
  ep: number;
  preferredLang: string;
}): Promise<AnivexaResolvedStream | null> {
  const discovered = await discoverAnivexaServers({
    anilistId: params.anilistId,
    malId: params.malId,
    title: params.title,
    titles: params.titles,
    format: params.format,
    ep: params.ep,
  }).catch(() => null);
  if (!discovered) return null;

  const prefSpec = getSpecForLangOrCategory(params.preferredLang);
  const pool =
    discovered.byCategory[prefSpec.category] ||
    (prefSpec.type === 'sub' ? discovered.sub : prefSpec.lang === 'english' ? discovered.englishDub : []);

  for (const item of pool) {
    if (item.streamUrl && item.playbackType !== 'iframe') {
      return {
        anilistId: params.anilistId || null,
        malId: params.malId || null,
        animeTitle: params.title,
        episode: params.ep,
        streamUrl: item.streamUrl,
        embedUrl: item.embedUrl || null,
        downloadUrl: item.downloadUrl || null,
        downloads: item.downloads,
        playbackMode: item.playbackType,
        serverName: item.name,
        provider: item.provider,
        subtitles: [],
        detectedLanguage: item.lang,
      };
    }
    const resolved = await resolveAnivexaServer({
      provider: item.provider,
      serverId: item.id,
      anilistId: params.anilistId,
      malId: params.malId,
      title: params.title,
      titles: params.titles,
      format: params.format,
      ep: params.ep,
      type: item.type,
      lang: item.lang,
    }).catch(() => null);
    if (resolved && !('unavailable' in resolved) && resolved.streamUrl) {
      return resolved;
    }
  }
  return null;
}

export interface AnivexaVerifiedDownloadCandidate {
  url: string;
  label: string;
  serverName: string;
  type: 'sub' | 'dub';
  lang: string;
  quality?: string;
  sourceApi: string;
  referer?: string;
}

export async function fetchAnivexaDirectDownloads(params: {
  anilistId?: number | null;
  malId?: number | null;
  ep: number;
  format?: string | null;
  titles?: string[];
}): Promise<AnivexaVerifiedDownloadCandidate[]> {
  if (!isAdapterEnabled('anivexa') || !params.anilistId) return [];
  const alId = Number(params.anilistId);
  const ep = Math.max(1, Number(params.ep) || 1);
  if (!Number.isFinite(alId) || alId <= 0) return [];

  const results: AnivexaVerifiedDownloadCandidate[] = [];
  const seen = new Set<string>();

  await Promise.allSettled(
    (['sub', 'dub'] as const).map(async (audio) => {
      const watchPath = `/watch/animeheaven/${alId}/${audio}/animeheaven-${ep}`;
      const data = await fetchAnivexaJson<any>(watchPath, { timeoutMs: 4800, ttlSec: 180 });
      if (
        !data ||
        !verifyAnivexaWatchPayload(data, {
          alId,
          malId: params.malId,
          ep,
          titles: params.titles,
          format: params.format,
        })
      ) {
        return;
      }

      const dls = Array.isArray(data.downloads) ? data.downloads : [];
      for (const dl of dls) {
        const cleanUrl = safeHttpUrl(dl?.url);
        if (!cleanUrl || /&bot\b|gif\.mp4/i.test(cleanUrl) || seen.has(cleanUrl.toLowerCase())) continue;
        seen.add(cleanUrl.toLowerCase());
        const refUrl = safeHttpUrl(dl?.referer) || undefined;
        results.push({
          url: cleanUrl,
          label: String(dl?.label || `Download Episode ${ep}`).trim(),
          serverName: String(dl?.server || 'AnimeHeaven Direct').trim() || 'AnimeHeaven Direct',
          type: audio,
          lang: audio === 'dub' ? 'english' : 'japanese',
          quality: dl?.quality ? String(dl.quality) : undefined,
          sourceApi: 'API 2 (Anivexa / AnimeHeaven)',
          referer: refUrl,
        });
      }
    })
  );

  return results;
}

