import {
  extractTitleMetadata,
  isPlaceholderTitle,
  normalizeAnimeFormat,
  scoreStrictTitleMatch,
  titlesMatchStrictly,
  type NormalizedFormat,
} from '../anivault/titleMatch.ts';
import { sanitizeTitleText } from './encoding.ts';

// ==========================================
// CANONICAL ANIME IDENTITY & PROVIDER MAPPING STORE
// Preserves provider-specific IDs while preventing cross-title / cross-season collisions.
// ==========================================

export type ProviderSourceId = 'anivault' | 'anivexa' | 'renime' | 'external';

export interface ExternalIdsBundle {
  anilistId?: number | null;
  malId?: number | null;
  kitsuId?: number | null;
  tmdbId?: number | null;
  providerIds?: Record<string, string>; // e.g. { 'renime:animesalt': 'jujutsu-kaisen', 'anivexa:reanime': '16498' }
}

export interface CanonicalAnimeIdentity {
  canonicalKey: string; // e.g. `al:113415` or `mal:40748` or `slug:...`
  anilistId: number | null;
  malId: number | null;
  kitsuId: number | null;
  tmdbId: number | null;
  title: string;
  englishTitle?: string | null;
  romajiTitle?: string | null;
  japaneseTitle?: string | null;
  synonyms: string[];
  format: NormalizedFormat;
  year: number | null;
  seasonNumber: number;
  episodeCount: number | null;
  providerIds: Record<string, string>;
  confidence: number; // 0..100
  needsReview: boolean;
  reviewReason?: string;
  updatedAt: number;
}

export interface MatchCandidateInput {
  title?: string | null;
  englishTitle?: string | null;
  romajiTitle?: string | null;
  japaneseTitle?: string | null;
  synonyms?: string[];
  anilistId?: number | null;
  malId?: number | null;
  kitsuId?: number | null;
  tmdbId?: number | null;
  format?: string | null;
  year?: number | null;
  seasonNumber?: number | null;
  providerKey?: string;
  providerItemId?: string;
}

const canonicalByKey = new Map<string, CanonicalAnimeIdentity>();
const canonicalByAlId = new Map<number, string>();
const canonicalByMalId = new Map<number, string>();
const canonicalByProviderId = new Map<string, string>(); // `${providerKey}:${providerItemId}` -> canonicalKey
const reviewQueue = new Map<string, {
  id: string;
  canonicalKey: string;
  targetTitle: string;
  providerKey: string;
  providerItemId: string;
  candidateTitle: string;
  confidence: number;
  reason: string;
  createdAt: number;
}>();

export function extractSeasonFromTitle(title?: string | null): number {
  if (!title) return 1;
  const meta = extractTitleMetadata(sanitizeTitleText(title));
  if (meta.season && meta.season >= 1 && meta.season <= 30) {
    return meta.season;
  }
  return 1;
}

export function buildCanonicalKey(ids: { anilistId?: number | null; malId?: number | null; title?: string | null; format?: string | null; season?: number | null }): string {
  if (ids.anilistId && Number.isFinite(ids.anilistId) && ids.anilistId > 0) {
    return `al:${Number(ids.anilistId)}`;
  }
  if (ids.malId && Number.isFinite(ids.malId) && ids.malId > 0) {
    return `mal:${Number(ids.malId)}`;
  }
  const meta = extractTitleMetadata(sanitizeTitleText(ids.title || ''), ids.format);
  const fmt = meta.format || 'TV';
  const season = ids.season || meta.season || 1;
  const slug = (meta.coreNormalized || 'unknown')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return `slug:${slug || 'unknown'}:${fmt}:s${season}`;
}

