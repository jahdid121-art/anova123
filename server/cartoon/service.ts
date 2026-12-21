import { CURATED_CARTOON_MOVIES, CURATED_CARTOON_SERIES } from './allowlist.ts';
import { classifyCartoonCandidate, getClassifierAuditStats } from './classifier.ts';
import { getCartoonConfig, getKartoonsServerTokenPolicy } from './configStore.ts';
import { ExpertChainsawCartoonAdapter } from './adapters/expertChainsawAdapter.ts';
import { KartoonsCartoonAdapter } from './adapters/kartoonsAdapter.ts';
import { BingeApiCartoonAdapter } from './adapters/bingeApiAdapter.ts';
import type {
  CartoonAdminStatusPayload,
  CartoonAudioTrack,
  CartoonContentType,
  CartoonItem,
  CartoonMovieDetail,
  CartoonSeriesDetail,
  CartoonStreamResult,
  CartoonSubtitleTrack,
} from './types.ts';

function buildDisabledStreamResult(
  contentType: CartoonContentType,
  titleId: string,
  season?: number,
  episode?: number
): CartoonStreamResult {
  const config = getCartoonConfig();
  return {
    available: false,
    provider: config.activeProvider,
    contentType,
    titleId,
    season,
    episode,
    exactIdentityKey:
      contentType === 'series' ? `${titleId}:s${season ?? 0}:e${episode ?? 0}` : `${titleId}:movie`,
    servers: [],
    reasonCode: 'PROVIDER_DISABLED',
    message: 'Cartoon provider is currently turned OFF in Admin settings.',
    checkedAt: Date.now(),
  };
}

/**
 * Resolves the exact audio tracks and subtitles belonging ONLY to the selected server.
 * Guarantees zero stale track carry-over when a user switches servers.
 */
export function selectTracksForServer(
  streamResult: CartoonStreamResult,
  serverId: string
): {
  found: boolean;
  serverId: string;
  serverName: string | null;
  audioTracks: CartoonAudioTrack[];
  subtitles: CartoonSubtitleTrack[];
  resolvedAt: number;
} {
  const target = streamResult.servers.find((s) => s.serverId === serverId);
  if (!target) {
    return {
      found: false,
      serverId,
      serverName: null,
      audioTracks: [],
      subtitles: [],
      resolvedAt: Date.now(),
    };
  }

  // Strictly return ONLY tracks tagged with this server's ID (fresh copy)
  return {
    found: true,
    serverId: target.serverId,
    serverName: target.name,
    audioTracks: target.audioTracks
      .filter((t) => t.serverId === target.serverId)
      .map((t) => ({ ...t })),
    subtitles: target.subtitles
      .filter((s) => s.serverId === target.serverId)
      .map((s) => ({ ...s })),
    resolvedAt: target.resolvedAt,
  };
}

export class CartoonService {
  private createExpertChainsawAdapter(): ExpertChainsawCartoonAdapter {
    const config = getCartoonConfig();
    return new ExpertChainsawCartoonAdapter({
      workerApiUrl: config.workerApiUrl,
    });
  }

  private createBingeApiAdapter(): BingeApiCartoonAdapter {
    return new BingeApiCartoonAdapter();
  }

  private findCuratedTitle(id: string, type: CartoonContentType) {
    const entries = type === 'series' ? CURATED_CARTOON_SERIES : CURATED_CARTOON_MOVIES;
    const key = id.toLowerCase();
    return entries.find((entry) => entry.canonicalSlug.toLowerCase() === key || entry.aliases.some((alias) => alias.toLowerCase() === key)) || null;
  }

  private async useBingeFallback(primary: CartoonStreamResult, title: string, year: string | undefined): Promise<CartoonStreamResult> {
    const config = getCartoonConfig();
    if (primary.available || !config.bingeApiEnabled) return primary;
    if (primary.contentType === 'series') {
      return this.createBingeApiAdapter().getSeriesStreams(primary.titleId, title, year, primary.season || 0, primary.episode || 0);
    }
    return this.createBingeApiAdapter().getMovieStreams(primary.titleId, title, year);
  }

  private createKartoonsAdapter(): KartoonsCartoonAdapter {
    const config = getCartoonConfig();
    return new KartoonsCartoonAdapter({
      baseUrl: config.kartoonsBaseUrl,
    });
  }

