import { isPlaceholderTitle, titlesMatchAny } from './animeMatch';

export interface CanonicalAnimePayload {
  id: string;
  anilistId?: number;
  malId?: number;
  title: string;
  englishTitle?: string;
  romajiTitle?: string;
  japaneseTitle?: string;
  alternateTitles?: string[];
  poster?: string;
  banner?: string;
  type?: string;
  format?: string;
  season?: string;
  releaseYear?: number;
  year?: number;
  totalEpisodes?: number;
  episodes?: {
    sub?: number | null;
    dub?: number | null;
    eps?: number | null;
  };
  subCount?: number;
  dubCount?: number;
  description?: string;
  genres?: string[];
  rating?: number | string;
  status?: string;
  duration?: string;
  dubAvailable?: boolean;
  provider?: string;
  renimeProvider?: string;
  zanixId?: string;
  zanixSlug?: string;
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = parseInt(trimmed, 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

export function buildCanonicalAnimePayload(input: any, fallbackId?: string): CanonicalAnimePayload {
  const rawId = String(
    input?.id ||
      input?.slug ||
      input?.animeId ||
      fallbackId ||
      ''
  ).trim();

  const anilistId = toPositiveInt(input?.anilistId ?? input?.al_id ?? input?.alId);
  const malId = toPositiveInt(input?.malId ?? input?.mal_id);

  const rawTitle = String(
    input?.title ||
      input?.animeTitle ||
      input?.name ||
      input?.romajiTitle ||
      input?.japanese_title ||
      ''
  ).trim();

  const title = !isPlaceholderTitle(rawTitle) ? rawTitle : '';

  const englishTitle =
    typeof input?.englishTitle === 'string' && !isPlaceholderTitle(input.englishTitle)
      ? input.englishTitle.trim()
      : typeof input?.titleEnglish === 'string' && !isPlaceholderTitle(input.titleEnglish)
        ? input.titleEnglish.trim()
        : undefined;

  const romajiTitle =
    typeof input?.romajiTitle === 'string' && !isPlaceholderTitle(input.romajiTitle)
      ? input.romajiTitle.trim()
      : typeof input?.jname === 'string' && !isPlaceholderTitle(input.jname)
        ? input.jname.trim()
        : undefined;

  const japaneseTitle =
    typeof input?.japaneseTitle === 'string' && !isPlaceholderTitle(input.japaneseTitle)
      ? input.japaneseTitle.trim()
      : typeof input?.japanese_title === 'string' && !isPlaceholderTitle(input.japanese_title)
        ? input.japanese_title.trim()
        : undefined;

  const alternateTitles = Array.isArray(input?.alternateTitles)
    ? Array.from(new Set<string>(input.alternateTitles.map((t: any) => String(t || '').trim()).filter((t: string) => t && !isPlaceholderTitle(t))))
    : undefined;

  const poster =
    typeof input?.poster === 'string' && input.poster.trim()
      ? input.poster.trim()
      : typeof input?.image === 'string' && input.image.trim()
        ? input.image.trim()
        : undefined;

  const banner =
    typeof input?.banner === 'string' && input.banner.trim()
      ? input.banner.trim()
      : typeof input?.cover === 'string' && input.cover.trim()
        ? input.cover.trim()
        : undefined;

  const type = String(input?.type || input?.format || '').trim() || undefined;
  const releaseYear = toPositiveInt(input?.releaseYear ?? input?.year);
  const totalEpisodes = toPositiveInt(
    input?.totalEpisodes ?? input?.episodes?.eps ?? input?.episodes?.sub ?? input?.subCount
  );

  return {
    id: rawId || (anilistId ? String(anilistId) : malId ? String(malId) : ''),
    anilistId,
    malId,
    title,
    englishTitle,
    romajiTitle,
    japaneseTitle,
    alternateTitles,
    poster,
    banner,
    type,
    format: type,
    season: typeof input?.season === 'string' ? input.season : undefined,
    releaseYear,
    year: releaseYear,
    totalEpisodes,
    episodes: input?.episodes,
    subCount: toPositiveInt(input?.subCount ?? input?.episodes?.sub),
    dubCount: toPositiveInt(input?.dubCount ?? input?.episodes?.dub),
    description: typeof input?.description === 'string' ? input.description : undefined,
    genres: Array.isArray(input?.genres) ? input.genres : undefined,
    rating: input?.rating,
    status: typeof input?.status === 'string' ? input.status : undefined,
    duration: typeof input?.duration === 'string' ? input.duration : undefined,
    dubAvailable: typeof input?.dubAvailable === 'boolean' ? input.dubAvailable : undefined,
    provider: typeof input?.provider === 'string' && input.provider.trim() ? input.provider.trim() : undefined,
    renimeProvider: typeof input?.renimeProvider === 'string' && input.renimeProvider.trim() ? input.renimeProvider.trim() : undefined,
    zanixId:
      typeof input?.zanixId === 'string' && input.zanixId.trim()
        ? input.zanixId.trim().replace(/^zanix-/i, '')
        : rawId.startsWith('zanix-')
          ? rawId.slice(6)
          : undefined,
    zanixSlug: typeof input?.zanixSlug === 'string' && input.zanixSlug.trim() ? input.zanixSlug.trim() : undefined,
  };
}

export function buildAnimeIdentityQueryParams(
  payload?: Partial<CanonicalAnimePayload> | null,
  extra?: Record<string, string | number | undefined | null>
): URLSearchParams {
  const params = new URLSearchParams();
  if (payload?.anilistId && payload.anilistId > 0) {
    params.set('alId', String(payload.anilistId));
  }
  if (payload?.malId && payload.malId > 0) {
    params.set('malId', String(payload.malId));
  }
  if (payload?.title && !isPlaceholderTitle(payload.title)) {
    params.set('title', payload.title);
  }
  if (payload?.type || payload?.format) {
    params.set('type', String(payload.type || payload.format));
  }
  if (payload?.provider === 'renime') {
    params.set('provider', 'renime');
    if (payload.renimeProvider) {
      params.set('renimeProvider', payload.renimeProvider);
    }
  } else if (payload?.provider === 'zanix') {
    params.set('provider', 'zanix');
  }
  if (payload?.zanixId) {
    params.set('zanixId', String(payload.zanixId).replace(/^zanix-/i, ''));
  }
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        params.set(key, String(val));
      }
    }
  }
  return params;
}

