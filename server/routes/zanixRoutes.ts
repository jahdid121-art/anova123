import { Router, type Request, type Response } from 'express';
import {
  buildZanixHlsProxyUrl,
  checkZanixAdapterHealth,
  discoverZanixServersForEpisode,
  matchZanixEpisode,
  resolveZanixUrl,
  zanixGetEpisodes,
  zanixGetEpisodeServers,
  zanixGetHome,
  zanixGetInfo,
  zanixResolveEpisodeAll,
  zanixResolveSources,
  zanixSearch,
} from '../providers/adapters/zanixAdapter.ts';
import { validateExternalHttpUrl } from '../core/urlSecurity.ts';

const router = Router();

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_REDIRECTS = 4;

/**
 * Fetches an external media URL safely, re-validating every redirect hop against SSRF rules.
 */
async function safeFetchExternalMedia(
  rawUrl: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<{ ok: true; response: globalThis.Response; finalUrl: string } | { ok: false; status: number; reason: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validateExternalHttpUrl(currentUrl);
    if (!check.ok) {
      return { ok: false, status: 403, reason: check.reason };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(check.url.toString(), {
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc) {
          return { ok: false, status: 502, reason: 'Upstream redirect missing Location header' };
        }
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }
      return { ok: true, response, finalUrl: check.url.toString() };
    } catch (err: any) {
      clearTimeout(timer);
      return {
        ok: false,
        status: err?.name === 'AbortError' ? 504 : 502,
        reason: err?.name === 'AbortError' ? 'Upstream proxy timed out' : err?.message || 'Upstream fetch failed',
      };
    }
  }
  return { ok: false, status: 508, reason: 'Too many redirects' };
}

export function rewriteHlsManifestLines(manifest: string, baseUrl: string, referer?: string | null): string {
  const rewriteUri = (rawUri: string): string => {
    const trimmed = rawUri.trim();
    if (!trimmed) return rawUri;
    try {
      const abs = new URL(trimmed, baseUrl);
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return rawUri;
      return buildZanixHlsProxyUrl(abs.toString(), referer);
    } catch {
      return rawUri;
    }
  };

  return manifest
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." inside EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF, etc.
        return line.replace(/URI="([^"]+)"/g, (_match, uriVal: string) => `URI="${rewriteUri(uriVal)}"`);
      }
      return rewriteUri(trimmed);
    })
    .join('\n');
}

router.get('/health', async (_req: Request, res: Response) => {
  try {
    const health = await checkZanixAdapterHealth();
    res.setHeader('Cache-Control', 'no-store');
    // Strip upstream VPS2 URL from public browser-accessible health response
    const { baseUrl: _hiddenBaseUrl, ...publicHealth } = health;
    return res.status(health.ok ? 200 : health.configured ? 503 : 200).json({
      success: health.ok,
      provider: 'zanix',
      pm2Process: 'anova-zanix-api',
      defaultPort: 5060,
      ...publicHealth,
    });
  } catch (err: any) {
    return res.status(502).json({
      success: false,
      provider: 'zanix',
      ok: false,
      error: err?.message || 'Zanix health check failed',
    });
  }
});

router.get('/home', async (_req: Request, res: Response) => {
  const result = await zanixGetHome();
  res.setHeader('Cache-Control', 'public, max-age=120');
  return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
    success: result.ok,
    provider: 'zanix',
    configured: result.configured,
    spotlight: result.spotlight,
    newAdded: result.newAdded,
    top10: result.top10,
    genres: result.genres,
    error: result.error,
  });
});

router.get('/search', async (req: Request, res: Response) => {
  const q = String(req.query.q || req.query.query || '').trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  if (!q) {
    return res.status(400).json({ success: false, error: 'Query parameter ?q= is required.' });
  }
  const result = await zanixSearch(q, page);
  return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
    success: result.ok,
    provider: 'zanix',
    configured: result.configured,
    page: result.page,
    hasNextPage: result.hasNextPage,
    count: result.results.length,
    results: result.results,
    error: result.error,
  });
});

const handleAnimeDetail = async (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ success: false, error: 'Missing anime id' });
  const result = await zanixGetInfo(id);
  return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
    success: result.ok,
    provider: 'zanix',
    configured: result.configured,
    data: result.data,
    error: result.error,
  });
};

const handleAnimeEpisodes = async (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ success: false, error: 'Missing anime id' });
  const result = await zanixGetEpisodes(id);
  return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
    success: result.ok,
    provider: 'zanix',
    configured: result.configured,
    animeId: result.animeId,
    slug: result.slug,
    animeTitle: result.animeTitle,
    anilistId: result.anilistId,
    malId: result.malId,
    totalEpisodes: result.totalEpisodes,
    count: result.episodes.length,
    episodes: result.episodes,
    error: result.error,
  });
};

