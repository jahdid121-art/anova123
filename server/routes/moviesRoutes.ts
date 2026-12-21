import { Router, type Request, type Response } from 'express';
import {
  checkMovieApiAdapterHealth,
  movieApiGetDetails,
  movieApiGetHome,
  movieApiResolveSources,
  movieApiSearch,
} from '../providers/adapters/movieApiAdapter.ts';

const router = Router();

router.get('/health', async (_req: Request, res: Response) => {
  try {
    const health = await checkMovieApiAdapterHealth();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(health.ok ? 200 : health.configured ? 503 : 200).json({
      success: health.ok,
      provider: 'movie_api',
      pm2Process: 'novaverse-movie-api',
      defaultPort: 4300,
      ...health,
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      provider: 'movie_api',
      ok: false,
      error: err?.message || 'Movie API health check failed',
    });
  }
});

router.get('/home', async (_req: Request, res: Response) => {
  const result = await movieApiGetHome();
  res.setHeader('Cache-Control', 'no-store');
  return res.status(result.ok ? 200 : result.configured ? 502 : 200).json({
    success: result.ok,
    configured: result.configured,
    movies: result.movies,
    tvSeries: result.tvSeries,
    trending: result.trending,
    error: result.error,
  });
});

router.get('/search', async (req: Request, res: Response) => {
  const q = String(req.query.q || req.query.query || '').trim();
  const rawType = String(req.query.type || 'all').toLowerCase();
  const type: 'all' | 'movie' | 'series' =
    rawType === 'movie' ? 'movie' : rawType === 'series' || rawType === 'tv' ? 'series' : 'all';
  const page = Math.max(1, Number(req.query.page) || 1);

  const result = await movieApiSearch(q, { type, page });
  return res.status(result.ok ? 200 : result.configured ? 502 : 200).json({
    success: result.ok,
    configured: result.configured,
    type,
    page,
    count: result.results.length,
    results: result.results,
    error: result.error,
  });
});

router.get('/details/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ success: false, error: 'Missing title id' });
  const rawType = String(req.query.type || '').toLowerCase();
  const mediaType = rawType === 'series' || rawType === 'tv' ? 'series' : rawType === 'movie' ? 'movie' : undefined;

  const result = await movieApiGetDetails(id, mediaType);
  return res.status(result.ok ? 200 : result.configured ? 404 : 200).json({
    success: result.ok,
    configured: result.configured,
    item: result.item,
    error: result.error,
  });
});

router.get('/sources/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ success: false, error: 'Missing title id' });
  const rawType = String(req.query.type || '').toLowerCase();
  const mediaType = rawType === 'series' || rawType === 'tv' ? 'series' : rawType === 'movie' ? 'movie' : undefined;
  const season = req.query.season ? Math.max(1, Number(req.query.season)) : undefined;
  const episode = req.query.episode ? Math.max(1, Number(req.query.episode)) : undefined;
  const language = req.query.lang ? String(req.query.lang).trim() : undefined;

  const resolved = await movieApiResolveSources({
    id,
    mediaType,
    season,
    episode,
    language,
  });
  return res.status(resolved.ok ? 200 : resolved.configured ? 422 : 503).json({
    success: resolved.ok,
    ...resolved,
  });
});

export default router;
