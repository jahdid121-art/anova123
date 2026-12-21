import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import {
  classifyCartoonCandidate,
  isStrictlyCartoonMovie,
  isStrictlyCartoonSeries,
  resetClassifierAuditStats,
} from '../server/cartoon/classifier.ts';
import {
  getCartoonConfig,
  getKartoonsServerTokenPolicy,
  resetCartoonConfigCache,
  updateCartoonConfig,
} from '../server/cartoon/configStore.ts';
import { ExpertChainsawCartoonAdapter } from '../server/cartoon/adapters/expertChainsawAdapter.ts';
import { KartoonsCartoonAdapter } from '../server/cartoon/adapters/kartoonsAdapter.ts';
import { BingeApiCartoonAdapter } from '../server/cartoon/adapters/bingeApiAdapter.ts';
import { cartoonService, selectTracksForServer } from '../server/cartoon/service.ts';
import cartoonRouter from '../server/cartoon/routes.ts';
import type { CartoonStreamResult } from '../server/cartoon/types.ts';

test('Anime series and anime films are strictly excluded from Cartoon Series and Cartoon Movies', () => {
  resetClassifierAuditStats();

  const animeCandidates = [
    { title: 'Naruto Shippuden', declaredType: 'series' },
    { title: 'One Piece', declaredType: 'series' },
    { title: 'Demon Slayer: Kimetsu no Yaiba Infinity Castle', declaredType: 'movie', genres: ['Action', 'Animation', 'Anime Movies'] },
    { title: 'Attack on Titan', declaredType: 'series', originCountry: 'JP' },
    { title: 'Jujutsu Kaisen', declaredType: 'series', studio: 'MAPPA' },
    { title: 'Spirited Away', declaredType: 'movie', studio: 'Studio Ghibli' },
    { title: 'Your Name', declaredType: 'movie', originCountry: 'JP' },
    { title: 'Solo Leveling', declaredType: 'series', genres: ['Action', 'Shounen'] },
    { title: '進撃の巨人', declaredType: 'series' },
  ];

  for (const candidate of animeCandidates) {
    const asSeries = classifyCartoonCandidate({ ...candidate, expectedType: 'series' });
    const asMovie = classifyCartoonCandidate({ ...candidate, expectedType: 'movie' });
    assert.equal(asSeries.admitted, false, `Expected anime "${candidate.title}" excluded from Cartoon Series`);
    assert.equal(asSeries.decision, 'exclude_anime', `Expected exclude_anime for "${candidate.title}"`);
    assert.equal(asMovie.admitted, false, `Expected anime "${candidate.title}" excluded from Cartoon Movies`);
    assert.equal(asMovie.decision, 'exclude_anime', `Expected exclude_anime for "${candidate.title}"`);
  }
});

test('Unknown or ambiguous animated titles are excluded conservatively (fail-closed)', () => {
  const ambiguous = classifyCartoonCandidate({
    title: 'Mystery Animated Chronicles 2026',
    declaredType: 'series',
    genres: ['Animation', 'Adventure'],
    expectedType: 'series',
  });
  assert.equal(ambiguous.admitted, false);
  assert.equal(ambiguous.decision, 'exclude_ambiguous');
});

test('Cartoon-style Japanese family movies are admitted only to Cartoon Movies', () => {
  const cartoonMovies = [
    "Doraemon: Nobita's Dinosaur",
    "Doraemon: Nobita's New Dinosaur",
    'Crayon Shin-chan: The Adult Empire Strikes Back',
    'Pokémon: The First Movie',
    'Pokémon: The Movie 2000',
    'Pokémon 3: The Movie',
    'Digimon Adventure: Our War Game!',
  ];
  for (const title of cartoonMovies) {
    assert.equal(isStrictlyCartoonMovie({ title, declaredType: 'movie' }), true, `Expected ${title} admitted as Cartoon Movie`);
    const seriesAttempt = classifyCartoonCandidate({ title, expectedType: 'series', declaredType: 'series' });
    assert.equal(seriesAttempt.admitted, false, `Expected ${title} excluded from Cartoon Series`);
    assert.equal(seriesAttempt.decision, 'exclude_wrong_type');
  }
});

