import React from 'react';
import { Link } from 'react-router-dom';
import { Film, Tv, Star } from 'lucide-react';
import type { CartoonItem } from '../types';

export function CartoonCard({ item }: { item: CartoonItem }) {
  const detailPath =
    item.contentType === 'series'
      ? `/cartoon/series/${encodeURIComponent(item.id)}`
      : `/cartoon/movies/${encodeURIComponent(item.id)}`;

  return (
    <Link
      to={detailPath}
      className="group relative flex flex-col overflow-hidden rounded-2xl border border-blue-500/15 bg-[#0a1020] transition-all duration-300 hover:-translate-y-1 hover:border-[#00d2ff]/50 hover:shadow-[0_12px_32px_rgba(0,210,255,0.12)]"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#0d1630]">
        {item.poster ? (
          <img
            src={item.poster}
            alt={item.title}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-zinc-500">
            {item.contentType === 'series' ? <Tv size={28} /> : <Film size={28} />}
            <span className="text-xs font-medium text-zinc-400 line-clamp-2">{item.title}</span>
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#060a14] via-[#060a14]/60 to-transparent" />
        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          <span className="rounded-md bg-[#060a14]/85 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#00d2ff] border border-[#00d2ff]/30 backdrop-blur-sm">
            {item.contentType === 'series' ? 'Cartoon Series' : 'Cartoon Movie'}
          </span>
        </div>
        {item.rating && (
          <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-md bg-[#060a14]/85 px-1.5 py-0.5 text-[11px] font-bold text-amber-300 border border-amber-400/25">
            <Star size={11} className="fill-amber-300" />
            <span>{item.rating}</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-1.5 p-3">
        <h3 className="text-sm font-bold text-white line-clamp-2 group-hover:text-[#00d2ff] transition-colors">
          {item.title}
        </h3>
        <div className="flex items-center justify-between text-[11px] text-zinc-400">
          <span className="truncate">{item.network || item.studio || 'Verified Cartoon'}</span>
          {item.year && <span className="shrink-0 text-zinc-500">{item.year}</span>}
        </div>
      </div>
    </Link>
  );
}
