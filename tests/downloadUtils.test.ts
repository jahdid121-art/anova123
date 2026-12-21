import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDownloadUrl,
  classifyDownloadTrack,
  collectAndClassifyEpisodeDownloads,
  formatFileSize,
  parseEpisodeNumberFromId,
  extractSeasonBadgeText,
  DOWNLOAD_NOT_AVAILABLE_LABEL,
  EMPTY_DOWNLOADS_MESSAGE,
} from '../src/lib/downloadUtils.ts';
import {
  buildAnimeDownloadRoute,
  buildAnimeWatchRoute,
} from '../src/lib/animeNavigation.ts';

test('classifyDownloadUrl accepts genuine MP4/verified attachments and rejects external websites, placeholders, and streaming URLs', () => {
  assert.equal(
    classifyDownloadUrl('https://cdn.example.com/videos/frieren-ep-1-1080p.mp4'),
    'direct_file'
  );
  assert.equal(
    classifyDownloadUrl('https://rx.animeheaven.me/video.mp4?abc&d', {
      verified: true,
      isAttachment: true,
      contentType: 'video/mp4',
    }),
    'direct_file'
  );
  // &bot placeholder clip (gif.mp4) must be rejected
  assert.equal(
    classifyDownloadUrl('https://rx.animeheaven.me/video.mp4?abc&bot'),
    'streaming_only'
  );
  assert.equal(
    classifyDownloadUrl('https://cdn.example.com/gif.mp4'),
    'streaming_only'
  );
  // External download landing pages (ZokoAnime, Gofile, etc.) must NEVER be treated as downloadable files
  assert.equal(
    classifyDownloadUrl('https://zokoanime.video/download/mal/40716/1/sub'),
    'streaming_only'
  );
  assert.equal(
    classifyDownloadUrl('https://gofile.io/d/abc123'),
    'streaming_only'
  );
  // AnimeGG referer-locked cache URL fails refererless direct downloads
  assert.equal(
    classifyDownloadUrl('https://vidcache.net:8161/stream/video.mp4'),
    'streaming_only'
  );
  // HLS / DASH / embed / proxy URLs must be rejected
  assert.equal(
    classifyDownloadUrl('https://fetch1.nexabloom.top/anime/abc/master.m3u8'),
    'streaming_only'
  );
  assert.equal(
    classifyDownloadUrl('https://cdn.example.com/manifest.mpd'),
    'streaming_only'
  );
  assert.equal(
    classifyDownloadUrl('https://megaplay.buzz/embed/12345'),
    'streaming_only'
  );
  assert.equal(
    classifyDownloadUrl('/api/anivault/proxy/hls?url=https://foo/bar.m3u8'),
    'unavailable'
  );
  assert.equal(
    classifyDownloadUrl('javascript:alert(1)'),
    'unavailable'
  );
});

test('classifyDownloadTrack separates SUB, HSUB, DUB accurately', () => {
  assert.equal(
    classifyDownloadTrack({
      url: 'https://rx.animeheaven.me/video.mp4?a&d',
      type: 'sub',
      lang: 'japanese',
      serverName: 'AnimeHeaven Direct MP4',
    }),
    'SUB'
  );

  assert.equal(
    classifyDownloadTrack({
      url: 'https://cdn.example.com/ep1-dub.mp4',
      type: 'dub',
      lang: 'english',
      serverName: 'Dub Direct',
    }),
    'DUB'
  );

  assert.equal(
    classifyDownloadTrack({
      url: 'https://cdn.example.com/ep1-hardsub.mp4',
      subType: 'hardsub',
      label: 'HSUB 1080p',
    }),
    'HSUB'
  );
});