router.get('/anime/:id', handleAnimeDetail);
router.get('/info/:id', handleAnimeDetail);

router.get('/anime/:id/episodes', handleAnimeEpisodes);
router.get('/episodes/:id', handleAnimeEpisodes);

router.get('/episode/:id/servers', async (req: Request, res: Response) => {
  const episodeId = String(req.params.id || '').trim();
  const ep = Math.max(1, Number(req.query.ep || req.query.episode) || 1);
  if (!episodeId) return res.status(400).json({ success: false, error: 'Missing episode id' });
  const result = await zanixGetEpisodeServers(episodeId, ep);
  return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
    success: result.ok,
    provider: 'zanix',
    configured: result.configured,
    episodeId,
    episode: ep,
    provenance: result.provenance,
    sub: result.sub,
    dub: result.dub,
    raw: result.raw,
    hasRaw: result.raw.length > 0,
    error: result.error,
  });
});

router.get('/episode/:id/resolve', async (req: Request, res: Response) => {
  const episodeId = String(req.params.id || '').trim();
  const rawType = String(req.query.type || req.query.category || 'sub').toLowerCase();
  const audioType: 'sub' | 'dub' | 'raw' =
    rawType === 'dub' ? 'dub' : rawType === 'raw' ? 'raw' : 'sub';
  const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';
  if (!episodeId) return res.status(400).json({ success: false, error: 'Missing episode id' });

  const resolved = await zanixResolveEpisodeAll(episodeId, audioType, { bypassCache });
  return res.status(resolved.ok ? 200 : resolved.configured ? 200 : 503).json({
    success: resolved.ok,
    provider: 'zanix',
    ...resolved,
  });
});

router.get('/match-episode', async (req: Request, res: Response) => {
  const zanixId = String(req.query.zanixId || req.query.animeId || '').trim() || null;
  const anilistId = Number(req.query.anilistId || req.query.alId || 0) || null;
  const malId = Number(req.query.malId || 0) || null;
  const title = String(req.query.title || '').trim();
  const titlesParam = String(req.query.titles || '').trim();
  const titles = titlesParam
    ? titlesParam.split('|').map((t) => t.trim()).filter(Boolean)
    : undefined;
  const format = String(req.query.format || req.query.type || '').trim() || undefined;
  const episode = Math.max(1, Number(req.query.ep || req.query.episode) || 1);

  if (!zanixId && !title) {
    return res.status(400).json({
      success: false,
      error: 'Provide ?zanixId=... or ?title=...&ep=...',
    });
  }

  const matched = await matchZanixEpisode({
    zanixId,
    anilistId,
    malId,
    title,
    titles,
    format,
    episode,
  });
  return res.status(matched.configured ? 200 : 503).json({
    success: matched.ok && matched.matched,
    provider: 'zanix',
    ...matched,
  });
});

router.get('/servers', async (req: Request, res: Response) => {
  const episodeId = String(req.query.episodeId || req.query.id || '').trim();
  const ep = Math.max(1, Number(req.query.ep || req.query.episode) || 1);

  if (episodeId) {
    const result = await zanixGetEpisodeServers(episodeId, ep);
    return res.status(result.ok ? 200 : result.configured ? 502 : 503).json({
      success: result.ok,
      provider: 'zanix',
      configured: result.configured,
      episodeId,
      episode: ep,
      provenance: result.provenance,
      sub: result.sub,
      dub: result.dub,
      raw: result.raw,
      hasRaw: result.raw.length > 0,
      error: result.error,
    });
  }

  const title = String(req.query.title || '').trim();
  const anilistId = Number(req.query.anilistId || 0) || null;
  const malId = Number(req.query.malId || 0) || null;
  const format = String(req.query.format || '').trim() || undefined;
  if (!title) {
    return res.status(400).json({
      success: false,
      error: 'Provide ?episodeId=... or ?title=...&ep=...',
    });
  }

  const { configured } = resolveZanixUrl();
  if (!configured) {
    return res.status(503).json({
      success: false,
      provider: 'zanix',
      configured: false,
      sub: [],
      dub: [],
      error: 'Zanix Anime API is not configured yet (set ZANIX_API_URL).',
    });
  }

  const discovered = await discoverZanixServersForEpisode({
    anilistId,
    malId,
    title,
    format,
    ep,
  });
  return res.json({
    success: discovered.connected,
    provider: 'zanix',
    configured: true,
    animeId: discovered.animeId,
    episodeId: discovered.episodeId,
    episode: ep,
    sub: discovered.sub,
    dub: discovered.dub,
    raw: discovered.raw,
    hasRaw: discovered.raw.length > 0,
  });
});

