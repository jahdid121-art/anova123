import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { validateProviderBaseUrl } from '../server/providers/providerConfigStore.ts';
import express from 'express';
import {
  checkZanixAdapterHealth,
  zanixGetHome,
  zanixSearch,
  zanixGetInfo,
  zanixGetEpisodes,
  zanixGetEpisodeServers,
  zanixResolveSources,
  zanixResolveEpisodeAll,
  matchZanixEpisode,
  discoverZanixServersForEpisode,
  isCloudflareChallengeBody,
} from '../server/providers/adapters/zanixAdapter.ts';
import zanixRouter, {
  rewriteHlsManifestLines,
  convertSubtitlePayloadToWebVtt,
} from '../server/routes/zanixRoutes.ts';
import { normalizeAnimeFormat as backendNormalizeAnimeFormat } from '../server/anivault/titleMatch.ts';
import {
  normalizeAnimeFormat as frontendNormalizeAnimeFormat,
  formatDisplayLabel,
  titlesMatchStrictly,
} from '../src/lib/animeMatch.ts';
import {
  checkMovieApiAdapterHealth,
  movieApiGetHome,
  movieApiSearch,
  movieApiGetDetails,
  movieApiResolveSources,
} from '../server/providers/adapters/movieApiAdapter.ts';
import { classifyCartoonCandidate } from '../server/cartoon/classifier.ts';
import {
  buildDubGroupsFromCategories,
  detectLanguageFromSignals,
  getSpecForLangOrCategory,
  getSpecForToken,
} from '../server/anivault/languageUtils.ts';
import { getRenimeEpisodeSources } from '../server/renimeClient.ts';
import {
  discoverAnivexaServers,
  resolveAnivexaServer,
  sanitizeAnivexaServerLabel,
} from '../server/anivault/providers/anivexa.ts';
import { probeM3u8AudioTracksSafely } from '../server/anivaultClient.ts';
import animeProvider, { sanitizeServerLabel } from '../src/services/animeProvider.js';
import fs from 'node:fs';

describe('Provider URL Security Validation (SSRF & Mirror Guards)', () => {
  it('accepts valid HTTPS reverse-proxy URLs and normalizes trailing slashes', () => {
    const z = validateProviderBaseUrl('https://api4.anova.cc.cd/');
    assert.equal(z.valid, true);
    assert.equal(z.normalized, 'https://api4.anova.cc.cd');

    const m = validateProviderBaseUrl('https://movies.anova.cc.cd/v1///');
    assert.equal(m.valid, true);
    assert.equal(m.normalized, 'https://movies.anova.cc.cd/v1');

    const empty = validateProviderBaseUrl('');
    assert.equal(empty.valid, true);
    assert.equal(empty.normalized, '');
  });

  it('blocks cloud metadata, link-local, unsafe schemes, embedded creds, and legacy mirrors', () => {
    const blocked = [
      'http://169.254.169.254/latest/meta-data',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://0.0.0.0:5060',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@api4.anova.cc.cd',
      'https://some-app.railway.app',
      'https://some-app.vercel.app',
    ];
    for (const url of blocked) {
      const res = validateProviderBaseUrl(url);
      assert.equal(res.valid, false, `Expected ${url} to be rejected`);
    }
  });
});

