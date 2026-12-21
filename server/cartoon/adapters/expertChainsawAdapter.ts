import axios from 'axios';
import * as cheerio from 'cheerio';
import { validateExternalHttpUrlSync } from '../../core/urlSecurity.ts';
import { classifyCartoonCandidate, normalizeCartoonSlug } from '../classifier.ts';
import type {
  CartoonAudioTrack,
  CartoonContentType,
  CartoonEpisode,
  CartoonItem,
  CartoonMovieDetail,
  CartoonSeasonSummary,
  CartoonSeriesDetail,
  CartoonServerOption,
  CartoonStreamResult,
  CartoonSubtitleTrack,
} from '../types.ts';

const REQUEST_TIMEOUT_MS = 10_000;

const SCRAPER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  Connection: 'keep-alive',
};

function sanitizeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let candidate = raw.trim().replace(/&#038;/g, '&');
  if (!candidate) return null;
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  }
  if (candidate.startsWith('data:')) return null;
  const check = validateExternalHttpUrlSync(candidate);
  return check.ok ? candidate : null;
}

function normalizeIdFromHref(href: string | undefined): string {
  const raw = String(href || '').trim();
  if (!raw) return '';
  return raw.replace(/\/+$/, '').split('/').pop() || '';
}

function normalizeAudioTracks(rawLanguages: unknown, serverId: string): CartoonAudioTrack[] {
  if (!Array.isArray(rawLanguages)) return [];
  const seen = new Set<string>();
  const tracks: CartoonAudioTrack[] = [];
  for (const item of rawLanguages) {
    const label =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item === 'object' && typeof (item as any).label === 'string'
        ? String((item as any).label).trim()
        : '';
    if (!label || /^language$/i.test(label)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tracks.push({
      id: `${serverId}:audio:${normalizeCartoonSlug(label)}`,
      language: key,
      label,
      isDefault: tracks.length === 0,
      serverId,
    });
  }
  return tracks;
}

function normalizeSubtitles(rawSubtitles: unknown, serverId: string): CartoonSubtitleTrack[] {
  if (!Array.isArray(rawSubtitles)) return [];
  const tracks: CartoonSubtitleTrack[] = [];
  for (let i = 0; i < rawSubtitles.length; i += 1) {
    const sub = rawSubtitles[i] as any;
    const safeUrl = sanitizeExternalUrl(sub?.url || sub?.file || sub?.src);
    if (!safeUrl) continue;
    const label = String(sub?.label || sub?.lang || sub?.language || `Subtitle ${i + 1}`).trim();
    const language = String(sub?.lang || sub?.language || label).trim().toLowerCase();
    const lowerUrl = safeUrl.toLowerCase();
    const format: CartoonSubtitleTrack['format'] = lowerUrl.endsWith('.vtt')
      ? 'vtt'
      : lowerUrl.endsWith('.srt')
      ? 'srt'
      : lowerUrl.endsWith('.ass')
      ? 'ass'
      : 'unknown';
    tracks.push({
      id: `${serverId}:sub:${i}:${normalizeCartoonSlug(label)}`,
      language,
      label,
      url: safeUrl,
      format,
      serverId,
    });
  }
  return tracks;
}

function buildVerifiedItem(
  raw: {
    id?: string;
    anime_id?: string;
    slug?: string;
    title?: string;
    poster?: string | null;
    overview?: string;
    year?: string;
    rating?: string;
    genres?: string[];
    languages?: string[];
    studio?: string;
    network?: string;
    originCountry?: string | string[];
    run_time?: string;
    runningTime?: string;
    seasons?: string | number;
    declaredType?: string;
  },
  expectedType: CartoonContentType
): CartoonItem | null {
  const title = String(raw.title || '').trim();
  const slug = String(raw.slug || raw.anime_id || raw.id || '').trim();
  if (!title || !slug) return null;

  const classification = classifyCartoonCandidate({
    id: slug,
    slug,
    title,
    expectedType,
    declaredType: raw.declaredType || expectedType,
    genres: Array.isArray(raw.genres) ? raw.genres : [],
    studio: raw.studio || null,
    network: raw.network || null,
    originCountry: raw.originCountry || null,
    languages: Array.isArray(raw.languages) ? raw.languages : [],
    overview: raw.overview || null,
  });

  if (!classification.admitted || classification.contentType !== expectedType) {
    return null;
  }

  return {
    id: slug,
    slug,
    title,
    contentType: expectedType,
    poster: sanitizeExternalUrl(raw.poster),
    overview: raw.overview ? String(raw.overview).trim() : undefined,
    year: raw.year ? String(raw.year).trim() : undefined,
    rating: raw.rating ? String(raw.rating).trim() : undefined,
    studio: classification.matchedStudio || raw.studio || undefined,
    network: classification.matchedNetwork || raw.network || undefined,
    genres: Array.isArray(raw.genres) ? raw.genres.map((g) => String(g).trim()).filter(Boolean) : [],
    languages: Array.isArray(raw.languages)
      ? raw.languages.map((l) => String(l).trim()).filter((l) => l && !/^language$/i.test(l))
      : [],
    runtime: raw.run_time || raw.runningTime || undefined,
    totalSeasons: raw.seasons ? Number.parseInt(String(raw.seasons), 10) || undefined : undefined,
    sourceProvider: 'expert_chainsaw',
    classificationSource: classification.classificationSource || 'curated_allowlist',
  };
}

export interface ExpertChainsawAdapterOptions {
  workerApiUrl?: string;
  directScrapeBaseUrl?: string;
  httpGet?: (url: string, config?: Record<string, unknown>) => Promise<{ status: number; data: any }>;
}

/**
 * Isolated Cartoon provider adapter implementing the exact endpoint contract
 * from https://github.com/jahdid121-art/expert-chainsaw.git (Cloudflare Worker / ToonStream API),
 * guarded by strict conservative Cartoon classification so Anime titles are never admitted.
 */
export class ExpertChainsawCartoonAdapter {
  private readonly workerApiUrl: string;
  private readonly directScrapeBaseUrl: string;
  private readonly httpGet: (
    url: string,
    config?: Record<string, unknown>
  ) => Promise<{ status: number; data: any }>;

  constructor(options: ExpertChainsawAdapterOptions = {}) {
    this.workerApiUrl = (options.workerApiUrl || '').trim().replace(/\/+$/, '');
    this.directScrapeBaseUrl = (
      options.directScrapeBaseUrl ||
      process.env.CARTOON_UPSTREAM_BASE_URL ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    this.httpGet =
      options.httpGet ||
      (async (url: string, config?: Record<string, unknown>) => {
        const res = await axios.get(url, {
          timeout: REQUEST_TIMEOUT_MS,
          validateStatus: () => true,
          ...config,
        });
        return { status: res.status, data: res.data };
      });
  }

  private assertSafeTargetUrl(url: string): void {
    const check = validateExternalHttpUrlSync(url);
    if (!check.ok) {
      throw new Error(`Blocked unsafe upstream URL: ${check.reason || 'invalid URL'}`);
    }
  }

  private async fetchWorkerJson(pathWithQuery: string): Promise<any> {
    if (!this.workerApiUrl) {
      throw new Error('CARTOON_WORKER_API_URL is not configured');
    }
    const targetUrl = `${this.workerApiUrl}${pathWithQuery}`;
    this.assertSafeTargetUrl(targetUrl);
    const res = await this.httpGet(targetUrl, {
      headers: { Accept: 'application/json' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Expert-Chainsaw Worker returned HTTP ${res.status}`);
    }
    return res.data;
  }

  private async fetchDirectHtml(pathWithQuery: string): Promise<string> {
    if (!this.directScrapeBaseUrl) {
      throw new Error(
        'No expert-chainsaw Worker URL or CARTOON_UPSTREAM_BASE_URL is configured'
      );
    }
    const targetUrl = `${this.directScrapeBaseUrl}${pathWithQuery}`;
    this.assertSafeTargetUrl(targetUrl);
    const res = await this.httpGet(targetUrl, {
      headers: SCRAPER_HEADERS,
    });
    if (res.status < 200 || res.status >= 300 || typeof res.data !== 'string') {
      throw new Error(`Upstream Cartoon source returned HTTP ${res.status}`);
    }
    return res.data;
  }

  async checkHealth(): Promise<{ ok: boolean; status: number; latencyMs: number; message: string }> {
    const start = Date.now();
    try {
      if (this.workerApiUrl) {
        const target = `${this.workerApiUrl}/`;
        this.assertSafeTargetUrl(target);
        const res = await this.httpGet(target, { headers: { Accept: 'application/json' } });
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          latencyMs: Date.now() - start,
          message:
            res.status >= 200 && res.status < 300
              ? 'Expert-Chainsaw Cloudflare Worker reachable'
              : `Worker responded with HTTP ${res.status}`,
        };
      }
      if (this.directScrapeBaseUrl) {
        const target = `${this.directScrapeBaseUrl}/`;
        this.assertSafeTargetUrl(target);
        const res = await this.httpGet(target, { headers: SCRAPER_HEADERS });
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          latencyMs: Date.now() - start,
          message:
            res.status >= 200 && res.status < 300
              ? 'Direct upstream host reachable'
              : `Upstream host responded with HTTP ${res.status}`,
        };
      }
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - start,
        message: 'No Expert-Chainsaw Worker URL configured yet. Configure CARTOON_WORKER_API_URL in Admin or .env.',
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - start,
        message: err?.message || 'Unable to reach Expert-Chainsaw provider',
      };
    }
  }

  async listSeries(page = 1): Promise<{
    items: CartoonItem[];
    currentPage: number;
    totalPages: number;
    filteredOutCount: number;
  }> {
    let rawItems: any[] = [];
    let currentPage = page;
    let totalPages = 1;

    if (this.workerApiUrl) {
      const payload = await this.fetchWorkerJson(`/api/series?page=${encodeURIComponent(String(page))}`);
      const container = payload?.results || payload || {};
      rawItems = Array.isArray(container.results)
        ? container.results
        : Array.isArray(container)
        ? container
        : [];
      currentPage = Number(container.currentPage) || page;
      totalPages = Number(container.totalPages) || 1;
    } else {
      const html = await this.fetchDirectHtml(`/series/page/${page}/`);
      const $ = cheerio.load(html);
      $('#aa-movies li.series').each((_, el) => {
        const title = $(el).find('h2.entry-title').text().trim();
        const anime_id = normalizeIdFromHref($(el).find('a.lnk-blk').attr('href'));
        const imgTag = $(el).find('img');
        const poster =
          imgTag.attr('data-src') ||
          imgTag.attr('data-lazy-src') ||
          imgTag.attr('data-original') ||
          imgTag.attr('src') ||
          null;
        if (title && anime_id) {
          rawItems.push({ title, anime_id, poster });
        }
      });
      currentPage = Number($('.current').text().trim()) || page;
      $('.page-link').each((_, el) => {
        const num = Number($(el).text().trim());
        if (!Number.isNaN(num)) totalPages = Math.max(totalPages, num);
      });
    }

    const items: CartoonItem[] = [];
    let filteredOutCount = 0;
    for (const raw of rawItems) {
      const verified = buildVerifiedItem({ ...raw, declaredType: 'series' }, 'series');
      if (verified) items.push(verified);
      else filteredOutCount += 1;
    }

    return { items, currentPage, totalPages, filteredOutCount };
  }

  async listMovies(page = 1): Promise<{
    items: CartoonItem[];
    currentPage: number;
    totalPages: number;
    filteredOutCount: number;
  }> {
    let rawItems: any[] = [];
    let currentPage = page;
    let totalPages = 1;

    if (this.workerApiUrl) {
      const payload = await this.fetchWorkerJson(`/api/movies?page=${encodeURIComponent(String(page))}`);
      const container = payload?.results || payload || {};
      rawItems = Array.isArray(container.results)
        ? container.results
        : Array.isArray(container)
        ? container
        : [];
      currentPage = Number(container.currentPage) || page;
      totalPages = Number(container.totalPages) || 1;
    } else {
      const html = await this.fetchDirectHtml(`/movies/page/${page}/`);
      const $ = cheerio.load(html);
      $('li.movies').each((_, el) => {
        const title = $(el).find('h2.entry-title').text().trim();
        const anime_id = normalizeIdFromHref($(el).find('a.lnk-blk').attr('href'));
        const imgTag = $(el).find('img');
        const poster =
          imgTag.attr('data-src') ||
          imgTag.attr('data-lazy-src') ||
          imgTag.attr('data-original') ||
          imgTag.attr('src') ||
          null;
        if (title && anime_id) {
          rawItems.push({ title, anime_id, poster });
        }
      });
      currentPage = Number($('.current').text().trim()) || page;
      $('.page-link').each((_, el) => {
        const num = Number($(el).text().trim());
        if (!Number.isNaN(num)) totalPages = Math.max(totalPages, num);
      });
    }

    const items: CartoonItem[] = [];
    let filteredOutCount = 0;
    for (const raw of rawItems) {
      const verified = buildVerifiedItem({ ...raw, declaredType: 'movie' }, 'movie');
      if (verified) items.push(verified);
      else filteredOutCount += 1;
    }

    return { items, currentPage, totalPages, filteredOutCount };
  }

  async search(
    keyword: string,
    page = 1,
    filterType: 'all' | CartoonContentType = 'all'
  ): Promise<{
    series: CartoonItem[];
    movies: CartoonItem[];
    filteredOutCount: number;
  }> {
    let rawItems: any[] = [];

    if (this.workerApiUrl) {
      const payload = await this.fetchWorkerJson(
        `/api/search?s=${encodeURIComponent(keyword)}&page=${encodeURIComponent(String(page))}`
      );
      const container = payload?.results || payload || {};
      rawItems = Array.isArray(container.results)
        ? container.results
        : Array.isArray(container)
        ? container
        : [];
    } else {
      const html = await this.fetchDirectHtml(
        `/?s=${encodeURIComponent(keyword)}&page=${encodeURIComponent(String(page))}`
      );
      const $ = cheerio.load(html);
      $('#aa-movies li.series, li.movies').each((_, el) => {
        const title = $(el).find('h2.entry-title').text().trim();
        const href = $(el).find('a.lnk-blk').attr('href') || '';
        const anime_id = normalizeIdFromHref(href);
        const declaredType = href.includes('/movies/') || $(el).hasClass('movies') ? 'movie' : 'series';
        const imgTag = $(el).find('img');
        const poster =
          imgTag.attr('data-src') ||
          imgTag.attr('data-lazy-src') ||
          imgTag.attr('data-original') ||
          imgTag.attr('src') ||
          null;
        if (title && anime_id) {
          rawItems.push({ title, anime_id, poster, declaredType });
        }
      });
    }

    const series: CartoonItem[] = [];
    const movies: CartoonItem[] = [];
    let filteredOutCount = 0;

    for (const raw of rawItems) {
      const classification = classifyCartoonCandidate({
        id: raw.anime_id || raw.id,
        slug: raw.anime_id || raw.slug,
        title: raw.title,
        declaredType: raw.declaredType,
        genres: raw.genres,
        studio: raw.studio,
        network: raw.network,
        originCountry: raw.originCountry,
      });

      if (!classification.admitted || !classification.contentType) {
        filteredOutCount += 1;
        continue;
      }

      if (filterType !== 'all' && classification.contentType !== filterType) {
        continue;
      }

      const item = buildVerifiedItem(raw, classification.contentType);
      if (!item) {
        filteredOutCount += 1;
        continue;
      }
      if (item.contentType === 'series') series.push(item);
      else movies.push(item);
    }

    return { series, movies, filteredOutCount };
  }

  async getSeriesDetail(id: string, season = 1): Promise<CartoonSeriesDetail | null> {
    const cleanId = id.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanId) return null;

    let infoData: any = null;
    let episodeData: any = null;

    if (this.workerApiUrl) {
      const [infoRes, epRes] = await Promise.all([
        this.fetchWorkerJson(`/api/info?id=${encodeURIComponent(cleanId)}`),
        this.fetchWorkerJson(
          `/api/episode?id=${encodeURIComponent(cleanId)}&season=${encodeURIComponent(String(season))}`
        ),
      ]);
      infoData = infoRes?.data || infoRes?.results || infoRes;
      episodeData = epRes?.results || epRes;
    } else {
      const [infoHtml, epHtml] = await Promise.all([
        this.fetchDirectHtml(`/series/${encodeURIComponent(cleanId)}/`),
        this.fetchDirectHtml(`/episode/${encodeURIComponent(cleanId)}-${season}x1/`).catch(() => ''),
      ]);

      const $ = cheerio.load(infoHtml);
      const title = $('.fg1 .entry-title, h1.entry-title, h1').first().text().trim();
      const overview = $('.description p').first().text().trim();
      const genres = $('.genres a').map((_, el) => $(el).text().trim()).get();
      const language = $('.language a').map((_, el) => $(el).text().trim()).get();
      const year = $('.year').first().text().trim();
      const rating = $('.vote-cn .vote').text().replace(/TMDB/gi, '').trim();
      const poster = $('.post-thumbnail img').attr('src') || null;
      infoData = { title, anime_id: cleanId, overview, genres, languages: language, year, rating, poster };

      if (epHtml) {
        const $ep = cheerio.load(epHtml);
        const episodes: any[] = [];
        $ep('#episode_by_temp li').each((_, el) => {
          const numText = $ep(el).find('.num-epi').text().trim();
          const [sStr, eStr] = numText.split('x');
          const imgTag = $ep(el).find('img');
          const image =
            imgTag.attr('data-src') ||
            imgTag.attr('data-lazy-src') ||
            imgTag.attr('data-original') ||
            imgTag.attr('src') ||
            null;
          episodes.push({
            title: $ep(el).find('.entry-title').text().trim(),
            season: sStr,
            episode: eStr,
            image,
          });
        });
        const seasons: any[] = [];
        $ep('.aa-cnt li a').each((_, el) => {
          seasons.push({
            season: $ep(el).attr('data-season'),
            text: $ep(el).text().trim(),
          });
        });
        episodeData = { seasons, episodes };
      }
    }

    if (!infoData || !infoData.title) return null;

    const verified = buildVerifiedItem(
      {
        ...infoData,
        id: cleanId,
        slug: cleanId,
        languages: infoData.languages || infoData.language,
        declaredType: 'series',
      },
      'series'
    );
    if (!verified) return null;

    const seasons: CartoonSeasonSummary[] = Array.isArray(episodeData?.seasons)
      ? episodeData.seasons
          .map((s: any) => {
            const num = Number.parseInt(String(s?.season ?? s), 10);
            if (!Number.isFinite(num) || num <= 0) return null;
            return {
              season: num,
              label: String(s?.text || `Season ${num}`).trim(),
            };
          })
          .filter(Boolean) as CartoonSeasonSummary[]
      : [{ season, label: `Season ${season}` }];

    const episodes: CartoonEpisode[] = Array.isArray(episodeData?.episodes)
      ? episodeData.episodes
          .map((ep: any) => {
            const epSeason = Number.parseInt(String(ep?.season), 10);
            const epNum = Number.parseInt(String(ep?.episode), 10);
            if (!Number.isFinite(epSeason) || !Number.isFinite(epNum) || epNum <= 0) return null;
            // Strict season match: never mix episodes from another season
            if (epSeason !== season) return null;
            const exactKey = `${cleanId}:s${epSeason}:e${epNum}`;
            return {
              id: exactKey,
              seriesId: cleanId,
              season: epSeason,
              episode: epNum,
              title: String(ep?.title || `Episode ${epNum}`).trim(),
              image: sanitizeExternalUrl(ep?.image),
              exactKey,
            };
          })
          .filter(Boolean) as CartoonEpisode[]
      : [];

    return {
      ...verified,
      contentType: 'series',
      seasons: seasons.length > 0 ? seasons : [{ season, label: `Season ${season}` }],
      episodes,
      activeSeason: season,
    };
  }

  async getSeriesStreams(
    id: string,
    season: number,
    episode: number,
    verifiedTitleMeta?: { title: string; languages?: string[] }
  ): Promise<CartoonStreamResult> {
    const cleanId = id.trim().replace(/^\/+|\/+$/g, '');
    const exactIdentityKey = `${cleanId}:s${season}:e${episode}`;
    const checkedAt = Date.now();

    if (!Number.isInteger(season) || season <= 0 || !Number.isInteger(episode) || episode <= 0) {
      return {
        available: false,
        provider: 'expert_chainsaw',
        contentType: 'series',
        titleId: cleanId,
        season,
        episode,
        exactIdentityKey,
        servers: [],
        reasonCode: 'EPISODE_IDENTITY_MISMATCH',
        message: 'Valid positive season and episode numbers are required.',
        checkedAt,
      };
    }

    // Verify title is strictly a Cartoon Series before fetching streams
    if (verifiedTitleMeta?.title) {
      const check = classifyCartoonCandidate({
        id: cleanId,
        slug: cleanId,
        title: verifiedTitleMeta.title,
        expectedType: 'series',
        declaredType: 'series',
      });
      if (!check.admitted || check.contentType !== 'series') {
        return {
          available: false,
          provider: 'expert_chainsaw',
          contentType: 'series',
          titleId: cleanId,
          season,
          episode,
          exactIdentityKey,
          servers: [],
          reasonCode: check.decision === 'exclude_wrong_type' ? 'WRONG_CONTENT_TYPE' : 'NOT_VERIFIED_CARTOON',
          message: check.reason,
          checkedAt,
        };
      }
    }

    let rawServers: any[] = [];
    try {
      if (this.workerApiUrl) {
        const payload = await this.fetchWorkerJson(
          `/api/stream?id=${encodeURIComponent(cleanId)}&season=${encodeURIComponent(
            String(season)
          )}&ep=${encodeURIComponent(String(episode))}`
        );
        // Reject if upstream returned metadata indicating a mismatched episode
        if (
          payload?.season !== undefined &&
          Number(payload.season) !== season
        ) {
          return {
            available: false,
            provider: 'expert_chainsaw',
            contentType: 'series',
            titleId: cleanId,
            season,
            episode,
            exactIdentityKey,
            servers: [],
            reasonCode: 'EPISODE_IDENTITY_MISMATCH',
            message: `Upstream returned season ${payload.season} instead of requested season ${season}.`,
            checkedAt,
          };
        }
        if (
          payload?.episode !== undefined &&
          Number(payload.episode) !== episode
        ) {
          return {
            available: false,
            provider: 'expert_chainsaw',
            contentType: 'series',
            titleId: cleanId,
            season,
            episode,
            exactIdentityKey,
            servers: [],
            reasonCode: 'EPISODE_IDENTITY_MISMATCH',
            message: `Upstream returned episode ${payload.episode} instead of requested episode ${episode}.`,
            checkedAt,
          };
        }
        rawServers = Array.isArray(payload?.results) ? payload.results : [];
      } else {
        const html = await this.fetchDirectHtml(
          `/episode/${encodeURIComponent(cleanId)}-${season}x${episode}/`
        );
        const $ = cheerio.load(html);
        const iframes: Array<{ server: string; link: string }> = [];
        $('#aa-options > div.video').each((_, el) => {
          const link = $(el).find('iframe').attr('src') || $(el).find('iframe').attr('data-src');
          const safeLink = sanitizeExternalUrl(link);
          if (safeLink) {
            iframes.push({ server: $(el).attr('id') || `server-${iframes.length + 1}`, link: safeLink });
          }
        });

        for (const item of iframes) {
          try {
            const inner = await this.httpGet(item.link, { headers: SCRAPER_HEADERS });
            if (typeof inner.data === 'string') {
              const $$ = cheerio.load(inner.data);
              const resolved =
                sanitizeExternalUrl($$('iframe').attr('src')) ||
                sanitizeExternalUrl($$('video source').attr('src'));
              if (resolved) {
                rawServers.push({ server: item.server, embed: resolved });
              }
            }
          } catch {
            // Skip broken server without fabricating fallback
          }
        }
      }
    } catch (err: any) {
      return {
        available: false,
        provider: 'expert_chainsaw',
        contentType: 'series',
        titleId: cleanId,
        season,
        episode,
        exactIdentityKey,
        servers: [],
        reasonCode: 'UPSTREAM_UNAVAILABLE',
        message: err?.message || 'Cartoon stream provider is currently unreachable.',
        checkedAt,
      };
    }

    const servers: CartoonServerOption[] = [];
    for (let idx = 0; idx < rawServers.length; idx += 1) {
      const entry = rawServers[idx];
      const rawEmbed = entry?.embed || entry?.iframe || entry?.streamUrl || entry?.url;
      if (!rawEmbed || rawEmbed === 'Not Found' || rawEmbed === 'Error loading') continue;
      const safeUrl = sanitizeExternalUrl(rawEmbed);
      if (!safeUrl) continue;

      const serverId = String(entry?.serverId || entry?.server || `server-${idx + 1}`).trim();
      const isHls = safeUrl.toLowerCase().includes('.m3u8');
      const isMp4 = safeUrl.toLowerCase().includes('.mp4');

      // Only include audio tracks & subtitles actually returned by THIS server
      const serverAudio = normalizeAudioTracks(
        entry?.audioTracks || entry?.languages || [],
        serverId
      );
      const serverSubs = normalizeSubtitles(entry?.subtitles || entry?.tracks || [], serverId);

      servers.push({
        serverId,
        name: String(entry?.name || entry?.server || `Server ${idx + 1}`).trim(),
        provider: 'expert_chainsaw',
        playbackType: isHls ? 'hls' : isMp4 ? 'mp4' : 'iframe',
        embedUrl: !isHls && !isMp4 ? safeUrl : null,
        streamUrl: isHls || isMp4 ? safeUrl : null,
        quality: typeof entry?.quality === 'string' ? entry.quality : null,
        audioTracks: serverAudio,
        subtitles: serverSubs,
        exactMatchVerified: true,
        resolvedAt: checkedAt,
      });
    }

    if (servers.length === 0) {
      return {
        available: false,
        provider: 'expert_chainsaw',
        contentType: 'series',
        titleId: cleanId,
        season,
        episode,
        exactIdentityKey,
        servers: [],
        reasonCode: 'NO_VALIDATED_STREAMS',
        message: `No validated streams were returned for Season ${season} Episode ${episode}.`,
        checkedAt,
      };
    }

    return {
      available: true,
      provider: 'expert_chainsaw',
      contentType: 'series',
      titleId: cleanId,
      season,
      episode,
      exactIdentityKey,
      servers,
      checkedAt,
    };
  }

  async getMovieDetailAndStreams(id: string): Promise<CartoonMovieDetail | null> {
    const cleanId = id.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanId) return null;

    let movieData: any = null;
    if (this.workerApiUrl) {
      const payload = await this.fetchWorkerJson(`/api/movie?id=${encodeURIComponent(cleanId)}`);
      movieData = payload?.results || payload?.data || null;
    } else {
      const html = await this.fetchDirectHtml(`/movies/${encodeURIComponent(cleanId)}/`);
      const $ = cheerio.load(html);
      const title =
        $('.fg1 .entry-title, .entry-title, h1').first().text().trim() ||
        $('meta[property="og:title"]').attr('content')?.trim() ||
        '';
      if (!title) return null;
      const overview = $('.description p, .synopsis p').first().text().trim();
      const languages = $('.language-list a, .language a')
        .map((_, el) => $(el).text().trim())
        .get();
      const genres = $('.genres a, .genre a')
        .map((_, el) => $(el).text().trim())
        .get();
      const year = $('.year, .date').first().text().trim();
      const rating = $('.vote-cn .vote').text().replace(/TMDB|IMDB/gi, '').trim();
      const poster =
        $('.dfxb img, .poster img').attr('data-src') ||
        $('.dfxb img, .poster img').attr('src') ||
        $('meta[property="og:image"]').attr('content') ||
        null;

      const streamLinks: Array<{ iframe: string }> = [];
      const outerIframes: string[] = [];
      $('aside.video-player iframe').each((_, el) => {
        const src = sanitizeExternalUrl($(el).attr('src') || $(el).attr('data-src'));
        if (src) outerIframes.push(src);
      });
      for (const link of outerIframes) {
        try {
          const inner = await this.httpGet(link, { headers: SCRAPER_HEADERS });
          if (typeof inner.data === 'string') {
            const $$ = cheerio.load(inner.data);
            const realIframe = sanitizeExternalUrl($$('iframe').attr('src'));
            if (realIframe) streamLinks.push({ iframe: realIframe });
          }
        } catch {
          // Skip broken server honestly
        }
      }
      movieData = {
        title,
        anime_id: cleanId,
        poster,
        overview,
        languages,
        genres,
        year,
        rating,
        stream: streamLinks,
      };
    }

    if (!movieData || !movieData.title) return null;

    const verified = buildVerifiedItem(
      {
        ...movieData,
        id: cleanId,
        slug: cleanId,
        declaredType: 'movie',
      },
      'movie'
    );
    if (!verified) return null;

    const checkedAt = Date.now();
    const rawStreams = Array.isArray(movieData.stream) ? movieData.stream : [];
    const servers: CartoonServerOption[] = [];

    for (let idx = 0; idx < rawStreams.length; idx += 1) {
      const entry = rawStreams[idx];
      const safeUrl = sanitizeExternalUrl(entry?.iframe || entry?.embed || entry?.streamUrl || entry?.url);
      if (!safeUrl) continue;
      const serverId = String(entry?.serverId || entry?.server || `movie-server-${idx + 1}`).trim();
      const isHls = safeUrl.toLowerCase().includes('.m3u8');
      const isMp4 = safeUrl.toLowerCase().includes('.mp4');
      servers.push({
        serverId,
        name: String(entry?.name || entry?.server || `Server ${idx + 1}`).trim(),
        provider: 'expert_chainsaw',
        playbackType: isHls ? 'hls' : isMp4 ? 'mp4' : 'iframe',
        embedUrl: !isHls && !isMp4 ? safeUrl : null,
        streamUrl: isHls || isMp4 ? safeUrl : null,
        quality: typeof entry?.quality === 'string' ? entry.quality : null,
        audioTracks: normalizeAudioTracks(entry?.audioTracks || entry?.languages || [], serverId),
        subtitles: normalizeSubtitles(entry?.subtitles || entry?.tracks || [], serverId),
        exactMatchVerified: true,
        resolvedAt: checkedAt,
      });
    }

    const streamAvailability: CartoonStreamResult = {
      available: servers.length > 0,
      provider: 'expert_chainsaw',
      contentType: 'movie',
      titleId: cleanId,
      exactIdentityKey: `${cleanId}:movie`,
      servers,
      reasonCode: servers.length > 0 ? undefined : 'NO_VALIDATED_STREAMS',
      message:
        servers.length > 0
          ? undefined
          : 'No validated playback servers were returned by the Cartoon provider for this movie.',
      checkedAt,
    };

    return {
      ...verified,
      contentType: 'movie',
      streamAvailability,
    };
  }
}
