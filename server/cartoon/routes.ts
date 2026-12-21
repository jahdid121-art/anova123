import { Router } from 'express';
import { requireSuperAdmin, type SuperAdminRequest } from '../middleware/requireSuperAdmin.ts';
import { updateCartoonConfig } from './configStore.ts';
import { cartoonService, selectTracksForServer } from './service.ts';
import type { CartoonContentType } from './types.ts';

const cartoonRouter = Router();

function parsePositiveInt(raw: unknown, fallback = 1): number {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

// ==========================================
// PUBLIC CARTOON ENDPOINTS (/api/cartoon/*)
// Ordinary users NEVER see or provide tokens.
// ==========================================

cartoonRouter.get('/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    success: true,
    data: cartoonService.getPublicStatus(),
  });
});

cartoonRouter.get('/series', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const page = parsePositiveInt(req.query.page, 1);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const result = await cartoonService.listSeries(page, q);
  return res.json({
    success: !result.upstreamError,
    contentType: 'series',
    ...result,
  });
});

cartoonRouter.get('/movies', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const page = parsePositiveInt(req.query.page, 1);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const result = await cartoonService.listMovies(page, q);
  return res.json({
    success: !result.upstreamError,
    contentType: 'movie',
    ...result,
  });
});

cartoonRouter.get('/search', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const page = parsePositiveInt(req.query.page, 1);
  const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'all';
  const type: 'all' | CartoonContentType =
    rawType === 'series' ? 'series' : rawType === 'movie' || rawType === 'movies' ? 'movie' : 'all';

  if (!q) {
    return res.status(400).json({
      success: false,
      error: 'Search query parameter "q" is required.',
      series: [],
      movies: [],
    });
  }

  const result = await cartoonService.searchAll(q, type, page);
  return res.json({
    success: !result.upstreamError,
    query: q,
    type,
    ...result,
  });
});

cartoonRouter.get('/series/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.params.id || '').trim();
  const season = parsePositiveInt(req.query.season, 1);
  const result = await cartoonService.getSeriesDetail(id, season);
  if (result.providerDisabled) {
    return res.json({ success: true, providerDisabled: true, data: null, message: result.message });
  }
  if (!result.data) {
    return res.status(result.upstreamError ? 502 : 404).json({
      success: false,
      data: null,
      error: result.message || 'Cartoon Series not found.',
    });
  }
  return res.json({ success: true, data: result.data });
});

cartoonRouter.get('/series/:id/episodes', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.params.id || '').trim();
  const season = parsePositiveInt(req.query.season, 1);
  const result = await cartoonService.getSeriesDetail(id, season);
  if (result.providerDisabled) {
    return res.json({
      success: true,
      providerDisabled: true,
      seasons: [],
      episodes: [],
      message: result.message,
    });
  }
  if (!result.data) {
    return res.status(result.upstreamError ? 502 : 404).json({
      success: false,
      seasons: [],
      episodes: [],
      error: result.message || 'Cartoon Series episodes not found.',
    });
  }
  return res.json({
    success: true,
    seriesId: result.data.id,
    activeSeason: result.data.activeSeason,
    seasons: result.data.seasons,
    episodes: result.data.episodes,
  });
});

cartoonRouter.get('/series/:id/stream', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.params.id || '').trim();
  const season = Number.parseInt(String(req.query.season ?? ''), 10);
  const ep = Number.parseInt(String(req.query.ep ?? req.query.episode ?? ''), 10);

  if (!id || !Number.isInteger(season) || season <= 0 || !Number.isInteger(ep) || ep <= 0) {
    return res.status(400).json({
      success: false,
      error: 'Valid id, season, and ep query parameters are required.',
    });
  }

  const streamResult = await cartoonService.getSeriesStreams(id, season, ep);
  return res.json({
    success: true,
    data: streamResult,
  });
});

cartoonRouter.get('/movies/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.params.id || '').trim();
  const result = await cartoonService.getMovieDetail(id);
  if (result.providerDisabled) {
    return res.json({ success: true, providerDisabled: true, data: null, message: result.message });
  }
  if (!result.data) {
    return res.status(result.upstreamError ? 502 : 404).json({
      success: false,
      data: null,
      error: result.message || 'Cartoon Movie not found.',
    });
  }
  return res.json({ success: true, data: result.data });
});

cartoonRouter.get('/movies/:id/stream', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.params.id || '').trim();
  if (!id) {
    return res.status(400).json({ success: false, error: 'Movie id is required.' });
  }
  const streamResult = await cartoonService.getMovieStreams(id);
  return res.json({
    success: true,
    data: streamResult,
  });
});

/**
 * Refreshes audio tracks and subtitles exclusively for the selected server ID.
 * Prevents retaining stale tracks when switching servers.
 */
cartoonRouter.get('/server-tracks', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const serverId = typeof req.query.serverId === 'string' ? req.query.serverId.trim() : '';
  const typeRaw = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : '';
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';

  if (!serverId || !id || (typeRaw !== 'series' && typeRaw !== 'movie')) {
    return res.status(400).json({
      success: false,
      error: 'serverId, id, and type ("series" or "movie") are required.',
    });
  }

  const streamResult =
    typeRaw === 'series'
      ? await cartoonService.getSeriesStreams(
          id,
          parsePositiveInt(req.query.season, 1),
          parsePositiveInt(req.query.ep, 1)
        )
      : await cartoonService.getMovieStreams(id);

  const refreshed = selectTracksForServer(streamResult, serverId);
  return res.json({
    success: true,
    data: refreshed,
  });
});

// ==========================================
// SUPER ADMIN CARTOON CONFIGURATION ROUTES
// Protected by Firebase Admin requireSuperAdmin.
// Secret values are NEVER returned to clients.
// ==========================================

cartoonRouter.get('/admin/config', requireSuperAdmin, (_req: SuperAdminRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    success: true,
    data: cartoonService.getAdminStatus(),
  });
});

cartoonRouter.post('/admin/config', requireSuperAdmin, (req: SuperAdminRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  // Reject any attempt to send or echo provider secrets via insecure client fields
  if ('kartoonsServerToken' in body || 'KARTOONS_SERVER_TOKEN' in body) {
    return res.status(400).json({
      success: false,
      error:
        'KARTOONS_SERVER_TOKEN must be configured strictly via server environment variables, never submitted over the admin HTTP form.',
    });
  }

  const updated = updateCartoonConfig(
    {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      activeProvider:
        body.activeProvider === 'expert_chainsaw' || body.activeProvider === 'kartoons'
          ? body.activeProvider
          : undefined,
      workerApiUrl: typeof body.workerApiUrl === 'string' ? body.workerApiUrl : undefined,
      kartoonsBaseUrl: typeof body.kartoonsBaseUrl === 'string' ? body.kartoonsBaseUrl : undefined,
      bingeApiEnabled: typeof body.bingeApiEnabled === 'boolean' ? body.bingeApiEnabled : undefined,
    },
    req.superAdmin?.email || req.superAdmin?.uid || null
  );

  if (!updated.ok) {
    return res.status(400).json({
      success: false,
      error: updated.error,
    });
  }

  return res.json({
    success: true,
    data: cartoonService.getAdminStatus(),
  });
});

cartoonRouter.post('/admin/health', requireSuperAdmin, async (_req: SuperAdminRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const health = await cartoonService.checkProviderHealth();
  return res.json({
    success: true,
    data: health,
  });
});

export default cartoonRouter;
