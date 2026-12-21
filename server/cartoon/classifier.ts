import {
  ANIME_FRANCHISE_DENYLIST,
  ANIME_GENRE_SIGNALS,
  ANIME_STUDIO_SIGNALS,
  CURATED_CARTOON_MOVIES,
  CURATED_CARTOON_SERIES,
  DISALLOWED_ORIGIN_COUNTRIES,
  VERIFIED_CARTOON_STUDIOS_AND_NETWORKS,
  type CuratedCartoonEntry,
} from './allowlist.ts';
import type {
  CartoonClassificationInput,
  CartoonClassificationResult,
  CartoonContentType,
} from './types.ts';

const CJK_OR_KANA_REGEX = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf\uac00-\ud7af]/;
const ROMAJI_ANIME_REGEX =
  /\b(shippuden|gekijouban|kimetsu|shingeki|kyojin|jujutsu|kaisen|no\s+yaiba|no\s+hero|no\s+ko|no\s+kyojin|wa\s+kimi|sensei|senpai|sama|isekai|shounen|shonen|seinen|donghua|ova|ona)\b/i;

export function normalizeCartoonText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeCartoonSlug(value: string): string {
  return normalizeCartoonText(value).replace(/\s+/g, '-');
}

const SERIES_BY_NORM = new Map<string, CuratedCartoonEntry>();
const MOVIES_BY_NORM = new Map<string, CuratedCartoonEntry>();

for (const entry of CURATED_CARTOON_SERIES) {
  SERIES_BY_NORM.set(normalizeCartoonText(entry.title), entry);
  SERIES_BY_NORM.set(normalizeCartoonText(entry.canonicalSlug), entry);
  for (const alias of entry.aliases) {
    SERIES_BY_NORM.set(normalizeCartoonText(alias), entry);
  }
}

for (const entry of CURATED_CARTOON_MOVIES) {
  MOVIES_BY_NORM.set(normalizeCartoonText(entry.title), entry);
  MOVIES_BY_NORM.set(normalizeCartoonText(entry.canonicalSlug), entry);
  for (const alias of entry.aliases) {
    MOVIES_BY_NORM.set(normalizeCartoonText(alias), entry);
  }
}

const NORMALIZED_ANIME_DENYLIST = ANIME_FRANCHISE_DENYLIST.map(normalizeCartoonText).filter(Boolean);

const auditStats = {
  totalEvaluated: 0,
  admittedSeries: 0,
  admittedMovies: 0,
  excludedAnime: 0,
  excludedAmbiguous: 0,
  excludedWrongType: 0,
};

export function getClassifierAuditStats() {
  return { ...auditStats };
}

export function resetClassifierAuditStats() {
  auditStats.totalEvaluated = 0;
  auditStats.admittedSeries = 0;
  auditStats.admittedMovies = 0;
  auditStats.excludedAnime = 0;
  auditStats.excludedAmbiguous = 0;
  auditStats.excludedWrongType = 0;
}

function recordDecision(result: CartoonClassificationResult): CartoonClassificationResult {
  auditStats.totalEvaluated += 1;
  switch (result.decision) {
    case 'admit_series':
      auditStats.admittedSeries += 1;
      break;
    case 'admit_movie':
      auditStats.admittedMovies += 1;
      break;
    case 'exclude_anime':
      auditStats.excludedAnime += 1;
      break;
    case 'exclude_wrong_type':
      auditStats.excludedWrongType += 1;
      break;
    case 'exclude_ambiguous':
    default:
      auditStats.excludedAmbiguous += 1;
      break;
  }
  return result;
}

function containsWholePhrase(haystackNorm: string, phraseNorm: string): boolean {
  if (!haystackNorm || !phraseNorm) return false;
  if (haystackNorm === phraseNorm) return true;
  return ` ${haystackNorm} `.includes(` ${phraseNorm} `);
}

