// @ts-nocheck
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, apiCache, fallbackAnimes, prefetchAnime, sanitizePosterUrl, sanitizeBannerUrl } from '../lib/api';
import {
  readAnimeIdentityHints,
  mergeWithLockedAnimeIdentity,
  candidateMatchesLockedIdentity,
  buildAnimeDetailRoute,
  buildAnimeWatchRoute,
  buildAnimeIdentityQueryParams,
} from '../lib/animeNavigation';
import { cleanAnimeTitleForDisplay } from '../lib/animeImportSystem';
import { formatDisplayLabel, normalizeAnimeFormat } from '../lib/animeMatch';
import { Play, Heart, Layers, Star, ArrowLeft, Calendar, Film, Shield, BookOpen, MessageSquare, Volume2 } from 'lucide-react';
import { useAppStore } from '../store';
import { CommentSystem } from '../components/CommentSystem';
import { RealLoaderOverlay } from '../components/RealLoaderOverlay';
import { AnimeLowerSections } from '../components/AnimeLowerSections';
import { startTopLoading, finishTopLoading, preloadAnimeMedia } from '../lib/topLoadingManager';
import { isInvalidImage, fetchAnimeMetadata, markImageUrlFailed } from '../services/animeMetadataService';
import {
  getZanixAnimeDetail,
  getZanixAnimeEpisodes,
  mapZanixDetailToAnime,
  mapZanixEpisodesToEpisodes,
} from '../lib/zanixApi';