export function buildAnimeDetailRoute(
  animeOrId: any,
  explicitId?: string
): { to: string; state: { anime: CanonicalAnimePayload } } {
  const payload = buildCanonicalAnimePayload(
    typeof animeOrId === 'string' ? { id: animeOrId } : animeOrId,
    explicitId
  );
  const targetId = payload.id || explicitId || '';
  const params = buildAnimeIdentityQueryParams(payload);
  const qs = params.toString();
  return {
    to: `/anime/${encodeURIComponent(targetId)}${qs ? `?${qs}` : ''}`,
    state: { anime: payload },
  };
}

export function buildAnimeWatchRoute(
  animeOrId: any,
  options: { ep?: number | string; server?: string; audio?: string; lang?: string; id?: string; provider?: string; zanixId?: string; zanixEpId?: string } = {}
): { to: string; state: { anime: CanonicalAnimePayload } } {
  const payload = buildCanonicalAnimePayload(
    typeof animeOrId === 'string' ? { id: animeOrId } : animeOrId,
    options.id
  );
  const targetId = payload.id || options.id || '';
  const params = buildAnimeIdentityQueryParams(payload, {
    ep: options.ep,
    server: options.server,
    audio: options.audio,
    lang: options.lang,
    provider: options.provider,
    zanixId: options.zanixId,
    zanixEpId: options.zanixEpId,
  });
  const qs = params.toString();
  return {
    to: `/watch/${encodeURIComponent(targetId)}${qs ? `?${qs}` : ''}`,
    state: { anime: payload },
  };
}