describe('API 4 — Zanix Anime API Full End-to-End Integration', () => {
  let server: http.Server;
  let baseUrl = '';
  const prevEnv = process.env.ZANIX_API_URL;

  before(async () => {
    server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'online', service: 'anova-zanix-api', port: 5060 }));
        return;
      }

      if (pathname === '/api/home') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            spotlight: [
              {
                id: '16467',
                slug: 'frieren-beyond-journeys-end',
                title: "Frieren: Beyond Journey's End",
                poster: 'https://cdn.example.test/frieren.jpg',
                type: 'TV',
                subCount: 28,
                dubCount: 28,
              },
            ],
            newAdded: [],
            top10: [],
          })
        );
        return;
      }

      if (pathname === '/api/episode/frieren-live-ep-1/resolve') {
        const reqType = (urlObj.searchParams.get('type') || 'sub').toLowerCase();
        const isDub = reqType === 'dub';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            episodeId: 'frieren-live-ep-1',
            servers: [
              {
                serverName: 'R-Cloud',
                serverCode: 'r-cloud',
                audioType: isDub ? 'dub' : 'sub',
                status: 'ok',
                playbackMode: 'direct',
                directStreamUrl: `${baseUrl}/hls/${isDub ? 'dub' : 'sub'}-master.m3u8`,
                referer: 'https://novuscloud.buzz/',
                quality: '1080p',
                subtitles: isDub
                  ? []
                  : [{ url: 'https://subs.example.test/en.vtt', label: 'English', lang: 'en', default: true }],
              },
              {
                serverName: 'Z-Cloud',
                serverCode: 'z-cloud',
                audioType: isDub ? 'dub' : 'sub',
                status: 'ok',
                playbackMode: 'iframe',
                embedUrl: `https://zanixcloud.blog/embed/${isDub ? 'dub' : 'sub'}-z`,
              },
              {
                serverName: 'T-Cloud',
                serverCode: 't-cloud',
                audioType: isDub ? 'dub' : 'sub',
                status: 'unavailable',
                error: 'Upstream link expired',
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/v1/search') {
        const q = (urlObj.searchParams.get('q') || '').toLowerCase();
        const items = q.includes('frieren')
          ? [
              {
                id: 'frieren-beyond-journeys-end-18542',
                anilistId: 154587,
                malId: 52991,
                name: "Frieren: Beyond Journey's End",
                jname: 'Sousou no Frieren',
                type: 'TV',
                year: 2023,
                episodes: { sub: 28, dub: 28 },
              },
              {
                id: 'frieren-ova-special',
                name: "Frieren: Beyond Journey's End",
                type: 'MOVIE',
                year: 2024,
                episodes: { sub: 1, dub: 0 },
              },
            ]
          : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: { animes: items, hasNextPage: false } }));
        return;
      }

      if (pathname === '/api/v1/anime/frieren-beyond-journeys-end-18542') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              id: 'frieren-beyond-journeys-end-18542',
              title: "Frieren: Beyond Journey's End",
              format: 'TV',
            },
          })
        );
        return;
      }

      if (pathname === '/api/v1/episodes/frieren-beyond-journeys-end-18542') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              episodes: [
                {
                  episodeId: 'frieren-ep-1',
                  number: 1,
                  title: "The Journey's End",
                  subAvailable: true,
                  dubAvailable: true,
                },
              ],
            },
          })
        );
        return;
      }

      if (pathname === '/api/v1/servers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              sub: [
                { serverId: 'r-cloud', serverName: 'R-Cloud', resolver: 'r-cloud' },
                { serverId: 't-cloud', serverName: 'T-Cloud', resolver: 't-cloud' },
                {
                  serverId: 'cf-embed',
                  serverName: 'CF Shield Server',
                  cloudflareProtected: true,
                  embedUrl: 'https://embed.example.test/cf-iframe',
                },
              ],
              dub: [{ serverId: 'r-cloud', serverName: 'R-Cloud', resolver: 'r-cloud' }],
            },
          })
        );
        return;
      }

      if (pathname === '/hls/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",LANGUAGE="ja",DEFAULT=YES,AUTOSELECT=YES',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES',
            '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,AUDIO="aud"',
            '1080p.m3u8',
          ].join('\n')
        );
        return;
      }

      if (pathname === '/hls/cf-blocked.m3u8') {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('<html><title>Just a moment...</title><body>cf-browser-verification</body></html>');
        return;
      }

      if (pathname === '/api/v1/sources') {
        const srv = (urlObj.searchParams.get('server') || '').toLowerCase();
        const cat = (urlObj.searchParams.get('category') || 'sub').toLowerCase();

        if (srv === 'cf-embed') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              data: {
                cloudflareProtected: true,
                embedUrl: 'https://embed.example.test/cf-iframe',
              },
            })
          );
          return;
        }

        if (srv === 'cf-hls') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              data: {
                sources: [{ url: `${baseUrl}/hls/cf-blocked.m3u8`, isM3U8: true }],
              },
            })
          );
          return;
        }

        if (srv === 'dub-fallback-trap' && cat === 'dub') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              data: {
                category: 'sub',
                fallbackToSub: true,
                sources: [{ url: `${baseUrl}/hls/master.m3u8`, isM3U8: true }],
              },
            })
          );
          return;
        }

        if (srv === 't-cloud') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              data: {
                category: cat,
                headers: { Referer: 'https://tcloud.example.test/' },
                sources: [{ url: `${baseUrl}/video/ep1.mp4`, isM3U8: false }],
                tracks: [],
              },
            })
          );
          return;
        }

        // Default R-Cloud verified HLS response
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              category: cat,
              headers: { Referer: 'https://rcloud.example.test/' },
              sources: [{ url: `${baseUrl}/hls/master.m3u8`, isM3U8: true }],
              tracks: [
                { file: 'https://subs.example.test/en.vtt', label: 'English', kind: 'captions' },
                { file: 'https://subs.example.test/thumbnails.vtt', label: 'Thumbnails', kind: 'thumbnails' },
              ],
              intro: { start: 85, end: 175 },
              outro: { start: 1320, end: 1410 },
            },
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    process.env.ZANIX_API_URL = baseUrl;
  });

  after(async () => {
    if (prevEnv === undefined) delete process.env.ZANIX_API_URL;
    else process.env.ZANIX_API_URL = prevEnv;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('detects live Zanix health as online with real latency', async () => {
    const health = await checkZanixAdapterHealth();
    assert.equal(health.ok, true);
    assert.equal(health.healthState, 'online');
    assert.equal(health.id, 'zanix');
    assert.equal(health.baseUrl, baseUrl);
  });

  it('searches, fetches info/episodes, and discovers per-episode SUB/DUB servers (R-Cloud, T-Cloud, CF guard)', async () => {
    const search = await zanixSearch('Frieren', 1);
    assert.equal(search.ok, true);
    assert.ok(search.results.length >= 1);
    assert.equal(search.results[0].anilistId, 154587);

    const info = await zanixGetInfo('frieren-beyond-journeys-end-18542');
    assert.equal(info.ok, true);

    const eps = await zanixGetEpisodes('frieren-beyond-journeys-end-18542');
    assert.equal(eps.ok, true);
    assert.equal(eps.episodes.length, 1);
    assert.equal(eps.episodes[0].episodeId, 'frieren-ep-1');

    const srvs = await zanixGetEpisodeServers('frieren-ep-1', 1);
    assert.equal(srvs.ok, true);
    assert.equal(srvs.sub.length, 3);
    assert.equal(srvs.dub.length, 1);

    const rCloud = srvs.sub.find((s) => s.resolver === 'r-cloud');
    const tCloud = srvs.sub.find((s) => s.resolver === 't-cloud');
    const cfServer = srvs.sub.find((s) => s.cloudflareProtected);

    assert.ok(rCloud && rCloud.playableDirect === true);
    assert.ok(tCloud && tCloud.playableDirect === true);
    assert.ok(cfServer, 'Cloudflare server must be flagged');
    assert.equal(cfServer.playableDirect, false, 'CF-protected server MUST NOT be marked directly playable');
    assert.equal(cfServer.status, 'cloudflare_protected');
  });

  it('resolves R-Cloud HLS with parsed audio tracks + filtered subtitles and T-Cloud MP4', async () => {
    const hlsRes = await zanixResolveSources({
      episodeId: 'frieren-ep-1',
      server: 'r-cloud',
      resolver: 'r-cloud',
      category: 'sub',
    });
    assert.equal(hlsRes.ok, true);
    assert.equal(hlsRes.playbackMode, 'hls');
    assert.equal(hlsRes.playableDirect, true);
    assert.ok(hlsRes.streamUrl?.startsWith('/api/anivault/proxy/hls?'));
    assert.equal(hlsRes.audioTracks?.length, 2, 'Must extract real #EXT-X-MEDIA audio tracks');
    assert.equal(hlsRes.subtitles?.length, 1, 'Must filter out thumbnail VTT tracks');
    assert.equal(hlsRes.subtitles?.[0].label, 'English');

    const mp4Res = await zanixResolveSources({
      episodeId: 'frieren-ep-1',
      server: 't-cloud',
      resolver: 't-cloud',
      category: 'sub',
    });
    assert.equal(mp4Res.ok, true);
    assert.equal(mp4Res.playbackMode, 'mp4');
    assert.ok(mp4Res.streamUrl?.startsWith('/api/anivault/proxy/video?'));
  });

  it('refuses Cloudflare-protected iframes & Cloudflare challenge manifests as direct streams', async () => {
    assert.equal(isCloudflareChallengeBody('<html><title>Just a moment...</title></html>'), true);

    const cfIframe = await zanixResolveSources({
      episodeId: 'frieren-ep-1',
      server: 'cf-embed',
      category: 'sub',
    });
    assert.equal(cfIframe.ok, false);
    assert.equal(cfIframe.cloudflareProtected, true);
    assert.equal(cfIframe.playableDirect, false);

    const cfManifest = await zanixResolveSources({
      episodeId: 'frieren-ep-1',
      server: 'cf-hls',
      category: 'sub',
    });
    assert.equal(cfManifest.ok, false);
    assert.equal(cfManifest.cloudflareProtected, true);
    assert.equal(cfManifest.playableDirect, false);
  });

  it('strictly refuses silent DUB -> SUB fallback', async () => {
    const dubRes = await zanixResolveSources({
      episodeId: 'frieren-ep-1',
      server: 'dub-fallback-trap',
      category: 'dub',
    });
    assert.equal(dubRes.ok, false);
    assert.equal(dubRes.dubUnavailable, true);
  });

  it('discovers canonical TV episode servers via AniList ID', async () => {
    const disc = await discoverZanixServersForEpisode({
      anilistId: 154587,
      title: "Frieren: Beyond Journey's End",
      format: 'TV',
      ep: 1,
    });
    assert.equal(disc.connected, true);
    assert.equal(disc.animeId, 'frieren-beyond-journeys-end-18542');
    assert.equal(disc.episodeId, 'frieren-ep-1');
    assert.ok(disc.sub.length >= 2);
    assert.ok(disc.dub.length >= 1);
  });

  it('normalizes Zanix home, matches canonical episodes, and rejects conflicting AniList IDs', async () => {
    const home = await zanixGetHome();
    assert.equal(home.ok, true);
    assert.equal(home.spotlight.length, 1);
    assert.equal(home.spotlight[0].id, '16467');

    const goodMatch = await matchZanixEpisode({
      anilistId: 154587,
      title: "Frieren: Beyond Journey's End",
      episode: 1,
    });
    assert.equal(goodMatch.ok, true);
    assert.equal(goodMatch.matched, true);
    assert.equal(goodMatch.episodeId, 'frieren-ep-1');
    assert.equal(goodMatch.hasSub, true);
    assert.equal(goodMatch.hasDub, true);

    const conflictMatch = await matchZanixEpisode({
      anilistId: 999999,
      title: "Frieren: Beyond Journey's End",
      episode: 1,
    });
    assert.equal(conflictMatch.matched, false, 'Conflicting AniList ID must never match wrong anime');
  });

  it('resolves all Zanix episode servers with strict SUB/DUB isolation, proxy URLs, and honest T-Cloud status', async () => {
    const subRes = await zanixResolveEpisodeAll('frieren-live-ep-1', 'sub');
    assert.equal(subRes.ok, true);
    assert.equal(subRes.audioType, 'sub');
    const rCloudSub = subRes.servers.find((s) => s.serverCode === 'r-cloud');
    const zCloudSub = subRes.servers.find((s) => s.serverCode === 'z-cloud');
    const tCloudSub = subRes.servers.find((s) => s.serverCode === 't-cloud');
    assert.ok(rCloudSub && rCloudSub.playbackMode === 'direct');
    assert.ok(rCloudSub.streamUrl?.startsWith('/api/zanix/proxy/hls?'));
    assert.ok(rCloudSub.subtitles[0]?.url.startsWith('/api/zanix/proxy/subtitle?'));
    assert.equal(rCloudSub.isMultiAudio, false);
    assert.ok(zCloudSub && zCloudSub.playbackMode === 'iframe' && zCloudSub.embedUrl?.includes('zanixcloud.blog'));
    assert.ok(tCloudSub && tCloudSub.available === false && tCloudSub.playbackMode === 'unavailable' && !tCloudSub.streamUrl);

    const dubRes = await zanixResolveEpisodeAll('frieren-live-ep-1', 'dub');
    assert.equal(dubRes.ok, true);
    assert.equal(dubRes.audioType, 'dub');
    const rCloudDub = dubRes.servers.find((s) => s.serverCode === 'r-cloud');
    assert.ok(rCloudDub && rCloudDub.audioType === 'dub');
    assert.notEqual(rCloudDub.streamUrl, rCloudSub.streamUrl, 'SUB and DUB streams must remain distinct');
  });

  it('strips upstream baseUrl from /api/zanix/health and blocks private/metadata IPs on Zanix proxies', async () => {
    const app = express();
    app.use('/api/zanix', zanixRouter);
    const routeServer = http.createServer(app);
    await new Promise<void>((resolve) => routeServer.listen(0, '127.0.0.1', () => resolve()));
    const routePort = (routeServer.address() as AddressInfo).port;
    const routeBase = `http://127.0.0.1:${routePort}`;

    try {
      const healthResp = await fetch(`${routeBase}/api/zanix/health`);
      assert.equal(healthResp.status, 200);
      const healthJson = await healthResp.json();
      assert.equal(healthJson.ok, true);
      assert.equal('baseUrl' in healthJson, false, 'Public health endpoint must not expose upstream baseUrl');

      const blockedUrls = [
        'http://127.0.0.1:3000/api/zanix/health',
        'http://169.254.169.254/latest/meta-data',
        'http://localhost:5060/health',
      ];
      for (const target of blockedUrls) {
        const hlsResp = await fetch(`${routeBase}/api/zanix/proxy/hls?url=${encodeURIComponent(target)}`);
        assert.equal(hlsResp.status, 403, `HLS proxy must block ${target}`);
        const videoResp = await fetch(`${routeBase}/api/zanix/proxy/video?url=${encodeURIComponent(target)}`);
        assert.equal(videoResp.status, 403, `Video proxy must block ${target}`);
        const subResp = await fetch(`${routeBase}/api/zanix/proxy/subtitle?url=${encodeURIComponent(target)}`);
        assert.equal(subResp.status, 403, `Subtitle proxy must block ${target}`);
      }
    } finally {
      await new Promise<void>((resolve) => routeServer.close(() => resolve()));
    }
  });
});

