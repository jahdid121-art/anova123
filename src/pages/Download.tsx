import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Download as DownloadIcon,
  FileDown,
  FileVideo,
  Film,
  HardDriveDownload,
  Layers,
  Loader2,
  Mic,
  RefreshCw,
  ShieldCheck,
  Subtitles,
  Tv,
  AlertCircle,
} from 'lucide-react';
import { api, apiCache, fallbackAnimes, sanitizePosterUrl } from '../lib/api';
import {
  buildAnimeWatchRoute,
  candidateMatchesLockedIdentity,
  mergeWithLockedAnimeIdentity,
  readAnimeIdentityHints,
  type CanonicalAnimePayload,
} from '../lib/animeNavigation';
import {
  collectAndClassifyEpisodeDownloads,
  DOWNLOAD_NOT_AVAILABLE_LABEL,
  EMPTY_DOWNLOADS_MESSAGE,
  extractSeasonBadgeText,
  formatFileSize,
  parseEpisodeNumberFromId,
  triggerAnovaDirectDownload,
  type ClassifiedDownloadLink,
  type DownloadTrack,
  type RawDownloadCandidate,
} from '../lib/downloadUtils';
import { cn } from '../lib/utils';

interface DownloadRouteState {
  anime?: CanonicalAnimePayload;
  episodeId?: string;
  ep?: number;
  episodeTitle?: string;
  audio?: string;
  lang?: string;
  server?: string;
  season?: string | number;
  resolvedDownloads?: RawDownloadCandidate[];
}

interface CardDownloadState {
  phase: 'idle' | 'verifying' | 'downloading' | 'started' | 'completed' | 'error';
  percent?: number;
  loadedBytes?: number;
  totalBytes?: number;
  message?: string;
  filename?: string;
  sizeBytes?: number;
  quality?: string;
}

const TRACK_META: Record<
  DownloadTrack,
  {
    label: string;
    subtitle: string;
    Icon: React.ComponentType<{ size?: number; className?: string }>;
  }
> = {
  SUB: {
    label: 'SUB',
    subtitle: 'Subtitled Video File',
    Icon: Subtitles,
  },
  HSUB: {
    label: 'HSUB',
    subtitle: 'Hard-Subbed Video File',
    Icon: Layers,
  },
  DUB: {
    label: 'DUB',
    subtitle: 'Dubbed Audio Video File',
    Icon: Mic,
  },
};

function cleanDisplayText(val?: string | null): string {
  const s = String(val || '').trim();
  if (!s) return '';
  if (/^(?:unknown|untitled|n\/a|none|null|undefined)$/i.test(s)) return '';
  return s;
}

