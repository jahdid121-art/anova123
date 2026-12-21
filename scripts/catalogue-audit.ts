import {
  aniVaultGetDirectory,
  aniVaultGetHome,
  aniVaultGetAnimeDetails,
  aniVaultGetEpisodes,
  aniVaultGetCategorizedServers,
} from '../server/anivaultClient';
import { discoverAnivexaServers } from '../server/anivault/providers/anivexa';
import { getRenimeEpisodeSources, renimeGetCategory } from '../server/renimeClient';
import { verifyResolvedEpisodeIdentity } from '../server/core/canonicalIdentity';

interface CatalogueEntry {
  id: string;
  title: string;
  aliases: string[];
  anilistId?: number;
  malId?: number;
  format: string;
  status?: string;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()));
  return results;
}

async function main() {
  console.log('[Audit] Collecting canonical catalogue (Home + Directory pages + ReNime feeds)...');
  const [home, dir1, dir2, dirMovies, rnHindi, rnMovies] = await Promise.all([
    aniVaultGetHome().catch(() => null),
    aniVaultGetDirectory({ page: 1, perPage: 36, sort: 'POPULARITY_DESC' }).catch(() => null),
    aniVaultGetDirectory({ page: 2, perPage: 36, sort: 'POPULARITY_DESC' }).catch(() => null),
    aniVaultGetDirectory({ page: 1, perPage: 24, type: 'MOVIE', sort: 'POPULARITY_DESC' }).catch(() => null),
    renimeGetCategory('language', 'hindi', 1, 'animesalt').catch(() => null),
    renimeGetCategory('movies', '', 1, 'animesalt').catch(() => null),
  ]);

  const rawPool: any[] = [
    ...(home?.trending || []),
    ...(home?.popular || []),
    ...(home?.recent || []),
    ...(home?.hindi || []),
    ...(dir1?.items || []),
    ...(dir2?.items || []),
    ...(dirMovies?.items || []),
  ];

  const byKey = new Map<string, CatalogueEntry>();
  for (const item of rawPool) {
    if (!item || !item.id || !item.title) continue;
    const alId = Number(item.anilistId || item.al_id || (/^\d+$/.test(String(item.id)) ? item.id : 0)) || undefined;
    const malId = Number(item.malId || item.mal_id || 0) || undefined;
    const rawFmt = String(item.format || item.type || 'TV').toUpperCase();
    const fmt = rawFmt.includes('MOVIE') ? 'MOVIE' : rawFmt === 'OVA' || rawFmt === 'ONA' || rawFmt === 'SPECIAL' ? rawFmt : 'TV';
    const key = alId ? `al:${alId}:${fmt}` : `id:${String(item.id)}:${fmt}`;
    if (byKey.has(key)) continue;
    const aliases = Array.from(
      new Set(
        [
          item.title,
          item.titleEnglish,
          item.englishTitle,
          item.romajiTitle,
          item.japaneseTitle,
          ...(Array.isArray(item.alternateTitles) ? item.alternateTitles : []),
          ...(Array.isArray(item.synonyms) ? item.synonyms : []),
        ].filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      )
    );
    byKey.set(key, {
      id: String(item.id),
      title: String(item.title),
      aliases,
      anilistId: alId,
      malId,
      format: fmt,
      status: item.status,
    });
  }

  // Always include Case A (2236) and Case B (154587)
  if (!byKey.has('al:2236:MOVIE')) {
    byKey.set('al:2236:MOVIE', {
      id: '2236',
      title: 'The Girl Who Leapt Through Time',
      aliases: ['Toki wo Kakeru Shoujo', '時をかける少女'],
      anilistId: 2236,
      malId: 2236,
      format: 'MOVIE',
    });
  }
  if (!byKey.has('al:154587:TV')) {
    byKey.set('al:154587:TV', {
      id: '154587',
      title: "Frieren: Beyond Journey's End",
      aliases: ['Sousou no Frieren', '葬送のフリーレン'],
      anilistId: 154587,
      malId: 52991,
      format: 'TV',
    });
  }

  const maxEntries = Number(process.env.AUDIT_MAX_ENTRIES || 60);
  const catalogue = Array.from(byKey.values()).slice(0, maxEntries);

  const rnHindiItems = Array.isArray(rnHindi?.data?.items) ? rnHindi.data.items : (Array.isArray(rnHindi?.data) ? rnHindi.data : []);
  const rnMovieItems = Array.isArray(rnMovies?.data?.items) ? rnMovies.data.items : (Array.isArray(rnMovies?.data) ? rnMovies.data : []);

  const summary = {
    totalCatalogueCollected: byKey.size,
    totalEntriesScanned: catalogue.length,
    renimeSampleFeedItems: rnHindiItems.length + rnMovieItems.length,
    moviesCount: 0,
    seriesCount: 0,
    validCanonicalIdMappings: 0,
    detailsVerified: 0,
    episodesVerified: 0,
    moviesWithSingleEntry: 0,
    validSubAvailable: 0,
    validDubByLanguage: {
      english: 0,
      hindi: 0,
      korean: 0,
      tamil: 0,
      telugu: 0,
      other: 0,
    },
    multiAudioPlaylists: 0,
    missingMappings: 0,
    identityConflicts: 0,
    failures: 0,
    perApi: {
      api1_anivault: { ok: 0, withServers: 0, failed: 0 },
      api2_anivexa: { ok: 0, withServers: 0, failed: 0 },
      api3_renime: { ok: 0, withServers: 0, failed: 0 },
    },
    sampleIssues: [] as string[],
  };

  for (const entry of catalogue) {
    if (entry.format === 'MOVIE') summary.moviesCount += 1;
    else summary.seriesCount += 1;
  }

  const concurrency = Number(process.env.AUDIT_CONCURRENCY || 3);
  await runWithConcurrency(catalogue, concurrency, async (entry) => {
    try {
      if (entry.anilistId || entry.malId) summary.validCanonicalIdMappings += 1;
      else summary.missingMappings += 1;

      const [det, eps, catRes, api2Res, api3Res] = await Promise.all([
        aniVaultGetAnimeDetails(entry.id, entry.title, {
          anilistId: entry.anilistId,
          malId: entry.malId,
          format: entry.format,
        }).catch(() => null),
        aniVaultGetEpisodes(entry.id, entry.title, {
          anilistId: entry.anilistId,
          malId: entry.malId,
          format: entry.format,
        }).catch(() => []),
        aniVaultGetCategorizedServers({
          id: entry.id,
          title: entry.title,
          aliases: entry.aliases,
          ep: 1,
          type: 'sub',
          anilistId: entry.anilistId,
          malId: entry.malId,
          format: entry.format,
        }).catch(() => null),
        entry.anilistId
          ? discoverAnivexaServers({
              anilistId: entry.anilistId,
              malId: entry.malId,
              title: entry.title,
              titles: entry.aliases,
              format: entry.format,
              ep: 1,
            }).catch(() => null)
          : Promise.resolve(null),
        getRenimeEpisodeSources({
          anilistId: entry.anilistId,
          malId: entry.malId,
          title: entry.title,
          titles: entry.aliases,
          isMovie: entry.format === 'MOVIE',
          ep: 1,
        }).catch(() => null),
      ]);

      if (det) {
        const idCheck = verifyResolvedEpisodeIdentity({
          payload: {
            anilistId: det.anilistId ?? det.al_id,
            malId: det.malId ?? det.mal_id,
            title: det.title,
            alternateTitles: det.alternateTitles,
            format: det.format || det.type,
            episode: 1,
          },
          expectedAlId: entry.anilistId,
          expectedMalId: entry.malId,
          expectedEp: 1,
          expectedTitles: [entry.title, ...entry.aliases],
          expectedFormat: entry.format,
        });
        if (!idCheck.ok) {
          summary.identityConflicts += 1;
          summary.sampleIssues.push(`[Conflict:${entry.id}] ${entry.title}: ${idCheck.reason}`);
        } else {
          summary.detailsVerified += 1;
        }
      }

      if (Array.isArray(eps) && eps.length > 0) {
        summary.episodesVerified += 1;
        if (entry.format === 'MOVIE' && eps.length === 1) {
          summary.moviesWithSingleEntry += 1;
        }
      }

      // API 1 (AniVault unified categorization)
      if (catRes && catRes.categories) {
        summary.perApi.api1_anivault.ok += 1;
        const cats = catRes.categories || ({} as Record<string, any[]>);
        const subCount = cats.sub?.length || 0;
        const engCount = cats.englishDub?.length || 0;
        const hinCount = cats.hindiDub?.length || 0;
        const korCount = cats.koreanDub?.length || 0;
        const tamCount = cats.tamilDub?.length || 0;
        const telCount = cats.teluguDub?.length || 0;
        const multiCount = (cats.multiAudio?.length || 0) + (cats.multiDub?.length || 0);
        const otherLangKeys = Object.keys(cats).filter(
          (k) =>
            k !== 'sub' &&
            k !== 'englishDub' &&
            k !== 'hindiDub' &&
            k !== 'koreanDub' &&
            k !== 'tamilDub' &&
            k !== 'teluguDub' &&
            k !== 'multiAudio' &&
            k !== 'multiDub' &&
            k !== 'embed' &&
            k !== 'hls'
        );
        const otherCount = otherLangKeys.reduce((acc, k) => acc + (cats[k]?.length || 0), 0);
        const totalCat =
          subCount + engCount + hinCount + korCount + tamCount + telCount + multiCount + otherCount + (cats.embed?.length || 0);
        if (totalCat > 0) summary.perApi.api1_anivault.withServers += 1;
        if (subCount > 0) summary.validSubAvailable += 1;
        if (engCount > 0) summary.validDubByLanguage.english += 1;
        if (hinCount > 0) summary.validDubByLanguage.hindi += 1;
        if (korCount > 0) summary.validDubByLanguage.korean += 1;
        if (tamCount > 0) summary.validDubByLanguage.tamil += 1;
        if (telCount > 0) summary.validDubByLanguage.telugu += 1;
        if (otherCount > 0) summary.validDubByLanguage.other += 1;
        if (multiCount > 0) summary.multiAudioPlaylists += 1;
      } else {
        summary.perApi.api1_anivault.failed += 1;
      }

      // API 2 (Anivexa)
      if (api2Res) {
        summary.perApi.api2_anivexa.ok += 1;
        const a2Total =
          (api2Res.sub?.length || 0) +
          (api2Res.englishDub?.length || 0) +
          (api2Res.hindiDub?.length || 0) +
          (api2Res.koreanDub?.length || 0) +
          (api2Res.embed?.length || 0);
        if (a2Total > 0) summary.perApi.api2_anivexa.withServers += 1;
      } else if (entry.anilistId) {
        summary.perApi.api2_anivexa.failed += 1;
      }

      // API 3 (ReNime)
      if (api3Res && api3Res.connected) {
        summary.perApi.api3_renime.ok += 1;
        if ((api3Res.items?.length || 0) > 0) summary.perApi.api3_renime.withServers += 1;
        if (api3Res.hasMultiAudio && !(catRes?.categories as any)?.multiAudio?.length) {
          summary.multiAudioPlaylists += 1;
        }
      } else {
        summary.perApi.api3_renime.failed += 1;
      }
    } catch (err: any) {
      summary.failures += 1;
      summary.sampleIssues.push(`[Error:${entry.id}] ${err?.message || 'unknown'}`);
    }
  });

  console.log('\n=== ANOVA CATALOGUE BATCH AUDIT SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error('[Audit] Fatal error:', err);
  process.exit(1);
});
