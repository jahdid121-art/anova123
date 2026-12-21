import type { MovieItem } from '../types';

export interface MovieHomeResponse {
  success: boolean;
  configured: boolean;
  movies: MovieItem[];
  tvSeries: MovieItem[];
  trending: MovieItem[];
  error?: string;
}

export interface MovieSearchResponse {
  success: boolean;
  configured: boolean;
  results: MovieItem[];
  count: number;
  error?: string;
}

export interface MovieDetailsResponse {
  success: boolean;
  configured: boolean;
  item: MovieItem | null;
  error?: string;
}

export interface MovieStreamSourceResponse {
  success: boolean;
  configured: boolean;
  playbackMode?: 'hls' | 'mp4';
  streamUrl?: string;
  quality?: string;
  language?: string;
  audioTracks?: Array<{ lang: string; name: string; isDefault?: boolean }>;
  subtitles?: Array<{ url: string; lang: string; label: string }>;
  error?: string;
}

export async function fetchMoviesHome(): Promise<MovieHomeResponse> {
  try {
    const res = await fetch('/api/movies/home', { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!data) {
      return { success: false, configured: false, movies: [], tvSeries: [], trending: [], error: `HTTP ${res.status}` };
    }
    return {
      success: Boolean(data.success),
      configured: Boolean(data.configured),
      movies: Array.isArray(data.movies) ? data.movies : [],
      tvSeries: Array.isArray(data.tvSeries) ? data.tvSeries : [],
      trending: Array.isArray(data.trending) ? data.trending : [],
      error: data.error,
    };
  } catch (err: any) {
    return {
      success: false,
      configured: false,
      movies: [],
      tvSeries: [],
      trending: [],
      error: err?.message || 'Failed to contact AnOvA Movie API proxy.',
    };
  }
}

export async function searchMoviesApi(
  q: string,
  type: 'all' | 'movie' | 'series' = 'all',
  page: number = 1
): Promise<MovieSearchResponse> {
  try {
    const qs = new URLSearchParams({ q, type, page: String(page) });
    const res = await fetch(`/api/movies/search?${qs.toString()}`, { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!data) {
      return { success: false, configured: false, results: [], count: 0, error: `HTTP ${res.status}` };
    }
    return {
      success: Boolean(data.success),
      configured: Boolean(data.configured),
      results: Array.isArray(data.results) ? data.results : [],
      count: Number(data.count || 0),
      error: data.error,
    };
  } catch (err: any) {
    return {
      success: false,
      configured: false,
      results: [],
      count: 0,
      error: err?.message || 'Movie search failed.',
    };
  }
}

export async function fetchMovieDetails(
  id: string,
  mediaType?: 'movie' | 'series'
): Promise<MovieDetailsResponse> {
  try {
    const qs = mediaType ? `?type=${encodeURIComponent(mediaType)}` : '';
    const res = await fetch(`/api/movies/details/${encodeURIComponent(id)}${qs}`, { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!data) {
      return { success: false, configured: false, item: null, error: `HTTP ${res.status}` };
    }
    return {
      success: Boolean(data.success),
      configured: Boolean(data.configured),
      item: data.item || null,
      error: data.error,
    };
  } catch (err: any) {
    return {
      success: false,
      configured: false,
      item: null,
      error: err?.message || 'Failed to fetch title details.',
    };
  }
}

export async function fetchMovieStreamSources(params: {
  id: string;
  mediaType?: 'movie' | 'series';
  season?: number;
  episode?: number;
  language?: string;
}): Promise<MovieStreamSourceResponse> {
  try {
    const qs = new URLSearchParams();
    if (params.mediaType) qs.set('type', params.mediaType);
    if (params.season) qs.set('season', String(params.season));
    if (params.episode) qs.set('episode', String(params.episode));
    if (params.language) qs.set('lang', params.language);
    const qStr = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`/api/movies/sources/${encodeURIComponent(params.id)}${qStr}`, { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!data) {
      return { success: false, configured: false, error: `HTTP ${res.status}` };
    }
    return {
      success: Boolean(data.success),
      configured: Boolean(data.configured),
      playbackMode: data.playbackMode,
      streamUrl: data.streamUrl,
      quality: data.quality,
      language: data.language,
      audioTracks: Array.isArray(data.audioTracks) ? data.audioTracks : [],
      subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
      error: data.error,
    };
  } catch (err: any) {
    return {
      success: false,
      configured: false,
      error: err?.message || 'Failed to resolve Movie API stream.',
    };
  }
}