test('Cartoon Series and Cartoon Movies stay strictly separated', () => {
  // Series admitted only in series, rejected in movies
  for (const title of ['Ben 10', 'Gravity Falls', 'SpongeBob SquarePants', 'Avatar: The Last Airbender', 'Tom and Jerry', 'Doraemon', 'Crayon Shin-chan', 'Pokémon', 'Digimon Adventure', 'Beyblade', 'Hamtaro']) {
    assert.equal(isStrictlyCartoonSeries({ title, declaredType: 'series' }), true, `Expected ${title} admitted as Cartoon Series`);
    const movieAttempt = classifyCartoonCandidate({ title, expectedType: 'movie', declaredType: 'movie' });
    assert.equal(movieAttempt.admitted, false, `Expected ${title} excluded from Cartoon Movies`);
    assert.equal(movieAttempt.decision, 'exclude_wrong_type');
  }

  // Movies admitted only in movies, rejected in series
  for (const title of ['Toy Story', 'Shrek', 'Kung Fu Panda', 'Spider-Man: Into the Spider-Verse', 'Inside Out']) {
    assert.equal(isStrictlyCartoonMovie({ title, declaredType: 'movie' }), true, `Expected ${title} admitted as Cartoon Movie`);
    const seriesAttempt = classifyCartoonCandidate({ title, expectedType: 'series', declaredType: 'series' });
    assert.equal(seriesAttempt.admitted, false, `Expected ${title} excluded from Cartoon Series`);
    assert.equal(seriesAttempt.decision, 'exclude_wrong_type');
  }
});

test('Expert-Chainsaw adapter filters mixed upstream catalogs strictly into Cartoon Series vs Cartoon Movies', async () => {
  const mockWorkerGet = async (url: string) => {
    if (url.includes('/api/series')) {
      return {
        status: 200,
        data: {
          success: true,
          results: {
            currentPage: 1,
            totalPages: 2,
            results: [
              { title: 'Ben 10', anime_id: 'ben-10', poster: 'https://image.tmdb.org/t/p/w500/ben10.jpg' },
              { title: 'Gravity Falls', anime_id: 'gravity-falls', poster: 'https://image.tmdb.org/t/p/w500/gf.jpg' },
              { title: 'Naruto Shippuden', anime_id: 'naruto-shippuden', poster: 'https://image.tmdb.org/t/p/w500/naruto.jpg' },
              { title: 'Toy Story', anime_id: 'toy-story', poster: 'https://image.tmdb.org/t/p/w500/ts.jpg' },
              { title: 'Unclassified Animated Show X', anime_id: 'unclassified-x', poster: null },
            ],
          },
        },
      };
    }
    if (url.includes('/api/movies')) {
      return {
        status: 200,
        data: {
          success: true,
          results: {
            currentPage: 1,
            totalPages: 1,
            results: [
              { title: 'Toy Story', anime_id: 'toy-story', poster: 'https://image.tmdb.org/t/p/w500/ts.jpg' },
              { title: 'Kung Fu Panda', anime_id: 'kung-fu-panda', poster: 'https://image.tmdb.org/t/p/w500/kfp.jpg' },
              { title: 'Demon Slayer: Kimetsu no Yaiba Infinity Castle', anime_id: 'demon-slayer-infinity-castle', poster: null },
              { title: 'Ben 10', anime_id: 'ben-10', poster: null },
            ],
          },
        },
      };
    }
    return { status: 404, data: {} };
  };

  const adapter = new ExpertChainsawCartoonAdapter({
    workerApiUrl: 'https://example-cartoon-worker.workers.dev',
    httpGet: mockWorkerGet,
  });

  const seriesRes = await adapter.listSeries(1);
  assert.deepEqual(
    seriesRes.items.map((it) => it.slug),
    ['ben-10', 'gravity-falls']
  );
  assert.equal(seriesRes.filteredOutCount, 3);
  assert.ok(seriesRes.items.every((it) => it.contentType === 'series'));

  const moviesRes = await adapter.listMovies(1);
  assert.deepEqual(
    moviesRes.items.map((it) => it.slug),
    ['toy-story', 'kung-fu-panda']
  );
  assert.equal(moviesRes.filteredOutCount, 2);
  assert.ok(moviesRes.items.every((it) => it.contentType === 'movie'));
});

