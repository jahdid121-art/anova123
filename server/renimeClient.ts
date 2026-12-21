import { buildLocalHlsProxyUrl } from './core/hlsProxyUrl.ts';
import {
  detectLanguageFromSignals,
  getSpecForLangOrCategory,
  getSpecForToken,
} from './anivault/languageUtils.ts';
import {
  titlesMatchStrictly,
  titlesMatchAny,
  scoreStrictTitleMatch,
  isPlaceholderTitle,
} from './anivault/titleMatch.ts';

import {
  ALL_RENIME_PROVIDERS,
  checkRenimeAdapterHealth,
  fetchRenimeApiJson,
  isAdapterEnabled,
  resolveRenimeUrl,
} from './providers/adapters/index.ts';
import { cleanMetadataText } from './core/encoding.ts';
import { verifyResolvedEpisodeIdentity } from './core/canonicalIdentity.ts';

// ==========================================
// API 3 (ReNime) CLIENT
// Self-hosted multi-provider streaming API (AnimeSalt, WatchAnimeWorld, Tooniboy)
// Configured via RENIME_API_URL (default: https://api3.anova.cc.cd)
// ==========================================

const RENIME_PROVIDERS = ALL_RENIME_PROVIDERS;

export type RenimeProviderId = (typeof RENIME_PROVIDERS)[number];

export function getRenimeBaseUrl(): string {
  return resolveRenimeUrl();
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const renimeCache = new Map<string, CacheEntry<any>>();
const renimeInFlight = new Map<string, Promise<any>>();

function getCached<T>(key: string): T | null {
  const hit = renimeCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    renimeCache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCached<T>(key: string, data: T, ttlSec: number): void {
  if (renimeCache.size > 1500) {
    const first = renimeCache.keys().next().value;
    if (first) renimeCache.delete(first);
  }
  renimeCache.set(key, { data, expiresAt: Date.now() + ttlSec * 1000 });
}

function safeHttpUrl(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return null;
}

async function fetchRenimeJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const ttlSec = opts.ttlSec ?? 0;
  if (ttlSec > 0) {
    const hit = getCached<T>(cleanPath);
    if (hit !== null) {
      return { ok: true, status: 200, data: hit };
    }
  }

  const existing = renimeInFlight.get(cleanPath);
  if (existing) {
    return existing as Promise<{ ok: boolean; status: number; data: T | null; error?: string }>;
  }

  const run = (async () => {
    const res = await fetchRenimeApiJson<T>(cleanPath, { timeoutMs: opts.timeoutMs ?? 6000 });
    if (res.ok && res.data && ttlSec > 0) {
      setCached(cleanPath, res.data, ttlSec);
    }
    return res;
  })().finally(() => {
    renimeInFlight.delete(cleanPath);
  });

  renimeInFlight.set(cleanPath, run);
  return run;
}

export async function renimeHealth(): Promise<{
  ok: boolean;
  status: number;
  upstream: string;
  data: any | null;
  error?: string;
}> {
  if (!isAdapterEnabled('renime')) {
    return {
      ok: false,
      status: 503,
      upstream: getRenimeBaseUrl(),
      data: null,
      error: 'ReNime disabled by administrator',
    };
  }
  const h = await checkRenimeAdapterHealth();
  return {
    ok: h.ok,
    status: h.status || (h.ok ? 200 : 502),
    upstream: h.baseUrl,
    data: h.details?.health || h.details || null,
    error: h.error,
  };
}

export async function renimeGetHome(provider?: string) {
  const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
  const res = await fetchRenimeJson<any>(`/api/home${qs}`, { timeoutMs: 7000, ttlSec: 180 });
  if (res.ok && res.data?.data && typeof res.data.data === 'object') {
    for (const val of Object.values(res.data.data)) {
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === 'object') {
            if (typeof item.title === 'string') item.title = cleanMetadataText(item.title);
            const cleanImg = sanitizeRenimeCategoryImage(item.image || item.poster);
            if ('image' in item) item.image = cleanImg;
            if ('poster' in item) item.poster = cleanImg;
          }
        }
      }
    }
  }
  return res;
}

export async function renimeSearch(q: string, provider?: string) {
  const clean = String(q || '').trim();
  if (!clean) return { ok: true, status: 200, data: { items: [] } };
  const qs = new URLSearchParams({ q: clean });
  if (provider) qs.set('provider', provider);
  const res = await fetchRenimeJson<any>(`/api/search?${qs.toString()}`, { timeoutMs: 6000, ttlSec: 300 });
  const items = res.data?.data?.items || res.data?.items;
  if (res.ok && Array.isArray(items)) {
    for (const item of items) {
      if (item && typeof item === 'object') {
        if (typeof item.title === 'string') item.title = cleanMetadataText(item.title);
        const cleanImg = sanitizeRenimeCategoryImage(item.image || item.poster);
        if ('image' in item) item.image = cleanImg;
        if ('poster' in item) item.poster = cleanImg;
      }
    }
  }
  return res;
}

export async function renimeGetInfo(id: string, provider?: string) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, status: 400, data: null, error: 'Missing id' };
  const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
  const res = await fetchRenimeJson<any>(`/api/info/${encodeURIComponent(cleanId)}${qs}`, { timeoutMs: 6500, ttlSec: 600 });
  const d = res.data?.data || res.data;
  if (res.ok && d && typeof d === 'object') {
    if (typeof d.title === 'string') d.title = cleanMetadataText(d.title);
    if (typeof d.description === 'string') d.description = cleanMetadataText(d.description);
    const cleanImg = sanitizeRenimeCategoryImage(d.image || d.poster);
    if ('image' in d) d.image = cleanImg;
    if ('poster' in d) d.poster = cleanImg;
  }
  return res;
}

export async function renimeGetEpisodes(id: string, season: number = 1, provider?: string) {
  const cleanId = String(id || '').trim();
  const sNum = Math.max(1, Number(season) || 1);
  if (!cleanId) return { ok: false, status: 400, data: null, error: 'Missing id' };
  const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
  return fetchRenimeJson<any>(`/api/episodes/${encodeURIComponent(cleanId)}/${sNum}${qs}`, {
    timeoutMs: 6500,
    ttlSec: 300,
  });
}

export async function renimeGetEmbed(epId: string, provider?: string) {
  const cleanEp = String(epId || '').trim();
  if (!cleanEp) return { ok: false, status: 400, data: null, error: 'Missing episode id' };
  const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
  return fetchRenimeJson<any>(`/api/embed/${encodeURIComponent(cleanEp)}${qs}`, {
    timeoutMs: 7500,
    ttlSec: 180,
  });
}

function sanitizeRenimeCategoryImage(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase().startsWith('data:image/')) return '';
  return safeHttpUrl(trimmed) || '';
}

