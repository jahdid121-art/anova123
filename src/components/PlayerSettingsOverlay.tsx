import React from 'react';
import {
  Headphones,
  X,
  Check,
  RefreshCw,
} from 'lucide-react';
import { cn } from '../lib/utils';

export interface InStreamAudioOption {
  id: number;
  name: string;
  lang: string;
  label: string;
  isDefault?: boolean;
}

export interface AvailableStreamAudioOption {
  key: string;
  label: string;
  sublabel?: string;
  type: 'sub' | 'dub';
  lang?: string;
  isActive: boolean;
  onSelect: () => void;
}

export interface PlayerSettingsOverlayProps {
  visible: boolean;
  isOpen: boolean;
  onToggleOpen: (open: boolean) => void;
  // Audio tracks (in-stream HLS tracks + all real SUB/DUB/Hindi episode languages)
  inStreamAudioTracks: InStreamAudioOption[];
  activeInStreamAudioTrackId: number;
  onSelectInStreamAudioTrack: (trackId: number, label: string) => void;
  availableServerAudioOptions: AvailableStreamAudioOption[];
  isSwitchingAudio?: boolean;
  activeServerName?: string;
}

export const PlayerSettingsOverlay: React.FC<PlayerSettingsOverlayProps> = ({
  visible,
  isOpen,
  onToggleOpen,
  inStreamAudioTracks,
  activeInStreamAudioTrackId,
  onSelectInStreamAudioTrack,
  availableServerAudioOptions,
  isSwitchingAudio = false,
  activeServerName,
}) => {
  const hasAudio = inStreamAudioTracks.length > 0 || availableServerAudioOptions.length > 0;

  if (!visible || !hasAudio) return null;

  return (
    <>
      {/* Compact Audio Switch (Headphones) button positioned inline at bottom-right beside CC/More controls */}
      <button
        type="button"
        data-testid="player-audio-dock-btn"
        aria-label="Switch Audio (SUB / DUB / Hindi)"
        title="Switch Audio Track (SUB / DUB / Hindi)"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggleOpen(!isOpen);
        }}
        className={cn(
          'absolute bottom-1.5 right-1.5 sm:bottom-2 sm:right-2.5 z-[45] w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center transition-all cursor-pointer pointer-events-auto border backdrop-blur-md',
          isOpen
            ? 'bg-[#00e5ff]/85 text-black border-[#00e5ff] shadow-[0_0_12px_rgba(0,229,255,0.45)]'
            : 'bg-black/30 text-white/90 border-white/15 hover:bg-black/55 hover:border-[#00e5ff]/55 hover:text-[#00e5ff] shadow-sm'
        )}
      >
        {isSwitchingAudio ? (
          <RefreshCw size={15} className="animate-spin" />
        ) : (
          <Headphones size={16} />
        )}
      </button>

      {/* Focused Dark-Navy Audio Track Switcher Popover (bounded cleanly within player height) */}
      {isOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          data-testid="player-settings-popover"
          className="absolute bottom-11 sm:bottom-12 right-1.5 sm:right-2.5 z-[55] w-[236px] sm:w-[276px] max-w-[calc(100vw-16px)] max-h-[calc(100%-3.25rem)] rounded-2xl bg-[#070b15]/88 backdrop-blur-xl border border-white/15 shadow-[0_16px_42px_rgba(0,0,0,0.85)] flex flex-col overflow-hidden pointer-events-auto"
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/10 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <Headphones size={13} className="text-[#00e5ff] shrink-0" />
              <div className="min-w-0">
                <span className="text-[11px] font-bold tracking-wide text-white block truncate leading-tight">
                  Audio Tracks
                </span>
                {activeServerName && (
                  <span className="text-[9px] text-slate-400 block truncate leading-tight">
                    {activeServerName}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close audio tracks"
              onClick={() => onToggleOpen(false)}
              className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X size={13} />
            </button>
          </div>

          <div className="p-2 flex-1 min-h-0 overflow-y-auto custom-scrollbar space-y-2.5" data-testid="quick-audio-tracks">
            {inStreamAudioTracks.length > 0 && (
              <div className="space-y-1">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-emerald-400 block px-0.5">
                  Stream Audio ({inStreamAudioTracks.length})
                </span>
                <div className="flex flex-col gap-1">
                  {inStreamAudioTracks.map((track) => {
                    const isActive = activeInStreamAudioTrackId === track.id;
                    return (
                      <button
                        key={`pop-aud-${track.id}`}
                        type="button"
                        onClick={() => {
                          onSelectInStreamAudioTrack(track.id, track.label);
                          onToggleOpen(false);
                        }}
                        className={cn(
                          'w-full min-h-[34px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border flex items-center justify-between gap-2 cursor-pointer transition-all text-left',
                          isActive
                            ? 'bg-[#00e5ff] text-black border-[#00e5ff] shadow-[0_0_10px_rgba(0,229,255,0.3)]'
                            : 'bg-[#0d1528]/80 text-slate-200 border-white/10 hover:bg-[#13203b] hover:border-white/25'
                        )}
                      >
                        <span className="truncate">{track.label}</span>
                        {isActive && <Check size={12} className="shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {availableServerAudioOptions.length > 0 && (
              <div className="space-y-1">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-[#00e5ff] block px-0.5">
                  SUB / DUB / Languages ({availableServerAudioOptions.length})
                </span>
                <div className="flex flex-col gap-1">
                  {availableServerAudioOptions.map((opt) => (
                    <button
                      key={`pop-srv-aud-${opt.key}`}
                      type="button"
                      disabled={isSwitchingAudio}
                      onClick={() => {
                        opt.onSelect();
                        onToggleOpen(false);
                      }}
                      className={cn(
                        'w-full min-h-[34px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border flex items-center justify-between gap-2 cursor-pointer transition-all text-left disabled:opacity-60',
                        opt.isActive
                          ? 'bg-white text-black border-white shadow-sm'
                          : 'bg-[#0d1528]/80 text-slate-200 border-white/10 hover:bg-[#13203b] hover:border-white/25'
                      )}
                    >
                      <div className="min-w-0">
                        <span className="block truncate leading-tight">{opt.label}</span>
                        {opt.sublabel && (
                          <span
                            className={cn(
                              'text-[9px] block truncate leading-tight',
                              opt.isActive ? 'text-slate-600' : 'text-slate-400'
                            )}
                          >
                            {opt.sublabel}
                          </span>
                        )}
                      </div>
                      {opt.isActive && <Check size={12} className="shrink-0" />}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