test('Exact episode identity check rejects mismatched season/episode instead of playing a fallback', async () => {
  const adapter = new ExpertChainsawCartoonAdapter({
    workerApiUrl: 'https://example-cartoon-worker.workers.dev',
    httpGet: async () => ({
      status: 200,
      data: {
        success: true,
        season: 1,
        episode: 1, // Wrong episode returned when episode 5 was requested!
        results: [{ server: 'srv-1', embed: 'https://cdn.example.com/embed/ep1' }],
      },
    }),
  });

  const result = await adapter.getSeriesStreams('ben-10', 1, 5, { title: 'Ben 10' });
  assert.equal(result.available, false);
  assert.equal(result.reasonCode, 'EPISODE_IDENTITY_MISMATCH');
  assert.equal(result.servers.length, 0);
});

test('Server-change refreshes audio tracks and subtitles without retaining stale tracks from previous server', async () => {
  const streamResult: CartoonStreamResult = {
    available: true,
    provider: 'expert_chainsaw',
    contentType: 'series',
    titleId: 'ben-10',
    season: 1,
    episode: 2,
    exactIdentityKey: 'ben-10:s1:e2',
    checkedAt: Date.now(),
    servers: [
      {
        serverId: 'server-alpha',
        name: 'Alpha Server',
        provider: 'expert_chainsaw',
        playbackType: 'hls',
        streamUrl: 'https://cdn.example.com/alpha/master.m3u8',
        audioTracks: [
          { id: 'server-alpha:audio:english', language: 'english', label: 'English', isDefault: true, serverId: 'server-alpha' },
          { id: 'server-alpha:audio:hindi', language: 'hindi', label: 'Hindi', serverId: 'server-alpha' },
        ],
        subtitles: [
          { id: 'server-alpha:sub:0:en', language: 'en', label: 'English CC', url: 'https://cdn.example.com/alpha/en.vtt', format: 'vtt', serverId: 'server-alpha' },
        ],
        exactMatchVerified: true,
        resolvedAt: 1000,
      },
      {
        serverId: 'server-beta',
        name: 'Beta Server',
        provider: 'expert_chainsaw',
        playbackType: 'hls',
        streamUrl: 'https://cdn.example.com/beta/master.m3u8',
        audioTracks: [
          { id: 'server-beta:audio:spanish', language: 'spanish', label: 'Spanish', isDefault: true, serverId: 'server-beta' },
        ],
        subtitles: [],
        exactMatchVerified: true,
        resolvedAt: 2000,
      },
    ],
  };

  const alphaTracks = selectTracksForServer(streamResult, 'server-alpha');
  assert.equal(alphaTracks.found, true);
  assert.deepEqual(alphaTracks.audioTracks.map((t) => t.label), ['English', 'Hindi']);
  assert.equal(alphaTracks.subtitles.length, 1);

  const betaTracks = selectTracksForServer(streamResult, 'server-beta');
  assert.equal(betaTracks.found, true);
  assert.deepEqual(betaTracks.audioTracks.map((t) => t.label), ['Spanish']);
  assert.equal(betaTracks.subtitles.length, 0);
  // Prove zero stale Alpha tracks leaked into Beta
  assert.ok(betaTracks.audioTracks.every((t) => t.serverId === 'server-beta'));
});

test('Kartoons missing token, unauthorized shared token, and 401/403 protected streams fail honestly without bypassing auth', async () => {
  const prevToken = process.env.KARTOONS_SERVER_TOKEN;
  const prevAuth = process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED;

  try {
    // Case 1: Missing token
    delete process.env.KARTOONS_SERVER_TOKEN;
    delete process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED;
    const adapter1 = new KartoonsCartoonAdapter({ baseUrl: 'https://api.kartoons.example' });
    const missingRes = await adapter1.getProtectedStreams({
      contentType: 'series',
      id: 'ben-10',
      title: 'Ben 10',
      season: 1,
      episode: 1,
    });
    assert.equal(missingRes.available, false);
    assert.equal(missingRes.reasonCode, 'KARTOONS_TOKEN_MISSING');
    assert.equal(missingRes.servers.length, 0);

    // Case 2: Token present, but shared server-side token NOT explicitly authorized
    process.env.KARTOONS_SERVER_TOKEN = 'secret-test-token-do-not-leak';
    process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED = 'false';
    assert.equal(getKartoonsServerTokenPolicy().streamsPermitted, false);
    const unauthPolicyRes = await adapter1.getProtectedStreams({
      contentType: 'series',
      id: 'ben-10',
      title: 'Ben 10',
      season: 1,
      episode: 1,
    });
    assert.equal(unauthPolicyRes.available, false);
    assert.equal(unauthPolicyRes.reasonCode, 'KARTOONS_SHARED_AUTH_NOT_PERMITTED');
    assert.equal(unauthPolicyRes.servers.length, 0);

    // Case 3: Both set, but upstream returns 401 Unauthorized -> must NOT bypass or leak token
    process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED = 'true';
    const adapter401 = new KartoonsCartoonAdapter({
      baseUrl: 'https://api.kartoons.example',
      httpGet: async () => ({ status: 401, data: { error: 'Unauthorized' } }),
    });
    const rejectedRes = await adapter401.getProtectedStreams({
      contentType: 'movie',
      id: 'toy-story',
      title: 'Toy Story',
    });
    assert.equal(rejectedRes.available, false);
    assert.equal(rejectedRes.reasonCode, 'KARTOONS_UPSTREAM_UNAUTHORIZED');
    assert.equal(rejectedRes.servers.length, 0);
    assert.equal(JSON.stringify(rejectedRes).includes('secret-test-token-do-not-leak'), false);
  } finally {
    if (prevToken === undefined) delete process.env.KARTOONS_SERVER_TOKEN;
    else process.env.KARTOONS_SERVER_TOKEN = prevToken;
    if (prevAuth === undefined) delete process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED;
    else process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED = prevAuth;
  }
});