export async function renimeGetCategory(
  kind: 'network' | 'language' | 'genre' | 'movies' | 'letter',
  slug: string = '',
  page: number = 1,
  provider: string = 'animesalt'
) {
  const cleanPage = Math.max(1, Number(page) || 1);
  const cleanProvider = String(provider || 'animesalt').trim().toLowerCase() || 'animesalt';
  const cleanSlug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');

  let routePath = '';
  if (kind === 'movies') {
    routePath = `/api/category/movies?provider=${encodeURIComponent(cleanProvider)}&page=${cleanPage}`;
  } else if (kind === 'letter') {
    if (!cleanSlug) return { ok: false, status: 400, data: null, error: 'Missing letter parameter' };
    routePath = `/api/letter/${encodeURIComponent(cleanSlug)}?provider=${encodeURIComponent(cleanProvider)}&page=${cleanPage}`;
  } else {
    if (!cleanSlug) return { ok: false, status: 400, data: null, error: 'Missing category slug' };
    routePath = `/api/category/${encodeURIComponent(kind)}/${encodeURIComponent(cleanSlug)}?provider=${encodeURIComponent(cleanProvider)}&page=${cleanPage}`;
  }

  const res = await fetchRenimeJson<any>(routePath, { timeoutMs: 7000, ttlSec: 300 });
  const container = res.data?.data || res.data;
  const rawItems = Array.isArray(container?.items) ? container.items : null;

  if (res.ok && rawItems) {
    const cleanedItems = rawItems
      .filter((item: any) => item && item.id && typeof item.title === 'string' && item.title.trim())
      .map((item: any) => {
        const cleanTitle = cleanMetadataText(item.title);
        const cleanImg = sanitizeRenimeCategoryImage(item.image || item.poster);
        return {
          ...item,
          title: cleanTitle,
          image: cleanImg,
          poster: cleanImg,
        };
      });

    return {
      ...res,
      data: {
        ...res.data,
        data: {
          ...container,
          items: cleanedItems,
        },
      },
    };
  }

  return res;
}

export interface VerifiedRenimeLanguageIndex {
  hindiTitles: string[];
  englishTitles: string[];
  hungamaTitles: string[];
  sonyYayTitles: string[];
  updatedAt: number;
}

export async function renimeGetVerifiedLanguageTitles(): Promise<VerifiedRenimeLanguageIndex> {
  const cacheKey = '__renime_verified_lang_index_v1';
  const hit = getCached<VerifiedRenimeLanguageIndex>(cacheKey);
  if (hit) return hit;

  const existing = renimeInFlight.get(cacheKey);
  if (existing) return existing as Promise<VerifiedRenimeLanguageIndex>;

  const run = (async (): Promise<VerifiedRenimeLanguageIndex> => {
    const hindiSet = new Set<string>();
    const englishSet = new Set<string>();
    const hungamaSet = new Set<string>();
    const sonyYaySet = new Set<string>();

    const addTitle = (target: Set<string>, rawTitle: unknown) => {
      if (typeof rawTitle !== 'string') return;
      const t = rawTitle.trim();
      if (t.length >= 2 && !t.startsWith('Image ') && t !== 'Unknown Title') {
        target.add(t);
      }
    };

    const collectAllCategoryPages = async (
      kind: 'network' | 'language',
      slug: string,
      targets: Set<string>[]
    ) => {
      const firstRes = await renimeGetCategory(kind, slug, 1, 'animesalt').catch(() => null);
      const firstContainer = firstRes?.data?.data || firstRes?.data;
      const firstItems = firstContainer?.items;
      if (Array.isArray(firstItems)) {
        firstItems.forEach((it: any) => targets.forEach((s) => addTitle(s, it?.title)));
      }
      const totalPages = Math.min(50, Math.max(1, Number(firstContainer?.totalPages || firstContainer?.lastPage) || 1));
      if (totalPages > 1) {
        const restPages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
        // Fetch remaining pages in controlled batches of 6
        for (let i = 0; i < restPages.length; i += 6) {
          const chunk = restPages.slice(i, i + 6);
          await Promise.allSettled(
            chunk.map((p) =>
              renimeGetCategory(kind, slug, p, 'animesalt').then((r) => {
                const items = r?.data?.data?.items || r?.data?.items || [];
                if (Array.isArray(items)) {
                  items.forEach((it: any) => targets.forEach((s) => addTitle(s, it?.title)));
                }
              })
            )
          );
        }
      }
    };

    const tasks: Array<Promise<void>> = [
      ...RENIME_PROVIDERS.map((prov) =>
        renimeGetHome(prov).then((r) => {
          const d = r?.data?.data || r?.data || {};
          for (const list of Object.values(d)) {
            if (Array.isArray(list)) {
              list.forEach((it: any) => addTitle(hindiSet, it?.title || it?.name));
            }
          }
        }).catch(() => {})
      ),
      collectAllCategoryPages('language', 'hindi', [hindiSet]),
      collectAllCategoryPages('language', 'english', [englishSet]),
      collectAllCategoryPages('network', 'hungama-tv', [hungamaSet, hindiSet]),
      collectAllCategoryPages('network', 'sony-yay', [sonyYaySet, hindiSet]),
    ];

    await Promise.allSettled(tasks);

    const payload: VerifiedRenimeLanguageIndex = {
      hindiTitles: Array.from(hindiSet),
      englishTitles: Array.from(englishSet),
      hungamaTitles: Array.from(hungamaSet),
      sonyYayTitles: Array.from(sonyYaySet),
      updatedAt: Date.now(),
    };
    setCached(cacheKey, payload, 1200);
    return payload;
  })();

  renimeInFlight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    renimeInFlight.delete(cacheKey);
  }
}

export function buildRenimeHlsProxyUrl(rawM3u8Url: string, preferLang?: string, customReferer?: string): string {
  let referer = customReferer || '';
  if (!referer) {
    try {
      const host = new URL(rawM3u8Url).hostname.toLowerCase();
      if (host.includes('nekomux.com')) {
        referer = 'https://player.nekomux.com/';
      } else if (host.includes('zephyrix.org')) {
        referer = 'https://play.zephyrix.org/';
      } else if (host.includes('vmpx.online') || host.includes('vidmoly')) {
        referer = 'https://vidmoly.net/';
      }
    } catch {}
  }
  return buildLocalHlsProxyUrl(rawM3u8Url, referer, preferLang);
}

const RENIME_EXPLICIT_LANG_RE =
  /\b(hindi|hin|tamil|tam|telugu|tel|malayalam|mal|bengali|bangla|ben|marathi|mar|kannada|kan|punjabi|pan|gujarati|guj|english|eng|japanese|jpn|korean|kor|spanish|espanol|espa[nñ]ol|latino|castellano|portuguese|portugues|portugu[eê]s|dublado|french|francais|fran[cç]ais|german|deutsch|italian|italiano|russian|arabic|chinese|indonesian|bahasa|ind|thai|tha|vietnamese|vie|turkish|turkce|t[uü]rk[cç]e|tur|polish|polski|pol|multi[-\s]?audio|dual[-\s]?audio|multi[-\s]?dub)\b/i;

const RENIME_UNKNOWN_TOKENS = new Set(['unknown', 'unknownaudio', 'unverified', 'und', 'unspecified']);