describe('API 5 — AnOvA Movie & TV API Full End-to-End Integration', () => {
  let server: http.Server;
  let baseUrl = '';
  const prevEnv = process.env.MOVIE_API_URL;

  before(async () => {
    server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', service: 'novaverse-movie-api', port: 4300 }));
        return;
      }

      if (pathname === '/api/home') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            movies: [
              {
                id: 'mov-inception',
                title: 'Inception',
                type: 'movie',
                year: 2010,
                rating: 8.8,
                genres: ['Sci-Fi', 'Action'],
                languages: ['English', 'Hindi'],
              },
            ],
            tvSeries: [
              {
                id: 'tv-dark',
                title: 'Dark',
                type: 'series',
                year: 2017,
                rating: 8.7,
                genres: ['Sci-Fi', 'Mystery'],
                languages: ['German', 'English'],
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            results: [
              { id: 'mov-inception', title: 'Inception', type: 'movie', year: 2010, rating: 8.8 },
              { id: 'tv-dark', title: 'Dark', type: 'series', year: 2017, rating: 8.7 },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/details/tv-dark') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'tv-dark',
            title: 'Dark',
            type: 'series',
            year: 2017,
            rating: 8.7,
            seasons: [
              {
                seasonNumber: 1,
                title: 'Season 1',
                year: 2017,
                episodes: [
                  { id: 'dark-s1e1', episodeNumber: 1, title: 'Secrets', duration: '52m' },
                  { id: 'dark-s1e2', episodeNumber: 2, title: 'Lies', duration: '45m' },
                ],
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/hls/movie-master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Hindi",LANGUAGE="hi",DEFAULT=NO',
            '#EXT-X-STREAM-INF:BANDWIDTH=3000000,AUDIO="a"',
            'stream.m3u8',
          ].join('\n')
        );
        return;
      }

      if (pathname === '/api/sources/mov-inception') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sources: [{ url: `${baseUrl}/hls/movie-master.m3u8`, isM3U8: true, quality: '1080p' }],
            subtitles: [{ url: 'https://subs.example.test/inception-en.vtt', lang: 'en', label: 'English' }],
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    process.env.MOVIE_API_URL = baseUrl;
  });

  after(async () => {
    if (prevEnv === undefined) delete process.env.MOVIE_API_URL;
    else process.env.MOVIE_API_URL = prevEnv;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('probes Movie API health as online', async () => {
    const health = await checkMovieApiAdapterHealth();
    assert.equal(health.ok, true);
    assert.equal(health.healthState, 'online');
    assert.equal(health.id, 'movie_api');
  });

  it('strictly separates Movies and TV Series in home and search responses', async () => {
    const home = await movieApiGetHome();
    assert.equal(home.ok, true);
    assert.equal(home.movies.length, 1);
    assert.equal(home.movies[0].mediaType, 'movie');
    assert.equal(home.tvSeries.length, 1);
    assert.equal(home.tvSeries[0].mediaType, 'series');

    const onlyMovies = await movieApiSearch('in', { type: 'movie', page: 1 });
    assert.equal(onlyMovies.ok, true);
    assert.ok(onlyMovies.results.every((r) => r.mediaType === 'movie'));

    const onlySeries = await movieApiSearch('dark', { type: 'series', page: 1 });
    assert.equal(onlySeries.ok, true);
    assert.ok(onlySeries.results.every((r) => r.mediaType === 'series'));
  });

  it('loads TV Series details with Seasons & Episodes and resolves verified HLS streams', async () => {
    const details = await movieApiGetDetails('tv-dark', 'series');
    assert.equal(details.ok, true);
    assert.equal(details.item?.mediaType, 'series');
    assert.equal(details.item?.seasons?.length, 1);
    assert.equal(details.item?.seasons?.[0].episodes.length, 2);

    const stream = await movieApiResolveSources({ id: 'mov-inception', mediaType: 'movie' });
    assert.equal(stream.ok, true);
    assert.equal(stream.playbackMode, 'hls');
    assert.ok(stream.streamUrl?.startsWith('/api/anivault/proxy/hls?'));
    assert.equal(stream.audioTracks?.length, 2);
    assert.equal(stream.subtitles?.length, 1);
  });
});

describe('Content Classification Isolation (Cartoon vs Anime)', () => {
  it('includes required family/cartoon titles (Doraemon, Shin Chan, Pokémon, Digimon, Beyblade, Hamtaro)', () => {
    const requiredFamilyCartoons = [
      'Doraemon',
      'Crayon Shin-chan',
      'Pokémon',
      'Digimon Adventure',
      'Beyblade',
      'Hamtaro',
    ];
    for (const title of requiredFamilyCartoons) {
      const res = classifyCartoonCandidate({ title, expectedType: 'series' });
      assert.equal(
        res.decision,
        'admit_series',
        `Expected family cartoon "${title}" to be admitted (got ${res.decision}: ${res.reason})`
      );
    }
  });

  it('strictly excludes shonen/mainstream anime (Naruto, One Piece, Demon Slayer) from Cartoon', () => {
    const forbiddenAnime = [
      'Naruto',
      'Naruto Shippuden',
      'One Piece',
      'Demon Slayer: Kimetsu no Yaiba',
    ];
    for (const title of forbiddenAnime) {
      const res = classifyCartoonCandidate({ title, expectedType: 'series' });
      assert.equal(
        res.decision,
        'exclude_anime',
        `Expected anime "${title}" to be excluded from Cartoon (got ${res.decision})`
      );
    }
  });
});

describe('All 7 Anime Formats & Proxy Rewriting/Subtitle Verification', () => {
  it('normalizes all 7 anime formats distinctly across backend and frontend', () => {
    const cases: Array<[string, string, string]> = [
      ['TV', 'TV', 'TV Series'],
      ['TV_SHORT', 'TV_SHORT', 'TV Short'],
      ['TV Short', 'TV_SHORT', 'TV Short'],
      ['MOVIE', 'MOVIE', 'Movie'],
      ['Film', 'MOVIE', 'Movie'],
      ['OVA', 'OVA', 'OVA'],
      ['ONA', 'ONA', 'ONA'],
      ['SPECIAL', 'SPECIAL', 'Special'],
      ['TV Special', 'SPECIAL', 'Special'],
      ['MUSIC', 'MUSIC', 'Music'],
      ['Music Video', 'MUSIC', 'Music'],
    ];

    for (const [raw, expectedCanonical, expectedLabel] of cases) {
      assert.equal(backendNormalizeAnimeFormat(raw), expectedCanonical, `Backend format for "${raw}"`);
      assert.equal(frontendNormalizeAnimeFormat(raw), expectedCanonical, `Frontend format for "${raw}"`);
      assert.equal(formatDisplayLabel(raw), expectedLabel, `Display label for "${raw}"`);
    }
  });

  it('prevents cross-format collisions between MOVIE, MUSIC, OVA, and TV', () => {
    assert.equal(
      titlesMatchStrictly('Your Name', 'Your Name', { formatA: 'MOVIE', formatB: 'TV' }),
      false,
      'MOVIE must never match TV'
    );
    assert.equal(
      titlesMatchStrictly('Shelter', 'Shelter', { formatA: 'MUSIC', formatB: 'TV' }),
      false,
      'MUSIC must never match TV'
    );
    assert.equal(
      titlesMatchStrictly('Shelter', 'Shelter', { formatA: 'MUSIC', formatB: 'MUSIC' }),
      true,
      'MUSIC should match MUSIC'
    );
    assert.equal(
      titlesMatchStrictly('Hellsing Ultimate', 'Hellsing Ultimate', { formatA: 'OVA', formatB: 'OVA' }),
      true,
      'OVA should match OVA'
    );
  });

  it('rewrites HLS master/variant manifests including AES-128 EXT-X-KEY, EXT-X-MEDIA audio, and relative segments', () => {
    const manifest = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",URI="audio/ja.m3u8"',
      '#EXT-X-KEY:METHOD=AES-128,URI="../keys/enc.key",IV=0x00000000000000000000000000000001',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:6.0,',
      'seg-001.ts',
    ].join('\n');

    const rewritten = rewriteHlsManifestLines(
      manifest,
      'https://cdn.example.test/hls/1080p/index.m3u8',
      'https://novuscloud.buzz/'
    );

    assert.ok(
      rewritten.includes('URI="/api/zanix/proxy/hls?url=https%3A%2F%2Fcdn.example.test%2Fhls%2F1080p%2Faudio%2Fja.m3u8&ref=https%3A%2F%2Fnovuscloud.buzz%2F"'),
      'Audio EXT-X-MEDIA URI must be rewritten through /api/zanix/proxy/hls with ref'
    );
    assert.ok(
      rewritten.includes('URI="/api/zanix/proxy/hls?url=https%3A%2F%2Fcdn.example.test%2Fhls%2Fkeys%2Fenc.key&ref=https%3A%2F%2Fnovuscloud.buzz%2F"'),
      'AES-128 EXT-X-KEY URI must be rewritten through /api/zanix/proxy/hls with ref'
    );
    assert.ok(
      rewritten.includes('URI="/api/zanix/proxy/hls?url=https%3A%2F%2Fcdn.example.test%2Fhls%2F1080p%2Finit.mp4&ref=https%3A%2F%2Fnovuscloud.buzz%2F"'),
      'EXT-X-MAP URI must be rewritten through /api/zanix/proxy/hls'
    );
    assert.ok(
      rewritten.includes('\n/api/zanix/proxy/hls?url=https%3A%2F%2Fcdn.example.test%2Fhls%2F1080p%2Fseg-001.ts&ref=https%3A%2F%2Fnovuscloud.buzz%2F'),
      'Relative media segment must be rewritten through /api/zanix/proxy/hls'
    );
  });

  it('converts VTT, SRT, and ASS/SSA subtitle payloads cleanly to browser-ready WebVTT', () => {
    const vttIn = '\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello world\n';
    const vttOut = convertSubtitlePayloadToWebVtt(vttIn);
    assert.ok(vttOut.startsWith('WEBVTT'));
    assert.ok(vttOut.includes('Hello world'));

    const srtIn = '1\n00:00:01,250 --> 00:00:04,500\nLine one\n';
    const srtOut = convertSubtitlePayloadToWebVtt(srtIn);
    assert.ok(srtOut.startsWith('WEBVTT'));
    assert.ok(srtOut.includes('00:00:01.250 --> 00:00:04.500'));
    assert.ok(srtOut.includes('Line one'));

    const assIn = [
      '[Script Info]',
      'Title: Sample',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:02.50,0:00:05.75,Default,,0,0,0,,{\\i1}First line\\NSecond line{\\i0}',
    ].join('\n');
    const assOut = convertSubtitlePayloadToWebVtt(assIn);
    assert.ok(assOut.startsWith('WEBVTT'));
    assert.ok(assOut.includes('00:00:02.500 --> 00:00:05.750'));
    assert.ok(assOut.includes('First line\nSecond line'));
    assert.equal(assOut.includes('{\\i1}'), false, 'ASS override tags must be stripped');
  });
});

describe('Phase 3 — Zanix RAW / T-Cloud Recovery', () => {
  let rawServer: http.Server;
  let rawBaseUrl = '';
  const prevEnv = process.env.ZANIX_API_URL;

  before(async () => {
    rawServer = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/api/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            results: [
              {
                id: 'raw-test-anime-1',
                title: 'Naruto Test Raw',
                anilistId: 200020,
                type: 'TV',
                hasSub: true,
                hasDub: true,
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/anime/raw-test-anime-1/episodes') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            episodes: [{ id: 'p3-ep-1', number: 1, title: 'Episode 1' }],
          })
        );
        return;
      }

      if (pathname === '/api/episode/p3-ep-1/servers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            episodeId: 'p3-ep-1',
            sub: [
              {
                serverId: 'p3-ep-1-s1',
                serverCode: 's-1',
                serverName: 'R-Cloud',
                audioType: 'sub',
                language: 'Japanese',
                languageCode: 'ja',
                embedUrl: 'https://rcloud.example.test/embed/sub/1',
              },
              {
                serverId: 'p3-ep-1-s4-sub',
                serverCode: 's-4',
                serverName: 'T-Cloud',
                audioType: 'sub',
                language: 'Japanese',
                languageCode: 'ja',
                embedUrl: 'https://novuscloud.buzz/embed/ani/20/1/sub',
              },
            ],
            dub: [
              {
                serverId: 'p3-ep-1-d1',
                serverCode: 'd-1',
                serverName: 'Z-Cloud',
                audioType: 'dub',
                language: 'English',
                languageCode: 'en',
                embedUrl: 'https://zanixcloud.blog/embed/dub/1',
              },
            ],
            raw: [
              {
                serverId: 'p3-ep-1-s4',
                serverCode: 's-4',
                serverName: 'T-Cloud',
                audioType: 'raw',
                language: 'Japanese',
                languageCode: 'ja',
                languageLabel: 'Japanese (RAW)',
                embedUrl: 'https://novuscloud.buzz/embed/ani/20/1/hsub',
              },
              {
                serverId: 'p3-ep-1-raw-alt',
                serverCode: 'r-alt',
                serverName: 'Alt-Raw-Embed',
                audioType: 'raw',
                embedUrl: 'https://rawmirror.example.test/embed/ep/1',
              },
              {
                serverId: 'p3-ep-1-raw-cf',
                serverCode: 'r-cf',
                serverName: 'CF-Raw',
                audioType: 'raw',
                embedUrl: 'https://cf.example.test/embed/raw/1',
                cloudflareProtected: true,
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/episode/p3-ep-array/servers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            episodeId: 'p3-ep-array',
            servers: [
              {
                serverId: 'arr-sub-1',
                serverCode: 's-1',
                serverName: 'R-Cloud',
                audioType: 'sub',
                embedUrl: 'https://rcloud.example.test/embed/arr-sub',
              },
              {
                serverId: 'arr-raw-1',
                serverCode: 's-4',
                serverName: 'T-Cloud',
                audioType: 'raw',
                embedUrl: 'https://novuscloud.buzz/embed/ani/99/1/hsub',
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/episode/p3-ep-1/resolve') {
        const reqType = (urlObj.searchParams.get('type') || 'sub').toLowerCase();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (reqType === 'raw') {
          res.end(
            JSON.stringify({
              episodeId: 'p3-ep-1',
              audioType: 'raw',
              servers: [
                {
                  serverId: 'p3-ep-1-s4',
                  serverCode: 's-4',
                  serverName: 'T-Cloud',
                  audioType: 'raw',
                  language: 'Japanese',
                  languageCode: 'ja',
                  languageLabel: 'Japanese (RAW)',
                  playbackMode: 'unavailable',
                  streamType: 'unknown',
                  hasDirect: false,
                  embedUrl: 'https://novuscloud.buzz/embed/ani/20/1/hsub',
                  verificationStatus: 'resolver-error',
                  failureReason: 'This operation was aborted',
                },
                {
                  serverId: 'p3-ep-1-raw-alt',
                  serverCode: 'r-alt',
                  serverName: 'Alt-Raw-Embed',
                  audioType: 'raw',
                  playbackMode: 'iframe',
                  streamType: 'iframe',
                  hasDirect: false,
                  embedUrl: 'https://rawmirror.example.test/embed/ep/1',
                  verificationStatus: 'iframe',
                },
                {
                  serverId: 'p3-ep-1-raw-cf',
                  serverCode: 'r-cf',
                  serverName: 'CF-Raw',
                  audioType: 'raw',
                  playbackMode: 'unavailable',
                  streamType: 'none',
                  hasDirect: false,
                  cloudflareProtected: true,
                  embedUrl: 'https://cf.example.test/embed/raw/1',
                  verificationStatus: 'cloudflare-protected-embed',
                  failureReason: 'Cloudflare challenge detected',
                },
              ],
            })
          );
          return;
        }
        if (reqType === 'dub') {
          res.end(
            JSON.stringify({
              episodeId: 'p3-ep-1',
              audioType: 'dub',
              servers: [
                {
                  serverId: 'p3-ep-1-d1',
                  serverCode: 'd-1',
                  serverName: 'Z-Cloud',
                  audioType: 'dub',
                  language: 'English',
                  languageCode: 'en',
                  languageLabel: 'English (DUB)',
                  playbackMode: 'iframe',
                  streamType: 'iframe',
                  embedUrl: 'https://zanixcloud.blog/embed/dub/1',
                  verificationStatus: 'verified',
                },
              ],
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            episodeId: 'p3-ep-1',
            audioType: 'sub',
            servers: [
              {
                serverId: 'p3-ep-1-s1',
                serverCode: 's-1',
                serverName: 'R-Cloud',
                audioType: 'sub',
                language: 'Japanese',
                languageCode: 'ja',
                languageLabel: 'Japanese (SUB)',
                playbackMode: 'direct',
                streamType: 'hls',
                directStreamUrl: 'https://cdn.example.test/p3/sub/master.m3u8',
                embedUrl: 'https://rcloud.example.test/embed/sub/1',
                verificationStatus: 'verified',
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/episode/p3-ep-noraw/resolve') {
        const reqType = (urlObj.searchParams.get('type') || 'sub').toLowerCase();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (reqType === 'raw') {
          res.end(
            JSON.stringify({
              episodeId: 'p3-ep-noraw',
              audioType: 'sub',
              servers: [
                {
                  serverId: 'noraw-s1',
                  serverCode: 's-1',
                  serverName: 'R-Cloud',
                  audioType: 'sub',
                  language: 'Japanese',
                  languageCode: 'ja',
                  playbackMode: 'direct',
                  streamType: 'hls',
                  directStreamUrl: 'https://cdn.example.test/noraw/sub/master.m3u8',
                },
              ],
            })
          );
          return;
        }
        res.end(JSON.stringify({ episodeId: 'p3-ep-noraw', servers: [] }));
        return;
      }

      if (pathname === '/api/episode/p3-ep-timeout/servers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            episodeId: 'p3-ep-timeout',
            sub: [],
            dub: [],
            raw: [
              {
                serverId: 'p3-ep-timeout-s4',
                serverCode: 's-4',
                serverName: 'T-Cloud',
                audioType: 'raw',
                language: 'Japanese',
                languageCode: 'ja',
                languageLabel: 'Japanese (RAW)',
                embedUrl: 'https://novuscloud.buzz/embed/ani/113415/1/hsub',
              },
            ],
          })
        );
        return;
      }

      if (pathname === '/api/episode/p3-ep-timeout/resolve') {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Upstream resolver timeout' }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => rawServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = rawServer.address() as AddressInfo;
    rawBaseUrl = `http://127.0.0.1:${addr.port}`;
    process.env.ZANIX_API_URL = rawBaseUrl;
  });

  after(async () => {
    if (prevEnv === undefined) delete process.env.ZANIX_API_URL;
    else process.env.ZANIX_API_URL = prevEnv;
    await new Promise<void>((resolve) => rawServer.close(() => resolve()));
  });

  it('extracts payload.raw independently from sub/dub, preserves multiple distinct RAW servers, and handles flat servers[] fallback', async () => {
    const srvs = await zanixGetEpisodeServers('p3-ep-1', 1);
    assert.equal(srvs.ok, true);
    assert.equal(srvs.sub.length, 2, 'RAW must not enter SUB');
    assert.equal(srvs.dub.length, 1, 'RAW must not enter DUB');
    assert.equal(srvs.raw.length, 3, 'All 3 distinct RAW servers must be preserved without capping');

    const tCloudRaw = srvs.raw.find((s) => s.serverId === 'p3-ep-1-s4');
    const altRaw = srvs.raw.find((s) => s.serverId === 'p3-ep-1-raw-alt');
    const cfRaw = srvs.raw.find((s) => s.serverId === 'p3-ep-1-raw-cf');

    assert.ok(tCloudRaw);
    assert.equal(tCloudRaw.category, 'raw');
    assert.equal(tCloudRaw.playableDirect, false, 'Iframe-only T-Cloud RAW must not be marked playableDirect');
    assert.equal(tCloudRaw.playbackMode, 'iframe');
    assert.equal(tCloudRaw.language, 'Japanese');
    assert.equal(tCloudRaw.languageCode, 'ja');

    assert.ok(altRaw);
    assert.equal(altRaw.category, 'raw');
    assert.equal(altRaw.playableDirect, false);
    assert.equal(altRaw.playbackMode, 'iframe');
    assert.notEqual(String(altRaw.language || '').toLowerCase(), 'japanese', 'Missing RAW language metadata must never default to Japanese');

    assert.ok(cfRaw);
    assert.equal(cfRaw.cloudflareProtected, true);
    assert.equal(cfRaw.playableDirect, false);
    assert.equal(cfRaw.playbackMode, 'unavailable');

    const arrSrvs = await zanixGetEpisodeServers('p3-ep-array', 1);
    assert.equal(arrSrvs.ok, true);
    assert.equal(arrSrvs.sub.length, 1);
    assert.equal(arrSrvs.raw.length, 1);
    assert.equal(arrSrvs.raw[0].serverId, 'arr-raw-1');
    assert.equal(arrSrvs.raw[0].category, 'raw');
  });

  it('isolates RAW from SUB/DUB/dubGroups and refuses guessing Japanese when metadata is absent', async () => {
    const disc = await discoverZanixServersForEpisode({
      anilistId: 200020,
      title: 'Naruto Test Raw',
      format: 'TV',
      ep: 1,
    });
    assert.equal(disc.connected, true);
    assert.equal(disc.sub.length, 2);
    assert.equal(disc.dub.length, 1);
    assert.equal(disc.raw.length, 3);

    const match = await matchZanixEpisode({
      anilistId: 200020,
      title: 'Naruto Test Raw',
      episode: 1,
    });
    assert.equal(match.matched, true);
    assert.equal(match.hasSub, true);
    assert.equal(match.hasDub, true);
    assert.equal(match.hasRaw, true);
    assert.equal(match.raw.length, 3);

    // Confirm excluding raw before buildDubGroupsFromCategories prevents RAW from leaking into dubGroups
    const categoriesWithoutRaw = {
      sub: disc.sub,
      englishDub: disc.dub,
    };
    const dubGroups = buildDubGroupsFromCategories(categoriesWithoutRaw);
    const dubOnly = dubGroups.filter((g: any) => g.type === 'dub' && g.items.length > 0);
    assert.equal(dubGroups.some((g: any) => g.category === 'raw'), false, 'RAW must never enter dubGroups');
    assert.equal(dubOnly.length, 1);
    assert.equal(dubOnly[0].category, 'englishDub');
  });

  it('resolves iframe-only T-Cloud RAW honestly without fabricating HLS/MP4 URLs and preserves CF unavailable state', async () => {
    const rawAll = await zanixResolveEpisodeAll('p3-ep-1', 'raw');
    assert.equal(rawAll.ok, true);
    assert.equal(rawAll.audioType, 'raw');
    assert.equal(rawAll.servers.length, 3);

    const tCloudRaw = rawAll.servers.find((s) => s.serverCode === 's-4');
    assert.ok(tCloudRaw);
    assert.equal(tCloudRaw.audioType, 'raw');
    assert.equal(tCloudRaw.available, true);
    assert.equal(tCloudRaw.playbackMode, 'iframe');
    assert.equal(tCloudRaw.streamType, 'iframe');
    assert.equal(tCloudRaw.streamUrl, null, 'Must never fabricate direct HLS/MP4 streamUrl for iframe-only RAW');
    assert.equal(tCloudRaw.embedUrl, 'https://novuscloud.buzz/embed/ani/20/1/hsub');
    assert.equal(tCloudRaw.verificationStatus, 'embed-reference');
    assert.equal(tCloudRaw.language, 'Japanese');
    assert.equal(tCloudRaw.languageCode, 'ja');

    const altRaw = rawAll.servers.find((s) => s.serverCode === 'r-alt');
    assert.ok(altRaw);
    assert.equal(altRaw.audioType, 'raw');
    assert.equal(altRaw.playbackMode, 'iframe');
    assert.equal(altRaw.streamUrl, null);
    assert.equal(altRaw.language, 'Unknown', 'Missing RAW language metadata must stay Unknown');
    assert.equal(altRaw.languageCode, '');
    assert.equal(altRaw.languageLabel, 'RAW');

    const cfRaw = rawAll.servers.find((s) => s.serverCode === 'r-cf');
    assert.ok(cfRaw);
    assert.equal(cfRaw.available, false, 'CF-protected RAW server must stay unavailable');
    assert.equal(cfRaw.playbackMode, 'unavailable');
    assert.equal(cfRaw.cloudflareProtected, true);

    const resolvedSrc = await zanixResolveSources({
      episodeId: 'p3-ep-1',
      server: 't-cloud',
      resolver: 't-cloud',
      category: 'raw',
    });
    assert.equal(resolvedSrc.ok, true);
    assert.equal(resolvedSrc.playbackMode, 'iframe');
    assert.equal(resolvedSrc.playableDirect, false);
    assert.equal(resolvedSrc.embedUrl, 'https://novuscloud.buzz/embed/ani/20/1/hsub');
    assert.equal(resolvedSrc.streamUrl, 'https://novuscloud.buzz/embed/ani/20/1/hsub');
    assert.equal(resolvedSrc.detectedLanguage, 'japanese');

    const altSrc = await zanixResolveSources({
      episodeId: 'p3-ep-1',
      server: 'p3-ep-1-raw-alt',
      category: 'raw',
    });
    assert.equal(altSrc.ok, true);
    assert.equal(altSrc.playbackMode, 'iframe');
    assert.equal(altSrc.detectedLanguage, 'unknown', 'Missing RAW language must resolve to unknown, not japanese');

    const cfSrc = await zanixResolveSources({
      episodeId: 'p3-ep-1',
      server: 'p3-ep-1-raw-cf',
      category: 'raw',
    });
    assert.equal(cfSrc.ok, false);
    assert.equal(cfSrc.rawUnavailable, true);
    assert.equal(cfSrc.cloudflareProtected, true);
    assert.equal(cfSrc.playableDirect, false);
  });

  it('strictly refuses silent RAW -> SUB/DUB fallback and keeps RAW/SUB/DUB switching isolated', async () => {
    const noRaw = await zanixResolveSources({
      episodeId: 'p3-ep-noraw',
      server: 't-cloud',
      category: 'raw',
    });
    assert.equal(noRaw.ok, false);
    assert.equal(noRaw.rawUnavailable, true);

    const subSwitch = await zanixResolveEpisodeAll('p3-ep-1', 'sub');
    const dubSwitch = await zanixResolveEpisodeAll('p3-ep-1', 'dub');
    const rawSwitch = await zanixResolveEpisodeAll('p3-ep-1', 'raw');
    assert.equal(subSwitch.audioType, 'sub');
    assert.equal(dubSwitch.audioType, 'dub');
    assert.equal(rawSwitch.audioType, 'raw');
    assert.ok(subSwitch.servers.every((s) => s.audioType === 'sub'));
    assert.ok(dubSwitch.servers.every((s) => s.audioType === 'dub'));
    assert.ok(rawSwitch.servers.every((s) => s.audioType === 'raw'));
    assert.equal(subSwitch.servers[0].streamUrl?.startsWith('/api/zanix/proxy/hls?'), true);
  });

  it('exposes raw/hasRaw on /api/zanix/episode/:id/servers and preserves type=raw on resolve/sources routes', async () => {
    const app = express();
    app.use('/api/zanix', zanixRouter);
    const routeServer = http.createServer(app);
    await new Promise<void>((resolve) => routeServer.listen(0, '127.0.0.1', () => resolve()));
    const routePort = (routeServer.address() as AddressInfo).port;
    const routeBase = `http://127.0.0.1:${routePort}`;

    try {
      const srvResp = await fetch(`${routeBase}/api/zanix/episode/p3-ep-1/servers`);
      assert.equal(srvResp.status, 200);
      const srvJson: any = await srvResp.json();
      assert.equal(srvJson.hasRaw, true);
      assert.equal(srvJson.raw.length, 3);
      assert.equal(srvJson.sub.length, 2);
      assert.equal(srvJson.dub.length, 1);

      const resResp = await fetch(`${routeBase}/api/zanix/episode/p3-ep-1/resolve?type=raw`);
      assert.equal(resResp.status, 200);
      const resJson: any = await resResp.json();
      assert.equal(resJson.audioType, 'raw');
      assert.equal(resJson.servers.length, 3);
      assert.ok(resJson.servers.every((s: any) => s.audioType === 'raw'));

      const srcResp = await fetch(`${routeBase}/api/zanix/sources?episodeId=p3-ep-1&category=raw`);
      assert.equal(srcResp.status, 200);
      const srcJson: any = await srcResp.json();
      assert.equal(srcJson.ok, true);
      assert.equal(srcJson.playbackMode, 'iframe');
      assert.equal(srcJson.playableDirect, false);
      assert.equal(srcJson.embedUrl, 'https://novuscloud.buzz/embed/ani/20/1/hsub');
    } finally {
      await new Promise<void>((resolve) => routeServer.close(() => resolve()));
    }
  });

  it('recovers T-Cloud RAW embed reference honestly when upstream /resolve?type=raw fails/times out', async () => {
    const rawFallback = await zanixResolveEpisodeAll('p3-ep-timeout', 'raw');
    assert.equal(rawFallback.ok, true);
    assert.equal(rawFallback.audioType, 'raw');
    assert.equal(rawFallback.servers.length, 1);
    const item = rawFallback.servers[0];
    assert.equal(item.serverName, 'T-Cloud');
    assert.equal(item.audioType, 'raw');
    assert.equal(item.playbackMode, 'iframe');
    assert.equal(item.streamType, 'iframe');
    assert.equal(item.streamUrl, null, 'Must never fabricate HLS/MP4 URL on timeout recovery');
    assert.equal(item.embedUrl, 'https://novuscloud.buzz/embed/ani/113415/1/hsub');
    assert.equal(item.verificationStatus, 'embed-reference');
    assert.equal(item.language, 'Japanese');
    assert.equal(item.languageCode, 'ja');

    const src = await zanixResolveSources({
      episodeId: 'p3-ep-timeout',
      server: 't-cloud',
      resolver: 't-cloud',
      category: 'raw',
    });
    assert.equal(src.ok, true);
    assert.equal(src.playbackMode, 'iframe');
    assert.equal(src.playableDirect, false);
    assert.equal(src.embedUrl, 'https://novuscloud.buzz/embed/ani/113415/1/hsub');
    assert.equal(src.detectedLanguage, 'japanese');
  });
});

describe('Phase 4 — Episode Switching & Regional Dub Reliability', () => {
  it('merges all regional dubs additively across providers without wiping any category or leaking raw into dubGroups', () => {
    const primary = {
      success: true,
      episode: 3,
      partial: true,
      incompleteProviders: ['anivexa'],
      categories: {
        sub: [{ id: 's1', name: 'HD-1', provider: 'megaplay', category: 'sub', lang: 'japanese', playbackType: 'hls', streamUrl: 'https://cdn.example/ep3/sub.m3u8' }],
        englishDub: [{ id: 'e1', name: 'HD-1', provider: 'megaplay', category: 'englishDub', lang: 'english', playbackType: 'hls', streamUrl: 'https://cdn.example/ep3/en.m3u8' }],
        hindiDub: [{ id: 'h1', name: 'DesiDub', provider: 'desidub', category: 'hindiDub', lang: 'hindi', playbackType: 'iframe', embedUrl: 'https://desi.example/ep3/hi' }],
        raw: [{ id: 'r1', name: 'T-Cloud', provider: 'zanix:t-cloud:raw', category: 'raw', lang: 'japanese', playbackType: 'iframe', embedUrl: 'https://novuscloud.buzz/embed/ani/20/3/hsub' }],
        embed: [],
      },
      episodeDownloads: [{ label: 'Ep 3 Sub', url: 'https://dl.example/ep3-sub.mp4' }],
    };

    const backup = {
      success: true,
      episode: 3,
      partial: false,
      categories: {
        sub: [{ id: 's1', name: 'HD-1', provider: 'megaplay', category: 'sub', lang: 'japanese', playbackType: 'hls', streamUrl: 'https://cdn.example/ep3/sub.m3u8' }],
        bengaliDub: [{ id: 'bn1', name: 'ReNime Multi', provider: 'renime', category: 'bengaliDub', lang: 'bengali', playbackType: 'hls', streamUrl: 'https://renime.example/ep3/multi.m3u8' }],
        tamilDub: [{ id: 'ta1', name: 'ReNime Multi', provider: 'renime', category: 'tamilDub', lang: 'tamil', playbackType: 'hls', streamUrl: 'https://renime.example/ep3/multi.m3u8' }],
        teluguDub: [{ id: 'te1', name: 'ReNime Multi', provider: 'renime', category: 'teluguDub', lang: 'telugu', playbackType: 'hls', streamUrl: 'https://renime.example/ep3/multi.m3u8' }],
        malayalamDub: [{ id: 'ml1', name: 'ReNime Multi', provider: 'renime', category: 'malayalamDub', lang: 'malayalam', playbackType: 'hls', streamUrl: 'https://renime.example/ep3/multi.m3u8' }],
        kannadaDub: [{ id: 'kn1', name: 'ReNime Multi', provider: 'renime', category: 'kannadaDub', lang: 'kannada', playbackType: 'hls', streamUrl: 'https://renime.example/ep3/multi.m3u8' }],
        marathiDub: [{ id: 'mr1', name: 'Dynamic Regional', provider: 'anivexa:custom', category: 'marathiDub', lang: 'marathi', playbackType: 'hls', streamUrl: 'https://anivexa.example/ep3/mr.m3u8' }],
        embed: [],
      },
      episodeDownloads: [{ label: 'Ep 3 Sub', url: 'https://dl.example/ep3-sub.mp4' }, { label: 'Ep 3 Hi', url: 'https://dl.example/ep3-hi.mp4' }],
    };

    const merged: any = animeProvider.mergeServerCategoriesAdditively(primary, backup);

    assert.equal(merged.partial, false, 'Merged payload should clear partial when backup is complete');
    assert.equal(merged.categories.sub.length, 1, 'Exact duplicate SUB must be deduplicated');
    assert.equal(merged.categories.englishDub.length, 1);
    assert.equal(merged.categories.hindiDub.length, 1);
    assert.equal(merged.categories.bengaliDub.length, 1);
    assert.equal(merged.categories.tamilDub.length, 1);
    assert.equal(merged.categories.teluguDub.length, 1);
    assert.equal(merged.categories.malayalamDub.length, 1);
    assert.equal(merged.categories.kannadaDub.length, 1);
    assert.equal(merged.categories.marathiDub.length, 1, 'Dynamic regional category must be preserved');
    assert.equal(merged.categories.raw.length, 1);

    assert.equal(merged.hasHindiDub, true);
    assert.equal(merged.hasBengaliDub, true);
    assert.equal(merged.hasTamilDub, true);
    assert.equal(merged.hasTeluguDub, true);
    assert.equal(merged.hasMalayalamDub, true);
    assert.equal(merged.hasKannadaDub, true);
    assert.equal(merged.hasRaw, true);
    assert.equal(merged.rawCount, 1);
    assert.equal(merged.episodeDownloads.length, 2, 'Downloads must merge additively without duplicates');

    assert.equal(merged.availableDubs.includes('raw'), false, 'RAW must never leak into availableDubs');
    assert.equal(merged.dubGroups.some((g: any) => g.category === 'raw'), false, 'RAW must never leak into dubGroups');
    assert.ok(merged.availableDubs.includes('hindiDub'));
    assert.ok(merged.availableDubs.includes('bengaliDub'));
    assert.ok(merged.availableDubs.includes('marathiDub'));
  });

  it('never deduplicates distinct languages or audio tracks sharing the same URL/provider/name', () => {
    const primary = {
      success: true,
      episode: 1,
      categories: {
        multiAudio: [
          { id: 'm-hi', name: 'ReNime HLS', provider: 'renime', category: 'multiAudio', lang: 'hindi', audioTrack: 0, playbackType: 'hls', streamUrl: 'https://cdn.example/shared.m3u8' },
        ],
      },
    };
    const backup = {
      success: true,
      episode: 1,
      categories: {
        multiAudio: [
          { id: 'm-hi-dup', name: 'ReNime HLS', provider: 'renime', category: 'multiAudio', lang: 'hindi', audioTrack: 0, playbackType: 'hls', streamUrl: 'https://cdn.example/shared.m3u8' },
          { id: 'm-bn', name: 'ReNime HLS', provider: 'renime', category: 'multiAudio', lang: 'bengali', audioTrack: 1, playbackType: 'hls', streamUrl: 'https://cdn.example/shared.m3u8' },
          { id: 'm-ta', name: 'ReNime HLS', provider: 'renime', category: 'multiAudio', lang: 'tamil', audioTrack: 2, playbackType: 'hls', streamUrl: 'https://cdn.example/shared.m3u8' },
        ],
      },
    };
    const merged: any = animeProvider.mergeServerCategoriesAdditively(primary, backup);
    assert.equal(merged.categories.multiAudio.length, 3, 'Hindi, Bengali, and Tamil sharing a URL must all survive while duplicate Hindi is collapsed');
  });

  it('detects dynamic and regional languages accurately without whitelisting', () => {
    assert.equal(animeProvider.getClientLanguageSpec('hi').category, 'hindiDub');
    assert.equal(animeProvider.getClientLanguageSpec('bangla').category, 'bengaliDub');
    assert.equal(animeProvider.getClientLanguageSpec('ta').category, 'tamilDub');
    assert.equal(animeProvider.getClientLanguageSpec('tel').category, 'teluguDub');
    assert.equal(animeProvider.getClientLanguageSpec('mal').category, 'malayalamDub');
    assert.equal(animeProvider.getClientLanguageSpec('kn').category, 'kannadaDub');
    assert.equal(animeProvider.getClientLanguageSpec('eng').category, 'englishDub');

    const dynamic = animeProvider.getClientLanguageSpec('finnish');
    assert.equal(dynamic.category, 'finnishDub');
    assert.equal(dynamic.label, 'Finnish Dub');

    const dubGroups = animeProvider.buildClientDubGroups({
      sub: [{ id: 's1' }],
      hindiDub: [{ id: 'h1' }],
      bengaliDub: [{ id: 'b1' }],
      finnishDub: [{ id: 'f1' }],
      raw: [{ id: 'r1' }],
    });
    assert.equal(dubGroups.some((g: any) => g.category === 'raw'), false);
    assert.ok(dubGroups.some((g: any) => g.category === 'bengaliDub'));
    assert.ok(dubGroups.some((g: any) => g.category === 'finnishDub'));
  });

  it('verifies Watch.tsx preserves sticky regional dub and audio mode across auto-fallback and guards stale episode renders', () => {
    const watchSrc = fs.readFileSync('src/pages/Watch.tsx', 'utf8');
    assert.ok(
      watchSrc.includes('if (!switchOpts?.isAutoFallback) {\n      preferredServerCategoryRef.current = resolvedCategory;'),
      'handleSwitchAniVaultServer must not overwrite preferredServerCategoryRef during automatic fallback'
    );
    assert.ok(
      watchSrc.includes('if (!switchOpts?.isAutoFallback && targetType !== audio) {'),
      'handleSwitchAniVaultServer must not flip audio mode during automatic fallback'
    );
    assert.ok(
      watchSrc.includes('sdkSourcesReqSeqRef') && watchSrc.includes('sdkStreamReqSeqRef'),
      'SDK source/stream fetches must be guarded by monotonic request sequence refs'
    );
    assert.ok(
      watchSrc.includes('const currentEpAv ='),
      'Server list rendering must guard against stale previous-episode aniVaultServers'
    );
    assert.ok(
      watchSrc.includes('{ signal: ctrl.signal }'),
      'Backup fetchEpisodeServers must receive AbortSignal for rapid episode switches'
    );
    assert.ok(
      watchSrc.includes("k !== 'sub' && k !== 'raw' && k !== 'embed' && k !== 'hls'"),
      'Dub-only category lists and fallbacks must exclude raw'
    );
  });
});

describe('Phase 5 — Multi-Season ReNime, Honest Language Normalization, Anivexa Safety & Watch Dub Persistence', () => {
  it('maps generic dub tokens to unknownAudio rather than English across backend and frontend', () => {
    for (const token of ['dub', 'isDub', '(dub)', '']) {
      assert.equal(getSpecForToken(token), null, `getSpecForToken("${token}") must return null so fallback signal inspection continues`);
      assert.equal(getSpecForLangOrCategory(token).category, 'unknownAudio', `Backend getSpecForLangOrCategory("${token}") must map to unknownAudio`);
      const feSpec = animeProvider.getClientLanguageSpec(token);
      assert.equal(feSpec.category, 'unknownAudio', `Frontend token "${token}" must map to unknownAudio`);
      assert.equal(feSpec.lang, 'unknown');
    }

    const beSignal = detectLanguageFromSignals({ type: 'dub', isDub: true, name: 'Beta (dub)' });
    assert.equal(beSignal.category, 'unknownAudio');
    assert.equal(beSignal.lang, 'unknown');

    for (const engToken of ['english', 'eng', 'en-US', 'en']) {
      assert.equal(getSpecForLangOrCategory(engToken).category, 'englishDub');
      assert.equal(animeProvider.getClientLanguageSpec(engToken).category, 'englishDub');
    }

    assert.equal(sanitizeServerLabel('Beta (Unknown)'), 'Beta');
    assert.equal(sanitizeServerLabel('Beta ()'), 'Beta');
    assert.equal(sanitizeServerLabel('Beta (Unknown) 2'), 'Beta 2');
    assert.equal(sanitizeAnivexaServerLabel('Beta (Unknown)', 'reanime', 'unknown'), 'Beta');
    assert.equal(sanitizeAnivexaServerLabel('Beta ()', 'animesalt', 'Unknown Audio'), 'Beta');

    const extracted: any = animeProvider.extractNormalizedServers(
      {
        sub: [
          { id: 's-hls', name: 'HD-1', playbackType: 'hls', streamUrl: 'https://cdn.example/sub.m3u8' },
          { id: 's-mp4', name: 'Direct MP4', playbackType: 'mp4', streamUrl: 'https://cdn.example/sub.mp4' },
          { id: 's-raw', name: 'Raw Leak', category: 'raw', playbackType: 'hls', streamUrl: 'https://cdn.example/raw.m3u8' },
        ],
        embed: [
          { id: 'd-gen', name: 'Generic Server', type: 'dub', playbackType: 'iframe', embedUrl: 'https://embed.example/ep1' },
        ],
      },
      { type: 'sub' }
    );
    assert.equal(extracted.hls.length, 1, 'hls bucket must exclude mp4, iframe, and raw servers');
    assert.equal(extracted.hls[0].id, 's-hls');
    assert.equal(extracted.englishDub.length, 0, 'Generic dub without English signal must never populate englishDub');
    assert.equal(extracted.unknownAudio.length, 1, 'Generic dub must route to unknownAudio');
  });

  it('discovers multi-season ReNime episodes (absolute + contiguous relative), caches season map only when error-free, and skips (Unknown)', async () => {
    const origFetch = globalThis.fetch;
    let epRequests = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ success: true, status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/providers')) {
        return new Response(JSON.stringify({ success: true, providers: ['animesalt'] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/search')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { items: [{ id: 'frieren-salt-id', title: "Frieren: Beyond Journey's End", anilistId: 154587 }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/info/')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 'frieren-salt-id', title: "Frieren: Beyond Journey's End", totalSeasons: 2, seasons: [1, 2] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/episodes/')) {
        epRequests++;
        const u = new URL(url);
        const parts = u.pathname.split('/').filter(Boolean); // ['api', 'episodes', id, season]
        const showId = decodeURIComponent(parts[2] || '');
        const season = Number(parts[3] || 1);
        if (showId === 'frieren-salt-id') {
          if (season === 1) {
            return new Response(
              JSON.stringify({
                success: true,
                data: {
                  episodes: Array.from({ length: 12 }, (_, idx) => ({ id: `fr-s1-${idx + 1}`, episode: idx + 1, title: `Ep ${idx + 1}` })),
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (season === 2) {
            // Contiguous relative per-season numbering (S2 ep 1..12 corresponds to absolute ep 13..24)
            return new Response(
              JSON.stringify({
                success: true,
                data: {
                  episodes: Array.from({ length: 12 }, (_, idx) => ({ id: `fr-s2-${idx + 1}`, episode: idx + 1, title: `Ep ${idx + 1}` })),
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ success: true, data: { episodes: [] } }), { status: 200 });
        }
      }
      if (url.includes('/api/embed/')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              servers: [
                {
                  name: 'Beta (Unknown)',
                  playbackType: 'hls',
                  url: 'https://cdn.example/frieren-s2-ep2.m3u8',
                  audioTracks: [{ audioLanguage: 'hi', audioLabel: 'Hindi' }],
                },
                {
                  name: 'Raw Stream',
                  playbackType: 'hls',
                  url: 'https://cdn.example/frieren-unk.m3u8',
                  audioLanguage: 'unknown',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    globalThis.fetch = mockFetch;
    try {
      // Case A: request ep=14 starting at season=1 -> resolves S2 ep 2 via contiguous relative numbering, no "(Unknown)" in names
      const resA = await getRenimeEpisodeSources({
        anilistId: 154587,
        title: "Frieren: Beyond Journey's End",
        ep: 14,
        season: 1,
        isMovie: false,
      });
      assert.equal(resA.connected, true);
      assert.ok(resA.items.some((s) => s.category === 'hindiDub'), 'Contiguous S2 relative ep must preserve Hindi dub');
      assert.ok(resA.items.every((s) => !/\(Unknown\)|\(\s*\)/i.test(s.name)), 'Server names must never contain (Unknown) or empty ()');

      const callsAfterFirst = epRequests;
      // Case B: request ep=15 of same show -> uses verified 600s season map without re-probing S1/S2 episodes
      const resB = await getRenimeEpisodeSources({
        anilistId: 154587,
        title: "Frieren: Beyond Journey's End",
        ep: 15,
        season: 1,
        isMovie: false,
      });
      assert.equal(resB.connected, true);
      assert.ok(resB.items.length > 0);
      assert.equal(epRequests, callsAfterFirst, 'Verified 600s season map must satisfy subsequent episodes without extra season probes');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('guards late Anivexa unpack mutations after timeout, prevents partial caching, and honors generic dub resolution', async () => {
    const origFetch = globalThis.fetch;
    let watchCalls = 0;

    globalThis.fetch = (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/episodes/reanime/animesalt/')) {
        return new Response(
          JSON.stringify({
            mappings: { id: 99911, title: 'Test Multi Season Partial Anime', format: 'TV' },
            providers: [
              {
                provider: 'reanime',
                episodes: {
                  sub: [{ number: 1, id: '/watch/reanime/al-99911-sub-1' }],
                  dub: [{ number: 1, id: '/watch/reanime/al-99911-dub-1' }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/episodes/')) {
        return new Response(JSON.stringify({ error: 'batch timeout' }), { status: 504 });
      }
      if (url.includes('/stream/')) {
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nseg.m3u8', { status: 200 });
      }
      if (url.includes('/watch/')) {
        watchCalls++;
        return new Response(JSON.stringify({ error: 'gateway timeout' }), { status: 504 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const partialRes = await discoverAnivexaServers({
        anilistId: 99911,
        title: 'Test Multi Season Partial Anime',
        format: 'TV',
        ep: 1,
      });
      assert.equal(partialRes.partial, true, 'Transient batch/watch error must mark discovery partial=true');
      assert.ok(partialRes.diagnostics, 'Diagnostics summary must be included');
      assert.ok(Array.isArray(partialRes.diagnostics?.failedBatches));
      assert.ok(partialRes.diagnostics!.failedBatches.length > 0, 'Failed batch must be recorded in diagnostics');

      // Because partial=true, repeating immediately must NOT return cached partial discovery for 240s
      const firstWatchCalls = watchCalls;
      await discoverAnivexaServers({
        anilistId: 99911,
        title: 'Test Multi Season Partial Anime',
        format: 'TV',
        ep: 1,
      });
      assert.ok(watchCalls > firstWatchCalls, 'Partial Anivexa discovery must never be cached for 240s');
    } finally {
      globalThis.fetch = origFetch;
    }

    // Verify resolveAnivexaServer allows non-Japanese generic dub streams without forcing English coercion
    globalThis.fetch = (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/episodes/')) {
        return new Response(
          JSON.stringify({
            mappings: { id: 99912, title: 'Test Multi Anime', format: 'TV' },
            providers: [
              {
                provider: 'animegg',
                episodes: {
                  dub: [{ number: 5, id: '/watch/animegg/sh-1-ep-5' }],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/watch/')) {
        return new Response(
          JSON.stringify({
            title: 'Test Multi Anime',
            episode: 5,
            streams: [{ url: 'https://cdn.example/hi-dub.m3u8', type: 'hls', language: 'hindi' }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    try {
      const resolvedGeneric = await resolveAnivexaServer({
        provider: 'anivexa:animegg:dub:5',
        anilistId: 99912,
        title: 'Test Multi Anime',
        format: 'TV',
        ep: 5,
        type: 'dub',
      });
      assert.ok(resolvedGeneric && !('unavailable' in resolvedGeneric), 'Generic anivexa dub provider without language suffix must resolve generic/unknown dub streams');
      assert.equal((resolvedGeneric as any).detectedLanguage, 'hindi');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('blocks SSRF targets in probeM3u8AudioTracksSafely and verifies Phase 5 Watch.tsx dub persistence & error guards', async () => {
    const watchSrc = fs.readFileSync('src/pages/Watch.tsx', 'utf8');
    assert.ok(watchSrc.includes('anova_preferred_audio_category'), 'Watch.tsx must persist preferred audio category in localStorage');
    assert.ok(watchSrc.includes('backupResolved'), 'Watch.tsx must track backupResolved episode readiness before triggering unavailable toast or fallback');
    assert.ok(watchSrc.includes('partialRetryDoneKeyRef'), 'Watch.tsx must perform bounded single background retry when partial results omit preferred dub');
    assert.ok(
      watchSrc.includes('if (!switchOpts?.isAutoFallback) {\n      preferredServerCategoryRef.current = resolvedCategory;\n      preferredServerNameRef.current = srvItem.name;\n      pendingAniVaultAutoEpRef.current = null;'),
      'Auto-fallback must never clear pendingAniVaultAutoEpRef or overwrite preferredServerNameRef'
    );

    await Promise.all([
      probeM3u8AudioTracksSafely('http://127.0.0.1:8080/internal.m3u8').then((r) => {
        assert.equal(r.ok, false);
        assert.equal(r.blocked, true, 'Loopback URL must be blocked by SSRF guard');
      }),
      probeM3u8AudioTracksSafely('http://169.254.169.254/latest/meta-data').then((r) => {
        assert.equal(r.ok, false);
        assert.equal(r.blocked, true, 'Cloud metadata IP must be blocked by SSRF guard');
      }),
    ]);
  });

  it('probes non-contiguous explicit ReNime seasons (e.g. [1, 20]), classifies /sub and /dub embeds honestly, and keeps all dubs + embeds visible in Watch.tsx', async () => {
    const origFetch = globalThis.fetch;
    const probedSeasons: number[] = [];

    globalThis.fetch = (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ success: true, status: 'ok' }), { status: 200 });
      }
      if (url.includes('/api/providers')) {
        return new Response(JSON.stringify({ success: true, providers: ['watchanimeworld'] }), { status: 200 });
      }
      if (url.includes('/api/search')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { items: [{ id: 'one-piece-waw-id', title: 'One Piece NonContigTest', anilistId: 99921 }] },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/info/')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 'one-piece-waw-id', title: 'One Piece NonContigTest', seasons: [1, 20] },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/episodes/')) {
        const u = new URL(url);
        const parts = u.pathname.split('/').filter(Boolean);
        const sNum = Number(parts[3] || 1);
        probedSeasons.push(sNum);
        if (sNum === 1) {
          return new Response(
            JSON.stringify({
              success: true,
              data: { episodes: [{ id: 'op-s1-1', episode: 1, title: 'Ep 1' }] },
            }),
            { status: 200 }
          );
        }
        if (sNum === 20) {
          return new Response(
            JSON.stringify({
              success: true,
              data: { episodes: [{ id: 'op-s20-895', episode: 895, title: 'Ep 895' }] },
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ success: true, data: { episodes: [] } }), { status: 200 });
      }
      if (url.includes('/api/embed/')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              servers: [
                { name: 'MegaPlay', playbackType: 'iframe', url: 'https://megaplay.buzz/stream/s-2/99921/sub' },
                { name: 'MegaPlay', playbackType: 'iframe', url: 'https://megaplay.buzz/stream/s-2/99921/dub' },
                { name: 'Moly', playbackType: 'iframe', url: 'https://vidmoly.net/embed-test999.html' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const res = await getRenimeEpisodeSources({
        anilistId: 99921,
        title: 'One Piece NonContigTest',
        ep: 895,
        season: 1,
        isMovie: false,
      });
      assert.equal(res.connected, true);
      assert.ok(probedSeasons.includes(20), 'Explicit season 20 must be probed even when seasons 2..19 are absent');
      const subEmbed = res.items.find((s) => s.embedUrl?.endsWith('/sub'));
      const dubEmbed = res.items.find((s) => s.embedUrl?.endsWith('/dub'));
      const genericEmbed = res.items.find((s) => s.name.startsWith('Moly'));
      assert.equal(subEmbed?.type, 'sub');
      assert.equal(subEmbed?.lang, 'japanese');
      assert.equal(dubEmbed?.type, 'dub');
      assert.equal(dubEmbed?.lang, 'unknown', 'Trailing /dub URL must stay honest unknown audio, not English');
      assert.equal(genericEmbed?.category, 'embed');
      assert.equal(genericEmbed?.lang, '');
    } finally {
      globalThis.fetch = origFetch;
    }

    const watchSrc = fs.readFileSync('src/pages/Watch.tsx', 'utf8');
    assert.ok(
      watchSrc.includes("(!s.type && (!s.lang || s.lang === 'unknown'))"),
      'Watch.tsx must keep untyped generic embeds visible in dub mode alongside dub servers'
    );
    assert.ok(
      watchSrc.includes("setSelectedDubFilter('all');") && !watchSrc.includes("setSelectedDubFilter(dKey);"),
      'Watch.tsx must default selectedDubFilter to all so all dubs and embeds render together on every episode'
    );
  });
});




