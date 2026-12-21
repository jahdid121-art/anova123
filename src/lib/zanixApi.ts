import type { Anime, Episode } from '../types';

export interface ZanixAnimeSummary {
  id: string;
  slug?: string;
  anilistId?: number | null;
  malId?: number | null;
  title: string;
  japaneseTitle?: string;
  poster?: string;
  format?: string;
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

export interface ZanixHomeResponse {
  success: boolean;
  configured: boolean;
  spotlight: ZanixAnimeSummary[];
  newAdded: ZanixAnimeSummary[];
  top10: ZanixAnimeSummary[];
  genres: string[];
  error?: string;
}

export interface ZanixSearchResponse {
  success: boolean;
  configured: boolean;
  page: number;
  hasNextPage: boolean;
  count: number;
  results: ZanixAnimeSummary[];
  error?: string;
}

export interface ZanixDetailData {
  id: string;
  slug?: string;
  title: string;
  jname?: string;
  poster?: string;
  description?: string;
  genres?: string[];
  type?: string;
  duration?: string;
  status?: string;
  subCount?: number;
  dubCount?: number;
  totalEpisodes?: number;
  anilistId?: number | null;
  malId?: number | null;
  metadata?: {
    type?: string;
    premiered?: string;
    aired?: string;
    status?: string;
    duration?: string;
    studios?: string;
    score?: string;
  };
}

export interface ZanixEpisodeItem {
  episodeId: string;
  number: number;
  title: string;
  jname?: string;
  isFiller?: boolean;
  subAvailable?: boolean;
  dubAvailable?: boolean;
}

export interface ZanixEpisodesResponse {
  success: boolean;
  configured: boolean;
  animeId?: string;
  slug?: string;
  animeTitle?: string;
  anilistId?: number | null;
  malId?: number | null;
  totalEpisodes?: number;
  count: number;
  episodes: ZanixEpisodeItem[];
  error?: string;
}

export interface ZanixServerInfo {
  id: string;
  serverId: string;
  serverCode?: string;
  name: string;
  resolver: string;
  category: 'sub' | 'dub' | 'raw';
  lang: string;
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
  status: 'ready' | 'cloudflare_protected' | 'unavailable';
  warning?: string;
}

export interface ZanixMatchEpisodeResponse {
  success: boolean;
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
  hasRaw?: boolean;
  sub: ZanixServerInfo[];
  dub: ZanixServerInfo[];
  raw?: ZanixServerInfo[];
  error?: string;
}

export interface ZanixResolvedServer {
  serverId: string;
  serverCode: string;
  serverName: string;
  resolver: string;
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
  streamUrl: string | null;
  embedUrl: string | null;
  resolution: string | null;
  subtitles: Array<{
    url: string;
    lang: string;
    label: string;
    kind: string;
    default?: boolean;
  }>;
  thumbnailsUrl: string | null;
  intro: { start: number; end: number } | null;
  outro: { start: number; end: number } | null;
}

export interface ZanixResolveEpisodeResponse {
  success: boolean;
  ok: boolean;
  configured: boolean;
  episodeId: string;
  audioType: 'sub' | 'dub' | 'raw';
  dubUnavailable?: boolean;
  subUnavailable?: boolean;
  rawUnavailable?: boolean;
  provenance?: {
    anilistId?: number | null;
    malId?: number | null;
    animeTitle?: string;
    episodeNumber?: number;
    hasSub?: boolean;
    hasDub?: boolean;
  } | null;
  servers: ZanixResolvedServer[];
  recommendedServerCode: string | null;
  error?: string;
}

async function fetchJsonSafe<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal,
    });
    const data = await res.json().catch(() => null);
    return data as T | null;
  } catch {
    return null;
  }
}

/**
 * Converts a Zanix anime summary into an AnOvA Anime card item.
 * Keeps Sub & Dub strictly separate (never sets Multi-Audio on separate streams).
 */
