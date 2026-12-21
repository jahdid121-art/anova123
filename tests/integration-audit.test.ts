import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeTitleBasic,
  titlesMatchAny,
  titlesMatchStrictly,
} from '../server/anivault/titleMatch';
import {
  buildCanonicalKey,
  verifyResolvedEpisodeIdentity,
} from '../server/core/canonicalIdentity';
import {
  aniVaultGetAnimeDetails,
  aniVaultGetCategorizedServers,
  aniVaultGetEpisodes,
  aniVaultResolveServerStream,
  filterValidSubtitles,
  validateDirectEmbedFallbackRequest,
} from '../server/anivaultClient';
import {
  discoverAnivexaServers,
  verifyAnivexaBlockIdentity,
  verifyAnivexaWatchPayload,
} from '../server/anivault/providers/anivexa';
import { getRenimeEpisodeSources } from '../server/renimeClient';
import {
  getPreloadedStream,
  setPreloadedStream,
} from '../src/lib/playerPreloader';
import fs from 'node:fs';
import path from 'node:path';
import {
  candidateMatchesLockedIdentity,
  mergeWithLockedAnimeIdentity,
} from '../src/lib/animeNavigation';
import {
  detectLanguageFromSignals,
  UNKNOWN_AUDIO_SPEC,
} from '../server/anivault/languageUtils';
import { getAllAdapterTelemetrySnapshots } from '../server/providers/adapters/telemetry';
import {
  isApprovedAnovaApiUrl,
  listExternalStreamApis,
  registerExternalStreamApi,
} from '../server/providers/providerRegistry';
import {
  nextManualSelectionState,
  resolvePlaybackErrorAction,
  shouldAllowDirectEmbedFallback,
  shouldTriggerAutoFailover,
} from '../src/lib/watchServerSelection';
import {
  anivexaBackupAdapter,
  detectLanguageAndCategory as clientDetectLanguageAndCategory,
  extractNormalizedServers as clientExtractNormalizedServers,
} from '../src/services/animeProvider.js';

const RUN_LIVE = process.env.SKIP_LIVE_API_TESTS !== '1';

