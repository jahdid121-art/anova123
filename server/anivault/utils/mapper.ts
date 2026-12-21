import { cacheGet, cacheSet } from './cache.ts';
import {
  fetchAniVaultApiJson,
  fetchAnivexaApiJson,
} from '../../providers/adapters/index.ts';

export interface SiteIds {
  anilistId: number | null;
  malId: number | null;
  title: string;
  altTitle?: string | null;
  siteIds: {
    zoro?: string;
    gogoanime?: string;
    animeheaven?: string;
    anidao?: string;
    anikoto?: string;
    desidub?: string;
  };
}

// MAL ID → AniList ID via Approved API 1 (/api/anilist/id)
export async function malToAnilist(malId: number): Promise<number | null> {
  const cacheKey = `mal2al:${malId}`;
  const cached = cacheGet<number>(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetchAniVaultApiJson<any>(`/api/anilist/id?malId=${encodeURIComponent(String(malId))}`, {
      timeoutMs: 6500,
    });
    const id = Number(res.data?.anilistId ?? res.data?.id ?? 0) || null;
    if (id) cacheSet(cacheKey, id);
    return id;
  } catch {
    return null;
  }
}

// AniList ID → metadata + site-specific IDs via Approved API 1 (/api/info) + API 2 (/map/:anilistId)
export async function getSiteIds(
  anilistId: number,
  source?: 'animeheaven' | 'anikoto' | 'desidub' | 'megaplay'
): Promise<SiteIds | null> {
  const cacheKey = `siteids:${anilistId}:${source || 'default'}`;
  const cached = cacheGet<SiteIds>(cacheKey);
  if (cached) return cached;

  const qs = new URLSearchParams({ anilistId: String(anilistId) });
  if (source) qs.set('source', source);

  const [avRes, mapRes] = await Promise.all([
    fetchAniVaultApiJson<any>(`/api/info?${qs.toString()}`, { timeoutMs: 7000 }).catch(() => null),
    fetchAnivexaApiJson<any>(`/map/${anilistId}`, { timeoutMs: 5500 }).catch(() => null),
  ]);

  const av = avRes?.ok && avRes.data ? avRes.data : null;
  const mappings = mapRes?.ok && mapRes.data?.mappings ? mapRes.data.mappings : null;

  if (!av && !mappings) return null;

  const rawTitle = String(av?.title || mappings?.title || 'Unknown').trim() || 'Unknown';
  const slug = rawTitle
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

  const result: SiteIds = {
    anilistId: Number(av?.anilistId ?? mappings?.aniId ?? mappings?.id ?? anilistId) || anilistId,
    malId: Number(av?.malId ?? mappings?.malId ?? 0) || null,
    title: rawTitle,
    altTitle: av?.altTitle || null,
    siteIds: {
      ...(av?.siteIds && typeof av.siteIds === 'object' ? av.siteIds : {}),
      ...(!av?.siteIds?.zoro && rawTitle !== 'Unknown' && slug ? { zoro: `${slug}-${anilistId}` } : {}),
    },
  };

  cacheSet(cacheKey, result);
  return result;
}

// MAL ID → SiteIds via Approved API 1 (/api/info + /api/anime fallback)
export async function getSiteIdsByMal(
  malId: number,
  source?: 'animeheaven' | 'anikoto' | 'desidub' | 'megaplay'
): Promise<SiteIds | null> {
  const cacheKey = `siteids:mal:${malId}:${source || 'default'}`;
  const cached = cacheGet<SiteIds>(cacheKey);
  if (cached) return cached;

  const qs = new URLSearchParams({ malId: String(malId) });
  if (source) qs.set('source', source);

  const [infoRes, animeRes] = await Promise.all([
    fetchAniVaultApiJson<any>(`/api/info?${qs.toString()}`, { timeoutMs: 7000 }).catch(() => null),
    fetchAniVaultApiJson<any>(`/api/anime?malId=${malId}`, { timeoutMs: 7000 }).catch(() => null),
  ]);

  const info = infoRes?.ok && infoRes.data ? infoRes.data : null;
  const details = animeRes?.ok && animeRes.data?.data ? animeRes.data.data : null;
  if (!info && !details) return null;

  const romajiTitle = details?.title || info?.title || null;
  const englishTitle = details?.titleEnglish || null;

  const result: SiteIds = {
    anilistId: Number(info?.anilistId ?? 0) || null,
    malId,
    title: romajiTitle || englishTitle || 'Unknown',
    altTitle: englishTitle && romajiTitle && englishTitle !== romajiTitle ? englishTitle : null,
    siteIds: info?.siteIds && typeof info.siteIds === 'object' ? info.siteIds : {},
  };

  cacheSet(cacheKey, result);
  return result;
}

// Search via Approved API 1 (/api/search)
export async function searchAnilist(query: string): Promise<{
  id: number | null;
  malId: number | null;
  title: string;
  coverImage: string;
  episodes: number | null;
  status: string;
  format: string;
}[]> {
  const cacheKey = `alsearch:${query.toLowerCase().trim()}`;
  const cached = cacheGet<any[]>(cacheKey);
  if (cached) return cached;

  const res = await fetchAniVaultApiJson<any>(`/api/search?q=${encodeURIComponent(query)}&limit=10`, {
    timeoutMs: 7000,
  });
  const raw = res.data;
  const list: any[] = Array.isArray(raw?.results)
    ? raw.results
    : Array.isArray(raw?.data)
    ? raw.data
    : Array.isArray(raw)
    ? raw
    : [];

  const results = list.map((m: any) => ({
    id: Number(m?.anilistId ?? m?.id ?? 0) || null,
    malId: Number(m?.malId ?? m?.idMal ?? 0) || null,
    title: m?.englishTitle || m?.title || m?.romajiTitle || 'Unknown',
    coverImage: m?.coverImage || m?.poster || m?.image || '',
    episodes: m?.episodes ?? null,
    status: m?.status || '',
    format: m?.format || m?.type || '',
  }));

  if (results.length > 0) {
    cacheSet(cacheKey, results, 'episodes');
  }
  return results;
}
