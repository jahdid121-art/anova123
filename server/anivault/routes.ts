import { Router, type Request, type Response } from 'express';
import axios from 'axios';
import https from 'https';
import { cacheStats } from './utils/cache.ts';
import { matchesPreferLang } from './languageUtils.ts';
import { validateExternalHttpUrl, validateExternalHttpUrlSync } from '../core/urlSecurity.ts';
import {
  fetchAniVaultApiJson,
  resolveAniVaultUrl,
  refreshAllAdapterHealth,
} from '../providers/adapters/index.ts';

const router = Router();
const APPROVED_SOURCES = ['animeheaven', 'anikoto', 'desidub', 'megaplay', 'zokoanime'] as const;

export function proxiedHlsUrl(_req: Request, url: string, ref?: string): string {
  const refParam = ref ? `&ref=${encodeURIComponent(ref)}` : '';
  return `/api/anivault/proxy/hls?url=${encodeURIComponent(url)}${refParam}`;
}

export function proxiedVideoUrl(_req: Request, url: string, ref?: string): string {
  const refParam = ref ? `&ref=${encodeURIComponent(ref)}` : '';
  return `/api/anivault/proxy/video?url=${encodeURIComponent(url)}${refParam}`;
}

export function proxiedSubtitleUrl(_req: Request, url: string, ref?: string): string {
  const refParam = ref ? `&ref=${encodeURIComponent(ref)}` : '';
  return `/api/anivault/proxy/subtitle?url=${encodeURIComponent(url)}${refParam}`;
}

function rewriteHlsPlaylist(req: Request, body: string, sourceUrl: string, ref?: string, preferLang?: string): string {
  const base = new URL(sourceUrl);

  const proxyUri = (uri: string) => {
    let targetUrl = new URL(uri, base).toString();
    let targetRef = ref;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.pathname.endsWith('/api/proxy/hls') || parsed.pathname.endsWith('/api/anivault/proxy/hls')) {
        const innerUrl = parsed.searchParams.get('url');
        if (innerUrl && /^https?:\/\//i.test(innerUrl)) {
          targetUrl = innerUrl;
          const innerRef = parsed.searchParams.get('ref');
          if (innerRef && /^https?:\/\//i.test(innerRef)) {
            targetRef = innerRef;
          }
        }
      }
    } catch {}
    return proxiedHlsUrl(req, targetUrl, targetRef);
  };

  const lines = body.split(/\r?\n/);
  const hasPreferMatch = Boolean(
    preferLang &&
      lines.some((line) => line.includes('#EXT-X-MEDIA:TYPE=AUDIO') && matchesPreferLang(line, preferLang))
  );

  let hasDefaultAudio = false;
  if (!hasPreferMatch) {
    for (const line of lines) {
      if (line.includes('#EXT-X-MEDIA:TYPE=AUDIO') && line.includes('DEFAULT=YES')) {
        hasDefaultAudio = true;
        break;
      }
    }
  }

  let firstAudioMarked = false;
  const outputLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      outputLines.push(line);
      continue;
    }

    let processedLine = line;
    if (trimmed.includes('#EXT-X-MEDIA:TYPE=AUDIO')) {
      if (hasPreferMatch && preferLang) {
        const isPreferred = matchesPreferLang(trimmed, preferLang);
        if (/DEFAULT=(YES|NO)/i.test(processedLine)) {
          processedLine = processedLine.replace(/DEFAULT=(YES|NO)/gi, isPreferred ? 'DEFAULT=YES' : 'DEFAULT=NO');
        } else {
          processedLine += isPreferred ? ',DEFAULT=YES' : ',DEFAULT=NO';
        }
        if (/AUTOSELECT=(YES|NO)/i.test(processedLine)) {
          processedLine = processedLine.replace(/AUTOSELECT=(YES|NO)/gi, isPreferred ? 'AUTOSELECT=YES' : 'AUTOSELECT=NO');
        } else {
          processedLine += isPreferred ? ',AUTOSELECT=YES' : ',AUTOSELECT=NO';
        }
      } else if (!hasDefaultAudio && !firstAudioMarked) {
        processedLine = processedLine
          .replace(/DEFAULT=NO/g, 'DEFAULT=YES')
          .replace(/AUTOSELECT=NO/g, 'AUTOSELECT=YES');
        firstAudioMarked = true;
      }
    }

    if (processedLine.trim().startsWith('#') && processedLine.includes('URI=')) {
      outputLines.push(processedLine.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${proxyUri(uri)}"`));
      continue;
    }

    if (processedLine.trim().startsWith('#')) {
      outputLines.push(processedLine);
      continue;
    }

    outputLines.push(proxyUri(trimmed));
  }

  return outputLines.join('\n');
}

