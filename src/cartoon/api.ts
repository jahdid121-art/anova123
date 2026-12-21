import { getFirebaseIdToken } from '../lib/authSession';
import type {
  CartoonAdminConfigPayload,
  CartoonAudioTrack,
  CartoonCatalogResponse,
  CartoonContentType,
  CartoonMovieDetail,
  CartoonProviderId,
  CartoonPublicStatus,
  CartoonSeriesDetail,
  CartoonStreamResult,
  CartoonSubtitleTrack,
} from './types';

async function safeJson(res: Response) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchCartoonStatus(): Promise<CartoonPublicStatus | null> {
  const res = await fetch('/api/cartoon/status', { cache: 'no-store' });
  const json = await safeJson(res);
  return json?.success ? (json.data as CartoonPublicStatus) : null;
}

export async function fetchCartoonSeries(page = 1, q = ''): Promise<CartoonCatalogResponse> {
  const params = new URLSearchParams({ page: String(page) });
  if (q.trim()) params.set('q', q.trim());
  const res = await fetch(`/api/cartoon/series?${params.toString()}`, { cache: 'no-store' });
  const json = await safeJson(res);
  if (!json) {
    return {
      success: false,
      contentType: 'series',
      upstreamError: true,
      items: [],
      currentPage: page,
      totalPages: 1,
      filteredOutCount: 0,
      message: `Failed to fetch Cartoon Series (HTTP ${res.status}).`,
    };
  }
  return json as CartoonCatalogResponse;
}

export async function fetchCartoonMovies(page = 1, q = ''): Promise<CartoonCatalogResponse> {
  const params = new URLSearchParams({ page: String(page) });
  if (q.trim()) params.set('q', q.trim());
  const res = await fetch(`/api/cartoon/movies?${params.toString()}`, { cache: 'no-store' });
  const json = await safeJson(res);
  if (!json) {
    return {
      success: false,
      contentType: 'movie',
      upstreamError: true,
      items: [],
      currentPage: page,
      totalPages: 1,
      filteredOutCount: 0,
      message: `Failed to fetch Cartoon Movies (HTTP ${res.status}).`,
    };
  }
  return json as CartoonCatalogResponse;
}

export async function fetchCartoonSeriesDetail(
  id: string,
  season = 1
): Promise<{ providerDisabled?: boolean; data: CartoonSeriesDetail | null; error?: string }> {
  const res = await fetch(
    `/api/cartoon/series/${encodeURIComponent(id)}?season=${encodeURIComponent(String(season))}`,
    { cache: 'no-store' }
  );
  const json = await safeJson(res);
  if (!json) {
    return { data: null, error: `Failed to load Cartoon Series details (HTTP ${res.status}).` };
  }
  return {
    providerDisabled: Boolean(json.providerDisabled),
    data: json.data || null,
    error: json.error || json.message,
  };
}

export async function fetchCartoonMovieDetail(
  id: string
): Promise<{ providerDisabled?: boolean; data: CartoonMovieDetail | null; error?: string }> {
  const res = await fetch(`/api/cartoon/movies/${encodeURIComponent(id)}`, { cache: 'no-store' });
  const json = await safeJson(res);
  if (!json) {
    return { data: null, error: `Failed to load Cartoon Movie details (HTTP ${res.status}).` };
  }
  return {
    providerDisabled: Boolean(json.providerDisabled),
    data: json.data || null,
    error: json.error || json.message,
  };
}

export async function fetchCartoonSeriesStreams(
  id: string,
  season: number,
  ep: number
): Promise<CartoonStreamResult> {
  const res = await fetch(
    `/api/cartoon/series/${encodeURIComponent(id)}/stream?season=${encodeURIComponent(
      String(season)
    )}&ep=${encodeURIComponent(String(ep))}`,
    { cache: 'no-store' }
  );
  const json = await safeJson(res);
  if (!res.ok || !json?.data) {
    return {
      available: false,
      provider: 'expert_chainsaw',
      contentType: 'series',
      titleId: id,
      season,
      episode: ep,
      exactIdentityKey: `${id}:s${season}:e${ep}`,
      servers: [],
      reasonCode: 'UPSTREAM_UNAVAILABLE',
      message: json?.error || `Stream request failed (HTTP ${res.status}).`,
      checkedAt: Date.now(),
    };
  }
  return json.data as CartoonStreamResult;
}