  getPublicStatus() {
    const config = getCartoonConfig();
    const kartoonsPolicy = getKartoonsServerTokenPolicy();
    return {
      enabled: config.enabled,
      activeProvider: config.activeProvider,
      workerConfigured: Boolean(config.workerApiUrl),
      kartoonsBaseConfigured: Boolean(config.kartoonsBaseUrl || process.env.KARTOONS_API_BASE_URL || 'https://api.kartoons.to'),
      kartoonsStreamsPermitted: kartoonsPolicy.streamsPermitted,
      bingeApiEnabled: config.bingeApiEnabled,
      allowlistCounts: {
        series: CURATED_CARTOON_SERIES.length,
        movies: CURATED_CARTOON_MOVIES.length,
      },
    };
  }

  getAdminStatus(): CartoonAdminStatusPayload {
    const config = getCartoonConfig();
    return {
      config,
      kartoonsPolicy: getKartoonsServerTokenPolicy(),
      classifierStats: getClassifierAuditStats(),
      allowlistCounts: {
        series: CURATED_CARTOON_SERIES.length,
        movies: CURATED_CARTOON_MOVIES.length,
      },
    };
  }

  async checkProviderHealth() {
    const config = getCartoonConfig();
    if (config.activeProvider === 'kartoons') {
      return {
        provider: 'kartoons' as const,
        ...(await this.createKartoonsAdapter().checkHealth()),
      };
    }
    return {
      provider: 'expert_chainsaw' as const,
      ...(await this.createExpertChainsawAdapter().checkHealth()),
    };
  }

