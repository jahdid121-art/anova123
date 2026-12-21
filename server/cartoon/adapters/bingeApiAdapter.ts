import axios from 'axios';
import { classifyCartoonCandidate } from '../classifier.ts';
import type { CartoonContentType, CartoonServerOption, CartoonStreamResult } from '../types.ts';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const REQUEST_TIMEOUT_MS = 8000;
const titleKey = (value: unknown) =>
  String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

export interface BingeApiAdapterOptions {
  apiKey?: string;
  httpGet?: (url: string) => Promise<{ status: number; data: any }>;
}

/**
 * BingeAPI is an iframe player, not a stream/track metadata API.
 * We resolve a strict TMDB identity first, then expose one iframe option.
 * Its internal servers and subtitles remain inside the provider-owned player.
 */
export class BingeApiCartoonAdapter {
  private readonly apiKey: string;
  private readonly httpGet: (url: string) => Promise<{ status: number; data: any }>;

  constructor(options: BingeApiAdapterOptions = {}) {
    this.apiKey = (options.apiKey || process.env.TMDB_API_KEY || '').trim();
    this.httpGet = options.httpGet || (async (url) => {
      const res = await axios.get(url, { timeout: REQUEST_TIMEOUT_MS, validateStatus: () => true });
      return { status: res.status, data: res.data };
    });
  }