export function buildAnimeDownloadRoute(
  animeOrId: any,
  options: {
    id?: string;
    episodeId?: string | number | null;
    ep?: number | string;
    episodeTitle?: string | null;
    server?: string | null;
    audio?: string | null;
    lang?: string | null;
    season?: string | number | null;
    resolvedDownloads?: any[];
  } = {}
): {
  to: string;
  state: {
    anime: CanonicalAnimePayload;
    episodeId: string;
    ep?: number;
    episodeTitle?: string;
    audio?: string;
    lang?: string;
    server?: string;
    season?: string | number;
    resolvedDownloads?: any[];
  };
} {
  const payload = buildCanonicalAnimePayload(
    typeof animeOrId === 'string' ? { id: animeOrId } : animeOrId,
    options.id
  );
  const targetAnimeId = payload.id || options.id || '';
  const fmtStr = String(payload.format || payload.type || '').toLowerCase();
  const isMovie = fmtStr.includes('movie');
  const numericEp =
    options.ep !== undefined && options.ep !== null && Number.isFinite(Number(options.ep))
      ? Math.max(1, Math.trunc(Number(options.ep)))
      : 1;

  const rawEpId = String(options.episodeId || '').trim();
  const targetEpisodeId =
    rawEpId || (isMovie ? 'movie' : `${targetAnimeId}-ep-${numericEp}`);

  const params = buildAnimeIdentityQueryParams(payload, {
    ep: isMovie ? undefined : numericEp,
    audio: options.audio,
    lang: options.lang,
    server: options.server,
    season: options.season,
  });
  const qs = params.toString();

  return {
    to: `/download/${encodeURIComponent(targetAnimeId)}/${encodeURIComponent(targetEpisodeId)}${qs ? `?${qs}` : ''}`,
    state: {
      anime: payload,
      episodeId: targetEpisodeId,
      ep: isMovie ? 1 : numericEp,
      episodeTitle: options.episodeTitle ? String(options.episodeTitle).trim() : undefined,
      audio: options.audio ? String(options.audio).trim() : undefined,
      lang: options.lang ? String(options.lang).trim() : undefined,
      server: options.server ? String(options.server).trim() : undefined,
      season: options.season ?? undefined,
      resolvedDownloads: Array.isArray(options.resolvedDownloads) ? options.resolvedDownloads : undefined,
    },
  };
}

export function readAnimeIdentityHints(
  locationState: any,
  searchParams: URLSearchParams,
  routeId?: string
): CanonicalAnimePayload | null {
  const stateAnime = locationState?.anime
    ? buildCanonicalAnimePayload(locationState.anime, routeId)
    : null;

  const urlAlId = toPositiveInt(searchParams.get('alId') || searchParams.get('anilistId'));
  const urlMalId = toPositiveInt(searchParams.get('malId'));
  const urlTitle = searchParams.get('title')?.trim() || '';
  const urlType = searchParams.get('type')?.trim() || searchParams.get('format')?.trim() || undefined;
  const urlProvider = searchParams.get('provider')?.trim() || undefined;
  const urlRenimeProvider = searchParams.get('renimeProvider')?.trim() || undefined;
  const urlZanixId = searchParams.get('zanixId')?.trim() || undefined;
  const routeZanixId = routeId && routeId.startsWith('zanix-') ? routeId.slice(6) : undefined;

  if (!stateAnime && !urlAlId && !urlMalId && !urlTitle && !urlProvider && !urlZanixId && !routeZanixId) {
    return null;
  }

  return buildCanonicalAnimePayload(
    {
      ...(stateAnime || {}),
      id: stateAnime?.id || routeId || '',
      anilistId: stateAnime?.anilistId || urlAlId,
      malId: stateAnime?.malId || urlMalId,
      title: stateAnime?.title || urlTitle,
      type: stateAnime?.type || urlType,
      provider: stateAnime?.provider || urlProvider || (routeZanixId ? 'zanix' : undefined),
      renimeProvider: stateAnime?.renimeProvider || urlRenimeProvider,
      zanixId: stateAnime?.zanixId || urlZanixId || routeZanixId,
    },
    routeId
  );
}