test('BingeAPI fallback requires exact TMDB identity, animation genre, non-Japanese origin, and exact episode', async () => {
  const adapter = new BingeApiCartoonAdapter({
    apiKey: 'test-key',
    httpGet: async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/3/search/tv') {
        return { status: 200, data: { results: [{ id: 123, name: 'Ben 10', first_air_date: '2005-12-27' }] } };
      }
      if (parsed.pathname === '/3/tv/123') {
        return { status: 200, data: { id: 123, name: 'Ben 10', first_air_date: '2005-12-27', origin_country: ['US'], genres: [{ id: 16 }] } };
      }
      if (parsed.pathname === '/3/tv/123/season/2') {
        return { status: 200, data: { episodes: [{ episode_number: 3 }] } };
      }
      return { status: 404, data: {} };
    },
  });

  const valid = await adapter.getSeriesStreams('ben-10', 'Ben 10', '2005', 2, 3);
  assert.equal(valid.available, true);
  assert.equal(valid.provider, 'bingeapi');
  assert.equal(valid.servers.length, 1);
  assert.equal(valid.servers[0].playbackType, 'iframe');
  assert.equal(valid.servers[0].audioTracks.length, 0);
  assert.match(valid.servers[0].embedUrl || '', /\/embed\/tv\/123\/2\/3/);

  const wrongEpisode = await adapter.getSeriesStreams('ben-10', 'Ben 10', '2005', 2, 4);
  assert.equal(wrongEpisode.available, false);
  assert.equal(wrongEpisode.servers.length, 0);
});

test('BingeAPI fallback rejects Japanese-origin anime even when TMDB marks it as animation', async () => {
  const adapter = new BingeApiCartoonAdapter({
    apiKey: 'test-key',
    httpGet: async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/3/search/movie') {
        return { status: 200, data: { results: [{ id: 456, title: 'Anime Feature', release_date: '2020-01-01' }] } };
      }
      if (parsed.pathname === '/3/movie/456') {
        return { status: 200, data: { id: 456, title: 'Anime Feature', release_date: '2020-01-01', production_countries: [{ iso_3166_1: 'JP' }], genres: [{ id: 16 }] } };
      }
      return { status: 404, data: {} };
    },
  });

  const result = await adapter.getMovieStreams('anime-feature', 'Anime Feature', '2020');
  assert.equal(result.available, false);
  assert.equal(result.servers.length, 0);
});

