export type DownloadTrack = 'SUB' | 'HSUB' | 'DUB';

export type DownloadResourceKind =
  | 'direct_file'
  | 'streaming_only'
  | 'unavailable';

export type DownloadMethod = 'direct_attachment' | 'cors_blob' | 'stream_endpoint';

export interface RawDownloadCandidate {
  id?: string | null;
  label?: string | null;
  url?: string | null;
  quality?: string | null;
  serverName?: string | null;
  sourceApi?: string | null;
  type?: string | null;
  lang?: string | null;
  language?: string | null;
  category?: string | null;
  subType?: string | null;
  track?: string | null;
  hardsub?: boolean | null;
  format?: string | null;
  fileSize?: string | null;
  size?: string | null;
  sizeBytes?: number | null;
  fileName?: string | null;
  filename?: string | null;
  contentType?: string | null;
  downloadType?: string | null;
  playbackType?: string | null;
  isAttachment?: boolean | null;
  supportsCorsProgress?: boolean | null;
  directBrowserAllowed?: boolean | null;
  downloadMethod?: DownloadMethod | null;
  streamEndpointUrl?: string | null;
  verifiedAt?: number | null;
  verified?: boolean | null;
}

export interface ClassifiedDownloadLink {
  id: string;
  indexLabel: string;
  serverName: string;
  sourceApi?: string;
  label: string;
  url: string;
  host: string;
  kind: 'direct_file';
  track: DownloadTrack;
  filename?: string;
  quality?: string;
  sizeBytes?: number;
  fileSizeText?: string;
  contentType?: string;
  fileInfo?: string;
  lang?: string;
  isAttachment: boolean;
  supportsCorsProgress: boolean;
  directBrowserAllowed: boolean;
  downloadMethod?: DownloadMethod;
  streamEndpointUrl?: string;
  verifiedAt?: number;
  verified: boolean;
}

export interface DownloadTrackSummary {
  track: DownloadTrack;
  available: boolean;
  count: number;
  items: ClassifiedDownloadLink[];
}

export interface CollectedEpisodeDownloads {
  allLinks: ClassifiedDownloadLink[];
  byTrack: Record<DownloadTrack, ClassifiedDownloadLink[]>;
  tracks: DownloadTrackSummary[];
  filteredStreamingCount: number;
}

export const DOWNLOAD_NOT_AVAILABLE_LABEL = 'DOWNLOAD NOT AVAILABLE';
export const EMPTY_DOWNLOADS_MESSAGE =
  'DOWNLOAD NOT AVAILABLE — No genuine downloadable video file is available for this track.';