export function normalizeRenimeLanguage(input: {
  audioLang?: string | null;
  audioLanguage?: string | null;
  audioLabel?: string | null;
  languageCode?: string | null;
  detectedLanguage?: string | null;
  audioTrack?: string | number | null;
  name?: string | null;
  language?: string | null;
  dub?: string | boolean | null;
  audio?: string | null;
  audioLanguages?: string[] | null;
  multilingual?: boolean;
  isMultiAudio?: boolean;
}): {
  lang: string;
  category: string;
  label: string;
  shortLabel: string;
  type: 'sub' | 'dub';
} {
  const rawCode = String(
    input.audioLanguage || input.audioLang || input.languageCode || input.language || input.detectedLanguage || ''
  ).trim();
  const rawLabel = String(input.audioLabel || '').trim();
  const rawName = String(input.name || '').trim();
  const rawTrackText =
    typeof input.audioTrack === 'string' && input.audioTrack.trim() && !/^\d+$/.test(input.audioTrack.trim())
      ? input.audioTrack.trim()
      : '';
  const rawDubText = typeof input.dub === 'string' ? input.dub.trim() : '';
  const rawAudioText = typeof input.audio === 'string' ? input.audio.trim() : '';

  const lowCode = rawCode.toLowerCase();
  const hasExplicitUnknown = Boolean(lowCode && RENIME_UNKNOWN_TOKENS.has(lowCode));

  // Check explicit ISO/language code FIRST so e.g. audioLanguage:"hi" with audioLabel:"Original" maps to Hindi Dub (not Japanese Sub)
  if (rawCode && !hasExplicitUnknown) {
    const tokenSpec = getSpecForToken(rawCode);
    if (tokenSpec) {
      return {
        lang: tokenSpec.lang,
        category: tokenSpec.category,
        label: tokenSpec.label,
        shortLabel: tokenSpec.shortLabel,
        type: tokenSpec.type,
      };
    }
  }

  // Next check audioLabel when it isn't the ambiguous "Original" string without a code
  if (rawLabel && rawLabel.toLowerCase() !== 'original' && !RENIME_UNKNOWN_TOKENS.has(rawLabel.toLowerCase())) {
    const labelDet = detectLanguageFromSignals({
      audioLabel: rawLabel,
      lang: rawLabel,
      name: rawLabel,
    });
    if (labelDet && labelDet.category !== 'embed' && labelDet.lang !== 'unknown') {
      return {
        lang: labelDet.lang,
        category: labelDet.category,
        label: labelDet.label,
        shortLabel: labelDet.shortLabel,
        type: labelDet.type,
      };
    }
  }

  // Check extra metadata fields (audioTrack string, dub, audio)
  for (const extraField of [rawTrackText, rawDubText, rawAudioText]) {
    if (!extraField || RENIME_UNKNOWN_TOKENS.has(extraField.toLowerCase())) continue;
    const sp = getSpecForToken(extraField);
    if (sp && sp.lang !== 'unknown') {
      return {
        lang: sp.lang,
        category: sp.category,
        label: sp.label,
        shortLabel: sp.shortLabel,
        type: sp.type,
      };
    }
  }

  // Check server name (e.g. "Abyss Hindi", "Abyss Tamil", "Abyss Japanese", "Abyss English", "Portuguese Dublado")
  if (rawName) {
    const nameDet = detectLanguageFromSignals({ name: rawName });
    if (nameDet && nameDet.category !== 'embed' && nameDet.lang !== 'unknown') {
      // Only treat name match as strong if name explicitly contains a language keyword
      if (RENIME_EXPLICIT_LANG_RE.test(rawName)) {
        return {
          lang: nameDet.lang,
          category: nameDet.category,
          label: nameDet.label,
          shortLabel: nameDet.shortLabel,
          type: nameDet.type,
        };
      }
    }
  }

  // If marked multilingual with multiple audio languages
  if (
    input.multilingual ||
    input.isMultiAudio ||
    (Array.isArray(input.audioLanguages) && input.audioLanguages.length > 1)
  ) {
    const multiSpec = getSpecForLangOrCategory('multiAudio');
    return {
      lang: multiSpec.lang,
      category: multiSpec.category,
      label: multiSpec.label,
      shortLabel: multiSpec.shortLabel,
      type: 'dub',
    };
  }

  if (hasExplicitUnknown) {
    const unkSpec = getSpecForLangOrCategory('unknownAudio');
    return {
      lang: unkSpec.lang,
      category: unkSpec.category,
      label: unkSpec.label,
      shortLabel: unkSpec.shortLabel,
      type: 'dub',
    };
  }

  // Unverified/unspecified audio: NEVER fabricate "English Dub" when upstream declares audioMode: "unverified"
  return {
    lang: '',
    category: 'embed',
    label: 'Embed',
    shortLabel: 'Embed',
    type: 'sub',
  };
}

