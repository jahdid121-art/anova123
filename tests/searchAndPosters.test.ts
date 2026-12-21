import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  collectPosterCandidates,
  isValidPosterUrl,
  pickBestValidPoster,
} from '../server/anivaultClient';
import {
  filterAndDeduplicateAnimes,
  mapAnime,
} from '../src/lib/api';
import {
  fuzzySearchAnime,
  normalizeString,
} from '../src/lib/fuzzySearch';

describe('Search Cards & 4-Tier Poster Priority', () => {
  it('enforces 4-tier poster priority: AniList > MAL > primary > provider and ignores invalid URLs', () => {
    const poster1 = pickBestValidPoster({
      anilist: ['https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx113415-bbBWj4pEFseh.jpg'],
      mal: ['https://cdn.myanimelist.net/images/anime/1171/109222l.jpg'],
      primary: ['https://provider.example.com/primary.jpg'],
      provider: ['https://provider.example.com/thumb.jpg'],
    });
    assert.equal(poster1, 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx113415-bbBWj4pEFseh.jpg');

    const poster2 = pickBestValidPoster({
      anilist: ['', 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/default.jpg', 'data:image/svg+xml;utf8,<svg></svg>'],
      mal: ['https://cdn.myanimelist.net/images/anime/1171/109222l.jpg'],
      primary: ['https://provider.example.com/primary.jpg'],
      provider: ['https://provider.example.com/thumb.jpg'],
    });
    assert.equal(poster2, 'https://cdn.myanimelist.net/images/anime/1171/109222l.jpg');

    const poster3 = pickBestValidPoster({
      anilist: [null],
      mal: ['/default.jpg'],
      primary: ['https://provider.example.com/primary.jpg'],
      provider: ['https://provider.example.com/thumb.jpg'],
    });
    assert.equal(poster3, 'https://provider.example.com/primary.jpg');

    const poster4 = pickBestValidPoster({
      anilist: [],
      mal: [],
      primary: [''],
      provider: ['https://provider.example.com/thumb.jpg'],
    });
    assert.equal(poster4, 'https://provider.example.com/thumb.jpg');

    assert.equal(isValidPosterUrl('https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/default.jpg'), false);
    assert.equal(isValidPosterUrl('data:image/svg+xml,<svg/>'), false);
    assert.equal(isValidPosterUrl('/api/image-proxy?url=https%3A%2F%2Fexample.com%2Fa.jpg'), true);

    const cands = collectPosterCandidates({
      anilist: ['https://s4.anilist.co/a.jpg'],
      mal: ['https://cdn.myanimelist.net/b.jpg'],
      primary: ['https://p.example/c.jpg'],
      provider: ['https://p.example/d.jpg'],
    });
    assert.deepEqual(cands, [
      'https://s4.anilist.co/a.jpg',
      'https://cdn.myanimelist.net/b.jpg',
      'https://p.example/c.jpg',
      'https://p.example/d.jpg',
    ]);
  });

  it('preserves canonical IDs, native Japanese title, and does not force subAvailable=true when absent', () => {
    const mapped = mapAnime({
      id: '131573',
      anilistId: 131573,
      malId: 48561,
      title: 'JUJUTSU KAISEN 0',
      englishTitle: 'JUJUTSU KAISEN 0',
      romajiTitle: 'Gekijouban Jujutsu Kaisen 0',
      japaneseTitle: '劇場版 呪術廻戦 0',
      alternateTitles: ['Jujutsu Kaisen 0 Movie'],
      format: 'MOVIE',
      year: 2021,
      coverImage: {
        extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx131573-b5q7.jpg',
      },
      malImage: 'https://cdn.myanimelist.net/images/anime/1121/119044l.jpg',
      poster: '',
    });

    assert.equal(mapped.anilistId, 131573);
    assert.equal(mapped.malId, 48561);
    assert.equal(mapped.japaneseTitle, '劇場版 呪術廻戦 0');
    assert.equal(mapped.format, 'MOVIE');
    assert.equal(mapped.poster, 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx131573-b5q7.jpg');
    assert.equal(mapped.posterCandidates?.length, 2);
    assert.equal(mapped.subAvailable, undefined);
    assert.equal(mapped.dubAvailable, undefined);
  });

  it('collapses empty-poster year-less catalog stubs into canonical API entries without losing distinct movies/seasons', () => {
    const canonicalMovie = mapAnime({
      id: '131573',
      anilistId: 131573,
      malId: 48561,
      title: 'JUJUTSU KAISEN 0',
      japaneseTitle: '劇場版 呪術廻戦 0',
      format: 'MOVIE',
      type: 'Movie',
      year: 2021,
      poster: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx131573.jpg',
    });
    const localMovieStub = mapAnime({
      id: 'jujutsu-kaisen-0',
      title: 'Jujutsu Kaisen 0',
      type: 'Movie',
      format: 'MOVIE',
      poster: '',
    });
    const tvSeries = mapAnime({
      id: '113415',
      anilistId: 113415,
      malId: 40748,
      title: 'JUJUTSU KAISEN',
      japaneseTitle: '呪術廻戦',
      format: 'TV',
      type: 'TV',
      year: 2020,
      poster: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx113415.jpg',
    });

    const deduped = filterAndDeduplicateAnimes([localMovieStub, canonicalMovie, tvSeries]);
    assert.equal(deduped.length, 2, 'Local stub must merge into canonical movie while keeping TV separate');
    assert.equal(deduped[0].id, '131573');
    assert.equal(deduped[0].poster, 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx131573.jpg');
    assert.equal(deduped[1].id, '113415');
  });

  it('preserves Japanese characters in fuzzy search normalization so Japanese-only queries match only real Japanese items', () => {
    assert.equal(normalizeString('氷の城壁'), '氷の城壁');
    const catalog = [
      mapAnime({ id: '1', title: 'Koori no Jouheki', japaneseTitle: '氷の城壁', poster: 'https://example.com/a.jpg' }),
      mapAnime({ id: '2', title: 'Naruto', japaneseTitle: 'ナルト', poster: 'https://example.com/b.jpg' }),
    ];
    const matches = fuzzySearchAnime('氷の城壁', catalog);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, '1');
  });
});