export function Detail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const identityHints = useMemo(
    () => readAnimeIdentityHints(location.state, searchParams, id),
    [location.state, searchParams, id]
  );

  const zanixIdHint = useMemo(() => {
    const fromHint = identityHints?.zanixId || searchParams.get('zanixId') || '';
    if (fromHint) return fromHint.replace(/^zanix-/i, '');
    if (id && id.startsWith('zanix-')) return id.slice(6);
    return '';
  }, [identityHints?.zanixId, searchParams, id]);

  const isZanixRoute = Boolean(id && id.startsWith('zanix-'));
  const isZanixPreferred = Boolean(
    isZanixRoute || identityHints?.provider === 'zanix' || searchParams.get('provider') === 'zanix'
  );

  const currentAnimeIdRef = useRef(id);
  const lockedIdentityRef = useRef(identityHints);
  const lastIdRef = useRef(id);

  // Sync current ID & locked identity refs instantly
  currentAnimeIdRef.current = id;
  if (id !== lastIdRef.current) {
    lockedIdentityRef.current = identityHints;
  } else if (identityHints && !lockedIdentityRef.current) {
    lockedIdentityRef.current = identityHints;
  }

  // Function to format raw, kebab-case, or numeric titles cleanly
  const formatAnimeTitle = (rawTitle: any, animeId: any) => {
    let str = String(rawTitle || '').trim();
    if (!str || str.startsWith('Anime Series #') || str.startsWith('Anime #')) {
      const raw = String(animeId || str).replace(/^Anime\s*(?:Series\s*)?#/i, '');
      let clean = raw
        .replace(/^custom-/i, '')
        .replace(/^toonstream-(?:episode-)?/i, '')
        .replace(/^moviebox-/i, '')
        .replace(/^anikoto-/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (clean && !/^\d+$/.test(clean)) {
        return clean.replace(/\b\w/g, (c: string) => c.toUpperCase());
      }
      return `Anime #${raw.replace(/^custom-/i, '')}`;
    }
    let cleaned = cleanAnimeTitleForDisplay(str);
    if (/^\d+$/.test(cleaned) || /^custom-\d+$/i.test(cleaned)) {
      return `Anime #${cleaned.replace(/^custom-/i, '')}`;
    }
    return cleaned;
  };

  const resolveInitialAnime = (targetId?: string) => {
    if (!targetId) return null;
    const hints = lockedIdentityRef.current;
    const cached = apiCache.get(`anime_info_av_${targetId}`) || apiCache.get(`anime_info_${targetId}`);
    if (cached && candidateMatchesLockedIdentity(cached, hints)) {
      const merged = mergeWithLockedAnimeIdentity(hints, cached);
      return { ...merged, title: formatAnimeTitle(merged.title, targetId) };
    }
    const matched = fallbackAnimes.find(a => String(a.id) === String(targetId));
    if (matched && candidateMatchesLockedIdentity(matched, hints)) {
      const merged = mergeWithLockedAnimeIdentity(hints, matched);
      return { ...merged, title: formatAnimeTitle(merged.title, targetId) };
    }
    if (hints && hints.title) {
      return { ...hints, title: formatAnimeTitle(hints.title, targetId) };
    }
    return null;
  };

  const [anime, setAnime] = useState<any>(() => resolveInitialAnime(id));

  const [episodes, setEpisodes] = useState<any[]>(() => {
    if (!id) return [];
    const cached = apiCache.get(`episodes_av_${id}`) || apiCache.get(`episodes_${id}`);
    if (cached && cached.length > 0 && candidateMatchesLockedIdentity(anime, lockedIdentityRef.current)) return cached;
    const targetAnime = anime || lockedIdentityRef.current || fallbackAnimes.find(a => String(a.id) === String(id));
    if (targetAnime && candidateMatchesLockedIdentity(targetAnime, lockedIdentityRef.current)) {
      const fmtStr = String(targetAnime.format || targetAnime.type || lockedIdentityRef.current?.format || lockedIdentityRef.current?.type || '').toLowerCase();
      const isMovie = fmtStr.includes('movie') || targetAnime.categories?.movies === true;
      const totalEp = isMovie ? 1 : Number(targetAnime.episodes?.eps || targetAnime.episodes?.sub || targetAnime.episodes || targetAnime.totalEpisodes || 24);
      const eps = [];
      for (let i = 1; i <= Math.min(totalEp || 24, 200); i++) {
        eps.push({ id: `${id}-ep-${i}`, number: i, title: isMovie ? 'Full Movie' : `Episode ${i}`, isMovie });
      }
      return eps;
    }
    return [];
  });

  const [seasons, setSeasons] = useState<any[]>([]);
  const [seasonsLoading, setSeasonsLoading] = useState(false);
  const [audioTracks, setAudioTracks] = useState<Array<{ label: string; audio: 'sub' | 'dub'; lang?: string }>>([]);

  // Track smoothly preloaded image URLs to prevent empty / skeleton or black flashes
  const [displayedPoster, setDisplayedPoster] = useState(() => sanitizePosterUrl(anime?.poster, anime?.title, id));
  const [displayedBanner, setDisplayedBanner] = useState(() => sanitizeBannerUrl(anime?.banner, anime?.poster, anime?.title, id));
  const [posterExhausted, setPosterExhausted] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);
  const posterRetryRef = useRef(0);
  const [isMediaResolving, setIsMediaResolving] = useState(() => {
    const poster = anime?.poster;
    if (!poster || isInvalidImage(poster)) return true;
    return false;
  });

  // Synchronize locked identity and initial state cleanly on id change without render-phase setState
  useEffect(() => {
    if (id !== lastIdRef.current) {
      lastIdRef.current = id;
      lockedIdentityRef.current = identityHints;
      startTopLoading();
      setIsMediaResolving(true);

      const initialAnime = resolveInitialAnime(id);
      setAnime(initialAnime);
      posterRetryRef.current = 0;
      setPosterExhausted(false);
      setBannerFailed(false);
      const initPoster = sanitizePosterUrl(initialAnime?.poster, initialAnime?.title, id);
      const initBanner = sanitizeBannerUrl(initialAnime?.banner, initPoster, initialAnime?.title, id);
      setDisplayedPoster(initPoster);
      setDisplayedBanner(initBanner);

      const cachedEps = id ? (apiCache.get(`episodes_av_${id}`) || apiCache.get(`episodes_${id}`)) : null;
      if (cachedEps && cachedEps.length > 0 && (!initialAnime || candidateMatchesLockedIdentity(initialAnime, identityHints))) {
        setEpisodes(cachedEps);
      } else if (initialAnime) {
        const fmtStr = String(initialAnime.format || initialAnime.type || '').toLowerCase();
        const isMovie = fmtStr.includes('movie') || initialAnime.categories?.movies === true;
        const totalEp = isMovie ? 1 : Number(initialAnime.episodes?.eps || initialAnime.episodes?.sub || initialAnime.episodes || initialAnime.totalEpisodes || 12);
        const eps = [];
        for (let i = 1; i <= Math.min(totalEp || 12, 200); i++) {
          eps.push({ id: `${id}-ep-${i}`, number: i, title: isMovie ? 'Full Movie' : `Episode ${i}`, isMovie });
        }
        setEpisodes(eps);
      } else {
        setEpisodes([]);
      }
    }
  }, [id, identityHints]);

  // Instant trigger pre-fetching stream sources and anime metadata as soon as Detail mounts
  useEffect(() => {
    if (!id) return;
    if (!isZanixRoute) {
      prefetchAnime(id);
    }
    setAudioTracks([]);
    const ctrl = new AbortController();
    const hints = lockedIdentityRef.current;
    const srcParams = buildAnimeIdentityQueryParams(hints, { ep: 1 });
    if (anime?.title && !srcParams.has('title')) srcParams.set('title', anime.title);
    const fmtHint = anime?.format || anime?.type || hints?.format || hints?.type;
    if (fmtHint && !srcParams.has('format')) srcParams.set('format', String(fmtHint));
    const aliasList = Array.from(new Set([
      anime?.englishTitle,
      anime?.romajiTitle,
      anime?.japaneseTitle,
      ...(Array.isArray(anime?.alternateTitles) ? anime.alternateTitles : []),
      hints?.englishTitle,
      hints?.romajiTitle,
      hints?.japaneseTitle,
      ...(Array.isArray(hints?.alternateTitles) ? hints.alternateTitles : []),
    ].filter((t) => typeof t === 'string' && t.trim())));
    if (aliasList.length > 0 && !srcParams.has('aliases')) {
      srcParams.set('aliases', aliasList.join('||'));
    }
    fetch(`/api/sdk/sources?id=${encodeURIComponent(id)}&${srcParams.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        if (ctrl.signal.aborted || currentAnimeIdRef.current !== id || !json?.success) return;
        const tracks: Array<{ label: string; audio: 'sub' | 'dub'; lang?: string }> = [];
        const availLangs: string[] = Array.isArray(json.availableLanguages) ? json.availableLanguages : [];
        const availDubs: string[] = Array.isArray(json.availableDubs) ? json.availableDubs : [];
        if (availLangs.includes('sub')) {
          tracks.push({ label: 'SUB', audio: 'sub' });
        }
        const dubMetaMap: Record<string, { lang: string; label: string }> = {
          english: { lang: 'english', label: 'Eng Dub' },
          englishdub: { lang: 'english', label: 'Eng Dub' },
          hindi: { lang: 'hindi', label: 'Hindi Dub' },
          hindidub: { lang: 'hindi', label: 'Hindi Dub' },
          tamil: { lang: 'tamil', label: 'Tamil Dub' },
          tamildub: { lang: 'tamil', label: 'Tamil Dub' },
          telugu: { lang: 'telugu', label: 'Telugu Dub' },
          telugudub: { lang: 'telugu', label: 'Telugu Dub' },
          malayalam: { lang: 'malayalam', label: 'Malayalam' },
          malayalamdub: { lang: 'malayalam', label: 'Malayalam' },
          bengali: { lang: 'bengali', label: 'Bengali Dub' },
          bengalidub: { lang: 'bengali', label: 'Bengali Dub' },
          kannada: { lang: 'kannada', label: 'Kannada Dub' },
          kannadadub: { lang: 'kannada', label: 'Kannada Dub' },
          korean: { lang: 'korean', label: 'Korean Dub' },
          koreandub: { lang: 'korean', label: 'Korean Dub' },
          multi: { lang: 'multi', label: 'Multi-Audio' },
          multiaudio: { lang: 'multi', label: 'Multi-Audio' },
        };
        const seenDub = new Set<string>();
        for (const rawLang of availDubs) {
          const norm = String(rawLang || '').toLowerCase().trim();
          if (!norm || norm === 'sub') continue;
          const mapped = dubMetaMap[norm];
          const canonicalLang = mapped ? mapped.lang : norm.replace(/dub$/, '');
          if (!canonicalLang || seenDub.has(canonicalLang)) continue;
          seenDub.add(canonicalLang);
          tracks.push({
            label: mapped ? mapped.label : `${canonicalLang.charAt(0).toUpperCase() + canonicalLang.slice(1)} Dub`,
            audio: 'dub',
            lang: canonicalLang,
          });
        }
        if (json.hasHindiDub && !seenDub.has('hindi')) {
          tracks.push({ label: 'Hindi Dub', audio: 'dub', lang: 'hindi' });
        }
        if (json.hasKoreanDub && !seenDub.has('korean')) {
          tracks.push({ label: 'Korean Dub', audio: 'dub', lang: 'korean' });
        }
        if (availLangs.includes('dub') && !tracks.some((t) => t.audio === 'dub')) {
          tracks.push({ label: 'DUB', audio: 'dub' });
        }
        if (tracks.length > 0) {
          setAudioTracks(tracks);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [id, anime?.title, isZanixRoute]);

  // Real media preloading for poster and banner
  useEffect(() => {
    if (!id) return;
    startTopLoading();

    const title = anime?.title || '';
    const rawPoster = anime?.poster;
    const rawBanner = anime?.banner || rawPoster;

    const posterUrl = sanitizePosterUrl(rawPoster, title, id);
    const bannerUrl = sanitizeBannerUrl(rawBanner, rawPoster, title, id);

    setDisplayedPoster(posterUrl);
    setDisplayedBanner(bannerUrl);

    const isPosterMissing = !posterUrl || isInvalidImage(posterUrl);
    const isBannerMissing = !bannerUrl || isInvalidImage(bannerUrl) || !anime?.banner;
    if (isPosterMissing || isBannerMissing) {
      if (isPosterMissing) setIsMediaResolving(true);
      const numericId = /^\d+$/.test(String(anime?.anilistId || anime?.al_id || id || ''))
        ? String(anime?.anilistId || anime?.al_id || id)
        : undefined;
      fetchAnimeMetadata(title || id, numericId).then((meta) => {
        if (currentAnimeIdRef.current !== id) return;
        if (isPosterMissing && meta?.poster && !isInvalidImage(meta.poster)) {
          setDisplayedPoster(meta.poster);
          setPosterExhausted(false);
        } else if (isPosterMissing) {
          setPosterExhausted(true);
        }
        if (meta?.banner && !isInvalidImage(meta.banner) && (isBannerMissing || meta.banner !== meta.poster)) {
          setDisplayedBanner(meta.banner);
          setBannerFailed(false);
        } else if (isBannerMissing && meta?.poster && !isInvalidImage(meta.poster)) {
          setDisplayedBanner(meta.poster);
          setBannerFailed(false);
        }
        setIsMediaResolving(false);
        finishTopLoading();
      }).catch(() => {
        if (isPosterMissing) setPosterExhausted(true);
        setIsMediaResolving(false);
        finishTopLoading();
      });
    } else {
      setIsMediaResolving(false);
      finishTopLoading();
    }

    let isCancelled = false;
    preloadAnimeMedia(posterUrl, bannerUrl).then(({ posterLoaded, bannerLoaded }) => {
      if (isCancelled || currentAnimeIdRef.current !== id) return;
      if (posterUrl) setDisplayedPoster(posterUrl);
      if (bannerUrl) setDisplayedBanner(bannerUrl);
      if (!isInvalidImage(posterUrl)) {
        setIsMediaResolving(false);
        finishTopLoading();
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [anime?.poster, anime?.banner, anime?.title, id]);

  const [activeTab, setActiveTab] = useState('overview');
  const { favorites, bookmarks, addFavorite, removeFavorite, addBookmark, removeBookmark } = useAppStore();

  const isLoggedIn = localStorage.getItem('isLoggedIn') === 'true';
  const currentUserEmail = localStorage.getItem('userEmail') || '';

  useEffect(() => {
    if (!id) return;

    startTopLoading();
    const controller = new AbortController();

    // Set a timer to load fallback/placeholder anime if the real API takes more than 4.5 seconds
    const fallbackTimer = setTimeout(() => {
      if (currentAnimeIdRef.current !== id) return;

      setAnime((currentAnime) => {
        if (currentAnime) return currentAnime; // already loaded!
        console.warn(`[Detail Fallback] Anime details taking too long (>4.5s). Forcing fallback to avoid infinite skeleton loading...`);
        const matched = fallbackAnimes.find(a => String(a.id) === String(id));
        if (matched) return { ...matched, title: formatAnimeTitle(matched.title, id) };
        const hintFmt = lockedIdentityRef.current?.format || lockedIdentityRef.current?.type;
        const isHintMovie = String(hintFmt || '').toLowerCase().includes('movie');
        const cleanIdStr = String(id).replace(/^custom-/i, '');
        return {
          id: String(id),
          title: lockedIdentityRef.current?.title ? formatAnimeTitle(lockedIdentityRef.current.title, id) : `Anime #${cleanIdStr}`,
          poster: lockedIdentityRef.current?.poster || '',
          banner: lockedIdentityRef.current?.banner || '',
          type: isHintMovie ? "Movie" : "TV",
          format: isHintMovie ? "MOVIE" : "TV",
          status: "Ongoing",
          episodes: isHintMovie ? 1 : 24,
          description: `This is a high-speed premium streaming channel for Anime #${cleanIdStr}. Start watching your favorite episodes instantly with zero ads, seamless sub/dub switching, and ultra-high speed servers.`,
          genres: ["Action", "Sci-Fi", "Adventure"],
          studio: "AnOvA Production"
        };
      });
      
      setEpisodes((currentEpisodes) => {
        if (currentEpisodes && currentEpisodes.length > 0) return currentEpisodes;
        const hintFmt = lockedIdentityRef.current?.format || lockedIdentityRef.current?.type;
        const isHintMovie = String(hintFmt || '').toLowerCase().includes('movie');
        if (isHintMovie) {
          return [{ id: `${id}-ep-1`, number: 1, title: 'Full Movie', isMovie: true }];
        }
        const eps = [];
        for (let i = 1; i <= 24; i++) {
          eps.push({ id: `${id}-ep-${i}`, number: i, title: `Episode ${i}` });
        }
        return eps;
      });
    }, 4500);

    // Background fetch: Zanix details/episodes when opening a Zanix item, plus existing AniVault/SDK pipeline
    const activeHints = lockedIdentityRef.current;

    if (zanixIdHint) {
      let enrichedFromAnilist = false;
      const triggerAnilistEnrich = (alId: number | null) => {
        if (!isZanixRoute || !alId || enrichedFromAnilist || controller.signal.aborted || currentAnimeIdRef.current !== id) return;
        enrichedFromAnilist = true;
        api.animeInfo(String(alId), activeHints || undefined).then((alRes) => {
          if (controller.signal.aborted || currentAnimeIdRef.current !== id || !alRes) return;
          setAnime((prev: any) =>
            prev
              ? {
                  ...alRes,
                  ...prev,
                  banner: alRes.banner || prev.banner || prev.poster,
                  poster: prev.poster || alRes.poster,
                  description: prev.description || alRes.description,
                  rating: alRes.rating || prev.rating,
                  studio: alRes.studio || prev.studio,
                  studios: alRes.studios || prev.studios,
                  season: alRes.season || prev.season,
                  year: alRes.year || prev.year,
                  provider: 'zanix',
                  zanixId: zanixIdHint,
                }
              : prev
          );
          if (alRes.banner) setDisplayedBanner(alRes.banner);
        }).catch(() => {});

        fetch(`/api/emnex/anime/${encodeURIComponent(String(alId))}/seasons`, { signal: controller.signal })
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .then((json) => {
            if (!controller.signal.aborted && currentAnimeIdRef.current === id && Array.isArray(json?.data)) {
              setSeasons(json.data);
            }
          })
          .catch(() => {});
      };

      getZanixAnimeDetail(zanixIdHint, controller.signal)
        .then(async (detailRes) => {
          if (controller.signal.aborted || currentAnimeIdRef.current !== id) return;
          if (detailRes?.success && detailRes.data) {
            const zMapped = mapZanixDetailToAnime(detailRes.data, zanixIdHint);
            const resolvedAnilistId = Number(zMapped.anilistId || 0) || null;
            setAnime((prev: any) => {
              const base = prev ? mergeWithLockedAnimeIdentity(activeHints, prev) : null;
              const combined = base
                ? {
                    ...zMapped,
                    ...base,
                    id: isZanixRoute ? (resolvedAnilistId ? String(resolvedAnilistId) : `zanix-${zanixIdHint}`) : base.id,
                    title: base.title || formatAnimeTitle(zMapped.title, id),
                    description: base.description || zMapped.description,
                    poster: base.poster || zMapped.poster,
                    banner: base.banner || zMapped.banner || zMapped.poster,
                    genres: Array.isArray(base.genres) && base.genres.length > 0 ? base.genres : zMapped.genres,
                    anilistId: base.anilistId || zMapped.anilistId,
                    malId: base.malId || zMapped.malId,
                    subAvailable: zMapped.subAvailable || base.subAvailable,
                    dubAvailable: zMapped.dubAvailable || base.dubAvailable,
                    subCount: zMapped.subCount || base.subCount,
                    dubCount: zMapped.dubCount || base.dubCount,
                    episodes: zMapped.episodes || base.episodes,
                    provider: isZanixPreferred ? 'zanix' : base.provider,
                    zanixId: zanixIdHint,
                    zanixSlug: zMapped.zanixSlug || base.zanixSlug,
                  }
                : {
                    ...zMapped,
                    title: formatAnimeTitle(zMapped.title, id),
                    provider: isZanixPreferred ? 'zanix' : zMapped.provider,
                    zanixId: zanixIdHint,
                  };
              return combined;
            });

            // Expose accurate separate SUB / DUB badges (never claiming Multi-Audio for separate Zanix streams)
            setAudioTracks((prevTracks) => {
              if (prevTracks.length > 0) return prevTracks;
              const zTracks: Array<{ label: string; audio: 'sub' | 'dub'; lang?: string }> = [];
              if (zMapped.subAvailable) zTracks.push({ label: 'Japanese (SUB)', audio: 'sub' });
              if (zMapped.dubAvailable) zTracks.push({ label: 'English (DUB)', audio: 'dub', lang: 'english' });
              return zTracks;
            });

            triggerAnilistEnrich(resolvedAnilistId);

            if (zMapped.poster) {
              await preloadAnimeMedia(zMapped.poster, zMapped.banner || zMapped.poster);
              if (currentAnimeIdRef.current === id) {
                setDisplayedPoster((p) => p || zMapped.poster);
                setDisplayedBanner((b) => b || zMapped.banner || zMapped.poster);
                setIsMediaResolving(false);
                finishTopLoading();
              }
            }
          }
        })
        .catch(() => {});

      getZanixAnimeEpisodes(zanixIdHint, controller.signal)
        .then((epsRes) => {
          if (controller.signal.aborted || currentAnimeIdRef.current !== id) return;
          if (epsRes?.success && Array.isArray(epsRes.episodes) && epsRes.episodes.length > 0) {
            const epAnilistId = Number(epsRes.anilistId || 0) || null;
            const mappedEps = mapZanixEpisodesToEpisodes(epsRes.episodes);
            setEpisodes(mappedEps);
            const hasAnySub = mappedEps.some((e) => e.hasSub);
            const hasAnyDub = mappedEps.some((e) => e.hasDub);
            if (hasAnySub || hasAnyDub) {
              setAudioTracks((prevTracks) => {
                if (prevTracks.length > 0) return prevTracks;
                const zTracks: Array<{ label: string; audio: 'sub' | 'dub'; lang?: string }> = [];
                if (hasAnySub) zTracks.push({ label: 'Japanese (SUB)', audio: 'sub' });
                if (hasAnyDub) zTracks.push({ label: 'English (DUB)', audio: 'dub', lang: 'english' });
                return zTracks;
              });
            }
            triggerAnilistEnrich(epAnilistId);
          }
        })
        .catch(() => {});
    }

    if (!isZanixRoute) {
      api.animeInfo(id, activeHints || undefined).then(async (res) => {
        if (controller.signal.aborted) return;
        if (currentAnimeIdRef.current !== id) {
          return;
        }
        if (res) {
          const lockedRes = mergeWithLockedAnimeIdentity(lockedIdentityRef.current, res);
          const formattedAnime = {
            ...lockedRes,
            title: formatAnimeTitle(lockedRes.title, id),
            ...(zanixIdHint ? { zanixId: zanixIdHint } : {}),
            ...(isZanixPreferred ? { provider: 'zanix' } : {}),
          };
          setAnime(formattedAnime);

          const targetPoster = formattedAnime.poster;
          const targetBanner = formattedAnime.banner || formattedAnime.poster;
          if (targetPoster || targetBanner) {
            await preloadAnimeMedia(targetPoster, targetBanner);
            if (currentAnimeIdRef.current === id) {
              if (targetPoster) setDisplayedPoster(targetPoster);
              if (targetBanner) setDisplayedBanner(targetBanner);
              setIsMediaResolving(false);
              finishTopLoading();
            }
          } else {
            setIsMediaResolving(false);
            finishTopLoading();
          }
        }
      }).catch((err) => {
        console.error("api.animeInfo failed:", err);
        setIsMediaResolving(false);
        finishTopLoading();
      });

      api.episodes(id, activeHints || undefined).then((res) => {
        if (controller.signal.aborted) return;
        if (currentAnimeIdRef.current !== id) {
          return;
        }
        if (res && res.length > 0) {
          setEpisodes((prevEps) => {
            // Keep Zanix per-episode SUB/DUB metadata if already loaded
            if (prevEps.some((e: any) => e.zanixEpisodeId)) return prevEps;
            return res;
          });
        }
      }).catch((err) => {
        console.error("api.episodes failed:", err);
      });
    }

    setSeasons([]);
    setSeasonsLoading(true);
    const seasonsParams = buildAnimeIdentityQueryParams(activeHints);
    const seasonsQs = seasonsParams.toString();
    if (!isZanixRoute) {
      fetch(`/api/emnex/anime/${encodeURIComponent(id)}/seasons${seasonsQs ? `?${seasonsQs}` : ''}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json().catch(() => null) : null))
        .then((json) => {
          if (!controller.signal.aborted && currentAnimeIdRef.current === id) {
            setSeasons(Array.isArray(json?.data) ? json.data : []);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setSeasonsLoading(false);
        });
    } else {
      setSeasonsLoading(false);
    }

    return () => {
      controller.abort();
      clearTimeout(fallbackTimer);
      finishTopLoading();
    };
  }, [id, identityHints, zanixIdHint, isZanixRoute, isZanixPreferred]);

  if (!anime) {
    return (
      <div className="relative min-h-[75vh] w-full bg-[#050505] flex items-center justify-center">
        <RealLoaderOverlay variant="inline" size="lg" testId="detail-page-loader" />
      </div>
    );
  }

  const isFav = favorites.some(f => f.id === anime.id);
  const isBookmarked = bookmarks.some(b => b.id === anime.id);

  return (
    <div className="min-h-screen pb-24 relative bg-[#050505]">
      {/* Hero Cover Image & Back Banner Container */}
      <div className="relative min-h-[460px] md:min-h-[500px] w-full overflow-hidden border-b border-white/5 flex flex-col justify-between pt-16 md:pt-20">
        {/* Background Banner Image */}
        <div className="absolute inset-0 pointer-events-none z-0 bg-[#050812]">
          {!bannerFailed && (displayedBanner || displayedPoster) && (
            <img 
              src={displayedBanner || displayedPoster} 
              alt="" 
              referrerPolicy="no-referrer"
              className={`w-full h-full object-cover object-[center_20%] transition-all duration-500 ${isMediaResolving ? 'opacity-20 blur-sm' : 'opacity-35 md:opacity-25'}`} 
              onError={() => {
                if (displayedBanner) markImageUrlFailed(displayedBanner);
                if (displayedBanner && displayedPoster && displayedBanner !== displayedPoster) {
                  setDisplayedBanner(displayedPoster);
                } else {
                  setBannerFailed(true);
                }
              }}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#050505] via-[#050505]/60 to-[#050505]/40" />
        </div>

        {/* Back Button Bar - Positioned comfortably at top left with z-30 */}
        <div className="relative z-30 px-4 md:px-8 max-w-7xl mx-auto w-full pt-2 pb-4">
          <button 
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#050c18]/90 hover:bg-[#00e5ff]/10 border border-[#00e5ff]/30 hover:border-[#00e5ff]/50 text-xs text-gray-200 hover:text-white font-bold transition-all duration-300 backdrop-blur-md shadow-lg hover:scale-105 active:scale-95 group cursor-pointer"
          >
            <ArrowLeft size={13} className="group-hover:-translate-x-1 transition-transform text-[#00e5ff]" />
            <span>Back</span>
          </button>
        </div>

        {/* Poster & details overlay */}
        <div className="relative z-20 w-full px-4 md:px-8 max-w-7xl mx-auto pb-6 mt-auto">
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-5 text-center sm:text-left">
            {/* Main Poster Container with Real-time Media Loading Indicator */}
            <div className="relative w-32 sm:w-36 md:w-44 aspect-[2/3] rounded-2xl overflow-hidden shadow-[0_8px_30px_rgba(0,0,0,0.8)] border border-white/10 shrink-0 bg-[#0c1322] group">
              {posterExhausted ? (
                <div className="w-full h-full bg-gradient-to-br from-[#0d1b38] to-[#070d1c] flex flex-col items-center justify-center p-3 text-center">
                  <Film size={24} className="text-cyan-400/70 mb-2" />
                  <span className="text-xs font-semibold text-zinc-200 line-clamp-3 leading-tight">
                    {anime?.title}
                  </span>
                </div>
              ) : displayedPoster ? (
                <img
                  src={displayedPoster}
                  alt={anime?.title}
                  referrerPolicy="no-referrer"
                  className={`w-full h-full object-cover transition-all duration-500 ${isMediaResolving ? 'blur-xs scale-105 opacity-40' : 'opacity-100 scale-100'}`}
                  onError={() => {
                    const failed = displayedPoster;
                    if (failed) markImageUrlFailed(failed);
                    posterRetryRef.current += 1;
                    setDisplayedPoster('');
                    if (posterRetryRef.current <= 2) {
                      setIsMediaResolving(true);
                      const numId = /^\d+$/.test(String(anime?.anilistId || anime?.al_id || id || ''))
                        ? String(anime?.anilistId || anime?.al_id || id)
                        : undefined;
                      fetchAnimeMetadata(anime?.title || '', numId).then((meta) => {
                        if (currentAnimeIdRef.current !== id) return;
                        if (meta?.poster && meta.poster !== failed && !isInvalidImage(meta.poster)) {
                          setDisplayedPoster(meta.poster);
                          setIsMediaResolving(false);
                        } else {
                          setPosterExhausted(true);
                          setIsMediaResolving(false);
                        }
                      }).catch(() => {
                        setPosterExhausted(true);
                        setIsMediaResolving(false);
                      });
                    } else {
                      setPosterExhausted(true);
                      setIsMediaResolving(false);
                    }
                  }}
                />
              ) : null}

              {/* Real Pikachu loader while poster artwork is resolving */}
              {(isMediaResolving || (!displayedPoster && !posterExhausted)) && (
                <RealLoaderOverlay variant="card" size="sm" testId="detail-poster-loader" />
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-3 w-full sm:max-w-[460px]">
              <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-white leading-tight drop-shadow-md line-clamp-2">
                {anime.title}
              </h1>

              {/* Action buttons: Watch Now full width, Add to List + More Seasons in 2 columns */}
              <div className="flex flex-col gap-2.5 w-full pt-1">
                {(() => {
                  const watchRoute = buildAnimeWatchRoute(anime, {
                    ep: anime.type === 'Trailer' ? 1 : undefined,
                    id: anime.id || id,
                    provider: isZanixPreferred ? 'zanix' : undefined,
                    zanixId: anime.zanixId || zanixIdHint || undefined,
                  });
                  return (
                    <Link
                      to={watchRoute.to}
                      state={watchRoute.state}
                      onMouseEnter={() => { if (!isZanixRoute) prefetchAnime(anime.id); }}
                      onTouchStart={() => { if (!isZanixRoute) prefetchAnime(anime.id); }}
                      className="flex items-center justify-center gap-2 bg-primary hover:bg-[#00cce0] text-black w-full py-3 rounded-xl font-black text-xs md:text-sm transition-all active:scale-[0.98] shadow-[0_0_20px_rgba(0,229,255,0.4)] uppercase tracking-wider"
                    >
                      <Play size={16} fill="currentColor" /> {anime.type === 'Trailer' ? 'Play Trailer' : 'Watch Now'}
                    </Link>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2 w-full">
                  <button
                    onClick={() => isFav ? removeFavorite(anime.id) : addFavorite(anime)}
                    className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl font-bold text-xs border transition-all active:scale-[0.98] ${
                      isFav
                        ? 'bg-pink-500/10 text-pink-400 border-pink-500/40'
                        : 'bg-white/[0.05] text-white border-white/10 hover:bg-white/10'
                    }`}
                  >
                    <Heart size={14} fill={isFav ? "currentColor" : "none"} />
                    <span className="truncate">{isFav ? 'Added' : '+ Add List'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('seasons');
                      const el = document.getElementById('detail-tabs-section');
                      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl font-bold text-xs border transition-all active:scale-[0.98] cursor-pointer ${
                      activeTab === 'seasons'
                        ? 'bg-primary/15 text-primary border-primary/40'
                        : 'bg-white/[0.05] text-white border-white/10 hover:bg-white/10'
                    }`}
                  >
                    <Layers size={14} />
                    <span className="truncate">{seasons.length > 0 ? `Seasons (${seasons.length})` : 'Seasons'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Meta strip below hero */}
      <div className="max-w-7xl mx-auto px-4 md:px-8 mt-6">
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
          <span className="flex items-center gap-1 text-yellow-400 bg-yellow-400/10 border border-yellow-400/30 px-2.5 py-1.5 rounded-lg">
            <Star size={12} fill="currentColor" /> {anime.rating || '8.5'}
          </span>
          <span className="bg-white/5 border border-white/10 px-2.5 py-1.5 rounded-lg text-gray-200">
            {formatDisplayLabel(anime.format || anime.type)}
          </span>
          {normalizeAnimeFormat(anime.format || anime.type) === 'MOVIE' || anime.categories?.['movies'] || anime.categories?.['movie'] ? (
            <span className="bg-blue-500/10 border border-blue-500/30 px-2.5 py-1.5 rounded-lg text-cyan-300">Full Movie</span>
          ) : normalizeAnimeFormat(anime.format || anime.type) === 'MUSIC' && (episodes.length <= 1 || Number(anime.episodes || 0) <= 1) ? (
            <span className="bg-purple-500/10 border border-purple-500/30 px-2.5 py-1.5 rounded-lg text-purple-300">Music Video</span>
          ) : (
            <span className="bg-white/5 border border-white/10 px-2.5 py-1.5 rounded-lg text-gray-200">
              {episodes.length > 0 ? `${episodes.length} ${episodes.length === 1 ? 'Ep' : 'Eps'}` : anime.episodes ? `${anime.episodes} ${Number(anime.episodes) === 1 ? 'Ep' : 'Eps'}` : 'TBA'}
            </span>
          )}
          {audioTracks.map((track) => {
            const trackRoute = buildAnimeWatchRoute(anime, {
              ep: 1,
              id: anime.id || id,
              audio: track.audio,
              lang: track.lang,
              provider: isZanixPreferred ? 'zanix' : undefined,
              zanixId: anime.zanixId || zanixIdHint || undefined,
            });
            const isHindiOrMulti = track.lang === 'hindi' || track.lang === 'multi';
            return (
              <Link
                key={`${track.audio}-${track.lang || 'sub'}`}
                to={trackRoute.to}
                state={trackRoute.state}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border transition-colors ${
                  track.audio === 'sub'
                    ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/20'
                    : isHindiOrMulti
                    ? 'bg-amber-500/15 border-amber-400/40 text-amber-300 hover:bg-amber-500/25'
                    : 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300 hover:bg-emerald-500/25'
                }`}
              >
                <Volume2 size={11} />
                <span>{track.label}</span>
              </Link>
            );
          })}
        </div>
        {anime.status && <p className="text-sm text-gray-400 mt-2 font-semibold">{anime.status}</p>}
        <p className="mt-2 text-xs sm:text-sm text-gray-300 font-semibold flex flex-wrap items-center gap-1.5">
          <Star size={14} className="text-yellow-400 shrink-0" fill="currentColor" />
          <span className="text-yellow-400 font-bold">{anime.rating || '8.5'}</span>
          {Array.isArray(anime.genres) && anime.genres.length > 0 && (
            <span className="text-gray-400">• {anime.genres.slice(0, 3).join(' • ')}</span>
          )}
        </p>
      </div>


      {/* Tabs list bar */}
      <div id="detail-tabs-section" className="max-w-7xl mx-auto px-4 md:px-8 mt-8">
        <div className="flex gap-6 border-b border-white/5 pb-3 overflow-x-auto hide-scrollbar text-xs md:text-sm font-bold uppercase tracking-wider">
          {['overview', 'episodes', 'seasons', 'comments'].map(tab => (
            <button 
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`pb-3 -mb-[13px] border-b-2 transition-all whitespace-nowrap cursor-pointer ${
                activeTab === tab 
                  ? 'text-primary border-primary font-black drop-shadow-[0_0_10px_rgba(0,229,255,0.4)]' 
                  : 'text-gray-400 border-transparent hover:text-white'
              }`}
            >
              {tab === 'seasons' && seasons.length > 0
                ? `seasons (${seasons.length})`
                : tab === 'episodes' && (normalizeAnimeFormat(anime.format || anime.type) === 'MOVIE' || anime.categories?.['movies'] || anime.categories?.['movie'])
                ? 'watch movie'
                : tab}
            </button>
          ))}
        </div>

        {/* Dynamic Tab Body content */}
        <div className="mt-8">
          
          {/* OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="md:col-span-2 space-y-4">
                <h3 className="text-base md:text-lg font-black text-white flex items-center gap-2">
                  <BookOpen size={18} className="text-primary" />
                  Synopsis
                </h3>
                <p className="text-gray-300 text-xs md:text-sm leading-relaxed whitespace-pre-wrap bg-[#0a0d14]/30 border border-white/5 rounded-xl p-5">
                  {String(anime.description || 'No detailed synopsis available.')
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<[^>]+>/g, '')
                    .trim()}
                </p>
              </div>
              
              <div className="space-y-4 bg-[#0a0d14]/40 p-6 rounded-2xl border border-white/5 h-fit">
                <h4 className="text-xs font-black text-white uppercase tracking-widest border-b border-white/5 pb-2 mb-2">Details &amp; Credits</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Director</span>
                    <p className="text-xs font-bold text-gray-200">{anime.director || 'N/A'}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Studio</span>
                    <p className="text-xs font-bold text-gray-200">{(Array.isArray(anime.studios) && anime.studios.length > 0 ? anime.studios.join(', ') : anime.studio) || 'N/A'}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Format</span>
                    <p className="text-xs font-bold text-primary">{formatDisplayLabel(anime.format || anime.type)}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Duration</span>
                    <p className="text-xs font-bold text-gray-200">{anime.duration || '24 min'}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Status</span>
                    <p className="text-xs font-bold text-emerald-400">{anime.status || 'Streaming'}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Season / Year</span>
                    <p className="text-xs font-bold text-gray-200">{anime.season || anime.released || anime.season_year || anime.year || 'N/A'}</p>
                  </div>
                </div>
                <div>
                  <span className="text-gray-500 text-[10px] uppercase font-bold tracking-wider">Genres</span>
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {anime.genres?.map((g: string) => (
                      <span key={g} className="bg-white/5 border border-white/10 px-2.5 py-1 rounded text-[10px] text-gray-300 font-bold">{g}</span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
          
          {/* EPISODES / MOVIE TAB */}
          {activeTab === 'episodes' && (
            <div className="space-y-4">
              <div className="mb-4">
                <h3 className="text-base md:text-lg font-black text-white flex items-center gap-2">
                  <Film size={18} className="text-primary" />
                  {String(anime.type || anime.format || '').toUpperCase() === 'MOVIE' || anime.categories?.['movies'] || anime.categories?.['movie']
                    ? 'Movie Video Stream'
                    : `Episodes List (${episodes.length})`}
                </h3>
              </div>
              {normalizeAnimeFormat(anime.format || anime.type) === 'MOVIE' || anime.categories?.['movies'] || anime.categories?.['movie'] ? (
                <div className="py-6 flex justify-start">
                  {(() => {
                    const watchRoute = buildAnimeWatchRoute(anime, {
                      ep: 1,
                      id: anime.id || id,
                      provider: isZanixPreferred ? 'zanix' : undefined,
                      zanixId: anime.zanixId || zanixIdHint || undefined,
                      zanixEpId: episodes[0]?.zanixEpisodeId || undefined,
                    });
                    return (
                      <Link
                        to={watchRoute.to}
                        state={watchRoute.state}
                        className="bg-gradient-to-r from-[#0066ff] to-[#00d2ff] hover:from-[#00d2ff] hover:to-[#0066ff] text-white px-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-300 shadow-[0_0_15px_rgba(0,210,255,0.4)] flex items-center gap-2"
                      >
                        <Play size={16} className="fill-white" />
                        Watch Full Movie Now
                      </Link>
                    );
                  })()}
                </div>
              ) : episodes.length === 0 ? (
                <div className="py-12 text-center text-gray-500 bg-white/[0.01] rounded-xl border border-white/5 border-dashed">
                  <p className="text-xs">No episodes listed yet for this series.</p>
                </div>
              ) : (
                <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2.5">
                  {episodes.map((ep: any) => {
                    const watchRoute = buildAnimeWatchRoute(anime, {
                      ep: ep.number,
                      id: anime.id || id,
                      provider: isZanixPreferred ? 'zanix' : undefined,
                      zanixId: anime.zanixId || zanixIdHint || undefined,
                      zanixEpId: ep.zanixEpisodeId || undefined,
                    });
                    const targetTo = ep.slug ? `${watchRoute.to}&slug=${encodeURIComponent(ep.slug)}` : watchRoute.to;
                    const showTrackBadges = ep.hasSub !== undefined || ep.hasDub !== undefined;
                    return (
                      <Link
                        key={ep.id}
                        to={targetTo}
                        state={watchRoute.state}
                        onMouseEnter={() => { if (!isZanixRoute) prefetchAnime(anime.id, ep.number); }}
                        onTouchStart={() => { if (!isZanixRoute) prefetchAnime(anime.id, ep.number); }}
                        title={ep.title || `Episode ${ep.number}`}
                        className="bg-[#0a0d14]/50 border border-white/5 hover:border-primary/50 text-gray-300 hover:text-primary py-2 px-1.5 rounded-xl flex flex-col items-center justify-center gap-0.5 text-xs font-black transition-all hover:scale-105 active:scale-95 shadow-sm"
                      >
                        <span>EP {ep.number}</span>
                        {showTrackBadges && (
                          <span className="flex items-center gap-1 text-[8px] font-extrabold uppercase tracking-wider">
                            {ep.hasSub && <span className="text-cyan-300/90">SUB</span>}
                            {ep.hasSub && ep.hasDub && <span className="text-zinc-600">·</span>}
                            {ep.hasDub && <span className="text-emerald-400/90">DUB</span>}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SEASONS TAB */}
          {activeTab === 'seasons' && (
            <div className="space-y-4">
              <h3 className="text-base md:text-lg font-black text-white flex items-center gap-2">
                <Layers size={18} className="text-primary" />
                Related Seasons & Entries
              </h3>
              {seasonsLoading ? (
                <div className="relative py-8 flex items-center justify-center">
                  <RealLoaderOverlay variant="inline" size="md" testId="detail-seasons-loader" />
                </div>
              ) : seasons.length === 0 ? (
                <div className="py-12 text-center text-gray-500 bg-white/[0.01] rounded-xl border border-white/5 border-dashed">
                  <p className="text-xs">No additional seasons or sequels found for this title.</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                  {seasons.map((s: any) => {
                    const seasonRoute = buildAnimeDetailRoute(s);
                    return (
                    <Link
                      key={s.id}
                      to={seasonRoute.to}
                      state={seasonRoute.state}
                      className="group bg-[#0a0d14]/60 border border-white/10 hover:border-primary/50 rounded-xl overflow-hidden transition-all hover:scale-[1.02] flex flex-col"
                    >
                      <div className="aspect-[2/3] w-full overflow-hidden bg-[#0c1322] relative">
                        <img
                          src={sanitizePosterUrl(s.poster, s.title, s.id)}
                          alt={s.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        {s.relationType && (
                          <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/80 text-[10px] font-black uppercase text-primary border border-primary/30">
                            {s.relationType}
                          </span>
                        )}
                      </div>
                      <div className="p-2.5 space-y-1">
                        <p className="text-xs font-bold text-white line-clamp-2 group-hover:text-primary transition-colors">{s.title}</p>
                        <p className="text-[10px] text-gray-400">{s.type || s.format || 'TV'}{s.season_year ? ` • ${s.season_year}` : ''}</p>
                      </div>
                    </Link>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* COMMENTS TAB */}
          {activeTab === 'comments' && (
            <div className="max-w-4xl">
              <CommentSystem animeId={anime.id} />
            </div>
          )}

        </div>

        {/* Lower Sections: Watch Order, Recommended Anime, and Credits & Metadata */}
        <AnimeLowerSections
          anime={anime}
          seasons={seasons}
          episodesCount={episodes.length || anime.episodes}
          mode="detail"
        />
      </div>
    </div>
  );
}