function decodeAnimesaltPlayerData(embedUrl: string): Array<{ language: string; link: string }> {
  try {
    const u = new URL(embedUrl);
    const dataParam = u.searchParams.get('data');
    if (!dataParam) return [];
    const normalizedB64 = dataParam.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalizedB64, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (!Array.isArray(parsed)) return [];
    const out: Array<{ language: string; link: string }> = [];
    for (const entry of parsed) {
      const link = safeHttpUrl(entry?.link || entry?.url);
      const language = String(entry?.language || entry?.lang || '').trim();
      if (link) {
        out.push({ language, link });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export interface RenimeCategorizedServer {
  id: string;
  name: string;
  category: string;
  provider: string;
  railwaySource: 'renime';
  railwayServerName: string;
  type: 'sub' | 'dub';
  lang: string;
  playbackType: 'hls' | 'iframe';
  isAv: boolean;
  status: 'ready';
  tag: string;
  embedUrl: string | null;
  streamUrl: string | null;
  rawHlsUrl?: string | null;
  audioLanguages?: string[];
  audioTrack?: number | string | null;
  audioLang?: string;
  audioLanguage?: string;
  audioLabel?: string;
  detectedLanguage?: string;
  isMultiAudio?: boolean;
  originalCategory?: string;
}

function isTransientRenimeError(res: { ok?: boolean; status?: number; error?: string } | null | undefined): boolean {
  if (!res || res.ok) return false;
  const st = Number(res.status || 0);
  const err = String(res.error || '');
  return st === 0 || st === 408 || st === 429 || st >= 500 || /timed?\s*out|abort|network/i.test(err);
}

function pickRenimeOriginalMeta(srv: any): Partial<RenimeCategorizedServer> {
  if (!srv || typeof srv !== 'object') return {};
  const out: Partial<RenimeCategorizedServer> = {};
  if (typeof srv.audioLang === 'string' && srv.audioLang.trim()) out.audioLang = srv.audioLang.trim();
  if (typeof srv.audioLanguage === 'string' && srv.audioLanguage.trim()) out.audioLanguage = srv.audioLanguage.trim();
  if (typeof srv.audioLabel === 'string' && srv.audioLabel.trim()) out.audioLabel = srv.audioLabel.trim();
  if (typeof srv.detectedLanguage === 'string' && srv.detectedLanguage.trim()) out.detectedLanguage = srv.detectedLanguage.trim();
  if (srv.audioTrack !== undefined && srv.audioTrack !== null && srv.audioTrack !== '') out.audioTrack = srv.audioTrack;
  if (srv.isMultiAudio === true || srv.multilingual === true) out.isMultiAudio = true;
  if (typeof srv.category === 'string' && srv.category.trim()) out.originalCategory = srv.category.trim();
  return out;
}

function scoreRenimeSearchItem(
  item: any,
  candidateTitles: string[],
  isMovie: boolean
): number {
  const itemTitle = String(item?.title || item?.name || '').trim();
  if (!itemTitle || isPlaceholderTitle(itemTitle)) return -1;

  const rawType = String(item?.type || '').toLowerCase().trim();
  const isExplicitMovie = rawType === 'movie' || rawType === 'film';
  const isExplicitSeries = rawType === 'series' || rawType === 'tv' || rawType === 'ova' || rawType === 'ona';
  if (isMovie && isExplicitSeries) return -1;
  if (!isMovie && isExplicitMovie) return -1;

  const formatHintA = isExplicitMovie ? 'MOVIE' : isExplicitSeries ? 'TV' : undefined;
  const formatHintB = isMovie ? 'MOVIE' : 'TV';
  if (!titlesMatchAny(itemTitle, candidateTitles, { formatA: formatHintA, formatB: formatHintB })) return -1;

  let best = 0;
  for (const t of candidateTitles) {
    if (!t || isPlaceholderTitle(t)) continue;
    if (!titlesMatchStrictly(t, itemTitle, { formatA: formatHintA, formatB: formatHintB })) continue;
    const sc = scoreStrictTitleMatch(t, [itemTitle], { formatA: formatHintA, formatB: formatHintB });
    if (sc > best) best = sc;
  }
  if (best <= 0) return -1;

  if (isMovie && isExplicitMovie) best += 10;
  if (!isMovie && isExplicitSeries) best += 6;

  return best;
}

interface RenimeSeasonBucket {
  season: number;
  episodes: any[];
  minEp: number;
  maxEp: number;
  count: number;
}

interface RenimeVerifiedSeasonMap {
  buckets: RenimeSeasonBucket[];
  isComplete: boolean;
  probedSeasons: number[];
}

function extractRenimeEpisodesList(res: any): any[] {
  if (Array.isArray(res?.data?.data?.episodes)) return res.data.data.episodes;
  if (Array.isArray(res?.data?.episodes)) return res.data.episodes;
  return [];
}

function summarizeRenimeSeasonBucket(seasonNum: number, rawEpisodes: any[]): RenimeSeasonBucket {
  const sorted = [...rawEpisodes].sort(
    (a, b) => (Number(a?.episode) || 0) - (Number(b?.episode) || 0)
  );
  const nums = sorted
    .map((e) => Number(e?.episode))
    .filter((n) => Number.isFinite(n) && n > 0);
  return {
    season: seasonNum,
    episodes: sorted,
    minEp: nums.length > 0 ? Math.min(...nums) : 0,
    maxEp: nums.length > 0 ? Math.max(...nums) : 0,
    count: sorted.length,
  };
}

function findRenimeEpisodeInList(
  sortedEpisodes: any[],
  targetEp: number,
  seasonNum: number,
  allowSingleMovieFallback: boolean
): any | null {
  return (
    sortedEpisodes.find(
      (e) =>
        e?.episode !== '' &&
        e?.episode !== null &&
        e?.episode !== undefined &&
        Number(e.episode) === targetEp
    ) ||
    sortedEpisodes.find((e) => {
      const idStr = String(e?.id || '');
      return (
        new RegExp(`-${seasonNum}x0?${targetEp}(?:$|[^0-9])`, 'i').test(idStr) ||
        new RegExp(`-x0?${targetEp}(?:$|[^0-9])`, 'i').test(idStr) ||
        new RegExp(`-season-${seasonNum}-episode-0?${targetEp}(?:$|[^0-9])`, 'i').test(idStr) ||
        new RegExp(`-episode-0?${targetEp}(?:$|[^0-9])`, 'i').test(idStr) ||
        new RegExp(`\\b(?:ep|episode)\\s*0?${targetEp}\\b`, 'i').test(String(e?.title || ''))
      );
    }) ||
    (allowSingleMovieFallback && targetEp === 1 && sortedEpisodes.length === 1
      ? sortedEpisodes[0]
      : null)
  );
}

function parseDeclaredRenimeSeasonInfo(infoData: any): { explicitSeasons: number[]; maxCount: number } {
  if (!infoData || typeof infoData !== 'object') return { explicitSeasons: [], maxCount: 0 };
  const explicitSet = new Set<number>();
  let maxCount = 0;
  const rawTotal = Number(infoData.totalSeasons ?? infoData.seasonsCount ?? infoData.seasonCount);
  if (Number.isFinite(rawTotal) && rawTotal >= 1) {
    maxCount = Math.min(50, Math.floor(rawTotal));
  }
  if (typeof infoData.seasons === 'number' && Number.isFinite(infoData.seasons) && infoData.seasons >= 1) {
    maxCount = Math.max(maxCount, Math.min(50, Math.floor(infoData.seasons)));
  } else if (Array.isArray(infoData.seasons)) {
    for (const item of infoData.seasons) {
      const candidate =
        typeof item === 'number'
          ? item
          : typeof item === 'string'
          ? Number(item.replace(/[^\d]/g, ''))
          : Number(item?.season ?? item?.seasonNumber ?? item?.number ?? item?.id);
      if (Number.isFinite(candidate) && candidate >= 1 && candidate <= 50) {
        explicitSet.add(Math.floor(candidate));
      }
    }
  }
  const explicitSeasons = Array.from(explicitSet).sort((a, b) => a - b);
  return { explicitSeasons, maxCount };
}

function matchEpisodeAcrossSeasonBuckets(
  buckets: RenimeSeasonBucket[],
  ep: number,
  isMovie: boolean
): { epObj: any; matchedRelativeEp: number; matchedSeason: number } | null {
  const nonEmpty = [...buckets]
    .filter((b) => b.episodes.length > 0)
    .sort((a, b) => a.season - b.season);

  // 1. Absolute episode numbering (e.g., ep 40, 200, 300 in S2+)
  for (const b of nonEmpty) {
    const absMatch = findRenimeEpisodeInList(
      b.episodes,
      ep,
      b.season,
      isMovie && nonEmpty.length === 1
    );
    if (absMatch?.id) {
      return {
        epObj: absMatch,
        matchedRelativeEp: ep,
        matchedSeason: b.season,
      };
    }
  }

  // 2. Contiguous relative per-season numbering (S1: 1..24, S2: 1..24 => ep 25 = S2 ep 1)
  if (!isMovie && nonEmpty.length > 1 && nonEmpty[0].season === 1) {
    const looksRelativePerSeason = nonEmpty.some(
      (b) => b.season > 1 && b.minEp > 0 && b.minEp <= 2
    );
    if (looksRelativePerSeason) {
      let cumOffset = 0;
      let expectedSeason = 1;
      for (const b of nonEmpty) {
        if (b.season !== expectedSeason) break;
        const seasonCap = b.episodes.length;
        const relEp = ep - cumOffset;
        if (relEp >= 1 && relEp <= seasonCap) {
          const relMatch =
            findRenimeEpisodeInList(b.episodes, relEp, b.season, false) ||
            b.episodes[relEp - 1] ||
            null;
          if (relMatch?.id) {
            return {
              epObj: relMatch,
              matchedRelativeEp: relEp,
              matchedSeason: b.season,
            };
          }
        }
        cumOffset += seasonCap;
        expectedSeason++;
      }
    }
  }

  return null;
}

async function resolveProviderEpisodeSources(params: {
  provider: RenimeProviderId;
  titles: string[];
  ep: number;
  season: number;
  isMovie: boolean;
}): Promise<{ items: RenimeCategorizedServer[]; hasMultiAudio: boolean; hadFailureOrTimeout: boolean }> {
  const { provider, titles, ep, season, isMovie } = params;
  const searchTitles = titles.filter((t) => t && !isPlaceholderTitle(t) && /[\p{L}\p{N}]/u.test(t)).slice(0, 3);
  if (searchTitles.length === 0) return { items: [], hasMultiAudio: false, hadFailureOrTimeout: false };

  let hadFailureOrTimeout = false;
  let bestMatch: { id: string; title: string; score: number } | null = null;
  let preloadedEpRes: Awaited<ReturnType<typeof renimeGetEpisodes>> | null = null;
  let preloadedInfoData: any = null;

  for (const qTitle of searchTitles) {
    const sRes = await renimeSearch(qTitle, provider);
    if (isTransientRenimeError(sRes)) {
      hadFailureOrTimeout = true;
    }
    const items: any[] = Array.isArray(sRes.data?.data?.items)
      ? sRes.data.data.items
      : Array.isArray(sRes.data?.items)
      ? sRes.data.items
      : Array.isArray(sRes.data?.data)
      ? sRes.data.data
      : [];
    for (const item of items) {
      const sc = scoreRenimeSearchItem(item, titles, isMovie);
      if (sc > (bestMatch?.score ?? -1)) {
        bestMatch = { id: String(item.id), title: String(item.title), score: sc };
      }
    }
    if (bestMatch && bestMatch.score >= 90) break;
  }

  // Fallback: ReNime /api/search can return unrelated items or empty for valid slugs (e.g. dan-da-dan, toki-wo-kakeru-shoujo)
  if (!bestMatch || bestMatch.score < 50) {
    const toAsciiSlug = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

    const slugCandidates = Array.from(
      new Set(
        titles
          .filter((t) => t && !isPlaceholderTitle(t))
          .flatMap((t) => {
            const base = toAsciiSlug(t);
            const colonHead = t.includes(':') ? toAsciiSlug(t.split(':')[0]) : '';
            const altNoPunct = toAsciiSlug(t.replace(/[^\p{L}\p{N}\s]/gu, ' '));
            return [base, colonHead, altNoPunct].filter((s) => s.length >= 3);
          })
      )
    ).slice(0, 6);

    for (const slug of slugCandidates) {
      const [infoRes, epCheckRes] = await Promise.all([
        renimeGetInfo(slug, provider),
        renimeGetEpisodes(slug, season, provider),
      ]);
      if (isTransientRenimeError(infoRes) || isTransientRenimeError(epCheckRes)) {
        hadFailureOrTimeout = true;
      }
      const epArr = extractRenimeEpisodesList(epCheckRes);
      if (epArr.length === 0) continue;

      const infoData = infoRes.data?.data || infoRes.data;
      const infoTitle = String(infoData?.title || '').trim();
      const rawInfoType = String(infoData?.type || '').toLowerCase().trim();
      const isExplicitInfoMov = rawInfoType === 'movie' || rawInfoType === 'film';
      const isExplicitInfoSer = rawInfoType === 'series' || rawInfoType === 'tv' || rawInfoType === 'ova' || rawInfoType === 'ona';
      if (isMovie && isExplicitInfoSer) continue;
      if (!isMovie && isExplicitInfoMov) continue;

      const infoFormatHint = isExplicitInfoMov ? 'MOVIE' : isExplicitInfoSer ? 'TV' : undefined;
      if (infoTitle && !titlesMatchAny(infoTitle, titles, { formatA: infoFormatHint, formatB: isMovie ? 'MOVIE' : 'TV' })) {
        continue;
      }

      bestMatch = { id: slug, title: infoTitle || titles[0], score: 95 };
      preloadedEpRes = epCheckRes;
      preloadedInfoData = infoData;
      break;
    }
  }

  if (!bestMatch || bestMatch.score < 50) {
    return { items: [], hasMultiAudio: false, hadFailureOrTimeout };
  }

  const epRes = preloadedEpRes || (await renimeGetEpisodes(bestMatch.id, season, provider));
  if (!preloadedEpRes && isTransientRenimeError(epRes)) {
    hadFailureOrTimeout = true;
  }
  const initialEpisodes = extractRenimeEpisodesList(epRes);
  const initialBucket = summarizeRenimeSeasonBucket(season, initialEpisodes);

  let matched = findRenimeEpisodeInList(initialBucket.episodes, ep, season, isMovie)
    ? {
        epObj: findRenimeEpisodeInList(initialBucket.episodes, ep, season, isMovie),
        matchedRelativeEp: ep,
        matchedSeason: season,
      }
    : null;

  // Multi-season discovery when ep is absent in initialSeason (e.g. Naruto Shippuden, Demon Slayer, One Piece, Frieren)
  if (!matched && !isMovie) {
    const seasonMapCacheKey = `renime_smap_v1:${provider}:${bestMatch.id}`;
    const cachedMap = getCached<RenimeVerifiedSeasonMap>(seasonMapCacheKey);
    const bucketBySeason = new Map<number, RenimeSeasonBucket>();
    const probedSet = new Set<number>();
    if (cachedMap) {
      for (const b of cachedMap.buckets) bucketBySeason.set(b.season, b);
      for (const ps of cachedMap.probedSeasons) probedSet.add(ps);
    }
    if (initialBucket.episodes.length > 0 || !isTransientRenimeError(epRes)) {
      if (!bucketBySeason.has(season) && initialBucket.episodes.length > 0) {
        bucketBySeason.set(season, initialBucket);
      }
      if (!isTransientRenimeError(epRes)) probedSet.add(season);
    }

    if (bucketBySeason.size > 0) {
      matched = matchEpisodeAcrossSeasonBuckets(Array.from(bucketBySeason.values()), ep, false);
    }

    if (!matched && !cachedMap?.isComplete) {
      let hadSeasonProbeError = isTransientRenimeError(epRes);
      let infoData = preloadedInfoData;
      if (!infoData) {
        const infoRes = await renimeGetInfo(bestMatch.id, provider);
        if (isTransientRenimeError(infoRes)) {
          hadSeasonProbeError = true;
          hadFailureOrTimeout = true;
        }
        infoData = infoRes.data?.data || infoRes.data || null;
      }

      const { explicitSeasons, maxCount } = parseDeclaredRenimeSeasonInfo(infoData);
      const explicitUnprobed: number[] = [];
      if (season > 1 && !probedSet.has(1)) explicitUnprobed.push(1);
      for (const s of explicitSeasons) {
        if (s !== season && !probedSet.has(s) && !explicitUnprobed.includes(s)) {
          explicitUnprobed.push(s);
        }
      }
      const maxRangeProbe = maxCount > 0 ? maxCount : (explicitSeasons.length > 0 ? Math.max(...explicitSeasons) : 25);
      const rangeUnprobed: number[] = [];
      for (let s = 1; s <= Math.min(25, maxRangeProbe); s++) {
        if (s !== season && !probedSet.has(s) && !explicitUnprobed.includes(s) && !rangeUnprobed.includes(s)) {
          rangeUnprobed.push(s);
        }
      }
      const probeQueue: number[] = [...explicitUnprobed, ...rangeUnprobed];
      const explicitEndIdx = explicitUnprobed.length;

      let fullScanCompleted = probeQueue.length === 0;
      const BATCH_SIZE = 6;
      let idx = 0;
      while (idx < probeQueue.length) {
        // Keep explicit declared seasons isolated from fallback range scan so empty batches never skip remaining explicit seasons (e.g. One Piece [1, 20])
        const sliceLimit = idx < explicitEndIdx ? Math.min(explicitEndIdx, idx + BATCH_SIZE) : Math.min(probeQueue.length, idx + BATCH_SIZE);
        const batch = probeQueue.slice(idx, sliceLimit);
        const wasExplicitBatch = idx < explicitEndIdx;
        idx = sliceLimit;
        const batchResults = await Promise.all(
          batch.map(async (sNum) => {
            const r = await renimeGetEpisodes(bestMatch!.id, sNum, provider);
            return { sNum, res: r, eps: extractRenimeEpisodesList(r) };
          })
        );

        let batchHadError = false;
        let batchHasEpisodes = false;
        for (const item of batchResults) {
          if (isTransientRenimeError(item.res)) {
            batchHadError = true;
            hadSeasonProbeError = true;
            hadFailureOrTimeout = true;
          } else {
            probedSet.add(item.sNum);
          }
          if (item.eps.length > 0) {
            batchHasEpisodes = true;
            bucketBySeason.set(item.sNum, summarizeRenimeSeasonBucket(item.sNum, item.eps));
          }
        }

        matched = matchEpisodeAcrossSeasonBuckets(Array.from(bucketBySeason.values()), ep, false);
        const isFinalBatch = idx >= probeQueue.length;
        const emptyFallbackBatch = !wasExplicitBatch && !batchHasEpisodes && !batchHadError && !(batch.length === 1 && batch[0] === 1 && season > 1);
        if (emptyFallbackBatch || isFinalBatch) {
          fullScanCompleted = !batchHadError;
          break;
        }
        if (matched) {
          // Episode resolved cleanly in this season batch; stop probing further seasons
          break;
        }
      }

      if (!hadSeasonProbeError && bucketBySeason.size > 0) {
        setCached<RenimeVerifiedSeasonMap>(
          seasonMapCacheKey,
          {
            buckets: Array.from(bucketBySeason.values()).sort((a, b) => a.season - b.season),
            isComplete: fullScanCompleted,
            probedSeasons: Array.from(probedSet).sort((a, b) => a - b),
          },
          600
        );
      }
    }
  }

  const targetEpObj = matched?.epObj || null;
  if (!targetEpObj?.id) {
    return { items: [], hasMultiAudio: false, hadFailureOrTimeout };
  }

  // Cross-check episode number/format alongside the verified parent series match
  const preCheck = verifyResolvedEpisodeIdentity({
    payload: {
      ...targetEpObj,
      animeTitle: bestMatch.title,
      format: targetEpObj.format || (isMovie ? 'MOVIE' : 'TV'),
    },
    expectedEp: matched?.matchedRelativeEp ?? ep,
    expectedTitles: titles,
    expectedFormat: isMovie ? 'MOVIE' : 'TV',
  });
  if (!preCheck.ok) {
    return { items: [], hasMultiAudio: false, hadFailureOrTimeout };
  }

  const embedRes = await renimeGetEmbed(String(targetEpObj.id), provider);
  if (isTransientRenimeError(embedRes)) {
    hadFailureOrTimeout = true;
  }
  const serversList: any[] = Array.isArray(embedRes.data?.data?.servers)
    ? embedRes.data.data.servers
    : Array.isArray(embedRes.data?.servers)
    ? embedRes.data.servers
    : [];

  if (serversList.length === 0) {
    return { items: [], hasMultiAudio: false, hadFailureOrTimeout };
  }

  const provDisplay =
    provider === 'animesalt'
      ? 'AnimeSalt'
      : provider === 'watchanimeworld'
      ? 'WatchAnimeWorld'
      : 'Tooniboy';

  const items: RenimeCategorizedServer[] = [];
  let hasMultiAudio = false;

  // Group direct HLS servers by master URL so multi-track master playlists ALSO register a Multi-Audio option
  const hlsByUrl = new Map<string, Array<{ raw: any; norm: ReturnType<typeof normalizeRenimeLanguage> }>>();

  for (let i = 0; i < serversList.length; i++) {
    const srv = serversList[i];
    if (!srv || typeof srv !== 'object') continue;
    const rawUrl = safeHttpUrl(srv.url || srv.streamUrl || srv.embedUrl);
    if (!rawUrl) continue;

    const playbackKind = String(srv.playbackType || '').toLowerCase();
    const isDirectHls = playbackKind === 'hls' || /\.m3u8(?:$|\?)/i.test(rawUrl);
    const srvLabel = String(srv.name || `Server ${srv.server || i + 1}`).trim();

    if (isDirectHls) {
      const declaredTracks: Array<{ code: string; label: string }> = [];
      if (Array.isArray(srv.audioTracks) && srv.audioTracks.length > 0) {
        for (const tr of srv.audioTracks) {
          const code = String(tr?.audioLanguage || tr?.audioLang || tr?.languageCode || tr?.language || tr?.lang || '').trim();
          const label = String(tr?.audioLabel || tr?.name || tr?.label || '').trim();
          if (code || label) declaredTracks.push({ code, label });
        }
      } else if (Array.isArray(srv.audioLanguages) && srv.audioLanguages.length > 0) {
        for (const code of srv.audioLanguages) {
          const c = String(code || '').trim();
          if (c) declaredTracks.push({ code: c, label: '' });
        }
      }

      const normList: Array<ReturnType<typeof normalizeRenimeLanguage>> = [];
      const seenNormLangs = new Set<string>();

      for (const dt of declaredTracks) {
        const n = normalizeRenimeLanguage({
          audioLanguage: dt.code,
          audioLabel: dt.label,
          name: srvLabel,
          language: dt.code,
        });
        if (!seenNormLangs.has(n.lang)) {
          seenNormLangs.add(n.lang);
          normList.push(n);
        }
      }

      if (normList.length === 0) {
        const inferred = normalizeRenimeLanguage({
          audioLang: srv.audioLang,
          audioLanguage: srv.audioLanguage,
          audioLabel: srv.audioLabel,
          languageCode: srv.languageCode,
          detectedLanguage: srv.detectedLanguage,
          audioTrack: srv.audioTrack,
          name: srvLabel,
          language: srv.language,
          dub: srv.dub,
          audio: srv.audio,
          audioLanguages: srv.audioLanguages,
          multilingual: srv.multilingual,
          isMultiAudio: srv.isMultiAudio,
        });
        if (inferred.lang) {
          normList.push(inferred);
        } else {
          normList.push({
            lang: srv.multilingual || srv.isMultiAudio ? 'multi' : 'unknown',
            category: srv.multilingual || srv.isMultiAudio ? 'multiAudio' : 'unknownAudio',
            label: srv.multilingual || srv.isMultiAudio ? 'Multi-Audio' : 'Unknown / Embed Audio',
            shortLabel: srv.multilingual || srv.isMultiAudio ? 'Multi-Audio' : 'Unknown',
            type: 'dub',
          });
        }
      }

      const cleanBaseName =
        srvLabel
          .replace(/\s*\((?:[^)]*?\bunknown\b[^)]*|\s*)\)\s*/gi, ' ')
          .replace(/\s*\([^)]*\)\s*$/, '')
          .replace(/\s+/g, ' ')
          .trim() || provDisplay;
      const arr = hlsByUrl.get(rawUrl) || [];

      const srvReferer = safeHttpUrl(srv.referer || srv.headers?.Referer || srv.headers?.referer) || undefined;
      for (const norm of normList) {
        if (!arr.some((x) => x.norm.lang === norm.lang)) {
          arr.push({ raw: srv, norm });
        }
        const hasKnownShortLabel =
          Boolean(norm.shortLabel) &&
          norm.lang !== 'unknown' &&
          !/^unknown$/i.test(norm.shortLabel.trim());
        const itemTitle = hasKnownShortLabel ? `${cleanBaseName} (${norm.shortLabel})` : cleanBaseName;
        const proxied = buildRenimeHlsProxyUrl(rawUrl, norm.lang, srvReferer);

        items.push({
          ...pickRenimeOriginalMeta(srv),
          id: `renime-${provider}-hls-${norm.lang}-${i}`,
          name: itemTitle,
          category: norm.category,
          provider: `renime:${provider}:hls:${norm.lang}`,
          railwaySource: 'renime',
          railwayServerName: itemTitle,
          type: norm.type,
          lang: norm.lang,
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: `HLS • ${provDisplay}`,
          embedUrl: null,
          streamUrl: proxied,
          rawHlsUrl: rawUrl,
          audioLanguages: Array.isArray(srv.audioLanguages) ? srv.audioLanguages : undefined,
          audioTrack: srv.audioTrack !== undefined && srv.audioTrack !== null && srv.audioTrack !== '' ? srv.audioTrack : null,
          detectedLanguage: norm.lang,
        });
      }

      hlsByUrl.set(rawUrl, arr);
      continue;
    }

    // Handle AnimeSalt player.php?data=<base64 JSON> multi-language bundles
    if (rawUrl.includes('player.php') && rawUrl.includes('data=')) {
      const subLinks = decodeAnimesaltPlayerData(rawUrl);
      if (subLinks.length > 0) {
        if (subLinks.length > 1) {
          hasMultiAudio = true;
          const langTags = subLinks
            .map((s) => normalizeRenimeLanguage({ language: s.language, name: s.language }))
            .filter((n) => n.lang !== 'unknown' && n.shortLabel && !/^unknown$/i.test(n.shortLabel))
            .map((n) => n.shortLabel);
          items.push({
            id: `renime-${provider}-multi-embed-${i}`,
            name: `${provDisplay} Player (Multi-Audio)`,
            category: 'multiAudio',
            provider: `renime:${provider}:embed:multi`,
            railwaySource: 'renime',
            railwayServerName: `${provDisplay} Multi-Audio`,
            type: 'dub',
            lang: 'multi',
            playbackType: 'iframe',
            isAv: false,
            status: 'ready',
            tag: `MULTI-AUDIO • ${provDisplay}`,
            embedUrl: rawUrl,
            streamUrl: rawUrl,
            audioLanguages: langTags,
          });
        }
        subLinks.forEach((subEntry, subIdx) => {
          const norm = normalizeRenimeLanguage({
            language: subEntry.language,
            name: subEntry.language,
          });
          const hasKnownSubLabel =
            Boolean(norm.shortLabel) &&
            norm.lang !== 'unknown' &&
            !/^unknown$/i.test(norm.shortLabel.trim());
          const subDisplayTitle = hasKnownSubLabel ? `${provDisplay} ${norm.shortLabel}` : `${provDisplay} Server ${subIdx + 1}`;
          items.push({
            id: `renime-${provider}-embed-${norm.lang}-${i}-${subIdx}`,
            name: subDisplayTitle,
            category: norm.category,
            provider: `renime:${provider}:embed:${norm.lang}`,
            railwaySource: 'renime',
            railwayServerName: subDisplayTitle,
            type: norm.type,
            lang: norm.lang,
            playbackType: 'iframe',
            isAv: false,
            status: 'ready',
            tag: `Embed • ${provDisplay}`,
            embedUrl: subEntry.link,
            streamUrl: subEntry.link,
          });
        });
        continue;
      }
    }

    // Standard embed server (e.g. Abyss Hindi, Abyss Tamil, HD - Mega, Server 1, Ruby)
    const explicitLangMatch =
      Boolean(
        srv.audioLang ||
        srv.audioLanguage ||
        srv.languageCode ||
        srv.detectedLanguage ||
        srv.multilingual ||
        srv.isMultiAudio ||
        (Array.isArray(srv.audioLanguages) && srv.audioLanguages.length > 1)
      ) ||
      RENIME_EXPLICIT_LANG_RE.test(
        `${srvLabel} ${srv.audioLanguage || ''} ${srv.audioLang || ''} ${srv.audioLabel || ''} ${srv.languageCode || ''} ${srv.detectedLanguage || ''} ${typeof srv.audioTrack === 'string' ? srv.audioTrack : ''}`
      );

    const srvLow = srvLabel.toLowerCase();
    const urlLow = rawUrl.toLowerCase();
    if (srvLow === 'cloudy' || urlLow.includes('cloudy.') || urlLow.includes('/cloudy')) {
      continue;
    }

    const cleanSrvLabel = srvLabel
      .replace(/\s*\((?:[^)]*?\bunknown\b[^)]*|\s*)\)\s*/gi, ' ')
      .replace(/\s*\(\s*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || provDisplay;

    if (explicitLangMatch) {
      const norm = normalizeRenimeLanguage({
        audioLang: srv.audioLang,
        audioLanguage: srv.audioLanguage,
        audioLabel: srv.audioLabel,
        languageCode: srv.languageCode,
        detectedLanguage: srv.detectedLanguage,
        audioTrack: srv.audioTrack,
        name: srvLabel,
        language: srv.language,
        dub: srv.dub,
        audio: srv.audio,
        audioLanguages: srv.audioLanguages,
        multilingual: srv.multilingual,
        isMultiAudio: srv.isMultiAudio,
      });
      if (norm.lang) {
        if (norm.lang === 'multi') hasMultiAudio = true;
        items.push({
          ...pickRenimeOriginalMeta(srv),
          id: `renime-${provider}-embed-${norm.lang}-${i}`,
          name: `${cleanSrvLabel} (${provDisplay})`,
          category: norm.category,
          provider: `renime:${provider}:embed:${norm.lang}`,
          railwaySource: 'renime',
          railwayServerName: cleanSrvLabel,
          type: norm.type,
          lang: norm.lang,
          playbackType: 'iframe',
          isAv: false,
          status: 'ready',
          tag: `Embed • ${provDisplay}`,
          embedUrl: rawUrl,
          streamUrl: rawUrl,
          audioLanguages: Array.isArray(srv.audioLanguages) ? srv.audioLanguages : undefined,
          detectedLanguage: norm.lang,
        });
        continue;
      }
    }
    // Classify explicit trailing /sub or /dub embed URLs (e.g. megaplay.buzz/stream/s-2/2241/sub or /dub) honestly without guessing dub language
    const urlPathClean = (() => {
      try {
        return new URL(rawUrl).pathname.toLowerCase().replace(/\/+$/, '');
      } catch {
        return rawUrl.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '');
      }
    })();
    if (/\/sub$/i.test(urlPathClean)) {
      items.push({
        ...pickRenimeOriginalMeta(srv),
        id: `renime-${provider}-embed-sub-${i}`,
        name: `${cleanSrvLabel} (${provDisplay})`,
        category: 'embed',
        provider: `renime:${provider}:embed:japanese`,
        railwaySource: 'renime',
        railwayServerName: cleanSrvLabel,
        type: 'sub',
        lang: 'japanese',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: `Embed • ${provDisplay}`,
        embedUrl: rawUrl,
        streamUrl: rawUrl,
      });
      continue;
    }
    if (/\/dub$/i.test(urlPathClean)) {
      items.push({
        ...pickRenimeOriginalMeta(srv),
        id: `renime-${provider}-embed-dub-${i}`,
        name: `${cleanSrvLabel} (${provDisplay})`,
        category: 'embed',
        provider: `renime:${provider}:embed:unknown`,
        railwaySource: 'renime',
        railwayServerName: cleanSrvLabel,
        type: 'dub',
        lang: 'unknown',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: `Embed • ${provDisplay}`,
        embedUrl: rawUrl,
        streamUrl: rawUrl,
      });
      continue;
    }

    // Unverified/unspecified language embed -> keep strictly in 'embed' without fabricating a dub language
    items.push({
      ...pickRenimeOriginalMeta(srv),
      id: `renime-${provider}-embed-gen-${i}`,
      name: `${cleanSrvLabel} (${provDisplay})`,
      category: 'embed',
      provider: `renime:${provider}:embed:generic`,
      railwaySource: 'renime',
      railwayServerName: cleanSrvLabel,
      type: undefined as any,
      lang: '',
      playbackType: 'iframe',
      isAv: false,
      status: 'ready',
      tag: `Embed • ${provDisplay}`,
      embedUrl: rawUrl,
      streamUrl: rawUrl,
    });
  }

  // Register a Multi-Audio HLS server whenever a master.m3u8 carries 2+ distinct language tracks
  let multiIdx = 0;
  for (const [m3u8Url, trackEntries] of hlsByUrl.entries()) {
    const distinctLangs = Array.from(new Set(trackEntries.map((t) => t.norm.lang)));
    if (distinctLangs.length > 1) {
      hasMultiAudio = true;
      const baseTitle =
        String(trackEntries[0]?.raw?.name || 'HD - Mega')
          .replace(/\s*\((?:[^)]*?\bunknown\b[^)]*|\s*)\)\s*/gi, ' ')
          .replace(/\s*\([^)]*\)\s*$/, '')
          .replace(/\s+/g, ' ')
          .trim() || 'HD - Mega';
      const multiLangsLabel = trackEntries
        .filter((t) => t.norm.lang !== 'unknown' && t.norm.shortLabel && !/^unknown$/i.test(t.norm.shortLabel))
        .map((t) => t.norm.shortLabel)
        .join('/') || `${distinctLangs.length} Tracks`;
      const defaultPrefer = distinctLangs.includes('hindi')
        ? 'hindi'
        : distinctLangs.includes('english')
        ? 'english'
        : distinctLangs[0];
      const multiSrvReferer =
        safeHttpUrl(trackEntries[0]?.raw?.referer || trackEntries[0]?.raw?.headers?.Referer || trackEntries[0]?.raw?.headers?.referer) || undefined;
      items.push({
        id: `renime-${provider}-multiaudio-${multiIdx++}`,
        name: `${baseTitle} Multi-Audio (${distinctLangs.length} Tracks)`,
        category: 'multiAudio',
        provider: `renime:${provider}:hls:multi`,
        railwaySource: 'renime',
        railwayServerName: `${baseTitle} Multi-Audio`,
        type: 'dub',
        lang: 'multi',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: `HLS Multi (${multiLangsLabel})`,
        embedUrl: null,
        streamUrl: buildRenimeHlsProxyUrl(m3u8Url, defaultPrefer, multiSrvReferer),
        rawHlsUrl: m3u8Url,
        audioLanguages: distinctLangs,
      });
    }
  }

  return { items, hasMultiAudio, hadFailureOrTimeout };
}

