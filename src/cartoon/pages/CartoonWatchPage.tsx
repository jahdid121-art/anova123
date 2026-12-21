import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import Hls from 'hls.js';
import {
  AlertTriangle,
  ArrowLeft,
  Captions,
  Loader2,
  PowerOff,
  Server,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import {
  fetchCartoonMovieStreams,
  fetchCartoonSeriesStreams,
  refreshCartoonServerTracks,
} from '../api';
import type {
  CartoonAudioTrack,
  CartoonContentType,
  CartoonServerOption,
  CartoonStreamResult,
  CartoonSubtitleTrack,
} from '../types';

interface CartoonWatchPageProps {
  contentType: CartoonContentType;
}

export function CartoonWatchPage({ contentType }: CartoonWatchPageProps) {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const isSeries = contentType === 'series';
  const season = Number.parseInt(searchParams.get('season') || '1', 10) || 1;
  const ep = Number.parseInt(searchParams.get('ep') || '1', 10) || 1;

  const [loading, setLoading] = useState(true);
  const [streamData, setStreamData] = useState<CartoonStreamResult | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<string>('');

  // Server-scoped audio & subtitle tracks: ALWAYS cleared & refreshed on server change
  const [audioTracks, setAudioTracks] = useState<CartoonAudioTrack[]>([]);
  const [subtitles, setSubtitles] = useState<CartoonSubtitleTrack[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<string>('');
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>('off');
  const [tracksRefreshing, setTracksRefreshing] = useState(false);

  const serverSwitchSeqRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setStreamData(null);
    setSelectedServerId('');
    setAudioTracks([]);
    setSubtitles([]);
    setSelectedAudioId('');
    setSelectedSubtitleId('off');

    const loader = isSeries
      ? fetchCartoonSeriesStreams(id, season, ep)
      : fetchCartoonMovieStreams(id);

    loader
      .then((res) => {
        if (cancelled) return;
        setStreamData(res);
        if (res.available && res.servers.length > 0) {
          const first = res.servers[0];
          setSelectedServerId(first.serverId);
          setAudioTracks(first.audioTracks);
          setSubtitles(first.subtitles);
          setSelectedAudioId(first.audioTracks[0]?.id || '');
          setSelectedSubtitleId('off');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, isSeries, season, ep]);

  const activeServer: CartoonServerOption | null =
    streamData?.servers.find((s) => s.serverId === selectedServerId) || null;

  const handleSelectServer = async (nextServer: CartoonServerOption) => {
    if (nextServer.serverId === selectedServerId) return;

    const switchSeq = ++serverSwitchSeqRef.current;

    // 1. Immediately clear previous server tracks so stale tracks are NEVER retained
    setSelectedServerId(nextServer.serverId);
    setAudioTracks([]);
    setSubtitles([]);
    setSelectedAudioId('');
    setSelectedSubtitleId('off');
    setTracksRefreshing(true);

    try {
      // 2. Refresh audio tracks & subtitles specifically for the newly selected server
      const refreshed = await refreshCartoonServerTracks({
        serverId: nextServer.serverId,
        type: contentType,
        id,
        season: isSeries ? season : undefined,
        ep: isSeries ? ep : undefined,
      });

      if (switchSeq !== serverSwitchSeqRef.current) return;

      const freshAudio = refreshed.found ? refreshed.audioTracks : nextServer.audioTracks;
      const freshSubs = refreshed.found ? refreshed.subtitles : nextServer.subtitles;
      setAudioTracks(freshAudio);
      setSubtitles(freshSubs);
      setSelectedAudioId(freshAudio[0]?.id || '');
      setSelectedSubtitleId('off');
    } catch {
      if (switchSeq !== serverSwitchSeqRef.current) return;
      setAudioTracks(nextServer.audioTracks);
      setSubtitles(nextServer.subtitles);
      setSelectedAudioId(nextServer.audioTracks[0]?.id || '');
      setSelectedSubtitleId('off');
    } finally {
      if (switchSeq === serverSwitchSeqRef.current) {
        setTracksRefreshing(false);
      }
    }
  };

  // Attach HLS / MP4 when direct streamUrl is provided
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeServer || activeServer.playbackType === 'iframe' || !activeServer.streamUrl) {
      return;
    }

    let hls: Hls | null = null;
    if (activeServer.playbackType === 'hls' && Hls.isSupported()) {
      hls = new Hls({ enableWorker: true });
      hls.loadSource(activeServer.streamUrl);
      hls.attachMedia(video);
    } else {
      video.src = activeServer.streamUrl;
    }

    return () => {
      if (hls) {
        hls.destroy();
      } else {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [activeServer?.serverId, activeServer?.streamUrl, activeServer?.playbackType]);

  // Sync HTML5 textTrack visibility whenever the user toggles subtitles
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    const activeIndex =
      selectedSubtitleId === 'off'
        ? -1
        : subtitles.findIndex((sub) => sub.id === selectedSubtitleId);
    for (let i = 0; i < video.textTracks.length; i += 1) {
      video.textTracks[i].mode = i === activeIndex ? 'showing' : 'hidden';
    }
  }, [selectedSubtitleId, subtitles, activeServer?.serverId]);

  const backHref = isSeries
    ? `/cartoon/series/${encodeURIComponent(id)}`
    : `/cartoon/movies/${encodeURIComponent(id)}`;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link
          to={backHref}
          className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-400 hover:text-[#00d2ff]"
        >
          <ArrowLeft size={15} />
          <span>Back to Details</span>
        </Link>
        <div className="text-xs font-bold uppercase tracking-wider text-[#00d2ff]">
          {isSeries ? `Cartoon Series • S${season} E${ep}` : 'Cartoon Movie Player'}
        </div>
      </div>

      {/* Player Surface */}
      <div className="overflow-hidden rounded-3xl border border-blue-500/20 bg-[#050811] shadow-2xl">
        <div className="relative aspect-video w-full bg-black">
          {loading ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 size={32} className="animate-spin text-[#00d2ff]" />
              <span className="text-sm">Validating Cartoon playback servers...</span>
            </div>
          ) : !streamData || !streamData.available || !activeServer ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-8 text-center">
              {streamData?.reasonCode === 'PROVIDER_DISABLED' ? (
                <PowerOff size={36} className="text-amber-400" />
              ) : streamData?.reasonCode?.startsWith('KARTOONS_') ? (
                <ShieldAlert size={36} className="text-amber-400" />
              ) : (
                <AlertTriangle size={36} className="text-rose-400" />
              )}
              <h2 className="text-lg font-bold text-white">Playback Currently Unavailable</h2>
              <p className="max-w-lg text-sm text-zinc-300">
                {streamData?.message ||
                  'No validated stream was returned for this exact Cartoon title/episode.'}
              </p>
              {streamData?.reasonCode && (
                <span className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-zinc-400">
                  {streamData.reasonCode}
                </span>
              )}
            </div>
          ) : activeServer.playbackType === 'iframe' && activeServer.embedUrl ? (
            <iframe
              key={activeServer.serverId}
              src={activeServer.embedUrl}
              title={`Cartoon Player - ${activeServer.name}`}
              className="h-full w-full border-0"
              allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
              allowFullScreen
              referrerPolicy="no-referrer"
            />
          ) : (
            <video
              ref={videoRef}
              key={activeServer.serverId}
              controls
              playsInline
              className="h-full w-full bg-black"
            >
              {subtitles.map((sub) => (
                <track
                  key={sub.id}
                  kind="subtitles"
                  src={sub.url}
                  srcLang={sub.language}
                  label={sub.label}
                  default={selectedSubtitleId === sub.id}
                />
              ))}
            </video>
          )}
        </div>

        {/* Controls Bar: Server Switcher + Freshly Refreshed Server Audio & Subtitles */}
        {streamData?.available && streamData.servers.length > 0 && (
          <div className="grid grid-cols-1 gap-6 border-t border-blue-500/15 bg-[#0a1020] p-5 md:grid-cols-3">
            {/* Servers */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-400">
                <Server size={14} className="text-[#00d2ff]" />
                <span>Validated Servers ({streamData.servers.length})</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {streamData.servers.map((srv) => (
                  <button
                    key={srv.serverId}
                    type="button"
                    onClick={() => handleSelectServer(srv)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                      srv.serverId === selectedServerId
                        ? 'bg-[#00d2ff] text-[#060a14]'
                        : 'border border-blue-500/20 bg-[#0d1630] text-zinc-300 hover:border-[#00d2ff]/50 hover:text-white'
                    }`}
                  >
                    {srv.name}
                    {srv.quality ? ` • ${srv.quality}` : ''}
                  </button>
                ))}
              </div>
            </div>

            {/* Audio Tracks for Active Server */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-400">
                <Volume2 size={14} className="text-[#00d2ff]" />
                <span>Audio Tracks (Current Server)</span>
              </div>
              {activeServer?.provider === 'bingeapi' ? (
                <p className="text-xs text-zinc-400">Audio selection is managed inside the BingeAPI player.</p>
              ) : tracksRefreshing ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <Loader2 size={13} className="animate-spin text-[#00d2ff]" />
                  <span>Refreshing tracks for {activeServer?.name}...</span>
                </div>
              ) : audioTracks.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No separate audio track metadata returned by this server.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {audioTracks.map((track) => (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => setSelectedAudioId(track.id)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                        selectedAudioId === track.id
                          ? 'border border-[#00d2ff] bg-[#00d2ff]/15 text-[#00d2ff]'
                          : 'border border-white/10 bg-[#0d1630] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {track.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subtitles for Active Server */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-400">
                <Captions size={14} className="text-[#00d2ff]" />
                <span>Subtitles (Current Server)</span>
              </div>
              {activeServer?.provider === 'bingeapi' ? (
                <p className="text-xs text-zinc-400">Subtitles are managed inside the BingeAPI player.</p>
              ) : tracksRefreshing ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <Loader2 size={13} className="animate-spin text-[#00d2ff]" />
                  <span>Refreshing subtitles...</span>
                </div>
              ) : subtitles.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No validated subtitles returned by this server.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedSubtitleId('off')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      selectedSubtitleId === 'off'
                        ? 'border border-[#00d2ff] bg-[#00d2ff]/15 text-[#00d2ff]'
                        : 'border border-white/10 bg-[#0d1630] text-zinc-300 hover:text-white'
                    }`}
                  >
                    Off
                  </button>
                  {subtitles.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => setSelectedSubtitleId(sub.id)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                        selectedSubtitleId === sub.id
                          ? 'border border-[#00d2ff] bg-[#00d2ff]/15 text-[#00d2ff]'
                          : 'border border-white/10 bg-[#0d1630] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