export function Download() {
  const { animeId = '', episodeId = '' } = useParams<{ animeId: string; episodeId: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const routeState = (location.state || {}) as DownloadRouteState;

  const identityHints = useMemo(
    () => readAnimeIdentityHints(location.state, searchParams, animeId),
    [location.state, searchParams, animeId]
  );

  const lockedIdentityRef = useRef<CanonicalAnimePayload | null>(identityHints);
  const currentKeyRef = useRef(`${animeId}::${episodeId}`);
  if (currentKeyRef.current !== `${animeId}::${episodeId}`) {
    currentKeyRef.current = `${animeId}::${episodeId}`;
    lockedIdentityRef.current = identityHints;
  } else if (identityHints && !lockedIdentityRef.current) {
    lockedIdentityRef.current = identityHints;
  }

  const [anime, setAnime] = useState<any>(() => {
    const cached =
      (animeId && (apiCache.get(`anime_info_av_${animeId}`) || apiCache.get(`anime_info_${animeId}`))) ||
      null;
    const matchedCached =
      cached && candidateMatchesLockedIdentity(cached, identityHints) ? cached : null;
    const matchedFallback =
      fallbackAnimes.find(
        (a) => String(a.id) === String(animeId) && candidateMatchesLockedIdentity(a, identityHints)
      ) || null;
    const base = matchedCached || matchedFallback || routeState.anime || identityHints;
    return base ? mergeWithLockedAnimeIdentity(identityHints, base) : null;
  });

  const [episodeData, setEpisodeData] = useState<any>(() => {
    const cachedEps =
      (animeId && (apiCache.get(`episodes_av_${animeId}`) || apiCache.get(`episodes_${animeId}`))) ||
      null;
    if (Array.isArray(cachedEps)) {
      const hintFmt = String(
        routeState.anime?.format || routeState.anime?.type || identityHints?.format || identityHints?.type || ''
      ).toLowerCase();
      const hintMovie = hintFmt.includes('movie') || episodeId.toLowerCase() === 'movie';
      const targetEp = parseEpisodeNumberFromId(
        episodeId,
        routeState.ep ?? searchParams.get('ep'),
        hintMovie
      );
      return (
        cachedEps.find((ep: any) => String(ep?.id || '') === String(episodeId)) ||
        cachedEps.find(
          (ep: any) => Number(ep?.number ?? ep?.episodeNumber) === targetEp
        ) ||
        null
      );
    }
    return null;
  });

  const [verifiedDownloadsPayload, setVerifiedDownloadsPayload] = useState<any>(null);
  const [resolvedExtraDownloads] = useState<RawDownloadCandidate[]>(() =>
    Array.isArray(routeState.resolvedDownloads) ? routeState.resolvedDownloads : []
  );
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [posterFailed, setPosterFailed] = useState<boolean>(false);
  const [downloadStates, setDownloadStates] = useState<Record<string, CardDownloadState>>({});
  const activeControllersRef = useRef<Record<string, AbortController>>({});

  const isMovie = useMemo(() => {
    const fmt = String(
      anime?.format ||
        anime?.type ||
        identityHints?.format ||
        identityHints?.type ||
        ''
    ).toLowerCase();
    return fmt.includes('movie') || episodeId.toLowerCase() === 'movie';
  }, [anime?.format, anime?.type, identityHints?.format, identityHints?.type, episodeId]);

  const episodeNumber = useMemo(
    () =>
      parseEpisodeNumberFromId(
        episodeId,
        routeState.ep ?? searchParams.get('ep'),
        isMovie
      ),
    [episodeId, routeState.ep, searchParams, isMovie]
  );

  const requestedAudioParam = (
    routeState.audio ||
    searchParams.get('audio') ||
    searchParams.get('type') ||
    ''
  )
    .trim()
    .toLowerCase();
  const requestedLangParam = (routeState.lang || searchParams.get('lang') || '').trim().toLowerCase();
  const requestedServerParam = (routeState.server || searchParams.get('server') || '').trim();

  const initialPreferredTrack: DownloadTrack =
    requestedAudioParam === 'hsub' || requestedAudioParam === 'hardsub'
      ? 'HSUB'
      : requestedAudioParam === 'dub' ||
        (requestedLangParam && requestedLangParam !== 'japanese' && requestedLangParam !== 'sub')
      ? 'DUB'
      : 'SUB';

  const [selectedTrack, setSelectedTrack] = useState<DownloadTrack>(initialPreferredTrack);
  const userToggledTrackRef = useRef<boolean>(false);

  useEffect(() => {
    userToggledTrackRef.current = false;
    setSelectedTrack(initialPreferredTrack);
    setPosterFailed(false);
    setDownloadStates({});
    return () => {
      Object.values(activeControllersRef.current).forEach((c) => {
        try {
          c.abort();
        } catch {}
      });
      activeControllersRef.current = {};
    };
  }, [animeId, episodeId, initialPreferredTrack]);

  // Fetch canonical anime metadata, episode list, and live-verified downloadable files
  useEffect(() => {
    if (!animeId) {
      setIsLoading(false);
      return;
    }

    let active = true;
    const ctrl = new AbortController();
    setIsLoading(true);
    setVerifiedDownloadsPayload(null);

    const run = async () => {
      try {
        const hints = lockedIdentityRef.current;
        const [infoRes, epsRes] = await Promise.all([
          api.animeInfo(animeId, hints || undefined).catch(() => null),
          api.episodes(animeId, hints || undefined).catch(() => []),
        ]);

        if (!active || ctrl.signal.aborted) return;

        let mergedAnime = anime;
        if (infoRes && candidateMatchesLockedIdentity(infoRes, hints)) {
          mergedAnime = mergeWithLockedAnimeIdentity(hints, infoRes);
          setAnime(mergedAnime);
        } else if (hints) {
          mergedAnime = hints;
          setAnime(hints);
        }

        const resolvedEps = Array.isArray(epsRes) ? epsRes : [];
        const resolvedIsMovie =
          String(mergedAnime?.format || mergedAnime?.type || '').toLowerCase().includes('movie') ||
          episodeId.toLowerCase() === 'movie';
        const targetEpNum = parseEpisodeNumberFromId(
          episodeId,
          routeState.ep ?? searchParams.get('ep'),
          resolvedIsMovie
        );

        const matchedEp =
          resolvedEps.find((ep: any) => String(ep?.id || '') === String(episodeId)) ||
          resolvedEps.find(
            (ep: any) => Number(ep?.number ?? ep?.episodeNumber) === targetEpNum
          ) ||
          null;

        if (matchedEp) {
          setEpisodeData(matchedEp);
        }

        const lookupTitle =
          cleanDisplayText(mergedAnime?.title) ||
          cleanDisplayText(mergedAnime?.englishTitle) ||
          cleanDisplayText(mergedAnime?.romajiTitle) ||
          cleanDisplayText(hints?.title) ||
          '';

        const aliasList = Array.from(
          new Set(
            [
              mergedAnime?.englishTitle,
              mergedAnime?.romajiTitle,
              mergedAnime?.japaneseTitle,
              ...(Array.isArray(mergedAnime?.alternateTitles) ? mergedAnime.alternateTitles : []),
              hints?.englishTitle,
              hints?.romajiTitle,
              hints?.japaneseTitle,
              ...(Array.isArray(hints?.alternateTitles) ? hints.alternateTitles : []),
            ].filter((t): t is string => Boolean(t && cleanDisplayText(t)))
          )
        );

        const dlRes = await api
          .getAniVaultEpisodeDownloads(
            {
              id: animeId,
              title: lookupTitle,
              ep: targetEpNum,
              malId: mergedAnime?.malId ?? hints?.malId,
              anilistId: mergedAnime?.anilistId ?? hints?.anilistId,
              format: mergedAnime?.format || mergedAnime?.type || hints?.format || hints?.type,
              aliases: aliasList,
            },
            { signal: ctrl.signal }
          )
          .catch(() => null);

        if (!active || ctrl.signal.aborted) return;

        if (dlRes && dlRes.success) {
          setVerifiedDownloadsPayload(dlRes);

          // Enforce authoritative AniList/MAL canonical identity from verified backend resolution
          const backendIdentityCand = {
            anilistId: dlRes.anilistId,
            malId: dlRes.malId,
            title: dlRes.animeTitle || dlRes.englishTitle,
            englishTitle: dlRes.englishTitle,
            romajiTitle: dlRes.romajiTitle,
            japaneseTitle: dlRes.japaneseTitle,
            format: dlRes.format,
          };

          setAnime((prev: any) => {
            const prevMatchesHints = prev ? candidateMatchesLockedIdentity(prev, hints) : false;
            const base = prevMatchesHints ? prev : hints || {};
            const backendMatchesBase = candidateMatchesLockedIdentity(backendIdentityCand, hints || base);
            if (!backendMatchesBase && hints?.title) {
              return base;
            }
            return {
              ...base,
              title: cleanDisplayText(dlRes.animeTitle) || base.title || undefined,
              anilistId: base.anilistId || dlRes.anilistId || undefined,
              malId: base.malId || dlRes.malId || undefined,
              englishTitle: cleanDisplayText(dlRes.englishTitle) || base.englishTitle || undefined,
              romajiTitle: cleanDisplayText(dlRes.romajiTitle) || base.romajiTitle || undefined,
              japaneseTitle: cleanDisplayText(dlRes.japaneseTitle) || base.japaneseTitle || undefined,
              format: dlRes.format || base.format || undefined,
            };
          });
        }
      } finally {
        if (active && !ctrl.signal.aborted) {
          setIsLoading(false);
        }
      }
    };

    run();

    return () => {
      active = false;
      ctrl.abort();
    };
  }, [animeId, episodeId]);

  const collected = useMemo(
    () =>
      collectAndClassifyEpisodeDownloads({
        verifiedDownloadsPayload,
        episodeData,
        resolvedDownloads: resolvedExtraDownloads,
      }),
    [verifiedDownloadsPayload, episodeData, resolvedExtraDownloads]
  );

  // Sync selected track automatically to an available track unless user clicked manually
  useEffect(() => {
    if (userToggledTrackRef.current) return;
    if (collected.byTrack[selectedTrack].length > 0) return;

    if (collected.byTrack[initialPreferredTrack].length > 0) {
      setSelectedTrack(initialPreferredTrack);
      return;
    }

    const firstAvailable = collected.tracks.find((t) => t.available);
    if (firstAvailable) {
      setSelectedTrack(firstAvailable.track);
    }
  }, [collected, initialPreferredTrack, selectedTrack]);

  const activeTrackLinks: ClassifiedDownloadLink[] = collected.byTrack[selectedTrack] || [];

  const backToPlayerRoute = useMemo(
    () =>
      buildAnimeWatchRoute(anime || identityHints || { id: animeId }, {
        id: animeId,
        ep: isMovie ? 1 : episodeNumber,
        audio: requestedAudioParam || (selectedTrack === 'DUB' ? 'dub' : 'sub'),
        lang: requestedLangParam || undefined,
        server: requestedServerParam || undefined,
      }),
    [
      anime,
      identityHints,
      animeId,
      isMovie,
      episodeNumber,
      requestedAudioParam,
      selectedTrack,
      requestedLangParam,
      requestedServerParam,
    ]
  );

  const primaryTitle =
    cleanDisplayText(anime?.englishTitle) ||
    cleanDisplayText(anime?.title) ||
    cleanDisplayText(anime?.romajiTitle) ||
    cleanDisplayText(identityHints?.title) ||
    'Anime Episode';

  useEffect(() => {
    if (primaryTitle && primaryTitle !== 'Anime Episode') {
      document.title = `${primaryTitle} ${isMovie ? '(Movie)' : `Ep ${episodeNumber}`} — Download | AnOvA`;
    } else {
      document.title = 'Downloads | AnOvA';
    }
  }, [primaryTitle, isMovie, episodeNumber]);

  const japaneseTitle = cleanDisplayText(anime?.japaneseTitle);
  const romajiTitle = cleanDisplayText(anime?.romajiTitle);
  const showRomaji =
    Boolean(romajiTitle) &&
    romajiTitle.toLowerCase() !== primaryTitle.toLowerCase() &&
    romajiTitle !== japaneseTitle;

  const rawEpisodeTitle = cleanDisplayText(
    episodeData?.title || routeState.episodeTitle
  );
  const hasDistinctEpisodeTitle =
    Boolean(rawEpisodeTitle) &&
    !/^full\s*movie$/i.test(rawEpisodeTitle) &&
    !/^episode\s*\d+$/i.test(rawEpisodeTitle) &&
    rawEpisodeTitle.toLowerCase() !== primaryTitle.toLowerCase();

  const posterUrl = sanitizePosterUrl(
    anime?.poster || identityHints?.poster,
    primaryTitle,
    animeId
  );

  const malId = anime?.malId || identityHints?.malId;
  const anilistId = anime?.anilistId || identityHints?.anilistId;
  const seasonBadge = extractSeasonBadgeText(anime || { season: routeState.season || searchParams.get('season') });
  const releaseYear = anime?.releaseYear || anime?.year;
  const formatLabel = cleanDisplayText(anime?.format || anime?.type || (isMovie ? 'Movie' : 'TV'));

  const handleStartDownload = async (item: ClassifiedDownloadLink) => {
    const prevPhase = downloadStates[item.id]?.phase;
    if (activeControllersRef.current[item.id]) {
      try {
        activeControllersRef.current[item.id].abort();
      } catch {}
    }
    const controller = new AbortController();
    activeControllersRef.current[item.id] = controller;

    await triggerAnovaDirectDownload(item, {
      ep: episodeNumber,
      isMovie,
      forceReverify: prevPhase === 'error',
      signal: controller.signal,
      verifyLink: (payload) =>
        api.verifyAniVaultDownloadLink(payload, { signal: controller.signal }),
      onStateChange: (nextState) => {
        setDownloadStates((prev) => ({
          ...prev,
          [item.id]: nextState,
        }));
      },
    });
  };

  const firstOtherAvailableTrack = collected.tracks.find(
    (t) => t.available && t.track !== selectedTrack
  );

  return (
    <div className="relative min-h-screen bg-[#05070D] text-white overflow-x-hidden selection:bg-[#1677FF] selection:text-white">
      {/* Subtle Galaxy Nebula Atmosphere */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div
          className="absolute -top-40 left-1/2 -translate-x-1/2 w-[920px] h-[440px] rounded-full opacity-25 blur-3xl"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(22,119,255,0.45) 0%, rgba(54,197,255,0.22) 42%, rgba(5,7,13,0) 75%)',
          }}
        />
        <div
          className="absolute bottom-[-120px] right-[-100px] w-[520px] h-[360px] rounded-full opacity-15 blur-3xl"
          style={{
            background:
              'radial-gradient(circle at center, rgba(54,197,255,0.38) 0%, rgba(5,7,13,0) 72%)',
          }}
        />
      </div>

      {/* Compact Top Bar Header */}
      <header className="relative z-10 border-b border-[#1677FF]/20 bg-[#05070D]/90 backdrop-blur-xl">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 sm:h-[72px] flex items-center justify-between gap-3">
          <Link
            to="/home"
            className="flex items-center gap-2.5 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#36C5FF] rounded-xl pr-2"
          >
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-[#1677FF] via-[#2795FF] to-[#36C5FF] p-[1.5px] shadow-[0_0_18px_rgba(54,197,255,0.35)] group-hover:scale-105 transition-transform duration-200 motion-reduce:transition-none">
              <div className="w-full h-full bg-[#05070D] rounded-[10px] flex items-center justify-center">
                <span className="font-black text-transparent bg-clip-text bg-gradient-to-r from-[#60A5FA] via-[#36C5FF] to-[#9EE7FF] text-lg select-none leading-none">
                  A
                </span>
              </div>
            </div>
            <div className="flex flex-col leading-none">
              <span className="text-lg sm:text-xl font-black tracking-tight text-white">
                AnOvA<span className="text-[#36C5FF]">.</span>
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#8EA4C8]">
                Native Downloads
              </span>
            </div>
          </Link>

          <button
            type="button"
            data-testid="back-to-player-btn"
            onClick={() => navigate(backToPlayerRoute.to, { state: backToPlayerRoute.state })}
            className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1425] hover:bg-[#12203B] border border-[#1677FF]/40 hover:border-[#36C5FF]/70 text-xs sm:text-sm font-bold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(22,119,255,0.18)] hover:shadow-[0_0_24px_rgba(54,197,255,0.35)] active:scale-[0.98] transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#36C5FF] motion-reduce:transition-none shrink-0"
          >
            <ArrowLeft size={16} className="text-[#36C5FF] shrink-0" />
            <span>Back to Player</span>
          </button>
        </div>
      </header>

      {/* Main Centered Content Container */}
      <main className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 pt-6 sm:pt-9 pb-14 space-y-6 sm:space-y-8">
        {/* Page Title Block */}
        <section className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-[11px] sm:text-xs font-bold uppercase tracking-[0.26em] text-[#36C5FF]">
            <HardDriveDownload size={14} className="shrink-0" />
            <span>DOWNLOADS</span>
          </div>
          <h1
            className="text-2xl sm:text-4xl font-black tracking-tight uppercase text-transparent bg-clip-text bg-gradient-to-r from-white via-[#B8E6FF] to-[#36C5FF] drop-shadow-[0_0_22px_rgba(54,197,255,0.28)]"
          >
            GRAB YOUR FILES.
          </h1>
          <p className="text-xs sm:text-sm text-[#8EA4C8] max-w-2xl">
            Verified direct episode video files for your selected track — downloads start directly on AnOvA.
          </p>
        </section>

        {/* Episode Information Card */}
        <section
          aria-label="Episode Information"
          className="rounded-2xl bg-[#0B1425]/95 border border-[#1677FF]/25 shadow-[0_20px_50px_rgba(0,10,32,0.75)] p-4 sm:p-6 backdrop-blur-xl"
        >
          <div className="flex flex-col sm:flex-row gap-4 sm:gap-6 items-start">
            {/* Poster */}
            <div className="w-28 sm:w-36 aspect-[2/3] rounded-xl overflow-hidden bg-[#070E1C] border border-white/10 shrink-0 shadow-lg mx-auto sm:mx-0">
              {posterUrl && !posterFailed ? (
                <img
                  src={posterUrl}
                  alt={primaryTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setPosterFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-[#0E1B34] to-[#070D1A] text-[#36C5FF] p-3 text-center">
                  {isMovie ? <Film size={24} /> : <Tv size={24} />}
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#8EA4C8] line-clamp-2">
                    {primaryTitle}
                  </span>
                </div>
              )}
            </div>

            {/* Metadata */}
            <div className="flex-1 min-w-0 w-full space-y-3 text-center sm:text-left">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.22em] text-[#36C5FF]">
                  {isMovie ? 'MOVIE' : 'EPISODE'}
                </span>

                {isMovie ? (
                  <span
                    data-testid="download-movie-badge"
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-[#1677FF]/20 border border-[#36C5FF]/40 text-[11px] font-extrabold uppercase tracking-wider text-[#36C5FF]"
                  >
                    <Film size={11} />
                    Movie
                  </span>
                ) : (
                  formatLabel && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-white/5 border border-white/10 text-[11px] font-bold uppercase tracking-wider text-[#B6C7E3]">
                      {formatLabel}
                    </span>
                  )
                )}

                {seasonBadge && (
                  <span
                    data-testid="download-season-badge"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#1677FF]/15 border border-[#1677FF]/35 text-[11px] font-bold uppercase tracking-wider text-[#8CC8FF]"
                  >
                    {seasonBadge}
                  </span>
                )}

                {releaseYear && (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-white/5 border border-white/10 text-[11px] font-semibold tabular-nums text-[#8EA4C8]">
                    {releaseYear}
                  </span>
                )}
              </div>

              {/* Titles */}
              <div className="space-y-1">
                {japaneseTitle && (
                  <p
                    data-testid="download-japanese-title"
                    className="text-xs sm:text-sm font-medium text-[#8EA4C8] tracking-wide"
                  >
                    {japaneseTitle}
                  </p>
                )}
                <h2
                  data-testid="download-primary-title"
                  className="text-xl sm:text-2xl font-black tracking-tight text-white uppercase break-words"
                >
                  {primaryTitle}
                </h2>
                {showRomaji && (
                  <p
                    data-testid="download-romaji-title"
                    className="text-xs sm:text-sm font-medium text-[#9DB3D6]"
                  >
                    {romajiTitle}
                  </p>
                )}
              </div>

              {/* Selected Episode Number & Title (NEVER show "Episode 1" for a Movie) */}
              <div className="pt-1 flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                <span
                  data-testid="download-episode-heading"
                  className="text-sm sm:text-base font-extrabold text-[#36C5FF] tabular-nums"
                >
                  {isMovie ? 'Full Movie' : `Episode ${episodeNumber}`}
                </span>
                {hasDistinctEpisodeTitle && (
                  <span className="text-sm text-[#B6C7E3] font-medium">
                    — {rawEpisodeTitle}
                  </span>
                )}
              </div>

              {/* Canonical IDs (Strictly shown only when actually present) */}
              {(malId || anilistId) && (
                <div className="pt-1 flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  {malId && (
                    <span
                      data-testid="download-mal-id"
                      className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#070E1C] border border-[#1677FF]/30 text-xs font-bold tabular-nums text-[#B8D8FF]"
                    >
                      MAL #{malId}
                    </span>
                  )}
                  {anilistId && (
                    <span
                      data-testid="download-anilist-id"
                      className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#070E1C] border border-[#36C5FF]/25 text-xs font-bold tabular-nums text-[#9EE7FF]"
                    >
                      AniList #{anilistId}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* TRACK Selection Section */}
        <section aria-label="Track Selection" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-[0.22em] text-[#8EA4C8]">
              TRACK
            </h2>
            {!isLoading && collected.allLinks.length > 0 && (
              <span className="text-xs font-medium text-[#8EA4C8] tabular-nums">
                {collected.allLinks.length} verified{' '}
                {collected.allLinks.length === 1 ? 'file' : 'files'}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {collected.tracks.map(({ track, available, count }) => {
              const meta = TRACK_META[track];
              const Icon = meta.Icon;
              const isSelected = selectedTrack === track;

              return (
                <button
                  key={track}
                  type="button"
                  data-testid={`track-tab-${track}`}
                  data-available={available ? 'true' : 'false'}
                  aria-pressed={isSelected}
                  onClick={() => {
                    userToggledTrackRef.current = true;
                    setSelectedTrack(track);
                  }}
                  className={cn(
                    'min-h-[64px] w-full rounded-xl border p-3.5 text-left transition-all flex items-center justify-between gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#36C5FF] motion-reduce:transition-none',
                    available
                      ? isSelected
                        ? 'bg-[#1677FF]/18 border-[#36C5FF] shadow-[0_0_24px_rgba(22,119,255,0.28)]'
                        : 'bg-[#0B1425] border-[#1677FF]/25 hover:border-[#36C5FF]/60 hover:bg-[#0F1B33] active:scale-[0.99]'
                      : isSelected
                      ? 'bg-[#091121] border-[#1677FF]/35 opacity-85'
                      : 'bg-[#080F1D]/70 border-white/5 opacity-60 hover:opacity-80'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'w-10 h-10 rounded-lg flex items-center justify-center border shrink-0',
                        available
                          ? isSelected
                            ? 'bg-[#1677FF] border-[#36C5FF]/70 text-white'
                            : 'bg-[#070E1C] border-[#1677FF]/30 text-[#36C5FF]'
                          : 'bg-[#060B16] border-white/10 text-[#5B6E8E]'
                      )}
                    >
                      <Icon size={18} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'text-sm font-black tracking-wide',
                            available ? 'text-white' : 'text-[#8EA4C8]'
                          )}
                        >
                          {meta.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#8EA4C8] truncate">
                        {available ? meta.subtitle : DOWNLOAD_NOT_AVAILABLE_LABEL}
                      </p>
                    </div>
                  </div>

                  <span
                    className={cn(
                      'px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider tabular-nums shrink-0 border',
                      available
                        ? isSelected
                          ? 'bg-[#36C5FF]/20 border-[#36C5FF]/60 text-[#9EE7FF]'
                          : 'bg-[#070E1C] border-white/10 text-[#B6C7E3]'
                        : 'bg-transparent border-white/10 text-[#6E82A6]'
                    )}
                  >
                    {available ? `${count} ${count === 1 ? 'file' : 'files'}` : 'Not Available'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* VERIFIED DIRECT DOWNLOADS Section */}
        <section aria-label="Direct Episode Downloads" className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-[0.22em] text-[#8EA4C8]">
              DIRECT EPISODE FILES
            </h2>
            {!isLoading && activeTrackLinks.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#36C5FF]">
                <ShieldCheck size={14} />
                <span>{selectedTrack} Verified Direct Download</span>
              </span>
            )}
          </div>

          {isLoading && collected.allLinks.length === 0 ? (
            <div
              data-testid="downloads-loading-state"
              className="rounded-2xl bg-[#0B1425] border border-[#1677FF]/25 p-8 flex flex-col items-center justify-center gap-3 text-center"
            >
              <Loader2 size={24} className="text-[#36C5FF] animate-spin" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-white">
                  Checking AnOvA download APIs...
                </p>
                <p className="text-xs text-[#8EA4C8]">
                  Verifying genuine downloadable video files for {primaryTitle}.
                </p>
              </div>
            </div>
          ) : activeTrackLinks.length > 0 ? (
            <div className="space-y-3" data-testid="download-links-list">
              {activeTrackLinks.map((item) => {
                const dlState = downloadStates[item.id] || { phase: 'idle' };
                const activeFilename = dlState.filename || item.filename;
                const activeQuality = dlState.quality || item.quality;
                const activeSizeText =
                  formatFileSize(dlState.sizeBytes) || item.fileSizeText;
                const isBusy =
                  dlState.phase === 'verifying' || dlState.phase === 'downloading';

                return (
                  <article
                    key={item.id}
                    data-testid={`download-card-${item.indexLabel}`}
                    className="group rounded-2xl bg-[#0B1425] hover:bg-[#0E1A30] border border-[#1677FF]/25 hover:border-[#36C5FF]/60 p-4 sm:p-5 transition-all shadow-[0_12px_32px_rgba(0,10,32,0.55)] hover:shadow-[0_14px_36px_rgba(22,119,255,0.2)] motion-reduce:transition-none space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start sm:items-center gap-3.5 sm:gap-4 min-w-0">
                        {/* Numbered Index Badge */}
                        <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-[#070E1C] border border-[#1677FF]/35 group-hover:border-[#36C5FF]/60 flex items-center justify-center shrink-0 transition-colors">
                          <span className="text-base sm:text-lg font-black tabular-nums text-[#36C5FF]">
                            {item.indexLabel}
                          </span>
                        </div>

                        {/* Server & Verified File Metadata */}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base sm:text-lg font-bold text-white truncate">
                              {item.serverName}
                            </h3>

                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border shrink-0 bg-[#1677FF]/20 border-[#36C5FF]/45 text-[#9EE7FF]">
                              <FileDown size={11} />
                              Verified MP4 File
                            </span>

                            {activeQuality && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border border-[#36C5FF]/35 bg-[#070E1C] text-[#36C5FF]">
                                {activeQuality}
                              </span>
                            )}

                            {activeSizeText && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold tabular-nums border border-white/10 bg-white/5 text-[#B8D8FF]">
                                {activeSizeText}
                              </span>
                            )}
                          </div>

                          {activeFilename && (
                            <p
                              data-testid={`download-filename-${item.indexLabel}`}
                              className="text-xs font-mono text-[#B6C7E3] break-all flex items-center gap-1.5"
                            >
                              <FileVideo size={13} className="text-[#36C5FF] shrink-0" />
                              <span>{activeFilename}</span>
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#8EA4C8]">
                            {item.fileInfo && <span>{item.fileInfo}</span>}
                            {item.sourceApi && (
                              <span className="text-[#6F89B0]">
                                Source: {item.sourceApi}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Native AnOvA Download Action Button */}
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`download-action-${item.indexLabel}`}
                        onClick={() => handleStartDownload(item)}
                        className={cn(
                          'min-h-[44px] w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-extrabold text-xs sm:text-sm uppercase tracking-wider transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white motion-reduce:transition-none',
                          dlState.phase === 'error'
                            ? 'bg-[#1677FF]/90 hover:bg-[#1677FF] text-white border border-red-400/50'
                            : 'bg-gradient-to-r from-[#1677FF] to-[#36C5FF] hover:brightness-110 text-white shadow-[0_0_22px_rgba(22,119,255,0.4)] hover:shadow-[0_0_28px_rgba(54,197,255,0.55)] active:scale-[0.98]',
                          isBusy && 'opacity-80 cursor-wait'
                        )}
                      >
                        {dlState.phase === 'verifying' ? (
                          <>
                            <Loader2 size={16} className="animate-spin" />
                            <span>VERIFYING...</span>
                          </>
                        ) : dlState.phase === 'downloading' ? (
                          <>
                            <Loader2 size={16} className="animate-spin" />
                            <span>
                              {dlState.percent !== undefined
                                ? `DOWNLOADING ${dlState.percent}%`
                                : 'DOWNLOADING...'}
                            </span>
                          </>
                        ) : dlState.phase === 'error' ? (
                          <>
                            <RefreshCw size={15} />
                            <span>RETRY DOWNLOAD</span>
                          </>
                        ) : (
                          <>
                            <DownloadIcon size={16} />
                            <span>DOWNLOAD NOW</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Inline Download Status / Progress Bar (stays right on AnOvA) */}
                    {dlState.phase !== 'idle' && (
                      <div
                        data-testid={`download-status-${item.indexLabel}`}
                        className={cn(
                          'rounded-xl border px-3.5 py-2.5 text-xs space-y-2',
                          dlState.phase === 'error'
                            ? 'bg-red-950/35 border-red-500/35 text-red-200'
                            : dlState.phase === 'completed' || dlState.phase === 'started'
                            ? 'bg-[#071529] border-[#36C5FF]/40 text-[#B8E6FF]'
                            : 'bg-[#070E1C] border-[#1677FF]/35 text-[#B6C7E3]'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {dlState.phase === 'error' ? (
                              <AlertCircle size={14} className="text-red-400 shrink-0" />
                            ) : dlState.phase === 'completed' || dlState.phase === 'started' ? (
                              <CheckCircle2 size={14} className="text-[#36C5FF] shrink-0" />
                            ) : (
                              <Loader2 size={14} className="text-[#36C5FF] animate-spin shrink-0" />
                            )}
                            <span className="leading-snug">{dlState.message}</span>
                          </div>
                          {dlState.phase === 'downloading' && dlState.percent !== undefined && (
                            <span className="font-bold tabular-nums text-[#36C5FF] shrink-0">
                              {dlState.percent}%
                            </span>
                          )}
                        </div>

                        {dlState.phase === 'downloading' && (
                          <div className="w-full h-1.5 rounded-full bg-[#05070D] overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-[#1677FF] to-[#36C5FF] transition-all duration-150"
                              style={{ width: `${dlState.percent ?? 15}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div
              data-testid="downloads-empty-state"
              className="rounded-2xl bg-[#0B1425] border border-[#1677FF]/25 p-7 sm:p-10 text-center space-y-4"
            >
              <div className="w-12 h-12 rounded-xl bg-[#070E1C] border border-[#1677FF]/30 flex items-center justify-center mx-auto text-[#36C5FF]">
                <AlertCircle size={22} />
              </div>
              <div className="space-y-1.5 max-w-lg mx-auto">
                <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#36C5FF]">
                  {DOWNLOAD_NOT_AVAILABLE_LABEL}
                </p>
                <p className="text-sm sm:text-base font-bold text-white">
                  {selectedTrack} track has no direct downloadable file for this episode.
                </p>
                <p className="text-xs text-[#8EA4C8]">
                  {EMPTY_DOWNLOADS_MESSAGE} Streaming-only HLS (.m3u8), DASH (.mpd), embedded players, and external redirect websites are excluded.
                </p>
              </div>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-3">
                {firstOtherAvailableTrack && (
                  <button
                    type="button"
                    onClick={() => {
                      userToggledTrackRef.current = true;
                      setSelectedTrack(firstOtherAvailableTrack.track);
                    }}
                    className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#1677FF] to-[#36C5FF] hover:brightness-110 text-white text-xs sm:text-sm font-extrabold uppercase tracking-wider transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    <DownloadIcon size={15} />
                    <span>Switch to {firstOtherAvailableTrack.track}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate(backToPlayerRoute.to, { state: backToPlayerRoute.state })}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#070E1C] hover:bg-[#12203B] border border-[#1677FF]/40 text-white text-xs sm:text-sm font-bold uppercase tracking-wider transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#36C5FF]"
                >
                  <ArrowLeft size={15} className="text-[#36C5FF]" />
                  <span>Back to Player</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
export default Download;