export function mapZanixSummaryToAnime(item: ZanixAnimeSummary): Anime {
  const alId = item.anilistId && item.anilistId > 0 ? Number(item.anilistId) : undefined;
  const malId = item.malId && item.malId > 0 ? Number(item.malId) : undefined;
  const subCount = typeof item.subCount === 'number' && item.subCount > 0 ? item.subCount : undefined;
  const dubCount = typeof item.dubCount === 'number' && item.dubCount > 0 ? item.dubCount : undefined;
  const subAvailable =
    item.subAvailable !== undefined ? Boolean(item.subAvailable) : Boolean(subCount && subCount > 0);
  const dubAvailable =
    item.dubAvailable !== undefined ? Boolean(item.dubAvailable) : Boolean(dubCount && dubCount > 0);
  const totalEpisodes =
    (typeof item.totalEpisodes === 'number' && item.totalEpisodes > 0 ? item.totalEpisodes : undefined) ||
    subCount ||
    dubCount;

  return {
    id: alId ? String(alId) : `zanix-${item.id}`,
    title: item.title,
    japaneseTitle: item.japaneseTitle,
    poster: item.poster || '',
    banner: item.poster || '',
    type: item.format || 'TV',
    format: item.format || 'TV',
    year: item.year || undefined,
    episodes: totalEpisodes,
    rating: item.rating || undefined,
    subAvailable,
    dubAvailable,
    sub: subAvailable,
    dub: dubAvailable,
    subCount,
    dubCount,
    anilistId: alId,
    al_id: alId,
    malId,
    mal_id: malId,
    provider: 'zanix',
    zanixId: item.id,
    zanixSlug: item.slug,
  };
}

export function mapZanixDetailToAnime(detail: ZanixDetailData, fallbackZanixId?: string): Anime {
  const zanixId = String(detail.id || fallbackZanixId || '').replace(/^zanix-/i, '');
  const alId = detail.anilistId && detail.anilistId > 0 ? Number(detail.anilistId) : undefined;
  const malId = detail.malId && detail.malId > 0 ? Number(detail.malId) : undefined;
  const subCount = typeof detail.subCount === 'number' && detail.subCount > 0 ? detail.subCount : undefined;
  const dubCount = typeof detail.dubCount === 'number' && detail.dubCount > 0 ? detail.dubCount : undefined;
  const totalEpisodes = detail.totalEpisodes || subCount || dubCount || undefined;
  const airedYearMatch = String(detail.metadata?.premiered || detail.metadata?.aired || '').match(/\b(19\d{2}|20\d{2})\b/);
  const year = airedYearMatch ? Number(airedYearMatch[1]) : undefined;

  return {
    id: alId ? String(alId) : `zanix-${zanixId}`,
    title: detail.title,
    japaneseTitle: detail.jname || undefined,
    poster: detail.poster || '',
    banner: detail.poster || '',
    description: detail.description || undefined,
    synopsis: detail.description || undefined,
    genres: Array.isArray(detail.genres) ? detail.genres : undefined,
    type: detail.type || detail.metadata?.type || 'TV',
    format: detail.type || detail.metadata?.type || 'TV',
    duration: detail.duration || detail.metadata?.duration || undefined,
    status: detail.status || detail.metadata?.status || undefined,
    studio: detail.metadata?.studios || undefined,
    rating: detail.metadata?.score || undefined,
    year,
    episodes: totalEpisodes,
    subAvailable: Boolean(subCount && subCount > 0),
    dubAvailable: Boolean(dubCount && dubCount > 0),
    sub: Boolean(subCount && subCount > 0),
    dub: Boolean(dubCount && dubCount > 0),
    subCount,
    dubCount,
    anilistId: alId,
    al_id: alId,
    malId,
    mal_id: malId,
    provider: 'zanix',
    zanixId,
    zanixSlug: detail.slug,
  };
}

export function mapZanixEpisodesToEpisodes(items: ZanixEpisodeItem[]): Episode[] {
  return items.map((ep) => ({
    id: `zanix-ep-${ep.episodeId}`,
    zanixEpisodeId: ep.episodeId,
    number: ep.number,
    title: ep.title || `Episode ${ep.number}`,
    filler: Boolean(ep.isFiller),
    hasSub: ep.subAvailable,
    hasDub: ep.dubAvailable,
  }));
}