test('Cartoon provider defaults OFF, blocks SSRF URLs in admin config, and protects /api/cartoon/admin/* routes', async () => {
  resetCartoonConfigCache();
  const initialConfig = getCartoonConfig();
  assert.equal(initialConfig.enabled, false, 'Cartoon provider must default to OFF');
  assert.equal(initialConfig.bingeApiEnabled, false, 'BingeAPI fallback must default to OFF');

  const disabledSeries = await cartoonService.listSeries(1);
  assert.equal(disabledSeries.providerDisabled, true);
  assert.equal(disabledSeries.items.length, 0);

  const disabledStream = await cartoonService.getSeriesStreams('ben-10', 1, 1);
  assert.equal(disabledStream.available, false);
  assert.equal(disabledStream.reasonCode, 'PROVIDER_DISABLED');

  // SSRF protection on admin URL configuration
  const ssrfLoopback = updateCartoonConfig({ workerApiUrl: 'http://127.0.0.1:8787' });
  assert.equal(ssrfLoopback.ok, false);
  const ssrfMetadata = updateCartoonConfig({ kartoonsBaseUrl: 'http://169.254.169.254/latest/meta-data' });
  assert.equal(ssrfMetadata.ok, false);

  // Express router auth guard check on /api/cartoon/admin/config
  const app = express();
  app.use(express.json());
  app.use('/api/cartoon', cartoonRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const publicStatusRes = await fetch(`${baseUrl}/api/cartoon/status`);
    assert.equal(publicStatusRes.status, 200);
    const statusJson = await publicStatusRes.json();
    assert.equal(statusJson.success, true);
    assert.equal(statusJson.data.enabled, false);
    // Ensure no secret keys appear in public status
    assert.equal('KARTOONS_SERVER_TOKEN' in statusJson.data, false);

    const adminUnauthGet = await fetch(`${baseUrl}/api/cartoon/admin/config`);
    assert.equal(adminUnauthGet.status, 401);

    const adminUnauthPost = await fetch(`${baseUrl}/api/cartoon/admin/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(adminUnauthPost.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


test('Kartoons adapter follows the fork Cloudstream and Stremio endpoint contract with exact episode IDs', async () => {
  const previousToken = process.env.KARTOONS_SERVER_TOKEN;
  const previousAllowed = process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED;
  process.env.KARTOONS_SERVER_TOKEN = 'test-kartoons-token';
  process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED = 'true';
  const calls: string[] = [];
  const adapter = new KartoonsCartoonAdapter({
    baseUrl: 'https://api.kartoons.to',
    httpGet: async (url: string) => {
      calls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/api/cloudstream/show/ben10-id')) {
        return { status: 200, data: { success: true, data: {
          _id: 'ben10-id', title: 'Ben 10', description: 'Cartoon series',
          image: 'https://images.example/ben10.jpg', releaseYear: 2005, tags: ['Action', 'Adventure'],
          seasons: [{ _id: 'season-id', seasonNumber: 1, slug: 'season-1', title: 'Season 1' }],
        } } };
      }
      if (parsed.pathname.endsWith('/api/cloudstream/show/ben10-id/season/season-1/episodes')) {
        return { status: 200, data: { success: true, data: [
          { _id: 'episode-object-id-1', episodeNumber: 1, title: 'And Then There Were 10' },
        ] } };
      }
      if (parsed.pathname.endsWith('/api/stremio/stream/series/kartoons:episode-object-id-1.json')) {
        return { status: 200, data: { streams: [
          { name: 'Main HLS', url: 'https://cdn.example/ben10/master.m3u8' },
        ] } };
      }
      return { status: 404, data: {} };
    },
  });

  try {
    const detail = await adapter.getSeriesDetail('ben10-id', 1);
    assert.ok(detail);
    assert.equal(detail?.episodes[0]?.id, 'episode-object-id-1');
    const streams = await adapter.getProtectedStreams({
      contentType: 'series', id: 'ben10-id', title: 'Ben 10', season: 1, episode: 1,
    });
    assert.equal(streams.available, true);
    assert.equal(streams.servers[0]?.streamUrl, 'https://cdn.example/ben10/master.m3u8');
    assert.ok(calls.some((url) => url.includes('/api/cloudstream/show/ben10-id')));
    assert.ok(calls.some((url) => url.includes('/api/cloudstream/show/ben10-id/season/season-1/episodes')));
    assert.ok(calls.some((url) => url.includes('/api/stremio/stream/series/kartoons:episode-object-id-1.json')));
    const apiCalls = calls.filter((url) => new URL(url).hostname === 'api.kartoons.to');
    assert.ok(apiCalls.length > 0);
    assert.ok(apiCalls.every((url) => new URL(url).searchParams.get('token') === 'test-kartoons-token'));
    // CDN HLS playlist requests must not receive the private Kartoons API token.
  } finally {
    if (previousToken === undefined) delete process.env.KARTOONS_SERVER_TOKEN;
    else process.env.KARTOONS_SERVER_TOKEN = previousToken;
    if (previousAllowed === undefined) delete process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED;
    else process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED = previousAllowed;
  }
});
