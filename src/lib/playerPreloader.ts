// Player Preloading & Caching Engine
// Provides zero-latency stream resolution, DNS pre-connect, and background iframe warming

import { apiCache } from './api';

export interface PreloadedStream {
  url: string;
  isCustom?: boolean;
  type?: string;
  languageAvailable?: string;
  timestamp: number;
}

const STREAM_CACHE_TTL_MS = 4 * 60 * 1000;
const memoryStreamCache: Record<string, PreloadedStream> = {};

export interface StreamCacheScope {
  format?: string;
  anilistId?: number | string;
  malId?: number | string;
  provider?: string;
}

function getCacheKey(
  id: string,
  episode: number | string,
  audio: string = 'sub',
  scope?: StreamCacheScope
): string {
  const fmt = String(scope?.format || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'any';
  const al = scope?.anilistId ? String(scope.anilistId).trim() : '';
  const mal = scope?.malId ? String(scope.malId).trim() : '';
  const prov = scope?.provider ? String(scope.provider).toLowerCase().replace(/[^a-z0-9_-]/g, '') : '';
  return `stream_cache_v2_${String(id).toLowerCase().trim()}_f${fmt}_al${al}_mal${mal}_p${prov}_ep${episode}_${audio.toLowerCase()}`;
}

/**
 * Pre-connects to third-party streaming domains to accelerate TCP/TLS handshakes
 */
export function preconnectStreamDomain(url: string) {
  if (typeof window === 'undefined' || !url) return;
  try {
    const parsed = new URL(url);
    const origin = parsed.origin;
    if (!origin || origin.includes(window.location.hostname)) return;

    // Check if preconnect link already exists
    const existing = document.querySelector(`link[rel="preconnect"][href="${origin}"]`);
    if (!existing) {
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);

      const dnsLink = document.createElement('link');
      dnsLink.rel = 'dns-prefetch';
      dnsLink.href = origin;
      document.head.appendChild(dnsLink);
    }
  } catch (_) {}
}

/**
 * Pre-fetches the stream URL for a given anime episode in the background
 */
export async function prefetchEpisodeStream(
  id: string,
  episode: number | string = 1,
  audio: string = 'sub',
  animeTitle?: string,
  scope?: StreamCacheScope
): Promise<PreloadedStream | null> {
  if (typeof window === 'undefined' || !id) return null;

  const cacheKey = getCacheKey(id, episode, audio, scope);

  // 1. Check in-memory cache (strict 4-minute TTL for expiring stream URLs)
  if (memoryStreamCache[cacheKey]) {
    const item = memoryStreamCache[cacheKey];
    if (Date.now() - item.timestamp < STREAM_CACHE_TTL_MS) {
      return item;
    }
    delete memoryStreamCache[cacheKey];
  }

  // 2. Check apiCache / sessionStorage with timestamp validation
  const cachedFromApi = apiCache.get(cacheKey);
  if (cachedFromApi && cachedFromApi.url && Date.now() - Number(cachedFromApi.timestamp || 0) < STREAM_CACHE_TTL_MS) {
    memoryStreamCache[cacheKey] = cachedFromApi;
    preconnectStreamDomain(cachedFromApi.url);
    return cachedFromApi;
  }

  try {
    const targetAudio = audio === 'dub' ? 'dub' : 'sub';
    const params = new URLSearchParams({
      id: String(id),
      ep: String(episode),
      audio: targetAudio,
    });
    if (animeTitle) params.set('title', animeTitle);
    if (scope?.format) params.set('format', scope.format);
    if (scope?.anilistId) params.set('anilistId', String(scope.anilistId));
    if (scope?.malId) params.set('malId', String(scope.malId));
    if (scope?.provider) params.set('provider', scope.provider);
    const resolverUrl = `/api/sdk/stream?${params.toString()}`;

    const res = await fetch(resolverUrl);
    if (res.ok) {
      const data = await res.json();
      const firstUrl = data?.streamUrl || data?.hls || data?.servers?.[0]?.proxiedUrl || data?.servers?.[0]?.url;
      if (data && data.success && firstUrl) {
        const streamData: PreloadedStream = {
          url: firstUrl,
          type: 'hls',
          languageAvailable: targetAudio,
          timestamp: Date.now()
        };

        memoryStreamCache[cacheKey] = streamData;
        apiCache.set(cacheKey, streamData);
        preconnectStreamDomain(firstUrl);

        return streamData;
      }
    }
  } catch (err) {
    console.warn('[PlayerPreloader] Pre-fetch attempt encountered non-fatal error:', err);
  }

  return null;
}

/**
 * Retrieves a preloaded stream from cache instantly
 */
export function getPreloadedStream(
  id: string,
  episode: number | string = 1,
  audio: string = 'sub',
  scope?: StreamCacheScope
): PreloadedStream | null {
  const cacheKey = getCacheKey(id, episode, audio, scope);
  
  if (memoryStreamCache[cacheKey]) {
    const item = memoryStreamCache[cacheKey];
    if (Date.now() - item.timestamp < STREAM_CACHE_TTL_MS) {
      return item;
    }
    delete memoryStreamCache[cacheKey];
  }

  const cachedFromApi = apiCache.get(cacheKey);
  if (cachedFromApi && cachedFromApi.url && Date.now() - Number(cachedFromApi.timestamp || 0) < STREAM_CACHE_TTL_MS) {
    memoryStreamCache[cacheKey] = cachedFromApi;
    return cachedFromApi;
  }

  return null;
}

/**
 * Stores custom episode stream in cache
 */
export function setPreloadedStream(
  id: string,
  episode: number | string,
  audio: string,
  url: string,
  isCustom = false,
  scope?: StreamCacheScope
) {
  const cacheKey = getCacheKey(id, episode, audio, scope);
  const data: PreloadedStream = {
    url,
    isCustom,
    timestamp: Date.now()
  };
  memoryStreamCache[cacheKey] = data;
  apiCache.set(cacheKey, data);
  preconnectStreamDomain(url);
}