export function scoreCanonicalCandidate(
  expected: MatchCandidateInput,
  candidate: MatchCandidateInput
): {
  score: number;
  matched: boolean;
  ambiguous: boolean;
  reason: string;
} {
  // 1. Hard external ID conflicts reject immediately
  if (expected.anilistId && candidate.anilistId && Number(expected.anilistId) !== Number(candidate.anilistId)) {
    return { score: 0, matched: false, ambiguous: false, reason: `anilistId mismatch (${candidate.anilistId} != ${expected.anilistId})` };
  }
  if (expected.malId && candidate.malId && Number(expected.malId) !== Number(candidate.malId)) {
    return { score: 0, matched: false, ambiguous: false, reason: `malId mismatch (${candidate.malId} != ${expected.malId})` };
  }
  if (expected.kitsuId && candidate.kitsuId && Number(expected.kitsuId) !== Number(candidate.kitsuId)) {
    return { score: 0, matched: false, ambiguous: false, reason: `kitsuId mismatch (${candidate.kitsuId} != ${expected.kitsuId})` };
  }

  let score = 0;
  const reasons: string[] = [];

  if (expected.anilistId && candidate.anilistId && Number(expected.anilistId) === Number(candidate.anilistId)) {
    score = 100;
    reasons.push('exact anilistId');
  } else if (expected.malId && candidate.malId && Number(expected.malId) === Number(candidate.malId)) {
    score = 96;
    reasons.push('exact malId');
  } else if (expected.kitsuId && candidate.kitsuId && Number(expected.kitsuId) === Number(candidate.kitsuId)) {
    score = 94;
    reasons.push('exact kitsuId');
  }

  const expTitles = Array.from(
    new Set(
      [expected.title, expected.englishTitle, expected.romajiTitle, expected.japaneseTitle, ...(expected.synonyms || [])]
        .map((t) => sanitizeTitleText(t))
        .filter((t) => t && !isPlaceholderTitle(t))
    )
  );
  const candTitles = Array.from(
    new Set(
      [candidate.title, candidate.englishTitle, candidate.romajiTitle, candidate.japaneseTitle, ...(candidate.synonyms || [])]
        .map((t) => sanitizeTitleText(t))
        .filter((t) => t && !isPlaceholderTitle(t))
    )
  );

  // If both sides have non-placeholder titles, validate strict title + season + format compatibility
  let bestTitleScore = 0;
  if (expTitles.length > 0 && candTitles.length > 0) {
    for (const ct of candTitles) {
      const sc = scoreStrictTitleMatch(ct, expTitles, {
        formatA: candidate.format,
        formatB: expected.format,
      });
      if (sc > bestTitleScore) bestTitleScore = sc;
    }

    if (bestTitleScore === 0) {
      // Exact ID match allows genuine localized alias unless format differs explicitly (e.g. Movie vs TV)
      const fmtA = normalizeAnimeFormat(expected.format);
      const fmtB = normalizeAnimeFormat(candidate.format);
      if (score >= 96 && (!fmtA || !fmtB || fmtA === fmtB)) {
        return { score: 88, matched: true, ambiguous: true, reason: `${reasons.join(', ')}; title differs across aliases` };
      }
      return { score: 0, matched: false, ambiguous: false, reason: 'title/season/format did not pass strict guard' };
    }
  }

  if (score === 0) {
    score = bestTitleScore;
    if (bestTitleScore > 0) reasons.push(`title score ${bestTitleScore}`);
  }

  // Format alignment bonus/penalty
  const fmtA = normalizeAnimeFormat(expected.format);
  const fmtB = normalizeAnimeFormat(candidate.format);
  if (fmtA && fmtB) {
    if (fmtA === fmtB) {
      score = Math.min(100, score + 4);
    } else if ((fmtA === 'MOVIE' && fmtB !== 'MOVIE') || (fmtB === 'MOVIE' && fmtA !== 'MOVIE')) {
      return { score: 0, matched: false, ambiguous: false, reason: `format conflict (${fmtA} vs ${fmtB})` };
    } else {
      score = Math.max(0, score - 12);
    }
  }

  // Season parity check
  const expSeason = expected.seasonNumber || extractSeasonFromTitle(expected.title);
  const candSeason = candidate.seasonNumber || extractSeasonFromTitle(candidate.title);
  if (expSeason !== candSeason && bestTitleScore < 98 && score < 96) {
    return { score: 0, matched: false, ambiguous: false, reason: `season conflict (s${candSeason} != s${expSeason})` };
  }

  // Release year proximity guard
  if (expected.year && candidate.year && Math.abs(expected.year - candidate.year) > 1 && score < 96) {
    score = Math.max(0, score - 15);
    reasons.push(`year delta ${Math.abs(expected.year - candidate.year)}y`);
  } else if (expected.year && candidate.year && expected.year === candidate.year) {
    score = Math.min(100, score + 3);
  }

  const matched = score >= 75;
  const ambiguous = matched && score < 86;
  return {
    score,
    matched,
    ambiguous,
    reason: reasons.join(', ') || 'matched',
  };
}