function rewriteUpstreamProxyUrls(req: Request, payload: any): any {
  if (!payload || typeof payload !== 'object') return payload;
  const api1Base = resolveAniVaultUrl();
  const toAbs = (raw: unknown): string | null => {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const s = raw.trim();
    if (s.startsWith('/api/anivault/proxy/')) return s;
    if (s.startsWith('/api/proxy/hls')) return s.replace('/api/proxy/hls', '/api/anivault/proxy/hls');
    if (s.startsWith('/api/proxy/subtitle')) return s.replace('/api/proxy/subtitle', '/api/anivault/proxy/subtitle');
    if (s.startsWith('/api/proxy/video')) return s.replace('/api/proxy/video', '/api/anivault/proxy/video');
    if (s.startsWith(api1Base) && s.includes('/api/proxy/')) {
      return s.slice(api1Base.length).replace('/api/proxy/', '/api/anivault/proxy/');
    }
    return s;
  };

  const out = { ...payload };
  if (out.hlsProxyUrl) out.hlsProxyUrl = toAbs(out.hlsProxyUrl);
  else if (out.m3u8) out.hlsProxyUrl = proxiedHlsUrl(req, out.m3u8, out.embedUrl || out.referer);

  if (out.mp4ProxyUrl) out.mp4ProxyUrl = toAbs(out.mp4ProxyUrl);
  else if (out.mp4) out.mp4ProxyUrl = proxiedVideoUrl(req, out.mp4, out.embedUrl || out.referer);

  if (out.streamUrl && typeof out.streamUrl === 'string') {
    out.streamUrl = toAbs(out.streamUrl);
  }
  if (Array.isArray(out.subtitles)) {
    out.subtitles = out.subtitles.map((s: any) => {
      if (!s || typeof s !== 'object') return s;
      const rawUrl = toAbs(s.url || s.src);
      return rawUrl ? { ...s, url: rawUrl } : s;
    });
  }
  return out;
}

async function forwardToApi1(res: Response, apiPath: string, timeoutMs: number = 8500) {
  const upstream = await fetchAniVaultApiJson<any>(apiPath, { timeoutMs });
  if (!upstream.ok || !upstream.data) {
    return res.status(upstream.status || 502).json({
      error: upstream.error || 'Approved API 1 request failed',
    });
  }
  return res.status(upstream.status || 200).json(upstream.data);
}

// ==========================================
// STREAMING PROXY ENDPOINTS (CORS + Referer + Range + Multi-Audio)
// ==========================================