export async function getRenimeEpisodeSources(params: {
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  ep: number;
  season?: number;
  isMovie?: boolean;
}): Promise<{
  connected: boolean;
  items: RenimeCategorizedServer[];
  hasMultiAudio: boolean;
  partial?: boolean;
  incompleteProviders?: string[];
}> {
  const ep = Math.max(1, Number(params.ep) || 1);
  const season = Math.max(1, Number(params.season) || 1);
  const titleList = Array.from(
    new Set(
      [params.title, ...(Array.isArray(params.titles) ? params.titles : [])]
        .map((t) => String(t || '').trim())
        .filter((t) => t && !isPlaceholderTitle(t))
    )
  );

  if (titleList.length === 0) {
    return { connected: false, items: [], hasMultiAudio: false, partial: false, incompleteProviders: [] };
  }

  const cacheKey = `renime_ep_src_v2:${params.anilistId || ''}:${params.malId || ''}:${params.isMovie ? 'movie' : 'tv'}:${titleList[0].toLowerCase()}:s${season}:e${ep}`;
  const cached = getCached<{
    connected: boolean;
    items: RenimeCategorizedServer[];
    hasMultiAudio: boolean;
    partial?: boolean;
    incompleteProviders?: string[];
  }>(cacheKey);
  if (cached && !cached.partial) return cached;

  if (!isAdapterEnabled('renime')) {
    return { connected: false, items: [], hasMultiAudio: false, partial: false, incompleteProviders: [] };
  }

  const healthCheck = await renimeHealth().catch(() => ({ ok: false }));
  if (!healthCheck.ok) {
    return { connected: false, items: [], hasMultiAudio: false, partial: true, incompleteProviders: ['renime:health'] };
  }

  const incompleteProviders = new Set<string>();
  const providerResults = await Promise.all(
    RENIME_PROVIDERS.map(async (provider) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const result = await Promise.race([
        resolveProviderEpisodeSources({
          provider,
          titles: titleList,
          ep,
          season,
          isMovie: Boolean(params.isMovie),
        })
          .then((r) => {
            if (r.hadFailureOrTimeout) incompleteProviders.add(provider);
            return r;
          })
          .catch(() => {
            incompleteProviders.add(provider);
            return { items: [] as RenimeCategorizedServer[], hasMultiAudio: false, hadFailureOrTimeout: true };
          })
          .finally(() => {
            if (timer) clearTimeout(timer);
          }),
        new Promise<{ items: RenimeCategorizedServer[]; hasMultiAudio: boolean; hadFailureOrTimeout: boolean }>((resolve) => {
          timer = setTimeout(() => {
            incompleteProviders.add(`${provider}:timeout`);
            resolve({ items: [], hasMultiAudio: false, hadFailureOrTimeout: true });
          }, 10500);
        }),
      ]);
      return result;
    })
  );

  const allItems: RenimeCategorizedServer[] = [];
  let hasMultiAudio = false;
  for (const res of providerResults) {
    if (res.hasMultiAudio) hasMultiAudio = true;
    allItems.push(...res.items);
  }

  const hadFailureOrTimeout = incompleteProviders.size > 0;
  const payload = {
    connected: true,
    items: allItems,
    hasMultiAudio,
    partial: hadFailureOrTimeout,
    incompleteProviders: Array.from(incompleteProviders),
  };
  // Only cache complete results (never poison renime_ep_src_v2 with partial timeout results)
  if (!hadFailureOrTimeout) {
    setCached(cacheKey, payload, allItems.length > 0 ? 180 : 15);
  }
  return payload;
}
