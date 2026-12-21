import React from 'react';
import { Loader2, RefreshCw, AlertCircle, Play, MonitorPlay, Server, Volume2, Subtitles, Mic } from 'lucide-react';
import type { ZanixResolvedServer } from '../lib/zanixApi';
import { cn } from '../lib/utils';

interface ZanixWatchPanelProps {
  activeSource: 'anivault' | 'zanix';
  onSelectSource: (source: 'anivault' | 'zanix') => void;
  episode: number;
  audio: 'sub' | 'dub' | 'raw';
  hasSub: boolean;
  hasDub: boolean;
  hasRaw?: boolean;
  onSelectAudio: (mode: 'sub' | 'dub' | 'raw') => void;
  servers: ZanixResolvedServer[];
  selectedServerCode: string;
  onSelectServer: (server: ZanixResolvedServer) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  activeAniVaultLabel?: string;
}

export function ZanixWatchPanel({
  activeSource,
  onSelectSource,
  episode,
  audio,
  hasSub,
  hasDub,
  hasRaw = false,
  onSelectAudio,
  servers,
  selectedServerCode,
  onSelectServer,
  loading,
  error,
  onRetry,
  activeAniVaultLabel,
}: ZanixWatchPanelProps) {
  const activeZanixServer = React.useMemo(
    () => servers.find((s) => s.serverCode === selectedServerCode) || null,
    [servers, selectedServerCode]
  );

  const normalizedAudio: 'sub' | 'dub' | 'raw' =
    audio === 'dub' ? 'dub' : audio === 'raw' ? 'raw' : 'sub';

  const statusBadgeText = React.useMemo(() => {
    if (activeSource === 'anivault') {
      return activeAniVaultLabel ? `AniVault · ${activeAniVaultLabel}` : 'AniVault Active';
    }
    if (loading) return 'Zanix · Resolving...';
    if (activeZanixServer) {
      const modeTag =
        activeZanixServer.playbackMode === 'direct'
          ? 'HLS'
          : activeZanixServer.playbackMode === 'iframe'
          ? 'Embed'
          : 'Unavailable';
      return `Zanix · ${activeZanixServer.serverName} (${modeTag}) · ${activeZanixServer.languageLabel}`;
    }
    return `Zanix · ${
      normalizedAudio === 'dub'
        ? 'English (DUB)'
        : normalizedAudio === 'raw'
        ? 'RAW'
        : 'Japanese (SUB)'
    }`;
  }, [activeSource, activeAniVaultLabel, loading, activeZanixServer, normalizedAudio]);

  return (
    <div className="space-y-2.5">
      {/* Compact Provider Selector Bar */}
      <div className="bg-[#090b0f] border border-white/10 rounded-xl px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 pr-1">
            <Server size={13} className="text-emerald-400 shrink-0" />
            <span>Provider</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectSource('anivault')}
              className={cn(
                'min-h-[32px] px-3 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap',
                activeSource === 'anivault'
                  ? 'bg-emerald-500/15 border-emerald-500/55 text-emerald-300'
                  : 'bg-[#111319] border-white/10 text-zinc-300 hover:border-white/25 hover:text-white'
              )}
            >
              AniVault
            </button>
            <button
              type="button"
              onClick={() => onSelectSource('zanix')}
              className={cn(
                'min-h-[32px] px-3 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5',
                activeSource === 'zanix'
                  ? 'bg-emerald-500/15 border-emerald-500/55 text-emerald-300'
                  : 'bg-[#111319] border-white/10 text-zinc-300 hover:border-white/25 hover:text-white'
              )}
            >
              <span>Zanix</span>
              {activeSource === 'zanix' && loading && (
                <Loader2 size={11} className="animate-spin text-emerald-400" />
              )}
            </button>
          </div>
        </div>

        <div className="text-[11px] font-medium text-zinc-400 truncate max-w-full sm:max-w-[340px]">
          <span className={activeSource === 'zanix' ? 'text-emerald-300' : 'text-zinc-300'}>
            {statusBadgeText}
          </span>
        </div>
      </div>

      {/* Zanix Audio + Server Controls (shown when Zanix provider is selected) */}
      {activeSource === 'zanix' && (
        <div className="bg-[#090b0f] border border-white/10 rounded-xl p-3 sm:p-4 space-y-3">
          {/* Audio Row — strict SUB / DUB separation */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 pb-3 border-b border-white/[0.08]">
            <div className="flex items-center gap-1.5 sm:w-28 text-zinc-400 font-medium text-[11px] shrink-0">
              <Volume2 size={13} className="text-emerald-400" />
              <span>Audio (Ep {episode})</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onSelectAudio('sub')}
                className={cn(
                  'min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap',
                  normalizedAudio === 'sub'
                    ? 'bg-emerald-500/15 border-emerald-500/55 text-emerald-300'
                    : hasSub
                    ? 'bg-[#111319] border-white/10 text-zinc-300 hover:border-white/25 hover:text-white'
                    : 'bg-[#111319]/60 border-white/5 text-zinc-500 hover:text-zinc-400'
                )}
              >
                <Subtitles size={12} />
                <span>Japanese (SUB)</span>
                {!loading && !hasSub && (
                  <span className="text-[10px] text-zinc-500 font-normal">N/A</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => onSelectAudio('dub')}
                className={cn(
                  'min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap',
                  normalizedAudio === 'dub'
                    ? 'bg-emerald-500/15 border-emerald-500/55 text-emerald-300'
                    : hasDub
                    ? 'bg-[#111319] border-white/10 text-zinc-300 hover:border-white/25 hover:text-white'
                    : 'bg-[#111319]/60 border-white/5 text-zinc-500 hover:text-zinc-400'
                )}
              >
                <Mic size={12} />
                <span>English (DUB)</span>
                {!loading && !hasDub && (
                  <span className="text-[10px] text-zinc-500 font-normal">N/A</span>
                )}
              </button>

              <button
                type="button"
                data-testid="zanix-audio-raw"
                onClick={() => onSelectAudio('raw')}
                className={cn(
                  'min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap',
                  normalizedAudio === 'raw'
                    ? 'bg-amber-500/15 border-amber-500/55 text-amber-300'
                    : hasRaw
                    ? 'bg-[#111319] border-white/10 text-zinc-300 hover:border-white/25 hover:text-white'
                    : 'bg-[#111319]/60 border-white/5 text-zinc-500 hover:text-zinc-400'
                )}
              >
                <MonitorPlay size={12} />
                <span>RAW</span>
                {!loading && !hasRaw && (
                  <span className="text-[10px] text-zinc-500 font-normal">N/A</span>
                )}
              </button>
            </div>
          </div>

          {/* Servers Row */}
          <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3">
            <div className="flex items-center gap-1.5 sm:w-28 text-zinc-400 font-medium text-[11px] shrink-0 sm:pt-1.5">
              <MonitorPlay size={13} className="text-emerald-400" />
              <span>Zanix Servers</span>
            </div>

            <div className="flex-1 min-w-0 space-y-2.5">
              {loading ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400 py-1.5">
                  <Loader2 size={14} className="animate-spin text-emerald-400 shrink-0" />
                  <span>
                    Loading Zanix{' '}
                    {normalizedAudio === 'dub'
                      ? 'English (DUB)'
                      : normalizedAudio === 'raw'
                      ? 'RAW'
                      : 'Japanese (SUB)'}{' '}
                    servers for Episode {episode}...
                  </span>
                </div>
              ) : servers.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {servers.map((srv) => {
                    const isSelected = srv.serverCode === selectedServerCode;
                    const isAvailable = srv.available && srv.playbackMode !== 'unavailable';
                    const isDirect = srv.playbackMode === 'direct';
                    const resBadge =
                      isDirect && srv.resolution
                        ? srv.resolution.includes('1080')
                          ? '1080p HLS'
                          : srv.resolution.includes('720')
                          ? '720p HLS'
                          : 'HLS'
                        : isDirect
                        ? 'HLS'
                        : srv.playbackMode === 'iframe'
                        ? 'Embed'
                        : 'Unavailable';

                    return (
                      <button
                        key={`${srv.audioType}-${srv.serverCode}-${srv.serverId}`}
                        type="button"
                        disabled={!isAvailable}
                        title={
                          isAvailable
                            ? `${srv.serverName} — ${srv.languageLabel} (${resBadge})`
                            : srv.failureReason || `${srv.serverName} is currently unavailable`
                        }
                        onClick={() => {
                          if (isAvailable) onSelectServer(srv);
                        }}
                        className={cn(
                          'min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors flex items-center gap-1.5 whitespace-nowrap',
                          !isAvailable
                            ? 'bg-[#0e1016] border-white/5 text-zinc-500 cursor-not-allowed opacity-70'
                            : isSelected
                            ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300 cursor-pointer'
                            : 'bg-[#111319] border-white/10 text-zinc-200 hover:border-emerald-500/40 hover:text-white cursor-pointer'
                        )}
                      >
                        {isAvailable && isSelected && (
                          <Play size={10} className="fill-emerald-400 text-emerald-400 shrink-0" />
                        )}
                        <span>{srv.serverName}</span>
                        <span
                          className={cn(
                            'text-[10px] px-1.5 py-0.5 rounded font-medium',
                            !isAvailable
                              ? 'bg-red-500/10 text-red-400/80'
                              : isDirect
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-white/10 text-zinc-300'
                          )}
                        >
                          {resBadge}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={onRetry}
                    title="Re-check Zanix servers"
                    className="min-h-[34px] px-2.5 py-1.5 rounded-md text-xs font-semibold border border-white/10 bg-[#111319] text-zinc-300 hover:border-white/25 hover:text-white transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw size={12} />
                    <span>Retry</span>
                  </button>
                </div>
              ) : !error ? (
                <p className="text-xs text-zinc-400 py-1">
                  No Zanix servers listed for Episode {episode} ({normalizedAudio.toUpperCase()}).
                </p>
              ) : null}

              {/* Active subtitle count readout for R-Cloud direct HLS */}
              {!loading && activeZanixServer && activeZanixServer.playbackMode === 'direct' && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                  <span>
                    Stream: <strong className="text-zinc-200">{activeZanixServer.serverName}</strong>
                  </span>
                  <span>·</span>
                  <span>
                    Audio: <strong className="text-emerald-300">{activeZanixServer.languageLabel}</strong>
                  </span>
                  {activeZanixServer.subtitles.length > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        Subtitles: <strong className="text-zinc-200">{activeZanixServer.subtitles.length} tracks</strong>
                      </span>
                    </>
                  )}
                </div>
              )}

              {/* Honest Error / Unavailable Banner with Retry & Manual Switch */}
              {error && !loading && (
                <div className="bg-red-500/10 border border-red-500/25 rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-start gap-2 text-xs text-red-200">
                    <AlertCircle size={14} className="text-red-400 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={onRetry}
                      className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <RefreshCw size={11} />
                      <span>Retry</span>
                    </button>
                    {(normalizedAudio === 'dub' || normalizedAudio === 'raw') && hasSub && (
                      <button
                        type="button"
                        onClick={() => onSelectAudio('sub')}
                        className="px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        Switch to SUB
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectSource('anivault')}
                      className="px-2.5 py-1 rounded-md bg-white/5 hover:bg-white/10 border border-white/15 text-zinc-200 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      Use AniVault
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