test('collectAndClassifyEpisodeDownloads accepts verified API downloads, excludes external pages, and marks missing tracks unavailable', () => {
  const result = collectAndClassifyEpisodeDownloads({
    verifiedDownloadsPayload: {
      filteredOutCount: 2,
      tracks: {
        SUB: [
          {
            id: 'sub-1',
            serverName: 'AnimeHeaven Direct MP4',
            sourceApi: 'API 2 (Anivexa)',
            url: 'https://rx.animeheaven.me/video.mp4?token123&d',
            filename: '[SubsPlease] Sousou no Frieren S1 - 01 (1080p) [F02B9CEE].mkv.mp4',
            quality: '1080p',
            sizeBytes: 202051404,
            contentType: 'video/mp4',
            track: 'SUB',
            lang: 'japanese',
            isAttachment: true,
            supportsCorsProgress: false,
          },
        ],
        HSUB: [],
        DUB: [],
      },
    },
    resolvedDownloads: [
      {
        label: 'External Zoko',
        url: 'https://zokoanime.video/download/mal/52991/1/sub',
        type: 'sub',
      },
      {
        label: 'HLS Stream',
        url: 'https://hls.example.com/master.m3u8',
        type: 'dub',
      },
    ],
  });

  assert.equal(result.filteredStreamingCount, 4);
  assert.equal(result.byTrack.SUB.length, 1);
  assert.equal(result.byTrack.SUB[0].indexLabel, '01');
  assert.equal(result.byTrack.SUB[0].kind, 'direct_file');
  assert.equal(result.byTrack.SUB[0].fileSizeText, '192.7 MB');
  assert.equal(result.byTrack.SUB[0].quality, '1080p');
  assert.equal(result.byTrack.SUB[0].isAttachment, true);
  assert.equal(result.byTrack.HSUB.length, 0);
  assert.equal(result.byTrack.DUB.length, 0);

  const empty = collectAndClassifyEpisodeDownloads({
    resolvedDownloads: [
      { url: 'https://hls.example.com/master.m3u8', type: 'sub' },
      { url: 'https://zokoanime.video/download/mal/52991/1/dub', type: 'dub' },
      { url: 'https://megaplay.buzz/embed/999', type: 'dub' },
    ],
  });
  assert.equal(empty.allLinks.length, 0);
  assert.equal(empty.filteredStreamingCount, 3);
  assert.equal(DOWNLOAD_NOT_AVAILABLE_LABEL, 'DOWNLOAD NOT AVAILABLE');
  assert.ok(EMPTY_DOWNLOADS_MESSAGE.includes('DOWNLOAD NOT AVAILABLE'));
  assert.equal(formatFileSize(202051404), '192.7 MB');
});

test('buildAnimeDownloadRoute and buildAnimeWatchRoute preserve Movie vs TV identity and exact episode', () => {
  const movieRoute = buildAnimeDownloadRoute(
    {
      id: '2236',
      anilistId: 2236,
      malId: 2236,
      title: 'The Girl Who Leapt Through Time',
      format: 'Movie',
      type: 'Movie',
    },
    {
      episodeId: 'movie',
      ep: 1,
      audio: 'sub',
    }
  );

  assert.ok(movieRoute.to.startsWith('/download/2236/movie?'));
  assert.ok(movieRoute.to.includes('type=Movie'));
  assert.equal(movieRoute.to.includes('ep='), false);
  assert.equal(parseEpisodeNumberFromId('movie', null, true), 1);
  assert.equal(extractSeasonBadgeText({ title: 'The Girl Who Leapt Through Time', format: 'Movie' }), null);

  const tvRoute = buildAnimeDownloadRoute(
    {
      id: '154587',
      anilistId: 154587,
      malId: 52991,
      title: 'Frieren: Beyond Journey’s End Season 2',
      format: 'TV',
    },
    {
      episodeId: '154587-ep-5',
      ep: 5,
      audio: 'dub',
      lang: 'english',
    }
  );

  assert.ok(tvRoute.to.startsWith('/download/154587/154587-ep-5?'));
  assert.ok(tvRoute.to.includes('ep=5'));
  assert.ok(tvRoute.to.includes('audio=dub'));
  assert.equal(parseEpisodeNumberFromId('154587-ep-5', null, false), 5);
  assert.equal(extractSeasonBadgeText({ title: 'Frieren: Beyond Journey’s End Season 2', format: 'TV' }), 'Season 2');

  const backRoute = buildAnimeWatchRoute(tvRoute.state.anime, {
    id: '154587',
    ep: 5,
    audio: 'dub',
    lang: 'english',
  });
  assert.ok(backRoute.to.startsWith('/watch/154587?'));
  assert.ok(backRoute.to.includes('ep=5'));
  assert.ok(backRoute.to.includes('audio=dub'));
});

test('collectAndClassifyEpisodeDownloads preserves stream_endpoint and directBrowserAllowed metadata', () => {
  const result = collectAndClassifyEpisodeDownloads({
    verifiedDownloadsPayload: {
      tracks: {
        SUB: [
          {
            id: 'sub-1',
            serverName: 'AnimeHeaven',
            sourceApi: 'API 2 (Anivexa / AnimeHeaven)',
            url: 'https://cc.animeheaven.me/video.mp4?6e2d92658035d668d20a7f158a034ae8&d',
            filename: '[AH2] The Ramparts of Ice S2 - 01 (1080p)v0.mkv.mp4',
            quality: '1080p',
            sizeBytes: 123184537,
            contentType: 'video/mp4',
            track: 'SUB',
            lang: 'japanese',
            isAttachment: true,
            supportsCorsProgress: false,
            directBrowserAllowed: false,
            downloadMethod: 'stream_endpoint',
            streamEndpointUrl: '/api/anivault/download-file?token=abc.sig',
            verifiedAt: Date.now(),
          },
        ],
        HSUB: [],
        DUB: [],
      },
    },
  });

  assert.equal(result.byTrack.SUB.length, 1);
  const item = result.byTrack.SUB[0];
  assert.equal(item.fileSizeText, '117.5 MB');
  assert.equal(item.directBrowserAllowed, false);
  assert.equal(item.downloadMethod, 'stream_endpoint');
  assert.equal(item.streamEndpointUrl, '/api/anivault/download-file?token=abc.sig');
});