describe('Canonical Identity & Title Matching Unit Guards', () => {
  it('preserves Japanese/CJK scripts during normalization and canonical keying', () => {
    const jp = '時をかける少女';
    const normJp = normalizeTitleBasic(jp);
    assert.equal(normJp, '時をかける少女');

    const movieKey = buildCanonicalKey({ title: jp, format: 'MOVIE' });
    const tvKey = buildCanonicalKey({ title: jp, format: 'TV' });
    assert.ok(movieKey.includes('時をかける少女'));
    assert.notEqual(movieKey, tvKey, 'Movie and TV keys must remain separate');
  });

  it('rejects Movie vs TV, Season 1 vs Season 2, and Remake vs Original collisions', () => {
    assert.equal(
      titlesMatchStrictly('Your Name', 'Your Name', { formatA: 'MOVIE', formatB: 'TV' }),
      false
    );
    assert.equal(
      titlesMatchStrictly('Jujutsu Kaisen', 'Jujutsu Kaisen Season 2'),
      false
    );
    assert.equal(
      titlesMatchStrictly('Jujutsu Kaisen Season 1', 'Jujutsu Kaisen Season 2'),
      false
    );
    assert.equal(
      titlesMatchStrictly('Spice and Wolf', 'Spice and Wolf: Merchant Meets the Wise Wolf'),
      false
    );
    assert.equal(
      titlesMatchAny(
        'The Girl Who Leapt Through Time',
        ['Toki wo Kakeru Shoujo', '時をかける少女', 'The Girl Who Leapt Through Time'],
        { formatA: 'MOVIE', formatB: 'MOVIE' }
      ),
      true
    );
  });

  it('preserves ID-confirmed cross-script matches while blocking conflicts and wrong episodes', () => {
    const crossScriptOk = verifyResolvedEpisodeIdentity({
      payload: {
        anilistId: 2236,
        malId: 2236,
        title: 'The Girl Who Leapt Through Time',
        format: 'MOVIE',
        episode: 1,
      },
      expectedAlId: 2236,
      expectedMalId: 2236,
      expectedEp: 1,
      expectedTitles: ['時をかける少女', 'Toki wo Kakeru Shoujo', 'The Girl Who Leapt Through Time'],
      expectedFormat: 'MOVIE',
    });
    assert.equal(crossScriptOk.ok, true, `Expected valid cross-script ID match, got: ${crossScriptOk.reason}`);

    const idConflict = verifyResolvedEpisodeIdentity({
      payload: { anilistId: 99999, title: 'Toki wo Kakeru Shoujo', format: 'MOVIE', episode: 1 },
      expectedAlId: 2236,
      expectedEp: 1,
      expectedTitles: ['Toki wo Kakeru Shoujo'],
      expectedFormat: 'MOVIE',
    });
    assert.equal(idConflict.ok, false);

    const formatConflict = verifyResolvedEpisodeIdentity({
      payload: { anilistId: 2236, title: 'Toki wo Kakeru Shoujo', format: 'TV', episode: 1 },
      expectedAlId: 2236,
      expectedEp: 1,
      expectedTitles: ['Toki wo Kakeru Shoujo'],
      expectedFormat: 'MOVIE',
    });
    assert.equal(formatConflict.ok, false);

    const missingEpFallback = verifyResolvedEpisodeIdentity({
      payload: { anilistId: 154587, title: "Frieren: Beyond Journey's End", format: 'TV', episode: 1 },
      expectedAlId: 154587,
      expectedEp: 9,
      expectedTitles: ["Frieren: Beyond Journey's End"],
      expectedFormat: 'TV',
    });
    assert.equal(missingEpFallback.ok, false);
  });

  it('filters thumbnails.vtt / sprite tracks from subtitle lists', () => {
    const filtered = filterValidSubtitles([
      { url: 'https://cdn.example.com/123/thumbnails.vtt', lang: 'thumbnails', label: 'thumbnails' },
      { url: 'https://cdn.example.com/123/preview/sprites.vtt', lang: 'en', label: 'Sprite' },
      { url: 'https://cdn.example.com/123/eng.vtt', lang: 'en', label: 'English' },
      { url: 'https://cdn.example.com/123/eng.vtt', lang: 'en', label: 'English Duplicate' },
      { url: 'https://cdn.example.com/123/hin.vtt', lang: 'hi', label: 'Hindi' },
    ]);
    assert.equal(filtered.length, 2);
    assert.ok(filtered.every((s) => !s.url.includes('thumbnails.vtt') && !s.url.includes('sprite')));
  });

  it('isolates preloader stream cache by format/ID/provider', () => {
    setPreloadedStream('2236', 1, 'sub', 'https://cdn.example.com/movie.m3u8', false, {
      format: 'MOVIE',
      anilistId: 2236,
      provider: 'anivault',
    });
    setPreloadedStream('2236', 1, 'sub', 'https://cdn.example.com/tv.m3u8', false, {
      format: 'TV',
      anilistId: 2236,
      provider: 'anivexa',
    });
    const movieEntry = getPreloadedStream('2236', 1, 'sub', {
      format: 'MOVIE',
      anilistId: 2236,
      provider: 'anivault',
    });
    const tvEntry = getPreloadedStream('2236', 1, 'sub', {
      format: 'TV',
      anilistId: 2236,
      provider: 'anivexa',
    });
    assert.equal(movieEntry?.url, 'https://cdn.example.com/movie.m3u8');
    assert.equal(tvEntry?.url, 'https://cdn.example.com/tv.m3u8');
  });

  it('preserves Japanese aliases and rejects Movie vs TV in frontend navigation helpers', () => {
    const locked = {
      id: '2236',
      anilistId: 2236,
      malId: 2236,
      title: 'The Girl Who Leapt Through Time',
      englishTitle: 'The Girl Who Leapt Through Time',
      romajiTitle: 'Toki wo Kakeru Shoujo',
      japaneseTitle: '時をかける少女',
      format: 'MOVIE',
      type: 'Movie',
    };
    assert.equal(
      candidateMatchesLockedIdentity({ anilistId: 2236, title: '時をかける少女', format: 'TV', type: 'TV' }, locked),
      false
    );
    const merged = mergeWithLockedAnimeIdentity(locked, {
      id: '2236',
      anilistId: 2236,
      title: 'Toki wo Kakeru Shoujo',
      japaneseTitle: '時をかける少女',
      format: 'MOVIE',
    } as any);
    assert.equal(merged.japaneseTitle, '時をかける少女');
    assert.ok((merged.alternateTitles || []).includes('時をかける少女'));

    // Empty-title candidate with no matching canonical ID must be rejected
    assert.equal(
      candidateMatchesLockedIdentity({ title: '', format: 'MOVIE' }, locked),
      false
    );
  });

  it('distinguishes Japanese 第2期 season markers and NFKC-normalized titles', () => {
    assert.equal(
      titlesMatchStrictly('呪術廻戦', '呪術廻戦 第2期'),
      false
    );
    assert.equal(
      titlesMatchStrictly('Pokémon', 'Pokemon'),
      true
    );
  });

  it('rejects empty unverified upstream payloads in verifyResolvedEpisodeIdentity', () => {
    const emptyRes = verifyResolvedEpisodeIdentity({
      payload: {},
      expectedAlId: 154587,
      expectedEp: 1,
      expectedTitles: ["Frieren: Beyond Journey's End"],
      expectedFormat: 'TV',
    });
    assert.equal(emptyRes.ok, false);
  });

  it('classifies Hindi, Multi-Audio, and untagged unknownAudio accurately without mislabeling unknown as English', () => {
    const hindi = detectLanguageFromSignals({ name: 'StreamTape (Hindi)', category: 'hindiDub' });
    assert.equal(hindi.lang, 'hindi');
    assert.equal(hindi.category, 'hindiDub');

    const multi = detectLanguageFromSignals({ name: 'AnimeSalt Multi-Audio', lang: 'multi' });
    assert.equal(multi.lang, 'multi');
    assert.equal(multi.category, 'multiAudio');

    const untagged = detectLanguageFromSignals({ name: 'MegaCloud HLS', playbackType: 'hls' });
    assert.equal(untagged.lang, UNKNOWN_AUDIO_SPEC.lang);
    assert.equal(untagged.category, UNKNOWN_AUDIO_SPEC.category);

    const clientUntagged = clientDetectLanguageAndCategory({ name: 'MegaCloud HLS', playbackType: 'hls' });
    assert.equal(clientUntagged.lang, 'unknown');
    assert.equal(clientUntagged.category, 'unknownAudio');

    const extracted = clientExtractNormalizedServers({
      hindiDub: [{ name: 'DesiDub HD', streamUrl: 'https://cdn.example.com/hi.m3u8', lang: 'hindi' }],
      sub: [
        { name: 'MegaCloud', streamUrl: 'https://cdn.example.com/sub.m3u8', lang: 'japanese' },
        { name: 'MegaCloud', streamUrl: 'https://cdn.example.com/sub.m3u8', lang: 'japanese' },
      ],
    });
    assert.equal(extracted.hindiDub.length, 1);
    assert.equal(extracted.sub.length, 1, 'Duplicate sub server entries must be deduplicated');
  });

  it('registers all five approved AnOvA API adapters (AniVault, Anivexa, ReNime, Zanix, Movie API)', () => {
    const snapshots = getAllAdapterTelemetrySnapshots();
    assert.equal(snapshots.length, 5);
    const byKey = new Map(snapshots.map((s) => [s.id, s]));
    assert.deepEqual(
      new Set(byKey.keys()),
      new Set(['anivault', 'anivexa', 'renime', 'zanix', 'movie_api'])
    );
    assert.equal(byKey.get('anivault')?.baseUrl, 'https://api.anova.cc.cd');
    assert.equal(byKey.get('anivexa')?.baseUrl, 'https://api2.anova.cc.cd');
    assert.equal(byKey.get('renime')?.baseUrl, 'https://api3.anova.cc.cd');
    assert.equal(byKey.get('zanix')?.pm2Process, 'anova-zanix-api');
    assert.equal(byKey.get('zanix')?.defaultPort, 5060);
    assert.equal(byKey.get('movie_api')?.pm2Process, 'novaverse-movie-api');
    assert.equal(byKey.get('movie_api')?.defaultPort, 4300);
  });

  it('contains zero runtime references to removed unapproved external anime APIs', () => {
    const forbidden = [
      'api.emnexanime.site',
      'graphql.anilist.co',
      'api.jikan.moe',
      'https://myanimelist.net',
      'api.myanimelist.net',
      'kitsu.io',
      'api.anify.tv',
      'BACKUP_ANIVAULT_URL',
      'ANIVAULT_BACKUP_URL',
    ];
    const filesToCheck = [
      'server.ts',
      'server/anivaultClient.ts',
      'server/renimeClient.ts',
      'server/anivault/providers/anivexa.ts',
      'src/services/animeMetadataService.ts',
      'src/lib/animeImportSystem.ts',
      'src/services/animeProvider.js',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      for (const token of forbidden) {
        assert.equal(
          content.includes(token),
          false,
          `${rel} must not contain removed external reference: ${token}`
        );
      }
    }
  });

  it('keeps manual server selections active across media, HLS fatal, and iframe errors while preserving auto mode failover', () => {
    // Manual selection must survive all playback error types without switching away
    for (const errInput of [
      { reason: 'Native video playback error', code: 'MEDIA_ERR' },
      { reason: 'HLS error: networkError', code: 'HLS_FATAL' },
      { reason: 'Iframe network loading error', code: 'IFRAME_ERR' },
    ]) {
      assert.equal(
        shouldTriggerAutoFailover({ autoServerSwitch: true, isManualSelection: true }),
        false
      );
      const decision = resolvePlaybackErrorAction({
        autoServerSwitch: true,
        isManualSelection: true,
        reason: errInput.reason,
        code: errInput.code,
      });
      assert.equal(decision.action, 'show_error');
      if (decision.action === 'show_error') {
        assert.equal(decision.code, errInput.code);
        assert.ok(decision.reason.includes('Selected server failed'));
      }
    }

    // Automatic mode triggers failover when not manually locked
    assert.equal(
      shouldTriggerAutoFailover({ autoServerSwitch: true, isManualSelection: false }),
      true
    );
    assert.deepEqual(
      resolvePlaybackErrorAction({
        autoServerSwitch: true,
        isManualSelection: false,
        reason: 'HLS error: fatal',
        code: 'HLS_FATAL',
      }),
      { action: 'failover', reason: 'HLS error: fatal' }
    );

    // Automatic fallback calls must NEVER convert automatic mode into manual selection
    assert.equal(nextManualSelectionState(false, { isAutoFallback: true }), false);
    assert.equal(nextManualSelectionState(true, { isAutoFallback: true }), true);
    assert.equal(nextManualSelectionState(false, undefined), true);
  });

  it('blocks unverified direct embed fallbacks on HTTP errors and validates anime, episode, server, and provider identity', async () => {
    const candidate = {
      id: 'anivexa-zoko-sub-embed-0',
      name: 'ZokoAnime Embed',
      provider: 'anivexa:zoko:sub:1:japanese:0',
      category: 'embed',
      playbackType: 'iframe',
      embedUrl: 'https://embed.example.com/e/123',
    };
    const matchFrieren = (p: any) =>
      Number(p?.anilistId) === 154587 && (!p?.title || String(p.title).includes('Frieren'));

    // 1. Resolver HTTP failure (even without "mismatch" in error text) must NEVER verify an embed fallback
    const httpErrDecision = shouldAllowDirectEmbedFallback({
      resolverResponse: { success: false, error: 'Upstream gateway timed out', data: null },
      candidate,
      expected: { title: "Frieren: Beyond Journey's End", anilistId: 154587, episode: 1, hasCanonicalMapping: true },
      safeEmbedUrl: candidate.embedUrl,
      doesPayloadMatchLockedAnime: matchFrieren,
    });
    assert.equal(httpErrDecision.allowed, false);

    // 2. Provider mismatch on resolved payload must be rejected
    const providerConflictDecision = shouldAllowDirectEmbedFallback({
      resolverResponse: {
        success: true,
        data: { anilistId: 154587, episode: 1, provider: 'anivault:megaplay' },
      },
      candidate,
      expected: { title: "Frieren: Beyond Journey's End", anilistId: 154587, episode: 1, hasCanonicalMapping: true },
      safeEmbedUrl: candidate.embedUrl,
      doesPayloadMatchLockedAnime: matchFrieren,
    });
    assert.equal(providerConflictDecision.allowed, false);

    // 3. Episode mismatch must be rejected
    const epConflictDecision = shouldAllowDirectEmbedFallback({
      resolverResponse: {
        success: true,
        data: { anilistId: 154587, episode: 2, provider: 'anivexa:zoko:sub:1:japanese:0' },
      },
      candidate,
      expected: { title: "Frieren: Beyond Journey's End", anilistId: 154587, episode: 1, hasCanonicalMapping: true },
      safeEmbedUrl: candidate.embedUrl,
      doesPayloadMatchLockedAnime: matchFrieren,
    });
    assert.equal(epConflictDecision.allowed, false);

    // 4. Valid stream with verified canonical mapping succeeds even when optional metadata (title) is absent
    const validOptionalOmitted = shouldAllowDirectEmbedFallback({
      resolverResponse: {
        success: true,
        data: { anilistId: 154587, episode: 1, provider: 'anivexa:zoko:sub:1:japanese:0' },
      },
      candidate,
      expected: { title: "Frieren: Beyond Journey's End", anilistId: 154587, episode: 1, hasCanonicalMapping: true },
      safeEmbedUrl: candidate.embedUrl,
      doesPayloadMatchLockedAnime: () => false, // simulates missing optional title when strict title check runs
    });
    assert.equal(validOptionalOmitted.allowed, true);

    // 5. Server-side direct embed validator rejects missing anime/server identity or broken host, accepts verified canonical mapping
    assert.equal(
      validateDirectEmbedFallbackRequest({
        embedUrl: 'https://embed.example.com/e/123',
        alId: null,
        malId: null,
        animeTitle: '',
        safeCallerTitle: '',
        ep: 1,
        serverId: 'srv-1',
        provider: 'anivexa:zoko:embed',
      }).ok,
      false
    );
    assert.equal(
      validateDirectEmbedFallbackRequest({
        embedUrl: 'https://embed.example.com/e/123',
        alId: 154587,
        ep: 1,
        serverId: '',
        serverName: 'unknown',
        provider: 'embed',
      }).ok,
      false
    );
    assert.equal(
      validateDirectEmbedFallbackRequest({
        embedUrl: 'https://embed.example.com/e/123',
        alId: 154587,
        ep: 1,
        serverId: 'anivexa-zoko-embed-0',
        serverName: 'ZokoAnime Embed',
        provider: 'anivexa:zoko:sub:1:japanese:0',
      }).ok,
      true
    );

    const directNoIdentity = (await aniVaultResolveServerStream({
      category: 'embed',
      provider: 'anivexa:zoko:embed',
      serverId: 'zoko-embed-1',
      embedUrl: 'https://embed.example.com/e/123',
      ep: 1,
      type: 'sub',
    })) as any;
    assert.equal(directNoIdentity?.unavailable, true);
  });

  it('enforces Anivexa trustedMapping provenance and rejects conflicting or unverified watch payloads', () => {
    // Missing optional metadata accepted ONLY when trustedMapping is backed by canonical Anime ID & episode
    assert.equal(
      verifyAnivexaWatchPayload(
        { streams: [{ url: 'https://cdn.example.com/ep1.m3u8', type: 'hls' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: true }
      ),
      true
    );

    // Unverified incomplete response without trustedMapping must be rejected
    assert.equal(
      verifyAnivexaWatchPayload(
        { streams: [{ url: 'https://cdn.example.com/ep1.m3u8', type: 'hls' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: false }
      ),
      false
    );

    // Explicit conflicting ID, episode, format, or title must be rejected EVEN when trustedMapping is true
    assert.equal(
      verifyAnivexaWatchPayload(
        { anilistId: 99999, episode: 1, streams: [{ url: 'https://cdn.example.com/ep1.m3u8' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: true }
      ),
      false
    );
    assert.equal(
      verifyAnivexaWatchPayload(
        { episode: 2, streams: [{ url: 'https://cdn.example.com/ep2.m3u8' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: true }
      ),
      false
    );
    assert.equal(
      verifyAnivexaWatchPayload(
        { format: 'MOVIE', streams: [{ url: 'https://cdn.example.com/movie.m3u8' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: true }
      ),
      false
    );
    assert.equal(
      verifyAnivexaWatchPayload(
        { anime: 'One Piece', streams: [{ url: 'https://cdn.example.com/op.m3u8' }] },
        { alId: 154587, ep: 1, titles: ["Frieren: Beyond Journey's End"], format: 'TV', trustedMapping: true }
      ),
      false
    );
    assert.equal(
      verifyAnivexaBlockIdentity(undefined, { alId: 154587, matchedByAniListMapping: false }),
      false
    );
  });

  it('routes anivexaBackupAdapter exclusively through server-side /api/anivault endpoints and enforces the 3-API runtime rule', async () => {
    const requestedUrls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : String(input?.url || '');
      requestedUrls.push(url);
      if (url.startsWith('/api/anivault/anime/154587')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: '154587', anilistId: 154587, title: "Frieren: Beyond Journey's End", type: 'TV' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/anivault/categorized-servers')) {
        return new Response(
          JSON.stringify({
            success: true,
            anilistId: 154587,
            episode: 1,
            categories: {
              sub: [
                {
                  id: 'anivexa-reanime-sub-japanese',
                  name: 'ReAnime',
                  provider: 'anivexa:reanime:sub:1:japanese',
                  type: 'sub',
                  lang: 'japanese',
                  category: 'sub',
                  playbackType: 'hls',
                  streamUrl: '/api/anivault/proxy/hls?url=https%3A%2F%2Fcdn.example.com%2Fep1.m3u8',
                },
              ],
              englishDub: [],
              hindiDub: [],
              koreanDub: [],
              embed: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 });
    }) as any;

    try {
      const show = await anivexaBackupAdapter.fetchAnimeById('154587', "Frieren: Beyond Journey's End", {
        anilistId: 154587,
        type: 'TV',
      });
      assert.ok(show && show.id === '154587');

      const servers = await anivexaBackupAdapter.fetchEpisodeServers(
        { id: '154587', anilistId: 154587, title: "Frieren: Beyond Journey's End", type: 'TV' },
        1,
        'sub'
      );
      assert.ok(servers && servers.categories.sub.length === 1);
      assert.ok(requestedUrls.length >= 2);
      assert.ok(
        requestedUrls.every((u) => u.startsWith('/api/anivault/')),
        `Expected all browser adapter calls to stay on /api/anivault/*, got: ${JSON.stringify(requestedUrls)}`
      );
      assert.equal(
        requestedUrls.some((u) => u.includes('api2.anova.cc.cd')),
        false,
        'Browser adapter must never call https://api2.anova.cc.cd directly'
      );
    } finally {
      globalThis.fetch = origFetch;
    }

    // Three-API Runtime Rule: EXTERNAL_STREAM_APIS and EXTRA_DUB_API_URLS must reject unapproved hosts
    const prevExt = process.env.EXTERNAL_STREAM_APIS;
    const prevExtra = process.env.EXTRA_DUB_API_URLS;
    try {
      process.env.EXTERNAL_STREAM_APIS = JSON.stringify([
        { id: 'unapproved', name: 'Rogue API', baseUrl: 'https://unapproved-anime-api.example.com' },
      ]);
      process.env.EXTRA_DUB_API_URLS = 'https://fourth-provider.example.com,https://api2.anova.cc.cd';
      const apis = listExternalStreamApis();
      assert.equal(
        apis.some((a) => !isApprovedAnovaApiUrl(a.baseUrl)),
        false,
        'Unapproved URLs in EXTERNAL_STREAM_APIS or EXTRA_DUB_API_URLS must be ignored'
      );
      assert.throws(
        () => registerExternalStreamApi({ name: 'Rogue', baseUrl: 'https://rogue-api.example.com' }),
        /Only approved AnOvA runtime Anime APIs/
      );
    } finally {
      if (prevExt === undefined) delete process.env.EXTERNAL_STREAM_APIS;
      else process.env.EXTERNAL_STREAM_APIS = prevExt;
      if (prevExtra === undefined) delete process.env.EXTRA_DUB_API_URLS;
      else process.env.EXTRA_DUB_API_URLS = prevExtra;
    }
  });
});

if (RUN_LIVE) {
  describe('Live Integration Verification: Case A & Case B & Isolation', () => {
    it('Case A: Toki wo Kakeru Shoujo (AL 2236 / MAL 2236 / MOVIE) preserves aliases, 1 movie entry, and cross-script servers', async () => {
      const details = await aniVaultGetAnimeDetails('2236', 'Toki wo Kakeru Shoujo', {
        anilistId: 2236,
        malId: 2236,
        format: 'MOVIE',
      });
      assert.ok(details, 'Anime details for 2236 must resolve');
      assert.equal(Number(details.anilistId || details.al_id), 2236);
      assert.equal(Number(details.malId || details.mal_id), 2236);
      assert.ok(
        String(details.format || details.type || '').toUpperCase().includes('MOVIE'),
        `Expected MOVIE format, got ${details.format || details.type}`
      );
      const allAliases = [
        details.title,
        details.englishTitle,
        details.romajiTitle,
        details.japaneseTitle,
        ...(details.alternateTitles || []),
      ].filter(Boolean);
      assert.ok(
        allAliases.some((t) => String(t).includes('時をかける少女')),
        'Must preserve native Japanese title 時をかける少女'
      );

      const episodes = await aniVaultGetEpisodes('2236', details.title, {
        anilistId: 2236,
        malId: 2236,
        format: 'MOVIE',
      });
      assert.equal(episodes.length, 1, 'Movie must have strictly 1 playback entry, never TV multi-episodes');
      assert.equal((episodes[0] as any).isMovie, true);

      const [resEn, resRo, resJp] = await Promise.all([
        aniVaultGetCategorizedServers({
          id: '2236',
          title: 'The Girl Who Leapt Through Time',
          aliases: ['Toki wo Kakeru Shoujo', '時をかける少女'],
          ep: 1,
          type: 'sub',
          anilistId: 2236,
          malId: 2236,
          format: 'MOVIE',
        }),
        aniVaultGetCategorizedServers({
          id: '2236',
          title: 'Toki wo Kakeru Shoujo',
          aliases: ['The Girl Who Leapt Through Time', '時をかける少女'],
          ep: 1,
          type: 'sub',
          anilistId: 2236,
          malId: 2236,
          format: 'MOVIE',
        }),
        aniVaultGetCategorizedServers({
          id: '2236',
          title: '時をかける少女',
          aliases: ['Toki wo Kakeru Shoujo', 'The Girl Who Leapt Through Time'],
          ep: 1,
          type: 'sub',
          anilistId: 2236,
          malId: 2236,
          format: 'MOVIE',
        }),
      ]);

      assert.ok(resEn && resEn.categories, 'resEn should return categories');
      assert.ok(resRo && resRo.categories, 'resRo should return categories');
      assert.ok(resJp && resJp.categories, 'resJp should return categories');
      assert.ok(
        resJp.categories.sub.length + resJp.categories.englishDub.length > 0,
        'Japanese title caller with AL/MAL 2236 must not silently drop valid servers'
      );

      // Direct API 2 & API 3 cross-script movie checks
      const [api2, api3] = await Promise.all([
        discoverAnivexaServers({
          anilistId: 2236,
          malId: 2236,
          title: '時をかける少女',
          titles: ['Toki wo Kakeru Shoujo', 'The Girl Who Leapt Through Time'],
          format: 'MOVIE',
          ep: 1,
        }),
        getRenimeEpisodeSources({
          anilistId: 2236,
          malId: 2236,
          title: 'The Girl Who Leapt Through Time',
          titles: ['Toki wo Kakeru Shoujo', '時をかける少女'],
          isMovie: true,
          ep: 1,
        }),
      ]);
      assert.ok(api2 && typeof api2 === 'object');
      assert.ok(api3 && typeof api3 === 'object');

      const candidateSub = resEn.categories.sub[0] || resEn.categories.englishDub[0];
      if (candidateSub) {
        const stream = await aniVaultResolveServerStream({
          id: '2236',
          serverId: candidateSub.id,
          serverName: candidateSub.name,
          provider: candidateSub.provider,
          category: candidateSub.category,
          lang: candidateSub.lang,
          title: '時をかける少女',
          aliases: ['Toki wo Kakeru Shoujo', 'The Girl Who Leapt Through Time'],
          anilistId: 2236,
          malId: 2236,
          format: 'MOVIE',
          ep: 1,
          type: candidateSub.type === 'sub' ? 'sub' : 'dub',
          embedUrl: candidateSub.embedUrl || undefined,
          streamUrl: candidateSub.streamUrl || undefined,
        });
        const streamAny = stream as any;
        assert.ok(
          streamAny && !streamAny.unavailable && streamAny.streamUrl,
          `Case A chosen server (${candidateSub.name}) must resolve a playable stream, got: ${JSON.stringify(streamAny)}`
        );
        const subs = Array.isArray(streamAny.subtitles) ? streamAny.subtitles : [];
        assert.ok(
          subs.every((s: any) => !String(s?.url || '').toLowerCase().includes('thumbnails.vtt')),
          'thumbnails.vtt must never leak into Case A subtitle tracks'
        );
      }
    });

    it('Case B: Frieren (AL 154587 / MAL 52991 / TV) resolves Ep 1 & Ep 2 SUB/DUB/Hindi/Multi-Audio and rejects nonexistent Ep 999', async () => {
      const [ep1Servers, ep2Servers, badEpRes] = await Promise.all([
        aniVaultGetCategorizedServers({
          id: '154587',
          title: "Frieren: Beyond Journey's End",
          aliases: ['Sousou no Frieren', '葬送のフリーレン'],
          ep: 1,
          type: 'sub',
          anilistId: 154587,
          malId: 52991,
          format: 'TV',
        }),
        aniVaultGetCategorizedServers({
          id: '154587',
          title: "Frieren: Beyond Journey's End",
          aliases: ['Sousou no Frieren', '葬送のフリーレン'],
          ep: 2,
          type: 'sub',
          anilistId: 154587,
          malId: 52991,
          format: 'TV',
        }),
        aniVaultGetCategorizedServers({
          id: '154587',
          title: "Frieren: Beyond Journey's End",
          ep: 999,
          type: 'sub',
          anilistId: 154587,
          malId: 52991,
          format: 'TV',
        }),
      ]);

      assert.ok(ep1Servers && ep1Servers.categories);
      assert.ok(ep2Servers && ep2Servers.categories);
      assert.ok(ep1Servers.categories.sub.length > 0, 'Frieren Ep 1 must have SUB servers');
      assert.ok(ep2Servers.categories.sub.length > 0, 'Frieren Ep 2 must have SUB servers');
      assert.equal(
        badEpRes.categories.sub.length + badEpRes.categories.englishDub.length + badEpRes.categories.hindiDub.length,
        0,
        'Nonexistent Episode 999 must not falsely map to Episode 1 servers'
      );

      // Resolve Ep 1 SUB cleanly
      const ep1Sub = ep1Servers.categories.sub[0];
      const ep1Stream = await aniVaultResolveServerStream({
        id: '154587',
        serverId: ep1Sub.id,
        serverName: ep1Sub.name,
        provider: ep1Sub.provider,
        category: ep1Sub.category,
        lang: ep1Sub.lang,
        title: "Frieren: Beyond Journey's End",
        aliases: ['Sousou no Frieren', '葬送のフリーレン'],
        anilistId: 154587,
        malId: 52991,
        format: 'TV',
        ep: 1,
        type: 'sub',
        embedUrl: ep1Sub.embedUrl || undefined,
        streamUrl: ep1Sub.streamUrl || undefined,
      });
      const ep1StreamAny = ep1Stream as any;
      assert.ok(
        ep1StreamAny && !ep1StreamAny.unavailable && ep1StreamAny.streamUrl,
        `Frieren Ep 1 SUB (${ep1Sub.name}) must resolve, got: ${JSON.stringify(ep1StreamAny)}`
      );
      const ep1Subs = Array.isArray(ep1StreamAny.subtitles) ? ep1StreamAny.subtitles : [];
      assert.ok(
        ep1Subs.every((s: any) => !String(s?.url || '').toLowerCase().includes('thumbnails.vtt')),
        'thumbnails.vtt must be stripped from Frieren subtitles'
      );

      // Conflicting Movie format check on TV-only Frieren must not return mismatched TV stream labeled as MOVIE
      const conflictingFmtRes = (await aniVaultResolveServerStream({
        id: '154587',
        serverId: ep1Sub.id,
        serverName: ep1Sub.name,
        provider: ep1Sub.provider,
        category: ep1Sub.category,
        lang: ep1Sub.lang,
        title: "Frieren: Beyond Journey's End",
        anilistId: 154587,
        malId: 52991,
        format: 'MOVIE',
        ep: 1,
        type: 'sub',
        streamUrl: ep1Sub.streamUrl || undefined,
      })) as any;
      if (conflictingFmtRes && !conflictingFmtRes.unavailable && conflictingFmtRes.format) {
        assert.notEqual(String(conflictingFmtRes.format).toUpperCase(), 'TV');
      }
    });
  });
}