function hasAnimeSignal(input: CartoonClassificationInput): string | null {
  // These Japanese-origin, family/kids-oriented franchises are intentionally
  // treated as cartoon-style titles in Novaverse's Cartoon catalogue.
  // The exception is exact-title/slug only; it does not admit general anime.
  const cartoonStyleJapanese = new Set([
    'doraemon', 'doraemon 1979', 'doraemon 2005',
    'crayon shin chan', 'shin chan', 'shinchan',
    'pokemon', 'pokemon the series', 'pokemon journeys',
    'digimon', 'digimon adventure', 'digimon adventure 2020',
    'beyblade', 'beyblade burst', 'beyblade metal fusion', 'beyblade x',
    'hamtaro', 'tottoko hamutaro',
    "doraemon nobitas dinosaur", "doraemon nobitas new dinosaur",
    'crayon shin chan the adult empire strikes back',
    'pokemon the first movie', 'pokemon movie mewtwo strikes back',
    'pokemon the movie 2000', 'pokemon 2000 the power of one',
    'pokemon 3 the movie', 'pokemon spell of the unown',
    'digimon adventure our war game',
  ]);
  const exactTitle = normalizeCartoonText(input.title);
  const exactSlug = normalizeCartoonText(input.slug || input.id || '');
  if (cartoonStyleJapanese.has(exactTitle) || cartoonStyleJapanese.has(exactSlug)) {
    return null;
  }
  const titleRaw = String(input.title || '');
  const slugRaw = String(input.slug || input.id || '');
  const overviewRaw = String(input.overview || '');

  if (CJK_OR_KANA_REGEX.test(titleRaw)) {
    return 'Title contains Japanese/CJK/Korean script';
  }
  if (ROMAJI_ANIME_REGEX.test(titleRaw) || ROMAJI_ANIME_REGEX.test(slugRaw)) {
    return 'Title or slug matches anime romaji/format pattern';
  }

  // Origin country check
  const countries = Array.isArray(input.originCountry)
    ? input.originCountry
    : input.originCountry
    ? [input.originCountry]
    : [];
  for (const c of countries) {
    const normCountry = String(c || '').trim().toLowerCase();
    if (normCountry && DISALLOWED_ORIGIN_COUNTRIES.has(normCountry)) {
      return `Origin country "${c}" is excluded from Cartoon`;
    }
  }

  // Genre & tag check
  const combinedGenres = [...(input.genres || []), ...(input.tags || [])];
  for (const g of combinedGenres) {
    const normGenre = normalizeCartoonText(g);
    if (ANIME_GENRE_SIGNALS.has(normGenre)) {
      return `Genre/tag "${g}" indicates Anime`;
    }
  }

  // Studio & network check
  const studioNorm = normalizeCartoonText(input.studio || '');
  const networkNorm = normalizeCartoonText(input.network || '');
  for (const blockedStudio of ANIME_STUDIO_SIGNALS) {
    const normBlocked = normalizeCartoonText(blockedStudio);
    if (
      (studioNorm && containsWholePhrase(studioNorm, normBlocked)) ||
      (networkNorm && containsWholePhrase(networkNorm, normBlocked))
    ) {
      return `Studio/network matches Anime studio "${blockedStudio}"`;
    }
  }

  // Franchise denylist check against title and slug
  const titleNorm = normalizeCartoonText(titleRaw);
  const slugNorm = normalizeCartoonText(slugRaw);
  for (const blockedTitle of NORMALIZED_ANIME_DENYLIST) {
    if (
      containsWholePhrase(titleNorm, blockedTitle) ||
      containsWholePhrase(slugNorm, blockedTitle)
    ) {
      return `Matches Anime franchise denylist ("${blockedTitle}")`;
    }
  }

  // Explicit anime mention in overview
  if (/\b(anime\s+series|anime\s+film|anime\s+movie|japanese\s+anime|manga\s+series|shounen\s+jump|shonen\s+jump)\b/i.test(overviewRaw)) {
    return 'Overview describes title as Anime/Manga';
  }

  return null;
}