router.get('/proxy/hls', async (req: Request, res: Response) => {
  const url = req.query.url as string | undefined;
  const ref = req.query.ref as string | undefined;
  if (!url) return res.status(400).json({ error: 'Missing ?url=' });
  const ssrfCheck = await validateExternalHttpUrl(url);
  if (!ssrfCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?url: ${ssrfCheck.reason}` });
  if (ref) {
    const refCheck = validateExternalHttpUrlSync(ref);
    if (!refCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?ref: ${refCheck.reason}` });
  }

  const inferRefererForHost = (targetUrl: string): string | undefined => {
    try {
      const host = new URL(targetUrl).hostname.toLowerCase();
      if (host.includes('vmpx.online') || host.includes('vidmoly')) return 'https://vidmoly.net/';
      if (host.includes('nekomux.com')) return 'https://player.nekomux.com/';
      if (host.includes('zephyrix.org')) return 'https://play.zephyrix.org/';
      if (host.includes('dramahot.top')) return 'https://zokoanime.video/';
    } catch {}
    return undefined;
  };

  let referer: string | undefined;
  let origin: string | undefined;
  const effectiveRef = (ref && /^https?:\/\//i.test(ref)) ? ref : inferRefererForHost(url);
  if (effectiveRef) {
    referer = effectiveRef;
    try {
      origin = new URL(effectiveRef).origin;
    } catch {
      origin = undefined;
    }
  }

  const buildReqConfig = (targetUrl: string, opts: { refHeader?: string; originHeader?: string; includeOrigin?: boolean } = {}) => {
    const isRelayTarget = /(?:^|\.)api[23]?\.anova\.cc\.cd$/i.test((() => { try { return new URL(targetUrl).hostname; } catch { return ''; } })());
    const finalRef = opts.refHeader ?? referer;
    const finalOrg = isRelayTarget ? undefined : (opts.includeOrigin === false ? undefined : (opts.originHeader ?? origin));
    return {
      responseType: 'arraybuffer' as const,
      timeout: 30000,
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        ...(!isRelayTarget && finalRef ? { Referer: finalRef } : {}),
        ...(finalOrg ? { Origin: finalOrg } : {}),
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
      validateStatus: (status: number) => (status >= 200 && status < 300) || status === 206,
    };
  };

  const fetchWithRetry = async () => {
    try {
      return await axios.get(url, buildReqConfig(url));
    } catch (err: any) {
      const code = String(err?.code || '');
      const status = Number(err?.response?.status || 0);
      if (status === 403 || status === 401) {
        const inferred = inferRefererForHost(url);
        const candidates: Array<{ refHeader?: string; includeOrigin?: boolean }> = [
          ...(inferred ? [{ refHeader: inferred, includeOrigin: true }] : []),
          { refHeader: referer || inferred, includeOrigin: false },
          { refHeader: '', includeOrigin: false },
        ];
        for (const cand of candidates) {
          try {
            return await axios.get(url, buildReqConfig(url, cand));
          } catch (_) {}
        }
        const isAlreadyAnovaRelay = /(?:^|\.)api[23]?\.anova\.cc\.cd$/i.test((() => { try { return new URL(url).hostname; } catch { return ''; } })());
        if (!isAlreadyAnovaRelay) {
          const relayParams = new URLSearchParams({ url });
          if (effectiveRef) relayParams.set('ref', effectiveRef);
          const relayUrl = `${resolveAniVaultUrl()}/api/proxy/hls?${relayParams.toString()}`;
          return await axios.get(relayUrl, buildReqConfig(relayUrl, { includeOrigin: false }));
        }
      }
      const isTransient = code === 'ECONNABORTED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || status >= 500 || !status;
      if (isTransient) {
        return await axios.get(url, buildReqConfig(url));
      }
      throw err;
    }
  };

  try {
    const upstream = await fetchWithRetry();
    const contentType = String(upstream.headers['content-type'] ?? '');
    const body = Buffer.from(upstream.data);

    res.status(upstream.status);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=30');

    for (const h of ['accept-ranges', 'content-range', 'content-length', 'etag', 'last-modified']) {
      const val = upstream.headers[h];
      if (val) res.setHeader(h, val);
    }

    const preferLang = req.query.preferLang as string | undefined;
    const headText = body.subarray(0, 64).toString('utf8').trimStart();
    if (url.includes('.m3u8') || contentType.includes('mpegurl') || headText.startsWith('#EXTM3U')) {
      const text = body.toString('utf8');
      if (!text.trim().startsWith('#EXTM3U')) {
        return res.status(502).json({ error: 'Upstream did not return a valid m3u8 playlist', body: text.slice(0, 300) });
      }
      res.type('application/vnd.apple.mpegurl');
      return res.send(rewriteHlsPlaylist(req, text, url, effectiveRef, preferLang));
    }

    const isMpegTsBytes = body.length >= 1 && body[0] === 0x47 && (body.length < 189 || body[188] === 0x47);
    const isAdtsAacBytes = body.length >= 2 && body[0] === 0xff && (body[1] & 0xf6) === 0xf0;
    const isMp4BoxBytes =
      body.length >= 8 &&
      ['ftyp', 'moof', 'styp', 'sidx'].includes(body.subarray(4, 8).toString('ascii'));

    if (isMpegTsBytes || url.includes('.ts') || contentType.includes('mp2t')) {
      res.type('video/mp2t');
    } else if (isAdtsAacBytes || url.includes('.aac') || contentType.includes('aac')) {
      res.type('audio/aac');
    } else if (isMp4BoxBytes || url.includes('.m4s') || url.includes('.mp4') || url.includes('.woff') || contentType.includes('mp4')) {
      res.type('video/mp4');
    } else {
      res.type(contentType || 'application/octet-stream');
    }

    return res.send(body);
  } catch (e: any) {
    return res.status(e?.response?.status || 502).json({ error: 'HLS proxy failed', detail: e?.message || String(e) });
  }
});

