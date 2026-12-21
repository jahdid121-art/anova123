import { buildLocalHlsProxyUrl } from './core/hlsProxyUrl.ts';
import {
  discoverExternalApiServers,
  resolveExternalApiServer,
  type ServerDownloadLink,
} from './providers/providerRegistry.ts';
import {
  discoverAnivexaServers,
  resolveAnivexaServer,
  resolveAnivexaFallbackStream,
  fetchAnivexaDirectDownloads,
  sanitizeAnivexaServerLabel,
  isPlaceholderAnivexaName,
  getAnivexaBaseUrl,
} from './anivault/providers/anivexa.ts';
import {
  detectLanguageFromSignals,
  getSpecForLangOrCategory,
  getSpecForToken,
  buildDubGroupsFromCategories,
  getDubCategoryLabel,
  type DubGroupSummary,
} from './anivault/languageUtils.ts';
import {
  titlesMatchStrictly,
  titlesMatchAny,
  scoreStrictTitleMatch,
  isPlaceholderTitle,
  normalizeAnimeFormat,
} from './anivault/titleMatch.ts';
import {
  getRenimeEpisodeSources,
  buildRenimeHlsProxyUrl,
  renimeGetHome,
  renimeSearch,
  renimeGetInfo,
  renimeGetEpisodes,
  renimeGetCategory,
} from './renimeClient.ts';
import {
  fetchAniVaultApiJson,
  fetchAnivexaApiJson,
  resolveAniVaultUrl,
  discoverZanixServersForEpisode,
  zanixResolveEpisodeAll,
  zanixResolveSources,
  zanixSearch,
  parseHlsAudioTracksFromM3u8,
} from './providers/adapters/index.ts';
import {
  sanitizeTitleText,
  sanitizeSynopsisText,
} from './core/encoding.ts';
import crypto from 'crypto';
import {
  extractSeasonFromTitle,
  recordAmbiguousMatchForReview,
  upsertCanonicalIdentity,
  verifyResolvedEpisodeIdentity,
} from './core/canonicalIdentity.ts';
import { validateExternalHttpUrl, validateExternalHttpUrlSync } from './core/urlSecurity.ts';

// ==========================================
// APPROVED 3-API ANIME NETWORK CLIENT
// API 1 — AniVault (https://api.anova.cc.cd)
// API 2 — Anivexa  (https://api2.anova.cc.cd)
// API 3 — ReNime   (https://api3.anova.cc.cd)
// ==========================================

export function getAniVaultBaseUrl(): string {
  return resolveAniVaultUrl();
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<any>>();

function getCache<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCache<T>(key: string, data: T, ttlSec: number): void {
  if (cache.size > 2000) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  cache.set(key, { data, expiresAt: Date.now() + ttlSec * 1000 });
}

const aniVaultInFlight = new Map<
  string,
  Promise<{ ok: boolean; status: number; data: any | null; isPartialDubFallbackToSub?: boolean; error?: string }>
>();

function isDubRequestFallbackToSub(
  res: { ok?: boolean; status?: number; data?: any; isPartialDubFallbackToSub?: boolean } | null | undefined,
  requestedType: 'sub' | 'dub'
): boolean {
  if (requestedType !== 'dub' || !res) return false;
  if (res.isPartialDubFallbackToSub) return true;
  if (res.status === 206) return true;
  const d = res.data;
  if (d && typeof d === 'object') {
    if (typeof d.type === 'string' && d.type.toLowerCase() === 'sub') return true;
    if (typeof d.warning === 'string' && /dub\s+unavailable|fallback\s+to\s+sub/i.test(d.warning)) return true;
  }
  return false;
}

async function aniVaultFetchJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number; cache404TtlSec?: number; cacheKey?: string } = {}
): Promise<{ ok: boolean; status: number; data: T | null; isPartialDubFallbackToSub?: boolean; error?: string }> {
  const ttlSec = opts.ttlSec ?? 0;
  const cache404TtlSec = opts.cache404TtlSec ?? 0;
  const cacheKey = opts.cacheKey || pathWithQuery;
  if (ttlSec > 0 || cache404TtlSec > 0) {
    const cached = getCache<any>(cacheKey);
    if (cached !== null) {
      if (cached && typeof cached === 'object' && cached.__cached404) {
        return { ok: false, status: cached.status || 404, data: cached.data ?? null, isPartialDubFallbackToSub: false, error: cached.error };
      }
      return { ok: true, status: 200, data: cached as T, isPartialDubFallbackToSub: false };
    }
  }

  const inFlightKey = pathWithQuery;
  const existing = aniVaultInFlight.get(inFlightKey);
  if (existing) {
    return existing as Promise<{ ok: boolean; status: number; data: T | null; isPartialDubFallbackToSub?: boolean; error?: string }>;
  }

  const run = (async () => {
    const primaryRes = await fetchAniVaultApiJson<T>(pathWithQuery, { timeoutMs: opts.timeoutMs ?? 12000 });

    if (primaryRes.ok && primaryRes.data !== null) {
      if (ttlSec > 0 && !primaryRes.isPartialDubFallbackToSub) {
        setCache(cacheKey, primaryRes.data, ttlSec);
      }
      return primaryRes as { ok: boolean; status: number; data: T | null; isPartialDubFallbackToSub?: boolean; error?: string };
    }

    if (cache404TtlSec > 0 && primaryRes.status === 404) {
      setCache(cacheKey, { __cached404: true, status: primaryRes.status, data: primaryRes.data, error: primaryRes.error }, cache404TtlSec);
    }
    return primaryRes as { ok: boolean; status: number; data: T | null; isPartialDubFallbackToSub?: boolean; error?: string };
  })().finally(() => {
    aniVaultInFlight.delete(inFlightKey);
  });

  aniVaultInFlight.set(inFlightKey, run);
  return run;
}

async function fetchAnivexaMapData(alId: number): Promise<any | null> {
  if (!Number.isFinite(alId) || alId <= 0) return null;
  const cacheKey = `avx_map:${alId}`;
  const cached = getCache<any>(cacheKey);
  if (cached !== null) return cached;
  const res = await fetchAnivexaApiJson<any>(`/map/${alId}`, { timeoutMs: 3500 }).catch(() => null);
  if (res?.ok && res.data && typeof res.data === 'object') {
    setCache(cacheKey, res.data, 1800);
    return res.data;
  }
  setCache(cacheKey, null, 120);
  return null;
}

// Known slug / legacy Kryzox ID -> AniList & MAL pairs
const KNOWN_ID_MAP: Record<string, { anilistId: number; malId: number; title?: string }> = {
  // Legacy Kryzox numeric IDs (only verified non-colliding IDs)
  '1': { anilistId: 21, malId: 21, title: 'One Piece' },
  '6436': { anilistId: 16498, malId: 16498, title: 'Attack on Titan' },
  '15334': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  '11777': { anilistId: 113415, malId: 40748, title: 'JUJUTSU KAISEN' },
  '16262': { anilistId: 151807, malId: 52299, title: 'Solo Leveling' },
  '13508': { anilistId: 127720, malId: 44511, title: 'Chainsaw Man' },
  '16467': { anilistId: 154587, malId: 52991, title: "Frieren: Beyond Journey's End" },
  '238': { anilistId: 269, malId: 269, title: 'Bleach' },
  '8568': { anilistId: 97940, malId: 34572, title: 'Black Clover' },
  '8127': { anilistId: 21519, malId: 32281, title: 'Your Name.' },
  '15358': { anilistId: 140501, malId: 50594, title: 'Suzume' },
  '7678': { anilistId: 20954, malId: 28851, title: 'A Silent Voice' },
  '10832': { anilistId: 106286, malId: 38826, title: 'Weathering With You' },
  '19706': { anilistId: 97940, malId: 34572, title: 'Black Clover' },

  // Curated catalog string slugs
  'your-name': { anilistId: 21519, malId: 32281, title: 'Your Name.' },
  'suzume': { anilistId: 140501, malId: 50594, title: 'Suzume' },
  'weathering-with-you': { anilistId: 106286, malId: 38826, title: 'Weathering With You' },
  'a-silent-voice': { anilistId: 20954, malId: 28851, title: 'A Silent Voice' },
  'jujutsu-kaisen-0': { anilistId: 131573, malId: 48561, title: 'JUJUTSU KAISEN 0' },
  'mugen-train': { anilistId: 112151, malId: 40456, title: 'Demon Slayer -Kimetsu no Yaiba- The Movie: Mugen Train' },
  'one-piece-film-red': { anilistId: 141902, malId: 50410, title: 'One Piece Film Red' },
  'dragon-ball-super-broly': { anilistId: 101302, malId: 36946, title: 'Dragon Ball Super: Broly' },
  'spirited-away': { anilistId: 199, malId: 199, title: 'Spirited Away' },
  'howls-moving-castle': { anilistId: 431, malId: 431, title: "Howl's Moving Castle" },
  'princess-mononoke': { anilistId: 164, malId: 164, title: 'Princess Mononoke' },
  'the-boy-and-the-heron': { anilistId: 153518, malId: 52211, title: 'The Boy and the Heron' },
  'i-want-to-eat-your-pancreas': { anilistId: 99750, malId: 36098, title: 'I Want to Eat Your Pancreas' },
  '5-centimeters-per-second': { anilistId: 1689, malId: 1689, title: '5 Centimeters per Second' },
  'the-garden-of-words': { anilistId: 16782, malId: 16782, title: 'The Garden of Words' },
  'one-piece': { anilistId: 21, malId: 21, title: 'One Piece' },
  'naruto': { anilistId: 20, malId: 20, title: 'Naruto' },
  'naruto-shippuden': { anilistId: 1735, malId: 1735, title: 'Naruto: Shippuden' },
  'attack-on-titan': { anilistId: 16498, malId: 16498, title: 'Attack on Titan' },
  'demon-slayer': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'demon-slayer-kimetsu-no-yaiba': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'kimetsu-no-yaiba': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'jujutsu-kaisen': { anilistId: 113415, malId: 40748, title: 'JUJUTSU KAISEN' },
  'solo-leveling': { anilistId: 151807, malId: 52299, title: 'Solo Leveling' },
  'chainsaw-man': { anilistId: 127720, malId: 44511, title: 'Chainsaw Man' },
  'chainsaw-man-reze-arc': { anilistId: 172156, malId: 57555, title: 'Chainsaw Man: Reze Arc' },
  'frieren': { anilistId: 154587, malId: 52991, title: "Frieren: Beyond Journey's End" },
  'bleach': { anilistId: 269, malId: 269, title: 'Bleach' },
  'bleach-tybw': { anilistId: 116674, malId: 41467, title: 'Bleach: Thousand-Year Blood War' },
  'black-clover': { anilistId: 97940, malId: 34572, title: 'Black Clover' },
  'death-note': { anilistId: 1535, malId: 1535, title: 'Death Note' },
  'spy-x-family': { anilistId: 140960, malId: 50265, title: 'SPY x FAMILY' },
  'kaiju-no-8': { anilistId: 153288, malId: 52588, title: 'Kaiju No. 8' },
  'dandadan': { anilistId: 171018, malId: 57334, title: 'DAN DA DAN' },
  'blue-lock': { anilistId: 137822, malId: 49596, title: 'BLUELOCK' },
  'fullmetal-alchemist-brotherhood': { anilistId: 5114, malId: 5114, title: 'Fullmetal Alchemist: Brotherhood' },
  'hunter-x-hunter': { anilistId: 11061, malId: 11061, title: 'Hunter x Hunter (2011)' },
  'vinland-saga': { anilistId: 101348, malId: 37521, title: 'Vinland Saga' },
  'code-geass': { anilistId: 1575, malId: 1575, title: 'Code Geass: Lelouch of the Rebellion' },
  'tokyo-ghoul': { anilistId: 20605, malId: 22319, title: 'Tokyo Ghoul' },
  'cowboy-bebop': { anilistId: 1, malId: 1, title: 'Cowboy Bebop' },
  'steins-gate': { anilistId: 9253, malId: 9253, title: 'Steins;Gate' },
  'wind-breaker': { anilistId: 163270, malId: 54900, title: 'Wind Breaker' },
  'oshi-no-ko': { anilistId: 150672, malId: 52034, title: 'Oshi no Ko' },
  'kaguya-sama': { anilistId: 101921, malId: 37999, title: 'Kaguya-sama: Love Is War' },
  'konosuba': { anilistId: 21202, malId: 30831, title: "KonoSuba: God's Blessing on This Wonderful World!" },
  'horimiya': { anilistId: 124080, malId: 42897, title: 'Horimiya' },
  'bocchi-the-rock': { anilistId: 130003, malId: 47917, title: 'Bocchi the Rock!' },
  'another': { anilistId: 11111, malId: 11111, title: 'Another' },
  'parasyte': { anilistId: 20623, malId: 22535, title: 'Parasyte -the maxim-' },
  'monster': { anilistId: 19, malId: 19, title: 'Monster' },
  'cyberpunk-edgerunners': { anilistId: 120377, malId: 42310, title: 'Cyberpunk: Edgerunners' },
  'neon-genesis-evangelion': { anilistId: 30, malId: 30, title: 'Neon Genesis Evangelion' },
  're-zero': { anilistId: 21355, malId: 31240, title: 'Re:ZERO -Starting Life in Another World-' },
  'one-punch-man-season-3': { anilistId: 154388, malId: 52807, title: 'One Punch Man Season 3' },
  'my-hero-academia-final-season': { anilistId: 174070, malId: 59597, title: 'My Hero Academia: Final Season' },
  'jujutsu-kaisen-season-3': { anilistId: 172463, malId: 57658, title: 'Jujutsu Kaisen: Culling Game' },
  'my-hero-academia': { anilistId: 21459, malId: 31964, title: 'My Hero Academia' },
  'one-punch-man': { anilistId: 21087, malId: 30276, title: 'One-Punch Man' },
  'dragon-ball-z': { anilistId: 813, malId: 813, title: 'Dragon Ball Z' },
  'dragon-ball-super': { anilistId: 21175, malId: 30694, title: 'Dragon Ball Super' },
  'haikyu': { anilistId: 20464, malId: 20583, title: 'Haikyu!!' },
  'dr-stone': { anilistId: 105333, malId: 38691, title: 'Dr. STONE' },
  'overlord': { anilistId: 20832, malId: 29803, title: 'Overlord' },
  'that-time-i-got-reincarnated-as-a-slime': { anilistId: 101280, malId: 37430, title: 'That Time I Got Reincarnated as a Slime' },
  'mob-psycho-100': { anilistId: 21507, malId: 32182, title: 'Mob Psycho 100' },
  'sword-art-online': { anilistId: 11757, malId: 11757, title: 'Sword Art Online' },
  'fairy-tail': { anilistId: 6702, malId: 6702, title: 'Fairy Tail' },
};

const MATCH_STOPWORDS = new Set([
  'the', 'of', 'and', 'to', 'in', 'a', 'an', 'no', 'wa', 'ni', 'ga', 'de', 'wo',
  'tv', 'ova', 'ona', 'special', 'movie', 'film', 'part', 'season',
]);

function extractMatchSeasonNumber(s?: string | null): number | null {
  if (!s) return null;
  const m =
    s.match(/\bseason\s*(\d+)\b/i) ||
    s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i) ||
    s.match(/\bs(\d+)\b/i);
  if (m && m[1]) {
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n >= 1 && n <= 30 ? n : null;
  }
  return null;
}

function normalizeTitleTokens(s?: string | null): string[] {
  if (!s) return [];
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => (w.length >= 2 || /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9faf\uac00-\ud7af]/.test(w)) && !MATCH_STOPWORDS.has(w));
}

function isPlaceholderTitleHint(s?: string | null): boolean {
  if (typeof s !== 'string') return true;
  if (isPlaceholderTitle(s)) return true;
  const trimmed = s.trim();
  return /^(?:unknown(?:\s+title)?|loading(?:\s+anime)?\.{0,3}|anime\s+stream|untitled(?:\s+anime)?|anime\s*#?\s*\d+|title\s*#?\s*\d+|null|undefined|n\/a)$/i.test(
    trimmed
  );
}

function titlesRoughlyMatch(
  a?: string | null,
  b?: string | null,
  opts?: { formatA?: string | null; formatB?: string | null }
): boolean {
  if (!a || !b) return false;
  if (isPlaceholderTitleHint(a) || isPlaceholderTitleHint(b)) return false;
  return titlesMatchStrictly(a, b, opts);
}

function verifyUpstreamPayload(
  payload: any,
  expected: { alId?: number | null; malId?: number | null; ep: number; titles?: string[]; format?: string | null }
): boolean {
  const check = verifyResolvedEpisodeIdentity({
    payload,
    expectedAlId: expected.alId,
    expectedMalId: expected.malId,
    expectedEp: expected.ep,
    expectedTitles: expected.titles,
    expectedFormat: expected.format,
  });
  if (!check.ok && check.reason) {
    console.warn(`[IdentityGuard] Rejected upstream payload for ep=${expected.ep} (${expected.alId || expected.malId || 'unknown'}): ${check.reason}`);
  }
  return check.ok;
}

function isValidInfoPayload(d: any): boolean {
  if (!d) return false;
  const t = String(d.title || '').trim();
  if (!t || /^unknown$/i.test(t)) {
    return Boolean(d.malId && Object.keys(d.siteIds || {}).length > 0);
  }
  return true;
}

export interface ResolvedAnimeIds {
  anilistId: number | null;
  malId: number | null;
  title: string | null;
  romajiTitle?: string | null;
  japaneseTitle?: string | null;
  aliases?: string[];
  format?: string | null;
  episodeCount: number | null;
  siteIds: Record<string, string>;
}

const AL_MEDIA_FIELDS = `
  id
  idMal
  title {
    english
    romaji
    native
  }
  synonyms
  description(asHtml: false)
  coverImage {
    extraLarge
    large
    medium
  }
  bannerImage
  episodes
  duration
  status
  format
  season
  seasonYear
  startDate {
    year
  }
  averageScore
  genres
  studios(isMain: true) {
    nodes {
      name
    }
  }
`;

export function isValidPosterUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 8) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/svg')) return false;
  if (
    lower.includes('default-poster') ||
    lower.includes('/default.jpg') ||
    lower.includes('/default.png') ||
    lower.includes('placeholder') ||
    lower.includes('noimg') ||
    lower.includes('favicon') ||
    lower.includes('images.unsplash.com')
  ) {
    return false;
  }
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/api/image-proxy');
}