  private async get(path: string) {
    if (!this.apiKey) throw new Error('TMDB_API_KEY is not configured; BingeAPI fallback is unavailable.');
    const url = new URL(`${TMDB_BASE}${path}`);
    url.searchParams.set('api_key', this.apiKey);
    const response = await this.httpGet(url.toString());
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`TMDB identity lookup returned HTTP ${response.status}`);
    }
    return response.data;
  }

  private async resolve(title: string, year: string | undefined, type: CartoonContentType): Promise<number | null> {
    const query = title.trim();
    if (!query || !year || !/^\d{4}$/.test(year)) return null;
    const endpoint = type === 'series' ? '/search/tv' : '/search/movie';
    const yearParam = type === 'series' ? 'first_air_date_year' : 'year';
    const results = await this.get(`${endpoint}?query=${encodeURIComponent(query)}&${yearParam}=${encodeURIComponent(year)}&include_adult=false`);
    const rows = Array.isArray(results?.results) ? results.results : [];
    const exact = rows.filter((row: any) => {
      const name = type === 'series' ? row?.name : row?.title;
      const date = type === 'series' ? row?.first_air_date : row?.release_date;
      return titleKey(name) === titleKey(query) && String(date || '').slice(0, 4) === year;
    });
    if (exact.length !== 1) return null;

    const id = Number(exact[0].id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const detail = await this.get(`/${type === 'series' ? 'tv' : 'movie'}/${id}`);
    const countries: string[] = type === 'series'
      ? (Array.isArray(detail?.origin_country) ? detail.origin_country : [])
      : (Array.isArray(detail?.production_countries) ? detail.production_countries.map((c: any) => c?.iso_3166_1) : []);
    const genres: number[] = Array.isArray(detail?.genres) ? detail.genres.map((g: any) => Number(g.id)) : [];
    const genreNames: string[] = Array.isArray(detail?.genres) ? detail.genres.map((g: any) => String(g.name || '')).filter(Boolean) : [];
    const studios: string[] = Array.isArray(detail?.production_companies) ? detail.production_companies.map((c: any) => String(c?.name || '')).filter(Boolean) : [];
    const networks: string[] = Array.isArray(detail?.networks) ? detail.networks.map((n: any) => String(n?.name || '')).filter(Boolean) : [];
    const detailTitle = type === 'series' ? detail?.name : detail?.title;
    const detailDate = type === 'series' ? detail?.first_air_date : detail?.release_date;
    if (titleKey(detailTitle) !== titleKey(query) || String(detailDate || '').slice(0, 4) !== year) return null;
    if (!genres.includes(16) || countries.includes('JP')) return null;
    const classification = classifyCartoonCandidate({
      id: String(id), slug: query, title: String(detailTitle || query), expectedType: type, declaredType: type,
      genres: genreNames, studio: studios[0] || null, network: networks[0] || null,
      originCountry: countries, overview: String(detail?.overview || ''),
    });
    if (!classification.admitted || classification.contentType !== type) return null;
    return id;
  }

  async getMovieStreams(id: string, title: string, year?: string): Promise<CartoonStreamResult> {
    return this.buildResult(id, title, year, 'movie');
  }

  async getSeriesStreams(
    id: string,
    title: string,
    year: string | undefined,
    season: number,
    episode: number
  ): Promise<CartoonStreamResult> {
    const exactIdentityKey = `${id}:s${season}:e${episode}`;
    if (!Number.isInteger(season) || season <= 0 || !Number.isInteger(episode) || episode <= 0) {
      return this.unavailable(id, 'series', exactIdentityKey, season, episode, 'BingeAPI does not support specials or invalid episode numbers.');
    }
    try {
      const tmdbId = await this.resolve(title, year, 'series');
      if (!tmdbId) return this.unavailable(id, 'series', exactIdentityKey, season, episode, 'No unique, exact TMDB Cartoon Series identity was verified.');
      const seasonData = await this.get(`/tv/${tmdbId}/season/${season}`);
      const episodeExists = Array.isArray(seasonData?.episodes) &&
        seasonData.episodes.some((entry: any) => Number(entry?.episode_number) === episode);
      if (!episodeExists) return this.unavailable(id, 'series', exactIdentityKey, season, episode, 'TMDB does not confirm this exact season and episode.');
      const embedUrl = `https://bingeapi.st/embed/tv/${tmdbId}/${season}/${episode}?theme=dark&autoplay=0&episodes=0&next=0&autonext=0`;
      return this.availableResult(id, 'series', exactIdentityKey, embedUrl, season, episode);
    } catch (error: any) {
      return this.unavailable(id, 'series', exactIdentityKey, season, episode, error?.message || 'BingeAPI identity resolution failed.');
    }
  }

  private async buildResult(id: string, title: string, year: string | undefined, type: 'movie'): Promise<CartoonStreamResult> {
    const exactIdentityKey = `${id}:movie`;
    try {
      const tmdbId = await this.resolve(title, year, type);
      if (!tmdbId) return this.unavailable(id, type, exactIdentityKey, undefined, undefined, 'No unique, exact TMDB Cartoon Movie identity was verified.');
      return this.availableResult(id, type, exactIdentityKey, `https://bingeapi.st/embed/movie/${tmdbId}?theme=dark&autoplay=0`);
    } catch (error: any) {
      return this.unavailable(id, type, exactIdentityKey, undefined, undefined, error?.message || 'BingeAPI identity resolution failed.');
    }
  }

  private availableResult(id: string, type: CartoonContentType, exactIdentityKey: string, embedUrl: string, season?: number, episode?: number): CartoonStreamResult {
    const checkedAt = Date.now();
    const serverId = `bingeapi:${exactIdentityKey}`;
    const server: CartoonServerOption = {
      serverId,
      name: 'BingeAPI Player',
      provider: 'bingeapi',
      playbackType: 'iframe',
      embedUrl,
      quality: 'Provider managed',
      audioTracks: [],
      subtitles: [],
      exactMatchVerified: true,
      resolvedAt: checkedAt,
    };
    return { available: true, provider: 'bingeapi', contentType: type, titleId: id, season, episode, exactIdentityKey, servers: [server], checkedAt, message: 'TMDB title and episode identity verified. Playback availability and subtitle/audio selection are handled inside the BingeAPI player.' };
  }

  private unavailable(id: string, type: CartoonContentType, exactIdentityKey: string, season?: number, episode?: number, message = 'BingeAPI is unavailable.'): CartoonStreamResult {
    return { available: false, provider: 'bingeapi', contentType: type, titleId: id, season, episode, exactIdentityKey, servers: [], reasonCode: 'NO_VALIDATED_STREAMS', message, checkedAt: Date.now() };
  }
}