router.get('/proxy/subtitle', async (req: Request, res: Response) => {
  const url = req.query.url as string | undefined;
  const ref = req.query.ref as string | undefined;
  if (!url) return res.status(400).json({ error: 'Missing ?url=' });
  const ssrfCheck = await validateExternalHttpUrl(url);
  if (!ssrfCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?url: ${ssrfCheck.reason}` });
  if (ref) {
    const refCheck = validateExternalHttpUrlSync(ref);
    if (!refCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?ref: ${refCheck.reason}` });
  }

  let referer: string | undefined;
  let origin: string | undefined;
  if (ref && /^https?:\/\//i.test(ref)) {
    referer = ref;
    try {
      origin = new URL(ref).origin;
    } catch {
      origin = undefined;
    }
  }

  const subReqConfig: any = {
    responseType: 'text',
    transformResponse: (d: any) => d,
    timeout: 15000,
    httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      ...(referer ? { Referer: referer } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
  };

  try {
    let upstream;
    try {
      upstream = await axios.get(url, subReqConfig);
    } catch (err: any) {
      const code = String(err?.code || '');
      const status = Number(err?.response?.status || 0);
      if (code === 'ECONNABORTED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || status >= 500 || !status) {
        upstream = await axios.get(url, subReqConfig);
      } else {
        throw err;
      }
    }

    let text = String(upstream.data ?? '');
    if (!text.trim().startsWith('WEBVTT')) {
      text = 'WEBVTT\n\n' + text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('text/vtt');
    return res.send(text);
  } catch (e: any) {
    return res.status(e?.response?.status || 502).json({ error: 'Subtitle proxy failed', detail: e?.message || String(e) });
  }
});