function matchCuratedAllowlist(
  input: CartoonClassificationInput
): CuratedCartoonEntry | null {
  const candidates = [
    normalizeCartoonText(input.title),
    normalizeCartoonText(input.slug || ''),
    normalizeCartoonText(input.id || ''),
    // Strip trailing year like "Toy Story (1995)" or "Ben 10 2005"
    normalizeCartoonText(String(input.title || '').replace(/\(\d{4}\)/g, '').replace(/\b(19|20)\d{2}\b/g, '')),
    // Strip common Hindi/English dub suffixes on scraped titles
    normalizeCartoonText(
      String(input.title || '')
        .replace(/\(?(hindi|english|tamil|telugu|dual audio|dubbed|full movie|hd|4k).*$/i, '')
    ),
  ].filter(Boolean);

  // Check movie allowlist first when candidate explicitly mentions "movie" or expectedType === 'movie'
  const checkMovieFirst =
    input.expectedType === 'movie' ||
    String(input.declaredType || '').toLowerCase().includes('movie') ||
    /\bmovie\b/i.test(input.title);

  const maps: Array<Map<string, CuratedCartoonEntry>> = checkMovieFirst
    ? [MOVIES_BY_NORM, SERIES_BY_NORM]
    : [SERIES_BY_NORM, MOVIES_BY_NORM];

  for (const map of maps) {
    for (const candidate of candidates) {
      const exact = map.get(candidate);
      if (exact) return exact;
    }
  }
  return null;
}

function resolveDeclaredType(declaredType?: string | null): CartoonContentType | null {
  const raw = String(declaredType || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'movie' || raw === 'movies' || raw === 'film' || raw === 'cartoon_movie') {
    return 'movie';
  }
  if (raw === 'series' || raw === 'tv' || raw === 'show' || raw === 'cartoon_series') {
    return 'series';
  }
  return null;
}

/**
 * Conservative, fail-closed Cartoon classifier.
 *
 * Rules:
 * 1. Any Anime signal -> exclude_anime.
 * 2. Curated allowlist match -> admit as its canonical type (series vs movie);
 *    if expectedType conflicts -> exclude_wrong_type.
 * 3. Otherwise, require BOTH a verified Western Cartoon studio/network AND an explicit
 *    declared contentType ('series' | 'movie') with zero Anime signals.
 * 4. Anything else (unknown/ambiguous animated titles) -> exclude_ambiguous.
 */
export function classifyCartoonCandidate(
  input: CartoonClassificationInput
): CartoonClassificationResult {
  const title = String(input.title || '').trim();
  if (!title) {
    return recordDecision({
      admitted: false,
      decision: 'exclude_ambiguous',
      contentType: null,
      reason: 'Missing title',
    });
  }

  // 1. Hard Anime Exclusion (always runs first)
  const animeReason = hasAnimeSignal(input);
  if (animeReason) {
    return recordDecision({
      admitted: false,
      decision: 'exclude_anime',
      contentType: null,
      reason: animeReason,
    });
  }

  // 2. Curated Allowlist Match
  const curated = matchCuratedAllowlist(input);
  if (curated) {
    if (input.expectedType && curated.contentType !== input.expectedType) {
      return recordDecision({
        admitted: false,
        decision: 'exclude_wrong_type',
        contentType: curated.contentType,
        canonicalSlug: curated.canonicalSlug,
        reason: `Title "${curated.title}" is a Cartoon ${curated.contentType}, not ${input.expectedType}`,
      });
    }
    return recordDecision({
      admitted: true,
      decision: curated.contentType === 'series' ? 'admit_series' : 'admit_movie',
      contentType: curated.contentType,
      classificationSource: 'curated_allowlist',
      canonicalSlug: curated.canonicalSlug,
      matchedStudio: curated.studio,
      matchedNetwork: curated.network,
      reason: `Matched curated Cartoon ${curated.contentType} allowlist`,
    });
  }

  // 3. Secondary Verified Western Cartoon Studio/Network Check (strict, fail-closed)
  const studioLower = String(input.studio || '').trim().toLowerCase();
  const networkLower = String(input.network || '').trim().toLowerCase();
  const hasVerifiedStudio = studioLower && VERIFIED_CARTOON_STUDIOS_AND_NETWORKS.has(studioLower);
  const hasVerifiedNetwork = networkLower && VERIFIED_CARTOON_STUDIOS_AND_NETWORKS.has(networkLower);
  const resolvedType = resolveDeclaredType(input.declaredType);

  if ((hasVerifiedStudio || hasVerifiedNetwork) && resolvedType) {
    if (input.expectedType && resolvedType !== input.expectedType) {
      return recordDecision({
        admitted: false,
        decision: 'exclude_wrong_type',
        contentType: resolvedType,
        reason: `Verified studio item is ${resolvedType}, expected ${input.expectedType}`,
      });
    }
    return recordDecision({
      admitted: true,
      decision: resolvedType === 'series' ? 'admit_series' : 'admit_movie',
      contentType: resolvedType,
      classificationSource: 'verified_western_studio',
      canonicalSlug: normalizeCartoonSlug(input.slug || title),
      matchedStudio: hasVerifiedStudio ? input.studio || undefined : undefined,
      matchedNetwork: hasVerifiedNetwork ? input.network || undefined : undefined,
      reason: `Verified non-anime cartoon studio/network (${input.studio || input.network})`,
    });
  }

  // 4. Fail-Closed Default for Unknown or Ambiguous Titles
  return recordDecision({
    admitted: false,
    decision: 'exclude_ambiguous',
    contentType: null,
    reason: 'Title is not in curated Cartoon allowlist and lacks verified non-anime studio metadata; excluded conservatively',
  });
}

export function isStrictlyCartoonSeries(input: CartoonClassificationInput): boolean {
  const res = classifyCartoonCandidate({ ...input, expectedType: 'series' });
  return res.admitted && res.contentType === 'series';
}

export function isStrictlyCartoonMovie(input: CartoonClassificationInput): boolean {
  const res = classifyCartoonCandidate({ ...input, expectedType: 'movie' });
  return res.admitted && res.contentType === 'movie';
}
