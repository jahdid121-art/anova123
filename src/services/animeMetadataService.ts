// Anime Metadata Enrichment Service
// Backed exclusively by /api/anime-metadata (Approved APIs 1-3: AniVault, Anivexa, ReNime)

export interface AnimeMetadata {
  anilistId?: string;
  malId?: string;
  title: string;
  englishTitle?: string;
  romajiTitle?: string;
  japaneseTitle?: string;
  nativeTitle?: string;
  poster: string;
  banner: string;
  description: string;
  genres: string[];
  episodesCount?: number;
  rating?: string;
  type?: string;
  status?: string;
  studio?: string;
  source?: 'anivault' | 'anivexa' | 'renime' | 'fallback';
}

const CACHE_KEY = 'anova_anime_metadata_cache_v6';
const MEMORY_CACHE = new Map<string, AnimeMetadata>();
const METADATA_INFLIGHT = new Map<string, Promise<AnimeMetadata | null>>();
const FAILED_IMAGE_URLS = new Set<string>();

export function markImageUrlFailed(url?: string): void {
  if (!url || typeof url !== 'string') return;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:')) return;
  FAILED_IMAGE_URLS.add(trimmed);
  for (const [k, meta] of MEMORY_CACHE.entries()) {
    if (meta.poster === trimmed) {
      MEMORY_CACHE.delete(k);
    }
  }
}

export function isFailedImageUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  return FAILED_IMAGE_URLS.has(url.trim());
}

// Load initial persistent cache from localStorage and purge stale v3/v4/v5 keys
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem('anova_anime_metadata_cache_v3');
    localStorage.removeItem('anova_anime_metadata_cache_v4');
    localStorage.removeItem('anova_anime_metadata_cache_v5');
    const stored = localStorage.getItem(CACHE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      Object.entries(parsed).forEach(([k, v]) => {
        const meta = v as AnimeMetadata;
        if (meta && meta.poster && !String(meta.poster).toLowerCase().startsWith('data:image/svg')) {
          MEMORY_CACHE.set(k, meta);
        }
      });
    }
  } catch (_) {}
}

const saveCacheToStorage = () => {
  if (typeof window === 'undefined') return;
  try {
    const obj: Record<string, AnimeMetadata> = {};
    const entries = Array.from(MEMORY_CACHE.entries()).slice(-600);
    entries.forEach(([k, v]) => {
      if (v?.poster && !String(v.poster).toLowerCase().startsWith('data:image/svg')) {
        obj[k] = v;
      }
    });
    localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
  } catch (_) {}
};

/**
 * Check if image URL is invalid, broken, or contains ToonStream / ST branding logos
 */
export function isInvalidImage(url?: string): boolean {
  if (!url || typeof url !== 'string') return true;
  if (isFailedImageUrl(url)) return true;
  const lower = url.toLowerCase().trim();
  if (!lower || lower.length < 8) return true;

  // Reject generated SVG placeholders so cards/details recover real artwork
  if (lower.startsWith('data:image/svg')) return true;

  // Unsplash placeholders or broken dummy filenames
  if (
    lower.includes('images.unsplash.com') ||
    lower.includes('photo-1578632767115-351597cf2477') ||
    lower.includes('photo-15') ||
    lower.includes('photo-16') ||
    lower.includes('bx11111') ||
    lower.includes('bx131083') ||
    lower.includes('dynamic.jpg')
  ) {
    return true;
  }

  // Default / generic branding logo or broken placeholder
  const isLogo = (
    lower.includes('/st.png') ||
    lower.includes('/st.jpg') ||
    lower.includes('/st.webp') ||
    lower.includes('/default.jpg') ||
    lower.includes('/default.png') ||
    lower.includes('st-logo') ||
    lower.includes('toonstream-logo') ||
    lower.includes('/logo.png') ||
    lower.includes('cropped-') ||
    lower.includes('favicon') ||
    lower.includes('default-poster') ||
    lower.includes('placeholder') ||
    lower.includes('noimg')
  );
  if (isLogo) return true;

  return false;
}

/**
 * Clean anime title for accurate API searching
 */