router.get('/proxy/video', async (req: Request, res: Response) => {
  const url = req.query.url as string | undefined;
  const ref = req.query.ref as string | undefined;
  if (!url) return res.status(400).json({ error: 'Missing ?url=' });
  const ssrfCheck = await validateExternalHttpUrl(url);
  if (!ssrfCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?url: ${ssrfCheck.reason}` });
  if (ref) {
    const refCheck = validateExternalHttpUrlSync(ref);
    if (!refCheck.ok) return res.status(400).json({ error: `Invalid or blocked ?ref: ${refCheck.reason}` });
  }

  let referer: string | undefined;
  let origin: string | undefined;
  if (ref && /^https?:\/\//i.test(ref)) {
    referer = ref;
    try {
      origin = new URL(ref).origin;
    } catch {
      origin = undefined;
    }
  }

  try {
    const upstream = await axios.get(url, {
      responseType: 'stream',
      timeout: 30000,
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
        'Accept': '*/*',
        ...(referer ? { Referer: referer } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
      validateStatus: (status) => (status >= 200 && status < 300) || status === 206,
    });

    res.status(upstream.status);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const acceptRanges = upstream.headers['accept-ranges'];
    const cacheControl = upstream.headers['cache-control'];
    res.setHeader('Accept-Ranges', typeof acceptRanges === 'string' ? acceptRanges : 'bytes');
    res.setHeader('Cache-Control', typeof cacheControl === 'string' ? cacheControl : 'public, max-age=3600');

    for (const header of ['content-type', 'content-length', 'content-range', 'etag', 'last-modified']) {
      const value = upstream.headers[header];
      if (typeof value === 'string' || typeof value === 'number' || Array.isArray(value)) {
        res.setHeader(header, value);
      }
    }

    upstream.data.on('error', () => {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Upstream video stream error' });
      } else {
        res.end();
      }
    });
    req.on('close', () => {
      try {
        upstream.data.destroy();
      } catch {}
    });

    return upstream.data.pipe(res);
  } catch (e: any) {
    return res.status(e?.response?.status || 502).json({ error: 'Video proxy failed', detail: e?.message || String(e) });
  }
});

// ==========================================
// APPROVED API 1 COMPATIBILITY PROXIES
// ==========================================

function forwardQuery(req: Request): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query)) {
    if (typeof v === 'string' && v !== '') qs.set(k, v);
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

router.get('/search', (req, res) => forwardToApi1(res, `/api/search${forwardQuery(req)}`));
router.get('/info', (req, res) => forwardToApi1(res, `/api/info${forwardQuery(req)}`));
router.get('/episodes', (req, res) => forwardToApi1(res, `/api/episodes${forwardQuery(req)}`));
router.get('/servers', (req, res) => forwardToApi1(res, `/api/servers${forwardQuery(req)}`));
router.get('/servers/v2', (req, res) => forwardToApi1(res, `/api/servers/v2${forwardQuery(req)}`));

router.get('/watch', async (req: Request, res: Response) => {
  const upstream = await fetchAniVaultApiJson<any>(`/api/watch${forwardQuery(req)}`, { timeoutMs: 9500 });
  if (!upstream.ok || !upstream.data) {
    return res.status(upstream.status || 502).json({ error: upstream.error || 'Watch lookup failed' });
  }
  return res.status(upstream.status || 200).json(rewriteUpstreamProxyUrls(req, upstream.data));
});

router.get('/watch/:source/:id/:ep/:type', async (req: Request, res: Response) => {
  const { source, id, ep, type } = req.params;
  const upstream = await fetchAniVaultApiJson<any>(
    `/api/watch/${encodeURIComponent(source)}/${encodeURIComponent(id)}/${encodeURIComponent(ep)}/${encodeURIComponent(type)}${forwardQuery(req)}`,
    { timeoutMs: 9500 }
  );
  if (!upstream.ok || !upstream.data) {
    return res.status(upstream.status || 502).json({ error: upstream.error || 'Watch lookup failed' });
  }
  return res.status(upstream.status || 200).json(rewriteUpstreamProxyUrls(req, upstream.data));
});

router.get('/watch/v2/anikoto/:anikotoId/:ep/:type', async (req: Request, res: Response) => {
  const { anikotoId, ep, type } = req.params;
  const upstream = await fetchAniVaultApiJson<any>(
    `/api/watch/v2/anikoto/${encodeURIComponent(anikotoId)}/${encodeURIComponent(ep)}/${encodeURIComponent(type)}${forwardQuery(req)}`,
    { timeoutMs: 9500 }
  );
  if (!upstream.ok || !upstream.data) {
    return res.status(upstream.status || 502).json({ error: upstream.error || 'Watch v2 lookup failed' });
  }
  return res.status(upstream.status || 200).json(rewriteUpstreamProxyUrls(req, upstream.data));
});

router.get('/mal/search', (req, res) => forwardToApi1(res, `/api/mal/search${forwardQuery(req)}`));
router.get('/mal/anime/:id', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}`));
router.get('/mal/anime/:id/episodes', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/episodes${forwardQuery(req)}`));
router.get('/mal/anime/:id/episodes/:epNum', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/episodes/${encodeURIComponent(req.params.epNum)}`));
router.get('/mal/anime/:id/external', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/external`));
router.get('/mal/anime/:id/characters', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/characters`));
router.get('/mal/anime/:id/pictures', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/pictures`));
router.get('/mal/anime/:id/themes', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/themes`));
router.get('/mal/anime/:id/videos', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/videos`));
router.get('/mal/anime/:id/streaming', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/streaming`));
router.get('/mal/anime/:id/recommendations', (req, res) => forwardToApi1(res, `/api/mal/anime/${encodeURIComponent(req.params.id)}/recommendations`));
router.get('/mal/character/:id', (req, res) => forwardToApi1(res, `/api/mal/character/${encodeURIComponent(req.params.id)}`));
router.get('/mal/character/:id/pictures', (req, res) => forwardToApi1(res, `/api/mal/character/${encodeURIComponent(req.params.id)}/pictures`));

