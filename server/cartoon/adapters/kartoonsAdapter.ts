import axios from 'axios';
import { validateExternalHttpUrlSync } from '../../core/urlSecurity.ts';
import { classifyCartoonCandidate, normalizeCartoonSlug } from '../classifier.ts';
import { getKartoonsServerTokenPolicy, readAuthorizedKartoonsServerToken } from '../configStore.ts';
import type {
  CartoonAudioTrack, CartoonContentType, CartoonEpisode, CartoonItem,
  CartoonMovieDetail, CartoonSeasonSummary, CartoonSeriesDetail,
  CartoonServerOption, CartoonStreamResult, CartoonSubtitleTrack,
} from '../types.ts';

const REQUEST_TIMEOUT_MS = 12000;

function safeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const value = raw.trim();
  const check = validateExternalHttpUrlSync(value);
  return check.ok ? value : null;
}
function cleanTokenUrl(raw: string): string {
  const url = new URL(raw);
  for (const key of ['token', 'api_key', 'apikey', 'key', 'secret', 'access_token']) url.searchParams.delete(key);
  return url.toString();
}

export interface KartoonsAdapterOptions {
  baseUrl?: string;
  httpGet?: (url: string, config?: Record<string, unknown>) => Promise<{ status: number; data: any }>;
}

/**
 * Implements the endpoints used by the user's Kartoons extension fork.
 * Shared credentials are used only when the operator has explicitly confirmed
 * that server-side multi-user use is permitted by Kartoons.
 */
export class KartoonsCartoonAdapter {
  private readonly baseUrl: string;
  private readonly httpGet: (url: string, config?: Record<string, unknown>) => Promise<{ status: number; data: any }>;

