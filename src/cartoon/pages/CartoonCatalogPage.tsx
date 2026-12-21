import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  PowerOff,
  RefreshCw,
  Search,
  ShieldCheck,
  Tv,
} from 'lucide-react';
import { fetchCartoonMovies, fetchCartoonSeries } from '../api';
import { CartoonCard } from '../components/CartoonCard';
import type { CartoonCatalogResponse, CartoonContentType } from '../types';

interface CartoonCatalogPageProps {
  contentType: CartoonContentType;
}

export function CartoonCatalogPage({ contentType }: CartoonCatalogPageProps) {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<CartoonCatalogResponse | null>(null);

  const isSeries = contentType === 'series';

  useEffect(() => {
    setPage(1);
    setSearchInput('');
    setSubmittedQuery('');
  }, [contentType]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const fetcher = isSeries ? fetchCartoonSeries : fetchCartoonMovies;
    fetcher(page, submittedQuery)
      .then((res) => {
        if (!cancelled) setResult(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setResult({
            success: false,
            contentType,
            upstreamError: true,
            items: [],
            currentPage: page,
            totalPages: 1,
            filteredOutCount: 0,
            message: err?.message || 'Unable to load Cartoon catalog.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [contentType, isSeries, page, submittedQuery]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSubmittedQuery(searchInput.trim());
  };

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header & Section Switcher */}
      <div className="mb-8 flex flex-col gap-5 rounded-3xl border border-blue-500/20 bg-[#0a1020]/90 p-6 backdrop-blur-md md:flex-row md:items-center md:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#00d2ff]">
            <ShieldCheck size={15} />
            <span>Strictly Verified Non-Anime Cartoons</span>
          </div>
          <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">
            {isSeries ? 'Cartoon Series' : 'Cartoon Movies'}
          </h1>
          <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
            {isSeries
              ? 'Dedicated Western & non-anime cartoon series catalog, strictly separated from Anime and Cartoon Movies.'
              : 'Dedicated non-anime animated feature films catalog, strictly separated from Anime and Cartoon Series.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/cartoon/series"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold uppercase tracking-wider transition-all ${
              isSeries
                ? 'bg-[#00d2ff] text-[#060a14] shadow-[0_0_20px_rgba(0,210,255,0.3)]'
                : 'border border-blue-500/20 bg-[#0d1630] text-zinc-300 hover:border-[#00d2ff]/50 hover:text-white'
            }`}
          >
            <Tv size={15} />
            <span>Cartoon Series</span>
          </Link>
          <Link
            to="/cartoon/movies"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold uppercase tracking-wider transition-all ${
              !isSeries
                ? 'bg-[#00d2ff] text-[#060a14] shadow-[0_0_20px_rgba(0,210,255,0.3)]'
                : 'border border-blue-500/20 bg-[#0d1630] text-zinc-300 hover:border-[#00d2ff]/50 hover:text-white'
            }`}
          >
            <Film size={15} />
            <span>Cartoon Movies</span>
          </Link>
        </div>
      </div>

      {/* Search Bar */}
      <form onSubmit={handleSearchSubmit} className="mb-6 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500"
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              isSeries
                ? 'Search Cartoon Series (e.g., Ben 10, Gravity Falls, SpongeBob)...'
                : 'Search Cartoon Movies (e.g., Toy Story, Kung Fu Panda, Shrek)...'
            }
            className="w-full rounded-xl border border-blue-500/20 bg-[#0a1020] py-3 pl-11 pr-4 text-sm text-white placeholder:text-zinc-500 focus:border-[#00d2ff] focus:outline-none"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            className="rounded-xl bg-[#00d2ff] px-5 py-3 text-xs font-black uppercase tracking-wider text-[#060a14] transition hover:brightness-110 cursor-pointer"
          >
            Search
          </button>
          {submittedQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setSubmittedQuery('');
                setPage(1);
              }}
              className="rounded-xl border border-blue-500/20 bg-[#0d1630] px-4 py-3 text-xs font-bold text-zinc-300 hover:text-white cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </form>

      {/* Content States */}
      {loading ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border border-blue-500/15 bg-[#0a1020]/60 p-10 text-zinc-400">
          <Loader2 size={28} className="animate-spin text-[#00d2ff]" />
          <p className="text-sm font-medium">
            Loading verified {isSeries ? 'Cartoon Series' : 'Cartoon Movies'}...
          </p>
        </div>
      ) : result?.providerDisabled ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-10 text-center">
          <PowerOff size={34} className="text-amber-400" />
          <div className="max-w-lg space-y-1.5">
            <h2 className="text-lg font-bold text-white">Cartoon Provider Currently Disabled</h2>
            <p className="text-sm text-zinc-300">
              {result.message ||
                'The Cartoon provider is OFF by default until configured and enabled in the Admin Panel.'}
            </p>
            <p className="text-xs text-zinc-500">
              Existing Anime and Movie Scraper catalogues remain unaffected.
            </p>
          </div>
        </div>
      ) : result?.upstreamError ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-rose-500/30 bg-rose-500/5 p-10 text-center">
          <AlertTriangle size={34} className="text-rose-400" />
          <div className="max-w-lg space-y-1.5">
            <h2 className="text-lg font-bold text-white">Cartoon Provider Unavailable</h2>
            <p className="text-sm text-zinc-300">
              {result.message || 'Could not reach the configured Cartoon upstream provider.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPage((p) => p)}
            className="inline-flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
          >
            <RefreshCw size={14} />
            <span>Retry</span>
          </button>
        </div>
      ) : !result?.items || result.items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-blue-500/15 bg-[#0a1020]/60 p-12 text-center">
          {isSeries ? <Tv size={32} className="text-zinc-500" /> : <Film size={32} className="text-zinc-500" />}
          <h2 className="text-base font-bold text-white">
            No Verified {isSeries ? 'Cartoon Series' : 'Cartoon Movies'} Found
          </h2>
          <p className="max-w-md text-xs text-zinc-400">
            {result?.message ||
              'No titles matched your filter after conservative Anime exclusion. Anime titles and unverified entries are intentionally excluded from Cartoon sections.'}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {result.items.map((item) => (
              <CartoonCard key={`${item.contentType}:${item.id}`} item={item} />
            ))}
          </div>

          {result.totalPages > 1 && (
            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-500/20 bg-[#0a1020] px-4 py-2 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft size={14} />
                <span>Previous</span>
              </button>
              <span className="text-xs font-semibold text-zinc-400">
                Page {result.currentPage} of {result.totalPages}
              </span>
              <button
                type="button"
                disabled={page >= result.totalPages}
                onClick={() => setPage((p) => Math.min(result.totalPages, p + 1))}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-500/20 bg-[#0a1020] px-4 py-2 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