  async listSeries(page = 1, query = ''): Promise<{
    providerDisabled?: boolean;
    items: CartoonItem[];
    currentPage: number;
    totalPages: number;
    filteredOutCount: number;
    message?: string;
    upstreamError?: boolean;
  }> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return {
        providerDisabled: true,
        items: [],
        currentPage: page,
        totalPages: 1,
        filteredOutCount: 0,
        message: 'Cartoon provider is currently disabled in Admin settings.',
      };
    }

    const trimmedQuery = query.trim();
    try {
      if (config.activeProvider === 'kartoons') {
        const res = await this.createKartoonsAdapter().listPublicCatalog('series', page);
        const filtered = trimmedQuery
          ? res.items.filter((it) => it.title.toLowerCase().includes(trimmedQuery.toLowerCase()))
          : res.items;
        return {
          items: filtered,
          currentPage: res.currentPage,
          totalPages: res.totalPages,
          filteredOutCount: res.filteredOutCount,
        };
      }

      const adapter = this.createExpertChainsawAdapter();
      if (trimmedQuery) {
        const searchRes = await adapter.search(trimmedQuery, page, 'series');
        return {
          items: searchRes.series,
          currentPage: page,
          totalPages: 1,
          filteredOutCount: searchRes.filteredOutCount,
        };
      }
      return await adapter.listSeries(page);
    } catch (err: any) {
      return {
        items: [],
        currentPage: page,
        totalPages: 1,
        filteredOutCount: 0,
        upstreamError: true,
        message: err?.message || 'Unable to load Cartoon Series from upstream provider.',
      };
    }
  }

  async listMovies(page = 1, query = ''): Promise<{
    providerDisabled?: boolean;
    items: CartoonItem[];
    currentPage: number;
    totalPages: number;
    filteredOutCount: number;
    message?: string;
    upstreamError?: boolean;
  }> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return {
        providerDisabled: true,
        items: [],
        currentPage: page,
        totalPages: 1,
        filteredOutCount: 0,
        message: 'Cartoon provider is currently disabled in Admin settings.',
      };
    }

    const trimmedQuery = query.trim();
    try {
      if (config.activeProvider === 'kartoons') {
        const res = await this.createKartoonsAdapter().listPublicCatalog('movie', page);
        const filtered = trimmedQuery
          ? res.items.filter((it) => it.title.toLowerCase().includes(trimmedQuery.toLowerCase()))
          : res.items;
        return {
          items: filtered,
          currentPage: res.currentPage,
          totalPages: res.totalPages,
          filteredOutCount: res.filteredOutCount,
        };
      }

      const adapter = this.createExpertChainsawAdapter();
      if (trimmedQuery) {
        const searchRes = await adapter.search(trimmedQuery, page, 'movie');
        return {
          items: searchRes.movies,
          currentPage: page,
          totalPages: 1,
          filteredOutCount: searchRes.filteredOutCount,
        };
      }
      return await adapter.listMovies(page);
    } catch (err: any) {
      return {
        items: [],
        currentPage: page,
        totalPages: 1,
        filteredOutCount: 0,
        upstreamError: true,
        message: err?.message || 'Unable to load Cartoon Movies from upstream provider.',
      };
    }
  }

  async searchAll(
    query: string,
    type: 'all' | CartoonContentType = 'all',
    page = 1
  ): Promise<{
    providerDisabled?: boolean;
    series: CartoonItem[];
    movies: CartoonItem[];
    filteredOutCount: number;
    message?: string;
    upstreamError?: boolean;
  }> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return {
        providerDisabled: true,
        series: [] as CartoonItem[],
        movies: [] as CartoonItem[],
        filteredOutCount: 0,
        message: 'Cartoon provider is currently disabled in Admin settings.',
      };
    }

    const trimmed = query.trim();
    if (!trimmed) {
      return {
        series: [] as CartoonItem[],
        movies: [] as CartoonItem[],
        filteredOutCount: 0,
      };
    }

    try {
      if (config.activeProvider === 'kartoons') {
        return await this.createKartoonsAdapter().search(trimmed, page, type);
      }

      return await this.createExpertChainsawAdapter().search(trimmed, page, type);
    } catch (err: any) {
      return {
        series: [] as CartoonItem[],
        movies: [] as CartoonItem[],
        filteredOutCount: 0,
        upstreamError: true,
        message: err?.message || 'Unable to search Cartoon catalog right now.',
      };
    }
  }

  async getSeriesDetail(id: string, season = 1): Promise<{
    providerDisabled?: boolean;
    data: CartoonSeriesDetail | null;
    message?: string;
    upstreamError?: boolean;
  }> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return {
        providerDisabled: true,
        data: null,
        message: 'Cartoon provider is currently disabled in Admin settings.',
      };
    }

    try {
      if (config.activeProvider === 'kartoons') {
        const detail = await this.createKartoonsAdapter().getSeriesDetail(id, season);
        return detail
          ? { data: detail }
          : { data: null, message: 'Series not found or excluded because it is not a verified Cartoon Series.' };
      }
      const detail = await this.createExpertChainsawAdapter().getSeriesDetail(id, season);
      if (!detail) {
        return {
          data: null,
          message: 'Title not found or excluded because it is not a verified Cartoon Series.',
        };
      }
      return { data: detail };
    } catch (err: any) {
      return {
        data: null,
        upstreamError: true,
        message: err?.message || 'Unable to load Cartoon Series details.',
      };
    }
  }

  async getSeriesStreams(id: string, season: number, episode: number): Promise<CartoonStreamResult> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return buildDisabledStreamResult('series', id, season, episode);
    }

    // Verify title via strict classifier first (using curated slug or upstream info)
    const slugCheck = classifyCartoonCandidate({
      id,
      slug: id,
      title: id.replace(/-/g, ' '),
      expectedType: 'series',
      declaredType: 'series',
    });

    if (slugCheck.decision === 'exclude_anime' || slugCheck.decision === 'exclude_wrong_type') {
      return {
        available: false,
        provider: config.activeProvider,
        contentType: 'series',
        titleId: id,
        season,
        episode,
        exactIdentityKey: `${id}:s${season}:e${episode}`,
        servers: [],
        reasonCode: slugCheck.decision === 'exclude_wrong_type' ? 'WRONG_CONTENT_TYPE' : 'NOT_VERIFIED_CARTOON',
        message: slugCheck.reason,
        checkedAt: Date.now(),
      };
    }

    const curatedSeries = this.findCuratedTitle(id, 'series');
    const fallbackTitle = curatedSeries?.title || id.replace(/-/g, ' ');
    const fallbackYear = curatedSeries?.year;

    if (config.activeProvider === 'kartoons') {
      const primary = await this.createKartoonsAdapter().getProtectedStreams({
        contentType: 'series', id, title: fallbackTitle, season, episode,
      });
      return this.useBingeFallback(primary, fallbackTitle, fallbackYear);
    }

    const adapter = this.createExpertChainsawAdapter();
    // If slug wasn't already verified directly, verify via series detail before serving streams
    if (!slugCheck.admitted) {
      try {
        const detail = await adapter.getSeriesDetail(id, season);
        if (!detail) {
          return {
            available: false,
            provider: 'expert_chainsaw',
            contentType: 'series',
            titleId: id,
            season,
            episode,
            exactIdentityKey: `${id}:s${season}:e${episode}`,
            servers: [],
            reasonCode: 'NOT_VERIFIED_CARTOON',
            message: 'Title could not be verified as a non-anime Cartoon Series.',
            checkedAt: Date.now(),
          };
        }
        const primary = await adapter.getSeriesStreams(id, season, episode, {
          title: detail.title,
          languages: detail.languages,
        });
        return this.useBingeFallback(primary, detail.title, detail.year);
      } catch (err: any) {
        const unavailable: CartoonStreamResult = {
          available: false, provider: 'expert_chainsaw', contentType: 'series', titleId: id,
          season, episode, exactIdentityKey: `${id}:s${season}:e${episode}`, servers: [],
          reasonCode: 'UPSTREAM_UNAVAILABLE',
          message: err?.message || 'Unable to verify Cartoon Series with upstream provider.', checkedAt: Date.now(),
        };
        return this.useBingeFallback(unavailable, fallbackTitle, fallbackYear);
      }
    }

    try {
      const primary = await adapter.getSeriesStreams(id, season, episode, {
        title: fallbackTitle,
      });
      return this.useBingeFallback(primary, fallbackTitle, fallbackYear);
    } catch (err: any) {
      const unavailable: CartoonStreamResult = {
        available: false, provider: 'expert_chainsaw', contentType: 'series', titleId: id,
        season, episode, exactIdentityKey: `${id}:s${season}:e${episode}`, servers: [],
        reasonCode: 'UPSTREAM_UNAVAILABLE',
        message: err?.message || 'Unable to load Cartoon Series streams from upstream provider.', checkedAt: Date.now(),
      };
      return this.useBingeFallback(unavailable, fallbackTitle, fallbackYear);
    }
  }

  async getMovieDetail(id: string): Promise<{
    providerDisabled?: boolean;
    data: CartoonMovieDetail | null;
    message?: string;
    upstreamError?: boolean;
  }> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return {
        providerDisabled: true,
        data: null,
        message: 'Cartoon provider is currently disabled in Admin settings.',
      };
    }

    try {
      if (config.activeProvider === 'kartoons') {
        const detail = await this.createKartoonsAdapter().getMovieDetail(id);
        return detail
          ? { data: detail }
          : { data: null, message: 'Movie not found or excluded because it is not a verified Cartoon Movie.' };
      }

      const detail = await this.createExpertChainsawAdapter().getMovieDetailAndStreams(id);
      if (!detail) {
        return {
          data: null,
          message: 'Title not found or excluded because it is not a verified Cartoon Movie.',
        };
      }
      return { data: detail };
    } catch (err: any) {
      return {
        data: null,
        upstreamError: true,
        message: err?.message || 'Unable to load Cartoon Movie details.',
      };
    }
  }

  async getMovieStreams(id: string): Promise<CartoonStreamResult> {
    const config = getCartoonConfig();
    if (!config.enabled) {
      return buildDisabledStreamResult('movie', id);
    }

    const curatedMovie = this.findCuratedTitle(id, 'movie');
    if (config.activeProvider === 'kartoons') {
      const primary = await this.createKartoonsAdapter().getProtectedStreams({
        contentType: 'movie', id, title: curatedMovie?.title || id.replace(/-/g, ' '),
      });
      return this.useBingeFallback(primary, curatedMovie?.title || id.replace(/-/g, ' '), curatedMovie?.year);
    }

    try {
      const detail = await this.createExpertChainsawAdapter().getMovieDetailAndStreams(id);
      if (!detail) {
        const unavailable: CartoonStreamResult = {
          available: false, provider: 'expert_chainsaw', contentType: 'movie', titleId: id,
          exactIdentityKey: `${id}:movie`, servers: [], reasonCode: 'NOT_VERIFIED_CARTOON',
          message: 'Title not found or excluded because it is not a verified Cartoon Movie.', checkedAt: Date.now(),
        };
        return this.useBingeFallback(unavailable, curatedMovie?.title || '', curatedMovie?.year);
      }
      return this.useBingeFallback(detail.streamAvailability, detail.title, detail.year);
    } catch (err: any) {
      const unavailable: CartoonStreamResult = {
        available: false, provider: 'expert_chainsaw', contentType: 'movie', titleId: id,
        exactIdentityKey: `${id}:movie`, servers: [], reasonCode: 'UPSTREAM_UNAVAILABLE',
        message: err?.message || 'Unable to resolve Cartoon Movie streams.', checkedAt: Date.now(),
      };
      return this.useBingeFallback(unavailable, curatedMovie?.title || '', curatedMovie?.year);
    }
  }
}

export const cartoonService = new CartoonService();