const STREAMING_ONLY_EXTENSIONS_RE = /\.(?:m3u8|mpd|ts|m4s)(?:$|[?#])/i;
const DIRECT_VIDEO_EXTENSIONS_RE = /\.(?:mp4|mkv|webm|mov|m4v)(?:$|[?#])/i;
const SUBTITLE_EXTENSIONS_RE = /\.(?:srt|vtt|ass|ssa)(?:$|[?#])/i;
const WEBPAGE_EXTENSIONS_RE = /\.(?:html?|php|asp|aspx)(?:$|[?#])/i;

const STREAMING_PROXY_PATH_RE =
  /\/(?:api\/(?:anivault|sdk)\/proxy(?:\/hls)?|proxy\/(?:hls|reanime|stream)|hls)\b/i;

const STREAMING_EMBED_PATH_RE =
  /(?:\/(?:embed|e|iframe|player|watch)\b|\/stream\/(?:mal|ani|anilist)\/|\/download\/mal\/|\/download\/anilist\/)/i;

const EXTERNAL_LANDING_HOSTS_RE =
  /(?:^|\.)(?:zokoanime\.video|kwik\.|pahe\.|gofile\.io|mega\.nz|pixeldrain\.com|mediafire\.com|drive\.google\.com|1fichier\.com|krakenfiles\.com|buzzheavier\.com|qiwi\.gg|send\.cm|workupload\.com|ranoz\.gg)$/i;

const KNOWN_EMBED_ONLY_HOSTS_RE =
  /(?:^|\.)(?:megacloud|vidcloud|rapid-cloud|megaplay\.buzz|zephyrix\.org|krussdomi\.com|anien\.top|ravok\.buzz|animesalt\.cx|youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com|dailymotion\.com|vidcache\.net)$/i;

const PLACEHOLDER_MEDIA_RE = /(?:&bot\b|gif\.mp4)/i;

const TRACK_LANGUAGE_LABELS: Record<string, string> = {
  japanese: 'Japanese',
  english: 'English',
  hindi: 'Hindi',
  korean: 'Korean',
  tamil: 'Tamil',
  telugu: 'Telugu',
  malayalam: 'Malayalam',
  bengali: 'Bengali',
  marathi: 'Marathi',
  kannada: 'Kannada',
  punjabi: 'Punjabi',
  gujarati: 'Gujarati',
  spanish: 'Spanish',
  portuguese: 'Portuguese',
  french: 'French',
  german: 'German',
  italian: 'Italian',
  russian: 'Russian',
  arabic: 'Arabic',
  chinese: 'Chinese',
  indonesian: 'Indonesian',
  thai: 'Thai',
  vietnamese: 'Vietnamese',
  turkish: 'Turkish',
  multi: 'Multi-Audio',
};

export function sanitizeExternalHttpUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('/')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function formatFileSize(bytes?: number | string | null): string | undefined {
  if (bytes === undefined || bytes === null) return undefined;
  if (typeof bytes === 'string') {
    const trimmed = bytes.trim();
    if (!trimmed) return undefined;
    if (!/^\d+$/.test(trimmed)) return trimmed;
    bytes = Number(trimmed);
  }
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  if (mb >= 1) {
    return `${mb.toFixed(1)} MB`;
  }
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export function classifyDownloadUrl(
  rawUrl?: string | null,
  meta?: Partial<RawDownloadCandidate>
): DownloadResourceKind {
  const safeUrl = sanitizeExternalHttpUrl(rawUrl);
  if (!safeUrl) return 'unavailable';

  let parsed: URL;
  try {
    parsed = new URL(safeUrl);
  } catch {
    return 'unavailable';
  }

  const lowerFull = safeUrl.toLowerCase();
  const lowerPathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
  const host = parsed.hostname.toLowerCase();

  // Streaming manifests, proxies, subtitles, placeholders, and embeds are NEVER downloadable episode files.
  if (
    STREAMING_ONLY_EXTENSIONS_RE.test(lowerPathAndQuery) ||
    STREAMING_PROXY_PATH_RE.test(parsed.pathname) ||
    SUBTITLE_EXTENSIONS_RE.test(lowerPathAndQuery) ||
    PLACEHOLDER_MEDIA_RE.test(lowerFull)
  ) {
    return 'streaming_only';
  }

  // External provider websites / landing pages (e.g. ZokoAnime) are NEVER treated as downloadable files.
  if (
    EXTERNAL_LANDING_HOSTS_RE.test(host) ||
    WEBPAGE_EXTENSIONS_RE.test(lowerPathAndQuery) ||
    KNOWN_EMBED_ONLY_HOSTS_RE.test(host) ||
    STREAMING_EMBED_PATH_RE.test(parsed.pathname)
  ) {
    return 'streaming_only';
  }

  // Verified server-checked genuine file (Content-Disposition: attachment or CORS video stream)
  if (meta?.verified && (meta.isAttachment || meta.supportsCorsProgress)) {
    return 'direct_file';
  }

  if (
    DIRECT_VIDEO_EXTENSIONS_RE.test(lowerPathAndQuery) ||
    /[?&](?:response-)?content-disposition=attachment/i.test(parsed.search) ||
    String(meta?.contentType || '').toLowerCase().startsWith('video/')
  ) {
    return 'direct_file';
  }

  return 'streaming_only';
}

export function classifyDownloadTrack(entry: Partial<RawDownloadCandidate>): DownloadTrack {
  const urlStr = String(entry.url || '').toLowerCase();
  const trackHint = String(entry.track || '').toLowerCase();
  const subTypeHint = String(entry.subType || '').toLowerCase();
  const typeHint = String(entry.type || '').toLowerCase();
  const categoryHint = String(entry.category || '').toLowerCase();
  const labelHint = String(entry.label || '').toLowerCase();
  const serverHint = String(entry.serverName || '').toLowerCase();
  const langHint = String(entry.lang || entry.language || '').toLowerCase();

  const combinedText = `${trackHint} ${subTypeHint} ${typeHint} ${categoryHint} ${labelHint} ${serverHint}`;

  if (
    entry.hardsub === true ||
    /\b(?:hsub|hard[\s_-]?sub(?:bed)?|burned[\s_-]?in)\b/i.test(combinedText) ||
    /\/hsub(?:$|[/?#_-])/i.test(urlStr)
  ) {
    return 'HSUB';
  }

  if (
    typeHint === 'sub' ||
    trackHint === 'sub' ||
    categoryHint === 'sub' ||
    /\/sub(?:$|[/?#_-])/i.test(urlStr)
  ) {
    return 'SUB';
  }

  if (
    typeHint === 'dub' ||
    trackHint === 'dub' ||
    categoryHint.includes('dub') ||
    categoryHint === 'multiaudio' ||
    /\/dub(?:$|[/?#_-])/i.test(urlStr) ||
    /\b(?:dub|dubbed|multi[\s_-]?audio|dual[\s_-]?audio)\b/i.test(combinedText) ||
    (langHint &&
      langHint !== 'japanese' &&
      langHint !== 'jp' &&
      langHint !== 'jpn' &&
      langHint !== 'ja' &&
      langHint !== 'sub' &&
      langHint !== 'unknown')
  ) {
    return 'DUB';
  }

  return 'SUB';
}

function cleanDisplayServerName(rawEntry: RawDownloadCandidate, host: string): string {
  const candidates = [rawEntry.serverName, rawEntry.label]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  for (const cand of candidates) {
    const cleaned = cand
      .replace(/\s*\((?:sub|dub|hsub|hardsub)\)\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      cleaned &&
      !/^(?:download|dl|backup download|link|mirror|external)$/i.test(cleaned)
    ) {
      return cleaned;
    }
  }

  if (host) {
    const base = host.replace(/^www\./, '').split('.')[0] || host;
    if (base) {
      return `${base.charAt(0).toUpperCase()}${base.slice(1)} Direct`;
    }
  }

  return 'Direct Download';
}

function formatLanguageDisplay(lang?: string | null): string | undefined {
  const norm = String(lang || '').trim().toLowerCase();
  if (!norm || norm === 'unknown') return undefined;
  if (TRACK_LANGUAGE_LABELS[norm]) return TRACK_LANGUAGE_LABELS[norm];
  return `${norm.charAt(0).toUpperCase()}${norm.slice(1)}`;
}

function buildFileInfoString(
  rawEntry: RawDownloadCandidate,
  track: DownloadTrack,
  fileSizeText?: string
): string | undefined {
  const parts: string[] = [];

  if (rawEntry.quality && String(rawEntry.quality).trim()) {
    parts.push(String(rawEntry.quality).trim());
  }

  if (fileSizeText) {
    parts.push(fileSizeText);
  }

  if (rawEntry.contentType && String(rawEntry.contentType).includes('/')) {
    const subMime = String(rawEntry.contentType).split('/')[1]?.toUpperCase();
    if (subMime && subMime !== 'OCTET-STREAM') {
      parts.push(subMime);
    }
  } else if (rawEntry.url) {
    const extMatch = String(rawEntry.url).match(/\.(mp4|mkv|webm|mov|m4v)(?:$|[?#])/i);
    if (extMatch) {
      parts.push(extMatch[1].toUpperCase());
    }
  }

  const langDisplay = formatLanguageDisplay(rawEntry.lang || rawEntry.language);
  if (langDisplay) {
    if (track === 'DUB' && !langDisplay.toLowerCase().includes('audio')) {
      parts.push(`${langDisplay} Audio`);
    } else if (track === 'SUB') {
      parts.push(`${langDisplay} Track`);
    } else if (track === 'HSUB') {
      parts.push(`${langDisplay} Hardsub`);
    }
  }

  return parts.length > 0 ? Array.from(new Set(parts)).join(' • ') : undefined;
}

export function collectAndClassifyEpisodeDownloads(sources: {
  verifiedDownloadsPayload?: any;
  episodeData?: any;
  resolvedDownloads?: RawDownloadCandidate[] | null;
}): CollectedEpisodeDownloads {
  const rawPool: RawDownloadCandidate[] = [];
  let preFilteredCount = 0;

  const pushCandidate = (cand: any, fallbackMeta?: Partial<RawDownloadCandidate>) => {
    if (!cand) return;
    if (typeof cand === 'string') {
      rawPool.push({ ...fallbackMeta, url: cand });
      return;
    }
    if (typeof cand !== 'object') return;
    const url = cand.url || cand.downloadUrl || cand.download_url;
    if (typeof url === 'string' && url.trim()) {
      rawPool.push({
        ...fallbackMeta,
        ...cand,
        url,
        serverName: cand.serverName || fallbackMeta?.serverName || cand.name,
        sourceApi: cand.sourceApi || fallbackMeta?.sourceApi,
        label: cand.label || cand.downloadLabel || fallbackMeta?.label,
        type: cand.type || fallbackMeta?.type,
        lang: cand.lang || cand.language || fallbackMeta?.lang,
        category: cand.category || fallbackMeta?.category,
        subType: cand.subType || fallbackMeta?.subType,
        track: cand.track || fallbackMeta?.track,
        hardsub: cand.hardsub ?? fallbackMeta?.hardsub,
        filename: cand.filename || cand.fileName || fallbackMeta?.filename,
        sizeBytes: typeof cand.sizeBytes === 'number' ? cand.sizeBytes : fallbackMeta?.sizeBytes,
        contentType: cand.contentType || fallbackMeta?.contentType,
        isAttachment: cand.isAttachment ?? fallbackMeta?.isAttachment,
        supportsCorsProgress: cand.supportsCorsProgress ?? fallbackMeta?.supportsCorsProgress,
        directBrowserAllowed: cand.directBrowserAllowed ?? fallbackMeta?.directBrowserAllowed,
        downloadMethod: cand.downloadMethod ?? fallbackMeta?.downloadMethod,
        streamEndpointUrl: cand.streamEndpointUrl ?? fallbackMeta?.streamEndpointUrl,
        verifiedAt: typeof cand.verifiedAt === 'number' ? cand.verifiedAt : fallbackMeta?.verifiedAt,
        verified: cand.verified ?? fallbackMeta?.verified,
      });
    }
  };

  // 1. Live-verified downloads from /api/anivault/episode-downloads
  const payload = sources.verifiedDownloadsPayload;
  if (payload && typeof payload === 'object') {
    if (typeof payload.filteredOutCount === 'number') {
      preFilteredCount += payload.filteredOutCount;
    }
    const payloadTracks = payload.tracks;
    if (payloadTracks && typeof payloadTracks === 'object') {
      for (const trackKey of ['SUB', 'HSUB', 'DUB'] as const) {
        const list = payloadTracks[trackKey];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          pushCandidate(item, { track: trackKey, verified: true });
        }
      }
    }
  }

  // 2. Direct MP4/video files attached to episode records (e.g., custom uploads) — still filtered strictly
  const epData = sources.episodeData;
  if (epData && typeof epData === 'object') {
    if (Array.isArray(epData.downloads)) {
      for (const dl of epData.downloads) {
        pushCandidate(dl);
      }
    }
    if (epData.downloadUrl) {
      pushCandidate({ url: epData.downloadUrl, label: epData.server || 'Episode File' });
    }
  }

  // 3. Any verified direct file items passed via route state
  if (Array.isArray(sources.resolvedDownloads)) {
    for (const item of sources.resolvedDownloads) {
      pushCandidate(item);
    }
  }

  const seenByUrlAndTrack = new Set<string>();
  const accepted: Omit<ClassifiedDownloadLink, 'indexLabel'>[] = [];
  let filteredStreamingCount = preFilteredCount;

  for (const rawEntry of rawPool) {
    const safeUrl = sanitizeExternalHttpUrl(rawEntry.url);
    if (!safeUrl) continue;

    const kind = classifyDownloadUrl(safeUrl, rawEntry);
    if (kind !== 'direct_file') {
      if (kind === 'streaming_only') filteredStreamingCount += 1;
      continue;
    }

    const track = classifyDownloadTrack(rawEntry);
    const dedupKey = `${track}::${safeUrl.toLowerCase()}`;
    if (seenByUrlAndTrack.has(dedupKey)) continue;
    seenByUrlAndTrack.add(dedupKey);

    let host = '';
    try {
      host = new URL(safeUrl).hostname.replace(/^www\./, '');
    } catch {
      host = '';
    }

    const serverName = cleanDisplayServerName(rawEntry, host);
    const label = String(rawEntry.label || serverName || 'Direct Download').trim();
    const quality = rawEntry.quality ? String(rawEntry.quality).trim() : undefined;
    const filename =
      (rawEntry.filename || rawEntry.fileName)
        ? String(rawEntry.filename || rawEntry.fileName).trim()
        : undefined;
    const sizeBytes =
      typeof rawEntry.sizeBytes === 'number' && Number.isFinite(rawEntry.sizeBytes) && rawEntry.sizeBytes > 0
        ? rawEntry.sizeBytes
        : undefined;
    const fileSizeText = formatFileSize(sizeBytes ?? rawEntry.fileSize ?? rawEntry.size);
    const lang = formatLanguageDisplay(rawEntry.lang || rawEntry.language);
    const fileInfo = buildFileInfoString(
      { ...rawEntry, url: safeUrl, quality },
      track,
      fileSizeText
    );

    accepted.push({
      id: `${track.toLowerCase()}-${accepted.length + 1}`,
      serverName,
      sourceApi: rawEntry.sourceApi ? String(rawEntry.sourceApi).trim() : undefined,
      label,
      url: safeUrl,
      host,
      kind: 'direct_file',
      track,
      filename,
      quality,
      sizeBytes,
      fileSizeText,
      contentType: rawEntry.contentType ? String(rawEntry.contentType).trim() : undefined,
      fileInfo,
      lang,
      isAttachment: Boolean(rawEntry.isAttachment),
      supportsCorsProgress: Boolean(rawEntry.supportsCorsProgress),
      directBrowserAllowed: Boolean(rawEntry.directBrowserAllowed),
      downloadMethod: rawEntry.downloadMethod || undefined,
      streamEndpointUrl: rawEntry.streamEndpointUrl ? String(rawEntry.streamEndpointUrl) : undefined,
      verifiedAt: typeof rawEntry.verifiedAt === 'number' ? rawEntry.verifiedAt : undefined,
      verified: Boolean(rawEntry.verified),
    });
  }

  const byTrack: Record<DownloadTrack, ClassifiedDownloadLink[]> = {
    SUB: [],
    HSUB: [],
    DUB: [],
  };

  for (const trackKey of ['SUB', 'HSUB', 'DUB'] as const) {
    const matching = accepted.filter((item) => item.track === trackKey);
    byTrack[trackKey] = matching.map((item, idx) => ({
      ...item,
      indexLabel: String(idx + 1).padStart(2, '0'),
    }));
  }

  const allLinks: ClassifiedDownloadLink[] = [
    ...byTrack.SUB,
    ...byTrack.HSUB,
    ...byTrack.DUB,
  ];

  const tracks: DownloadTrackSummary[] = (['SUB', 'HSUB', 'DUB'] as const).map((track) => ({
    track,
    available: byTrack[track].length > 0,
    count: byTrack[track].length,
    items: byTrack[track],
  }));

  return {
    allLinks,
    byTrack,
    tracks,
    filteredStreamingCount,
  };
}

export interface DownloadExecutionCallbacks {
  ep?: number;
  isMovie?: boolean;
  forceReverify?: boolean;
  verifyLink: (payload: {
    url: string;
    ep?: number;
    isMovie?: boolean;
    quality?: string;
  }) => Promise<any>;
  onStateChange?: (state: {
    phase: 'verifying' | 'downloading' | 'started' | 'completed' | 'error';
    percent?: number;
    loadedBytes?: number;
    totalBytes?: number;
    message?: string;
    filename?: string;
    sizeBytes?: number;
    quality?: string;
  }) => void;
  signal?: AbortSignal;
}

const MAX_SAFE_BLOB_BYTES = 45 * 1024 * 1024; // 45 MB limit for in-memory Blob downloads
const PREVERIFIED_FRESH_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

function looksLikeHtmlPayload(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  let text = '';
  const len = Math.min(bytes.length, 128);
  for (let i = 0; i < len; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  const clean = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return (
    clean.startsWith('<!doctype') ||
    clean.startsWith('<html') ||
    clean.startsWith('<head') ||
    clean.startsWith('<body') ||
    clean.startsWith('<script') ||
    clean.startsWith('<?xml') ||
    clean.startsWith('{')
  );
}

function triggerAnchorDownload(href: string, filename: string, isSameOrigin: boolean) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  if (!isSameOrigin) {
    anchor.rel = 'noopener noreferrer';
  }
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

async function pollStreamDownloadStatus(
  dlId: string,
  meta: { filename: string; sizeBytes?: number; quality?: string },
  callbacks: DownloadExecutionCallbacks
): Promise<boolean> {
  const { onStateChange, signal } = callbacks;
  const maxAttempts = 12;
  for (let i = 0; i < maxAttempts; i++) {
    if (signal?.aborted) return false;
    await new Promise((r) => setTimeout(r, i === 0 ? 350 : 450));
    if (signal?.aborted) return false;
    try {
      const res = await fetch(`/api/anivault/download-status?dlId=${encodeURIComponent(dlId)}`, {
        signal,
        cache: 'no-store',
      });
      if (!res.ok) continue;
      const json = await res.json().catch(() => null);
      const st = json?.status;
      if (!st) continue;
      if (st.state === 'error') {
        onStateChange?.({
          phase: 'error',
          filename: meta.filename,
          sizeBytes: meta.sizeBytes,
          quality: meta.quality,
          message: st.reason || 'Download failed while contacting media CDN.',
        });
        return false;
      }
      if (st.state === 'streaming' || st.state === 'completed') {
        onStateChange?.({
          phase: 'started',
          filename: st.filename || meta.filename,
          sizeBytes: st.sizeBytes || meta.sizeBytes,
          quality: meta.quality,
          message:
            'Download started on AnOvA. Check your browser download manager for live transfer progress.',
        });
        return true;
      }
    } catch {
      // Ignore transient poll errors while transfer starts
    }
  }
  return true;
}

/**
 * Initiates a genuine native download directly from the AnOvA Download Page without redirecting away or opening a blank page.
 * - Uses synchronous same-origin streaming download or direct attachment link when freshly verified (preserving iOS Safari user gesture).
 * - Never sends browsers directly to cross-origin URLs that reject Sec-Fetch-Site: cross-site (e.g. AnimeHeaven HTTP 400 blank page).
 * - Never buffers large video files (e.g. 117.5 MB) into browser Blob memory.
 */
export async function triggerAnovaDirectDownload(
  item: ClassifiedDownloadLink,
  callbacks: DownloadExecutionCallbacks
): Promise<boolean> {
  const { ep, isMovie, forceReverify, verifyLink, onStateChange, signal } = callbacks;

  const isFreshlyVerified =
    !forceReverify &&
    Boolean(item.verified) &&
    typeof item.verifiedAt === 'number' &&
    Date.now() - item.verifiedAt < PREVERIFIED_FRESH_WINDOW_MS;

  const baseFilename = item.filename || 'anova-episode.mp4';

  // Fast Path 1: Synchronous same-origin authorized streaming download (preserves iPhone Safari user gesture)
  if (isFreshlyVerified && item.downloadMethod === 'stream_endpoint' && item.streamEndpointUrl) {
    const dlId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const sep = item.streamEndpointUrl.includes('?') ? '&' : '?';
    const streamUrl = `${item.streamEndpointUrl}${sep}dlId=${encodeURIComponent(dlId)}&nav=1`;

    triggerAnchorDownload(streamUrl, baseFilename, true);
    onStateChange?.({
      phase: 'started',
      filename: baseFilename,
      sizeBytes: item.sizeBytes,
      quality: item.quality,
      message: 'Starting download on AnOvA...',
    });

    return pollStreamDownloadStatus(
      dlId,
      { filename: baseFilename, sizeBytes: item.sizeBytes, quality: item.quality },
      callbacks
    );
  }

  // Fast Path 2: Synchronous direct attachment link (only when server confirmed Sec-Fetch-Site: cross-site succeeds)
  if (
    isFreshlyVerified &&
    item.downloadMethod === 'direct_attachment' &&
    item.directBrowserAllowed &&
    item.isAttachment
  ) {
    triggerAnchorDownload(item.url, baseFilename, false);
    onStateChange?.({
      phase: 'started',
      filename: baseFilename,
      sizeBytes: item.sizeBytes,
      quality: item.quality,
      message:
        'Download started on AnOvA. Check your browser download manager for live transfer progress.',
    });
    return true;
  }

  // Verification Path (first-time unverified items, CORS small files, or retry after error/expiry)
  onStateChange?.({
    phase: 'verifying',
    message: 'Verifying download file and expiration status...',
  });

  const verifyRes = await verifyLink({
    url: item.url,
    ep,
    isMovie,
    quality: item.quality,
  });

  if (signal?.aborted) return false;

  const verifiedData = verifyRes?.data;
  if (!verifyRes?.success || !verifiedData?.ok) {
    onStateChange?.({
      phase: 'error',
      message:
        verifiedData?.reason ||
        verifyRes?.error ||
        'Download link is expired or unavailable.',
    });
    return false;
  }

  const targetUrl = String(verifiedData.finalUrl || verifiedData.url || item.url);
  const filename = verifiedData.filename || baseFilename;
  const sizeBytes = verifiedData.sizeBytes || item.sizeBytes;
  const quality = verifiedData.quality || item.quality;
  const isSafeBlobSize = typeof sizeBytes !== 'number' || sizeBytes <= MAX_SAFE_BLOB_BYTES;

  // Method 1: Same-origin authorized streaming download endpoint (for large files or hosts blocking Sec-Fetch-Site: cross-site)
  if (
    (verifiedData.downloadMethod === 'stream_endpoint' || !verifiedData.directBrowserAllowed) &&
    verifiedData.streamEndpointUrl
  ) {
    const dlId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const sep = String(verifiedData.streamEndpointUrl).includes('?') ? '&' : '?';
    const streamUrl = `${verifiedData.streamEndpointUrl}${sep}dlId=${encodeURIComponent(dlId)}&nav=1`;

    triggerAnchorDownload(streamUrl, filename, true);
    onStateChange?.({
      phase: 'started',
      filename,
      sizeBytes,
      quality,
      message: 'Starting download on AnOvA...',
    });

    return pollStreamDownloadStatus(dlId, { filename, sizeBytes, quality }, callbacks);
  }

  // Method 2: Fetch + Blob + ObjectURL ONLY when direct cross-site CORS is allowed AND file size is safe (<= 45 MB)
  if (verifiedData.directBrowserAllowed && verifiedData.supportsCorsProgress && isSafeBlobSize) {
    try {
      onStateChange?.({
        phase: 'downloading',
        percent: 0,
        loadedBytes: 0,
        totalBytes: sizeBytes,
        filename,
        sizeBytes,
        quality,
        message: 'Downloading file directly to your device...',
      });

      const response = await fetch(targetUrl, { signal });
      if (!response.ok) {
        throw new Error(`Media host returned HTTP ${response.status}.`);
      }

      const respCt = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (respCt && !respCt.startsWith('video/') && respCt !== 'application/octet-stream' && respCt !== 'binary/octet-stream') {
        throw new Error(`Expected video file, received ${respCt}.`);
      }

      const total = Number(response.headers.get('content-length')) || sizeBytes || 0;
      if (total > MAX_SAFE_BLOB_BYTES && verifiedData.isAttachment) {
        if (response.body) await response.body.cancel().catch(() => {});
        triggerAnchorDownload(targetUrl, filename, false);
        onStateChange?.({
          phase: 'started',
          filename,
          sizeBytes: total,
          quality,
          message: 'Download started on AnOvA. Check your browser download manager for live transfer progress.',
        });
        return true;
      }

      const reader = response.body?.getReader();

      if (!reader) {
        const blob = await response.blob();
        const headBuf = new Uint8Array(await blob.slice(0, 128).arrayBuffer());
        if (looksLikeHtmlPayload(headBuf)) {
          throw new Error('Upstream returned an HTML page instead of a video file.');
        }
        saveBlobInBrowser(blob, filename);
      } else {
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        let checkedFirstChunk = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            if (!checkedFirstChunk) {
              checkedFirstChunk = true;
              if (looksLikeHtmlPayload(value)) {
                await reader.cancel().catch(() => {});
                throw new Error('Upstream returned an HTML page instead of a video file.');
              }
            }
            chunks.push(value);
            loaded += value.byteLength;
            const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : undefined;
            onStateChange?.({
              phase: 'downloading',
              percent,
              loadedBytes: loaded,
              totalBytes: total || undefined,
              filename,
              sizeBytes: total || sizeBytes,
              quality,
              message:
                percent !== undefined
                  ? `Downloading ${percent}% (${formatFileSize(loaded) || ''}${total ? ` / ${formatFileSize(total)}` : ''})`
                  : `Downloading ${formatFileSize(loaded) || ''}...`,
            });
          }
        }
        const blob = new Blob(chunks as BlobPart[], {
          type: verifiedData.contentType || 'video/mp4',
        });
        saveBlobInBrowser(blob, filename);
      }

      onStateChange?.({
        phase: 'completed',
        percent: 100,
        filename,
        sizeBytes,
        quality,
        message: `Download completed: ${filename}`,
      });
      return true;
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') {
        onStateChange?.({
          phase: 'error',
          message: 'Download cancelled.',
        });
        return false;
      }
      if (!verifiedData.directBrowserAllowed || !verifiedData.isAttachment) {
        onStateChange?.({
          phase: 'error',
          message: err?.message || 'Browser blocked cross-origin file download.',
        });
        return false;
      }
    }
  }

  // Method 3: Direct browser attachment download (ONLY when cross-site probe confirmed Attachment + video/*)
  if (verifiedData.directBrowserAllowed && verifiedData.isAttachment) {
    triggerAnchorDownload(targetUrl, filename, false);
    onStateChange?.({
      phase: 'started',
      filename,
      sizeBytes,
      quality,
      message:
        'Download started on AnOvA. Check your browser download manager for live transfer progress.',
    });
    return true;
  }

  onStateChange?.({
    phase: 'error',
    message:
      verifiedData.crossSiteReason ||
      'Host does not expose direct attachment or CORS download headers for browser download.',
  });
  return false;
}

function saveBlobInBrowser(blob: Blob, filename: string) {
  const blobUrl = URL.createObjectURL(blob);
  triggerAnchorDownload(blobUrl, filename, true);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
}

export function parseEpisodeNumberFromId(
  episodeId?: string | null,
  queryEp?: string | number | null,
  isMovie?: boolean
): number {
  if (isMovie) return 1;

  if (queryEp !== undefined && queryEp !== null) {
    const qNum = Number(queryEp);
    if (Number.isFinite(qNum) && qNum >= 1) return Math.trunc(qNum);
  }

  const raw = String(episodeId || '').trim();
  if (!raw || /^movie$/i.test(raw)) return 1;

  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.trunc(parsed);
  }

  const epSuffixMatch = raw.match(/(?:^|[-_])ep(?:isode)?[-_]?(\d+)$/i);
  if (epSuffixMatch) {
    const n = Number(epSuffixMatch[1]);
    if (Number.isFinite(n) && n >= 1) return Math.trunc(n);
  }

  const trailingNumMatch = raw.match(/(\d+)$/);
  if (trailingNumMatch) {
    const n = Number(trailingNumMatch[1]);
    if (Number.isFinite(n) && n >= 1 && n < 5000) return Math.trunc(n);
  }

  return 1;
}

export function extractSeasonBadgeText(anime: any): string | null {
  if (!anime) return null;
  const fmt = String(anime.format || anime.type || '').toLowerCase();
  if (fmt.includes('movie')) return null;

  if (anime.seasonNumber && Number(anime.seasonNumber) > 1) {
    return `Season ${Number(anime.seasonNumber)}`;
  }

  const rawTitle = String(
    anime.englishTitle || anime.title || anime.romajiTitle || ''
  );
  const seasonMatch = rawTitle.match(
    /(?:\bSeason\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+Season\b|\bPart\s*(\d+)\b)/i
  );
  if (seasonMatch) {
    const num = seasonMatch[1] || seasonMatch[2] || seasonMatch[3];
    if (num) {
      return seasonMatch[3] ? `Part ${num}` : `Season ${num}`;
    }
  }

  const rawSeason = String(anime.season || '').trim();
  if (/^\d+$/.test(rawSeason) && Number(rawSeason) >= 1) {
    return `Season ${Number(rawSeason)}`;
  }

  return null;
}