router.get('/anilist/season', (req, res) => forwardToApi1(res, `/api/anilist/season${forwardQuery(req)}`));
router.get('/anilist/top-banners', (req, res) => forwardToApi1(res, `/api/anilist/top-banners${forwardQuery(req)}`));
router.get('/anilist/id', (req, res) => forwardToApi1(res, `/api/anilist/id${forwardQuery(req)}`));
router.get('/anilist/episodes', (req, res) => forwardToApi1(res, `/api/anilist/episodes${forwardQuery(req)}`));
router.get('/anilist/anime', (req, res) => forwardToApi1(res, `/api/anilist/anime${forwardQuery(req)}`));

router.get('/tmdb/episode-thumb', (req, res) => forwardToApi1(res, `/api/tmdb/episode-thumb${forwardQuery(req)}`));
router.get('/tmdb/anime', (req, res) => forwardToApi1(res, `/api/tmdb/anime${forwardQuery(req)}`));
router.get('/kitsu/episode-thumb', (req, res) => forwardToApi1(res, `/api/kitsu/episode-thumb${forwardQuery(req)}`));
router.get('/kitsu/anime', (req, res) => forwardToApi1(res, `/api/kitsu/anime${forwardQuery(req)}`));

router.get('/anime', (req, res) => forwardToApi1(res, `/api/anime${forwardQuery(req)}`));
router.get('/episode', (req, res) => forwardToApi1(res, `/api/episode${forwardQuery(req)}`, 12000));

router.get('/health', async (_req, res) => {
  const stats = cacheStats();
  const health = await refreshAllAdapterHealth().catch(() => null);
  res.json({
    status: health && (health.anivault.ok || health.anivexa.ok || health.renime.ok) ? 'ok' : 'degraded',
    checks: {
      process: {
        ok: true,
        label: 'AnOvA 3-API Router',
        detail: 'Serving requests strictly via API 1, API 2, and API 3.',
        badges: [{ label: 'Uptime', value: `${Math.floor(process.uptime() / 60)}m` }],
        critical: true,
      },
      cache: {
        ok: true,
        label: 'Response Cache',
        detail: 'In-memory cache is active.',
        badges: [
          { label: 'Keys', value: String(stats.keys ?? 0) },
          { label: 'Hits', value: String(stats.hits ?? 0) },
          { label: 'Misses', value: String(stats.misses ?? 0) },
        ],
        critical: false,
      },
    },
    external: health || {},
    meta: { version: '2.0.0-three-api', sources: APPROVED_SOURCES },
    timestamp: new Date().toISOString(),
  });
});

export default router;