export function upsertCanonicalIdentity(input: {
  anilistId?: number | null;
  malId?: number | null;
  kitsuId?: number | null;
  tmdbId?: number | null;
  title?: string | null;
  englishTitle?: string | null;
  romajiTitle?: string | null;
  japaneseTitle?: string | null;
  synonyms?: string[];
  format?: string | null;
  year?: number | null;
  seasonNumber?: number | null;
  episodeCount?: number | null;
  providerKey?: string;
  providerItemId?: string;
  confidence?: number;
  needsReview?: boolean;
  reviewReason?: string;
}): CanonicalAnimeIdentity {
  const cleanTitle = sanitizeTitleText(input.title || input.englishTitle || input.romajiTitle || '');
  const alId = input.anilistId && Number.isFinite(input.anilistId) && input.anilistId > 0 ? Number(input.anilistId) : null;
  const malId = input.malId && Number.isFinite(input.malId) && input.malId > 0 ? Number(input.malId) : null;
  const seasonNum = input.seasonNumber || extractSeasonFromTitle(cleanTitle || input.romajiTitle);
  const fmt = normalizeAnimeFormat(input.format || cleanTitle);

  let canonicalKey =
    (alId ? canonicalByAlId.get(alId) : undefined) ||
    (malId ? canonicalByMalId.get(malId) : undefined) ||
    buildCanonicalKey({ anilistId: alId, malId, title: cleanTitle, format: fmt, season: seasonNum });

  const existing = canonicalByKey.get(canonicalKey);
  const mergedSynonyms = Array.from(
    new Set(
      [
        ...(existing?.synonyms || []),
        ...(input.synonyms || []),
        input.englishTitle || '',
        input.romajiTitle || '',
        input.japaneseTitle || '',
      ]
        .map((s) => sanitizeTitleText(s))
        .filter((s) => s && !isPlaceholderTitle(s))
    )
  );

  const mergedProviderIds: Record<string, string> = {
    ...(existing?.providerIds || {}),
  };
  if (input.providerKey && input.providerItemId) {
    mergedProviderIds[input.providerKey] = String(input.providerItemId);
    canonicalByProviderId.set(`${input.providerKey}:${input.providerItemId}`, canonicalKey);
  }

  const record: CanonicalAnimeIdentity = {
    canonicalKey,
    anilistId: alId ?? existing?.anilistId ?? null,
    malId: malId ?? existing?.malId ?? null,
    kitsuId: input.kitsuId ?? existing?.kitsuId ?? null,
    tmdbId: input.tmdbId ?? existing?.tmdbId ?? null,
    title: cleanTitle && !isPlaceholderTitle(cleanTitle) ? cleanTitle : (existing?.title || cleanTitle || canonicalKey),
    englishTitle: sanitizeTitleText(input.englishTitle) || existing?.englishTitle || null,
    romajiTitle: sanitizeTitleText(input.romajiTitle) || existing?.romajiTitle || null,
    japaneseTitle: sanitizeTitleText(input.japaneseTitle) || existing?.japaneseTitle || null,
    synonyms: mergedSynonyms,
    format: fmt || existing?.format || 'TV',
    year: input.year ?? existing?.year ?? null,
    seasonNumber: seasonNum || existing?.seasonNumber || 1,
    episodeCount: input.episodeCount ?? existing?.episodeCount ?? null,
    providerIds: mergedProviderIds,
    confidence: input.confidence ?? existing?.confidence ?? (alId ? 100 : malId ? 95 : 80),
    needsReview: Boolean(input.needsReview),
    reviewReason: input.reviewReason || existing?.reviewReason,
    updatedAt: Date.now(),
  };

  // Cap in-memory registry cleanly at 5000 entries
  if (!canonicalByKey.has(canonicalKey) && canonicalByKey.size >= 5000) {
    const oldestKey = canonicalByKey.keys().next().value;
    if (oldestKey) canonicalByKey.delete(oldestKey);
  }

  canonicalByKey.set(canonicalKey, record);
  if (record.anilistId) canonicalByAlId.set(record.anilistId, canonicalKey);
  if (record.malId) canonicalByMalId.set(record.malId, canonicalKey);

  return record;
}

export function getCanonicalIdentity(lookup: {
  canonicalKey?: string;
  anilistId?: number | null;
  malId?: number | null;
  providerKey?: string;
  providerItemId?: string;
}): CanonicalAnimeIdentity | null {
  if (lookup.canonicalKey && canonicalByKey.has(lookup.canonicalKey)) {
    return canonicalByKey.get(lookup.canonicalKey)!;
  }
  if (lookup.anilistId && canonicalByAlId.has(Number(lookup.anilistId))) {
    const k = canonicalByAlId.get(Number(lookup.anilistId))!;
    return canonicalByKey.get(k) || null;
  }
  if (lookup.malId && canonicalByMalId.has(Number(lookup.malId))) {
    const k = canonicalByMalId.get(Number(lookup.malId))!;
    return canonicalByKey.get(k) || null;
  }
  if (lookup.providerKey && lookup.providerItemId) {
    const k = canonicalByProviderId.get(`${lookup.providerKey}:${lookup.providerItemId}`);
    if (k) return canonicalByKey.get(k) || null;
  }
  return null;
}

export function recordAmbiguousMatchForReview(entry: {
  canonicalKey: string;
  targetTitle: string;
  providerKey: string;
  providerItemId: string;
  candidateTitle: string;
  confidence: number;
  reason: string;
}): void {
  const id = `${entry.providerKey}:${entry.canonicalKey}:${entry.providerItemId}`;
  if (reviewQueue.size > 300) {
    const first = reviewQueue.keys().next().value;
    if (first) reviewQueue.delete(first);
  }
  reviewQueue.set(id, {
    id,
    ...entry,
    createdAt: Date.now(),
  });
}