router.get('/sources', async (req: Request, res: Response) => {
  const episodeId = String(req.query.episodeId || req.query.id || '').trim();
  const rawCat = String(req.query.category || req.query.type || 'sub').toLowerCase();
  const category: 'sub' | 'dub' | 'raw' =
    rawCat === 'dub' ? 'dub' : rawCat === 'raw' ? 'raw' : 'sub';
  const server = String(req.query.server || req.query.resolver || (category === 'raw' ? 't-cloud' : 'r-cloud')).trim();
  if (!episodeId) {
    return res.status(400).json({ success: false, error: 'Query parameter ?episodeId= is required.' });
  }
  const resolved = await zanixResolveSources({ episodeId, server, category });
  return res.status(resolved.ok ? 200 : resolved.cloudflareProtected ? 403 : 422).json({
    success: resolved.ok,
    provider: 'zanix',
    ...resolved,
  });
});

router.post('/resolve', async (req: Request, res: Response) => {
  const { episodeId, server, resolver, category, serverName } = req.body || {};
  if (!episodeId || typeof episodeId !== 'string') {
    return res.status(400).json({ success: false, error: 'episodeId is required.' });
  }
  const rawCat = String(category || 'sub').toLowerCase();
  const cat: 'sub' | 'dub' | 'raw' =
    rawCat === 'dub' ? 'dub' : rawCat === 'raw' ? 'raw' : 'sub';
  const resolved = await zanixResolveSources({
    episodeId: episodeId.trim(),
    server: typeof server === 'string' ? server.trim() : undefined,
    resolver: typeof resolver === 'string' ? resolver.trim() : undefined,
    category: cat,
    serverName: typeof serverName === 'string' ? serverName.trim() : undefined,
  });
  return res.status(resolved.ok ? 200 : resolved.cloudflareProtected ? 403 : 422).json({
    success: resolved.ok,
    provider: 'zanix',
    ...resolved,
  });
});

/**
 * HLS Manifest, Segment & Direct Video (MP4) Proxy for Zanix (R-Cloud).
 * Rewrites child playlists, AES-128 key URIs & segment URLs back through `/api/zanix/proxy/hls`,
 * injects required upstream Referer header (without Origin, which upstream rejects),
 * supports Range requests for MP4 seeking, and validates every hop against SSRF rules.
 */
router.get(['/proxy/hls', '/proxy/video'], async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '').trim();
  const rawRef = String(req.query.ref || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ success: false, error: 'Missing url parameter' });
  }

  let validatedRef: string | null = null;
  if (rawRef) {
    const refCheck = await validateExternalHttpUrl(rawRef);
    if (!refCheck.ok) {
      return res.status(400).json({ success: false, error: 'Invalid referer parameter' });
    }
    validatedRef = refCheck.url.toString();
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: '*/*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };
  if (validatedRef) {
    upstreamHeaders.Referer = validatedRef;
  }
  if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
    upstreamHeaders.Range = req.headers.range.trim();
  }

  const fetched = await safeFetchExternalMedia(rawUrl, upstreamHeaders, 15000);
  if (!fetched.ok) {
    return res.status(fetched.status).json({ success: false, error: fetched.reason });
  }

  const upstream = fetched.response;
  if (!upstream.ok && upstream.status !== 206) {
    return res.status(upstream.status || 502).json({
      success: false,
      error: `Upstream HLS returned HTTP ${upstream.status}`,
    });
  }

  const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
  const contentLengthHeader = Number(upstream.headers.get('content-length') || 0);
  const finalUrlLower = fetched.finalUrl.toLowerCase();
  const isDefinitelyManifest =
    contentType.includes('mpegurl') ||
    contentType.includes('m3u') ||
    finalUrlLower.includes('.m3u8');
  const isAmbiguousTokenUrl =
    !isDefinitelyManifest &&
    finalUrlLower.includes('/p?t=') &&
    !contentType.startsWith('video/') &&
    !contentType.startsWith('audio/') &&
    (!contentLengthHeader || contentLengthHeader <= MAX_MANIFEST_BYTES);

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (isDefinitelyManifest || isAmbiguousTokenUrl) {
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (isDefinitelyManifest && buf.byteLength > MAX_MANIFEST_BYTES) {
      return res.status(413).json({ success: false, error: 'Manifest too large' });
    }
    if (buf.byteLength <= MAX_MANIFEST_BYTES) {
      const head = buf.subarray(0, 64).toString('utf8').trimStart();
      if (head.startsWith('#EXTM3U')) {
        const text = buf.toString('utf8');
        const rewritten = rewriteHlsManifestLines(text, fetched.finalUrl, validatedRef);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        return res.status(200).send(rewritten);
      }
    }
    // Binary segment hosted on tokenized URL (/p?t=...)
    res.setHeader('Content-Type', contentType && !contentType.includes('text/') ? contentType : 'video/mp2t');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(upstream.status).send(buf);
  }

  // Binary segment / key / init mp4 streaming
  res.status(upstream.status);
  res.setHeader('Content-Type', contentType || 'video/mp2t');
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) res.setHeader('Content-Length', contentLength);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) res.setHeader('Content-Range', contentRange);
  res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=600');

  if (upstream.body) {
    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
      return;
    } catch {
      if (!res.headersSent) {
        return res.status(502).json({ success: false, error: 'Stream interrupted' });
      }
      res.end();
      return;
    }
  }

  const fallbackBuf = Buffer.from(await upstream.arrayBuffer());
  return res.send(fallbackBuf);
});

