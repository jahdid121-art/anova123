import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Film,
  Globe2,
  RefreshCw,
  ServerOff,
  Tv,
} from 'lucide-react';
import { fetchMoviesHome } from '../lib/movieApi';
import type { MovieItem } from '../types';
import { MovieHero } from '../components/MovieHero';
import { MovieSection } from '../components/MovieSection';

const LANGUAGE_FILTERS = ['English', 'Hindi', 'Japanese', 'Korean', 'Spanish', 'Tamil', 'Telugu'];

interface MoviesHomePageProps {
  onWatchNow: (movie: MovieItem) => void;
}

export const MoviesHomePage: React.FC<MoviesHomePageProps> = ({ onWatchNow }) => {
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [movies, setMovies] = useState<MovieItem[]>([]);
  const [tvSeries, setTvSeries] = useState<MovieItem[]>([]);
  const [trending, setTrending] = useState<MovieItem[]>([]);

  const [selectedLanguage, setSelectedLanguage] = useState<string>('English');
  const [selectedGenre, setSelectedGenre] = useState<string>('All');

  const loadHome = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchMoviesHome();
    setConfigured(res.configured);
    if (!res.success) {
      setMovies([]);
      setTvSeries([]);
      setTrending([]);
      setError(
        res.error ||
          'AnOvA Movie API (VPS2 port 4300 / novaverse-movie-api) is currently unavailable.'
      );
    } else {
      setMovies(res.movies);
      setTvSeries(res.tvSeries);
      setTrending(res.trending);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadHome();
  }, [loadHome]);

  const allItems = useMemo(() => {
    const map = new Map<string, MovieItem>();
    for (const item of [...trending, ...movies, ...tvSeries]) {
      if (!map.has(item.id)) map.set(item.id, item);
    }
    return Array.from(map.values());
  }, [trending, movies, tvSeries]);

  const heroItems = useMemo(() => {
    const featured = allItems.filter((m) => m.featuredHero);
    return featured.length > 0 ? featured.slice(0, 6) : allItems.slice(0, 5);
  }, [allItems]);

  const availableGenres = useMemo(() => {
    const set = new Set<string>();
    for (const item of allItems) {
      for (const g of item.genres || []) {
        if (g.trim()) set.add(g.trim());
      }
    }
    return ['All', ...Array.from(set).sort()];
  }, [allItems]);

  const dubbedItems = useMemo(() => allItems.filter((m) => m.isDubbed), [allItems]);

  const languageItems = useMemo(
    () =>
      allItems.filter(
        (m) =>
          m.primaryLanguage.toLowerCase() === selectedLanguage.toLowerCase() ||
          m.audioVariants.some(
            (v) => v.language.toLowerCase() === selectedLanguage.toLowerCase()
          )
      ),
    [allItems, selectedLanguage]
  );

  const genreItems = useMemo(() => {
    if (selectedGenre === 'All') return allItems.slice(0, 16);
    return allItems.filter((m) =>
      m.genres.some((g) => g.toLowerCase() === selectedGenre.toLowerCase())
    );
  }, [allItems, selectedGenre]);

  if (loading) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-24 pb-16 space-y-10">
        <div className="h-[340px] sm:h-[420px] rounded-2xl bg-white/[0.04] border border-white/10 animate-pulse" />
        <div className="space-y-4">
          <div className="h-6 w-52 rounded-lg bg-white/[0.06] animate-pulse" />
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="aspect-[2/3] rounded-xl bg-white/[0.04] border border-white/10 animate-pulse"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !configured) {
    return (
      <div className="min-h-[75vh] flex items-center justify-center px-4 pt-24 pb-16">
        <div className="max-w-xl w-full rounded-2xl bg-[#070f21] border border-white/10 p-7 sm:p-9 space-y-5 shadow-2xl">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 flex items-center justify-center shrink-0">
              {configured ? <AlertTriangle size={22} /> : <ServerOff size={22} />}
            </div>
            <div className="space-y-1.5">
              <span className="inline-block text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                {configured ? 'Movie API Offline' : 'Movie API Not Configured'}
              </span>
              <h1 className="font-movie-display text-2xl font-bold text-white">
                AnOvA Movies &amp; TV Series
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">{error}</p>
            </div>
          </div>

          <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 text-xs text-slate-300 space-y-1.5">
            <p className="font-semibold text-white">Upstream Service Details</p>
            <p>
              Target PM2 Process: <span className="font-mono text-sky-300">novaverse-movie-api</span> (VPS2 Port{' '}
              <span className="font-mono text-sky-300">4300</span>)
            </p>
            <p>
              To connect live Movies &amp; TV Series, configure{' '}
              <span className="font-mono text-sky-300">MOVIE_API_URL</span> via HTTPS reverse proxy in server
              environment secrets or in the Admin Panel under <span className="text-white font-medium">API Diagnostics</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={loadHome}
              className="min-h-[42px] px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw size={15} />
              Retry Connection
            </button>
            <Link
              to="/admin"
              className="min-h-[42px] px-5 py-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-white font-medium text-sm inline-flex items-center gap-2 transition-colors"
            >
              Admin API Diagnostics
            </Link>
            <Link
              to="/home"
              className="min-h-[42px] px-4 py-2.5 rounded-xl text-slate-300 hover:text-white text-sm font-medium inline-flex items-center gap-1 transition-colors"
            >
              Back to Anime
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (allItems.length === 0) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4 pt-24 pb-16">
        <div className="max-w-md w-full rounded-2xl bg-[#070f21] border border-white/10 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-400 flex items-center justify-center mx-auto">
            <Film size={22} />
          </div>
          <h1 className="font-movie-display text-2xl font-bold text-white">
            Catalog Currently Empty
          </h1>
          <p className="text-sm text-slate-400">
            The AnOvA Movie API is connected, but no Movies or TV Series were returned for the home feed yet.
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={loadHome}
              className="min-h-[42px] px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw size={15} />
              Refresh Catalog
            </button>
            <Link
              to="/movies/search"
              className="min-h-[42px] px-5 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white font-medium text-sm inline-flex items-center"
            >
              Search Titles
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pb-16">
      {heroItems.length > 0 && <MovieHero items={heroItems} onWatchNow={onWatchNow} />}

      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-14 sm:space-y-16 mt-10">
        {/* Trending Movies & Series */}
        {trending.length > 0 && (
          <MovieSection
            id="trending"
            title="Trending Now"
            subtitle="Live trending releases from AnOvA Movie API"
            items={trending}
            layout="ranked"
            viewAllTo="/movies/search"
            onWatchNow={onWatchNow}
          />
        )}

        {/* Feature Movies (Strictly Separated from TV Series) */}
        {movies.length > 0 && (
          <MovieSection
            id="movies-catalog"
            title="Movies"
            subtitle="Feature films separated from TV Series"
            items={movies}
            layout="rail"
            viewAllTo="/movies/search?type=movie"
            onWatchNow={onWatchNow}
          />
        )}

        {/* TV Series (Strictly Separated from Movies) */}
        {tvSeries.length > 0 && (
          <section id="series" className="space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
              <Tv size={14} />
              <span>Multi-Season TV Series</span>
            </div>
            <MovieSection
              title="TV Series"
              subtitle="Browse seasons and episodes with multi-language playback"
              items={tvSeries}
              layout="landscape-grid"
              viewAllTo="/movies/search?type=series"
              onWatchNow={onWatchNow}
            />
          </section>
        )}

        {/* Dubbed Releases */}
        {dubbedItems.length > 0 && (
          <MovieSection
            id="dubbed"
            title="Dubbed Movies & Series"
            subtitle="Titles with dubbed audio tracks available"
            items={dubbedItems}
            layout="rail"
            viewAllTo="/movies/search?audio=dub"
            onWatchNow={onWatchNow}
          />
        )}

        {/* Language Explorer */}
        <section id="languages" className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
                <Globe2 size={14} />
                <span>Language Collections</span>
              </div>
              <h2 className="font-movie-display text-xl sm:text-2xl font-bold tracking-tight text-white">
                Stream in {selectedLanguage}
              </h2>
            </div>

            <Link
              to={`/movies/search?lang=${encodeURIComponent(selectedLanguage)}`}
              className="text-xs font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 py-1.5 px-2.5 rounded-lg hover:bg-sky-500/10 transition-colors"
            >
              Browse {selectedLanguage}
              <ArrowRight size={14} />
            </Link>
          </div>

          <div
            role="tablist"
            aria-label="Language collections"
            className="flex items-center gap-2 overflow-x-auto pb-1 hide-scrollbar"
          >
            {LANGUAGE_FILTERS.map((lang) => {
              const active = selectedLanguage === lang;
              return (
                <button
                  key={lang}
                  role="tab"
                  aria-selected={active}
                  type="button"
                  onClick={() => setSelectedLanguage(lang)}
                  className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                      : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/10 text-slate-300'
                  }`}
                >
                  {lang}
                </button>
              );
            })}
          </div>

          {languageItems.length > 0 ? (
            <MovieSection
              title={`${selectedLanguage} Highlights`}
              items={languageItems}
              layout="rail"
              onWatchNow={onWatchNow}
            />
          ) : (
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-6 text-sm text-slate-300">
              No titles currently listed with {selectedLanguage} audio in the active home feed.
            </div>
          )}
        </section>

        {/* Genre Explorer */}
        {availableGenres.length > 1 && (
          <section id="categories" className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
                  <Film size={14} />
                  <span>Browse by Genre</span>
                </div>
                <h2 className="font-movie-display text-xl sm:text-2xl font-bold tracking-tight text-white">
                  {selectedGenre === 'All' ? 'All Genres' : `${selectedGenre} Catalog`}
                </h2>
              </div>
              <Link
                to={
                  selectedGenre === 'All'
                    ? '/movies/search'
                    : `/movies/search?genre=${encodeURIComponent(selectedGenre)}`
                }
                className="text-xs font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 py-1.5 px-2.5 rounded-lg hover:bg-sky-500/10 transition-colors"
              >
                Explore catalog
                <ArrowRight size={14} />
              </Link>
            </div>

            <div role="tablist" aria-label="Movie genres" className="flex flex-wrap gap-2">
              {availableGenres.map((genre) => {
                const active = selectedGenre === genre;
                return (
                  <button
                    key={genre}
                    role="tab"
                    aria-selected={active}
                    type="button"
                    onClick={() => setSelectedGenre(genre)}
                    className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-sky-500 text-slate-950 border-sky-400'
                        : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/10 text-slate-300'
                    }`}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>

            {genreItems.length > 0 && (
              <MovieSection
                title={selectedGenre === 'All' ? 'Featured Catalog' : `${selectedGenre} Picks`}
                items={genreItems}
                layout="grid"
                onWatchNow={onWatchNow}
              />
            )}
          </section>
        )}
      </div>
    </div>
  );
};