export function verifyResolvedEpisodeIdentity(params: {
  payload: any;
  expectedAlId?: number | null;
  expectedMalId?: number | null;
  expectedEp: number;
  expectedTitles?: string[];
  expectedFormat?: string | null;
  allowUnverified?: boolean;
}): { ok: boolean; verified: boolean; status: 'verified' | 'unverified' | 'conflict'; reason?: string } {
  const { payload, expectedAlId, expectedMalId, expectedEp, expectedTitles = [], expectedFormat, allowUnverified = false } = params;
  if (!payload || typeof payload !== 'object') {
    return { ok: false, verified: false, status: 'conflict', reason: 'Empty payload' };
  }

  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && pEp !== '') {
    const numEp = Number(pEp);
    if (Number.isFinite(numEp) && numEp > 0 && numEp !== expectedEp) {
      return { ok: false, verified: false, status: 'conflict', reason: `Episode mismatch: expected ${expectedEp}, got ${numEp}` };
    }
  }

  const pAl = payload.anilistId !== undefined && payload.anilistId !== null && /^\d+$/.test(String(payload.anilistId))
    ? Number(payload.anilistId)
    : null;
  if (expectedAlId && pAl && pAl !== expectedAlId) {
    return { ok: false, verified: false, status: 'conflict', reason: `AniList ID mismatch: expected ${expectedAlId}, got ${pAl}` };
  }

  const pMal = payload.malId !== undefined && payload.malId !== null && /^\d+$/.test(String(payload.malId))
    ? Number(payload.malId)
    : null;
  if (expectedMalId && pMal && pMal !== expectedMalId) {
    return { ok: false, verified: false, status: 'conflict', reason: `MAL ID mismatch: expected ${expectedMalId}, got ${pMal}` };
  }

  const fmtA = normalizeAnimeFormat(payload.format || payload.mediaFormat || payload.type);
  const fmtB = normalizeAnimeFormat(expectedFormat);
  if (fmtA && fmtB && ((fmtA === 'MOVIE' && fmtB !== 'MOVIE') || (fmtB === 'MOVIE' && fmtA !== 'MOVIE'))) {
    return { ok: false, verified: false, status: 'conflict', reason: `Format conflict: expected ${fmtB}, got ${fmtA}` };
  }

  // If canonical AniList or MAL ID explicitly matches (with no ID/episode/format conflict), preserve identity across script/language differences
  if ((expectedAlId && pAl && pAl === expectedAlId) || (expectedMalId && pMal && pMal === expectedMalId)) {
    return { ok: true, verified: true, status: 'verified' };
  }

  const pTitles = Array.from(
    new Set(
      [
        payload.animeTitle,
        payload.title,
        payload.anime,
        payload.matchedTitle,
        payload.englishTitle,
        payload.romajiTitle,
        payload.japaneseTitle,
        ...(Array.isArray(payload.alternateTitles) ? payload.alternateTitles : []),
        ...(Array.isArray(payload.synonyms) ? payload.synonyms : []),
      ]
        .map((t) => sanitizeTitleText(typeof t === 'string' ? t : ''))
        .filter((t) => t && !isPlaceholderTitle(t))
    )
  );
  const validTitles = expectedTitles.map((t) => sanitizeTitleText(t)).filter((t) => t && !isPlaceholderTitle(t));
  if (pTitles.length > 0 && validTitles.length > 0) {
    const matchesTitle = pTitles.some((pt) =>
      validTitles.some((t) =>
        titlesMatchStrictly(pt, t, {
          formatA: fmtA || undefined,
          formatB: fmtB || undefined,
        })
      )
    );
    if (!matchesTitle) {
      return { ok: false, verified: false, status: 'conflict', reason: `Title mismatch: expected "${validTitles[0]}", got "${pTitles[0]}"` };
    }
    return { ok: true, verified: true, status: 'verified' };
  }

  if (allowUnverified) {
    return { ok: true, verified: false, status: 'unverified', reason: 'Unverified metadata' };
  }
  return {
    ok: false,
    verified: false,
    status: 'unverified',
    reason: 'Payload lacks matching AniList/MAL ID and comparable anime title',
  };
}

export function getCanonicalDiagnosticsSummary() {
  const mappings = Array.from(canonicalByKey.values());
  return {
    totalMappings: mappings.length,
    ambiguousCount: reviewQueue.size,
    reviewQueue: Array.from(reviewQueue.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50),
    sampleMappings: mappings.slice(-15).reverse(),
  };
}
