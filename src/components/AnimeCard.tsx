// @ts-nocheck
import React, { useRef, useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Play, Sparkles, Star } from 'lucide-react';
import { Anime } from '../types';
import { RealLoaderOverlay } from './RealLoaderOverlay';
import { cn } from '../lib/utils';
import { prefetchAnime, sanitizePosterUrl } from '../lib/api';
import { cleanAnimeTitleForDisplay } from '../lib/animeImportSystem';
import { startTopLoading, preloadImage } from '../lib/topLoadingManager';
import {
  isInvalidImage,
  fetchAnimeMetadata,
  getCachedMetadata,
  markImageUrlFailed,
} from '../services/animeMetadataService';
import { buildAnimeDetailRoute } from '../lib/animeNavigation';
import { normalizeAnimeFormat } from '../lib/animeMatch';

interface AnimeCardProps {
  anime: Anime;
  className?: string;
  key?: any;
}

function normalizeDisplayFormat(rawType?: string, rawFormat?: string, categories?: Record<string, boolean>): string {
  if (categories?.['movies'] === true || categories?.['movie'] === true) return 'MOVIE';
  const norm = normalizeAnimeFormat(rawFormat || rawType);
  if (norm === 'TV_SHORT') return 'SHORT';
  if (norm) return norm;
  const upper = String(rawFormat || rawType || '').trim().toUpperCase();
  if (upper === 'SERIES' || upper === 'ANIME') return 'TV';
  if (upper === 'TV_SHORT') return 'SHORT';
  if (upper === 'FILM') return 'MOVIE';
  if (['TV', 'MOVIE', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'].includes(upper)) return upper;
  return 'TV';
}

function collectRankedCardPosters(anime: any, numericAnilistId?: string): string[] {
  const candidates: Array<unknown> = [];

  if (Array.isArray(anime?.posterCandidates)) {
    candidates.push(...anime.posterCandidates);
  }

  // 1. AniList coverImage
  if (typeof anime?.coverImage === 'string') {
    candidates.push(anime.coverImage);
  } else if (anime?.coverImage && typeof anime.coverImage === 'object') {
    candidates.push(anime.coverImage.extraLarge, anime.coverImage.large, anime.coverImage.medium);
  }

  // 2. MAL main picture or image URL
  candidates.push(
    anime?.malImage,
    anime?.malPoster,
    anime?.main_picture?.large,
    anime?.main_picture?.medium,
    anime?.images?.jpg?.large_image_url,
    anime?.images?.webp?.large_image_url,
    anime?.images?.jpg?.image_url,
    anime?.images?.webp?.image_url
  );

  // 3. Existing primary API poster
  candidates.push(
    anime?.poster,
    anime?.image,
    anime?.images?.poster,
    anime?.posterUrl,
    anime?.imageUrl
  );

  // 4. Other already-integrated provider poster fields
  candidates.push(
    anime?.thumbnail,
    anime?.thumb,
    anime?.img,
    anime?.picture
  );

  // Cached/sanitized fallback
  const sanitized = sanitizePosterUrl(anime?.poster, anime?.title, numericAnilistId || anime?.id);
  if (sanitized) candidates.push(sanitized);

  const cached = getCachedMetadata(anime?.title || anime?.japaneseTitle || '', numericAnilistId);
  if (cached?.poster) candidates.push(cached.poster);

  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || isInvalidImage(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }
  return valid;
}

export const AnimeCard = React.memo(function AnimeCard({ anime, className }: AnimeCardProps) {
  const isMovedRef = useRef(false);
  const startPosRef = useRef({ x: 0, y: 0 });
  const triedUrlsRef = useRef<Set<string>>(new Set());
  const metadataRetryCountRef = useRef(0);

  const numericAnilistId = (() => {
    const cand = (anime as any).anilistId || (anime as any).al_id || anime.id;
    const str = cand !== undefined && cand !== null ? String(cand).trim() : '';
    return /^\d+$/.test(str) ? str : undefined;
  })();

  const numericMalId = (() => {
    const cand = (anime as any).malId || (anime as any).mal_id;
    const str = cand !== undefined && cand !== null ? String(cand).trim() : '';
    return /^\d+$/.test(str) ? str : undefined;
  })();

  const rankedCandidates = useMemo(
    () => collectRankedCardPosters(anime, numericAnilistId),
    [anime, numericAnilistId]
  );

  const [posterUrl, setPosterUrl] = useState<string>(() => rankedCandidates[0] || '');
  const [imgLoaded, setImgLoaded] = useState(false);
  const [posterExhausted, setPosterExhausted] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const cardRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (posterUrl && imgRef.current && imgRef.current.complete) {
      if (imgRef.current.naturalWidth > 0) {
        setImgLoaded(true);
      }
    } else if (!posterUrl) {
      setImgLoaded(false);
    }
  }, [posterUrl]);

  // Synchronize posterUrl if anime changes; recover missing posters cleanly via live metadata without infinite loops
  useEffect(() => {
    triedUrlsRef.current = new Set();
    metadataRetryCountRef.current = 0;
    setPosterExhausted(false);

    const freshCandidates = collectRankedCardPosters(anime, numericAnilistId);
    const firstValid = freshCandidates.find((u) => !isInvalidImage(u)) || '';

    if (firstValid) {
      setImgLoaded(false);
      setPosterUrl(firstValid);
      return;
    }

    setPosterUrl('');

    const lookupTitle = anime.title || anime.japaneseTitle || anime.romajiTitle || '';
    if (!lookupTitle && !numericAnilistId && !numericMalId) {
      setPosterExhausted(true);
      setImgLoaded(true);
      return;
    }

    let cancelled = false;
    metadataRetryCountRef.current = 1;
    fetchAnimeMetadata(lookupTitle, numericAnilistId, {
      malId: numericMalId,
      japaneseTitle: anime.japaneseTitle || anime.nativeTitle,
      romajiTitle: anime.romajiTitle,
    })
      .then((meta) => {
        if (cancelled) return;
        if (meta?.poster && !isInvalidImage(meta.poster)) {
          setPosterUrl(meta.poster);
        } else {
          setPosterExhausted(true);
          setImgLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPosterExhausted(true);
          setImgLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [anime.poster, anime.title, anime.id, anime.japaneseTitle, numericAnilistId, numericMalId]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches && e.touches[0]) {
      startPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      isMovedRef.current = false;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches && e.touches[0]) {
      const dx = Math.abs(e.touches[0].clientX - startPosRef.current.x);
      const dy = Math.abs(e.touches[0].clientY - startPosRef.current.y);
      if (dx > 6 || dy > 6) {
        isMovedRef.current = true;
      }
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if (isMovedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      isMovedRef.current = false;
      return;
    }
    startTopLoading(`anime_${anime.id}`);
    if (posterUrl) {
      preloadImage(posterUrl);
    }
  };

  const handleImageError = () => {
    const failedUrl = posterUrl;
    if (failedUrl) {
      triedUrlsRef.current.add(failedUrl);
      markImageUrlFailed(failedUrl);
    }
    setImgLoaded(false);

    // 1. Try next pre-ranked candidate (MAL / primary / provider) before making a network call
    const nextCandidate = rankedCandidates.find(
      (u) => u !== failedUrl && !triedUrlsRef.current.has(u) && !isInvalidImage(u)
    );
    if (nextCandidate) {
      setPosterUrl(nextCandidate);
      return;
    }

    // 2. Bounded metadata recovery (max 1 fallback attempt after all direct candidates fail)
    const lookupTitle = anime.title || anime.japaneseTitle || anime.romajiTitle || '';
    if (metadataRetryCountRef.current < 1 && (lookupTitle || numericAnilistId || numericMalId)) {
      metadataRetryCountRef.current += 1;
      setPosterUrl('');
      fetchAnimeMetadata(lookupTitle, numericAnilistId, {
        malId: numericMalId,
        japaneseTitle: anime.japaneseTitle || anime.nativeTitle,
        romajiTitle: anime.romajiTitle,
        excludeUrls: Array.from(triedUrlsRef.current),
      })
        .then((meta) => {
          if (
            meta?.poster &&
            !triedUrlsRef.current.has(meta.poster) &&
            !isInvalidImage(meta.poster)
          ) {
            setPosterUrl(meta.poster);
          } else {
            setPosterExhausted(true);
            setImgLoaded(true);
          }
        })
        .catch(() => {
          setPosterExhausted(true);
          setImgLoaded(true);
        });
      return;
    }

    // 3. Exhausted every source -> render AnOvA branded fallback poster without looping
    setPosterUrl('');
    setPosterExhausted(true);
    setImgLoaded(true);
  };

  // SUB / DUB availability ONLY when supported by actual data
  const hasSub =
    anime.subAvailable === true ||
    (anime as any).sub === true ||
    Number((anime as any).subCount) > 0 ||
    Number((anime as any).episodes?.sub) > 0;
  const hasDub =
    anime.dubAvailable === true ||
    (anime as any).dub === true ||
    Number((anime as any).dub_count) > 0 ||
    Number((anime as any).dubCount) > 0 ||
    Number((anime as any).episodes?.dub) > 0;
  const hasHindi = anime.hindiAvailable === true;

  const audioTrackBadge = (() => {
    const explicit = anime.language || (anime as any).audioLanguage || (anime as any).dubLanguage || (anime as any).audio || (anime as any).audioTrack;
    if (explicit && typeof explicit === 'string' && explicit.trim()) {
      const cleaned = explicit.replace(/\[|\]|\(|\)/g, '').trim();
      if (cleaned) return cleaned;
    }
    if (hasHindi && hasDub && hasSub) return 'Multi-Audio';
    if (hasHindi) return 'Hindi';
    if ((anime as any).koreanAvailable === true) return 'Korean';
    if (hasDub && hasSub) return 'SUB / DUB';
    if (hasDub) return 'DUB';
    if (hasSub) return 'SUB';
    return null;
  })();

  const displayTitle = (() => {
    const clean = cleanAnimeTitleForDisplay(anime.title);
    if (/^\d+$/.test(clean) || /^custom-\d+$/i.test(anime.title)) {
      return `Title #${String(anime.id || anime.title).replace(/^custom-/i, '')}`;
    }
    return clean;
  })();

  const nativeTitle = (() => {
    const cand = String(anime.japaneseTitle || anime.nativeTitle || (anime as any).title_japanese || '').trim();
    if (!cand) return '';
    if (cand.toLowerCase() === displayTitle.toLowerCase()) return '';
    return cand;
  })();

  const numericRating = Number(anime.rating);
  const imdbScore = Number.isFinite(numericRating) && numericRating > 0
    ? numericRating.toFixed(1)
    : null;

  const rawYear =
    anime.released ||
    anime.year ||
    anime.season_year ||
    (anime as any).seasonYear ||
    (anime as any).startDate?.year ||
    '';
  const releaseYear = (() => {
    const raw = rawYear ? String(rawYear).trim() : '';
    const match = raw.match(/\b((?:19|20)\d{2})\b/);
    return match ? match[1] : raw;
  })();

  const normalizedFormat = normalizeDisplayFormat(anime.type, anime.format, anime.categories);
  const isMovie = normalizedFormat === 'MOVIE';

  const detailRoute = buildAnimeDetailRoute({
    ...anime,
    poster: posterUrl || anime.poster,
  });

  return (
    <Link
      ref={cardRef}
      to={detailRoute.to}
      state={detailRoute.state}
      onMouseEnter={() => prefetchAnime(anime.id)}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onClick={handleClick}
      className={cn(
        "group block w-full min-w-0 relative rounded-xl sm:rounded-2xl overflow-hidden bg-[#0c1427] border border-white/[0.08] shadow-md transition-all duration-300 ease-out hover:scale-[1.02] hover:border-cyan-400/60 hover:shadow-[0_8px_25px_rgba(0,210,255,0.25)] touch-manipulation",
        className
      )}
    >
      {/* Poster Aspect Ratio Container */}
      <div className="aspect-[10/14.5] w-full relative overflow-hidden bg-[#070c18] select-none">
        {posterExhausted ? (
          /* Branded AnOvA Galaxy Fallback Poster — shown only when all image sources fail */
          <div className="w-full h-full relative bg-gradient-to-br from-[#131d42] via-[#091128] to-[#050814] flex flex-col items-center justify-between p-3 text-center overflow-hidden">
            <div
              aria-hidden="true"
              className="absolute inset-0 pointer-events-none opacity-80"
              style={{
                background:
                  'radial-gradient(circle at 50% 34%, rgba(0,210,255,0.22) 0%, rgba(168,85,247,0.12) 42%, rgba(5,8,20,0) 75%)',
              }}
            />
            <div className="relative z-10 w-full flex justify-start pt-5">
              <span className="text-[8px] font-black uppercase tracking-[0.2em] text-cyan-300/80">
                AnOvA
              </span>
            </div>
            <div className="relative z-10 flex flex-col items-center justify-center my-auto px-1">
              <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-blue-600/30 via-cyan-400/20 to-purple-500/30 border border-cyan-400/40 shadow-[0_0_24px_rgba(0,210,255,0.25)] flex items-center justify-center mb-2.5">
                <Sparkles size={18} className="text-cyan-300" />
              </div>
              <span className="text-[11px] font-bold text-white line-clamp-3 leading-snug tracking-tight">
                {displayTitle}
              </span>
              {nativeTitle && (
                <span className="text-[9px] text-cyan-200/75 line-clamp-1 mt-1 font-medium">
                  {nativeTitle}
                </span>
              )}
            </div>
            <div className="relative z-10 w-full flex items-center justify-center gap-1.5 text-[8.5px] font-extrabold uppercase tracking-widest text-zinc-400">
              <span>{normalizedFormat}</span>
              {releaseYear && <span>• {releaseYear}</span>}
            </div>
          </div>
        ) : (
          <>
            {(!imgLoaded || !posterUrl) && (
              <div className="absolute inset-0 bg-[#0b1326] animate-pulse">
                <RealLoaderOverlay variant="card" size="sm" testId="card-poster-loader" />
              </div>
            )}
            {posterUrl && (
              <img
                ref={imgRef}
                src={posterUrl}
                alt={displayTitle}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onLoad={() => setImgLoaded(true)}
                onError={handleImageError}
                className={cn(
                  "w-full h-full object-cover object-center transition-all duration-500 group-hover:scale-105",
                  imgLoaded ? "opacity-100" : "opacity-0"
                )}
              />
            )}
          </>
        )}

        {/* Cinematic Gradient Overlays */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#060a14] via-[#060a14]/20 to-transparent opacity-75 group-hover:opacity-90 transition-opacity pointer-events-none" />

        {/* Floating Play Button on Hover */}
        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-200 scale-90 group-hover:scale-100 pointer-events-none">
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-blue-600 to-cyan-400 p-[1px] shadow-[0_0_16px_rgba(0,210,255,0.8)]">
            <div className="w-full h-full bg-[#060a14]/95 rounded-full flex items-center justify-center pl-0.5 text-white">
              <Play size={16} className="fill-white text-white" />
            </div>
          </div>
        </div>

        {/* Sleek Minimalist Top Badges */}
        <div className="absolute top-2 left-2 right-2 flex justify-between items-center gap-1 pointer-events-none z-10">
          {imdbScore ? (
            <span className="bg-[#FFC857] text-black font-black text-[8px] sm:text-[9px] px-1.5 py-0.5 rounded-md shadow flex items-center gap-0.5 leading-none shrink-0">
              <Star size={8} fill="black" />
              {imdbScore}
            </span>
          ) : (
            <span />
          )}

          {audioTrackBadge && (
            <span className={cn(
              "px-1.5 py-0.5 rounded-md text-[8px] sm:text-[8.5px] font-bold uppercase tracking-wider leading-none shadow-sm shrink-0",
              audioTrackBadge.toLowerCase().includes('hindi') || audioTrackBadge.toLowerCase().includes('multi')
                ? "bg-amber-500/95 text-black border border-amber-300 font-extrabold"
                : audioTrackBadge.toLowerCase().includes('dub')
                  ? "bg-blue-600/90 text-white border border-blue-400/40"
                  : "bg-black/85 text-cyan-300 border border-cyan-500/35"
            )}>
              {audioTrackBadge}
            </span>
          )}
        </div>

        {/* Bottom-Left Format Badge & Bottom-Right Quality/Episode Pill */}
        <div className="absolute bottom-2 left-2 right-2 pointer-events-none z-10 flex justify-between items-center gap-1">
          <span className="text-[7.5px] sm:text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#061826]/90 text-cyan-200 border border-cyan-400/35 leading-none">
            {normalizedFormat}
          </span>
          <span className="text-[7.5px] font-bold px-1.5 py-0.5 rounded bg-black/85 text-zinc-300 border border-white/10 leading-none">
            {isMovie ? 'MOVIE' : (anime.episodes ? `${anime.episodes} EP` : 'HD')}
          </span>
        </div>
      </div>

      {/* Refined Compact Info Body */}
      <div className="p-2 sm:p-2.5 relative z-10 flex flex-col justify-between bg-gradient-to-b from-[#0c1427] to-[#080e1c]">
        <h3 className="font-bold text-[11px] sm:text-xs leading-snug line-clamp-1 group-hover:text-cyan-400 transition-colors text-white">
          {displayTitle}
        </h3>
        {nativeTitle && (
          <p className="text-[9.5px] sm:text-[10px] text-zinc-400/90 line-clamp-1 leading-tight mt-0.5 font-medium">
            {nativeTitle}
          </p>
        )}

        <div className="flex items-center justify-between mt-1.5 text-[9px] sm:text-[10px] text-zinc-400 font-medium gap-1">
          <div className="flex items-center gap-1 min-w-0">
            <span className="uppercase text-[8px] sm:text-[8.5px] font-extrabold px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-200 border border-white/10 leading-none shrink-0">
              {normalizedFormat}
            </span>
            {releaseYear && (
              <span className="text-[8.5px] sm:text-[9px] text-zinc-400 truncate">
                {releaseYear}
              </span>
            )}
          </div>
          <span className="text-cyan-400/90 font-semibold text-[8.5px] sm:text-[9px] shrink-0">
            {isMovie ? 'Movie' : (anime.episodes ? `${anime.episodes} EP` : 'Anime')}
          </span>
        </div>
      </div>
    </Link>
  );
});