export function collectPosterCandidates(sources: {
  anilist?: Array<unknown>;
  mal?: Array<unknown>;
  primary?: Array<unknown>;
  provider?: Array<unknown>;
}): string[] {
  const ordered = [
    ...(sources.anilist || []),
    ...(sources.mal || []),
    ...(sources.primary || []),
    ...(sources.provider || []),
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const cand of ordered) {
    if (!isValidPosterUrl(cand)) continue;
    const clean = cand.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function pickBestValidPoster(sources: {
  anilist?: Array<unknown>;
  mal?: Array<unknown>;
  primary?: Array<unknown>;
  provider?: Array<unknown>;
}): string {
  return collectPosterCandidates(sources)[0] || '';
}

function renimeResultMatchesQuery(candidateTitle: string, query: string): boolean {
  const q = String(query || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const c = String(candidateTitle || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q || !c) return false;
  if (c.includes(q) || q.includes(c)) return true;
  const stop = new Set(['the', 'of', 'and', 'to', 'in', 'a', 'an', 'season', 'part', 'movie', 'tv']);
  const qTokens = q.split(' ').filter((w) => (w.length >= 2 || /[\u3040-\u30ff\u4e00-\u9faf]/.test(w)) && !stop.has(w));
  const cTokens = new Set(c.split(' ').filter((w) => w.length >= 2 || /[\u3040-\u30ff\u4e00-\u9faf]/.test(w)));
  if (qTokens.length === 0) return false;
  const hits = qTokens.filter((t) => cTokens.has(t) || c.includes(t)).length;
  return hits >= Math.max(1, Math.ceil(qTokens.length * 0.6));
}

async function fetchMalPosterByCanonicalId(malId: number): Promise<string> {
  if (!Number.isFinite(malId) || malId <= 0) return '';
  const cacheKey = `mal_poster_id:${malId}`;
  const cached = getCache<string>(cacheKey);
  if (cached !== null) return cached;

  // Query approved API 1 endpoints only (/api/info, /api/anime, /api/anilist/anime, /api/mal/anime)
  const [infoRes, animeRes, alArtRes] = await Promise.all([
    aniVaultFetchJson<any>(`/api/info?malId=${malId}`, { ttlSec: 3600, timeoutMs: 2800 }).catch(() => null),
    aniVaultFetchJson<any>(`/api/anime?malId=${malId}`, { ttlSec: 3600, timeoutMs: 2800 }).catch(() => null),
    aniVaultFetchJson<any>(`/api/anilist/anime?malId=${malId}`, { ttlSec: 3600, timeoutMs: 2800 }).catch(() => null),
  ]);

  const d = animeRes?.ok ? animeRes.data?.data || animeRes.data : null;
  const al = alArtRes?.ok ? alArtRes.data?.data || alArtRes.data : null;
  const inf = infoRes?.ok ? infoRes.data : null;

  const poster = pickBestValidPoster({
    anilist: [
      al?.coverImage?.extraLarge,
      al?.coverImage?.large,
      al?.coverImage?.medium,
      inf?.coverImage?.extraLarge,
      inf?.coverImage?.large,
      al?.poster,
    ],
    mal: [
      inf?.malImage,
      inf?.main_picture?.large,
      inf?.main_picture?.medium,
      d?.poster,
      d?.cover,
    ],
    primary: [inf?.poster, inf?.image, d?.image],
  });
  if (poster) {
    setCache(cacheKey, poster, 3600);
    return poster;
  }

  const malRes = await aniVaultFetchJson<any>(`/api/mal/anime/${malId}`, { ttlSec: 3600, timeoutMs: 2800 }).catch(() => null);
  const md = malRes?.ok ? malRes.data?.data || malRes.data : null;
  const malFallbackPoster = pickBestValidPoster({
    mal: [md?.main_picture?.large, md?.main_picture?.medium, md?.image, md?.poster],
  });
  if (malFallbackPoster) {
    setCache(cacheKey, malFallbackPoster, 3600);
    return malFallbackPoster;
  }

  setCache(cacheKey, '', 300);
  return '';
}

async function enrichMissingPostersFromMal(items: any[]): Promise<any[]> {
  if (!Array.isArray(items) || items.length === 0) return items;
  const targets = items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => !isValidPosterUrl(item?.poster) && Number(item?.malId || item?.mal_id) > 0)
    .slice(0, 8);

  if (targets.length === 0) return items;

  await Promise.all(
    targets.map(async ({ item, idx }) => {
      const malId = Number(item.malId || item.mal_id);
      const malPoster = await fetchMalPosterByCanonicalId(malId);
      if (malPoster) {
        const candidates = collectPosterCandidates({
          anilist: Array.isArray(item.posterCandidates) ? item.posterCandidates : [],
          mal: [malPoster],
          primary: [item.poster, item.image],
        });
        items[idx] = {
          ...item,
          poster: candidates[0] || malPoster,
          banner: isValidPosterUrl(item.banner) ? item.banner : (candidates[0] || malPoster),
          posterCandidates: candidates,
        };
      }
    })
  );
  return items;
}

function mapAniListMediaToCard(m: any) {
  if (!m || !m.id) return null;
  const alId = Number(m.id);
  const malId = m.idMal ? Number(m.idMal) : undefined;
  const posterCandidates = collectPosterCandidates({
    anilist: [m.coverImage?.extraLarge, m.coverImage?.large, m.coverImage?.medium],
  });
  const poster = posterCandidates[0] || '';
  const banner = isValidPosterUrl(m.bannerImage) ? m.bannerImage.trim() : poster;
  const engTitle = sanitizeTitleText(m.title?.english || '');
  const romajiTitle = sanitizeTitleText(m.title?.romaji || '');
  const japaneseTitle = sanitizeTitleText(m.title?.native || '');
  const synonymsList = Array.isArray(m.synonyms)
    ? m.synonyms.map((s: any) => sanitizeTitleText(String(s || ''))).filter((s: string) => s && !isPlaceholderTitleHint(s))
    : [];
  const title = engTitle || romajiTitle || japaneseTitle || `Anime #${alId}`;
  const alternateTitles = Array.from(
    new Set([title, engTitle, romajiTitle, japaneseTitle, ...synonymsList].filter((s) => s && !isPlaceholderTitleHint(s)))
  );
  const desc = sanitizeSynopsisText(typeof m.description === 'string' ? m.description : '');
  const yearVal = m.seasonYear || m.startDate?.year || undefined;
  const releasedStr = yearVal ? String(yearVal) : '';
  const unavailableSubByStatus = m.status === 'NOT_YET_RELEASED' || m.format === 'MUSIC';

  upsertCanonicalIdentity({
    anilistId: alId,
    malId: malId || null,
    title,
    englishTitle: engTitle || null,
    romajiTitle: romajiTitle || null,
    japaneseTitle: japaneseTitle || null,
    synonyms: alternateTitles,
    format: m.format || 'TV',
    year: yearVal || null,
    episodeCount: m.episodes || null,
    providerKey: 'anivault:anilist',
    providerItemId: String(alId),
  });

  return {
    id: String(alId),
    al_id: alId,
    anilistId: alId,
    mal_id: malId,
    malId,
    title,
    englishTitle: engTitle || undefined,
    romajiTitle: romajiTitle || undefined,
    japaneseTitle: japaneseTitle || undefined,
    alternateTitles,
    description: desc,
    poster,
    banner,
    posterCandidates,
    episodes: m.episodes || undefined,
    rating: m.averageScore ? (Number(m.averageScore) / 10).toFixed(1) : undefined,
    format: m.format || 'TV',
    type: m.format === 'MOVIE' ? 'Movie' : (m.format || 'TV'),
    status: m.status || undefined,
    season: m.season && yearVal ? `${m.season} ${yearVal}` : undefined,
    year: yearVal,
    season_year: yearVal,
    released: releasedStr,
    duration: m.duration ? `${m.duration}m` : undefined,
    genres: Array.isArray(m.genres) ? m.genres : [],
    studio: m.studios?.nodes?.[0]?.name || undefined,
    subAvailable: unavailableSubByStatus ? false : true,
    dubAvailable: undefined as boolean | undefined,
    source: 'anivault',
  };
}

export async function resolveAnimeIdentifiers(params: {
  id?: string | number | null;
  title?: string | null;
  aliases?: string[];
  malId?: number | null;
  anilistId?: number | null;
  format?: string | null;
}): Promise<ResolvedAnimeIds | null> {
  const rawId = params.id !== undefined && params.id !== null ? String(params.id).trim() : '';
  const rawTitle = (params.title || '').trim();
  const titleHint = isPlaceholderTitleHint(rawTitle) ? '' : rawTitle;
  const callerHints = Array.from(
    new Set(
      [titleHint, ...(Array.isArray(params.aliases) ? params.aliases : [])]
        .map((t) => String(t || '').trim())
        .filter((t) => t && !isPlaceholderTitleHint(t))
    )
  );
  const explicitAl = params.anilistId && Number.isFinite(params.anilistId) && params.anilistId > 0 ? Number(params.anilistId) : null;
  const explicitMal = params.malId && Number.isFinite(params.malId) && params.malId > 0 ? Number(params.malId) : null;
  const formatHint = params.format ? String(params.format).trim() : '';

  const hintsMatchCandidate = (candTitles: Array<string | null | undefined>, candFormat?: string | null) => {
    const expFmt = normalizeAnimeFormat(formatHint);
    const cFmt = normalizeAnimeFormat(candFormat);
    if (expFmt && cFmt && expFmt !== cFmt && (expFmt === 'MOVIE' || cFmt === 'MOVIE')) {
      return false;
    }
    if (callerHints.length === 0) return true;
    const validCand = candTitles.filter((t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t));
    if (validCand.length === 0) return true;
    return callerHints.some((h) => validCand.some((c) => titlesRoughlyMatch(h, c, { formatA: formatHint, formatB: candFormat })));
  };

  const cacheKey = `resolve_ids_v4:${rawId}:${explicitAl || ''}:${explicitMal || ''}:${formatHint.toLowerCase()}:${callerHints.join('|').toLowerCase()}`;
  const cached = getCache<ResolvedAnimeIds>(cacheKey);
  if (cached) return cached;

  // 1. Check explicit known slug/legacy map first
  const slugKey = rawId.toLowerCase();
  if (rawId && KNOWN_ID_MAP[slugKey]) {
    const known = KNOWN_ID_MAP[slugKey];
    const [infoRes, mapRes] = await Promise.all([
      aniVaultFetchJson<any>(`/api/info?anilistId=${known.anilistId}`, { ttlSec: 1800 }),
      fetchAnivexaMapData(known.anilistId),
    ]);
    if (infoRes.ok && isValidInfoPayload(infoRes.data)) {
      const aliases = Array.from(
        new Set(
          [
            infoRes.data.title,
            infoRes.data.romajiTitle,
            infoRes.data.nativeTitle,
            known.title,
            mapRes?.title,
            mapRes?.englishTitle,
            mapRes?.romajiTitle,
            mapRes?.nativeTitle,
            ...(Array.isArray(infoRes.data.synonyms) ? infoRes.data.synonyms : []),
            ...(Array.isArray(mapRes?.synonyms) ? mapRes.data?.synonyms || mapRes.synonyms : []),
          ].filter((t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t))
        )
      );
      const resolved: ResolvedAnimeIds = {
        anilistId: infoRes.data.anilistId ?? known.anilistId,
        malId: infoRes.data.malId ?? known.malId,
        title: (!isPlaceholderTitleHint(infoRes.data.title) ? infoRes.data.title : null) || known.title || titleHint || null,
        romajiTitle: infoRes.data.romajiTitle || mapRes?.romajiTitle || null,
        japaneseTitle: infoRes.data.nativeTitle || mapRes?.nativeTitle || null,
        aliases,
        format: infoRes.data.format || mapRes?.format || formatHint || null,
        episodeCount: infoRes.data.episodeCount ?? null,
        siteIds: infoRes.data.siteIds || {},
      };
      setCache(cacheKey, resolved, 1800);
      return resolved;
    }
    const fallbackKnown: ResolvedAnimeIds = {
      anilistId: known.anilistId,
      malId: known.malId,
      title: known.title || titleHint || null,
      episodeCount: null,
      siteIds: {},
    };
    setCache(cacheKey, fallbackKnown, 600);
    return fallbackKnown;
  }

  const collectApi1ResolvedFromInfo = async (
    infoData: any,
    fallbackAl: number | null,
    fallbackMal: number | null
  ): Promise<ResolvedAnimeIds | null> => {
    if (!infoData || !isValidInfoPayload(infoData)) return null;
    const al = infoData.anilistId ?? fallbackAl ?? null;
    const mal = infoData.malId ?? fallbackMal ?? null;
    const [animeRes, mapRes] = await Promise.all([
      mal ? aniVaultFetchJson<any>(`/api/anime?malId=${mal}`, { ttlSec: 1800, timeoutMs: 4500 }) : Promise.resolve({ ok: false, data: null }),
      al ? fetchAnivexaMapData(al) : Promise.resolve(null),
    ]);
    const ad = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
    const candTitles = [
      infoData.title,
      infoData.englishTitle,
      infoData.romajiTitle,
      infoData.nativeTitle,
      ad?.titleEnglish,
      ad?.title,
      ad?.titleJapanese,
      mapRes?.englishTitle,
      mapRes?.romajiTitle,
      mapRes?.nativeTitle,
      mapRes?.title,
      ...(Array.isArray(infoData.synonyms) ? infoData.synonyms : []),
      ...(Array.isArray(mapRes?.synonyms) ? mapRes.synonyms : []),
    ].filter((t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t));
    const candFmt = infoData.format || ad?.type || mapRes?.format || null;
    if (!hintsMatchCandidate(candTitles, candFmt)) {
      return null;
    }
    return {
      anilistId: al,
      malId: mal,
      title:
        (!isPlaceholderTitleHint(infoData.title) ? infoData.title : null) ||
        (!isPlaceholderTitleHint(ad?.titleEnglish) ? ad?.titleEnglish : null) ||
        (!isPlaceholderTitleHint(ad?.title) ? ad?.title : null) ||
        titleHint ||
        null,
      romajiTitle: infoData.romajiTitle || ad?.title || mapRes?.romajiTitle || null,
      japaneseTitle: infoData.nativeTitle || ad?.titleJapanese || mapRes?.nativeTitle || null,
      aliases: Array.from(new Set(candTitles)),
      format: candFmt || formatHint || null,
      episodeCount: infoData.episodeCount ?? ad?.episodes ?? null,
      siteIds: infoData.siteIds || {},
    };
  };

  // 2. If explicit anilistId or malId provided, resolve strictly via API 1 + API 2
  if (explicitAl || explicitMal) {
    const qs = explicitAl ? `anilistId=${explicitAl}` : `malId=${explicitMal}`;
    const infoRes = await aniVaultFetchJson<any>(`/api/info?${qs}`, { ttlSec: 1800 });
    if (infoRes.ok && isValidInfoPayload(infoRes.data)) {
      const resolved = await collectApi1ResolvedFromInfo(infoRes.data, explicitAl, explicitMal);
      if (resolved) {
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    if (explicitMal && !explicitAl) {
      const alIdRes = await aniVaultFetchJson<any>(`/api/anilist/id?malId=${explicitMal}`, { ttlSec: 1800 });
      const fetchedAl = alIdRes.ok && alIdRes.data?.anilistId ? Number(alIdRes.data.anilistId) : null;
      const animeRes = await aniVaultFetchJson<any>(`/api/anime?malId=${explicitMal}`, { ttlSec: 1800 });
      const ad = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
      if (fetchedAl || ad) {
        const candTitles = [ad?.titleEnglish, ad?.title, ad?.titleJapanese].filter(
          (t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t)
        );
        if (hintsMatchCandidate(candTitles, ad?.type)) {
          const resolved: ResolvedAnimeIds = {
            anilistId: fetchedAl,
            malId: explicitMal,
            title: ad?.titleEnglish || ad?.title || titleHint || null,
            romajiTitle: ad?.title || null,
            japaneseTitle: ad?.titleJapanese || null,
            aliases: candTitles,
            format: ad?.type || formatHint || null,
            episodeCount: ad?.episodes ?? null,
            siteIds: {},
          };
          setCache(cacheKey, resolved, 1800);
          return resolved;
        }
      }
    }

    return {
      anilistId: explicitAl || null,
      malId: explicitMal || null,
      title: titleHint || null,
      aliases: callerHints.length > 0 ? callerHints : undefined,
      format: formatHint || null,
      episodeCount: null,
      siteIds: {},
    };
  }

  // 3. If rawId is numeric, resolve via API 1 (/api/info, /api/anilist/id, /api/anime) + API 2 (/map)
  if (rawId && /^\d+$/.test(rawId)) {
    const numId = Number(rawId);

    const alTry = await aniVaultFetchJson<any>(`/api/info?anilistId=${numId}`, { ttlSec: 1800 });
    if (alTry.ok && isValidInfoPayload(alTry.data)) {
      const resolved = await collectApi1ResolvedFromInfo(alTry.data, numId, null);
      if (resolved) {
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    const malTry = await aniVaultFetchJson<any>(`/api/info?malId=${numId}`, { ttlSec: 1800 });
    if (malTry.ok && isValidInfoPayload(malTry.data)) {
      const resolved = await collectApi1ResolvedFromInfo(malTry.data, null, numId);
      if (resolved) {
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    const [alIdRes, animeRes] = await Promise.all([
      aniVaultFetchJson<any>(`/api/anilist/id?malId=${numId}`, { ttlSec: 1800 }),
      aniVaultFetchJson<any>(`/api/anime?malId=${numId}`, { ttlSec: 1800 }),
    ]);
    const fetchedAl = alIdRes.ok && alIdRes.data?.anilistId ? Number(alIdRes.data.anilistId) : null;
    if (fetchedAl) {
      const info2 = await aniVaultFetchJson<any>(`/api/info?anilistId=${fetchedAl}`, { ttlSec: 1800 });
      if (info2.ok && isValidInfoPayload(info2.data)) {
        const resolved = await collectApi1ResolvedFromInfo(info2.data, fetchedAl, numId);
        if (resolved) {
          setCache(cacheKey, resolved, 1800);
          return resolved;
        }
      }
    }
    const ad = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
    if (ad) {
      const candTitles = [ad.titleEnglish, ad.title, ad.titleJapanese].filter(
        (t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t)
      );
      if (hintsMatchCandidate(candTitles, ad.type)) {
        const resolved: ResolvedAnimeIds = {
          anilistId: fetchedAl,
          malId: numId,
          title: ad.titleEnglish || ad.title || titleHint || null,
          romajiTitle: ad.title || null,
          japaneseTitle: ad.titleJapanese || null,
          aliases: candTitles,
          format: ad.type || null,
          episodeCount: ad.episodes ?? null,
          siteIds: {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }
  }

  // 4. Fallback: search API 1 (/api/search + /api/mal/search) by titleHint or cleaned slug with strict scoring
  const cleanedSlugQuery =
    rawId && !/^\d+$/.test(rawId)
      ? rawId
          .replace(/^(custom|yt-pl|single|movie-yt|toonstream|moviebox|anikoto)-/i, '')
          .replace(/[-_]+/g, ' ')
          .trim()
      : '';
  const searchQuery = titleHint || cleanedSlugQuery;

  if (searchQuery && searchQuery.length >= 2 && !/^\d+$/.test(searchQuery) && !isPlaceholderTitleHint(searchQuery)) {
    const queryPool = callerHints.length > 0 ? callerHints : [searchQuery];
    const [searchRes, malSearchRes] = await Promise.all([
      aniVaultFetchJson<any>(`/api/search?q=${encodeURIComponent(searchQuery)}&limit=8`, { ttlSec: 900, timeoutMs: 6500 }),
      aniVaultFetchJson<any>(`/api/mal/search?q=${encodeURIComponent(searchQuery)}&limit=8`, { ttlSec: 900, timeoutMs: 5500 }),
    ]);

    const searchRows: any[] = [
      ...(searchRes.ok && Array.isArray(searchRes.data?.results) ? searchRes.data.results : []),
      ...(searchRes.ok && Array.isArray(searchRes.data?.data) ? searchRes.data.data : []),
    ];
    const malRows: any[] = malSearchRes.ok && Array.isArray(malSearchRes.data?.data)
      ? malSearchRes.data.data.map((m: any) => ({ ...m, malId: m.malId || m.id }))
      : [];

    const bestMatchEntry = [...searchRows, ...malRows]
      .map((r) => {
        const titles = [r?.title, r?.englishTitle, r?.romajiTitle, r?.japaneseTitle].filter(Boolean);
        const sc = Math.max(
          0,
          ...titles.map((t) =>
            scoreStrictTitleMatch(t, queryPool, {
              formatA: r?.format || r?.type,
              formatB: formatHint,
            })
          )
        );
        return { r, score: sc };
      })
      .filter((x) => x.score >= 75)
      .sort((a, b) => b.score - a.score)[0];

    const bestUp = bestMatchEntry?.r;
    const bestScore = bestMatchEntry?.score ?? 0;

    if (bestUp && (bestUp.id || bestUp.anilistId || bestUp.malId)) {
      const targetAl = bestUp.anilistId || (bestUp.id && /^\d+$/.test(String(bestUp.id)) && !bestUp.malId ? Number(bestUp.id) : null);
      const targetMal = bestUp.malId || null;
      const infoQs = targetAl ? `anilistId=${targetAl}` : `malId=${targetMal}`;
      const infoRes = await aniVaultFetchJson<any>(`/api/info?${infoQs}`, { ttlSec: 1800, timeoutMs: 5000 });
      const resolved =
        (infoRes.ok && (await collectApi1ResolvedFromInfo(infoRes.data, targetAl, targetMal))) || {
          anilistId: targetAl,
          malId: targetMal,
          title: sanitizeTitleText(bestUp.title || searchQuery),
          romajiTitle: sanitizeTitleText(bestUp.romajiTitle || '') || null,
          japaneseTitle: sanitizeTitleText(bestUp.japaneseTitle || '') || null,
          format: bestUp.format || bestUp.type || null,
          episodeCount: bestUp.episodes ?? null,
          siteIds: {},
        };

      const canon = upsertCanonicalIdentity({
        anilistId: resolved.anilistId,
        malId: resolved.malId,
        title: resolved.title,
        romajiTitle: resolved.romajiTitle,
        format: resolved.format,
        episodeCount: resolved.episodeCount,
        confidence: bestScore,
        needsReview: bestScore < 86,
      });
      if (bestScore < 86) {
        recordAmbiguousMatchForReview({
          canonicalKey: canon.canonicalKey,
          targetTitle: searchQuery,
          providerKey: 'anivault:search',
          providerItemId: String(resolved.anilistId || resolved.malId || bestUp.id || ''),
          candidateTitle: resolved.title || searchQuery,
          confidence: bestScore,
          reason: `Title fallback score ${bestScore} < 86`,
        });
      }
      setCache(cacheKey, resolved, 1800);
      return resolved;
    }
  }

  return null;
}

export async function aniVaultGetHealth() {
  return aniVaultFetchJson<any>('/api/health', { timeoutMs: 6000, ttlSec: 30 });
}

async function fetchRenimeSearchItems(q: string): Promise<any[]> {
  const clean = (q || '').trim();
  if (!clean) return [];
  const cacheKey = `renime_search_cards:${clean.toLowerCase()}`;
  const cached = getCache<any[]>(cacheKey);
  if (cached !== null) return cached;

  try {
    const res = await renimeSearch(clean);
    const raw: any[] = Array.isArray(res?.data?.data)
      ? res.data.data
      : Array.isArray(res?.data?.items)
      ? res.data.items
      : Array.isArray(res?.data)
      ? res.data
      : [];

    const mapped = raw
      .map((r: any) => {
        const alId = r.anilistId && /^\d+$/.test(String(r.anilistId)) ? Number(r.anilistId) : undefined;
        const malId = r.malId && /^\d+$/.test(String(r.malId)) ? Number(r.malId) : undefined;
        const title = sanitizeTitleText(r.title || r.name || '');
        if (!title || isPlaceholderTitleHint(title)) return null;
        if (!renimeResultMatchesQuery(title, clean)) return null;
        const rawId = String(alId || malId || r.id || '').trim();
        if (!rawId) return null;
        const rawLangs: string[] = Array.isArray(r.languages)
          ? r.languages.map((l: any) => String(l || '').toLowerCase().trim()).filter(Boolean)
          : [];
        const hasHindiLang = rawLangs.some((l) => /hin|hindi/.test(l)) ? true : undefined;
        const hasDubLang = rawLangs.some((l) => l !== 'sub' && l !== 'japanese' && l !== 'jpn') ? true : undefined;
        const isProvHindi = String(r.provider || '').toLowerCase() === 'animesalt' && rawLangs.length === 0 ? undefined : hasHindiLang;
        const posterCandidates = collectPosterCandidates({
          anilist: [r.coverImage?.extraLarge, r.coverImage?.large, r.coverImage?.medium],
          mal: [r.malImage, r.main_picture?.large, r.main_picture?.medium],
          primary: [r.poster, r.image],
          provider: [r.thumbnail, r.thumb, r.img],
        });
        const poster = posterCandidates[0] || '';
        return {
          id: rawId,
          al_id: alId,
          anilistId: alId,
          mal_id: malId,
          malId,
          title,
          poster,
          banner: poster,
          posterCandidates,
          format: r.format || r.type || 'TV',
          type: String(r.format || r.type || '').toUpperCase() === 'MOVIE' ? 'Movie' : (r.format || r.type || 'TV'),
          subAvailable: rawLangs.some((l) => /sub|jap|jpn/.test(l)) ? true : undefined,
          dubAvailable: hasDubLang,
          hindiAvailable: isProvHindi,
          languages: rawLangs.length > 0 ? rawLangs : undefined,
          source: 'renime',
          providerId: r.id ? `renime:${r.provider || 'animesalt'}:${r.id}` : undefined,
        };
      })
      .filter(Boolean);

    if (mapped.length > 0) setCache(cacheKey, mapped, 180);
    return mapped;
  } catch {
    return [];
  }
}

export async function aniVaultSearchPaged(
  q: string,
  limit: number = 25,
  page: number = 1
): Promise<{
  items: any[];
  pageInfo: { total: number; currentPage: number; lastPage: number; hasNextPage: boolean; perPage: number };
}> {
  const clean = (q || '').trim();
  const safeLimit = Math.min(50, Math.max(1, limit));
  const safePage = Math.max(1, page);
  if (!clean) {
    return {
      items: [],
      pageInfo: { total: 0, currentPage: safePage, lastPage: 1, hasNextPage: false, perPage: safeLimit },
    };
  }

  const cacheKey = `av_search_paged_v3:${clean.toLowerCase()}:${safeLimit}:${safePage}`;
  const cached = getCache<{
    items: any[];
    pageInfo: { total: number; currentPage: number; lastPage: number; hasNextPage: boolean; perPage: number };
  }>(cacheKey);
  if (cached) return cached;

  const isFirstPage = safePage === 1;
  const [rwRes, malRes, renimeItems] = await Promise.all([
    aniVaultFetchJson<any>(
      `/api/search?q=${encodeURIComponent(clean)}&limit=${safeLimit}&page=${safePage}`,
      { ttlSec: 300, timeoutMs: 7000 }
    ),
    isFirstPage
      ? aniVaultFetchJson<any>(
          `/api/mal/search?q=${encodeURIComponent(clean)}&limit=${safeLimit}`,
          { ttlSec: 300, timeoutMs: 5500 }
        )
      : Promise.resolve({ ok: false, status: 0, data: null }),
    isFirstPage ? fetchRenimeSearchItems(clean) : Promise.resolve([]),
  ]);

  const rawPageInfo = rwRes.data?.pageInfo || rwRes.data?.pagination || {};

  const mapRawSearchCard = (r: any, srcLabel: string) => {
    const alId = r.id && /^\d+$/.test(String(r.id)) ? Number(r.id) : (r.anilistId && /^\d+$/.test(String(r.anilistId)) ? Number(r.anilistId) : undefined);
    const malId = r.malId && /^\d+$/.test(String(r.malId)) ? Number(r.malId) : (r.mal_id && /^\d+$/.test(String(r.mal_id)) ? Number(r.mal_id) : undefined);
    const rawTitle = sanitizeTitleText(r.title || r.name || '');
    if ((!alId && !malId && !r.id) || !rawTitle || isPlaceholderTitleHint(rawTitle)) return null;
    const posterCandidates = collectPosterCandidates({
      anilist: [r.coverImage?.extraLarge, r.coverImage?.large, r.coverImage?.medium, typeof r.coverImage === 'string' ? r.coverImage : ''],
      mal: [r.malImage, r.main_picture?.large, r.main_picture?.medium, r.images?.jpg?.large_image_url, r.images?.jpg?.image_url],
      primary: [r.poster, r.image, r.images?.poster],
      provider: [r.thumbnail, r.thumb, r.img, r.picture],
    });
    const poster = posterCandidates[0] || '';
    const banner = isValidPosterUrl(r.bannerImage)
      ? r.bannerImage.trim()
      : isValidPosterUrl(r.banner)
      ? r.banner.trim()
      : poster;
    const yr = r.year || r.seasonYear || r.season_year || r.startDate?.year || undefined;
    return {
      id: String(alId || malId || r.id || ''),
      al_id: alId,
      anilistId: alId,
      mal_id: malId,
      malId,
      title: rawTitle,
      englishTitle: sanitizeTitleText(r.englishTitle || r.titleEnglish || '') || undefined,
      romajiTitle: sanitizeTitleText(r.romajiTitle || r.romaji || '') || undefined,
      japaneseTitle: sanitizeTitleText(r.japaneseTitle || r.nativeTitle || r.titleJapanese || '') || undefined,
      poster,
      banner,
      posterCandidates,
      description: sanitizeSynopsisText(r.description || ''),
      genres: Array.isArray(r.genres) ? r.genres : [],
      rating: r.rating || undefined,
      episodes: r.episodes || undefined,
      status: r.status || undefined,
      format: r.format || 'TV',
      type: String(r.format || r.type || '').toUpperCase() === 'MOVIE' ? 'Movie' : (r.format || r.type || 'TV'),
      year: yr ? Number(yr) || undefined : undefined,
      season_year: yr ? Number(yr) || undefined : undefined,
      released: yr ? String(yr) : '',
      subAvailable: typeof r.subAvailable === 'boolean' ? r.subAvailable : undefined,
      dubAvailable: typeof r.dubAvailable === 'boolean' ? r.dubAvailable : undefined,
      source: srcLabel,
    };
  };

  const rwRawList = Array.isArray(rwRes.data?.results)
    ? rwRes.data.results
    : Array.isArray(rwRes.data?.data)
    ? rwRes.data.data
    : [];
  const rwCards: any[] = rwRes.ok
    ? rwRawList.map((r: any) => mapRawSearchCard(r, 'anivault')).filter(Boolean)
    : [];

  const malCards: any[] = [];
  if (malRes.ok && Array.isArray(malRes.data?.data)) {
    for (const m of malRes.data.data) {
      const mTitle = sanitizeTitleText(m?.title || '');
      if (!m?.malId || !mTitle || isPlaceholderTitleHint(mTitle)) continue;
      const malCandidates = collectPosterCandidates({
        mal: [m.image, m.main_picture?.large, m.main_picture?.medium],
      });
      malCards.push({
        id: String(m.malId),
        mal_id: Number(m.malId),
        malId: Number(m.malId),
        title: mTitle,
        englishTitle: sanitizeTitleText(m.titleEnglish || '') || undefined,
        japaneseTitle: sanitizeTitleText(m.titleJapanese || '') || undefined,
        poster: malCandidates[0] || '',
        banner: malCandidates[0] || '',
        posterCandidates: malCandidates,
        episodes: m.episodes || undefined,
        rating: m.score ? String(m.score) : undefined,
        type: m.type || 'TV',
        format: m.type || 'TV',
        subAvailable: undefined,
        dubAvailable: undefined,
        source: 'anivault-mal',
      });
    }
  }

  // Format + season safe canonical merge across API 1 (AniVault + MAL) and API 3 (ReNime)
  const merged: any[] = [];
  const byAl = new Map<number, number>();
  const byMal = new Map<number, number>();
  const byTitleKey = new Map<string, number>();

  const normTitleKey = (t?: string, fmt?: string) => {
    const cleanT = sanitizeTitleText(t || '');
    const season = extractSeasonFromTitle(cleanT);
    const normFmt = normalizeAnimeFormat(fmt) || 'TV';
    const core = cleanT
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
    return core ? `${normFmt}:s${season}:${core}` : '';
  };

  const upsertCard = (card: any) => {
    if (!card) return;
    const al = card.al_id || card.anilistId;
    const mal = card.mal_id || card.malId;
    const tKey = normTitleKey(card.title, card.format || card.type);

    let existingIdx = -1;
    if (al && byAl.has(Number(al))) existingIdx = byAl.get(Number(al))!;
    else if (mal && byMal.has(Number(mal))) existingIdx = byMal.get(Number(mal))!;
    else if (tKey && byTitleKey.has(tKey)) existingIdx = byTitleKey.get(tKey)!;

    if (existingIdx !== -1) {
      const prev = merged[existingIdx];
      const mergedCandidates = collectPosterCandidates({
        anilist: [
          ...(prev.source === 'anivault' && prev.al_id ? [prev.poster] : []),
          ...(card.source === 'anivault' && card.al_id ? [card.poster] : []),
        ],
        mal: [
          ...(prev.source === 'anivault-mal' ? [prev.poster] : []),
          ...(card.source === 'anivault-mal' ? [card.poster] : []),
        ],
        primary: [
          prev.poster,
          card.poster,
          ...(Array.isArray(prev.posterCandidates) ? prev.posterCandidates : []),
          ...(Array.isArray(card.posterCandidates) ? card.posterCandidates : []),
        ],
      });
      const bestPoster = mergedCandidates[0] || '';
      merged[existingIdx] = {
        ...prev,
        al_id: prev.al_id || card.al_id,
        anilistId: prev.anilistId || card.anilistId,
        mal_id: prev.mal_id || card.mal_id,
        malId: prev.malId || card.malId,
        englishTitle: prev.englishTitle || card.englishTitle,
        romajiTitle: prev.romajiTitle || card.romajiTitle,
        japaneseTitle: prev.japaneseTitle || card.japaneseTitle,
        poster: bestPoster,
        banner: isValidPosterUrl(prev.banner) ? prev.banner : (isValidPosterUrl(card.banner) ? card.banner : bestPoster),
        posterCandidates: mergedCandidates,
        description: prev.description || card.description,
        genres: prev.genres?.length ? prev.genres : (card.genres || []),
        rating: prev.rating || card.rating,
        episodes: prev.episodes || card.episodes,
        status: prev.status || card.status,
        format: prev.format || card.format,
        type: prev.type || card.type,
        year: prev.year || card.year,
        season_year: prev.season_year || card.season_year,
        released: prev.released || card.released,
        subAvailable: prev.subAvailable ?? card.subAvailable,
        dubAvailable: prev.dubAvailable ?? card.dubAvailable,
        hindiAvailable: prev.hindiAvailable ?? card.hindiAvailable,
      };
      return;
    }

    const idx = merged.length;
    merged.push(card);
    if (al) byAl.set(Number(al), idx);
    if (mal) byMal.set(Number(mal), idx);
    if (tKey) byTitleKey.set(tKey, idx);
  };

  rwCards.forEach(upsertCard);
  malCards.forEach(upsertCard);
  renimeItems.forEach(upsertCard);

  // Enrich any items still missing a valid poster using canonical MAL ID via API 1
  await enrichMissingPostersFromMal(merged);

  const total = Math.max(Number(rawPageInfo.total) || 0, merged.length);
  const lastPage = Math.max(
    safePage,
    Number(rawPageInfo.lastPage) || 1,
    Math.ceil(total / safeLimit) || 1
  );
  const hasNextPage = Boolean(rawPageInfo.hasNextPage) || safePage < lastPage;

  const payload = {
    items: merged,
    pageInfo: {
      total,
      currentPage: Number(rawPageInfo.currentPage) || safePage,
      lastPage: hasNextPage ? Math.max(lastPage, safePage + 1) : lastPage,
      hasNextPage,
      perPage: safeLimit,
    },
  };
  if (merged.length > 0) setCache(cacheKey, payload, 180);
  return payload;
}

export async function aniVaultSearch(q: string, limit: number = 20, page: number = 1) {
  const res = await aniVaultSearchPaged(q, limit, page);
  return res.items;
}

function extractAniListIdFromImageUrl(url?: string | null): number | null {
  if (!url) return null;
  const m = String(url).match(/\/(?:bx|banner\/)(\d+)(?:-|\/|\.)/i);
  if (m && m[1]) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

async function getSeasonMediaPool(): Promise<{
  season: string | null;
  seasonYear: number | null;
  media: any[];
  banners: Record<string, string>;
}> {
  const cached = getCache<any>('api1_season_pool_v1');
  if (cached) return cached;

  const [seasonRes, bannersRes] = await Promise.all([
    aniVaultFetchJson<any>('/api/anilist/season', { ttlSec: 600, timeoutMs: 8000 }),
    aniVaultFetchJson<any>('/api/anilist/top-banners?limit=200', { ttlSec: 1800, timeoutMs: 6000 }),
  ]);

  const banners: Record<string, string> = bannersRes.ok && bannersRes.data?.data ? bannersRes.data.data : {};
  const media: any[] = seasonRes.ok && Array.isArray(seasonRes.data?.media) ? seasonRes.data.media : [];
  const pool = {
    season: seasonRes.data?.season || null,
    seasonYear: seasonRes.data?.seasonYear || null,
    media,
    banners,
  };
  if (media.length > 0) setCache('api1_season_pool_v1', pool, 600);
  return pool;
}

export async function aniVaultGetCatalogue() {
  const { season, seasonYear, media, banners } = await getSeasonMediaPool();

  const seasonalItems = media
    .map((m: any) => {
      const malId = m.idMal ? Number(m.idMal) : undefined;
      const extractedAlId =
        m.id ||
        extractAniListIdFromImageUrl(m.coverImage?.extraLarge || m.coverImage?.large) ||
        extractAniListIdFromImageUrl(m.bannerImage) ||
        undefined;
      const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
      const banner = (malId && banners[String(malId)]) || m.bannerImage || poster;
      const title = m.title?.english || m.title?.romaji || 'Untitled Anime';
      const yearVal = m.seasonYear || m.startDate?.year || seasonYear || undefined;
      return {
        id: String(extractedAlId || malId || ''),
        al_id: extractedAlId,
        anilistId: extractedAlId,
        mal_id: malId,
        malId: malId,
        title,
        englishTitle: m.title?.english || undefined,
        romajiTitle: m.title?.romaji || undefined,
        japaneseTitle: m.title?.native || undefined,
        description: sanitizeSynopsisText(m.description || ''),
        poster,
        banner,
        genres: Array.isArray(m.genres) ? m.genres : [],
        episodes: m.episodes || undefined,
        rating: m.averageScore ? (Number(m.averageScore) / 10).toFixed(1) : undefined,
        format: m.format || 'TV',
        type: m.format === 'MOVIE' ? 'Movie' : (m.format || 'TV'),
        status: m.status || 'RELEASING',
        season: (m.season || season) && yearVal ? `${m.season || season} ${yearVal}` : undefined,
        year: yearVal,
        season_year: yearVal,
        released: yearVal ? String(yearVal) : '',
        source: 'anivault',
      };
    })
    .filter((item: any) => Boolean(item.id));

  return {
    season,
    seasonYear,
    seasonal: seasonalItems,
    banners,
  };
}

// ==========================================
// APPROVED 3-API BACKED CATALOGUES (API 1 + API 2 + API 3)
// ==========================================

function mapRenimeCatalogItemToCard(item: any, provider: string, extra?: { isMovie?: boolean; hindiAvailable?: boolean; dubAvailable?: boolean }) {
  if (!item) return null;
  const title = sanitizeTitleText(item.title || item.name || '');
  if (!title || isPlaceholderTitleHint(title)) return null;
  const alId = item.anilistId && /^\d+$/.test(String(item.anilistId)) ? Number(item.anilistId) : undefined;
  const malId = item.malId && /^\d+$/.test(String(item.malId)) ? Number(item.malId) : undefined;
  const rawId = String(alId || malId || item.id || '').trim();
  if (!rawId) return null;
  const posterCandidates = collectPosterCandidates({
    anilist: [item.coverImage?.extraLarge, item.coverImage?.large],
    primary: [item.poster, item.image],
    provider: [item.thumbnail, item.img],
  });
  const poster = posterCandidates[0] || '';
  const fmt = extra?.isMovie || /movie|film/i.test(String(item.format || item.type || '')) ? 'MOVIE' : (item.format || 'TV');
  return {
    id: rawId,
    al_id: alId,
    anilistId: alId,
    mal_id: malId,
    malId,
    title,
    poster,
    banner: poster,
    posterCandidates,
    description: sanitizeSynopsisText(item.description || ''),
    genres: Array.isArray(item.genres) ? item.genres : [],
    rating: item.rating ? String(item.rating) : undefined,
    episodes: item.episodes || undefined,
    format: fmt,
    type: fmt === 'MOVIE' ? 'Movie' : fmt,
    status: item.status || undefined,
    subAvailable: undefined,
    dubAvailable: extra?.dubAvailable ?? (provider === 'animesalt' || provider === 'watchanimeworld' ? true : undefined),
    hindiAvailable: extra?.hindiAvailable ?? (provider === 'animesalt' || provider === 'watchanimeworld' ? true : undefined),
    source: 'renime',
    providerId: `renime:${provider}:${item.id || rawId}`,
  };
}

export async function aniVaultGetTrending(page: number = 1, perPage: number = 50) {
  const safePage = Math.max(1, page);
  const safePer = Math.min(50, Math.max(1, perPage));
  const home = await aniVaultGetHome();
  const pool = home?.trending || [];
  return pool.slice((safePage - 1) * safePer, safePage * safePer);
}

export async function aniVaultGetPopular(page: number = 1, perPage: number = 50) {
  const safePage = Math.max(1, page);
  const safePer = Math.min(50, Math.max(1, perPage));
  const home = await aniVaultGetHome();
  const pool = home?.mostPopular || [];
  return pool.slice((safePage - 1) * safePer, safePage * safePer);
}

export async function aniVaultGetRecent(page: number = 1, perPage: number = 50) {
  const safePage = Math.max(1, page);
  const safePer = Math.min(50, Math.max(1, perPage));
  const home = await aniVaultGetHome();
  const pool = home?.latestEpisode || [];
  return pool.slice((safePage - 1) * safePer, safePage * safePer);
}

export async function aniVaultGetSeasonal(season?: string, year?: number, page: number = 1, perPage: number = 50) {
  const safePage = Math.max(1, page);
  const safePer = Math.min(50, Math.max(1, perPage));
  const cat = await aniVaultGetCatalogue();
  let items = cat.seasonal || [];
  if (season) {
    const reqS = season.toUpperCase();
    const filtered = items.filter((it: any) => String(it.season || '').toUpperCase().includes(reqS));
    if (filtered.length > 0) items = filtered;
  }
  if (year) {
    const filtered = items.filter((it: any) => Number(it.year) === Number(year));
    if (filtered.length > 0) items = filtered;
  }
  return items.slice((safePage - 1) * safePer, safePage * safePer);
}

export async function aniVaultGetGenre(genre: string, page: number = 1, perPage: number = 50) {
  const clean = genre.trim();
  const safePage = Math.max(1, page);
  const safePer = Math.min(50, Math.max(1, perPage));
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const isFormatMovie = /^movies?$/i.test(clean);
  const isLangFilter = /^(?:hindi|english|sub|dub|japanese)$/i.test(clean);

  const [cat, renRes, searchExtra] = await Promise.all([
    aniVaultGetCatalogue().catch(() => ({ seasonal: [] as any[] })),
    isFormatMovie
      ? renimeGetCategory('movies', '', safePage, 'animesalt').catch(() => null)
      : isLangFilter
      ? renimeGetCategory('language', slug, safePage, 'animesalt').catch(() => null)
      : renimeGetCategory('genre', slug, safePage, 'animesalt').catch(() => null),
    safePage === 1 && !isFormatMovie && !isLangFilter
      ? aniVaultSearch(clean, 15, 1).catch(() => [])
      : Promise.resolve([]),
  ]);

  const seasonalMatches = (cat.seasonal || []).filter((it: any) => {
    if (isFormatMovie) return String(it.format || '').toUpperCase() === 'MOVIE';
    if (isLangFilter) return true;
    const gs = Array.isArray(it.genres) ? it.genres.map((g: any) => String(g).toLowerCase()) : [];
    return gs.some((g: string) => g.includes(clean.toLowerCase()));
  });

  const renItemsRaw: any[] = renRes?.ok ? (renRes.data?.data?.items || renRes.data?.items || []) : [];
  const renCards = renItemsRaw
    .map((it: any) =>
      mapRenimeCatalogItemToCard(it, 'animesalt', {
        isMovie: isFormatMovie,
        hindiAvailable: slug === 'hindi',
        dubAvailable: slug !== 'sub' && slug !== 'japanese',
      })
    )
    .filter(Boolean);

  const searchMatches = (Array.isArray(searchExtra) ? searchExtra : []).filter((it: any) => {
    const gs = Array.isArray(it.genres) ? it.genres.map((g: any) => String(g).toLowerCase()) : [];
    return gs.length === 0 || gs.some((g: string) => g.includes(clean.toLowerCase()));
  });

  const combined: any[] = [];
  const seen = new Set<string>();
  const push = (it: any) => {
    if (!it) return;
    const k = normalizeHomeMatchTitle(it.title) || String(it.id);
    if (!seen.has(k)) {
      seen.add(k);
      combined.push(it);
    }
  };
  if (safePage === 1) {
    seasonalMatches.forEach(push);
    renCards.forEach(push);
    searchMatches.forEach(push);
  } else {
    renCards.forEach(push);
  }
  return combined.slice(0, safePer);
}

export interface DirectoryQueryParams {
  page?: number;
  perPage?: number;
  q?: string;
  genre?: string;
  type?: string;
  status?: string;
  season?: string;
  year?: number;
  sort?: string;
}

export async function aniVaultGetDirectory(params: DirectoryQueryParams = {}) {
  const page = Math.max(1, Number(params.page) || 1);
  const perPage = Math.min(50, Math.max(1, Number(params.perPage) || 50));
  const cleanQ = (params.q || '').trim();
  const cleanGenre = (params.genre || '').trim();
  const cleanType = (params.type || '').trim().toUpperCase();
  const cleanStatus = (params.status || '').trim().toUpperCase();
  const cleanSeason = (params.season || '').trim().toUpperCase();
  const cleanYear = params.year && Number.isFinite(Number(params.year)) ? Number(params.year) : undefined;
  const cleanSort = (params.sort || '').trim().toLowerCase();

  if (cleanQ) {
    const searchRes = await aniVaultSearchPaged(cleanQ, perPage, page);
    let filtered = searchRes.items;
    if (cleanType === 'MOVIE' || cleanType === 'MOVIES') {
      filtered = filtered.filter((x: any) => String(x.format || x.type || '').toUpperCase() === 'MOVIE');
    } else if (cleanType === 'TV' || cleanType === 'SERIES') {
      filtered = filtered.filter((x: any) => {
        const fmt = String(x.format || x.type || '').toUpperCase();
        return fmt === 'TV' || fmt === 'SERIES' || !fmt;
      });
    } else if (['TV_SHORT', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'].includes(cleanType)) {
      filtered = filtered.filter((x: any) => String(x.format || x.type || '').toUpperCase() === cleanType);
    }
    if (cleanGenre && !/^all$/i.test(cleanGenre)) {
      const gLow = cleanGenre.toLowerCase();
      filtered = filtered.filter((x: any) =>
        !Array.isArray(x.genres) || x.genres.length === 0 || x.genres.some((g: any) => String(g).toLowerCase().includes(gLow))
      );
    }
    return {
      items: filtered,
      pageInfo: searchRes.pageInfo,
    };
  }

  const cacheKey = `av_dir_v4:${page}:${perPage}:${cleanGenre.toLowerCase()}:${cleanType}:${cleanStatus}:${cleanSeason}:${cleanYear || ''}:${cleanSort}`;
  const cachedDir = getCache<{
    items: any[];
    pageInfo: { total: number; currentPage: number; lastPage: number; hasNextPage: boolean; perPage: number };
  }>(cacheKey);
  if (cachedDir) return cachedDir;

  // Format-specific discovery using ONLY approved AnOvA APIs (API 1 AniVault + API 4 Zanix)
  if (['OVA', 'ONA', 'SPECIAL', 'TV_SHORT', 'MUSIC'].includes(cleanType)) {
    const formatSeedMap: Record<string, string[]> = {
      OVA: ['hellsing ultimate', 'flcl', 'ova', 'noragami ova'],
      ONA: ['cyberpunk edgerunners', 'devilman crybaby', 'ona', 'pluto'],
      SPECIAL: ['attack on titan final chapters', 'hellsing the dawn', 'special', 'violet evergarden'],
      TV_SHORT: ['saiki k', 'tsuredure children', 'hetalia', 'short'],
      MUSIC: ['shelter', 'idol', 'interstella', 'music'],
    };
    const seeds = formatSeedMap[cleanType] || [cleanType.toLowerCase()];

    try {
      const [avBatches, zxBatches] = await Promise.all([
        Promise.all(seeds.map((q) => aniVaultSearchPaged(q, 15, 1).catch(() => ({ items: [] as any[] })))),
        Promise.all(seeds.slice(0, 3).map((q) => zanixSearch(q, 1).catch(() => ({ ok: false, results: [] as any[] })))),
      ]);

      const merged = new Map<string, any>();
      const pushCandidate = (item: any) => {
        if (!item || !item.title) return;
        const normFmt = normalizeAnimeFormat(item.format || item.type);
        if (normFmt !== cleanType) return;
        const alId = Number(item.anilistId || item.al_id || 0) || 0;
        const malId = Number(item.malId || item.mal_id || 0) || 0;
        const titleKey = normalizeHomeMatchTitle(item.title);
        const dedupeKey = alId > 0 ? `al:${alId}` : malId > 0 ? `mal:${malId}` : `t:${titleKey}`;
        if (!dedupeKey) return;
        const existing = merged.get(dedupeKey);
        if (!existing) {
          merged.set(dedupeKey, { ...item, format: cleanType, type: cleanType });
        } else {
          // Merge Zanix ID / poster / dub flags onto canonical AniVault card without duplicating
          merged.set(dedupeKey, {
            ...existing,
            poster: existing.poster || item.poster,
            image: existing.image || item.image || item.poster,
            banner: existing.banner || item.banner || existing.poster || item.poster,
            zanixId: existing.zanixId || item.zanixId,
            zanixSlug: existing.zanixSlug || item.zanixSlug,
            subAvailable: Boolean(existing.subAvailable || item.subAvailable),
            dubAvailable: Boolean(existing.dubAvailable || item.dubAvailable),
            episodes: existing.episodes || item.episodes,
          });
        }
      };

      for (const batch of avBatches) {
        for (const it of batch.items || []) pushCandidate(it);
      }

      for (const zBatch of zxBatches) {
        for (const z of zBatch.results || []) {
          const zAl = z.anilistId && z.anilistId > 0 ? Number(z.anilistId) : undefined;
          const zMal = z.malId && z.malId > 0 ? Number(z.malId) : undefined;
          pushCandidate({
            id: zAl ? String(zAl) : `zanix-${z.id}`,
            anilistId: zAl,
            al_id: zAl,
            malId: zMal,
            mal_id: zMal,
            title: z.title,
            japaneseTitle: z.japaneseTitle,
            poster: z.poster || '',
            image: z.poster || '',
            banner: z.poster || '',
            type: z.format || cleanType,
            format: z.format || cleanType,
            episodes: z.totalEpisodes || z.subCount || z.dubCount || undefined,
            year: z.year || undefined,
            rating: z.rating || undefined,
            subAvailable: Boolean(z.subAvailable ?? (z.subCount && z.subCount > 0)),
            dubAvailable: Boolean(z.dubAvailable ?? (z.dubCount && z.dubCount > 0)),
            provider: 'zanix',
            zanixId: z.id,
            zanixSlug: z.slug,
          });
        }
      }

      let mappedFormatItems = Array.from(merged.values());
      if (cleanGenre && !/^all$/i.test(cleanGenre)) {
        const gLow = cleanGenre.toLowerCase();
        mappedFormatItems = mappedFormatItems.filter(
          (x) => !Array.isArray(x.genres) || x.genres.length === 0 || x.genres.some((g: any) => String(g).toLowerCase().includes(gLow))
        );
      }
      if (cleanYear) {
        mappedFormatItems = mappedFormatItems.filter((x) => !x.year || Number(x.year) === cleanYear);
      }
      if (cleanSort === 'title' || cleanSort === 'az') {
        mappedFormatItems.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
      } else if (cleanSort === 'score' || cleanSort === 'top_rated' || cleanSort === 'rating') {
        mappedFormatItems.sort((a, b) => Number(b.rating || b.score || 0) - Number(a.rating || a.score || 0));
      }

      if (mappedFormatItems.length > 0) {
        const start = (page - 1) * perPage;
        const sliced = mappedFormatItems.slice(start, start + perPage);
        const total = mappedFormatItems.length;
        const lastPage = Math.max(1, Math.ceil(total / perPage));
        const formatResult = {
          items: sliced,
          pageInfo: {
            total,
            currentPage: page,
            lastPage,
            hasNextPage: page < lastPage,
            perPage,
          },
        };
        setCache(cacheKey, formatResult, 600);
        return formatResult;
      }
    } catch {
      // Fall through cleanly if upstream search is momentarily unavailable
    }
  }

  let pool: any[] = [];
  if (cleanType === 'MOVIE' || cleanType === 'MOVIES' || /^movies?$/i.test(cleanGenre)) {
    pool = await aniVaultGetGenre('movie', page, perPage);
  } else if (cleanGenre && !/^all$/i.test(cleanGenre)) {
    pool = await aniVaultGetGenre(cleanGenre, page, perPage);
  } else {
    const home = await aniVaultGetHome();
    const seen = new Set<string>();
    const addUnique = (arr?: any[]) => {
      for (const it of arr || []) {
        const k = String(it?.id || '') + '::' + normalizeHomeMatchTitle(it?.title);
        if (!seen.has(k)) {
          seen.add(k);
          pool.push(it);
        }
      }
    };
    addUnique(home.trending);
    addUnique(home.mostPopular);
    addUnique(home.latestEpisode);
    addUnique(home.newAdded);
    addUnique(home.completedAnimes);
    addUnique(home.movies);

    if (page > 1 && pool.length < page * perPage) {
      const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
      const letter = letters[(page - 2) % letters.length];
      const letterRes = await renimeGetCategory('letter', letter, 1, 'animesalt').catch(() => null);
      const lItems = letterRes?.ok ? (letterRes.data?.data?.items || letterRes.data?.items || []) : [];
      addUnique(lItems.map((it: any) => mapRenimeCatalogItemToCard(it, 'animesalt')).filter(Boolean));
    }
  }

  if (cleanType === 'MOVIE' || cleanType === 'MOVIES') {
    pool = pool.filter((x: any) => String(x.format || x.type || '').toUpperCase() === 'MOVIE');
  } else if (cleanType === 'TV' || cleanType === 'SERIES') {
    pool = pool.filter((x: any) => {
      const fmt = String(x.format || x.type || 'TV').toUpperCase();
      return fmt === 'TV' || fmt === 'SERIES';
    });
  } else if (['TV_SHORT', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'].includes(cleanType)) {
    pool = pool.filter((x: any) => String(x.format || x.type || '').toUpperCase() === cleanType);
  }

  if (cleanStatus === 'RELEASING' || cleanStatus === 'ONGOING' || cleanStatus === 'AIRING') {
    pool = pool.filter((x: any) => /releas|airing|ongoing/i.test(String(x.status || '')));
  } else if (cleanStatus === 'FINISHED' || cleanStatus === 'COMPLETED') {
    pool = pool.filter((x: any) => /finish|complet/i.test(String(x.status || '')));
  }

  if (cleanSeason) {
    const filtered = pool.filter((x: any) => String(x.season || '').toUpperCase().includes(cleanSeason));
    if (filtered.length > 0) pool = filtered;
  }
  if (cleanYear) {
    const filtered = pool.filter((x: any) => Number(x.year || x.season_year) === cleanYear);
    if (filtered.length > 0) pool = filtered;
  }

  if (cleanSort === 'score' || cleanSort === 'top_rated' || cleanSort === 'rating') {
    pool = [...pool].sort((a, b) => (parseFloat(b.rating || 0) || 0) - (parseFloat(a.rating || 0) || 0));
  } else if (cleanSort === 'title' || cleanSort === 'az') {
    pool = [...pool].sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  } else if (cleanSort === 'latest' || cleanSort === 'newest' || cleanSort === 'recent') {
    pool = [...pool].sort((a, b) => (Number(b.year || 0) || 0) - (Number(a.year || 0) || 0));
  }

  const total = Math.max(pool.length, page * perPage);
  const items =
    cleanGenre || cleanType === 'MOVIE'
      ? pool.slice(0, perPage)
      : pool.slice((page - 1) * perPage, page * perPage);
  const lastPage = Math.max(page, Math.ceil(pool.length / perPage) || 1);
  const hasNextPage = pool.length >= perPage;

  const result = {
    items,
    pageInfo: {
      total,
      currentPage: page,
      lastPage: hasNextPage ? Math.max(lastPage, page + 1) : lastPage,
      hasNextPage,
      perPage,
    },
  };
  if (items.length > 0) setCache(cacheKey, result, 300);
  return result;
}

export async function aniVaultGetBulkCatalogue(pages: number = 5) {
  const safePages = Math.min(8, Math.max(1, pages));
  const cacheKey = `av_bulk_catalogue_v2:${safePages}`;
  const cached = getCache<any[]>(cacheKey);
  if (cached) return cached;

  const pageNumbers = Array.from({ length: safePages }, (_, idx) => idx + 1);
  const results = await Promise.all([
    ...pageNumbers.map((p) => aniVaultGetDirectory({ page: p, perPage: 50, sort: 'popular' })),
    aniVaultGetDirectory({ page: 1, perPage: 50, type: 'MOVIE', sort: 'popular' }),
  ]);

  const seenIds = new Set<string>();
  const combined: any[] = [];
  for (const res of results) {
    for (const item of res?.items || []) {
      const id = String(item?.id || '');
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        combined.push(item);
      }
    }
  }

  if (combined.length > 0) {
    setCache(cacheKey, combined, 1800);
  }
  return combined;
}

export async function aniVaultGetGenres(): Promise<string[]> {
  const baseGenres = [
    'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy',
    'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological',
    'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
  ];
  try {
    const { media } = await getSeasonMediaPool();
    const discovered = new Set<string>(baseGenres);
    for (const m of media) {
      if (Array.isArray(m?.genres)) {
        for (const g of m.genres) {
          if (typeof g === 'string' && g.trim() && g !== 'Hentai') {
            discovered.add(g.trim());
          }
        }
      }
    }
    return Array.from(discovered).sort();
  } catch {
    return baseGenres;
  }
}

function normalizeHomeMatchTitle(title?: string | null): string {
  return String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/\(.*?\)/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .trim();
}

export async function aniVaultGetHome() {
  const cached = getCache<any>('anivault_home_payload_v5');
  if (cached) return cached;

  const renimeFetchWithTimeout = async (provider: string) => {
    try {
      return await Promise.race([
        renimeGetHome(provider),
        new Promise<{ ok: false; data: null }>((resolve) =>
          setTimeout(() => resolve({ ok: false, data: null }), 6000)
        ),
      ]);
    } catch {
      return { ok: false, data: null };
    }
  };

  const [seasonPool, saltHome, wawHome, movieCatRes] = await Promise.all([
    getSeasonMediaPool(),
    renimeFetchWithTimeout('animesalt'),
    renimeFetchWithTimeout('watchanimeworld'),
    renimeGetCategory('movies', '', 1, 'animesalt').catch(() => null),
  ]);

  const dubTitleSet = new Set<string>();
  const collectRenimeTitles = (payload: any) => {
    const d = payload?.data?.data ?? payload?.data;
    if (!d || typeof d !== 'object') return;
    for (const key of ['newestDrops', 'newAnimeArrivals', 'mostWatchedShows', 'animeMovies', 'mostWatchedFilms']) {
      const list = (d as any)[key];
      if (Array.isArray(list)) {
        for (const item of list) {
          const norm = normalizeHomeMatchTitle(item?.title);
          if (norm.length >= 2) dubTitleSet.add(norm);
        }
      }
    }
  };
  collectRenimeTitles(saltHome);
  collectRenimeTitles(wawHome);

  const isJunkShortOrPv = (m: any): boolean => {
    if (!m) return true;
    const dur = Number(m.duration || 0);
    if (dur > 0 && dur <= 10) return true;
    const title = String(m.title?.english || m.title?.romaji || m.title || '').toLowerCase();
    if (/\b(?:pv|pilot\s+film|holo\s+no\s+graffiti|animation\s+pv)\b/i.test(title)) return true;
    return false;
  };

  const applyDubTag = (card: any) => {
    if (!card) return null;
    const normTitle = normalizeHomeMatchTitle(card.title);
    const normRomaji = normalizeHomeMatchTitle(card.romajiTitle);
    const matchedDub =
      (normTitle && dubTitleSet.has(normTitle)) ||
      (normRomaji && dubTitleSet.has(normRomaji));
    const malIdStr = card.malId ? String(card.malId) : card.mal_id ? String(card.mal_id) : '';
    const topBanner = malIdStr ? seasonPool.banners[malIdStr] : undefined;
    const enrichedCard = topBanner && !isValidPosterUrl(card.banner) ? { ...card, banner: topBanner } : (topBanner ? { ...card, banner: topBanner } : card);
    if (matchedDub) {
      return {
        ...enrichedCard,
        dubAvailable: true,
        hindiAvailable: true,
        language: enrichedCard.language || 'Multi-Audio',
      };
    }
    return enrichedCard;
  };

  const seasonalCards = (seasonPool.media || [])
    .filter((m) => !isJunkShortOrPv(m))
    .map(mapAniListMediaToCard)
    .map(applyDubTag)
    .filter(Boolean);

  const saltData = saltHome?.data?.data ?? saltHome?.data ?? {};
  const wawData = wawHome?.data?.data ?? wawHome?.data ?? {};
  const mapRenimeSection = (arr: any[], prov: string, isMovie = false) =>
    (Array.isArray(arr) ? arr : [])
      .map((it) => mapRenimeCatalogItemToCard(it, prov, { isMovie, hindiAvailable: true, dubAvailable: true }))
      .filter(Boolean);

  const renNewest = [
    ...mapRenimeSection(saltData.newestDrops, 'animesalt'),
    ...mapRenimeSection(wawData.newestDrops, 'watchanimeworld'),
  ];
  const renArrivals = [
    ...mapRenimeSection(saltData.newAnimeArrivals, 'animesalt'),
    ...mapRenimeSection(wawData.newAnimeArrivals, 'watchanimeworld'),
  ];
  const renMostWatched = [
    ...mapRenimeSection(saltData.mostWatchedShows, 'animesalt'),
    ...mapRenimeSection(wawData.mostWatchedShows, 'watchanimeworld'),
  ];
  const renMovies = [
    ...mapRenimeSection(saltData.animeMovies, 'animesalt', true),
    ...mapRenimeSection(saltData.mostWatchedFilms, 'animesalt', true),
    ...mapRenimeSection(wawData.animeMovies, 'watchanimeworld', true),
    ...mapRenimeSection(movieCatRes?.data?.data?.items || movieCatRes?.data?.items, 'animesalt', true),
  ];

  const byScoreDesc = [...seasonalCards].sort((a, b) => (parseFloat(b.rating || 0) || 0) - (parseFloat(a.rating || 0) || 0));
  const mergeCards = (primary: any[], secondary: any[], maxLen = 25) => {
    const out: any[] = [];
    const seen = new Set<string>();
    for (const item of [...primary, ...secondary]) {
      if (!item) continue;
      const k = normalizeHomeMatchTitle(item.title) || String(item.id);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(item);
        if (out.length >= maxLen) break;
      }
    }
    return out;
  };

  const trending = mergeCards(byScoreDesc, renMostWatched, 25);
  const mostPopular = mergeCards(renMostWatched, byScoreDesc, 25);
  const topAiringAll = mergeCards(
    seasonalCards.filter((c) => /releas|airing|ongoing/i.test(String(c.status || ''))),
    renNewest,
    25
  );
  const latestEpisode = mergeCards(renNewest, topAiringAll, 25);
  const latestIds = new Set(latestEpisode.map((x: any) => String(x.id)));
  const newAdded = mergeCards(
    renArrivals,
    seasonalCards.filter((x: any) => !latestIds.has(String(x.id))),
    25
  );
  const completedAnimes = mergeCards(
    seasonalCards.filter((c) => /finish|complet/i.test(String(c.status || ''))),
    mostPopular,
    25
  );
  const mostFavoriteAnimes = byScoreDesc.slice(0, 25);
  const topUpcomingAnimes = seasonalCards.filter((c) => /not_yet|upcoming/i.test(String(c.status || ''))).slice(0, 25);
  const movies = mergeCards(
    seasonalCards.filter((c) => String(c.format || '').toUpperCase() === 'MOVIE'),
    renMovies,
    25
  );
  const topAiringDub = mergeCards(
    topAiringAll.filter((x: any) => x.dubAvailable === true),
    renNewest,
    25
  );

  const payload = {
    spotlight: trending.slice(0, 8),
    trending,
    mostPopular,
    newAdded,
    latestEpisode,
    completedAnimes,
    mostFavoriteAnimes,
    topUpcomingAnimes,
    movies,
    topAiring: { all: topAiringAll, dub: topAiringDub },
  };
  if (trending.length > 0 || latestEpisode.length > 0) {
    setCache('anivault_home_payload_v5', payload, 600);
  }
  return payload;
}

export async function aniVaultGetSchedule() {
  const [seasonPool, saltHome] = await Promise.all([
    getSeasonMediaPool(),
    renimeGetHome('animesalt').catch(() => null),
  ]);
  const releasing = (seasonPool.media || [])
    .filter((m) => m?.status === 'RELEASING' && !m.isAdult)
    .map((m) => ({
      id: String(m.id || m.idMal || ''),
      al_id: m.id,
      mal_id: m.idMal,
      title: m.title?.english || m.title?.romaji || 'Anime',
      poster: m.coverImage?.extraLarge || m.coverImage?.large || '',
      episode: m.nextAiringEpisode?.episode || undefined,
      airingAt: m.nextAiringEpisode?.airingAt || undefined,
      time: m.nextAiringEpisode?.airingAt ? new Date(m.nextAiringEpisode.airingAt * 1000).toISOString() : undefined,
      source: 'anivault',
    }));
  if (releasing.length > 0) return releasing;

  const saltDrops = saltHome?.data?.data?.newestDrops || saltHome?.data?.newestDrops || [];
  return (Array.isArray(saltDrops) ? saltDrops : []).map((it: any) => ({
    id: String(it.anilistId || it.malId || it.id || ''),
    al_id: it.anilistId,
    mal_id: it.malId,
    title: sanitizeTitleText(it.title || 'Anime'),
    poster: it.poster || it.image || '',
    episode: it.episode || undefined,
    source: 'renime',
  }));
}

export async function aniVaultGetAnimeSeasons(
  rawId: string,
  titleHint?: string,
  explicitIds?: { anilistId?: number; malId?: number; format?: string }
) {
  const safeTitleHint = isPlaceholderTitleHint(titleHint) ? undefined : titleHint?.trim();
  const resolved = await resolveAnimeIdentifiers({
    id: rawId,
    title: safeTitleHint,
    anilistId: explicitIds?.anilistId,
    malId: explicitIds?.malId,
    format: explicitIds?.format,
  });
  const baseTitle = resolved?.title || resolved?.romajiTitle || safeTitleHint;
  if (!baseTitle) return [];

  // Derive franchise stem (strip trailing Season/Part/Numbers) and discover related entries from API 1 + API 2
  const stem = baseTitle
    .replace(/\b(?:season\s*\d+|part\s*\d+|\d+(?:st|nd|rd|th)\s+season|final\s+season|the\s+movie)\b.*$/i, '')
    .replace(/[:\-–]+\s*$/, '')
    .trim();
  const queryTerm = stem.length >= 3 ? stem : baseTitle;

  const [searchRes, mapRes] = await Promise.all([
    aniVaultSearch(queryTerm, 15, 1).catch(() => []),
    resolved?.anilistId ? fetchAnivexaMapData(resolved.anilistId) : Promise.resolve(null),
  ]);

  const stemNorm = normalizeHomeMatchTitle(queryTerm);
  const directRelations: any[] = Array.isArray(mapRes?.relations) ? mapRes.relations : [];
  const searchCandidates = (Array.isArray(searchRes) ? searchRes : []).filter((item: any) => {
    const normCand = normalizeHomeMatchTitle(item?.title || item?.romajiTitle);
    const sameId =
      (resolved?.anilistId && Number(item.anilistId || item.al_id) === resolved.anilistId) ||
      (resolved?.malId && Number(item.malId || item.mal_id) === resolved.malId);
    if (sameId) return false;
    return Boolean(stemNorm && normCand && (normCand.startsWith(stemNorm) || normCand.includes(stemNorm)));
  });

  const combined: any[] = [...directRelations, ...searchCandidates];
  const seen = new Set<string>();
  return combined
    .filter((item) => {
      const k = String(item.al_id || item.anilistId || item.mal_id || item.malId || item.id || '');
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((item) => ({
      id: String(item.anilistId || item.al_id || item.malId || item.mal_id || item.id),
      al_id: item.anilistId || item.al_id || undefined,
      anilistId: item.anilistId || item.al_id || undefined,
      mal_id: item.malId || item.mal_id || undefined,
      malId: item.malId || item.mal_id || undefined,
      title: item.title || 'Related Entry',
      poster: item.poster || '',
      banner: item.banner || item.poster || '',
      type: item.type || (item.format === 'MOVIE' ? 'Movie' : 'TV'),
      format: item.format || 'TV',
      episodes: item.episodes || undefined,
      season_year: item.season_year || item.year || undefined,
      year: item.year || item.season_year || undefined,
      rating: item.rating || undefined,
      relation: item.relation || (String(item.format || '').toUpperCase() === 'MOVIE' ? 'SIDE_STORY' : 'SEQUEL'),
      relationType: item.relationType || (String(item.format || '').toUpperCase() === 'MOVIE' ? 'SIDE_STORY' : 'SEQUEL'),
      source: 'anivault',
    }));
}

export async function aniVaultGetAnimeDetails(
  rawId: string,
  titleHint?: string,
  explicitIds?: { anilistId?: number; malId?: number; format?: string }
) {
  const safeTitleHint = isPlaceholderTitleHint(titleHint) ? undefined : titleHint?.trim();
  const resolved = await resolveAnimeIdentifiers({
    id: rawId,
    title: safeTitleHint,
    anilistId: explicitIds?.anilistId,
    malId: explicitIds?.malId,
    format: explicitIds?.format,
  });
  if (!resolved || (!resolved.malId && !resolved.anilistId)) {
    return null;
  }

  const malId = resolved.malId;
  const alId = resolved.anilistId;
  const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;

  const [infoRes, animeRes, bannersRes, recRes, alArtRes, mapRes, seasonPool, tmdbRes, kitsuRes] = await Promise.all([
    aniVaultFetchJson<any>(`/api/info?${idParam}`, { ttlSec: 900 }),
    malId ? aniVaultFetchJson<any>(`/api/anime?malId=${malId}`, { ttlSec: 900 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    aniVaultFetchJson<any>('/api/anilist/top-banners?limit=200', { ttlSec: 1800 }),
    malId ? aniVaultFetchJson<any>(`/api/mal/anime/${malId}/recommendations`, { ttlSec: 1800 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    malId ? aniVaultFetchJson<any>(`/api/anilist/anime?malId=${malId}`, { ttlSec: 900 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    alId ? fetchAnivexaMapData(alId) : Promise.resolve(null),
    getSeasonMediaPool().catch(() => ({ media: [] as any[], banners: {} as Record<string, string>, season: null, seasonYear: null })),
    resolved.title ? aniVaultFetchJson<any>(`/api/tmdb/anime?title=${encodeURIComponent(resolved.title)}`, { ttlSec: 1800, timeoutMs: 4000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    resolved.title ? aniVaultFetchJson<any>(`/api/kitsu/anime?title=${encodeURIComponent(resolved.title)}`, { ttlSec: 1800, timeoutMs: 4000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
  ]);

  const rawInfo = infoRes.ok && infoRes.data ? infoRes.data : null;
  const rawD = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
  const alArtwork: any = alArtRes.ok ? (alArtRes.data?.data || alArtRes.data) : null;
  const seasonMatch = (seasonPool.media || []).find(
    (m: any) => (alId && Number(m?.id) === alId) || (malId && Number(m?.idMal) === malId)
  ) || null;
  const tmdbData = tmdbRes.ok ? (tmdbRes.data?.data || tmdbRes.data) : null;
  const kitsuData = kitsuRes.ok ? (kitsuRes.data?.data || kitsuRes.data) : null;

  const referenceTitles = [safeTitleHint, resolved.title, resolved.romajiTitle, resolved.japaneseTitle, ...(resolved.aliases || [])].filter(
    (t): t is string => Boolean(t && !isPlaceholderTitleHint(t))
  );
  const apiTitle =
    (!isPlaceholderTitleHint(rawD?.titleEnglish) ? rawD?.titleEnglish : null) ||
    (!isPlaceholderTitleHint(rawD?.title) ? rawD?.title : null);
  const d =
    rawD &&
    (!apiTitle ||
      referenceTitles.length === 0 ||
      titlesMatchAny(apiTitle, referenceTitles, { formatA: rawD?.type, formatB: rawInfo?.format || explicitIds?.format }))
      ? rawD
      : null;

  const bannersMap: Record<string, string> = bannersRes.ok && bannersRes.data?.data ? bannersRes.data.data : {};

  const poster =
    pickBestValidPoster({
      anilist: [
        seasonMatch?.coverImage?.extraLarge,
        seasonMatch?.coverImage?.large,
        alArtwork?.coverImage?.extraLarge,
        alArtwork?.coverImage?.large,
        alArtwork?.poster,
        rawInfo?.coverImage?.extraLarge,
        rawInfo?.coverImage?.large,
      ],
      mal: [d?.poster, rawInfo?.malImage, kitsuData?.poster],
      primary: [rawInfo?.poster, rawInfo?.image, tmdbData?.poster],
    }) || '';

  const topBanner = malId ? bannersMap[String(malId)] : undefined;
  const banner =
    (isValidPosterUrl(topBanner) ? topBanner : '') ||
    (isValidPosterUrl(seasonMatch?.bannerImage) ? seasonMatch.bannerImage : '') ||
    (isValidPosterUrl(d?.cover) ? d.cover : '') ||
    (isValidPosterUrl(alArtwork?.cover) ? alArtwork.cover : '') ||
    (isValidPosterUrl(tmdbData?.backdrop) ? tmdbData.backdrop : '') ||
    (isValidPosterUrl(kitsuData?.cover) ? kitsuData.cover : '') ||
    poster;

  const displayTitle =
    (!isPlaceholderTitleHint(seasonMatch?.title?.english) ? seasonMatch.title.english : null) ||
    (!isPlaceholderTitleHint(d?.titleEnglish) ? d?.titleEnglish : null) ||
    (!isPlaceholderTitleHint(rawInfo?.title) ? rawInfo?.title : null) ||
    (!isPlaceholderTitleHint(resolved.title) ? resolved.title : null) ||
    (!isPlaceholderTitleHint(d?.title) ? d?.title : null) ||
    safeTitleHint ||
    `Anime #${rawId}`;

  const recommendations: any[] = recRes.ok && Array.isArray(recRes.data?.data)
    ? recRes.data.data.slice(0, 12).map((r: any) => ({
        id: String(r.animeId || r.malId || r.id),
        mal_id: Number(r.animeId || r.malId || r.id) || undefined,
        malId: Number(r.animeId || r.malId || r.id) || undefined,
        title: r.title,
        poster: r.image || r.poster || '',
        banner: r.image || r.poster || '',
        source: 'anivault',
      }))
    : [];

  const relations = await aniVaultGetAnimeSeasons(rawId, displayTitle, {
    anilistId: alId || undefined,
    malId: malId || undefined,
    format: rawInfo?.format || resolved.format || explicitIds?.format,
  }).catch(() => []);

  const rawDirectorList = [
    ...(typeof d?.director === 'string' ? [d.director] : []),
    ...(Array.isArray(d?.directors) ? d.directors.map((x: any) => x?.name || x) : []),
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const director = rawDirectorList.length > 0 ? Array.from(new Set(rawDirectorList)).slice(0, 2).join(', ') : undefined;

  const rawStudios = [
    ...(Array.isArray(d?.studios) ? d.studios.map((s: any) => (typeof s === 'string' ? s : s?.name)) : []),
    ...(Array.isArray(seasonMatch?.studios?.nodes) ? seasonMatch.studios.nodes.map((n: any) => n?.name) : []),
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const studios = Array.from(new Set(rawStudios));

  const cleanDesc = sanitizeSynopsisText(
    d?.synopsis ||
      (typeof seasonMatch?.description === 'string' ? seasonMatch.description : '') ||
      alArtwork?.description ||
      rawInfo?.description ||
      kitsuData?.synopsis ||
      tmdbData?.overview ||
      ''
  );

  const cleanDisplayTitle = sanitizeTitleText(displayTitle) || `Anime #${rawId}`;
  const cleanEnglishTitle =
    sanitizeTitleText(
      seasonMatch?.title?.english || d?.titleEnglish || rawInfo?.englishTitle || mapRes?.englishTitle || ''
    ) || undefined;
  const cleanRomajiTitle =
    sanitizeTitleText(
      seasonMatch?.title?.romaji || d?.title || rawInfo?.romajiTitle || resolved.romajiTitle || mapRes?.romajiTitle || ''
    ) || undefined;
  const cleanJapaneseTitle =
    sanitizeTitleText(
      seasonMatch?.title?.native || d?.titleJapanese || rawInfo?.nativeTitle || resolved.japaneseTitle || mapRes?.nativeTitle || ''
    ) || undefined;

  const alternateTitles = Array.from(
    new Set(
      [
        cleanDisplayTitle,
        cleanEnglishTitle,
        cleanRomajiTitle,
        cleanJapaneseTitle,
        safeTitleHint,
        ...(Array.isArray(resolved.aliases) ? resolved.aliases : []),
        ...(Array.isArray(rawInfo?.synonyms) ? rawInfo.synonyms : []),
        ...(Array.isArray(seasonMatch?.synonyms) ? seasonMatch.synonyms : []),
        ...(Array.isArray(mapRes?.synonyms) ? mapRes.synonyms : []),
      ]
        .map((s) => sanitizeTitleText(String(s || '')))
        .filter((t): t is string => Boolean(t && !isPlaceholderTitleHint(t)))
    )
  );

  const yearVal = seasonMatch?.seasonYear || seasonMatch?.startDate?.year || rawInfo?.seasonYear || undefined;
  const seasonLabel = seasonMatch?.season
    ? `${String(seasonMatch.season).charAt(0).toUpperCase()}${String(seasonMatch.season).slice(1).toLowerCase()}`
    : undefined;
  const formattedSeason =
    d?.premiered ||
    (seasonLabel && yearVal ? `${seasonLabel} ${yearVal}` : yearVal ? String(yearVal) : undefined);

  const authoritativeFmt =
    seasonMatch?.format || rawInfo?.format || resolved.format || d?.type || explicitIds?.format || 'TV';
  const authoritativeType = authoritativeFmt === 'MOVIE' ? 'Movie' : (authoritativeFmt || 'TV');

  upsertCanonicalIdentity({
    anilistId: alId || null,
    malId: malId || null,
    title: cleanDisplayTitle,
    englishTitle: cleanEnglishTitle || null,
    romajiTitle: cleanRomajiTitle || null,
    japaneseTitle: cleanJapaneseTitle || null,
    synonyms: alternateTitles,
    format: authoritativeFmt,
    year: yearVal || null,
    episodeCount: d?.episodes || resolved.episodeCount || rawInfo?.episodeCount || seasonMatch?.episodes || null,
    providerKey: 'anivault:details',
    providerItemId: String(alId || malId || rawId),
  });

  return {
    id: String(alId || malId || rawId),
    al_id: alId || undefined,
    anilistId: alId || undefined,
    mal_id: malId || undefined,
    malId: malId || undefined,
    title: cleanDisplayTitle,
    englishTitle: cleanEnglishTitle,
    romajiTitle: cleanRomajiTitle,
    japaneseTitle: cleanJapaneseTitle,
    alternateTitles,
    description: cleanDesc,
    poster,
    banner,
    logo: d?.logo || undefined,
    type: authoritativeType,
    format: authoritativeFmt,
    episodes: d?.episodes || resolved.episodeCount || rawInfo?.episodeCount || seasonMatch?.episodes || undefined,
    status: d?.status || seasonMatch?.status || rawInfo?.status || undefined,
    released: d?.aired || (yearVal ? String(yearVal) : undefined),
    season: formattedSeason,
    year: yearVal,
    season_year: yearVal,
    duration: d?.duration || (seasonMatch?.duration ? `${seasonMatch.duration} min` : undefined),
    rating: d?.score ? String(d.score) : (seasonMatch?.averageScore ? (Number(seasonMatch.averageScore) / 10).toFixed(1) : undefined),
    genres:
      Array.isArray(d?.genres) && d.genres.length > 0
        ? d.genres
        : Array.isArray(seasonMatch?.genres)
        ? seasonMatch.genres
        : Array.isArray(rawInfo?.genres)
        ? rawInfo.genres
        : [],
    studio: studios[0] || undefined,
    studios,
    director,
    streamingPlatforms: Array.isArray(d?.streamingPlatforms) ? d.streamingPlatforms : [],
    siteIds: resolved.siteIds,
    relations,
    watchOrder: relations,
    recommendations,
    subAvailable:
      (d?.status || seasonMatch?.status) === 'NOT_YET_RELEASED' ||
      String(authoritativeFmt).toUpperCase() === 'MUSIC'
        ? false
        : true,
    dubAvailable: undefined as boolean | undefined,
    source: 'anivault',
  };
}

export async function aniVaultGetEpisodes(
  rawId: string,
  titleHint?: string,
  explicitIds?: { anilistId?: number; malId?: number; format?: string }
) {
  const safeTitleHint = isPlaceholderTitleHint(titleHint) ? undefined : titleHint?.trim();
  const resolved = await resolveAnimeIdentifiers({
    id: rawId,
    title: safeTitleHint,
    anilistId: explicitIds?.anilistId,
    malId: explicitIds?.malId,
    format: explicitIds?.format,
  });
  if (!resolved || (!resolved.malId && !resolved.anilistId)) {
    return [];
  }

  const idParam = resolved.anilistId ? `anilistId=${resolved.anilistId}` : `malId=${resolved.malId}`;
  const malId = resolved.malId;
  const alId = resolved.anilistId;

  const [megaplayRes, malEpRes, alEpRes, avxEpRes, seasonPool, infoCountRes, malAnimeDetailRes] = await Promise.all([
    aniVaultFetchJson<any>(`/api/episodes?${idParam}&source=megaplay`, { ttlSec: 600, timeoutMs: 8000 }),
    malId ? aniVaultFetchJson<any>(`/api/mal/anime/${malId}/episodes?page=1`, { ttlSec: 900, timeoutMs: 7000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    malId ? aniVaultFetchJson<any>(`/api/anilist/episodes?malId=${malId}`, { ttlSec: 900, timeoutMs: 7000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    alId ? fetchAnivexaApiJson<any>(`/episodes/reanime/${alId}`, { timeoutMs: 5500 }).catch(() => ({ ok: false, status: 404, data: null })) : Promise.resolve({ ok: false, status: 404, data: null }),
    getSeasonMediaPool().catch(() => ({ media: [] as any[], banners: {} as Record<string, string>, season: null, seasonYear: null })),
    aniVaultFetchJson<any>(`/api/info?${idParam}`, { ttlSec: 900, timeoutMs: 5000 }).catch(() => ({ ok: false, status: 404, data: null })),
    malId ? aniVaultFetchJson<any>(`/api/anime?malId=${malId}`, { ttlSec: 900, timeoutMs: 5000 }).catch(() => ({ ok: false, status: 404, data: null })) : Promise.resolve({ ok: false, status: 404, data: null }),
  ]);

  const seasonMatch = (seasonPool.media || []).find(
    (m: any) => (alId && Number(m?.id) === alId) || (malId && Number(m?.idMal) === malId)
  ) || null;

  const detectedIsMovie =
    normalizeAnimeFormat(explicitIds?.format || seasonMatch?.format || resolved.format) === 'MOVIE';

  const megaplayEps: any[] = megaplayRes.ok && Array.isArray(megaplayRes.data?.episodes)
    ? megaplayRes.data.episodes
    : [];
  const malEps: any[] = malEpRes.ok && Array.isArray(malEpRes.data?.data) ? malEpRes.data.data : [];
  const alEps: any[] = alEpRes.ok && Array.isArray(alEpRes.data?.episodes) ? alEpRes.data.episodes : [];
  const avxSubEps: any[] = avxEpRes.ok && Array.isArray(avxEpRes.data?.sub?.episodes) ? avxEpRes.data.sub.episodes : [];

  const malByNum = new Map<number, any>();
  for (const m of malEps) {
    const num = Number(m.malId ?? m.episode ?? m.number);
    if (Number.isFinite(num) && num > 0) malByNum.set(num, m);
  }

  const alThumbByNum = new Map<number, { title?: string; thumbnail?: string }>();
  for (const a of [...alEps, ...(Array.isArray(seasonMatch?.streamingEpisodes) ? seasonMatch.streamingEpisodes : [])]) {
    const match = String(a?.title || '').match(/(?:Episode|Ep\.?)\s*(\d+)/i);
    if (match && match[1]) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0 && !alThumbByNum.has(num)) {
        const cleanTitle = String(a.title).replace(/^Episode\s*\d+\s*[-–:]\s*/i, '').trim();
        alThumbByNum.set(num, { title: cleanTitle || a.title, thumbnail: a.thumbnail });
      }
    }
  }

  const seasonEpCount = Number(seasonMatch?.episodes) || 0;
  const nextAiring = Number(seasonMatch?.nextAiringEpisode?.episode) || 0;
  const infoEpCount = Number(infoCountRes.ok ? infoCountRes.data?.episodeCount : 0) || 0;
  const detailEpCount = Number(malAnimeDetailRes.ok ? (malAnimeDetailRes.data?.data?.episodes ?? malAnimeDetailRes.data?.episodes) : 0) || 0;
  const knownCount = Math.min(
    2000,
    Math.max(
      seasonEpCount || 0,
      nextAiring > 1 ? nextAiring - 1 : 0,
      Number(resolved.episodeCount) || 0,
      infoEpCount,
      detailEpCount,
      avxSubEps.length || 0,
      detectedIsMovie ? 1 : 0
    )
  );

  // Movies must keep dedicated single-feature movie playback identity rather than fabricating multi-episode TV rows
  if (detectedIsMovie) {
    const primaryEp = megaplayEps[0] || malEps[0] || avxSubEps[0];
    const movieTitle =
      sanitizeTitleText(primaryEp?.title || alThumbByNum.get(1)?.title || '') ||
      (resolved.title ? `${resolved.title} (Movie)` : 'Full Movie');
    return [
      {
        id: primaryEp?.id || `${alId || malId}-movie-1`,
        number: 1,
        episodeNumber: 1,
        title: movieTitle,
        thumbnail: alThumbByNum.get(1)?.thumbnail || seasonMatch?.bannerImage || seasonMatch?.coverImage?.extraLarge || '',
        aired: malByNum.get(1)?.aired || undefined,
        isMovie: true,
      },
    ];
  }

  const primaryEps = megaplayEps.length > 0 ? megaplayEps : avxSubEps;
  if (primaryEps.length > 0) {
    const baseList = primaryEps.map((ep: any, idx: number) => {
      const num = Number(ep.num ?? ep.number ?? idx + 1);
      const malInfo = malByNum.get(num);
      const alInfo = alThumbByNum.get(num);
      return {
        id: ep.id || `${alId || malId}-ep-${num}`,
        number: num,
        episodeNumber: num,
        title: sanitizeTitleText(malInfo?.title || alInfo?.title || ep.title || '') || `Episode ${num}`,
        thumbnail: alInfo?.thumbnail || '',
        aired: malInfo?.aired || undefined,
        filler: Boolean(malInfo?.filler),
        recap: Boolean(malInfo?.recap),
      };
    });
    if (knownCount > baseList.length) {
      const existingNums = new Set(baseList.map((e) => e.episodeNumber));
      for (let num = 1; num <= knownCount; num++) {
        if (!existingNums.has(num)) {
          const malInfo = malByNum.get(num);
          const alInfo = alThumbByNum.get(num);
          baseList.push({
            id: `${alId || malId}-ep-${num}`,
            number: num,
            episodeNumber: num,
            title: sanitizeTitleText(malInfo?.title || alInfo?.title || '') || `Episode ${num}`,
            thumbnail: alInfo?.thumbnail || '',
            aired: malInfo?.aired || undefined,
            filler: Boolean(malInfo?.filler),
            recap: Boolean(malInfo?.recap),
          });
        }
      }
      baseList.sort((a, b) => a.episodeNumber - b.episodeNumber);
    }
    return baseList;
  }

  if (malEps.length > 0) {
    const malMapped = malEps.map((m: any, idx: number) => {
      const num = Number(m.malId || idx + 1);
      const alInfo = alThumbByNum.get(num);
      return {
        id: `${alId || malId}-ep-${num}`,
        number: num,
        episodeNumber: num,
        title: sanitizeTitleText(m.title || alInfo?.title || '') || `Episode ${num}`,
        thumbnail: alInfo?.thumbnail || '',
        aired: m.aired || undefined,
        filler: Boolean(m.filler),
        recap: Boolean(m.recap),
      };
    });
    if (knownCount > malMapped.length) {
      const existingNums = new Set(malMapped.map((e) => e.episodeNumber));
      for (let num = 1; num <= knownCount; num++) {
        if (!existingNums.has(num)) {
          const alInfo = alThumbByNum.get(num);
          malMapped.push({
            id: `${alId || malId}-ep-${num}`,
            number: num,
            episodeNumber: num,
            title: sanitizeTitleText(alInfo?.title || '') || `Episode ${num}`,
            thumbnail: alInfo?.thumbnail || '',
            aired: undefined,
            filler: false,
            recap: false,
          });
        }
      }
      malMapped.sort((a, b) => a.episodeNumber - b.episodeNumber);
    }
    return malMapped;
  }

  if (knownCount > 0) {
    return Array.from({ length: knownCount }, (_, idx) => {
      const num = idx + 1;
      const alInfo = alThumbByNum.get(num);
      return {
        id: `${alId || malId}-ep-${num}`,
        number: num,
        episodeNumber: num,
        title: sanitizeTitleText(alInfo?.title || '') || `Episode ${num}`,
        thumbnail: alInfo?.thumbnail || '',
      };
    });
  }

  return [];
}

// Dynamic zero-drop language-isolated + Embed server model (SUB, ENGLISH DUB, HINDI DUB, KOREAN DUB, etc., + EMBED)
export interface CategorizedServerItem {
  id: string;
  name: string;
  category: string;
  provider: string;
  railwaySource?: 'anivault' | 'anikoto' | 'megaplay' | 'desidub' | 'zokoanime' | 'watchanimeworld' | 'animeheaven' | 'external' | 'renime' | 'zanix';
  railwayServerName?: string;
  type: 'sub' | 'dub' | 'raw';
  lang: string;
  playbackType: 'hls' | 'iframe' | 'mp4';
  isAv?: boolean;
  status: 'active' | 'ready' | 'loading' | 'error' | 'cloudflare_protected';
  tag?: string;
  embedUrl?: string | null;
  streamUrl?: string | null;
  rawHlsUrl?: string | null;
  audioLanguages?: string[];
  audioLang?: string;
  audioLanguage?: string;
  audioLabel?: string;
  languageCode?: string;
  languageLabel?: string;
  detectedLanguage?: string;
  audioTrack?: string | number | null;
  isMultiAudio?: boolean;
  originalCategory?: string;
  downloadUrl?: string | null;
  downloads?: ServerDownloadLink[];
}

function cleanAnikotoServerName(rawName: string): string {
  return String(rawName || 'Server')
    .replace(/\s*\((sub|dub)\)\s*/gi, '')
    .trim();
}

function extractSafeHttpUrl(val: any): string | null {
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

export function filterValidSubtitles(
  rawSubs: any,
  opts: { proxyPrefix?: boolean } = {}
): Array<{ url: string; lang: string; label?: string; default?: boolean }> {
  if (!Array.isArray(rawSubs)) return [];
  const out: Array<{ url: string; lang: string; label?: string; default?: boolean }> = [];
  const seen = new Set<string>();
  for (const s of rawSubs) {
    if (!s || typeof s !== 'object') continue;
    const rawUrl = String(s.url || s.src || s.file || '').trim();
    if (!rawUrl) continue;
    const lowUrl = rawUrl.toLowerCase();
    // Drop seekbar preview sprite VTT files & unknown thumbnail tracks
    if (/thumbnails?\.vtt|\/preview\/|sprite/i.test(lowUrl)) continue;
    const rawLang = String(s.lang || s.label || s.language || '').trim();
    if (/thumbnails?/i.test(rawLang)) continue;
    if (/^unknown$/i.test(rawLang) && (lowUrl.includes('thumb') || lowUrl.includes('sprite'))) continue;

    let finalUrl = rawUrl;
    if (!rawUrl.startsWith('/api/anivault/proxy/subtitle')) {
      const safe = extractSafeHttpUrl(rawUrl);
      if (!safe) continue;
      finalUrl = opts.proxyPrefix ? `/api/anivault/proxy/subtitle?url=${encodeURIComponent(safe)}` : safe;
    }
    const dedupKey = finalUrl.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const displayLang = rawLang && !/^unknown$/i.test(rawLang) ? rawLang : 'English';
    out.push({
      url: finalUrl,
      lang: displayLang,
      label: String(s.label || displayLang),
      default: Boolean(s.default || /eng/i.test(displayLang)),
    });
  }
  return out;
}

function extractDownloadsFromObject(payload: any): ServerDownloadLink[] {
  const results: ServerDownloadLink[] = [];
  const seen = new Set<string>();
  const add = (label: string, rawUrl: any, quality?: string) => {
    const clean = extractSafeHttpUrl(rawUrl);
    if (!clean || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    results.push({ label: label || 'Download', url: clean, quality });
  };
  const walk = (node: any, keyHint: string = '', depth: number = 0) => {
    if (!node || depth > 5) return;
    if (typeof node === 'string') {
      if (keyHint.toLowerCase().includes('download')) add('Download', node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyHint, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      if (node.downloadUrl) add(String(node.downloadLabel || node.label || node.name || 'Download'), node.downloadUrl, node.quality);
      if (node.download_url) add(String(node.downloadLabel || node.label || node.name || 'Download'), node.download_url, node.quality);
      if (typeof node.download === 'string') add(String(node.label || node.name || 'Download'), node.download, node.quality);
      if (typeof node.url === 'string' && keyHint.toLowerCase().includes('download')) {
        add(String(node.label || node.name || node.quality || 'Download'), node.url, node.quality);
      }
      for (const [k, v] of Object.entries(node)) {
        const kLow = k.toLowerCase();
        if (kLow === 'download' || kLow === 'downloads' || kLow === 'downloadlinks' || kLow === 'links') {
          walk(v, 'download', depth + 1);
        }
      }
    }
  };
  walk(payload);
  return results;
}

function collectNestedServerItems(
  node: any,
  hintSource?: string,
  hintCategory?: CategorizedServerItem['category'],
  depth: number = 0
): Array<{ raw: any; source?: string; category?: CategorizedServerItem['category'] }> {
  const out: Array<{ raw: any; source?: string; category?: CategorizedServerItem['category'] }> = [];
  if (!node || depth > 6) return out;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === 'string') {
        const url = extractSafeHttpUrl(item);
        if (url || item.trim()) {
          out.push({
            raw: url ? { name: hintCategory === 'embed' ? 'Embed Server' : 'Server', url, embedUrl: hintCategory === 'embed' ? url : undefined } : { name: item.trim() },
            source: hintSource,
            category: hintCategory,
          });
        }
      } else {
        out.push(...collectNestedServerItems(item, hintSource, hintCategory, depth + 1));
      }
    }
    return out;
  }
  if (typeof node !== 'object') return out;

  const looksLikeServer =
    typeof node.name === 'string' ||
    typeof node.serverName === 'string' ||
    typeof node.server === 'string' ||
    typeof node.sourceId === 'string' ||
    typeof node.embedUrl === 'string' ||
    typeof node.streamUrl === 'string' ||
    typeof node.m3u8 === 'string' ||
    typeof node.hlsProxyUrl === 'string';

  if (looksLikeServer) {
    out.push({ raw: node, source: hintSource, category: hintCategory });
  }

  const containerKeyRe = /^(servers|hls|sources|streams|availableservers|links|data|results|mirrors|categories|bycategory)$/i;
  const embedKeyRe = /^(embed|embeds|iframe|iframes)$/i;

  for (const [k, v] of Object.entries(node)) {
    if (!v || typeof v !== 'object') continue;
    if (embedKeyRe.test(k)) {
      out.push(...collectNestedServerItems(v, hintSource, 'embed', depth + 1));
      continue;
    }
    if (containerKeyRe.test(k)) {
      out.push(...collectNestedServerItems(v, hintSource, hintCategory, depth + 1));
      continue;
    }
    const tokenSpec = getSpecForToken(k);
    if (tokenSpec || /dub$/i.test(k)) {
      const cat = tokenSpec ? tokenSpec.category : getSpecForLangOrCategory(k).category;
      out.push(...collectNestedServerItems(v, hintSource, cat, depth + 1));
    }
  }
  return out;
}

function pushUniqueCategorizedServer(
  list: CategorizedServerItem[],
  item: CategorizedServerItem
): void {
  const cleanName = sanitizeAnivexaServerLabel(item.name, item.railwaySource || item.provider);
  const lowName = cleanName.toLowerCase();
  const lowTargetUrl = String(item.streamUrl || item.embedUrl || '').toLowerCase();
  if (
    /\b(cloudy|upns|gdmirror|gd_mirror|gd-mirror)\b/i.test(lowName) ||
    lowTargetUrl.includes('cloudy.') ||
    lowTargetUrl.includes('/cloudy') ||
    lowTargetUrl.includes('upns.') ||
    lowTargetUrl.includes('gdmirror')
  ) {
    return;
  }
  const sanitizedItem: CategorizedServerItem = {
    ...item,
    name: cleanName,
  };
  if (
    sanitizedItem.railwaySource === 'external' &&
    !sanitizedItem.streamUrl &&
    !sanitizedItem.embedUrl &&
    !sanitizedItem.provider.startsWith('anivexa:') &&
    !sanitizedItem.provider.startsWith('emnex:')
  ) {
    return;
  }
  // Deduplicate ONLY true exact duplicates (same category, name, playbackType, provider, language, audioTrack, and url)
  const normName = sanitizedItem.name.trim().toLowerCase();
  const normUrl = String(sanitizedItem.streamUrl || sanitizedItem.embedUrl || '').trim().toLowerCase();
  const normLang = String(sanitizedItem.lang || sanitizedItem.audioLanguage || sanitizedItem.audioLang || '').trim().toLowerCase();
  const normTrack =
    sanitizedItem.audioTrack !== undefined && sanitizedItem.audioTrack !== null
      ? String(sanitizedItem.audioTrack).trim().toLowerCase()
      : '';
  const isDup = list.some(
    (existing) =>
      existing.category === sanitizedItem.category &&
      existing.playbackType === sanitizedItem.playbackType &&
      existing.name.trim().toLowerCase() === normName &&
      existing.provider.trim().toLowerCase() === sanitizedItem.provider.trim().toLowerCase() &&
      String(existing.lang || existing.audioLanguage || existing.audioLang || '').trim().toLowerCase() === normLang &&
      (existing.audioTrack !== undefined && existing.audioTrack !== null
        ? String(existing.audioTrack).trim().toLowerCase()
        : '') === normTrack &&
      String(existing.streamUrl || existing.embedUrl || '').trim().toLowerCase() === normUrl
  );
  if (!isDup) {
    list.push(sanitizedItem);
  }
}

async function fetchTitleAliasesAndFormat(alId: number | null, malId: number | null, fallbackTitle: string): Promise<{
  titles: string[];
  isMovie: boolean;
  englishTitle?: string;
  romajiTitle?: string;
  japaneseTitle?: string;
  format?: string;
}> {
  const safeFallback = isPlaceholderTitleHint(fallbackTitle) ? '' : fallbackTitle.trim();
  const cacheKey = `title_aliases_v5:${alId || ''}:${malId || ''}:${safeFallback.toLowerCase()}`;
  const cached = getCache<{ titles: string[]; isMovie: boolean; englishTitle?: string; romajiTitle?: string; japaneseTitle?: string; format?: string }>(cacheKey);
  if (cached) return cached;

  const titles: string[] = [];
  const pushTitle = (raw: any) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (t && !isPlaceholderTitleHint(t) && !titles.includes(t)) {
      titles.push(t);
    }
  };
  if (safeFallback) pushTitle(safeFallback);

  let isMovie = false;
  let englishTitle: string | undefined;
  let romajiTitle: string | undefined;
  let japaneseTitle: string | undefined;
  let format: string | undefined;

  if (alId || malId) {
    const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
    const [infoRes, animeRes, mapRes, seasonPool] = await Promise.all([
      aniVaultFetchJson<any>(`/api/info?${idParam}`, { ttlSec: 1800, timeoutMs: 4000 }),
      malId ? aniVaultFetchJson<any>(`/api/anime?malId=${malId}`, { ttlSec: 1800, timeoutMs: 4000 }) : Promise.resolve({ ok: false, data: null }),
      alId ? fetchAnivexaMapData(alId) : Promise.resolve(null),
      getSeasonMediaPool().catch(() => ({ media: [] as any[], banners: {} as Record<string, string>, season: null, seasonYear: null })),
    ]);

    const inf = infoRes.ok ? infoRes.data : null;
    const ad = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
    const seasonMatch = (seasonPool.media || []).find(
      (m: any) => (alId && Number(m?.id) === alId) || (malId && Number(m?.idMal) === malId)
    ) || null;

    const rawFmt = seasonMatch?.format || inf?.format || ad?.type || mapRes?.format || undefined;
    if (rawFmt) {
      format = String(rawFmt).toUpperCase() === 'MOVIE' ? 'Movie' : String(rawFmt);
      if (String(rawFmt).toUpperCase() === 'MOVIE') isMovie = true;
    }

    const pickEng = seasonMatch?.title?.english || ad?.titleEnglish || inf?.englishTitle || mapRes?.englishTitle;
    const pickRom = seasonMatch?.title?.romaji || ad?.title || inf?.romajiTitle || mapRes?.romajiTitle;
    const pickNat = seasonMatch?.title?.native || ad?.titleJapanese || inf?.nativeTitle || mapRes?.nativeTitle;
    if (typeof pickEng === 'string' && pickEng.trim() && !isPlaceholderTitleHint(pickEng)) englishTitle = pickEng.trim();
    if (typeof pickRom === 'string' && pickRom.trim() && !isPlaceholderTitleHint(pickRom)) romajiTitle = pickRom.trim();
    if (typeof pickNat === 'string' && pickNat.trim() && !isPlaceholderTitleHint(pickNat)) japaneseTitle = pickNat.trim();

    [
      pickEng,
      pickRom,
      pickNat,
      inf?.title,
      mapRes?.title,
      ...(Array.isArray(inf?.synonyms) ? inf.synonyms : []),
      ...(Array.isArray(seasonMatch?.synonyms) ? seasonMatch.synonyms : []),
      ...(Array.isArray(mapRes?.synonyms) ? mapRes.synonyms : []),
    ].forEach(pushTitle);
  }

  const res = { titles, isMovie, englishTitle, romajiTitle, japaneseTitle, format };
  if (titles.length > 0) setCache(cacheKey, res, 1800);
  return res;
}

export interface ProviderDiagnosticEntry {
  status: 'ok' | 'empty' | 'timeout' | 'error' | 'partial' | 'skipped';
  elapsedMs: number;
  count: number;
  detail?: string;
}

function extractRawM3u8TargetAndRef(rawOrProxyUrl: string | null | undefined, explicitRaw?: string | null): { m3u8Url: string | null; referer: string | null } {
  const cleanExplicit = extractSafeHttpUrl(explicitRaw);
  const rawStr = String(rawOrProxyUrl || '').trim();
  let m3u8Url: string | null = cleanExplicit;
  let referer: string | null = null;
  if (rawStr.startsWith('/api/anivault/proxy/hls') || rawStr.startsWith('/api/renime/proxy/hls') || rawStr.includes('/proxy/hls?')) {
    try {
      const u = new URL(rawStr, 'http://localhost');
      const inner = extractSafeHttpUrl(u.searchParams.get('url'));
      if (inner && !m3u8Url) m3u8Url = inner;
      const ref = extractSafeHttpUrl(u.searchParams.get('ref'));
      if (ref) referer = ref;
    } catch {}
  } else if (!m3u8Url) {
    m3u8Url = extractSafeHttpUrl(rawStr);
  }
  return { m3u8Url, referer };
}

export async function probeM3u8AudioTracksSafely(
  rawUrl: string,
  referer?: string | null,
  timeoutMs: number = 2000
): Promise<{
  ok: boolean;
  tracks: Array<{ lang: string; name: string }>;
  blocked?: boolean;
  error?: string;
}> {
  const cacheKey = `m3u8_audio_probe_v1:${rawUrl}`;
  const cached = getCache<{ ok: boolean; tracks: Array<{ lang: string; name: string }> }>(cacheKey);
  if (cached) return cached;

  const urlCheck = await validateExternalHttpUrl(rawUrl);
  if (!urlCheck.ok) {
    return { ok: false, tracks: [], blocked: true, error: urlCheck.reason };
  }

  let safeReferer: string | undefined;
  if (referer) {
    const refCheck = validateExternalHttpUrlSync(referer);
    if (refCheck.ok) safeReferer = refCheck.url.toString();
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(500, timeoutMs));
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/vnd.apple.mpegurl, application/x-mpegurl, text/plain, */*',
    };
    if (safeReferer) headers.Referer = safeReferer;

    const res = await fetch(urlCheck.url.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      return { ok: false, tracks: [], error: `HTTP ${res.status}` };
    }
    const text = (await res.text()).slice(0, 65536);
    if (!text.toLowerCase().includes('#extm3u')) {
      setCache(cacheKey, { ok: true, tracks: [] }, 60);
      return { ok: true, tracks: [] };
    }
    const tracks = parseHlsAudioTracksFromM3u8(text);
    const out = { ok: true, tracks };
    setCache(cacheKey, out, tracks.length > 0 ? 300 : 60);
    return out;
  } catch (err: any) {
    return { ok: false, tracks: [], error: err?.message || 'probe failed' };
  } finally {
    clearTimeout(timer);
  }
}

const categorizedInFlight = new Map<string, Promise<any>>();

function applyActiveTypeToCategorizedPayload(basePayload: any, activeType: 'sub' | 'dub') {
  const cats = basePayload.categories || { sub: [], englishDub: [], hindiDub: [], koreanDub: [], unknownAudio: [], embed: [] };
  return {
    ...basePayload,
    activeType,
    categories: {
      ...cats,
      hls:
        activeType === 'sub'
          ? (cats.sub || []).filter((s: CategorizedServerItem) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4')
          : (cats.englishDub || []).filter((s: CategorizedServerItem) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4'),
    },
  };
}

export async function aniVaultGetCategorizedServers(params: {
  id?: string;
  title?: string;
  aliases?: string[];
  format?: string;
  ep: number;
  type: 'sub' | 'dub';
  malId?: number;
  anilistId?: number;
  zanixId?: string;
}) {
  const ep = Math.max(1, Number(params.ep) || 1);
  const activeType: 'sub' | 'dub' = params.type === 'dub' ? 'dub' : 'sub';
  const cleanCallerTitle = isPlaceholderTitleHint(params.title) ? '' : String(params.title || '').trim();
  const callerFormatHint = params.format ? String(params.format).trim() : '';
  const cleanZanixId =
    String(params.zanixId || '').trim().replace(/^zanix-/i, '') ||
    (params.id && /^zanix-/i.test(String(params.id)) ? String(params.id).slice(6).trim() : '') ||
    undefined;

  const hintAlId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : (params.id && /^\d+$/.test(String(params.id)) ? Number(params.id) : null);
  const hintMalId = params.malId && Number.isFinite(params.malId) ? Number(params.malId) : null;

  const hasDirectHints = Boolean((hintAlId || hintMalId) && cleanCallerTitle);

  const withTimeoutStatus = async <T>(
    promise: Promise<T>,
    timeoutMs: number,
    fallback: T
  ): Promise<{ value: T; timedOut: boolean; failed: boolean; elapsedMs: number; error?: string }> => {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    let failed = false;
    let error: string | undefined;
    const value = await Promise.race([
      promise
        .catch((err: any) => {
          failed = true;
          error = err?.message ? String(err.message) : 'error';
          return fallback;
        })
        .finally(() => {
          if (timer) clearTimeout(timer);
        }),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(fallback);
        }, timeoutMs);
      }),
    ]);
    return { value, timedOut, failed, elapsedMs: Date.now() - startedAt, error };
  };

  // Overlap ID resolution with title aliases lookup; never stall provider discovery on slow cold metadata when caller already sent verified ID + title
  const idLookupPromise = resolveAnimeIdentifiers({
    id: params.id,
    title: cleanCallerTitle,
    aliases: params.aliases,
    malId: params.malId,
    anilistId: params.anilistId,
    format: callerFormatHint || undefined,
  });
  const preAliasesPromise =
    hintAlId || hintMalId
      ? fetchTitleAliasesAndFormat(hintAlId, hintMalId, cleanCallerTitle)
      : Promise.resolve(null);

  const [idLookupOutcome, preAliasesOutcome] = await Promise.all([
    hasDirectHints
      ? withTimeoutStatus(idLookupPromise, 1800, null)
      : withTimeoutStatus(idLookupPromise, 15000, null),
    hasDirectHints
      ? withTimeoutStatus(preAliasesPromise, 1800, null)
      : withTimeoutStatus(preAliasesPromise, 15000, null),
  ]);
  const resolved = idLookupOutcome.value;
  const preAliases = preAliasesOutcome.value;

  const alId = resolved?.anilistId ?? params.anilistId ?? hintAlId ?? null;
  const malId = resolved?.malId ?? params.malId ?? hintMalId ?? null;
  const animeTitle =
    (!isPlaceholderTitleHint(resolved?.title) ? resolved?.title : null) ||
    cleanCallerTitle ||
    preAliases?.titles?.[0] ||
    '';

  const normCatFmt = normalizeAnimeFormat(preAliases?.format || resolved?.format || callerFormatHint) || '';
  const catCacheKey = `cat_srv_v10:${alId || ''}:${malId || ''}:${cleanZanixId || ''}:${!alId && !malId ? String(params.id || '').trim().toLowerCase() : ''}:${normCatFmt}:${ep}:${animeTitle.toLowerCase().trim()}`;
  const cachedCat = getCache<any>(catCacheKey);
  if (cachedCat && !cachedCat.partial) {
    return applyActiveTypeToCategorizedPayload(cachedCat, activeType);
  }

  const existingInFlight = categorizedInFlight.get(catCacheKey);
  if (existingInFlight) {
    const res = await existingInFlight;
    return applyActiveTypeToCategorizedPayload(res, activeType);
  }

  const buildPromise = (async () => {
    const aliasResult =
      preAliases && (alId === hintAlId || malId === hintMalId) && preAliases.titles.length > 0
        ? preAliases
        : hasDirectHints
        ? { titles: [cleanCallerTitle, ...(Array.isArray(params.aliases) ? params.aliases : [])].filter(Boolean), isMovie: normalizeAnimeFormat(callerFormatHint) === 'MOVIE', format: callerFormatHint || undefined }
        : await fetchTitleAliasesAndFormat(alId, malId, animeTitle);

    const wawTitleCandidates = Array.from(
      new Set([
        animeTitle,
        resolved?.romajiTitle || '',
        resolved?.japaneseTitle || '',
        ...(Array.isArray(resolved?.aliases) ? resolved.aliases : []),
        ...(Array.isArray(params.aliases) ? params.aliases : []),
        ...aliasResult.titles,
      ].filter((t) => t && !isPlaceholderTitleHint(t)))
    );
    const isMovie =
      aliasResult.isMovie ||
      normalizeAnimeFormat(resolved?.format || callerFormatHint) === 'MOVIE';
    const expectedFmt = isMovie ? 'MOVIE' : (aliasResult.format || resolved?.format || callerFormatHint || undefined);

    const idParam = alId ? `anilistId=${alId}` : (malId ? `malId=${malId}` : '');

    // Probe all Approved APIs (AniVault, Anivexa, ReNime, Zanix) in parallel while tracking timeouts/failures independently
    const isTransientFetchFailure = (res: { ok?: boolean; status?: number; error?: string } | null | undefined): boolean => {
      if (!res || res.ok) return false;
      const st = Number(res.status || 0);
      if (st === 404) return false; // Genuine upstream absence, not a transient timeout/failure
      return st === 0 || st === 408 || st === 429 || st >= 500 || /timed?\s*out|abort|network/i.test(String(res.error || ''));
    };

    const incompleteProviders = new Set<string>();
    const providerDiagnostics: Record<string, ProviderDiagnosticEntry> = {
      idLookup: {
        status: idLookupOutcome.timedOut ? 'timeout' : idLookupOutcome.failed ? 'error' : resolved ? 'ok' : 'empty',
        elapsedMs: idLookupOutcome.elapsedMs,
        count: resolved ? 1 : 0,
        ...(idLookupOutcome.error ? { detail: idLookupOutcome.error } : {}),
      },
      aliases: {
        status: preAliasesOutcome.timedOut ? 'timeout' : preAliasesOutcome.failed ? 'error' : aliasResult.titles.length > 0 ? 'ok' : 'empty',
        elapsedMs: preAliasesOutcome.elapsedMs,
        count: aliasResult.titles.length,
        ...(preAliasesOutcome.error ? { detail: preAliasesOutcome.error } : {}),
      },
    };

    const megaplayTask = (async () => {
      const t0 = Date.now();
      const [avSub, avDub] = await Promise.all([
        idParam
          ? aniVaultFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=sub&source=megaplay`, { ttlSec: 180, timeoutMs: 6000 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
        idParam
          ? aniVaultFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=dub&source=megaplay`, { ttlSec: 180, timeoutMs: 6000 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
      ]);
      const hadTransient = Boolean(idParam && (isTransientFetchFailure(avSub) || isTransientFetchFailure(avDub)));
      if (hadTransient) {
        incompleteProviders.add('megaplay');
      }
      return { avSub, avDub, elapsedMs: Date.now() - t0, hadTransient };
    })();

    const anikotoTask = (async () => {
      const t0 = Date.now();
      if (!idParam) return { subEntries: [] as any[], dubEntries: [] as any[], elapsedMs: 0, hadTransient: false };
      const [avSub, avDub] = await Promise.all([
        aniVaultFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=sub&source=anikoto`, { ttlSec: 180, timeoutMs: 6000 }),
        aniVaultFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=dub&source=anikoto`, { ttlSec: 180, timeoutMs: 6000 }),
      ]);
      const hadTransient = isTransientFetchFailure(avSub) || isTransientFetchFailure(avDub);
      if (hadTransient) {
        incompleteProviders.add('anikoto');
      }
      const subEntries =
        avSub.ok && avSub.data && verifyUpstreamPayload(avSub.data, { alId, malId, ep })
          ? collectNestedServerItems(avSub.data, 'anikoto', 'sub').filter((e) => !e.category || e.category === 'sub')
          : [];
      const dubEntries =
        avDub.ok && !isDubRequestFallbackToSub(avDub, 'dub') && avDub.data && verifyUpstreamPayload(avDub.data, { alId, malId, ep })
          ? collectNestedServerItems(avDub.data, 'anikoto', 'englishDub').filter((e) => !e.category || e.category === 'englishDub')
          : [];
      return { subEntries, dubEntries, elapsedMs: Date.now() - t0, hadTransient };
    })();

    const zokoTask = (async () => {
      const t0 = Date.now();
      const [avSub, avDub] = await Promise.all([
        idParam
          ? aniVaultFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=sub&source=zokoanime`, { ttlSec: 300, timeoutMs: 6000 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
        idParam
          ? aniVaultFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=dub&source=zokoanime`, { ttlSec: 300, timeoutMs: 6000 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
      ]);
      const hadTransient = Boolean(idParam && (isTransientFetchFailure(avSub) || isTransientFetchFailure(avDub)));
      if (hadTransient) {
        incompleteProviders.add('zokoanime');
      }

      const subOk = avSub.ok && avSub.data && verifyUpstreamPayload(avSub.data, { alId, malId, ep, titles: wawTitleCandidates, format: isMovie ? 'MOVIE' : resolved?.format }) && (avSub.data.m3u8 || avSub.data.hlsProxyUrl || avSub.data.embedUrl);
      const dubOk = avDub.ok && !isDubRequestFallbackToSub(avDub, 'dub') && avDub.data && verifyUpstreamPayload(avDub.data, { alId, malId, ep, titles: wawTitleCandidates, format: isMovie ? 'MOVIE' : resolved?.format }) && (avDub.data.m3u8 || avDub.data.hlsProxyUrl || avDub.data.embedUrl);

      return {
        subList: subOk ? [avSub.data] : [],
        dubList: dubOk ? [avDub.data] : [],
        elapsedMs: Date.now() - t0,
        hadTransient,
      };
    })();

    const desidubTask = (async () => {
      const t0 = Date.now();
      if (!idParam) return { entries: [] as Array<{ raw: any; source: string; category?: string }>, elapsedMs: 0, hadTransient: false };
      const avDesi = await aniVaultFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=all&source=desidub`, {
        ttlSec: 120,
        cache404TtlSec: 120,
        timeoutMs: 5000,
      });
      const hadTransient = isTransientFetchFailure(avDesi);
      if (hadTransient) {
        incompleteProviders.add('desidub');
      }

      const entries = avDesi.ok && avDesi.data && verifyUpstreamPayload(avDesi.data, { alId, malId, ep })
        ? collectNestedServerItems(avDesi.data, 'desidub', 'hindiDub')
        : [];
      return { entries, elapsedMs: Date.now() - t0, hadTransient };
    })();

    const detectedSeasonNum = extractSeasonFromTitle(animeTitle || wawTitleCandidates[0] || '');

    const [
      megaplayResult,
      anikotoResult,
      zokoResult,
      desidubResult,
      externalOutcome,
      anivexaOutcome,
      renimeOutcome,
      zanixOutcome,
    ] = await Promise.all([
      megaplayTask,
      anikotoTask,
      zokoTask,
      desidubTask,
      withTimeoutStatus(
        discoverExternalApiServers({
          id: params.id,
          anilistId: alId,
          malId,
          title: animeTitle,
          titles: wawTitleCandidates,
          ep,
          isMovie,
        }),
        10000,
        { sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [], byCategory: {}, dubGroups: [] }
      ),
      withTimeoutStatus(
        discoverAnivexaServers({
          anilistId: alId,
          malId,
          title: animeTitle,
          titles: wawTitleCandidates,
          format: expectedFmt,
          ep,
        }),
        12000,
        { sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [], byCategory: {}, dubGroups: [], partial: true, incompleteProviders: ['anivexa:timeout'] }
      ),
      withTimeoutStatus(
        getRenimeEpisodeSources({
          anilistId: alId,
          malId,
          title: animeTitle,
          titles: wawTitleCandidates,
          ep,
          season: detectedSeasonNum,
          isMovie,
        }),
        12000,
        { connected: false, items: [], hasMultiAudio: false, partial: true, incompleteProviders: ['renime:timeout'] }
      ),
      withTimeoutStatus(
        discoverZanixServersForEpisode({
          zanixId: cleanZanixId,
          anilistId: alId,
          malId,
          title: animeTitle,
          titles: wawTitleCandidates,
          format: expectedFmt,
          ep,
        }),
        7500,
        { connected: false, animeId: null, episodeId: null, sub: [], dub: [], raw: [] }
      ),
    ]);

    const desidubEntries = desidubResult.entries;

    const externalDiscovered = externalOutcome.value;
    if (externalOutcome.timedOut || externalOutcome.failed) incompleteProviders.add('external');
    const extCount = Object.values(externalDiscovered?.byCategory || {}).reduce((acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0), 0) ||
      ((externalDiscovered?.sub?.length || 0) + (externalDiscovered?.englishDub?.length || 0) + (externalDiscovered?.hindiDub?.length || 0) + (externalDiscovered?.koreanDub?.length || 0) + (externalDiscovered?.embed?.length || 0));
    providerDiagnostics.external = {
      status: externalOutcome.timedOut ? 'timeout' : externalOutcome.failed ? 'error' : extCount > 0 ? 'ok' : 'empty',
      elapsedMs: externalOutcome.elapsedMs,
      count: extCount,
      ...(externalOutcome.error ? { detail: externalOutcome.error } : {}),
    };

    const anivexaDiscovered = anivexaOutcome.value;
    const avxPartial = Boolean(anivexaOutcome.timedOut || anivexaOutcome.failed || (anivexaDiscovered as any)?.partial);
    if (avxPartial) {
      incompleteProviders.add('anivexa');
    }
    const avxCount = Object.values(anivexaDiscovered?.byCategory || {}).reduce((acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
    providerDiagnostics.anivexa = {
      status: anivexaOutcome.timedOut ? 'timeout' : anivexaOutcome.failed ? 'error' : avxPartial ? 'partial' : avxCount > 0 ? 'ok' : 'empty',
      elapsedMs: anivexaOutcome.elapsedMs,
      count: avxCount,
      ...(Array.isArray((anivexaDiscovered as any)?.incompleteProviders) && (anivexaDiscovered as any).incompleteProviders.length > 0
        ? { detail: (anivexaDiscovered as any).incompleteProviders.join(', ') }
        : anivexaOutcome.error
        ? { detail: anivexaOutcome.error }
        : {}),
    };

    const renimeDiscovered = renimeOutcome.value;
    const renimePartial = Boolean(renimeOutcome.timedOut || renimeOutcome.failed || (renimeDiscovered as any)?.partial);
    if (renimePartial) {
      incompleteProviders.add('renime');
    }
    const renimeCount = Array.isArray(renimeDiscovered?.items) ? renimeDiscovered.items.length : 0;
    providerDiagnostics.renime = {
      status: renimeOutcome.timedOut ? 'timeout' : renimeOutcome.failed ? 'error' : renimePartial ? 'partial' : renimeCount > 0 ? 'ok' : 'empty',
      elapsedMs: renimeOutcome.elapsedMs,
      count: renimeCount,
      ...(Array.isArray((renimeDiscovered as any)?.incompleteProviders) && (renimeDiscovered as any).incompleteProviders.length > 0
        ? { detail: (renimeDiscovered as any).incompleteProviders.join(', ') }
        : renimeOutcome.error
        ? { detail: renimeOutcome.error }
        : {}),
    };

    const zanixDiscovered = zanixOutcome.value;
    if (zanixOutcome.timedOut || zanixOutcome.failed) {
      incompleteProviders.add('zanix');
    }
    const zanixCount = (zanixDiscovered?.sub?.length || 0) + (zanixDiscovered?.dub?.length || 0) + ((zanixDiscovered as any)?.raw?.length || 0);
    providerDiagnostics.zanix = {
      status: zanixOutcome.timedOut ? 'timeout' : zanixOutcome.failed ? 'error' : zanixCount > 0 ? 'ok' : 'empty',
      elapsedMs: zanixOutcome.elapsedMs,
      count: zanixCount,
      ...(zanixOutcome.error ? { detail: zanixOutcome.error } : {}),
    };

    providerDiagnostics.anikoto = {
      status: !idParam ? 'skipped' : anikotoResult.hadTransient ? 'partial' : (anikotoResult.subEntries.length + anikotoResult.dubEntries.length) > 0 ? 'ok' : 'empty',
      elapsedMs: anikotoResult.elapsedMs,
      count: anikotoResult.subEntries.length + anikotoResult.dubEntries.length,
    };
    providerDiagnostics.zokoanime = {
      status: !idParam ? 'skipped' : zokoResult.hadTransient ? 'partial' : (zokoResult.subList.length + zokoResult.dubList.length) > 0 ? 'ok' : 'empty',
      elapsedMs: zokoResult.elapsedMs,
      count: zokoResult.subList.length + zokoResult.dubList.length,
    };
    providerDiagnostics.desidub = {
      status: !idParam ? 'skipped' : desidubResult.hadTransient ? 'partial' : desidubEntries.length > 0 ? 'ok' : 'empty',
      elapsedMs: desidubResult.elapsedMs,
      count: desidubEntries.length,
    };

    // Non-blocking background warm-up for Zanix DUB (and active SUB) so switching to Zanix DUB plays almost instantly
    if (zanixDiscovered?.episodeId) {
      if ((zanixDiscovered.dub || []).length > 0) {
        void zanixResolveEpisodeAll(zanixDiscovered.episodeId, 'dub').catch(() => {});
      }
      if (activeType === 'sub' && (zanixDiscovered.sub || []).length > 0) {
        void zanixResolveEpisodeAll(zanixDiscovered.episodeId, 'sub').catch(() => {});
      }
    }

    const categoriesMap: Record<string, CategorizedServerItem[]> = {
      sub: [],
      englishDub: [],
      hindiDub: [],
      koreanDub: [],
      multiAudio: [],
      unknownAudio: [],
      raw: [],
      embed: [],
    };
    const addToCategory = (catKey: string, item: CategorizedServerItem) => {
      if (!categoriesMap[catKey]) categoriesMap[catKey] = [];
      pushUniqueCategorizedServer(categoriesMap[catKey], item);
    };

    const ctxCheck = { alId, malId, ep, titles: wawTitleCandidates, format: expectedFmt };
    const episodeDownloads: Array<ServerDownloadLink & { type?: string; lang?: string; serverName?: string }> = [];

    const recordDownloads = (
      links: ServerDownloadLink[],
      meta?: { type?: string; lang?: string; serverName?: string }
    ) => {
      for (const lnk of links) {
        const idx = episodeDownloads.findIndex((d) => d.url.toLowerCase() === lnk.url.toLowerCase());
        if (idx === -1) {
          episodeDownloads.push({
            ...lnk,
            type: meta?.type,
            lang: meta?.lang,
            serverName: meta?.serverName || lnk.label,
          });
        } else if (meta) {
          episodeDownloads[idx] = {
            ...episodeDownloads[idx],
            type: episodeDownloads[idx].type || meta.type,
            lang: episodeDownloads[idx].lang || meta.lang,
            serverName: episodeDownloads[idx].serverName || meta.serverName,
          };
        }
      }
    };

    // ------------------ 1. MEGAPLAY VIA API 1 (SUB & ENGLISH DUB) ------------------
    const { avSub: megaplaySub, avDub: megaplayDub, elapsedMs: megaplayElapsedMs, hadTransient: megaplayTransient } = megaplayResult;
    const mpSubEntries =
      megaplaySub.ok && megaplaySub.data && verifyUpstreamPayload(megaplaySub.data, ctxCheck)
        ? collectNestedServerItems(megaplaySub.data, 'megaplay', 'sub')
        : [];
    mpSubEntries.forEach(({ raw }, idx) => {
      const rawName = String(raw.name || raw.serverName || 'MegaPlay').replace(/\s*Direct$/i, '').trim() || 'MegaPlay';
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls, { type: 'sub', lang: 'japanese', serverName: rawName });
      const idSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      addToCategory('sub', {
        id: idx === 0 ? 'megaplay-sub' : `megaplay-${idSlug}-sub-${idx}`,
        name: rawName,
        category: 'sub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: raw.name || rawName,
        type: 'sub',
        lang: 'japanese',
        playbackType: raw.playbackMode === 'iframe' || raw.playbackType === 'iframe' ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
        embedUrl: extractSafeHttpUrl(raw.embedUrl),
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    });

    const mpDubEntries =
      megaplayDub.ok && !isDubRequestFallbackToSub(megaplayDub, 'dub') && megaplayDub.data && verifyUpstreamPayload(megaplayDub.data, ctxCheck)
        ? collectNestedServerItems(megaplayDub.data, 'megaplay', 'englishDub')
        : [];
    mpDubEntries.forEach(({ raw }, idx) => {
      const rawName = String(raw.name || raw.serverName || 'MegaPlay').replace(/\s*Direct$/i, '').trim() || 'MegaPlay';
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls, { type: 'dub', lang: 'english', serverName: rawName });
      const idSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      addToCategory('englishDub', {
        id: idx === 0 ? 'megaplay-dub' : `megaplay-${idSlug}-dub-${idx}`,
        name: rawName,
        category: 'englishDub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: raw.name || rawName,
        type: 'dub',
        lang: 'english',
        playbackType: raw.playbackMode === 'iframe' || raw.playbackType === 'iframe' ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
        embedUrl: extractSafeHttpUrl(raw.embedUrl),
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    });
    providerDiagnostics.megaplay = {
      status: !idParam ? 'skipped' : megaplayTransient ? 'partial' : (mpSubEntries.length + mpDubEntries.length) > 0 ? 'ok' : 'empty',
      elapsedMs: megaplayElapsedMs,
      count: mpSubEntries.length + mpDubEntries.length,
    };

    // ------------------ 2. ZOKOANIME VIA API 1 (SUB & ENGLISH DUB + EMBED) ------------------
    for (const zd of zokoResult.subList) {
      const zokoDls = extractDownloadsFromObject(zd);
      const zokoDlUrl = zokoDls[0]?.url || extractSafeHttpUrl(zd.downloadUrl);
      const zokoEmbedUrl = extractSafeHttpUrl(zd.embedUrl);
      recordDownloads(zokoDls, { type: 'sub', lang: 'japanese', serverName: 'ZokoAnime' });
      if (zd.m3u8 || zd.hlsProxyUrl) {
        addToCategory('sub', {
          id: 'zokoanime-sub',
          name: 'ZokoAnime',
          category: 'sub',
          provider: 'zokoanime:japanese',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime',
          type: 'sub',
          lang: 'japanese',
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: 'HLS',
          embedUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
      if (Array.isArray(zd.availableServers)) {
        zd.availableServers.forEach((srvEntry: any, idx: number) => {
          const sName = String(typeof srvEntry === 'string' ? srvEntry : (srvEntry?.name || srvEntry?.serverName || '')).trim();
          if (!sName || sName.toLowerCase() === 'zokoanime' || isPlaceholderTitleHint(sName)) return;
          const slug = sName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const itemEmbed = extractSafeHttpUrl(srvEntry?.embedUrl) || zokoEmbedUrl;
          const itemDls = typeof srvEntry === 'object' ? extractDownloadsFromObject(srvEntry) : zokoDls;
          addToCategory('sub', {
            id: `zokoanime-${slug}-sub-${idx}`,
            name: sName,
            category: 'sub',
            provider: `zokoanime:${sName}:japanese`,
            railwaySource: 'zokoanime',
            railwayServerName: sName,
            type: 'sub',
            lang: 'japanese',
            playbackType: 'hls',
            isAv: true,
            status: 'ready',
            tag: 'HLS',
            embedUrl: itemEmbed,
            downloadUrl: itemDls[0]?.url || zokoDlUrl,
            downloads: itemDls.length > 0 ? itemDls : undefined,
          });
        });
      }
      if (zokoEmbedUrl) {
        addToCategory('embed', {
          id: 'zokoanime-embed-sub',
          name: 'ZokoAnime Embed',
          category: 'embed',
          provider: 'zokoanime:embed:japanese',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime Embed',
          type: 'sub',
          lang: 'japanese',
          playbackType: 'iframe',
          isAv: false,
          status: 'ready',
          tag: 'Embed',
          embedUrl: zokoEmbedUrl,
          streamUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
    }

    for (const zd of zokoResult.dubList) {
      const zokoDls = extractDownloadsFromObject(zd);
      const zokoDlUrl = zokoDls[0]?.url || extractSafeHttpUrl(zd.downloadUrl);
      const zokoEmbedUrl = extractSafeHttpUrl(zd.embedUrl);
      recordDownloads(zokoDls, { type: 'dub', lang: 'english', serverName: 'ZokoAnime' });
      if (zd.m3u8 || zd.hlsProxyUrl) {
        addToCategory('englishDub', {
          id: 'zokoanime-dub',
          name: 'ZokoAnime',
          category: 'englishDub',
          provider: 'zokoanime:english',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime',
          type: 'dub',
          lang: 'english',
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: 'HLS',
          embedUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
      if (Array.isArray(zd.availableServers)) {
        zd.availableServers.forEach((srvEntry: any, idx: number) => {
          const sName = String(typeof srvEntry === 'string' ? srvEntry : (srvEntry?.name || srvEntry?.serverName || '')).trim();
          if (!sName || sName.toLowerCase() === 'zokoanime' || isPlaceholderTitleHint(sName)) return;
          const slug = sName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const itemEmbed = extractSafeHttpUrl(srvEntry?.embedUrl) || zokoEmbedUrl;
          const itemDls = typeof srvEntry === 'object' ? extractDownloadsFromObject(srvEntry) : zokoDls;
          addToCategory('englishDub', {
            id: `zokoanime-${slug}-dub-${idx}`,
            name: sName,
            category: 'englishDub',
            provider: `zokoanime:${sName}:english`,
            railwaySource: 'zokoanime',
            railwayServerName: sName,
            type: 'dub',
            lang: 'english',
            playbackType: 'hls',
            isAv: true,
            status: 'ready',
            tag: 'HLS',
            embedUrl: itemEmbed,
            downloadUrl: itemDls[0]?.url || zokoDlUrl,
            downloads: itemDls.length > 0 ? itemDls : undefined,
          });
        });
      }
      if (zokoEmbedUrl) {
        addToCategory('embed', {
          id: 'zokoanime-embed-dub',
          name: 'ZokoAnime Embed',
          category: 'embed',
          provider: 'zokoanime:embed:english',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime Embed',
          type: 'dub',
          lang: 'english',
          playbackType: 'iframe',
          isAv: false,
          status: 'ready',
          tag: 'Embed',
          embedUrl: zokoEmbedUrl,
          streamUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
    }

    // ------------------ 3. DESIDUB SERVERS VIA API 1 (SUB + HINDI + REGIONAL LANGUAGES) ------------------
    for (const { raw } of desidubEntries) {
      const sName = String(raw.name || raw.serverName || raw.server || '').trim();
      if (!sName || isPlaceholderAnivexaName(sName)) continue;
      const lowerName = sName.toLowerCase();
      const rawType = String(raw.type || '').toLowerCase();
      const detectedDesi = detectLanguageFromSignals(
        {
          name: sName,
          audioLanguage: raw.audioLanguage,
          audioLang: raw.audioLang,
          audioLabel: raw.audioLabel,
          detectedLanguage: raw.detectedLanguage,
          audioTrack: raw.audioTrack,
          languageCode: raw.languageCode,
          lang: raw.lang || raw.language || raw.languageCode,
          dub: raw.dub,
          dubGroup: raw.dubGroup,
          audio: raw.audio,
          audioLanguages: raw.audioLanguages,
          isMultiAudio: raw.isMultiAudio,
          multilingual: raw.multilingual,
          category: raw.category,
          type: raw.type,
        },
        { hintCategory: rawType === 'sub' ? 'sub' : 'hindiDub', defaultType: rawType === 'sub' ? 'sub' : 'dub' }
      );

      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls, { type: detectedDesi.type, lang: detectedDesi.lang, serverName: sName });
      const directUrl = extractSafeHttpUrl(raw.embedUrl || raw.streamUrl || (typeof raw.sourceId === 'string' && raw.sourceId.startsWith('http') ? raw.sourceId : null));
      const isEmbedHost =
        lowerName.includes('babastream') ||
        lowerName.includes('abyss') ||
        lowerName.includes('filemoon') ||
        lowerName.includes('playerx') ||
        lowerName.includes('cloud') ||
        raw.playbackType === 'iframe';

      const desidubItem: CategorizedServerItem = {
        id: `desidub-${detectedDesi.lang}-${lowerName.replace(/[^a-z0-9]+/g, '-')}`,
        name: sName,
        category: detectedDesi.category,
        provider: `desidub:${sName}`,
        railwaySource: 'desidub',
        railwayServerName: sName,
        type: detectedDesi.type,
        lang: detectedDesi.lang,
        playbackType: isEmbedHost && !lowerName.includes('vmoly') && !lowerName.includes('ruby') && !lowerName.includes('mirror') ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: isEmbedHost ? 'Embed' : `DesiDub (${detectedDesi.shortLabel})`,
        embedUrl: directUrl,
        streamUrl: directUrl,
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
        ...(typeof raw.audioLang === 'string' && raw.audioLang.trim() ? { audioLang: raw.audioLang.trim() } : {}),
        ...(typeof raw.audioLanguage === 'string' && raw.audioLanguage.trim() ? { audioLanguage: raw.audioLanguage.trim() } : {}),
        ...(typeof raw.audioLabel === 'string' && raw.audioLabel.trim() ? { audioLabel: raw.audioLabel.trim() } : {}),
        ...(raw.audioTrack !== undefined && raw.audioTrack !== null && raw.audioTrack !== '' ? { audioTrack: raw.audioTrack } : {}),
        ...(Array.isArray(raw.audioLanguages) && raw.audioLanguages.length > 0 ? { audioLanguages: raw.audioLanguages } : {}),
        ...(raw.isMultiAudio === true || raw.multilingual === true ? { isMultiAudio: true } : {}),
        detectedLanguage: detectedDesi.lang,
      };
      addToCategory(detectedDesi.category, desidubItem);

      if (lowerName.includes('babastream') || (isEmbedHost && directUrl)) {
        addToCategory('embed', {
          ...desidubItem,
          id: `embed-${desidubItem.id}`,
          category: 'embed',
          playbackType: 'iframe',
          tag: 'Embed',
        });
      }
    }

    // ------------------ 4. ANIKOTO VIA API 1 (HD-2 / VIDPLAY / VIDSTREAM — SUB & ENGLISH DUB) ------------------
    const addAnikotoGroup = (entries: Array<{ raw: any }>, t: 'sub' | 'dub') => {
      const cat = t === 'dub' ? 'englishDub' : 'sub';
      const lang = t === 'dub' ? 'english' : 'japanese';
      entries.forEach(({ raw }) => {
        const rawSrv = cleanAnikotoServerName(String(raw?.name || raw?.serverName || raw?.server || '')).trim();
        if (!rawSrv || isPlaceholderAnivexaName(rawSrv)) return;
        const lower = rawSrv.toLowerCase();
        if (lower.includes('gdmirror') || lower.includes('anihq') || lower.includes('kiwi')) return;
        const displayName = /^hd-\d+$/i.test(rawSrv) ? `${rawSrv} (AniKoto)` : rawSrv;
        const slug = rawSrv.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const dls = extractDownloadsFromObject(raw);
        recordDownloads(dls, { type: t, lang, serverName: displayName });
        addToCategory(cat, {
          id: `anikoto-${slug}-${t}`,
          name: displayName,
          category: cat,
          provider: `anikoto:${rawSrv}`,
          railwaySource: 'anikoto',
          railwayServerName: rawSrv,
          type: t,
          lang,
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: 'AniKoto HLS',
          embedUrl: extractSafeHttpUrl(raw?.embedUrl),
          downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw?.downloadUrl),
          downloads: dls.length > 0 ? dls : undefined,
        });
      });
    };
    addAnikotoGroup(anikotoResult.subEntries, 'sub');
    addAnikotoGroup(anikotoResult.dubEntries, 'dub');

    // ------------------ 5. APPROVED ADAPTER REGISTRY SERVERS ------------------
    const extByCat: Record<string, typeof externalDiscovered.sub> =
      externalDiscovered.byCategory && Object.keys(externalDiscovered.byCategory).length > 0
        ? externalDiscovered.byCategory
        : {
            sub: externalDiscovered.sub || [],
            englishDub: externalDiscovered.englishDub || [],
            hindiDub: externalDiscovered.hindiDub || [],
            koreanDub: externalDiscovered.koreanDub || [],
            embed: externalDiscovered.embed || [],
          };

    for (const [catKey, items] of Object.entries(extByCat)) {
      for (const extItem of items || []) {
        if (extItem.downloads) recordDownloads(extItem.downloads);
        addToCategory(catKey, {
          id: extItem.id,
          name: extItem.name,
          category: extItem.category || catKey,
          provider: extItem.provider,
          railwaySource: 'external',
          type: extItem.type,
          lang: extItem.lang,
          playbackType: extItem.playbackType,
          isAv: true,
          status: 'ready',
          tag: extItem.tag,
          embedUrl: extItem.embedUrl || null,
          streamUrl: extItem.directStreamUrl || extItem.embedUrl || null,
          downloadUrl: extItem.downloadUrl || null,
          downloads: extItem.downloads,
        });
      }
    }

    // ------------------ 6. ANIVEXA API 2 SERVERS (ALL LANGUAGES, ZERO OVERWRITE) ------------------
    const avxByCat: Record<string, any[]> =
      anivexaDiscovered.byCategory && Object.keys(anivexaDiscovered.byCategory).length > 0
        ? anivexaDiscovered.byCategory
        : {
            sub: anivexaDiscovered.sub || [],
            englishDub: anivexaDiscovered.englishDub || [],
            hindiDub: anivexaDiscovered.hindiDub || [],
            koreanDub: anivexaDiscovered.koreanDub || [],
            embed: anivexaDiscovered.embed || [],
          };

    for (const [catKey, items] of Object.entries(avxByCat)) {
      for (const avxItem of items || []) {
        if (!avxItem || isPlaceholderAnivexaName(avxItem.name)) continue;
        if (avxItem.downloads) {
          recordDownloads(avxItem.downloads, { type: avxItem.type, lang: avxItem.lang, serverName: avxItem.name });
        }
        addToCategory(catKey, { ...avxItem, category: avxItem.category || catKey });
      }
    }

    // ------------------ 7. RENIME API 3 (AnimeSalt, WatchAnimeWorld, Tooniboy — Multi-Audio + Regional Dubs + Embeds) ------------------
    const renimeItems = Array.isArray(renimeDiscovered?.items) ? renimeDiscovered.items : [];
    for (const rItem of renimeItems) {
      if (!rItem || !rItem.name) continue;
      addToCategory(rItem.category || 'unknownAudio', rItem as CategorizedServerItem);
    }

    // ------------------ 8. ZANIX ANIME API 4 (Per-Episode SUB/DUB/RAW + R-Cloud, Z-Cloud, VidPlay & T-Cloud) ------------------
    const appendZanixServers = (list: any[], targetCat: 'sub' | 'englishDub' | 'raw') => {
      for (const zSrv of list || []) {
        if (!zSrv || !zSrv.name) continue;
        const rawCat = targetCat === 'raw' ? 'raw' : (zSrv.category || (targetCat === 'sub' ? 'sub' : 'dub'));
        const encodedProvider = `zanix:${zSrv.resolver || zSrv.serverId || 'r-cloud'}:${rawCat}:${zSrv.episodeId || ''}`;
        if (targetCat === 'raw') {
          const isCf = Boolean(zSrv.cloudflareProtected);
          const isDirect = !isCf && Boolean(zSrv.playableDirect);
          const rawLang =
            typeof zSrv.lang === 'string' && zSrv.lang.trim() ? zSrv.lang.trim().toLowerCase() : 'unknown';
          const tagLabel = isCf
            ? 'CF-Iframe RAW'
            : zSrv.resolver === 't-cloud'
            ? isDirect
              ? 'T-Cloud RAW'
              : 'T-Cloud RAW Embed'
            : isDirect
            ? 'Zanix RAW'
            : 'Zanix RAW Embed';
          addToCategory('raw', {
            id: zSrv.id,
            name: zSrv.name,
            category: 'raw',
            provider: encodedProvider,
            railwaySource: 'zanix',
            railwayServerName: zSrv.serverId || zSrv.resolver || zSrv.name,
            type: 'raw',
            lang: rawLang,
            playbackType: isDirect ? 'hls' : 'iframe',
            isAv: isDirect,
            status: isCf ? 'cloudflare_protected' : (zSrv.status || 'ready'),
            tag: tagLabel,
            embedUrl: zSrv.embedUrl || null,
            streamUrl: null,
            ...(zSrv.language ? { audioLanguage: zSrv.language } : {}),
            ...(zSrv.languageCode ? { languageCode: zSrv.languageCode } : {}),
            ...(zSrv.languageLabel ? { languageLabel: zSrv.languageLabel } : {}),
          });
          continue;
        }
        if (zSrv.cloudflareProtected || !zSrv.playableDirect) {
          // Strictly never expose Cloudflare-protected iframe servers as direct playable HLS/MP4 streams.
          // Non-Cloudflare Zanix iframe servers (Z-Cloud, VidPlay) resolve on demand via aniVaultResolveServer -> zanixResolveSources.
          const isCf = Boolean(zSrv.cloudflareProtected);
          const isResolvableZanixEmbed =
            !isCf && (zSrv.resolver === 'z-cloud' || zSrv.resolver === 'vidplay' || Boolean(zSrv.embedUrl));
          if (zSrv.embedUrl || isResolvableZanixEmbed) {
            addToCategory('embed', {
              id: `${zSrv.id}-${isCf ? 'cf-embed' : 'embed'}`,
              name: zSrv.name,
              category: 'embed',
              provider: encodedProvider,
              railwaySource: 'zanix',
              railwayServerName: zSrv.serverId || zSrv.resolver || zSrv.name,
              type: targetCat === 'sub' ? 'sub' : 'dub',
              lang: targetCat === 'sub' ? 'japanese' : 'english',
              playbackType: 'iframe',
              isAv: false,
              status: isCf ? 'cloudflare_protected' : 'ready',
              tag: isCf ? 'CF-Iframe' : 'Zanix Embed',
              embedUrl: zSrv.embedUrl || null,
            });
          }
          continue;
        }
        const effectiveCat = zSrv.isMultiAudio === true ? 'multiAudio' : targetCat;
        const badgeTag =
          zSrv.isMultiAudio === true
            ? 'Zanix Multi-Audio'
            : zSrv.resolver === 'r-cloud'
            ? 'R-Cloud'
            : zSrv.resolver === 't-cloud'
            ? 'T-Cloud'
            : 'Zanix HLS';
        addToCategory(effectiveCat, {
          id: zSrv.id,
          name: zSrv.name,
          category: effectiveCat,
          provider: encodedProvider,
          railwaySource: 'zanix',
          railwayServerName: zSrv.serverId || zSrv.resolver || zSrv.name,
          type: effectiveCat === 'sub' ? 'sub' : 'dub',
          lang: effectiveCat === 'sub' ? 'japanese' : 'english',
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: badgeTag,
          embedUrl: zSrv.embedUrl || null,
        });
      }
    };
    appendZanixServers(zanixDiscovered?.sub || [], 'sub');
    appendZanixServers(zanixDiscovered?.dub || [], 'englishDub');
    appendZanixServers((zanixDiscovered as any)?.raw || [], 'raw');

    // Promote explicitly-tagged non-generic language streams from embed / englishDub / sub without coercing untagged entries to English
    for (const candidate of [
      ...(categoriesMap.embed || []),
      ...(categoriesMap.englishDub || []),
      ...(categoriesMap.sub || []),
    ]) {
      const isGenericEmbed =
        candidate.category === 'embed' &&
        (String(candidate.provider || '').includes(':embed:generic') ||
          (!candidate.lang && !candidate.type));
      if (isGenericEmbed) continue;

      const detected = detectLanguageFromSignals({
        name: candidate.name,
        audioLanguage: candidate.audioLanguage,
        audioLang: candidate.audioLang,
        audioLabel: candidate.audioLabel,
        detectedLanguage: candidate.detectedLanguage,
        audioTrack: candidate.audioTrack,
        audioLanguages: candidate.audioLanguages,
        isMultiAudio: candidate.isMultiAudio,
        lang: candidate.lang,
        tag: candidate.tag,
        category: candidate.category === 'embed' ? undefined : candidate.category,
        streamUrl: candidate.streamUrl,
        playbackType: candidate.playbackType,
      }, { hintCategory: 'unknownAudio', defaultType: candidate.type === 'sub' ? 'sub' : 'dub' });
      if (
        detected.category !== 'sub' &&
        detected.category !== 'embed' &&
        detected.category !== 'unknownAudio' &&
        detected.category !== candidate.category
      ) {
        if (candidate.category === 'sub' && detected.lang === 'japanese') continue;
        const targetBucket = categoriesMap[detected.category] || [];
        const provRoot = (p?: string) => String(p || '').toLowerCase().split(':').slice(0, 2).join(':');
        const candRoot = provRoot(candidate.provider);
        const hasSameSubProviderHls =
          candidate.playbackType === 'iframe' &&
          candRoot &&
          targetBucket.some(
            (x) =>
              x.playbackType !== 'iframe' &&
              provRoot(x.provider) === candRoot &&
              String(x.railwayServerName || x.name || '').toLowerCase() ===
                String(candidate.railwayServerName || candidate.name || '').toLowerCase()
          );
        if (hasSameSubProviderHls) continue;
        addToCategory(detected.category, {
          ...candidate,
          id: candidate.id.startsWith('embed-') ? candidate.id.replace(/^embed-/, '') : candidate.id,
          category: detected.category,
          lang: detected.lang,
          type: 'dub',
        });
      }
    }

    // Inspect unknownAudio direct .m3u8 HLS manifests (#EXT-X-MEDIA:TYPE=AUDIO) to promote real audio languages cleanly
    const probeStart = Date.now();
    const initialUnknownHls = (categoriesMap.unknownAudio || []).filter(
      (item) => item.playbackType === 'hls' && (item.rawHlsUrl || item.streamUrl)
    );
    const probeTargetPairs = new Map<string, { m3u8Url: string; referer: string | null }>();
    for (const item of initialUnknownHls) {
      if (probeTargetPairs.size >= 6) break;
      const { m3u8Url, referer } = extractRawM3u8TargetAndRef(item.streamUrl, item.rawHlsUrl);
      if (m3u8Url && !probeTargetPairs.has(m3u8Url)) {
        probeTargetPairs.set(m3u8Url, { m3u8Url, referer });
      }
    }

    let promotedFromM3u8 = 0;
    if (probeTargetPairs.size > 0) {
      const probeEntries = await Promise.all(
        Array.from(probeTargetPairs.values()).map(async ({ m3u8Url, referer }) => ({
          m3u8Url,
          referer,
          res: await probeM3u8AudioTracksSafely(m3u8Url, referer, 2000),
        }))
      );
      const probeByUrl = new Map(probeEntries.map((p) => [p.m3u8Url, p]));
      const replacedUnknownIds = new Set<string>();

      for (const unkItem of initialUnknownHls) {
        const { m3u8Url, referer } = extractRawM3u8TargetAndRef(unkItem.streamUrl, unkItem.rawHlsUrl);
        if (!m3u8Url) continue;
        const probe = probeByUrl.get(m3u8Url);
        if (!probe || !probe.res.ok || probe.res.tracks.length === 0) continue;

        const concreteTracks: Array<{ lang: string; category: string; shortLabel: string; type: 'sub' | 'dub'; audioLang: string; audioLabel: string }> = [];
        const seenTrackLangs = new Set<string>();
        for (const tr of probe.res.tracks) {
          const det = detectLanguageFromSignals(
            { audioLang: tr.lang, audioLabel: tr.name, lang: tr.lang, name: tr.name },
            { defaultType: unkItem.type === 'sub' ? 'sub' : 'dub' }
          );
          if (!det.lang || det.lang === 'unknown' || det.lang === 'multi' || seenTrackLangs.has(det.lang)) continue;
          seenTrackLangs.add(det.lang);
          concreteTracks.push({
            lang: det.lang,
            category: det.category,
            shortLabel: det.shortLabel,
            type: det.type,
            audioLang: tr.lang,
            audioLabel: tr.name,
          });
        }

        if (concreteTracks.length > 0) {
          replacedUnknownIds.add(unkItem.id);
          const baseCleanName = unkItem.name
            .replace(/\s*\((?:[^)]*?\bunknown\b[^)]*|\s*)\)\s*/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'Stream';
          for (const ct of concreteTracks) {
            promotedFromM3u8++;
            const labeledName = baseCleanName.toLowerCase().includes(ct.shortLabel.toLowerCase())
              ? baseCleanName
              : `${baseCleanName} (${ct.shortLabel})`;
            addToCategory(ct.category, {
              ...unkItem,
              id: `${unkItem.id}-${ct.lang}`,
              name: labeledName,
              category: ct.category,
              type: ct.type,
              lang: ct.lang,
              detectedLanguage: ct.lang,
              audioLang: ct.audioLang || unkItem.audioLang,
              audioLabel: ct.audioLabel || unkItem.audioLabel,
              streamUrl: buildLocalHlsProxyUrl(m3u8Url, referer || '', ct.lang),
              rawHlsUrl: m3u8Url,
            });
          }
          if (concreteTracks.length >= 2) {
            const multiLangs = concreteTracks.map((c) => c.lang);
            addToCategory('multiAudio', {
              ...unkItem,
              id: `${unkItem.id}-multi`,
              name: `${baseCleanName} Multi-Audio (${concreteTracks.length} Tracks)`,
              category: 'multiAudio',
              type: 'dub',
              lang: 'multi',
              detectedLanguage: 'multi',
              audioLanguages: multiLangs,
              isMultiAudio: true,
              streamUrl: buildLocalHlsProxyUrl(m3u8Url, referer || '', multiLangs[0]),
              rawHlsUrl: m3u8Url,
            });
          }
        }
      }

      if (replacedUnknownIds.size > 0 && Array.isArray(categoriesMap.unknownAudio)) {
        categoriesMap.unknownAudio = categoriesMap.unknownAudio.filter((it) => !replacedUnknownIds.has(it.id));
      }
      providerDiagnostics.m3u8Probe = {
        status: promotedFromM3u8 > 0 ? 'ok' : 'empty',
        elapsedMs: Date.now() - probeStart,
        count: promotedFromM3u8,
      };
    } else {
      providerDiagnostics.m3u8Probe = {
        status: 'skipped',
        elapsedMs: 0,
        count: 0,
      };
    }

    const { raw: rawListForSeparation, ...categoriesWithoutRaw } = categoriesMap;
    const rawList = Array.isArray(rawListForSeparation) ? rawListForSeparation : [];
    const dubGroups = buildDubGroupsFromCategories(categoriesWithoutRaw);
    const availableDubs = dubGroups.map((g) => g.category);
    const hasDub = dubGroups.some((g) => g.type === 'dub' && g.items.length > 0);
    const subList = categoriesMap.sub || [];
    const englishDubList = categoriesMap.englishDub || [];
    const hindiDubList = categoriesMap.hindiDub || [];
    const koreanDubList = categoriesMap.koreanDub || [];
    const multiAudioList = categoriesMap.multiAudio || [];
    const unknownAudioList = categoriesMap.unknownAudio || [];
    const embedList = categoriesMap.embed || [];

    const mappedDubGroups = dubGroups.map((g) => ({
      category: g.category,
      lang: g.lang,
      label: g.label,
      shortLabel: g.shortLabel,
      type: g.type,
      count: g.items.length,
    }));

    const isIncomplete = incompleteProviders.size > 0;
    const basePayload = {
      animeTitle,
      englishTitle: aliasResult.englishTitle || undefined,
      romajiTitle: resolved?.romajiTitle || aliasResult.romajiTitle || undefined,
      japaneseTitle: aliasResult.japaneseTitle || resolved?.japaneseTitle || undefined,
      alternateTitles: wawTitleCandidates,
      format: isMovie ? 'Movie' : (aliasResult.format || resolved?.format || callerFormatHint || undefined),
      anilistId: alId,
      malId,
      episode: ep,
      activeType,
      renimeConnected: Boolean(renimeDiscovered?.connected),
      zanixConnected: Boolean(zanixDiscovered?.connected),
      partial: isIncomplete,
      ...(isIncomplete ? { incompleteProviders: Array.from(incompleteProviders) } : {}),
      providerDiagnostics,
      hasSub: subList.length > 0,
      hasEnglishDub: englishDubList.length > 0,
      hasDub,
      hasHindiDub: hindiDubList.length > 0,
      hasKoreanDub: koreanDubList.length > 0,
      hasTamilDub: (categoriesMap.tamilDub || []).length > 0,
      hasTeluguDub: (categoriesMap.teluguDub || []).length > 0,
      hasMalayalamDub: (categoriesMap.malayalamDub || []).length > 0,
      hasKannadaDub: (categoriesMap.kannadaDub || []).length > 0,
      hasBengaliDub: (categoriesMap.bengaliDub || []).length > 0,
      hasMultiAudio: multiAudioList.length > 0 || Boolean(renimeDiscovered?.hasMultiAudio),
      hasUnknownAudio: unknownAudioList.length > 0,
      hasRaw: rawList.length > 0,
      rawCount: rawList.length,
      hasEmbed: embedList.length > 0,
      availableDubs,
      dubGroups: mappedDubGroups,
      dubLanguageGroups: mappedDubGroups,
      hindiStatus: null,
      episodeDownloads,
      categories: {
        ...categoriesMap,
        hls:
          activeType === 'sub'
            ? subList.filter((s) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4')
            : englishDubList.filter((s) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4'),
      },
    };

    // Never cache a partial timeout/failure payload as a complete 180s result
    if (!isIncomplete) {
      setCache(catCacheKey, basePayload, 180);
    }
    return basePayload;
  })().finally(() => {
    categorizedInFlight.delete(catCacheKey);
  });

  categorizedInFlight.set(catCacheKey, buildPromise);
  const res = await buildPromise;
  return applyActiveTypeToCategorizedPayload(res, activeType);
}

/** Lightweight playability probe used ONLY during automatic cross-API failover (never rejects healthy timeouts or valid iframes). */
async function verifyPlayableStreamResult(candidate: any): Promise<boolean> {
  if (!candidate || candidate.unavailable) return false;
  const rawUrl = String(candidate.streamUrl || '').trim();
  if (!rawUrl) return false;
  if (candidate.playbackMode === 'iframe') return true;

  let targetUrl = rawUrl;
  if (rawUrl.startsWith('/api/anivault/proxy/hls')) {
    try {
      const u = new URL(rawUrl, 'http://localhost');
      const inner = u.searchParams.get('url');
      if (inner && /^https?:\/\//i.test(inner)) targetUrl = inner;
      else return true;
    } catch {
      return true;
    }
  } else if (!/^https?:\/\//i.test(targetUrl)) {
    return true;
  }

  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Range: 'bytes=0-255',
      },
      signal: AbortSignal.timeout(2500),
    });
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    let sample = '';
    if (res.body) {
      try {
        const reader = res.body.getReader();
        let readTimer: ReturnType<typeof setTimeout> | null = null;
        const r = await Promise.race([
          reader.read().finally(() => {
            if (readTimer) clearTimeout(readTimer);
          }),
          new Promise<{ value?: Uint8Array }>((resolve) => {
            readTimer = setTimeout(() => resolve({}), 800);
          }),
        ]);
        if (r?.value) sample = Buffer.from(r.value.slice(0, 128)).toString('utf8').trimStart().toLowerCase();
        await reader.cancel().catch(() => {});
      } catch {}
    }
    if (res.status >= 400 && res.status !== 403 && res.status !== 405) return false;
    if (sample.startsWith('<!doctype') || sample.startsWith('<html')) return false;
    if (ct.includes('text/html') && !sample.startsWith('#extm3u')) return false;
    return true;
  } catch {
    return true;
  }
}

export function validateDirectEmbedFallbackRequest(input: {
  embedUrl: string | null;
  alId?: number | null;
  malId?: number | null;
  animeTitle?: string | null;
  safeCallerTitle?: string | null;
  ep: number;
  serverId?: string | null;
  serverName?: string | null;
  provider?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const safeUrl = extractSafeHttpUrl(input.embedUrl);
  if (!safeUrl) {
    return { ok: false, error: 'Direct embed URL is missing or invalid.' };
  }

  const rawProv = String(input.provider || '').trim();
  const rawServerId = String(input.serverId || '').trim();
  const rawServerName = String(input.serverName || '').trim();
  const lowCombined = `${safeUrl} ${rawProv} ${rawServerName} ${rawServerId}`.toLowerCase();
  if (
    /\b(gdmirror|gd_mirror|gd-mirror|upns|cloudy)\b/i.test(lowCombined) ||
    lowCombined.includes('drive.google') ||
    lowCombined.includes('docs.google') ||
    lowCombined.includes('error=224003')
  ) {
    return { ok: false, error: 'Selected embed host is broken or unsupported.' };
  }

  const hasAnimeIdentity = Boolean(
    input.alId ||
      input.malId ||
      (input.safeCallerTitle && !isPlaceholderTitleHint(input.safeCallerTitle)) ||
      (input.animeTitle && !isPlaceholderTitleHint(input.animeTitle))
  );
  if (!hasAnimeIdentity) {
    return { ok: false, error: 'Cannot verify anime identity for direct embed stream.' };
  }

  const epNum = Number(input.ep);
  if (!Number.isFinite(epNum) || !Number.isInteger(epNum) || epNum < 1) {
    return { ok: false, error: 'Cannot verify episode number for direct embed stream.' };
  }

  const isBadToken = (val: string) =>
    !val ||
    isPlaceholderTitleHint(val) ||
    /^(?:unknown|undefined|null|none|n\/a|embed|embed\s*server|server|anivexa(?:\s+api)?\s+unknown|api\s+unknown)$/i.test(
      val.trim()
    );

  if (isBadToken(rawProv)) {
    return { ok: false, error: 'Selected embed server is missing a valid provider identity.' };
  }
  if (isBadToken(rawServerId) && isBadToken(rawServerName)) {
    return { ok: false, error: 'Selected embed server is missing a valid server identity.' };
  }

  return { ok: true };
}

export async function aniVaultResolveServerStream(params: {
  id?: string;
  serverId?: string;
  serverName?: string;
  provider?: string;
  category?: string;
  lang?: string;
  title?: string;
  aliases?: string[];
  format?: string;
  malId?: number;
  anilistId?: number;
  ep: number;
  type: 'sub' | 'dub' | 'raw';
  embedUrl?: string;
  streamUrl?: string;
  downloadUrl?: string;
}) {
  const ep = Math.max(1, Number(params.ep) || 1);
  const category = String(params.category || '').trim();
  const isRawCategoryOrType = params.type === 'raw' || category.toLowerCase() === 'raw';

  // Enforce exact language matching based on category & lang across ALL languages (keep RAW strictly isolated)
  const hasExplicitLangHint = !isRawCategoryOrType && Boolean((params.lang && params.lang.trim()) || (category && category !== 'embed' && category !== 'hls'));
  const detectedReq = detectLanguageFromSignals(
    { lang: params.lang, category: category === 'embed' || category === 'hls' || isRawCategoryOrType ? undefined : category },
    { defaultType: params.type === 'dub' ? 'dub' : 'sub' }
  );
  const requestedLang = hasExplicitLangHint ? detectedReq.lang : '';
  const type: 'sub' | 'dub' = requestedLang
    ? (requestedLang === 'japanese' ? 'sub' : 'dub')
    : (params.type === 'sub' ? 'sub' : 'dub');

  const rawCallerTitle = String(params.title || '').trim();
  const safeCallerTitle = isPlaceholderTitleHint(rawCallerTitle) ? '' : rawCallerTitle;
  const callerFormatHint = params.format ? String(params.format).trim() : '';
  const hintAlId =
    params.anilistId && Number.isFinite(params.anilistId)
      ? Number(params.anilistId)
      : params.id && /^\d+$/.test(String(params.id))
      ? Number(params.id)
      : null;
  const hintMalId = params.malId && Number.isFinite(params.malId) ? Number(params.malId) : null;

  const [resolved, preAliases] = await Promise.all([
    resolveAnimeIdentifiers({
      id: params.id,
      title: safeCallerTitle || undefined,
      aliases: params.aliases,
      malId: params.malId,
      anilistId: params.anilistId,
      format: callerFormatHint || undefined,
    }),
    hintAlId || hintMalId
      ? fetchTitleAliasesAndFormat(hintAlId, hintMalId, safeCallerTitle)
      : Promise.resolve(null),
  ]);

  const alId = resolved?.anilistId ?? params.anilistId ?? null;
  const malId = resolved?.malId ?? params.malId ?? null;
  const animeTitle = (!isPlaceholderTitleHint(resolved?.title) ? resolved?.title : null) || safeCallerTitle || '';
  const {
    titles: aliasTitles,
    isMovie: aliasIsMovie,
    englishTitle: aliasEnglishTitle,
    romajiTitle: aliasRomajiTitle,
    japaneseTitle: aliasJapaneseTitle,
    format: aliasFormat,
  } =
    preAliases && (alId === hintAlId || malId === hintMalId) && preAliases.titles.length > 0
      ? preAliases
      : await fetchTitleAliasesAndFormat(alId, malId, animeTitle);

  const isMovie = aliasIsMovie || normalizeAnimeFormat(resolved?.format || callerFormatHint) === 'MOVIE';
  const expectedFmt = isMovie ? 'MOVIE' : (aliasFormat || resolved?.format || callerFormatHint || undefined);
  const wawTitleCandidates = Array.from(
    new Set(
      [
        animeTitle,
        resolved?.romajiTitle || '',
        resolved?.japaneseTitle || '',
        ...(Array.isArray(resolved?.aliases) ? resolved.aliases : []),
        ...(Array.isArray(params.aliases) ? params.aliases : []),
        ...aliasTitles,
      ]
        .filter((t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t))
        .map((t) => t.trim())
    )
  );

  const hasExplicitCallerTitle = Boolean(safeCallerTitle);
  const expNormFmt = normalizeAnimeFormat(callerFormatHint);
  const resolvedNormFmt = normalizeAnimeFormat(expectedFmt);
  if (expNormFmt && resolvedNormFmt && expNormFmt !== resolvedNormFmt && (expNormFmt === 'MOVIE' || resolvedNormFmt === 'MOVIE')) {
    return {
      unavailable: true,
      error: `Requested format (${callerFormatHint}) conflicts with target AniList/MAL format (${expectedFmt}).`,
    };
  }
  if (hasExplicitCallerTitle && (alId || malId)) {
    const authoritativeTitles = Array.from(
      new Set(
        [
          resolved?.title,
          resolved?.romajiTitle,
          resolved?.japaneseTitle,
          aliasJapaneseTitle,
          ...wawTitleCandidates,
        ]
          .filter((t): t is string => typeof t === 'string' && !isPlaceholderTitleHint(t))
          .map((t) => t.trim())
      )
    );
    const idExplicitlyMatched = Boolean((params.anilistId && alId && params.anilistId === alId) || (params.malId && malId && params.malId === malId));
    const matchesAuthTitle =
      authoritativeTitles.length === 0 ||
      authoritativeTitles.some((t) =>
        titlesRoughlyMatch(safeCallerTitle, t, { formatA: callerFormatHint || undefined, formatB: expectedFmt })
      );
    // Reject mismatched title unless explicit ID matched cleanly and caller passed another script/language title that AniList may not list in synonyms
    const callerHasCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(safeCallerTitle);
    const authHasMatchingCjk = authoritativeTitles.some((t) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(t));
    if (!matchesAuthTitle && !(idExplicitlyMatched && callerHasCjk && !authHasMatchingCjk)) {
      return {
        unavailable: true,
        error: `Requested anime "${safeCallerTitle}" does not match target AniList/MAL ID (${alId || malId}).`,
      };
    }
  }

  const wawInput = { titles: wawTitleCandidates, title: animeTitle, isMovie };
  const ctxCheck = { alId, malId, ep, titles: wawTitleCandidates, format: expectedFmt };
  const streamIdentity = {
    episode: ep,
    anilistId: alId,
    malId,
    animeTitle,
    title: animeTitle,
    englishTitle: aliasEnglishTitle || undefined,
    romajiTitle: resolved?.romajiTitle || aliasRomajiTitle || undefined,
    japaneseTitle: aliasJapaneseTitle || resolved?.japaneseTitle || undefined,
    alternateTitles: wawTitleCandidates,
    format: isMovie ? 'Movie' : (aliasFormat || resolved?.format || callerFormatHint || undefined),
  };

  const rawServerId = String(params.serverId || '').trim().toLowerCase();
  let provRaw = String(params.provider || '').trim();

  // Direct embed server shortcut when embedUrl is explicitly requested on an embed category server
  const passedEmbedUrl = extractSafeHttpUrl(params.embedUrl);
  const passedStreamUrl =
    typeof params.streamUrl === 'string' && params.streamUrl.trim().startsWith('/api/anivault/proxy/hls')
      ? params.streamUrl.trim()
      : extractSafeHttpUrl(params.streamUrl);
  const passedDownloadUrl = extractSafeHttpUrl(params.downloadUrl);
  if (category === 'embed' || provRaw.includes(':embed:')) {
    const embedValidation = validateDirectEmbedFallbackRequest({
      embedUrl: passedEmbedUrl,
      alId,
      malId,
      animeTitle,
      safeCallerTitle,
      ep: params.ep,
      serverId: params.serverId,
      serverName: params.serverName,
      provider: provRaw,
    });
    if (embedValidation.ok && passedEmbedUrl) {
      const cleanCallerServerName = sanitizeAnivexaServerLabel(params.serverName || '', provRaw || rawServerId);
      const derivedEmbedName =
        cleanCallerServerName && !/^anivexa\s*api$/i.test(cleanCallerServerName)
          ? cleanCallerServerName
          : rawServerId.includes('zoko')
          ? 'ZokoAnime Embed'
          : rawServerId.includes('babastream')
          ? 'BabaStream'
          : rawServerId.includes('abyss')
          ? 'Abyss Embed'
          : 'Embed Server';
      return {
        ...streamIdentity,
        serverId: params.serverId || undefined,
        streamUrl: passedEmbedUrl,
        embedUrl: passedEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'iframe' as const,
        serverName: derivedEmbedName,
        provider: provRaw || rawServerId,
        subtitles: [],
        detectedLanguage: requestedLang || (type === 'dub' ? 'english' : 'japanese'),
      };
    }
    if (!embedValidation.ok && passedEmbedUrl) {
      return {
        unavailable: true,
        error: embedValidation.error,
      };
    }
  }

  // -2. Zanix Anime API 4 (R-Cloud, T-Cloud, Per-Episode SUB/DUB with Cloudflare-Iframe & DUB->SUB guards)
  if (provRaw.startsWith('zanix:') || rawServerId.startsWith('zanix-')) {
    const parts = provRaw.split(':');
    const resolverHint = parts[1] || rawServerId.replace(/^zanix-/, '').split('-')[0] || 'r-cloud';
    const rawPartCat = (parts[2] || '').toLowerCase();
    const catHint: 'sub' | 'dub' | 'raw' =
      rawPartCat === 'raw' || isRawCategoryOrType
        ? 'raw'
        : (rawPartCat || type) === 'dub'
        ? 'dub'
        : 'sub';
    let zanixEpisodeId = parts.slice(3).join(':').trim();

    if (!zanixEpisodeId) {
      const disc = await discoverZanixServersForEpisode({
        anilistId: alId,
        malId,
        title: animeTitle,
        titles: wawTitleCandidates,
        format: expectedFmt,
        ep,
      }).catch(() => ({ connected: false, animeId: null, episodeId: null, sub: [], dub: [], raw: [] }));
      zanixEpisodeId = disc.episodeId || '';
    }

    if (!zanixEpisodeId) {
      return {
        unavailable: true,
        error: `Zanix episode mapping unavailable for Episode ${ep}.`,
      };
    }

    const zRes = await zanixResolveSources({
      episodeId: zanixEpisodeId,
      server: resolverHint,
      resolver: resolverHint,
      category: catHint,
      serverName: params.serverName,
    });

    if (!zRes.ok || zRes.unavailable || !zRes.streamUrl) {
      return {
        unavailable: true,
        cloudflareProtected: Boolean(zRes.cloudflareProtected),
        dubUnavailable: Boolean(zRes.dubUnavailable),
        rawUnavailable: Boolean(zRes.rawUnavailable),
        error: zRes.error || `Zanix server (${params.serverName || resolverHint}) is unavailable for Episode ${ep}.`,
      };
    }

    return {
      ...streamIdentity,
      serverId: params.serverId || undefined,
      streamUrl: zRes.streamUrl,
      m3u8: zRes.playbackMode === 'hls' ? zRes.rawStreamUrl || null : null,
      embedUrl: zRes.embedUrl || null,
      downloadUrl: passedDownloadUrl,
      playbackMode: zRes.playbackMode || (catHint === 'raw' ? ('iframe' as const) : ('hls' as const)),
      serverName: zRes.serverName || params.serverName || 'Zanix HD',
      provider: zRes.provider || provRaw,
      subtitles: filterValidSubtitles(zRes.subtitles || []),
      audioTracks: zRes.audioTracks || [],
      detectedLanguage:
        zRes.detectedLanguage ||
        (catHint === 'raw' ? 'unknown' : catHint === 'dub' ? 'english' : 'japanese'),
      ...(zRes.languageCode ? { languageCode: zRes.languageCode } : {}),
      ...(zRes.languageLabel ? { languageLabel: zRes.languageLabel } : {}),
      intro: zRes.intro || undefined,
      outro: zRes.outro || undefined,
    };
  }

  // -1. ReNime API 3 (AnimeSalt, WatchAnimeWorld, Tooniboy — HLS Multi-Audio + Direct Embeds)
  if (
    provRaw.startsWith('renime:') ||
    rawServerId.startsWith('renime-') ||
    (!provRaw && !rawServerId && category === 'multiAudio')
  ) {
    if (passedStreamUrl && (passedStreamUrl.includes('.m3u8') || passedStreamUrl.includes('/proxy/hls'))) {
      const targetLang = requestedLang || (type === 'sub' ? 'japanese' : 'english');
      const finalStream = passedStreamUrl.startsWith('/api/anivault/proxy/hls')
        ? passedStreamUrl
        : buildRenimeHlsProxyUrl(passedStreamUrl, targetLang);
      return {
        ...streamIdentity,
        streamUrl: finalStream,
        m3u8: passedStreamUrl.startsWith('http') ? passedStreamUrl : null,
        embedUrl: passedEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'hls' as const,
        serverName: params.serverName || 'ReNime HD',
        provider: provRaw || 'renime',
        subtitles: [],
        detectedLanguage: targetLang || 'multi',
      };
    }

    const renimeData = await getRenimeEpisodeSources({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      season: extractSeasonFromTitle(animeTitle || wawTitleCandidates[0] || ''),
      isMovie,
    }).catch(() => ({ connected: false, items: [], hasMultiAudio: false }));

    const matchItem =
      renimeData.items.find((item) => item.id.toLowerCase() === rawServerId) ||
      renimeData.items.find(
        (item) =>
          (category === 'multiAudio' && item.category === 'multiAudio') ||
          (provRaw && item.provider.toLowerCase() === provRaw.toLowerCase() && item.category === category)
      ) ||
      renimeData.items.find((item) => requestedLang && item.lang === requestedLang && item.playbackType === 'hls') ||
      renimeData.items.find((item) => requestedLang && item.lang === requestedLang) ||
      (category === 'multiAudio' ? renimeData.items.find((item) => item.category === 'multiAudio') : undefined);

    if (matchItem && (matchItem.streamUrl || matchItem.embedUrl)) {
      const isHls = matchItem.playbackType === 'hls';
      return {
        ...streamIdentity,
        streamUrl: matchItem.streamUrl || matchItem.embedUrl || '',
        m3u8: matchItem.rawHlsUrl || null,
        embedUrl: matchItem.embedUrl || null,
        downloadUrl: passedDownloadUrl,
        playbackMode: isHls ? ('hls' as const) : ('iframe' as const),
        serverName: matchItem.name,
        provider: matchItem.provider,
        subtitles: [],
        audioLanguages: matchItem.audioLanguages,
        detectedLanguage: matchItem.lang || requestedLang || 'english',
      };
    }
    if (provRaw.startsWith('renime:') || rawServerId.startsWith('renime-')) {
      return {
        unavailable: true,
        error: `ReNime server (${params.serverName || rawServerId}) is currently unavailable for Episode ${ep}.`,
      };
    }
  }

  // 0. Pluggable External Stream APIs & Additive Anivexa Backup Provider
  if (provRaw.startsWith('anivexa:') || rawServerId.startsWith('anivexa-')) {
    const avxProv = provRaw.startsWith('anivexa:')
      ? provRaw
      : `anivexa:${rawServerId.replace(/^anivexa-/, '').split('-')[0]}:${type}:${ep}:${requestedLang}`;
    const avxRes = await resolveAnivexaServer({
      provider: avxProv,
      serverId: params.serverId,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      format: expectedFmt,
      ep,
      type,
      lang: requestedLang,
    });
    if (avxRes) {
      return 'unavailable' in avxRes
        ? avxRes
        : { ...streamIdentity, ...avxRes, subtitles: filterValidSubtitles(avxRes.subtitles) };
    }
  }

  if (provRaw.startsWith('ext:')) {
    const extRes = await resolveExternalApiServer({
      provider: provRaw,
      serverId: params.serverId,
      category,
      lang: requestedLang,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      format: expectedFmt,
      ep,
    });
    if (extRes) {
      return 'unavailable' in extRes
        ? extRes
        : { ...streamIdentity, ...extRes, subtitles: filterValidSubtitles(extRes.subtitles) };
    }
  }

  // 0b. Retired legacy Emnex routes safely rejected when explicitly clicked; auto-pick falls through to API 1–3
  if (provRaw.startsWith('emnex:') || rawServerId.startsWith('emnex-')) {
    if (params.serverId) {
      return {
        unavailable: true,
        error: `Legacy server is no longer active. Please select an AniVault, Anivexa, or ReNime server.`,
      };
    }
    provRaw = '';
  }

  if (!provRaw && rawServerId) {
    if (rawServerId.startsWith('zephyrix-')) {
      provRaw = `zephyrix:${rawServerId.slice(9)}`;
    } else if (rawServerId.startsWith('abyss-') || rawServerId.startsWith('embed-abyss-')) {
      provRaw = `abyss:${rawServerId.replace(/^(embed-)?abyss-/, '')}`;
    } else if (rawServerId.startsWith('zokoanime-')) {
      const suffix = rawServerId.slice(10);
      provRaw = suffix === 'dub' ? 'zokoanime:english' : suffix === 'sub' ? 'zokoanime:japanese' : `zokoanime:${suffix}`;
    } else if (rawServerId.startsWith('desidub') || rawServerId.startsWith('embed-desidub')) {
      provRaw = 'desidub';
    } else if (rawServerId.startsWith('megaplay')) {
      provRaw = 'megaplay';
    } else if (rawServerId.startsWith('animeheaven-')) {
      provRaw = `animeheaven:${rawServerId.slice(12).replace(/-(sub|dub)$/, '')}`;
    } else if (rawServerId.startsWith('anikoto-')) {
      provRaw = `anikoto:${rawServerId.slice(8).replace(/-(sub|dub)$/, '')}`;
    }
  }

  // 1. DesiDub VIA API 1 (Hindi, Tamil, Telugu, Malayalam, Bengali, etc.)
  if (provRaw.startsWith('desidub') || rawServerId.startsWith('desidub')) {
    const desidubLang = requestedLang || 'hindi';
    const srvName = provRaw.includes(':') ? provRaw.split(':').slice(1).join(':') : '';
    if (alId || malId) {
      const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
      const srvParam = srvName ? `&server=${encodeURIComponent(srvName)}` : '';
      const desiReqType = desidubLang === 'japanese' ? 'sub' : 'dub';
      const watchRes = await aniVaultFetchJson<any>(
        `/api/watch?${idParam}&ep=${ep}&type=${desiReqType}&source=desidub${srvParam}`,
        { timeoutMs: 11000 }
      );
      if (
        watchRes.ok &&
        watchRes.data &&
        verifyUpstreamPayload(watchRes.data, ctxCheck) &&
        (watchRes.data.hlsProxyUrl || watchRes.data.mp4ProxyUrl || watchRes.data.m3u8 || watchRes.data.embedUrl)
      ) {
        const d = watchRes.data;
        const dls = extractDownloadsFromObject(d);
        const rawHls = d.hlsProxyUrl
          ? (d.hlsProxyUrl.startsWith('http')
              ? d.hlsProxyUrl
              : `${getAniVaultBaseUrl()}${d.hlsProxyUrl.startsWith('/') ? '' : '/'}${d.hlsProxyUrl}`)
          : (d.m3u8 || '');
        const rawMp4 = d.mp4ProxyUrl
          ? (d.mp4ProxyUrl.startsWith('http')
              ? d.mp4ProxyUrl
              : `${getAniVaultBaseUrl()}${d.mp4ProxyUrl.startsWith('/') ? '' : '/'}${d.mp4ProxyUrl}`)
          : (d.mp4 || '');
        const mode = d.playbackMode || (rawHls ? 'hls' : rawMp4 ? 'mp4' : 'iframe');
        const streamUrl = mode === 'hls' && rawHls
          ? buildLocalHlsProxyUrl(rawHls, d.hlsProxyUrl ? '' : (d.embedUrl || ''), desidubLang)
          : (rawMp4 || d.streamUrl || d.embedUrl || rawHls);
        return {
          ...streamIdentity,
          streamUrl,
          m3u8: d.m3u8 || null,
          mp4: rawMp4 || null,
          embedUrl: d.embedUrl || null,
          downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
          downloads: dls.length > 0 ? dls : undefined,
          playbackMode: mode,
          serverName: d.server || srvName || 'DesiDub',
          provider: `desidub:${d.server || srvName || desidubLang}`,
          subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
          detectedLanguage: desidubLang,
        };
      }
    }

    return {
      unavailable: true,
      error: `${getDubCategoryLabel(desidubLang)} server is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 2. ReNime API 3 fallback when zephyrix/abyss identifiers are queried
  if (provRaw.startsWith('zephyrix:') || provRaw.startsWith('abyss:')) {
    const rawToken = provRaw.split(':')[1] || requestedLang || (type === 'dub' ? 'english' : 'japanese');
    const reqSpec = getSpecForLangOrCategory(rawToken);
    const renimeData = await getRenimeEpisodeSources({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      season: extractSeasonFromTitle(animeTitle || wawTitleCandidates[0] || ''),
      isMovie,
    }).catch(() => ({ connected: false, items: [], hasMultiAudio: false }));

    const matchItem =
      renimeData.items.find((item) => rawToken === 'multi' && item.category === 'multiAudio') ||
      renimeData.items.find((item) => item.lang === reqSpec.lang && (provRaw.startsWith('abyss:') ? item.playbackType === 'iframe' : item.playbackType === 'hls')) ||
      renimeData.items.find((item) => item.lang === reqSpec.lang);

    if (matchItem && (matchItem.streamUrl || matchItem.embedUrl)) {
      const isHls = matchItem.playbackType === 'hls';
      return {
        ...streamIdentity,
        streamUrl: matchItem.streamUrl || matchItem.embedUrl || '',
        m3u8: matchItem.rawHlsUrl || null,
        embedUrl: matchItem.embedUrl || null,
        downloadUrl: passedDownloadUrl,
        playbackMode: isHls ? ('hls' as const) : ('iframe' as const),
        serverName: matchItem.name,
        provider: matchItem.provider,
        subtitles: [],
        audioLanguages: matchItem.audioLanguages,
        detectedLanguage: matchItem.lang || reqSpec.lang,
      };
    }

    return {
      unavailable: true,
      error: `${reqSpec.shortLabel} stream unavailable on ReNime for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 3b. Dedicated non-English dub fallback resolution (Hindi, Korean, Tamil, Telugu, Spanish, French, etc.) across API 3 -> External -> API 2
  if (requestedLang && requestedLang !== 'japanese' && requestedLang !== 'english') {
    const reqSpec = getSpecForLangOrCategory(requestedLang);
    const renimeData = await getRenimeEpisodeSources({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      season: extractSeasonFromTitle(animeTitle || wawTitleCandidates[0] || ''),
      isMovie,
    }).catch(() => ({ connected: false, items: [], hasMultiAudio: false }));

    const renimeLangMatch =
      renimeData.items.find((item) => item.lang === reqSpec.lang && item.playbackType === 'hls' && item.streamUrl) ||
      renimeData.items.find((item) => item.category === 'multiAudio' && Array.isArray(item.audioLanguages) && item.audioLanguages.includes(reqSpec.lang) && item.streamUrl) ||
      renimeData.items.find((item) => item.lang === reqSpec.lang && (item.streamUrl || item.embedUrl));

    if (renimeLangMatch && (renimeLangMatch.streamUrl || renimeLangMatch.embedUrl)) {
      const isHls = renimeLangMatch.playbackType === 'hls';
      const candidate = {
        ...streamIdentity,
        streamUrl: renimeLangMatch.streamUrl || renimeLangMatch.embedUrl || '',
        m3u8: renimeLangMatch.rawHlsUrl || null,
        embedUrl: renimeLangMatch.embedUrl || null,
        downloadUrl: passedDownloadUrl,
        playbackMode: isHls ? ('hls' as const) : ('iframe' as const),
        serverName: renimeLangMatch.name,
        provider: renimeLangMatch.provider,
        subtitles: [],
        audioLanguages: renimeLangMatch.audioLanguages,
        detectedLanguage: reqSpec.lang,
      };
      if (await verifyPlayableStreamResult(candidate)) return candidate;
    }

    const extDisc = await discoverExternalApiServers({
      id: params.id,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      isMovie,
    }).catch(() => ({ byCategory: {} as Record<string, any[]> }));
    const extList = (extDisc as any).byCategory?.[reqSpec.category] || [];
    for (const extItem of extList) {
      const extStream = await resolveExternalApiServer({
        provider: extItem.provider,
        serverId: extItem.id,
        category: reqSpec.category,
        lang: reqSpec.lang,
        anilistId: alId,
        malId,
        title: animeTitle,
        titles: wawTitleCandidates,
        format: expectedFmt,
        ep,
      });
      if (extStream && !('unavailable' in extStream) && extStream.streamUrl) {
        const candidate = { ...streamIdentity, ...extStream, subtitles: filterValidSubtitles(extStream.subtitles) };
        if (await verifyPlayableStreamResult(candidate)) return candidate;
      }
    }

    const avxLangFallback = await resolveAnivexaFallbackStream({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      format: expectedFmt,
      ep,
      preferredLang: reqSpec.lang,
    }).catch(() => null);
    if (avxLangFallback && avxLangFallback.streamUrl) {
      return { ...streamIdentity, ...avxLangFallback, subtitles: filterValidSubtitles(avxLangFallback.subtitles) };
    }
    return {
      unavailable: true,
      error: `${reqSpec.label} is not available for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 4. ZokoAnime VIA API 1 (HLS + Embed + Download)
  if (provRaw === 'zokoanime' || provRaw.startsWith('zokoanime:')) {
    if (!alId && !malId) {
      return { unavailable: true, error: 'Could not map anime ID for ZokoAnime.' };
    }
    const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
    const preferLang = type === 'dub' ? 'english' : 'japanese';
    const wantEmbedOnly = provRaw.includes(':embed');
    const zokoRes = await aniVaultFetchJson<any>(
      `/api/watch?${idParam}&ep=${ep}&type=${type}&source=zokoanime`,
      { timeoutMs: 6500, ttlSec: 300 }
    );
    const isZokoUsable = (res: any) =>
      Boolean(
        res?.ok &&
        !isDubRequestFallbackToSub(res, type) &&
        res?.data &&
        verifyUpstreamPayload(res.data, ctxCheck) &&
        (res.data.hlsProxyUrl || res.data.m3u8 || res.data.embedUrl)
      );

    const d: any = isZokoUsable(zokoRes) ? zokoRes.data : null;
    const zokoProxyBase = getAniVaultBaseUrl();

    if (d && (d.hlsProxyUrl || d.m3u8 || d.embedUrl)) {
      const dls = extractDownloadsFromObject(d);
      const dlUrl = dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl;
      if (wantEmbedOnly && d.embedUrl) {
        return {
          ...streamIdentity,
          streamUrl: d.embedUrl,
          m3u8: d.m3u8 || null,
          embedUrl: d.embedUrl,
          downloadUrl: dlUrl,
          downloads: dls.length > 0 ? dls : undefined,
          playbackMode: 'iframe',
          serverName: 'ZokoAnime Embed',
          provider: `zokoanime:embed:${preferLang}`,
          subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
          detectedLanguage: preferLang,
        };
      }
      const rawHls = d.hlsProxyUrl
        ? (d.hlsProxyUrl.startsWith('http')
            ? d.hlsProxyUrl
            : `${zokoProxyBase}${d.hlsProxyUrl.startsWith('/') ? '' : '/'}${d.hlsProxyUrl}`)
        : (d.m3u8 || '');
      const streamUrl = rawHls
        ? buildLocalHlsProxyUrl(rawHls, d.hlsProxyUrl ? '' : (d.embedUrl || ''), preferLang)
        : (d.embedUrl || '');
      return {
        ...streamIdentity,
        streamUrl,
        m3u8: d.m3u8 || null,
        embedUrl: d.embedUrl || null,
        downloadUrl: dlUrl,
        downloads: dls.length > 0 ? dls : undefined,
        playbackMode: rawHls ? 'hls' : 'iframe',
        serverName: 'ZokoAnime',
        provider: `zokoanime:${preferLang}`,
        subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
        intro: d.skip?.intro || d.intro || null,
        outro: d.skip?.outro || d.outro || null,
        detectedLanguage: preferLang,
      };
    }
    return {
      unavailable: true,
      error: zokoRes.error || `ZokoAnime (${type.toUpperCase()}) stream unavailable for Episode ${ep}.`,
    };
  }

  if (!alId && !malId) {
    return {
      unavailable: true,
      error: `Could not map "${animeTitle || params.id || 'anime'}" to AniList or MAL ID.`,
    };
  }

  const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
  const isExplicitServerRequest = Boolean(params.serverId);

  let source: 'anikoto' | 'megaplay' | 'animeheaven' = 'megaplay';
  let serverName = '';

  if (!provRaw || provRaw === 'megaplay') {
    source = 'megaplay';
  } else if (provRaw.startsWith('animeheaven:')) {
    source = 'animeheaven';
    serverName = provRaw.split(':').slice(1).join(':');
  } else if (provRaw.startsWith('anikoto:')) {
    source = 'anikoto';
    serverName = provRaw.split(':').slice(1).join(':');
  } else {
    source = 'anikoto';
    serverName = provRaw;
  }

  const preferLang = type === 'dub' ? 'english' : 'japanese';
  const formatResolvedHlsUrl = (d: any, proxyHostBase: string = getAniVaultBaseUrl()): string => {
    const rawHls = d.hlsProxyUrl
      ? (d.hlsProxyUrl.startsWith('http')
          ? d.hlsProxyUrl
          : `${proxyHostBase}${d.hlsProxyUrl.startsWith('/') ? '' : '/'}${d.hlsProxyUrl}`)
      : (d.m3u8 || '');
    if (rawHls && (d.playbackMode === 'hls' || d.hlsProxyUrl || d.m3u8) && d.playbackMode !== 'mp4' && d.playbackMode !== 'iframe') {
      return buildLocalHlsProxyUrl(rawHls, d.hlsProxyUrl ? '' : (d.embedUrl || ''), preferLang);
    }
    const rawMp4 = d.mp4ProxyUrl
      ? (d.mp4ProxyUrl.startsWith('http')
          ? d.mp4ProxyUrl
          : `${proxyHostBase}${d.mp4ProxyUrl.startsWith('/') ? '' : '/'}${d.mp4ProxyUrl}`)
      : (d.mp4 || '');
    return rawMp4 || d.streamUrl || d.embedUrl || rawHls;
  };

  // Call API 1 (AniVault)
  const srvParam = serverName
    ? `&server=${encodeURIComponent(serverName)}${isExplicitServerRequest ? '&strict=1' : ''}`
    : '';
  const watchPath = `/api/watch?${idParam}&ep=${ep}&type=${type}&source=${source}${srvParam}`;
  const watchRes = await aniVaultFetchJson<any>(
    watchPath,
    { timeoutMs: source === 'megaplay' ? 6500 : 8500 }
  );
  const resolvedProxyHost = getAniVaultBaseUrl();

  const hasValidWatchPayload = (res: any) => {
    if (!res?.ok || isDubRequestFallbackToSub(res, type) || !res?.data || !verifyUpstreamPayload(res.data, ctxCheck)) return false;
    const d = res.data;
    return Boolean(d.hlsProxyUrl || d.mp4ProxyUrl || d.streamUrl || d.m3u8 || d.embedUrl);
  };

  if (hasValidWatchPayload(watchRes)) {
    const d = watchRes.data;
    const streamUrl = formatResolvedHlsUrl(d, resolvedProxyHost);
    const dls = extractDownloadsFromObject(d);
    const rawSrvLabel = String(d.server || serverName || source).trim();
    const displaySrvLabel =
      source === 'anikoto' && /^hd-\d+$/i.test(rawSrvLabel)
        ? `${rawSrvLabel} (AniKoto)`
        : sanitizeAnivexaServerLabel(rawSrvLabel, source);
    const primaryResult = {
      ...streamIdentity,
      streamUrl,
      m3u8: d.m3u8 || null,
      mp4: d.mp4ProxyUrl || d.mp4 || null,
      embedUrl: d.embedUrl || null,
      downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
      downloads: dls.length > 0 ? dls : undefined,
      playbackMode: d.playbackMode || (d.hlsProxyUrl || d.m3u8 ? 'hls' : d.mp4ProxyUrl || d.mp4 ? 'mp4' : 'iframe'),
      serverName: displaySrvLabel,
      provider: source === 'anikoto' && (d.server || serverName) ? `anikoto:${d.server || serverName}` : source,
      availableServers: d.availableServers || [],
      subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
      intro: d.intro || null,
      outro: d.outro || null,
      detectedLanguage: preferLang,
    };
    if (isExplicitServerRequest || (await verifyPlayableStreamResult(primaryResult))) {
      return primaryResult;
    }
  }

  // Only perform automatic cross-API failover if this was a generic auto-pick (NOT an explicit manual server click!)
  if (!isExplicitServerRequest) {
    // 1. Try AniKoto via API 1
    if (source !== 'anikoto') {
      const akWatchPath = `/api/watch?${idParam}&ep=${ep}&type=${type}&source=anikoto`;
      const akRes = await aniVaultFetchJson<any>(akWatchPath, { timeoutMs: 6000 });
      if (hasValidWatchPayload(akRes)) {
        const d = akRes.data;
        const dls = extractDownloadsFromObject(d);
        const candidate = {
          ...streamIdentity,
          streamUrl: formatResolvedHlsUrl(d, resolvedProxyHost),
          m3u8: d.m3u8 || null,
          mp4: d.mp4ProxyUrl || d.mp4 || null,
          embedUrl: d.embedUrl || null,
          downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
          downloads: dls.length > 0 ? dls : undefined,
          playbackMode: d.playbackMode || (d.hlsProxyUrl || d.m3u8 ? 'hls' : 'iframe'),
          serverName: sanitizeAnivexaServerLabel(d.server || 'AniKoto', 'anikoto'),
          provider: d.server ? `anikoto:${d.server}` : 'anikoto',
          subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
          intro: d.intro || null,
          outro: d.outro || null,
          detectedLanguage: preferLang,
        };
        if (await verifyPlayableStreamResult(candidate)) return candidate;
      }
    }

    // 2. Try ZokoAnime via API 1
    const zokoFb = await aniVaultFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=${type}&source=zokoanime`, {
      timeoutMs: 6000,
      ttlSec: 300,
    });
    if (hasValidWatchPayload(zokoFb)) {
      const d = zokoFb.data;
      const dls = extractDownloadsFromObject(d);
      const candidate = {
        ...streamIdentity,
        streamUrl: formatResolvedHlsUrl(d, resolvedProxyHost),
        m3u8: d.m3u8 || null,
        mp4: d.mp4ProxyUrl || d.mp4 || null,
        embedUrl: d.embedUrl || null,
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
        downloads: dls.length > 0 ? dls : undefined,
        playbackMode: d.playbackMode || (d.hlsProxyUrl || d.m3u8 ? 'hls' : 'iframe'),
        serverName: 'ZokoAnime',
        provider: `zokoanime:${preferLang}`,
        subtitles: filterValidSubtitles(d.subtitles, { proxyPrefix: true }),
        intro: d.skip?.intro || d.intro || null,
        outro: d.skip?.outro || d.outro || null,
        detectedLanguage: preferLang,
      };
      if (await verifyPlayableStreamResult(candidate)) return candidate;
    }

    // 3. Try ReNime (API 3) for target audio language
    const renimeData = await getRenimeEpisodeSources({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      season: extractSeasonFromTitle(animeTitle || wawTitleCandidates[0] || ''),
      isMovie,
    }).catch(() => ({ connected: false, items: [], hasMultiAudio: false }));

    const renimeMatch =
      renimeData.items.find((i) => i.lang === preferLang && i.playbackType === 'hls' && i.streamUrl) ||
      renimeData.items.find((i) => i.category === 'multiAudio' && Array.isArray(i.audioLanguages) && i.audioLanguages.includes(preferLang) && i.streamUrl) ||
      renimeData.items.find((i) => i.lang === preferLang && (i.streamUrl || i.embedUrl));
    if (renimeMatch && (renimeMatch.streamUrl || renimeMatch.embedUrl)) {
      const isHls = renimeMatch.playbackType === 'hls';
      const candidate = {
        ...streamIdentity,
        streamUrl: renimeMatch.streamUrl || renimeMatch.embedUrl || '',
        m3u8: renimeMatch.rawHlsUrl || null,
        embedUrl: renimeMatch.embedUrl || null,
        downloadUrl: passedDownloadUrl,
        playbackMode: isHls ? ('hls' as const) : ('iframe' as const),
        serverName: renimeMatch.name,
        provider: renimeMatch.provider,
        subtitles: [],
        audioLanguages: renimeMatch.audioLanguages,
        detectedLanguage: renimeMatch.lang || preferLang,
      };
      if (await verifyPlayableStreamResult(candidate)) return candidate;
    }

    // 4. Try Anivexa (API 2) failover
    const avxFallback = await resolveAnivexaFallbackStream({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      format: expectedFmt,
      ep,
      preferredLang: preferLang,
    }).catch(() => null);
    if (avxFallback && avxFallback.streamUrl) {
      const candidate = { ...streamIdentity, ...avxFallback, subtitles: filterValidSubtitles(avxFallback.subtitles) };
      if (await verifyPlayableStreamResult(candidate)) return candidate;
    }

    // 5. Try registered approved adapter routes
    const extDisc = await discoverExternalApiServers({
      id: params.id,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      isMovie,
    }).catch(() => ({ byCategory: {} as Record<string, any[]> }));
    const targetExtCat = type === 'sub' ? 'sub' : 'englishDub';
    const extList = (extDisc as any).byCategory?.[targetExtCat] || [];
    for (const extItem of extList) {
      const extStream = await resolveExternalApiServer({
        provider: extItem.provider,
        serverId: extItem.id,
        category: targetExtCat,
        lang: preferLang,
        anilistId: alId,
        malId,
        title: animeTitle,
        titles: wawTitleCandidates,
        format: expectedFmt,
        ep,
      });
      if (extStream && !('unavailable' in extStream) && extStream.streamUrl) {
        const candidate = { ...streamIdentity, ...extStream, subtitles: filterValidSubtitles(extStream.subtitles) };
        if (await verifyPlayableStreamResult(candidate)) return candidate;
      }
    }
  }

  return {
    unavailable: true,
    error: watchRes.error || `${sanitizeAnivexaServerLabel(serverName || source, source)} (${type === 'dub' ? 'English Dub' : 'Sub'}) failed to resolve a stream for Episode ${ep}.`,
  };
}

export type DownloadExecutionMethod = 'direct_attachment' | 'cors_blob' | 'stream_endpoint';

export interface VerifiedDirectDownloadResult {
  ok: boolean;
  url: string;
  finalUrl?: string;
  filename?: string;
  quality?: string;
  sizeBytes?: number;
  contentType?: string;
  isAttachment?: boolean;
  supportsCorsProgress?: boolean;
  directBrowserAllowed?: boolean;
  downloadMethod?: DownloadExecutionMethod;
  streamEndpointUrl?: string;
  crossSiteReason?: string;
  referer?: string;
  reason?: string;
}

export interface SignedDownloadTokenPayload {
  url: string;
  referer?: string;
  filename?: string;
  contentType?: string;
  sizeBytes?: number;
  exp: number;
}

const MAX_SAFE_BROWSER_BLOB_BYTES = 45 * 1024 * 1024; // 45 MB cap for in-memory Blob downloads
const DOWNLOAD_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DOWNLOAD_TOKEN_SECRET =
  (process.env.DOWNLOAD_TOKEN_SECRET || process.env.ADMIN_AI_SECRET || '').trim() ||
  crypto.randomBytes(32).toString('hex');

export function createSignedDownloadToken(payload: Omit<SignedDownloadTokenPayload, 'exp'>): string {
  const full: SignedDownloadTokenPayload = {
    ...payload,
    exp: Date.now() + DOWNLOAD_TOKEN_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', DOWNLOAD_TOKEN_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedDownloadToken(
  token: string
): { ok: true; payload: SignedDownloadTokenPayload } | { ok: false; reason: string } {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0 || dotIdx === raw.length - 1) {
    return { ok: false, reason: 'Invalid download token format.' };
  }
  const body = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', DOWNLOAD_TOKEN_SECRET)
    .update(body)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'Download token signature verification failed.' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedDownloadTokenPayload;
    if (!parsed || typeof parsed.url !== 'string' || !parsed.exp) {
      return { ok: false, reason: 'Malformed download token payload.' };
    }
    if (Date.now() > parsed.exp) {
      return { ok: false, reason: 'Download link token expired. Please retry to refresh.' };
    }
    return { ok: true, payload: parsed };
  } catch {
    return { ok: false, reason: 'Corrupted download token.' };
  }
}

export interface DownloadTransferStatus {
  dlId: string;
  state: 'starting' | 'streaming' | 'completed' | 'error';
  filename?: string;
  sizeBytes?: number;
  reason?: string;
  updatedAt: number;
}

const downloadStatusStore = new Map<string, DownloadTransferStatus>();

export function recordDownloadTransferStatus(
  dlId: string,
  update: Omit<DownloadTransferStatus, 'dlId' | 'updatedAt'>
) {
  const cleanId = String(dlId || '').trim();
  if (!cleanId) return;
  const now = Date.now();
  // Prune entries older than 3 minutes
  if (downloadStatusStore.size > 200) {
    for (const [k, v] of downloadStatusStore.entries()) {
      if (now - v.updatedAt > 180_000) downloadStatusStore.delete(k);
    }
  }
  downloadStatusStore.set(cleanId, {
    dlId: cleanId,
    ...update,
    updatedAt: now,
  });
}

export function getDownloadTransferStatus(dlId: string): DownloadTransferStatus | null {
  const cleanId = String(dlId || '').trim();
  if (!cleanId) return null;
  const entry = downloadStatusStore.get(cleanId);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > 180_000) {
    downloadStatusStore.delete(cleanId);
    return null;
  }
  return entry;
}

const NON_DOWNLOAD_URL_RE =
  /(?:\.(?:m3u8|mpd|ts|m4s|html?|php|vtt|srt|ass)(?:$|[?#])|\/(?:api\/(?:anivault|sdk)\/proxy|proxy\/|embed\/|watch\/|download\/mal\/)|zokoanime\.video\/download|&bot\b|gif\.mp4)/i;

function parseFilenameFromContentDisposition(cd: string | null): string | undefined {
  if (!cd) return undefined;
  const utfMatch = cd.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utfMatch[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  const plainMatch = cd.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i);
  const raw = plainMatch?.[1] || plainMatch?.[2];
  return raw ? raw.trim().replace(/^["']|["']$/g, '') : undefined;
}

function parseQualityFromText(text?: string | null): string | undefined {
  if (!text) return undefined;
  const m = String(text).match(/\b(2160p|4K|1080p|720p|480p|360p)\b/i);
  return m ? (m[1].toUpperCase() === '4K' ? '4K' : m[1].toLowerCase()) : undefined;
}

function filenameMatchesEpisode(filename: string | undefined, ep: number, isMovie: boolean): boolean {
  if (!filename || isMovie) return true;
  // Look for explicit episode tokens like "- 01 ", "E01", "Episode 1", "S1 - 01"
  const explicitMatches = Array.from(
    filename.matchAll(/(?:\s-\s*|(?:\bS\d+\s*[-_.\s]+E?|\bEp(?:isode)?\s*|\bE))0*(\d{1,4})(?=\b|\s|\[|\(|\.)/gi)
  )
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 2000);
  if (explicitMatches.length === 0) return true;
  return explicitMatches.includes(ep);
}

export function looksLikeHtmlOrJsonBytes(buf: Uint8Array | Buffer | null | undefined): boolean {
  if (!buf || buf.length === 0) return false;
  const sample = Buffer.from(buf.slice(0, 128))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (!sample) return false;
  return (
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.startsWith('<head') ||
    sample.startsWith('<body') ||
    sample.startsWith('<script') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('{')
  );
}

function inferDefaultRefererForUrl(urlStr: string, explicitReferer?: string): string | undefined {
  const cleanExplicit = explicitReferer ? extractSafeHttpUrl(explicitReferer) : null;
  if (cleanExplicit) return cleanExplicit;
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host === 'animeheaven.me' || host.endsWith('.animeheaven.me')) {
      return 'https://animeheaven.me/';
    }
  } catch {}
  return undefined;
}

function describeHttpFailureReason(status: number, contentType?: string): string {
  if (status === 401 || status === 403) {
    return `Access denied or link expired (HTTP ${status}).`;
  }
  if (status === 404 || status === 410) {
    return `Download link expired or resource unavailable (HTTP ${status}).`;
  }
  if (status === 400) {
    return `Media CDN rejected the browser request (HTTP 400${contentType ? ` ${contentType}` : ''}).`;
  }
  return `Host returned HTTP ${status} for direct browser download.`;
}

export async function verifyDirectDownloadCandidate(
  rawUrl: string,
  meta: { ep?: number; isMovie?: boolean; quality?: string; referer?: string } = {}
): Promise<VerifiedDirectDownloadResult> {
  const safeUrl = extractSafeHttpUrl(rawUrl);
  if (!safeUrl || NON_DOWNLOAD_URL_RE.test(safeUrl)) {
    return {
      ok: false,
      url: rawUrl,
      reason: 'Streaming-only or external webpage URLs are excluded from direct downloads.',
    };
  }

  const ssrf = await validateExternalHttpUrl(safeUrl);
  if (!ssrf.ok) {
    return {
      ok: false,
      url: safeUrl,
      reason: `Blocked unsafe download URL: ${ssrf.reason}`,
    };
  }

  const resolvedReferer = inferDefaultRefererForUrl(safeUrl, meta.referer);

  const probeOnce = async (method: 'GET' | 'HEAD', extraHeaders?: Record<string, string>) => {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...(resolvedReferer ? { Referer: resolvedReferer } : {}),
      ...(extraHeaders || {}),
    };
    if (method === 'GET' && !headers.Range) {
      headers.Range = 'bytes=0-63';
    }
    return fetch(safeUrl, {
      method,
      redirect: 'follow',
      headers,
      signal: AbortSignal.timeout(6500),
    });
  };

  try {
    let res = await probeOnce('GET');
    if (res.status === 405 || res.status === 501) {
      if (res.body) try { await res.body.cancel(); } catch {}
      res = await probeOnce('HEAD');
    }

    const status = res.status;
    const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const contentDisposition = res.headers.get('content-disposition');
    const contentRange = res.headers.get('content-range');
    const contentLength = res.headers.get('content-length');
    const acao = String(res.headers.get('access-control-allow-origin') || '').trim();
    const finalUrl = extractSafeHttpUrl(res.url) || safeUrl;

    let firstChunk: Uint8Array | null = null;
    if (res.body) {
      try {
        const reader = res.body.getReader();
        const readRes = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) =>
            setTimeout(() => resolve({ done: true, value: undefined }), 1500)
          ),
        ]);
        if (readRes?.value && readRes.value.length > 0) {
          firstChunk = readRes.value;
        }
        await reader.cancel().catch(() => {});
      } catch {
        try { await res.body.cancel(); } catch {}
      }
    }

    if (status !== 200 && status !== 206) {
      return {
        ok: false,
        url: safeUrl,
        reason: describeHttpFailureReason(status, contentType),
      };
    }

    if (NON_DOWNLOAD_URL_RE.test(finalUrl)) {
      return {
        ok: false,
        url: safeUrl,
        reason: 'Redirected to an unsupported streaming or webpage resource.',
      };
    }

    const finalSsrf = await validateExternalHttpUrl(finalUrl);
    if (!finalSsrf.ok) {
      return {
        ok: false,
        url: safeUrl,
        reason: `Redirected to blocked destination: ${finalSsrf.reason}`,
      };
    }

    const isVideoMime =
      contentType.startsWith('video/') ||
      contentType === 'application/octet-stream' ||
      contentType === 'binary/octet-stream';
    if (!isVideoMime) {
      return {
        ok: false,
        url: safeUrl,
        contentType,
        reason: `Expected downloadable video file, received ${contentType || 'unknown content type'}.`,
      };
    }

    if (looksLikeHtmlOrJsonBytes(firstChunk)) {
      return {
        ok: false,
        url: safeUrl,
        contentType,
        reason: 'Upstream returned an HTML or JSON page instead of a binary video file.',
      };
    }

    let sizeBytes: number | undefined;
    const rangeTotalMatch = contentRange?.match(/\/(\d+)$/);
    if (rangeTotalMatch?.[1]) {
      sizeBytes = Number(rangeTotalMatch[1]);
    } else if (contentLength && /^\d+$/.test(contentLength)) {
      sizeBytes = Number(contentLength);
    }

    const filename = parseFilenameFromContentDisposition(contentDisposition);
    if (filename && /gif\.mp4/i.test(filename)) {
      return {
        ok: false,
        url: safeUrl,
        reason: 'Provider returned a placeholder clip instead of the episode file.',
      };
    }

    if (typeof sizeBytes === 'number' && sizeBytes > 0 && sizeBytes < 2_500_000) {
      return {
        ok: false,
        url: safeUrl,
        sizeBytes,
        reason: 'File size is too small to be a genuine episode video.',
      };
    }

    if (meta.ep && !filenameMatchesEpisode(filename, meta.ep, Boolean(meta.isMovie))) {
      return {
        ok: false,
        url: safeUrl,
        filename,
        reason: `File "${filename}" does not match Episode ${meta.ep}.`,
      };
    }

    const isAttachment = Boolean(contentDisposition && /\battachment\b/i.test(contentDisposition));
    const supportsCorsProgress = acao === '*';

    if (!isAttachment && !supportsCorsProgress) {
      return {
        ok: false,
        url: safeUrl,
        filename,
        sizeBytes,
        contentType,
        isAttachment,
        supportsCorsProgress,
        reason: 'CDN enforces inline playback without attachment headers or CORS download support.',
      };
    }

    // Probe 2: Simulate real cross-site browser link click (Sec-Fetch-Site: cross-site).
    // Hosts like AnimeHeaven return HTTP 400 (0-byte text/html) when browsers send Sec-Fetch-Site: cross-site,
    // which would open a blank white page if triggered via a direct external <a href>.
    let directBrowserAllowed = false;
    let crossSiteReason: string | undefined;
    try {
      const crossRes = await fetch(finalUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Sec-Fetch-Site': 'cross-site',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Dest': 'document',
          Range: 'bytes=0-0',
        },
        signal: AbortSignal.timeout(4500),
      });
      const crossStatus = crossRes.status;
      const crossCt = String(crossRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const crossCd = crossRes.headers.get('content-disposition');
      const crossAcao = String(crossRes.headers.get('access-control-allow-origin') || '').trim();
      if (crossRes.body) try { await crossRes.body.cancel(); } catch {}

      const crossMimeOk =
        crossCt.startsWith('video/') ||
        crossCt === 'application/octet-stream' ||
        crossCt === 'binary/octet-stream';
      const crossAttach = Boolean(crossCd && /\battachment\b/i.test(crossCd));
      const crossCors = crossAcao === '*';

      if ((crossStatus === 200 || crossStatus === 206) && crossMimeOk && (crossAttach || crossCors)) {
        directBrowserAllowed = true;
      } else {
        crossSiteReason = describeHttpFailureReason(crossStatus, crossCt);
      }
    } catch (crossErr: any) {
      crossSiteReason = crossErr?.message || 'Cross-site browser check failed.';
    }

    const quality = parseQualityFromText(filename) || parseQualityFromText(meta.quality);
    const isSafeCorsBlobSize = typeof sizeBytes !== 'number' || sizeBytes <= MAX_SAFE_BROWSER_BLOB_BYTES;

    let downloadMethod: DownloadExecutionMethod;
    let streamEndpointUrl: string | undefined;

    if (directBrowserAllowed && isAttachment) {
      downloadMethod = 'direct_attachment';
    } else if (directBrowserAllowed && supportsCorsProgress && isSafeCorsBlobSize) {
      downloadMethod = 'cors_blob';
    } else {
      downloadMethod = 'stream_endpoint';
      const token = createSignedDownloadToken({
        url: finalUrl,
        referer: resolvedReferer,
        filename,
        contentType,
        sizeBytes,
      });
      streamEndpointUrl = `/api/anivault/download-file?token=${encodeURIComponent(token)}`;
    }

    return {
      ok: true,
      url: safeUrl,
      finalUrl,
      filename,
      quality,
      sizeBytes,
      contentType,
      isAttachment,
      supportsCorsProgress,
      directBrowserAllowed,
      downloadMethod,
      streamEndpointUrl,
      crossSiteReason,
      referer: resolvedReferer,
    };
  } catch (err: any) {
    return {
      ok: false,
      url: safeUrl,
      reason: err?.message || 'Unable to verify download link.',
    };
  }
}

export async function aniVaultGetEpisodeDownloads(params: {
  id?: string;
  title?: string;
  aliases?: string[];
  format?: string;
  ep: number;
  malId?: number;
  anilistId?: number;
}) {
  const ep = Math.max(1, Number(params.ep) || 1);
  const cleanCallerTitle = isPlaceholderTitleHint(params.title) ? '' : String(params.title || '').trim();
  const callerFormatHint = params.format ? String(params.format).trim() : '';

  const resolved = await resolveAnimeIdentifiers({
    id: params.id,
    title: cleanCallerTitle,
    aliases: params.aliases,
    malId: params.malId,
    anilistId: params.anilistId,
    format: callerFormatHint || undefined,
  });

  const alId = resolved?.anilistId ?? params.anilistId ?? null;
  const malId = resolved?.malId ?? params.malId ?? null;
  const animeTitle =
    (!isPlaceholderTitleHint(resolved?.title) ? resolved?.title : null) ||
    cleanCallerTitle ||
    '';
  const aliasResult = await fetchTitleAliasesAndFormat(alId, malId, animeTitle);
  const isMovie =
    aliasResult.isMovie ||
    normalizeAnimeFormat(resolved?.format || callerFormatHint) === 'MOVIE';

  const titles = Array.from(
    new Set(
      [
        animeTitle,
        aliasResult.englishTitle || '',
        aliasResult.romajiTitle || '',
        aliasResult.japaneseTitle || '',
        ...(Array.isArray(resolved?.aliases) ? resolved.aliases : []),
        ...(Array.isArray(params.aliases) ? params.aliases : []),
        ...aliasResult.titles,
      ].filter((t) => t && !isPlaceholderTitleHint(t))
    )
  );

  const cacheKey = `ep_direct_dls_v2:${alId || ''}:${malId || ''}:${isMovie ? 'M' : 'TV'}:${ep}:${animeTitle.toLowerCase()}`;
  const cached = getCache<any>(cacheKey);
  if (cached) return cached;

  const candidates: Array<{
    url: string;
    serverName: string;
    sourceApi: string;
    track: 'SUB' | 'HSUB' | 'DUB';
    lang: string;
    quality?: string;
    referer?: string;
  }> = [];
  const seenUrls = new Set<string>();
  let rejectedNonDirectCount = 0;

  const pushCand = (c: (typeof candidates)[number]) => {
    const clean = extractSafeHttpUrl(c.url);
    if (!clean) return;
    if (NON_DOWNLOAD_URL_RE.test(clean)) {
      rejectedNonDirectCount += 1;
      return;
    }
    const key = `${c.track}::${clean.toLowerCase()}`;
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    candidates.push({ ...c, url: clean });
  };

  // Query API 2 (Anivexa AnimeHeaven direct MP4 attachment endpoints) + API 1 (AniVault AnimeHeaven raw check)
  const idParam = alId ? `anilistId=${alId}` : malId ? `malId=${malId}` : '';
  const [avxDls, api1Heaven] = await Promise.all([
    alId
      ? fetchAnivexaDirectDownloads({
          anilistId: alId,
          malId,
          ep,
          format: isMovie ? 'Movie' : (aliasResult.format || resolved?.format || callerFormatHint),
          titles,
        }).catch(() => [])
      : Promise.resolve([]),
    idParam
      ? aniVaultFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=sub&source=animeheaven`, {
          timeoutMs: 4500,
          ttlSec: 120,
        }).catch(() => ({ ok: false, status: 500, data: null }))
      : Promise.resolve({ ok: false, status: 500, data: null }),
  ]);

  for (const dl of avxDls) {
    pushCand({
      url: dl.url,
      serverName: dl.serverName,
      sourceApi: dl.sourceApi,
      track: dl.type === 'dub' ? 'DUB' : 'SUB',
      lang: dl.lang,
      quality: dl.quality,
      referer: dl.referer,
    });
  }

  if (
    api1Heaven.ok &&
    api1Heaven.data &&
    verifyUpstreamPayload(api1Heaven.data, {
      alId,
      malId,
      ep,
      titles,
      format: isMovie ? 'Movie' : callerFormatHint,
    })
  ) {
    const rawMp4 = api1Heaven.data.rawStreamUrl || api1Heaven.data.mp4;
    if (typeof rawMp4 === 'string' && rawMp4.trim()) {
      pushCand({
        url: rawMp4.trim(),
        serverName: 'AniVault Direct MP4',
        sourceApi: 'API 1 (AniVault)',
        track: 'SUB',
        lang: 'japanese',
      });
    }
  }

  // Verify every candidate live (HEAD / 1-byte Range GET + cross-site browser check) before exposing it
  const verifiedChecks = await Promise.all(
    candidates.map(async (cand) => {
      const check = await verifyDirectDownloadCandidate(cand.url, {
        ep,
        isMovie,
        quality: cand.quality,
        referer: cand.referer,
      });
      return { cand, check };
    })
  );

  const tracks: {
    SUB: Array<any>;
    HSUB: Array<any>;
    DUB: Array<any>;
  } = { SUB: [], HSUB: [], DUB: [] };

  const seenVerifiedUrl = new Set<string>();
  const verifiedAt = Date.now();
  for (const { cand, check } of verifiedChecks) {
    if (!check.ok) {
      rejectedNonDirectCount += 1;
      continue;
    }
    const dedupKey = `${cand.track}::${(check.finalUrl || check.url).toLowerCase()}`;
    if (seenVerifiedUrl.has(dedupKey)) continue;
    seenVerifiedUrl.add(dedupKey);

    const idx = tracks[cand.track].length + 1;
    tracks[cand.track].push({
      id: `${cand.track.toLowerCase()}-${idx}`,
      indexLabel: String(idx).padStart(2, '0'),
      serverName: cand.serverName,
      sourceApi: cand.sourceApi,
      url: check.url,
      filename: check.filename,
      quality: check.quality,
      sizeBytes: check.sizeBytes,
      contentType: check.contentType,
      track: cand.track,
      lang: cand.lang,
      isAttachment: Boolean(check.isAttachment),
      supportsCorsProgress: Boolean(check.supportsCorsProgress),
      directBrowserAllowed: Boolean(check.directBrowserAllowed),
      downloadMethod: check.downloadMethod,
      streamEndpointUrl: check.streamEndpointUrl,
      verifiedAt,
    });
  }

  const payload = {
    animeTitle: animeTitle || undefined,
    englishTitle: aliasResult.englishTitle || undefined,
    romajiTitle: resolved?.romajiTitle || aliasResult.romajiTitle || undefined,
    japaneseTitle: aliasResult.japaneseTitle || resolved?.japaneseTitle || undefined,
    format: isMovie ? 'Movie' : (aliasResult.format || resolved?.format || callerFormatHint || undefined),
    anilistId: alId || undefined,
    malId: malId || undefined,
    episode: ep,
    tracks,
    filteredOutCount: rejectedNonDirectCount,
    audit: {
      api1AniVault: 'Streaming HLS/embed primary; AnimeHeaven direct MP4 inline only when attachment/CORS permits',
      api2Anivexa: 'AnimeHeaven returns verified direct MP4 attachment downloads for SUB; AnimeGG MP4 blocks refererless browser requests (HTTP 500 on vidcache.net); remaining providers are HLS/DASH/embed only',
      api3ReNime: 'Streaming embed/HLS only (no direct downloadable video files)',
    },
  };

  setCache(cacheKey, payload, 150);
  return payload;
}

