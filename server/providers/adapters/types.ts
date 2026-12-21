export type ApiProviderKey = 'anivault' | 'anivexa' | 'renime' | 'zanix' | 'movie_api';

export type ProviderHealthState = 'online' | 'degraded' | 'offline';

export interface ProviderErrorEvent {
  timestamp: number;
  endpoint: string;
  status?: number;
  message: string;
}

export interface ApiAdapterTelemetry {
  id: ApiProviderKey;
  name: string;
  category: 'anime' | 'movies_tv';
  baseUrl: string;
  docsUrl: string;
  configured: boolean;
  configSource?: 'default' | 'env' | 'admin_config' | 'unconfigured';
  pm2Process?: string;
  defaultPort?: number;
  enabled: boolean;
  healthy: boolean;
  healthState: ProviderHealthState;
  status: number;
  lastCheckedAt: number | null;
  lastSuccessAt: number | null;
  lastLatencyMs: number;
  avgLatencyMs: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  partialFallbackCount: number; // e.g., API 1 HTTP 206 dub->sub fallback count
  supportedProviders: string[];
  features: string[];
  recentErrors: ProviderErrorEvent[];
}

export interface AdapterHealthCheckResult {
  id: ApiProviderKey;
  ok: boolean;
  configured?: boolean;
  healthState?: ProviderHealthState;
  status: number;
  latencyMs: number;
  baseUrl: string;
  providers: string[];
  features?: string[];
  details?: any;
  error?: string;
}

export interface ParsedHlsAudioTrack {
  lang: string;
  name: string;
  groupId?: string;
  isDefault?: boolean;
  autoSelect?: boolean;
  uri?: string;
}

export function parseHlsAudioTracksFromM3u8(m3u8Text: string): ParsedHlsAudioTrack[] {
  if (!m3u8Text || typeof m3u8Text !== 'string' || !m3u8Text.includes('#EXTM3U')) {
    return [];
  }
  const tracks: ParsedHlsAudioTrack[] = [];
  const seen = new Set<string>();
  const lines = m3u8Text.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO/i.test(line)) continue;
    const langMatch = line.match(/LANGUAGE="([^"]+)"/i);
    const nameMatch = line.match(/NAME="([^"]+)"/i);
    const groupMatch = line.match(/GROUP-ID="([^"]+)"/i);
    const uriMatch = line.match(/URI="([^"]+)"/i);
    const isDefault = /DEFAULT=YES/i.test(line);
    const autoSelect = /AUTOSELECT=YES/i.test(line);
    const lang = (langMatch?.[1] || '').trim().toLowerCase();
    const name = (nameMatch?.[1] || lang || 'Audio').trim();
    const key = `${lang}:${name.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      tracks.push({
        lang,
        name,
        groupId: groupMatch?.[1],
        isDefault,
        autoSelect,
        uri: uriMatch?.[1],
      });
    }
  }
  return tracks;
}
