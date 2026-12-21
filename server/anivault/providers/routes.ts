import { Router, type Request, type Response } from 'express';
import { proxiedHlsUrl, proxiedSubtitleUrl } from '../routes.ts';
import { fetchAniVaultApiJson } from '../../providers/adapters/index.ts';

const router = Router();

function safeError(error: any) {
  return error?.response?.status
    ? 'Upstream returned HTTP ' + error.response.status
    : error?.message || 'Provider request failed';
}

router.get('/zokoanime/servers', async (req: Request, res: Response) => {
  try {
    const episode = Number(req.query.ep);
    if (!Number.isSafeInteger(episode) || episode < 1) {
      return res.status(400).json({ error: 'Required query param: ?ep={episodeNumber}' });
    }
    const anilistId = Number(req.query.anilistId);
    const malId = Number(req.query.malId);
    if (!Number.isSafeInteger(anilistId) && !Number.isSafeInteger(malId)) {
      return res.status(400).json({ error: 'Provide a valid ?anilistId= or ?malId=' });
    }

    const qs = new URLSearchParams({
      ep: String(episode),
      type: String(req.query.type || 'all'),
      source: 'zokoanime',
    });
    if (Number.isSafeInteger(anilistId) && anilistId > 0) {
      qs.set('anilistId', String(anilistId));
    } else {
      qs.set('malId', String(malId));
    }

    const upstream = await fetchAniVaultApiJson<any>(`/api/servers?${qs.toString()}`, { timeoutMs: 8000 });
    if (!upstream.ok || !upstream.data) {
      return res.status(upstream.status || 502).json({ error: upstream.error || 'ZokoAnime server lookup failed' });
    }
    const servers = Array.isArray(upstream.data.servers) ? upstream.data.servers : [];
    return res.json({
      source: 'zokoanime',
      ...(Number.isSafeInteger(anilistId) && anilistId > 0 ? { anilistId } : { malId }),
      episode,
      count: servers.length,
      servers,
    });
  } catch (error) {
    return res.status(502).json({ error: safeError(error) });
  }
});

router.get('/zokoanime/watch', async (req: Request, res: Response) => {
  const sourceId = String(req.query.serverId || '');
  if (!sourceId) return res.status(400).json({ error: 'Missing ?serverId=' });
  try {
    const parts = sourceId.split('::');
    const hasIdType = parts.length === 4 && (parts[0] === 'mal' || parts[0] === 'anilist');
    const idType = hasIdType ? parts[0] : 'mal';
    const id = hasIdType ? parts[1] : parts[0];
    const episode = hasIdType ? parts[2] : parts[1];
    const type = hasIdType ? parts[3] : parts[2];

    const qs = new URLSearchParams({
      [idType === 'anilist' ? 'anilistId' : 'malId']: String(id),
      ep: String(episode),
      type: String(type || 'sub'),
      source: 'zokoanime',
    });
    const upstream = await fetchAniVaultApiJson<any>(`/api/watch?${qs.toString()}`, { timeoutMs: 9000 });
    if (!upstream.ok || !upstream.data) {
      return res.status(upstream.status || 502).json({ source: 'zokoanime', error: upstream.error || 'ZokoAnime stream lookup failed' });
    }
    const d = upstream.data;
    const rawM3u8 = d.m3u8 || d.hlsProxyUrl || d.streamUrl || '';
    return res.json({
      source: 'zokoanime',
      ...(idType === 'anilist' ? { anilistId: Number(id) } : { malId: Number(id) }),
      episode: Number(episode),
      type,
      ...d,
      hlsProxyUrl: rawM3u8 ? proxiedHlsUrl(req, rawM3u8, d.embedUrl) : null,
      subtitles: Array.isArray(d.subtitles)
        ? d.subtitles.map((track: any) => ({
            ...track,
            url: proxiedSubtitleUrl(req, track.src || track.url, d.embedUrl),
          }))
        : [],
      iframeOnly: !rawM3u8 && Boolean(d.embedUrl),
    });
  } catch (error) {
    return res.status(502).json({ source: 'zokoanime', error: safeError(error) });
  }
});

export default router;
