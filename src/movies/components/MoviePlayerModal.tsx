import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  Captions,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  Volume2,
  X,
} from 'lucide-react';
import type { MovieAudioVariant, MovieEpisode, MovieItem } from '../types';
import { fetchMovieStreamSources, type MovieStreamSourceResponse } from '../lib/movieApi';

interface MoviePlayerModalProps {
  movie: MovieItem;
  initialVariant?: MovieAudioVariant;
  initialEpisode?: MovieEpisode;
  onClose: () => void;
}

export const MoviePlayerModal: React.FC<MoviePlayerModalProps> = ({
  movie,
  initialVariant,
  initialEpisode,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [selectedVariant, setSelectedVariant] = useState<MovieAudioVariant>(
    initialVariant ||
      movie.audioVariants[0] || {
        id: 'default',
        label: movie.primaryLanguage || 'Original',
        language: movie.primaryLanguage || 'Original',
        type: 'original',
        quality: '1080p HD',
        audioFormat: 'Original',
      }
  );
  const [activeEpisode, setActiveEpisode] = useState<MovieEpisode | undefined>(initialEpisode);
  const [loading, setLoading] = useState(true);
  const [streamData, setStreamData] = useState<MovieStreamSourceResponse | null>(null);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ id: number; name: string; lang: string }>>([]);
  const [activeAudioTrackId, setActiveAudioTrackId] = useState<number>(-1);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const allEpisodes = movie.seasons?.flatMap((s) =>
    s.episodes.map((ep) => ({ ...ep, seasonNumber: s.seasonNumber }))
  );

  const activeSeasonNumber =
    (activeEpisode && allEpisodes?.find((e) => e.id === activeEpisode.id)?.seasonNumber) ||
    (movie.mediaType === 'series' ? 1 : undefined);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Fetch real verified HLS/MP4 stream from /api/movies/sources/:id
  useEffect(() => {
    let active = true;
    setLoading(true);
    setPlaybackError(null);
    setHlsAudioTracks([]);
    setActiveAudioTrackId(-1);

    fetchMovieStreamSources({
      id: movie.id,
      mediaType: movie.mediaType,
      season: activeSeasonNumber,
      episode: activeEpisode?.episodeNumber,
      language: selectedVariant.language,
    }).then((res) => {
      if (!active) return;
      setStreamData(res);
      if (!res.success || !res.streamUrl) {
        setPlaybackError(res.error || 'No verified playable stream available for this title.');
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [movie.id, movie.mediaType, activeSeasonNumber, activeEpisode?.episodeNumber, selectedVariant.language, retryTick]);

  // Bind verified HLS.js or HTML5 MP4 playback
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamData?.success || !streamData.streamUrl) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const url = streamData.streamUrl;
    if (streamData.playbackMode === 'hls') {
      if (Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true });
        hlsRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          const tracks = (hls.audioTracks || []).map((t, idx) => ({
            id: typeof t.id === 'number' ? t.id : idx,
            name: t.name || t.lang || `Track ${idx + 1}`,
            lang: t.lang || '',
          }));
          setHlsAudioTracks(tracks);
          setActiveAudioTrackId(hls.audioTrack);
          video.play().catch(() => {});
        });
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_evt, data) => {
          setActiveAudioTrackId(data.id);
        });
        hls.on(Hls.Events.ERROR, (_evt, errData) => {
          if (errData.fatal) {
            setPlaybackError(`HLS playback error (${errData.details || errData.type}).`);
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
        video.play().catch(() => {});
      } else {
        setPlaybackError('This browser does not support HLS playback.');
      }
    } else if (streamData.playbackMode === 'mp4') {
      video.src = url;
      video.play().catch(() => {});
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [streamData]);

  const currentEpIndex =
    activeEpisode && allEpisodes
      ? allEpisodes.findIndex((e) => e.id === activeEpisode.id)
      : -1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Playing ${movie.title}`}
      className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6"
    >
      <div className="w-full max-w-5xl rounded-2xl bg-[#070d1e] border border-white/15 overflow-hidden shadow-2xl">
        {/* Top bar */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-white/10 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-movie-display text-sm sm:text-base font-bold text-white truncate">
              {movie.title}
              {activeEpisode
                ? ` — S${activeSeasonNumber || 1} E${activeEpisode.episodeNumber}: ${activeEpisode.title}`
                : ''}
            </p>
            <p className="text-xs text-slate-400 truncate">
              {selectedVariant.label}
              {streamData?.quality ? ` · ${streamData.quality}` : ''}
              {streamData?.playbackMode ? ` · ${streamData.playbackMode.toUpperCase()}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close player"
            className="min-w-[40px] min-h-[40px] rounded-lg bg-white/10 hover:bg-white/20 text-white inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        {/* Real Verified Video Canvas */}
        <div className="relative aspect-video bg-black overflow-hidden flex items-center justify-center">
          {loading ? (
            <div className="flex flex-col items-center gap-3 text-slate-300 text-sm">
              <Loader2 size={28} className="animate-spin text-sky-400" />
              <span>Resolving verified stream from AnOvA Movie API...</span>
            </div>
          ) : playbackError || !streamData?.streamUrl ? (
            <div className="max-w-md px-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 flex items-center justify-center mx-auto">
                <AlertTriangle size={22} />
              </div>
              <p className="text-sm font-bold text-white">Stream Unavailable</p>
              <p className="text-xs text-slate-300 leading-relaxed">
                {playbackError || 'AnOvA Movie API did not return a playable HLS or MP4 stream.'}
              </p>
              <button
                type="button"
                onClick={() => setRetryTick((t) => t + 1)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                <RefreshCw size={13} />
                Retry Stream
              </button>
            </div>
          ) : (
            <video
              ref={videoRef}
              controls
              playsInline
              crossOrigin="anonymous"
              className="w-full h-full bg-black"
            >
              {(streamData.subtitles || []).map((sub, idx) => (
                <track
                  key={`${sub.url}-${idx}`}
                  kind="subtitles"
                  src={sub.url}
                  srcLang={sub.lang}
                  label={sub.label}
                  default={idx === 0}
                />
              ))}
            </video>
          )}
        </div>

        {/* Controls Footer — Real Audio Tracks, Variants & Episodes */}
        <div className="p-4 sm:p-5 bg-[#050a17] border-t border-white/10 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {/* Actual HLS Audio Tracks (only when present in manifest) */}
            {hlsAudioTracks.length > 1 ? (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                  <Volume2 size={14} className="text-sky-400" />
                  HLS Audio Tracks:
                </span>
                {hlsAudioTracks.map((trk) => (
                  <button
                    key={trk.id}
                    type="button"
                    onClick={() => {
                      if (hlsRef.current) {
                        hlsRef.current.audioTrack = trk.id;
                        setActiveAudioTrackId(trk.id);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      activeAudioTrackId === trk.id
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]'
                    }`}
                  >
                    {trk.name}
                  </button>
                ))}
              </div>
            ) : movie.audioVariants.length > 1 ? (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                  <Volume2 size={14} className="text-sky-400" />
                  Language:
                </span>
                {movie.audioVariants.map((variant) => (
                  <button
                    key={variant.id}
                    type="button"
                    onClick={() => setSelectedVariant(variant)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      selectedVariant.id === variant.id
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]'
                    }`}
                  >
                    {variant.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <Volume2 size={14} className="text-sky-400" />
                <span>Audio: {selectedVariant.label}</span>
              </div>
            )}

            {/* Subtitles count badge (actual tracks only) */}
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <Captions size={14} className="text-sky-400" />
              <span>
                {streamData?.subtitles && streamData.subtitles.length > 0
                  ? `${streamData.subtitles.length} Subtitle Track${streamData.subtitles.length > 1 ? 's' : ''} Loaded`
                  : 'No external subtitles reported'}
              </span>
            </div>
          </div>

          {allEpisodes && allEpisodes.length > 1 && activeEpisode && (
            <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={currentEpIndex <= 0}
                onClick={() => {
                  if (currentEpIndex > 0) setActiveEpisode(allEpisodes[currentEpIndex - 1]);
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <ChevronLeft size={14} />
                Previous Episode
              </button>
              <span className="text-xs text-slate-400">
                Episode {activeEpisode.episodeNumber} of {allEpisodes.length}
              </span>
              <button
                type="button"
                disabled={currentEpIndex < 0 || currentEpIndex >= allEpisodes.length - 1}
                onClick={() => {
                  if (currentEpIndex >= 0 && currentEpIndex < allEpisodes.length - 1) {
                    setActiveEpisode(allEpisodes[currentEpIndex + 1]);
                  }
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                Next Episode
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