export async function getZanixHealth(signal?: AbortSignal): Promise<{ ok: boolean; healthState?: string } | null> {
  return fetchJsonSafe('/api/zanix/health', signal);
}

export async function getZanixHome(signal?: AbortSignal): Promise<ZanixHomeResponse | null> {
  return fetchJsonSafe<ZanixHomeResponse>('/api/zanix/home', signal);
}

export async function searchZanixAnime(
  query: string,
  page: number = 1,
  signal?: AbortSignal
): Promise<ZanixSearchResponse | null> {
  const q = String(query || '').trim();
  if (!q) return null;
  const url = `/api/zanix/search?q=${encodeURIComponent(q)}&page=${Math.max(1, page)}`;
  return fetchJsonSafe<ZanixSearchResponse>(url, signal);
}

export async function getZanixAnimeDetail(
  idOrSlug: string,
  signal?: AbortSignal
): Promise<{ success: boolean; data: ZanixDetailData | null; error?: string } | null> {
  const clean = String(idOrSlug || '').trim().replace(/^zanix-/i, '');
  if (!clean) return null;
  return fetchJsonSafe(`/api/zanix/anime/${encodeURIComponent(clean)}`, signal);
}

export async function getZanixAnimeEpisodes(
  idOrSlug: string,
  signal?: AbortSignal
): Promise<ZanixEpisodesResponse | null> {
  const clean = String(idOrSlug || '').trim().replace(/^zanix-/i, '');
  if (!clean) return null;
  return fetchJsonSafe<ZanixEpisodesResponse>(`/api/zanix/anime/${encodeURIComponent(clean)}/episodes`, signal);
}

export async function getZanixEpisodeServers(
  episodeId: string,
  episodeNumber: number = 1,
  signal?: AbortSignal
): Promise<{
  success: boolean;
  episodeId: string;
  sub: ZanixServerInfo[];
  dub: ZanixServerInfo[];
  raw?: ZanixServerInfo[];
  hasRaw?: boolean;
  error?: string;
} | null> {
  const clean = String(episodeId || '').trim();
  if (!clean) return null;
  return fetchJsonSafe(`/api/zanix/episode/${encodeURIComponent(clean)}/servers?ep=${Math.max(1, episodeNumber)}`, signal);
}

export async function matchZanixEpisode(
  params: {
    zanixId?: string | null;
    anilistId?: number | string | null;
    malId?: number | string | null;
    title?: string;
    titles?: string[];
    format?: string;
    episode: number;
  },
  signal?: AbortSignal
): Promise<ZanixMatchEpisodeResponse | null> {
  const qs = new URLSearchParams();
  if (params.zanixId) qs.set('zanixId', String(params.zanixId).replace(/^zanix-/i, ''));
  if (params.anilistId && Number(params.anilistId) > 0) qs.set('anilistId', String(params.anilistId));
  if (params.malId && Number(params.malId) > 0) qs.set('malId', String(params.malId));
  if (params.title) qs.set('title', params.title);
  if (Array.isArray(params.titles) && params.titles.length > 0) {
    qs.set('titles', params.titles.slice(0, 4).join('|'));
  }
  if (params.format) qs.set('format', params.format);
  qs.set('ep', String(Math.max(1, Number(params.episode) || 1)));
  return fetchJsonSafe<ZanixMatchEpisodeResponse>(`/api/zanix/match-episode?${qs.toString()}`, signal);
}

export async function resolveZanixEpisode(
  episodeId: string,
  audioType: 'sub' | 'dub' | 'raw',
  signal?: AbortSignal,
  refresh: boolean = false
): Promise<ZanixResolveEpisodeResponse | null> {
  const clean = String(episodeId || '').trim();
  if (!clean) return null;
  const type = audioType === 'dub' ? 'dub' : audioType === 'raw' ? 'raw' : 'sub';
  const refreshQs = refresh ? '&refresh=1' : '';
  return fetchJsonSafe<ZanixResolveEpisodeResponse>(
    `/api/zanix/episode/${encodeURIComponent(clean)}/resolve?type=${type}${refreshQs}`,
    signal
  );
}
