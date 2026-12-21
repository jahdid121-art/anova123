import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Film, RefreshCw, ServerOff } from 'lucide-react';
import { fetchMovieDetails } from '../lib/movieApi';
import type { MovieAudioVariant, MovieEpisode, MovieItem } from '../types';
import { MovieDetail } from '../components/MovieDetail';

interface MovieDetailPageProps {
  onWatchNow: (
    movie: MovieItem,
    variant?: MovieAudioVariant,
    episode?: MovieEpisode
  ) => void;
}

export const MovieDetailPage: React.FC<MovieDetailPageProps> = ({ onWatchNow }) => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const typeHint = searchParams.get('type');
  const mediaType: 'movie' | 'series' | undefined =
    typeHint === 'movie' || typeHint === 'series' ? typeHint : undefined;

  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [movie, setMovie] = useState<MovieItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDetails = useCallback(async () => {
    if (!id) {
      setLoading(false);
      setMovie(null);
      return;
    }
    setLoading(true);
    setError(null);
    const res = await fetchMovieDetails(id, mediaType);
    setConfigured(res.configured);
    if (res.success && res.item) {
      setMovie(res.item);
    } else {
      setMovie(null);
      setError(res.error || 'The requested movie or series could not be loaded.');
    }
    setLoading(false);
  }, [id, mediaType]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  if (loading) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-28 pb-16 space-y-6">
        <div className="h-5 w-40 rounded bg-white/[0.06] animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-8">
          <div className="aspect-[3/4] rounded-2xl bg-white/[0.05] animate-pulse" />
          <div className="space-y-4">
            <div className="h-10 w-2/3 rounded-lg bg-white/[0.06] animate-pulse" />
            <div className="h-24 w-full rounded-xl bg-white/[0.04] animate-pulse" />
            <div className="h-12 w-56 rounded-xl bg-white/[0.06] animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!movie) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4 pt-24 pb-16">
        <div className="max-w-md w-full rounded-2xl bg-[#080f20] border border-white/10 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-400 flex items-center justify-center mx-auto">
            {!configured ? (
              <ServerOff size={22} className="text-amber-300" />
            ) : error ? (
              <AlertTriangle size={22} className="text-amber-300" />
            ) : (
              <Film size={22} />
            )}
          </div>
          <h1 className="font-movie-display text-2xl font-bold text-white">
            {!configured ? 'Movie API Not Configured' : 'Title Unavailable'}
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            {error || 'The requested movie or TV series could not be found on AnOvA Movie API.'}
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={loadDetails}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw size={15} />
              Retry
            </button>
            <Link
              to="/movies"
              className="min-h-[42px] px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white font-medium text-sm inline-flex items-center gap-2 transition-colors"
            >
              <ArrowLeft size={15} />
              Back to Movies
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <MovieDetail movie={movie} onWatchNow={onWatchNow} />;
};