export async function fetchCartoonMovieStreams(id: string): Promise<CartoonStreamResult> {
  const res = await fetch(`/api/cartoon/movies/${encodeURIComponent(id)}/stream`, {
    cache: 'no-store',
  });
  const json = await safeJson(res);
  if (!res.ok || !json?.data) {
    return {
      available: false,
      provider: 'expert_chainsaw',
      contentType: 'movie',
      titleId: id,
      exactIdentityKey: `${id}:movie`,
      servers: [],
      reasonCode: 'UPSTREAM_UNAVAILABLE',
      message: json?.error || `Movie stream request failed (HTTP ${res.status}).`,
      checkedAt: Date.now(),
    };
  }
  return json.data as CartoonStreamResult;
}

export async function refreshCartoonServerTracks(params: {
  serverId: string;
  type: CartoonContentType;
  id: string;
  season?: number;
  ep?: number;
}): Promise<{
  found: boolean;
  serverId: string;
  audioTracks: CartoonAudioTrack[];
  subtitles: CartoonSubtitleTrack[];
}> {
  const qs = new URLSearchParams({
    serverId: params.serverId,
    type: params.type,
    id: params.id,
  });
  if (params.type === 'series') {
    qs.set('season', String(params.season || 1));
    qs.set('ep', String(params.ep || 1));
  }
  const res = await fetch(`/api/cartoon/server-tracks?${qs.toString()}`, { cache: 'no-store' });
  const json = await safeJson(res);
  if (!res.ok || !json?.data) {
    return { found: false, serverId: params.serverId, audioTracks: [], subtitles: [] };
  }
  return json.data;
}

// ==========================================
// SUPER ADMIN CARTOON API CLIENT
// ==========================================

async function buildAdminHeaders(): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchCartoonAdminConfig(): Promise<{
  success: boolean;
  data?: CartoonAdminConfigPayload;
  error?: string;
}> {
  const headers = await buildAdminHeaders();
  const res = await fetch('/api/cartoon/admin/config', {
    headers,
    cache: 'no-store',
  });
  const json = await safeJson(res);
  if (!res.ok || !json?.success) {
    return {
      success: false,
      error: json?.error || `Failed to fetch Cartoon Admin config (HTTP ${res.status}).`,
    };
  }
  return { success: true, data: json.data as CartoonAdminConfigPayload };
}

export async function saveCartoonAdminConfig(payload: {
  enabled?: boolean;
  activeProvider?: CartoonProviderId;
  workerApiUrl?: string;
  kartoonsBaseUrl?: string;
  bingeApiEnabled?: boolean;
}): Promise<{
  success: boolean;
  data?: CartoonAdminConfigPayload;
  error?: string;
}> {
  const headers = await buildAdminHeaders();
  const res = await fetch('/api/cartoon/admin/config', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const json = await safeJson(res);
  if (!res.ok || !json?.success) {
    return {
      success: false,
      error: json?.error || `Failed to save Cartoon Admin config (HTTP ${res.status}).`,
    };
  }
  return { success: true, data: json.data as CartoonAdminConfigPayload };
}

export async function runCartoonAdminHealthCheck(): Promise<{
  success: boolean;
  data?: {
    provider: CartoonProviderId;
    ok: boolean;
    status: number;
    latencyMs: number;
    message: string;
  };
  error?: string;
}> {
  const headers = await buildAdminHeaders();
  const res = await fetch('/api/cartoon/admin/health', {
    method: 'POST',
    headers,
  });
  const json = await safeJson(res);
  if (!res.ok || !json?.success) {
    return {
      success: false,
      error: json?.error || `Health check failed (HTTP ${res.status}).`,
    };
  }
  return { success: true, data: json.data };
}