  constructor(options: KartoonsAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl || process.env.KARTOONS_API_BASE_URL || 'https://api.kartoons.to').trim().replace(/\/+$/, '');
    this.httpGet = options.httpGet || (async (url, config = {}) => {
      const res = await axios.get(url, { timeout: REQUEST_TIMEOUT_MS, validateStatus: () => true, ...config });
      return { status: res.status, data: res.data };
    });
  }

  private base(): string {
    const check = validateExternalHttpUrlSync(this.baseUrl);
    if (!check.ok) throw new Error('Invalid Kartoons API base URL.');
    return this.baseUrl;
  }

  private token(): string {
    const policy = getKartoonsServerTokenPolicy();
    if (!policy.tokenConfigured) throw new Error('KARTOONS_TOKEN_MISSING');
    if (!policy.sharedServerTokenAuthorized) throw new Error('KARTOONS_SHARED_AUTH_NOT_PERMITTED');
    const token = readAuthorizedKartoonsServerToken();
    if (!token) throw new Error('KARTOONS_TOKEN_MISSING');
    return token;
  }

  private async request(path: string, mode: 'cloudstream' | 'stremio' = 'cloudstream'): Promise<any> {
    const token = this.token();
    const suffix = mode === 'cloudstream' ? '/api/cloudstream/' : '/api/stremio/';
    const file = mode === 'stremio' ? `${path}.json` : path;
    const url = new URL(`${this.base()}${suffix}${file}`);
    url.searchParams.set('token', token);
    const res = await this.httpGet(url.toString(), {
      headers: { Accept: 'application/json', Referer: 'https://kartoons.to/', Origin: 'https://kartoons.to' },
    });
    if (res.status === 401 || res.status === 403) throw new Error(`KARTOONS_UPSTREAM_UNAUTHORIZED: HTTP ${res.status}`);
    if (res.status < 200 || res.status >= 300) throw new Error(`Kartoons API returned HTTP ${res.status}`);
    return res.data;
  }

  async checkHealth() {
    const start = Date.now();
    try {
      const policy = getKartoonsServerTokenPolicy();
      if (!policy.tokenConfigured) return { ok: false, status: 0, latencyMs: Date.now() - start, message: 'KARTOONS_SERVER_TOKEN is not configured.' };
      if (!policy.sharedServerTokenAuthorized) return { ok: false, status: 0, latencyMs: Date.now() - start, message: 'Shared server-side token permission has not been confirmed.' };
      const data = await this.request('catalog/show?catalog=popular&page=1&limit=1');
      return { ok: Boolean(data?.success), status: 200, latencyMs: Date.now() - start, message: data?.success ? 'Kartoons Cloudstream catalogue endpoint reachable.' : 'Kartoons returned an unsuccessful catalogue response.' };
    } catch (e: any) {
      const message = String(e?.message || 'Kartoons health check failed').replace(process.env.KARTOONS_SERVER_TOKEN || '\u0000', '[REDACTED]');
      return { ok: false, status: 0, latencyMs: Date.now() - start, message };
    }
  }

  async listPublicCatalog(expectedType: CartoonContentType, page = 1) {
    const route = expectedType === 'movie' ? 'catalog/movie' : 'catalog/show';
    const payload = await this.request(`${route}?page=${page}&limit=20`);
    if (!payload?.success) throw new Error(payload?.message || payload?.error || 'Kartoons catalogue request failed.');
    const rawList: any[] = Array.isArray(payload.data) ? payload.data : [];
    const items: CartoonItem[] = [];
    let filteredOutCount = 0;
    for (const raw of rawList) {
      const title = String(raw?.title || '').trim();
      const id = String(raw?.id || raw?._id || '').trim();
      if (!title || !id) { filteredOutCount++; continue; }
      const c = classifyCartoonCandidate({
        id, slug: id, title, expectedType, declaredType: raw?.type || expectedType,
        genres: Array.isArray(raw?.tags) ? raw.tags : [],
        overview: raw?.description || null,
        originCountry: raw?.originCountry || null,
      });
      if (!c.admitted || c.contentType !== expectedType) { filteredOutCount++; continue; }
      items.push({
        id, slug: id, title, contentType: expectedType,
        poster: safeUrl(raw.image || raw.coverImage),
        overview: raw.description || undefined,
        year: raw.year ? String(raw.year) : undefined,
        rating: raw.rating != null ? String(raw.rating) : undefined,
        studio: c.matchedStudio || undefined, network: c.matchedNetwork || undefined,
        genres: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
        languages: [], sourceProvider: 'kartoons',
        classificationSource: c.classificationSource || 'curated_allowlist',
      });
    }
    return { items, currentPage: page, totalPages: rawList.length >= 20 ? page + 1 : page, filteredOutCount };
  }

  async search(query: string, page = 1, type: 'all' | CartoonContentType = 'all') {
    const q = encodeURIComponent(query.trim());
    const payload = await this.request(`search?q=${q}&page=${page}&limit=20`);
    if (!payload?.success) throw new Error(payload?.message || payload?.error || 'Kartoons search failed.');
    const series: CartoonItem[] = [], movies: CartoonItem[] = [];
    let filteredOutCount = 0;
    for (const raw of (Array.isArray(payload.data) ? payload.data : [])) {
      const declared = raw?.type === 'movie' ? 'movie' : 'series';
      if (type !== 'all' && type !== declared) continue;
      const title = String(raw?.title || '').trim(), id = String(raw?.id || '').trim();
      const c = classifyCartoonCandidate({ id, slug: id, title, expectedType: declared, declaredType: declared });
      if (!title || !id || !c.admitted || c.contentType !== declared) { filteredOutCount++; continue; }
      const item: CartoonItem = {
        id, slug: id, title, contentType: declared, poster: safeUrl(raw.image),
        year: raw.year ? String(raw.year) : undefined, overview: raw.description || undefined,
        genres: [], languages: [], sourceProvider: 'kartoons',
        classificationSource: c.classificationSource || 'curated_allowlist',
      };
      (declared === 'movie' ? movies : series).push(item);
    }
    return { series, movies, filteredOutCount };
  }

  async getSeriesDetail(id: string, seasonNumber = 1): Promise<CartoonSeriesDetail | null> {
    const showRes = await this.request(`show/${encodeURIComponent(id)}`);
    const show = showRes?.data;
    if (!showRes?.success || !show) return null;
    const title = String(show.title || '').trim();
    const c = classifyCartoonCandidate({ id, slug: id, title, expectedType: 'series', declaredType: 'series', genres: show.tags || [], overview: show.description });
    if (!c.admitted || c.contentType !== 'series') return null;
    const seasonRows: any[] = Array.isArray(show.seasons) ? show.seasons : [];
    const seasons: CartoonSeasonSummary[] = seasonRows.map((s: any, i: number) => ({
      season: Number(s.seasonNumber) || i + 1, label: String(s.title || `Season ${Number(s.seasonNumber) || i + 1}`),
    }));
    const active = seasonRows.find((s: any, i: number) => (Number(s.seasonNumber) || i + 1) === seasonNumber) || seasonRows[0];
    const activeSeason = Number(active?.seasonNumber) || seasonNumber;
    const seasonSlug = String(active?.slug || active?.seasonNumber || `season-${activeSeason}`);
    const epRes = await this.request(`show/${encodeURIComponent(id)}/season/${encodeURIComponent(seasonSlug)}/episodes`);
    const episodes: CartoonEpisode[] = (epRes?.success && Array.isArray(epRes.data) ? epRes.data : []).map((ep: any, i: number) => {
      const n = Number(ep.episodeNumber) || i + 1;
      return { id: String(ep._id || ep.id), seriesId: id, season: activeSeason, episode: n,
        title: String(ep.title || `Episode ${n}`), image: safeUrl(ep.image), exactKey: `${id}:s${activeSeason}:e${n}` };
    }).filter((ep: CartoonEpisode) => ep.id);
    return {
      id, slug: id, title, contentType: 'series', poster: safeUrl(show.image || show.coverImage),
      overview: show.description || undefined, year: show.releaseYear ? String(show.releaseYear) : undefined,
      rating: show.rating != null ? String(show.rating) : undefined, genres: Array.isArray(show.tags) ? show.tags.map(String) : [],
      languages: [], totalSeasons: seasons.length, sourceProvider: 'kartoons',
      classificationSource: c.classificationSource || 'curated_allowlist',
      seasons, episodes, activeSeason,
    };
  }

  async getMovieDetail(id: string): Promise<CartoonMovieDetail | null> {
    const payload = await this.request(`movie/${encodeURIComponent(id)}`);
    const movie = payload?.data;
    if (!payload?.success || !movie) return null;
    const title = String(movie.title || '').trim();
    const c = classifyCartoonCandidate({ id, slug: id, title, expectedType: 'movie', declaredType: 'movie', genres: movie.tags || [], overview: movie.description });
    if (!c.admitted || c.contentType !== 'movie') return null;
    const streamAvailability = await this.getProtectedStreams({ contentType: 'movie', id, title });
    return {
      id, slug: id, title, contentType: 'movie', poster: safeUrl(movie.image || movie.coverImage),
      overview: movie.description || undefined, year: movie.releaseYear ? String(movie.releaseYear) : undefined,
      genres: Array.isArray(movie.tags) ? movie.tags.map(String) : [], languages: [],
      sourceProvider: 'kartoons', classificationSource: c.classificationSource || 'curated_allowlist',
      streamAvailability,
    };
  }

  async getProtectedStreams(params: { contentType: CartoonContentType; id: string; title?: string; season?: number; episode?: number }): Promise<CartoonStreamResult> {
    const { contentType, id } = params;
    const checkedAt = Date.now();
    const exactIdentityKey = contentType === 'series' ? `${id}:s${params.season ?? 0}:e${params.episode ?? 0}` : `${id}:movie`;
    const unavailable = (reasonCode: CartoonStreamResult['reasonCode'], message: string): CartoonStreamResult => ({
      available: false, provider: 'kartoons', contentType, titleId: id, season: params.season,
      episode: params.episode, exactIdentityKey, servers: [], reasonCode, message, checkedAt,
    });
    const policy = getKartoonsServerTokenPolicy();
    if (!policy.tokenConfigured) return unavailable('KARTOONS_TOKEN_MISSING', 'Kartoons token is not configured on the backend.');
    if (!policy.sharedServerTokenAuthorized) return unavailable('KARTOONS_SHARED_AUTH_NOT_PERMITTED', 'Shared server-side token use has not been explicitly authorized.');
    try {
      let stremioPath: string;
      if (contentType === 'series') {
        const detail = await this.getSeriesDetail(id, Number(params.season) || 1);
        if (!detail) return unavailable('NOT_VERIFIED_CARTOON', 'Series is not verified as a Cartoon.');
        const ep = detail.episodes.find((x) => x.episode === Number(params.episode) && x.season === detail.activeSeason);
        if (!ep) return unavailable('EPISODE_NOT_FOUND', 'The exact requested episode was not found in Kartoons.');
        stremioPath = `stream/series/kartoons:${encodeURIComponent(ep.id)}`;
      } else {
        const movie = await this.request(`movie/${encodeURIComponent(id)}`);
        if (!movie?.success || !movie?.data) return unavailable('NOT_VERIFIED_CARTOON', 'Movie details were not found.');
        const c = classifyCartoonCandidate({ id, slug: id, title: String(movie.data.title || params.title || id), expectedType: 'movie', declaredType: 'movie', genres: movie.data.tags || [] });
        if (!c.admitted || c.contentType !== 'movie') return unavailable('NOT_VERIFIED_CARTOON', c.reason);
        stremioPath = `stream/movie/kartoons:${encodeURIComponent(id)}`;
      }
      const payload = await this.request(stremioPath, 'stremio');
      const rawStreams: any[] = Array.isArray(payload?.streams) ? payload.streams : [];
      const subtitlePayload = await this.request(stremioPath.replace('stream/', 'subtitles/'), 'stremio')
        .catch(() => ({ subtitles: [] }));
      const subtitleRows: any[] = Array.isArray(subtitlePayload?.subtitles) ? subtitlePayload.subtitles : [];
      const servers: CartoonServerOption[] = [];
      for (let i = 0; i < rawStreams.length; i += 1) {
        const raw = rawStreams[i];
        const url = safeUrl(raw?.url);
        if (!url) continue;
        const serverId = `kartoons-${i + 1}`;
        const isHls = /\.m3u8(?:$|\\?)/i.test(url), isMp4 = /\.mp4(?:$|\\?)/i.test(url);
        const audioTracks: CartoonAudioTrack[] = [];
        if (isHls) {
          try {
            const playlist = await this.httpGet(url, {
              headers: { Accept: 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*', Referer: 'https://kartoons.to/', Origin: 'https://kartoons.to' },
              responseType: 'text',
            });
            const playlistText = typeof playlist.data === 'string' ? playlist.data : '';
            const mediaLines = playlistText.split(/\r?\n/).filter((line) => line.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/i.test(line));
            for (const line of mediaLines) {
              const attr = (key: string) => line.match(new RegExp(`(?:^|,)${key}="([^"]*)"`, 'i'))?.[1] || '';
              const label = attr('NAME') || attr('LANGUAGE');
              if (!label) continue;
              const language = (attr('LANGUAGE') || label).toLowerCase();
              if (audioTracks.some((track) => track.language === language)) continue;
              audioTracks.push({
                id: `${serverId}:audio:${normalizeCartoonSlug(label)}`,
                language, label, isDefault: /DEFAULT=YES/i.test(line), serverId,
              });
            }
          } catch {
            // Keep playback available if optional audio metadata cannot be read.
          }
        }
        const subtitles: CartoonSubtitleTrack[] = subtitleRows.map((sub: any, si: number) => {
          const subUrl = safeUrl(sub?.url);
          if (!subUrl) return null;
          const lang = String(sub?.lang || '').toLowerCase();
          const labels: Record<string, string> = { en: 'English', eng: 'English', hi: 'Hindi', hin: 'Hindi', bn: 'Bengali', ben: 'Bengali', ta: 'Tamil', tam: 'Tamil', te: 'Telugu', tel: 'Telugu', ja: 'Japanese', jpn: 'Japanese' };
          const label = labels[lang] || lang || `Subtitle ${si + 1}`;
          return {
            id: `${serverId}:sub:${si}:${normalizeCartoonSlug(label)}`,
            language: lang || label.toLowerCase(), label, url: cleanTokenUrl(subUrl),
            format: /\.vtt(?:$|\\?)/i.test(subUrl) ? 'vtt' : /\.srt(?:$|\\?)/i.test(subUrl) ? 'srt' : 'unknown',
            serverId,
          };
        }).filter(Boolean) as CartoonSubtitleTrack[];
        servers.push({
          serverId, name: String(raw.title || raw.name || `Kartoons Server ${i + 1}`), provider: 'kartoons',
          playbackType: isHls ? 'hls' : isMp4 ? 'mp4' : 'iframe',
          embedUrl: isHls || isMp4 ? null : cleanTokenUrl(url),
          streamUrl: isHls || isMp4 ? cleanTokenUrl(url) : null, quality: null,
          audioTracks, subtitles, exactMatchVerified: true, resolvedAt: checkedAt,
        });
      }
      return {
        available: servers.length > 0, provider: 'kartoons', contentType, titleId: id,
        season: params.season, episode: params.episode, exactIdentityKey, servers,
        reasonCode: servers.length ? undefined : 'NO_VALIDATED_STREAMS',
        message: servers.length ? undefined : 'Kartoons Stremio endpoint returned an empty streams array for this exact item.',
        checkedAt,
      };
    } catch (e: any) {
      const raw = String(e?.message || 'Kartoons request failed');
      const token = process.env.KARTOONS_SERVER_TOKEN || '';
      const message = token ? raw.replaceAll(token, '[REDACTED]') : raw;
      if (message.includes('KARTOONS_UPSTREAM_UNAUTHORIZED')) return unavailable('KARTOONS_UPSTREAM_UNAUTHORIZED', message);
      if (message.includes('KARTOONS_SHARED_AUTH_NOT_PERMITTED')) return unavailable('KARTOONS_SHARED_AUTH_NOT_PERMITTED', message);
      if (message.includes('KARTOONS_TOKEN_MISSING')) return unavailable('KARTOONS_TOKEN_MISSING', message);
      return unavailable('UPSTREAM_UNAVAILABLE', message);
    }
  }
}