export function cleanTitleForMetadataSearch(rawTitle: string): string {
  if (!rawTitle) return '';
  let cleaned = String(rawTitle)
    .replace(/^toonstream-/i, '')
    .replace(/^moviebox-/i, '')
    .replace(/^anikoto-/i, '')
    .replace(/\b\d+x\d+\b/gi, '') // Remove season x episode like 1x4
    .replace(/\bSeason\s*\d+\b/gi, '')
    .replace(/\bEpisode\s*\d+\b/gi, '')
    .replace(/-\s*toonstream.*$/i, '')
    .replace(/-\s*anova.*$/i, '')
    .replace(/\b(hindi|english|sub|dub|dubbed)\b/gi, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

function titlesMatchClosely(query: string, ...candidates: (string | undefined)[]): boolean {
  const normQ = String(query || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const qTokens = normQ.split(' ').filter((w) => w.length >= 2 || /[\u3040-\u30ff\u4e00-\u9faf]/.test(w));
  if (qTokens.length === 0) return false;
  for (const cand of candidates) {
    if (!cand) continue;
    const normC = String(cand).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!normC) continue;
    if (normC === normQ || normC.replace(/\s+/g, '') === normQ.replace(/\s+/g, '')) return true;
    const cTokens = new Set(normC.split(' ').filter((w) => w.length >= 2 || /[\u3040-\u30ff\u4e00-\u9faf]/.test(w)));
    const overlap = qTokens.filter((w) => cTokens.has(w)).length;
    if (overlap >= Math.ceil(qTokens.length * 0.7)) return true;
  }
  return false;
}

/**
 * Synchronously get cached metadata if available (exact normalized title or AniList ID key)
 */
export function getCachedMetadata(rawTitle: string, optionalAnilistId?: string | number): AnimeMetadata | null {
  const idStr = optionalAnilistId !== undefined && optionalAnilistId !== null ? String(optionalAnilistId).trim() : '';
  if (idStr && /^\d+$/.test(idStr)) {
    const byId = MEMORY_CACHE.get(`id:${idStr}`);
    if (byId && !isInvalidImage(byId.poster)) return byId;
  }
  if (!rawTitle) return null;
  const rawKey = rawTitle.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (rawKey && MEMORY_CACHE.has(rawKey)) {
    const hit = MEMORY_CACHE.get(rawKey)!;
    if (!isInvalidImage(hit.poster)) return hit;
  }
  return null;
}

export interface FetchMetadataOptions {
  malId?: string | number;
  japaneseTitle?: string;
  romajiTitle?: string;
  excludeUrls?: string[];
}

export async function fetchAnimeMetadata(
  rawTitle: string,
  optionalAnilistId?: string | number,
  options?: FetchMetadataOptions
): Promise<AnimeMetadata | null> {
  const cleanQuery = cleanTitleForMetadataSearch(rawTitle);
  const numericId =
    optionalAnilistId !== undefined && optionalAnilistId !== null && /^\d+$/.test(String(optionalAnilistId).trim())
      ? String(optionalAnilistId).trim()
      : '';
  const numericMalId =
    options?.malId !== undefined && options?.malId !== null && /^\d+$/.test(String(options.malId).trim())
      ? String(options.malId).trim()
      : '';
  const excludedSet = new Set((options?.excludeUrls || []).map((u) => String(u || '').trim()).filter(Boolean));
  const isExcludedOrInvalid = (u?: string) => !u || isInvalidImage(u) || excludedSet.has(u.trim());

  if ((!cleanQuery || cleanQuery.length < 2) && !numericId && !numericMalId && !options?.japaneseTitle) return null;

  const exactRawKey = (rawTitle || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const existing = getCachedMetadata(rawTitle, numericId);
  if (existing && !isExcludedOrInvalid(existing.poster)) {
    return existing;
  }

  const dedupeKey = `${numericId ? `id:${numericId}:` : ''}${numericMalId ? `mal:${numericMalId}:` : ''}${exactRawKey || cleanQuery.toLowerCase()}${excludedSet.size ? `:ex${excludedSet.size}` : ''}`;
  const inflight = METADATA_INFLIGHT.get(dedupeKey);
  if (inflight) return inflight;

  const titleCandidatesFromInput = [rawTitle, cleanQuery, options?.japaneseTitle, options?.romajiTitle].filter(Boolean) as string[];
  const matchesAnyInputTitle = (...cands: (string | undefined)[]) =>
    titleCandidatesFromInput.some((q) => titlesMatchClosely(q, ...cands));

  const task = (async (): Promise<AnimeMetadata | null> => {
    // Metadata resolves strictly through backend /api/anime-metadata (Approved APIs 1-3 only)
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7500);
      const qs = new URLSearchParams();
      if (cleanQuery || rawTitle) qs.set('title', cleanQuery || rawTitle);
      if (numericId) qs.set('id', numericId);
      if (numericMalId) qs.set('malId', numericMalId);
      if (excludedSet.size > 0) qs.set('exclude', Array.from(excludedSet).join(','));

      const res = await fetch(`/api/anime-metadata?${qs.toString()}`, {
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const json = await res.json();
        const d = json?.data;
        const poster = d?.poster || '';
        const banner = d?.banner || poster;
        const titleMatched = !cleanQuery || matchesAnyInputTitle(d?.title, d?.englishTitle, d?.romajiTitle, d?.nativeTitle, d?.japaneseTitle);
        if (d && !isExcludedOrInvalid(poster) && (numericId || numericMalId || titleMatched)) {
          const parsedScore = d.score && Number(d.score) > 0
            ? String(d.score)
            : (d.rating && !String(d.rating).includes('N/A') ? String(d.rating) : '');
          const result: AnimeMetadata = {
            anilistId: d.anilistId || numericId || undefined,
            malId: d.malId || numericMalId || undefined,
            title: d.title || rawTitle,
            englishTitle: d.englishTitle || d.title || '',
            romajiTitle: d.romajiTitle || '',
            japaneseTitle: d.japaneseTitle || d.nativeTitle || '',
            nativeTitle: d.nativeTitle || d.japaneseTitle || '',
            poster,
            banner: !isInvalidImage(banner) ? banner : poster,
            description: (d.description || '').trim() || `Watch ${d.title || rawTitle} on Anova in HD.`,
            genres: Array.isArray(d.genres)
              ? d.genres
              : typeof d.genres === 'string'
                ? d.genres.split(',').map((g: string) => g.trim()).filter(Boolean)
                : [],
            episodesCount: d.episodesCount || d.episodes ? Number(d.episodesCount || d.episodes) || undefined : undefined,
            rating: parsedScore || undefined,
            type: d.type || 'TV',
            status: d.status || 'Ongoing',
            studio: (Array.isArray(d.studios) ? d.studios[0] : d.studio) || 'Anova',
            source: (json?.source as AnimeMetadata['source']) || 'anivault',
          };
          if (exactRawKey && excludedSet.size === 0) MEMORY_CACHE.set(exactRawKey, result);
          if (numericId && excludedSet.size === 0) MEMORY_CACHE.set(`id:${numericId}`, result);
          saveCacheToStorage();
          return result;
        }
      }
    } catch (_) {}

    return null;
  })();

  METADATA_INFLIGHT.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    METADATA_INFLIGHT.delete(dedupeKey);
  }
}

/**
 * Enrich an anime object with missing description/genres/artwork without ever overwriting
 * its own genuine title, valid poster, or valid banner.
 */
export async function enrichAnimeWithMetadata(anime: any): Promise<any> {
  if (!anime) return anime;

  const rawTitle = String(anime.title || '').trim();
  const hasRealTitle = Boolean(
    rawTitle &&
    !rawTitle.startsWith('Anime #') &&
    !rawTitle.startsWith('Title #') &&
    rawTitle !== 'Unknown Title'
  );
  const cleanTitle = cleanTitleForMetadataSearch(rawTitle);

  const posterInvalid = isInvalidImage(anime.poster);
  const bannerInvalid = isInvalidImage(anime.banner);
  const descriptionHasToonstream = !anime.description || anime.description.toLowerCase().includes('toonstream');

  if (!posterInvalid && !bannerInvalid && !descriptionHasToonstream && anime.genres?.length > 0) {
    return anime;
  }

  let meta = getCachedMetadata(rawTitle);
  if (!meta && cleanTitle) {
    meta = await fetchAnimeMetadata(rawTitle);
  }

  if (meta) {
    const safeTitle = hasRealTitle ? rawTitle : (meta.title || cleanTitle || rawTitle);
    const resolvedPoster = !posterInvalid
      ? anime.poster
      : (!isInvalidImage(meta.poster) ? meta.poster : '');
    const resolvedBanner = !bannerInvalid
      ? anime.banner
      : (!isInvalidImage(meta.banner)
          ? meta.banner
          : (!posterInvalid ? anime.poster : (!isInvalidImage(meta.poster) ? meta.poster : '')));

    return {
      ...anime,
      title: safeTitle,
      poster: resolvedPoster,
      banner: resolvedBanner,
      description: (!descriptionHasToonstream && anime.description)
        ? anime.description
        : (meta.description || anime.description?.replace(/toonstream/gi, 'Anova') || `Watch ${safeTitle} on Anova.`),
      genres: (anime.genres && anime.genres.length > 0) ? anime.genres : (meta.genres || []),
      episodes: anime.episodes || anime.episodesCount || meta.episodesCount || 12,
      rating: anime.rating || meta.rating,
      type: anime.type || meta.type || 'TV',
      status: anime.status || meta.status || 'Ongoing',
      studio: anime.studio || meta.studio || 'Anova'
    };
  }

  const cleanDesc = (anime.description || '').replace(/toonstream/gi, 'Anova');
  const cleanStudio = (anime.studio || '').replace(/toonstream/gi, 'Anova');

  return {
    ...anime,
    title: hasRealTitle ? rawTitle : (cleanTitle || rawTitle),
    poster: !posterInvalid ? anime.poster : '',
    banner: !bannerInvalid ? anime.banner : (!posterInvalid ? anime.poster : ''),
    description: cleanDesc || `Watch ${rawTitle} on Anova.`,
    studio: cleanStudio || 'Anova'
  };
}
