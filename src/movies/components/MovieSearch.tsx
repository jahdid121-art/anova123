import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ServerOff,
  X,
} from 'lucide-react';
import { fetchMoviesHome, searchMoviesApi } from '../lib/movieApi';
import type { MovieItem } from '../types';
import { MovieCard } from './MovieCard';

const SEARCH_LANGUAGES = ['English', 'Hindi', 'Japanese', 'Korean', 'Spanish', 'Tamil', 'Telugu'];
const SEARCH_GENRES = [
  'Action',
  'Adventure',
  'Comedy',
  'Crime',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Sci-Fi',
  'Thriller',
];

interface MovieSearchProps {
  mode: 'overlay' | 'page';
  onClose?: () => void;
  onWatchNow?: (movie: MovieItem) => void;
}

const PAGE_SIZE = 12;

export const MovieSearch: React.FC<MovieSearchProps> = ({
  mode,
  onClose,
  onWatchNow,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();

  const [query, setQuery] = useState(() =>
    mode === 'page' ? searchParams.get('q') || '' : ''
  );
  const [mediaType, setMediaType] = useState<'all' | 'movie' | 'series'>(() => {
    if (mode !== 'page') return 'all';
    const t = searchParams.get('type');
    return t === 'movie' || t === 'series' ? t : 'all';
  });
  const [language, setLanguage] = useState<string>(() =>
    mode === 'page' ? searchParams.get('lang') || 'all' : 'all'
  );
  const [audioMode, setAudioMode] = useState<'all' | 'dub' | 'original'>(() => {
    if (mode !== 'page') return 'all';
    const a = searchParams.get('audio');
    return a === 'dub' || a === 'original' ? a : 'all';
  });
  const [genre, setGenre] = useState<string>(() =>
    mode === 'page' ? searchParams.get('genre') || 'all' : 'all'
  );
  const [page, setPage] = useState<number>(1);

  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawResults, setRawResults] = useState<MovieItem[]>([]);

  useEffect(() => {
    if (mode !== 'page') return;
    setQuery(searchParams.get('q') || '');
    const t = searchParams.get('type');
    setMediaType(t === 'movie' || t === 'series' ? t : 'all');
    setLanguage(searchParams.get('lang') || 'all');
    const a = searchParams.get('audio');
    setAudioMode(a === 'dub' || a === 'original' ? a : 'all');
    setGenre(searchParams.get('genre') || 'all');
    setPage(1);
  }, [mode, searchParams]);

  useEffect(() => {
    if (mode !== 'overlay') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, onClose]);

  const fetchResults = useCallback(
    async (qStr: string, typeFilter: 'all' | 'movie' | 'series') => {
      setLoading(true);
      setError(null);
      const trimmed = qStr.trim();
      if (trimmed) {
        const res = await searchMoviesApi(trimmed, typeFilter, 1);
        setConfigured(res.configured);
        if (res.success) {
          setRawResults(res.results);
        } else {
          setRawResults([]);
          setError(res.error || 'Movie search failed.');
        }
      } else {
        const res = await fetchMoviesHome();
        setConfigured(res.configured);
        if (res.success) {
          const merged = new Map<string, MovieItem>();
          for (const item of [...res.trending, ...res.movies, ...res.tvSeries]) {
            if (!merged.has(item.id)) merged.set(item.id, item);
          }
          setRawResults(Array.from(merged.values()));
        } else {
          setRawResults([]);
          setError(res.error || 'AnOvA Movie API is currently unavailable.');
        }
      }
      setLoading(false);
    },
    []
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchResults(query, mediaType);
    }, 260);
    return () => clearTimeout(timer);
  }, [query, mediaType, fetchResults]);

  const updatePageParams = (updates: {
    q?: string;
    type?: 'all' | 'movie' | 'series';
    lang?: string;
    audio?: 'all' | 'dub' | 'original';
    genre?: string;
  }) => {
    if (mode !== 'page') return;
    const next = new URLSearchParams(searchParams);
    const nextQ = updates.q !== undefined ? updates.q : query;
    const nextType = updates.type !== undefined ? updates.type : mediaType;
    const nextLang = updates.lang !== undefined ? updates.lang : language;
    const nextAudio = updates.audio !== undefined ? updates.audio : audioMode;
    const nextGenre = updates.genre !== undefined ? updates.genre : genre;

    if (nextQ.trim()) next.set('q', nextQ.trim());
    else next.delete('q');
    if (nextType !== 'all') next.set('type', nextType);
    else next.delete('type');
    if (nextLang !== 'all') next.set('lang', nextLang);
    else next.delete('lang');
    if (nextAudio !== 'all') next.set('audio', nextAudio);
    else next.delete('audio');
    if (nextGenre !== 'all') next.set('genre', nextGenre);
    else next.delete('genre');

    setSearchParams(next, { replace: true });
  };

  const filtered = useMemo(() => {
    return rawResults.filter((m) => {
      if (mediaType !== 'all' && m.mediaType !== mediaType) return false;
      if (genre !== 'all' && !m.genres.some((g) => g.toLowerCase() === genre.toLowerCase())) {
        return false;
      }
      if (audioMode === 'dub' && !m.isDubbed) return false;
      if (audioMode === 'original' && !m.isOriginalAudio) return false;
      if (language !== 'all') {
        const langLow = language.toLowerCase();
        const matchesLang =
          m.primaryLanguage.toLowerCase() === langLow ||
          m.audioVariants.some((v) => v.language.toLowerCase() === langLow);
        if (!matchesLang) return false;
      }
      return true;
    });
  }, [rawResults, mediaType, genre, audioMode, language]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const resetFilters = () => {
    setQuery('');
    setMediaType('all');
    setLanguage('all');
    setAudioMode('all');
    setGenre('all');
    setPage(1);
    if (mode === 'page') {
      setSearchParams({}, { replace: true });
    }
  };

  const content = (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="font-movie-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Search Movies &amp; TV Series
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Live search across AnOvA Movie API — filter Movies vs TV Series, language, and genre
            </p>
          </div>
          {mode === 'overlay' && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search overlay"
              className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 text-white inline-flex items-center justify-center cursor-pointer"
            >
              <X size={20} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 px-4 h-12 sm:h-13 rounded-xl bg-[#091227] border border-white/15 focus-within:border-sky-400 transition-colors">
          {loading ? (
            <Loader2 size={18} className="text-sky-400 animate-spin shrink-0" />
          ) : (
            <Search size={18} className="text-sky-400 shrink-0" />
          )}
          <input
            type="text"
            value={query}
            autoFocus={mode === 'overlay'}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
              updatePageParams({ q: e.target.value });
            }}
            placeholder="Search Movies or TV Series..."
            className="w-full bg-transparent text-sm sm:text-base text-white placeholder:text-slate-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setPage(1);
                updatePageParams({ q: '' });
              }}
              aria-label="Clear search query"
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="p-4 rounded-xl bg-[#070d1f]/85 border border-white/[0.08] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 rounded-lg bg-white/[0.05] border border-white/10">
            {([
              { id: 'all', label: 'All Titles' },
              { id: 'movie', label: 'Movies' },
              { id: 'series', label: 'TV Series' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMediaType(tab.id);
                  setPage(1);
                  updatePageParams({ type: tab.id });
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  mediaType === tab.id
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-white/[0.05] border border-white/10">
            {([
              { id: 'all', label: 'All Audio' },
              { id: 'dub', label: 'Dubbed' },
              { id: 'original', label: 'Original Audio' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setAudioMode(tab.id);
                  setPage(1);
                  updatePageParams({ audio: tab.id });
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  audioMode === tab.id
                    ? 'bg-white text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={resetFilters}
            className="px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-medium text-slate-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw size={13} />
            Reset Filters
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-white/[0.06]">
          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-400 block">Language</span>
            <div className="flex flex-wrap gap-1.5">
              {['all', ...SEARCH_LANGUAGES].map((langOpt) => {
                const active = language.toLowerCase() === langOpt.toLowerCase();
                return (
                  <button
                    key={langOpt}
                    type="button"
                    onClick={() => {
                      setLanguage(langOpt);
                      setPage(1);
                      updatePageParams({ lang: langOpt });
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-sky-500/25 text-sky-200 border border-sky-400/50'
                        : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.1] border border-transparent'
                    }`}
                  >
                    {langOpt === 'all' ? 'All Languages' : langOpt}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-400 block">Genre</span>
            <div className="flex flex-wrap gap-1.5">
              {['all', ...SEARCH_GENRES].map((gOpt) => {
                const active = genre.toLowerCase() === gOpt.toLowerCase();
                return (
                  <button
                    key={gOpt}
                    type="button"
                    onClick={() => {
                      setGenre(gOpt);
                      setPage(1);
                      updatePageParams({ genre: gOpt });
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-sky-500/25 text-sky-200 border border-sky-400/50'
                        : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.1] border border-transparent'
                    }`}
                  >
                    {gOpt === 'all' ? 'All Genres' : gOpt}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Results Summary */}
      <div className="flex items-center justify-between gap-4 text-xs text-slate-400 tabular-nums">
        <span>
          {loading
            ? 'Searching AnOvA Movie API...'
            : `Showing ${paginated.length} of ${filtered.length} live results`}
        </span>
        {mode === 'overlay' && (
          <Link
            to="/movies/search"
            onClick={onClose}
            className="text-sky-400 hover:text-sky-300 font-semibold"
          >
            Open full catalog page →
          </Link>
        )}
      </div>

      {/* Results / Offline / Loading States */}
      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 sm:gap-5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[2/3] rounded-xl bg-white/[0.04] border border-white/10 animate-pulse"
            />
          ))}
        </div>
      ) : error || !configured ? (
        <div className="py-12 px-6 rounded-2xl bg-[#070d1f]/80 border border-amber-400/20 text-center space-y-3">
          <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 flex items-center justify-center mx-auto">
            {configured ? <AlertTriangle size={20} /> : <ServerOff size={20} />}
          </div>
          <p className="font-movie-display text-lg font-semibold text-white">
            {configured ? 'AnOvA Movie API Offline' : 'AnOvA Movie API Not Configured'}
          </p>
          <p className="text-xs sm:text-sm text-slate-300 max-w-lg mx-auto">
            {error || 'Configure MOVIE_API_URL (novaverse-movie-api :4300) in server secrets or Admin API Diagnostics.'}
          </p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => fetchResults(query, mediaType)}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw size={13} />
              Retry
            </button>
            <Link
              to="/admin"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-white text-xs font-medium"
            >
              Admin Diagnostics
            </Link>
          </div>
        </div>
      ) : paginated.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 sm:gap-5">
          {paginated.map((movie) => (
            <div key={movie.id} onClick={() => mode === 'overlay' && onClose?.()}>
              <MovieCard movie={movie} onWatchNow={onWatchNow} />
            </div>
          ))}
        </div>
      ) : (
        <div className="py-16 px-6 rounded-2xl bg-[#070d1f]/70 border border-white/[0.08] text-center space-y-3">
          <p className="font-movie-display text-lg font-semibold text-white">
            No matching movies or series found
          </p>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto">
            Try clearing a language or genre filter, or search with a broader keyword.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer"
          >
            Reset Search
          </button>
        </div>
      )}

      {totalPages > 1 && !loading && !error && (
        <nav
          aria-label="Search results pagination"
          className="flex items-center justify-center gap-2 pt-2"
        >
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="min-h-[40px] px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-medium text-white inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
          >
            <ChevronLeft size={15} />
            Prev
          </button>

          {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pNum) => (
            <button
              key={pNum}
              type="button"
              onClick={() => setPage(pNum)}
              aria-current={pNum === safePage ? 'page' : undefined}
              className={`min-w-[40px] min-h-[40px] rounded-lg text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                pNum === safePage
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.12]'
              }`}
            >
              {pNum}
            </button>
          ))}

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="min-h-[40px] px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-medium text-white inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
          >
            Next
            <ChevronRight size={15} />
          </button>
        </nav>
      )}
    </div>
  );

  if (mode === 'overlay') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search movies and series"
        className="fixed inset-0 z-[65] bg-[#040711]/92 backdrop-blur-2xl overflow-y-auto px-4 sm:px-8 py-8"
      >
        <div className="max-w-6xl mx-auto">{content}</div>
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-24 pb-16">
      {content}
    </div>
  );
};
