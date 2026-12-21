import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Clock,
  Film,
  Loader2,
  Play,
  PowerOff,
  Star,
  Tv,
} from 'lucide-react';
import { fetchCartoonMovieDetail, fetchCartoonSeriesDetail } from '../api';
import type { CartoonContentType, CartoonMovieDetail, CartoonSeriesDetail } from '../types';

interface CartoonDetailPageProps {
  contentType: CartoonContentType;
}

export function CartoonDetailPage({ contentType }: CartoonDetailPageProps) {
  const { id = '' } = useParams();
  const isSeries = contentType === 'series';

  const [season, setSeason] = useState(1);
  const [loading, setLoading] = useState(true);
  const [providerDisabled, setProviderDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seriesDetail, setSeriesDetail] = useState<CartoonSeriesDetail | null>(null);
  const [movieDetail, setMovieDetail] = useState<CartoonMovieDetail | null>(null);

  useEffect(() => {
    setSeason(1);
  }, [id, contentType]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProviderDisabled(false);

    if (isSeries) {
      fetchCartoonSeriesDetail(id, season)
        .then((res) => {
          if (cancelled) return;
          if (res.providerDisabled) {
            setProviderDisabled(true);
            setError(res.error || 'Cartoon provider is currently disabled.');
            setSeriesDetail(null);
          } else if (!res.data) {
            setError(res.error || 'Cartoon Series not found.');
            setSeriesDetail(null);
          } else {
            setSeriesDetail(res.data);
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err?.message || 'Failed to load Cartoon Series.');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      fetchCartoonMovieDetail(id)
        .then((res) => {
          if (cancelled) return;
          if (res.providerDisabled) {
            setProviderDisabled(true);
            setError(res.error || 'Cartoon provider is currently disabled.');
            setMovieDetail(null);
          } else if (!res.data) {
            setError(res.error || 'Cartoon Movie not found.');
            setMovieDetail(null);
          } else {
            setMovieDetail(res.data);
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err?.message || 'Failed to load Cartoon Movie.');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [id, isSeries, season]);

  const item = isSeries ? seriesDetail : movieDetail;
  const backLink = isSeries ? '/cartoon/series' : '/cartoon/movies';

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <Link
        to={backLink}
        className="mb-6 inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-400 hover:text-[#00d2ff] transition-colors"
      >
        <ArrowLeft size={15} />
        <span>Back to {isSeries ? 'Cartoon Series' : 'Cartoon Movies'}</span>
      </Link>

      {loading ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border border-blue-500/15 bg-[#0a1020]/70 p-10 text-zinc-400">
          <Loader2 size={28} className="animate-spin text-[#00d2ff]" />
          <p className="text-sm">Loading verified Cartoon details...</p>
        </div>
      ) : providerDisabled ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-10 text-center">
          <PowerOff size={32} className="text-amber-400" />
          <h2 className="text-lg font-bold text-white">Cartoon Provider Disabled</h2>
          <p className="max-w-md text-sm text-zinc-300">{error}</p>
        </div>
      ) : error || !item ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/5 p-10 text-center">
          <AlertTriangle size={32} className="text-rose-400" />
          <h2 className="text-lg font-bold text-white">Title Unavailable</h2>
          <p className="max-w-md text-sm text-zinc-300">
            {error || 'This title could not be verified or loaded.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {/* Hero Detail Card */}
          <div className="grid grid-cols-1 gap-6 rounded-3xl border border-blue-500/20 bg-[#0a1020]/90 p-6 md:grid-cols-[220px_1fr]">
            <div className="overflow-hidden rounded-2xl border border-blue-500/20 bg-[#0d1630] aspect-[2/3]">
              {item.poster ? (
                <img
                  src={item.poster}
                  alt={item.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-zinc-500">
                  {isSeries ? <Tv size={36} /> : <Film size={36} />}
                </div>
              )}
            </div>

            <div className="flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-md bg-[#00d2ff]/15 px-2.5 py-1 font-bold uppercase tracking-wider text-[#00d2ff] border border-[#00d2ff]/30">
                    {isSeries ? 'Cartoon Series' : 'Cartoon Movie'}
                  </span>
                  {(item.network || item.studio) && (
                    <span className="rounded-md bg-white/5 px-2.5 py-1 font-medium text-zinc-300 border border-white/10">
                      {item.network || item.studio}
                    </span>
                  )}
                  {item.year && (
                    <span className="inline-flex items-center gap-1 text-zinc-400">
                      <Calendar size={13} />
                      {item.year}
                    </span>
                  )}
                  {item.runtime && (
                    <span className="inline-flex items-center gap-1 text-zinc-400">
                      <Clock size={13} />
                      {item.runtime}
                    </span>
                  )}
                  {item.rating && (
                    <span className="inline-flex items-center gap-1 font-bold text-amber-300">
                      <Star size={13} className="fill-amber-300" />
                      {item.rating}
                    </span>
                  )}
                </div>

                <h1 className="text-2xl font-black text-white sm:text-3xl">{item.title}</h1>

                {item.overview && (
                  <p className="text-sm leading-relaxed text-zinc-300">{item.overview}</p>
                )}

                {item.genres.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {item.genres.map((genre) => (
                      <span
                        key={genre}
                        className="rounded-lg border border-blue-500/20 bg-[#0d1630] px-2.5 py-1 text-[11px] font-medium text-zinc-300"
                      >
                        {genre}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                {!isSeries ? (
                  <Link
                    to={`/cartoon/watch/movie/${encodeURIComponent(item.id)}`}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#00d2ff] px-6 py-3 text-xs font-black uppercase tracking-wider text-[#060a14] transition hover:brightness-110"
                  >
                    <Play size={15} className="fill-[#060a14]" />
                    <span>Watch Cartoon Movie</span>
                  </Link>
                ) : seriesDetail && seriesDetail.episodes.length > 0 ? (
                  <Link
                    to={`/cartoon/watch/series/${encodeURIComponent(item.id)}?season=${
                      seriesDetail.episodes[0].season
                    }&ep=${seriesDetail.episodes[0].episode}`}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#00d2ff] px-6 py-3 text-xs font-black uppercase tracking-wider text-[#060a14] transition hover:brightness-110"
                  >
                    <Play size={15} className="fill-[#060a14]" />
                    <span>
                      Play S{seriesDetail.episodes[0].season} E{seriesDetail.episodes[0].episode}
                    </span>
                  </Link>
                ) : (
                  <span className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200">
                    No verified episodes returned for Season {season}.
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Series Seasons & Episodes */}
          {isSeries && seriesDetail && (
            <div className="space-y-4 rounded-3xl border border-blue-500/15 bg-[#0a1020]/80 p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-lg font-bold text-white">Episodes</h2>
                {seriesDetail.seasons.length > 1 && (
                  <div className="flex flex-wrap gap-2">
                    {seriesDetail.seasons.map((s) => (
                      <button
                        key={s.season}
                        type="button"
                        onClick={() => setSeason(s.season)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                          season === s.season
                            ? 'bg-[#00d2ff] text-[#060a14]'
                            : 'border border-blue-500/20 bg-[#0d1630] text-zinc-300 hover:text-white'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {seriesDetail.episodes.length === 0 ? (
                <p className="rounded-xl border border-white/5 bg-[#0d1630]/60 p-6 text-center text-xs text-zinc-400">
                  No episodes were returned by the Cartoon provider for Season {season}.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {seriesDetail.episodes.map((ep) => (
                    <Link
                      key={ep.exactKey}
                      to={`/cartoon/watch/series/${encodeURIComponent(seriesDetail.id)}?season=${
                        ep.season
                      }&ep=${ep.episode}`}
                      className="group flex items-center gap-3 rounded-xl border border-blue-500/15 bg-[#0d1630]/70 p-3 transition hover:border-[#00d2ff]/50 hover:bg-[#0d1630]"
                    >
                      <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-[#060a14]">
                        {ep.image ? (
                          <img
                            src={ep.image}
                            alt={ep.title}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <Play size={18} />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#00d2ff]">
                          S{ep.season} • Ep {ep.episode}
                        </div>
                        <div className="truncate text-sm font-semibold text-white group-hover:text-[#00d2ff]">
                          {ep.title}
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