/**
 * WebVTT Subtitle Proxy for Zanix (R-Cloud).
 */
router.get('/proxy/subtitle', async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '').trim();
  const rawRef = String(req.query.ref || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ success: false, error: 'Missing url parameter' });
  }

  let validatedRef: string | null = null;
  if (rawRef) {
    const refCheck = await validateExternalHttpUrl(rawRef);
    if (!refCheck.ok) {
      return res.status(400).json({ success: false, error: 'Invalid referer parameter' });
    }
    validatedRef = refCheck.url.toString();
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: 'text/vtt, text/plain, */*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };
  if (validatedRef) {
    upstreamHeaders.Referer = validatedRef;
  }

  const fetched = await safeFetchExternalMedia(rawUrl, upstreamHeaders, 10000);
  if (!fetched.ok) {
    return res.status(fetched.status).json({ success: false, error: fetched.reason });
  }

  if (!fetched.response.ok) {
    return res.status(fetched.response.status || 502).json({
      success: false,
      error: `Upstream subtitle returned HTTP ${fetched.response.status}`,
    });
  }

  const buf = Buffer.from(await fetched.response.arrayBuffer());
  if (buf.byteLength > MAX_SUBTITLE_BYTES) {
    return res.status(413).json({ success: false, error: 'Subtitle file too large' });
  }

  const text = convertSubtitlePayloadToWebVtt(buf.toString('utf8'));

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(text);
});

export function convertSubtitlePayloadToWebVtt(rawText: string): string {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const trimmedHead = text.trimStart();

  if (trimmedHead.startsWith('WEBVTT')) {
    return text;
  }

  if (trimmedHead.includes('[Script Info]') || /^Dialogue:/m.test(text)) {
    const formatAssTime = (rawTime: string): string | null => {
      const m = rawTime.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.:](\d{1,3})$/);
      if (!m) return null;
      const hh = m[1].padStart(2, '0');
      const mm = m[2].padStart(2, '0');
      const ss = m[3].padStart(2, '0');
      const cs = m[4].length === 2 ? `${m[4]}0` : m[4].padEnd(3, '0').slice(0, 3);
      return `${hh}:${mm}:${ss}.${cs}`;
    };
    const cues: string[] = [];
    let formatFields: string[] = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/^Format:/i.test(line)) {
        const cols = line.slice(7).split(',').map((c) => c.trim());
        if (cols.length >= 4 && cols.includes('Start') && cols.includes('End')) {
          formatFields = cols;
        }
        continue;
      }
      if (!/^Dialogue:/i.test(line)) continue;
      const payload = line.slice(9);
      const textIdx = Math.max(0, formatFields.length - 1);
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < textIdx; i++) {
        const comma = payload.indexOf(',', cursor);
        if (comma === -1) break;
        parts.push(payload.slice(cursor, comma).trim());
        cursor = comma + 1;
      }
      parts.push(payload.slice(cursor));
      const startIdx = formatFields.findIndex((f) => f.toLowerCase() === 'start');
      const endIdx = formatFields.findIndex((f) => f.toLowerCase() === 'end');
      const startTs = formatAssTime(parts[startIdx >= 0 ? startIdx : 1] || '');
      const endTs = formatAssTime(parts[endIdx >= 0 ? endIdx : 2] || '');
      const rawBody = parts[textIdx] || '';
      const cleanedBody = rawBody
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (startTs && endTs && cleanedBody) {
        cues.push(`${startTs} --> ${endTs}\n${cleanedBody}`);
      }
    }
    return `WEBVTT\n\n${cues.join('\n\n')}\n`;
  }

  // Convert SRT timestamps (00:00:01,000 --> 00:00:02,000) to valid WebVTT
  const converted = text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

export default router;