export function candidateMatchesLockedIdentity(
  candidate: any,
  locked: CanonicalAnimePayload | null | undefined
): boolean {
  if (!locked) return true;
  if (!candidate) return false;

  const candAlId = toPositiveInt(candidate?.anilistId ?? candidate?.al_id);
  const candMalId = toPositiveInt(candidate?.malId ?? candidate?.mal_id);

  if (locked.anilistId && candAlId && locked.anilistId !== candAlId) {
    return false;
  }
  if (locked.malId && candMalId && locked.malId !== candMalId) {
    return false;
  }
  const normalizeMediaFmt = (rawFmt: unknown): string => {
    const f = String(rawFmt || '').trim().toUpperCase();
    if (!f || f === 'SUB' || f === 'DUB' || f === 'RAW') return '';
    if (f === 'SERIES') return 'TV';
    return f;
  };
  const lockedFmt = normalizeMediaFmt(locked.format || locked.type);
  const candFmt = normalizeMediaFmt(candidate?.format || candidate?.type);
  if (lockedFmt && candFmt && ((lockedFmt === 'MOVIE' && candFmt === 'TV') || (lockedFmt === 'TV' && candFmt === 'MOVIE'))) {
    return false;
  }

  if ((locked.anilistId && candAlId && locked.anilistId === candAlId) || (locked.malId && candMalId && locked.malId === candMalId)) {
    return true;
  }

  const candTitles = [
    candidate?.title,
    candidate?.animeTitle,
    candidate?.name,
    candidate?.englishTitle,
    candidate?.romajiTitle,
    candidate?.jname,
    candidate?.japaneseTitle,
    ...(Array.isArray(candidate?.alternateTitles) ? candidate.alternateTitles : []),
  ].filter((t): t is string => Boolean(t && !isPlaceholderTitle(t)));

  const lockedTitles = [
    locked.title,
    locked.englishTitle,
    locked.romajiTitle,
    locked.japaneseTitle,
    ...(Array.isArray(locked.alternateTitles) ? locked.alternateTitles : []),
  ].filter((t): t is string => Boolean(t && !isPlaceholderTitle(t)));

  if (lockedTitles.length === 0 || candTitles.length === 0) {
    return false;
  }

  return candTitles.some((ct) =>
    titlesMatchAny(ct, lockedTitles, {
      formatA: candidate?.type || candidate?.format,
      formatB: locked.type || locked.format,
    })
  );
}

export function mergeWithLockedAnimeIdentity<T extends Record<string, any>>(
  locked: CanonicalAnimePayload | null,
  incoming: T | null | undefined
): T {
  if (!locked) return (incoming || {}) as T;
  if (!incoming) return locked as unknown as T;

  if (!candidateMatchesLockedIdentity(incoming, locked)) {
    return {
      ...incoming,
      id: locked.id || incoming.id,
      anilistId: locked.anilistId ?? incoming.anilistId,
      malId: locked.malId ?? incoming.malId,
      title: locked.title || incoming.title,
      englishTitle: locked.englishTitle || incoming.englishTitle,
      romajiTitle: locked.romajiTitle || incoming.romajiTitle,
      japaneseTitle: locked.japaneseTitle || incoming.japaneseTitle,
      alternateTitles: locked.alternateTitles || incoming.alternateTitles,
      poster: locked.poster || incoming.poster,
      banner: locked.banner || incoming.banner,
      type: locked.type || incoming.type,
      format: locked.format || incoming.format,
    };
  }

  const mergedAlts = Array.from(
    new Set(
      [
        ...(Array.isArray(locked.alternateTitles) ? locked.alternateTitles : []),
        ...(Array.isArray(incoming.alternateTitles) ? incoming.alternateTitles : []),
        incoming.englishTitle,
        incoming.romajiTitle,
        incoming.japaneseTitle,
        locked.englishTitle,
        locked.romajiTitle,
        locked.japaneseTitle,
      ].filter((t): t is string => typeof t === 'string' && !isPlaceholderTitle(t))
    )
  );

  return {
    ...incoming,
    id: locked.id || incoming.id,
    anilistId: locked.anilistId || toPositiveInt(incoming.anilistId) || undefined,
    malId: locked.malId || toPositiveInt(incoming.malId) || undefined,
    title: (!isPlaceholderTitle(incoming.title) ? incoming.title : '') || locked.title,
    englishTitle: incoming.englishTitle || locked.englishTitle,
    romajiTitle: incoming.romajiTitle || locked.romajiTitle,
    japaneseTitle: incoming.japaneseTitle || locked.japaneseTitle,
    alternateTitles: mergedAlts.length > 0 ? mergedAlts : undefined,
    poster: incoming.poster || locked.poster,
    banner: incoming.banner || locked.banner || incoming.poster || locked.poster,
    type: incoming.type || locked.type,
    format: incoming.format || locked.format,
  };
}
