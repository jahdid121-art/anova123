import type { ApiAdapterTelemetry, ApiProviderKey, ProviderHealthState } from './types.ts';

const enabledState: Record<ApiProviderKey, boolean> = {
  anivault: true,
  anivexa: true,
  renime: true,
  zanix: true,
  movie_api: true,
};

const telemetryStore: Record<ApiProviderKey, ApiAdapterTelemetry> = {
  anivault: {
    id: 'anivault',
    name: 'API 1 — AniVault (Primary)',
    category: 'anime',
    baseUrl: 'https://api.anova.cc.cd',
    docsUrl: 'https://api.anova.cc.cd/docs.html',
    configured: true,
    configSource: 'default',
    enabled: true,
    healthy: true,
    healthState: 'online',
    status: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    partialFallbackCount: 0,
    supportedProviders: ['megaplay', 'anikoto', 'desidub', 'zokoanime'],
    features: ['Catalogue', 'Search', 'Details', 'Episodes', 'SUB/DUB Servers', 'HLS Proxy', 'Downloads'],
    recentErrors: [],
  },
  anivexa: {
    id: 'anivexa',
    name: 'API 2 — Anivexa (Multi-Provider Stream)',
    category: 'anime',
    baseUrl: 'https://api2.anova.cc.cd',
    docsUrl: 'https://api2.anova.cc.cd/docs.html',
    configured: true,
    configSource: 'default',
    enabled: true,
    healthy: true,
    healthState: 'online',
    status: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    partialFallbackCount: 0,
    supportedProviders: [
      'reanime',
      'animesalt',
      'kaa',
      'mmani',
      'animedunya',
      'animegg',
      'anihq',
      'anikoto',
      'animenosub',
      'anizone',
      'aniwaves',
      'pahenime',
      'animeonsen',
      'anipm',
      'animeheaven',
    ],
    features: ['AniList Mapping', 'Episodes', '15 Upstream Providers', 'SUB/DUB', 'Multi-Audio HLS'],
    recentErrors: [],
  },
  renime: {
    id: 'renime',
    name: 'API 3 — ReNime (Multi-Audio & Regional)',
    category: 'anime',
    baseUrl: 'https://api3.anova.cc.cd',
    docsUrl: 'https://api3.anova.cc.cd/docs.html',
    configured: true,
    configSource: 'default',
    enabled: true,
    healthy: true,
    healthState: 'online',
    status: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    partialFallbackCount: 0,
    supportedProviders: ['animesalt', 'watchanimeworld', 'tooniboy'],
    features: ['Search', 'Info', 'Episodes', 'Hindi/Regional Dubs', 'Multi-Audio HLS'],
    recentErrors: [],
  },
  zanix: {
    id: 'zanix',
    name: 'API 4 — Zanix Anime API',
    category: 'anime',
    baseUrl: '',
    docsUrl: '',
    configured: false,
    configSource: 'unconfigured',
    pm2Process: 'anova-zanix-api',
    defaultPort: 5060,
    enabled: true,
    healthy: false,
    healthState: 'offline',
    status: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    partialFallbackCount: 0,
    supportedProviders: ['r-cloud', 't-cloud'],
    features: [
      'Search',
      'Details',
      'Episodes',
      'Per-Episode Servers',
      'SUB/DUB',
      'R-Cloud Resolver',
      'T-Cloud Resolver',
      'CF-Iframe Guard',
    ],
    recentErrors: [],
  },
  movie_api: {
    id: 'movie_api',
    name: 'API 5 — AnOvA Movie & TV API',
    category: 'movies_tv',
    baseUrl: '',
    docsUrl: '',
    configured: false,
    configSource: 'unconfigured',
    pm2Process: 'novaverse-movie-api',
    defaultPort: 4300,
    enabled: true,
    healthy: false,
    healthState: 'offline',
    status: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: 0,
    avgLatencyMs: 0,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    partialFallbackCount: 0,
    supportedProviders: ['novaverse-movie-api'],
    features: ['Movies', 'TV Series', 'Seasons & Episodes', 'Search', 'Details', 'HLS/MP4 Streams'],
    recentErrors: [],
  },
};

function computeHealthState(entry: ApiAdapterTelemetry): ProviderHealthState {
  if (!entry.configured || !entry.enabled) return 'offline';
  if (!entry.healthy) {
    // Reachable with HTTP 4xx/5xx or partial degradation vs totally unreachable (status 0)
    if (entry.status >= 400 && entry.status < 500) return 'degraded';
    return 'offline';
  }
  if (entry.lastLatencyMs > 4000 || entry.avgLatencyMs > 4000) {
    return 'degraded';
  }
  return 'online';
}

export function isAdapterEnabled(id: ApiProviderKey): boolean {
  return enabledState[id] !== false;
}

export function setAdapterEnabled(id: ApiProviderKey, enabled: boolean): void {
  enabledState[id] = Boolean(enabled);
  telemetryStore[id].enabled = enabledState[id];
  telemetryStore[id].healthState = computeHealthState(telemetryStore[id]);
}

export function updateAdapterBaseUrl(
  id: ApiProviderKey,
  baseUrl: string,
  meta?: { configured?: boolean; configSource?: ApiAdapterTelemetry['configSource']; docsUrl?: string }
): void {
  telemetryStore[id].baseUrl = baseUrl;
  if (meta?.docsUrl !== undefined) {
    telemetryStore[id].docsUrl = meta.docsUrl;
  } else if (baseUrl && !telemetryStore[id].docsUrl) {
    telemetryStore[id].docsUrl = `${baseUrl}/health`;
  }
  if (meta?.configured !== undefined) {
    telemetryStore[id].configured = meta.configured;
  } else {
    telemetryStore[id].configured = Boolean(baseUrl);
  }
  if (meta?.configSource) {
    telemetryStore[id].configSource = meta.configSource;
  }
  if (!telemetryStore[id].configured) {
    telemetryStore[id].healthy = false;
    telemetryStore[id].status = 0;
  }
  telemetryStore[id].healthState = computeHealthState(telemetryStore[id]);
}

export function recordAdapterSuccess(
  id: ApiProviderKey,
  opts: {
    latencyMs: number;
    status?: number;
    providers?: string[];
    features?: string[];
    partialFallback?: boolean;
    degraded?: boolean;
  }
): void {
  const entry = telemetryStore[id];
  entry.configured = true;
  entry.totalRequests += 1;
  entry.successfulRequests += 1;
  entry.healthy = true;
  entry.status = opts.status || 200;
  entry.lastCheckedAt = Date.now();
  entry.lastSuccessAt = entry.lastCheckedAt;
  entry.lastLatencyMs = Math.max(0, Math.round(opts.latencyMs));
  entry.avgLatencyMs = entry.avgLatencyMs
    ? Math.round(entry.avgLatencyMs * 0.7 + entry.lastLatencyMs * 0.3)
    : entry.lastLatencyMs;
  if (opts.partialFallback) {
    entry.partialFallbackCount += 1;
  }
  if (Array.isArray(opts.providers) && opts.providers.length > 0) {
    entry.supportedProviders = Array.from(new Set(opts.providers.map((p) => String(p).toLowerCase())));
  }
  if (Array.isArray(opts.features) && opts.features.length > 0) {
    entry.features = Array.from(new Set(opts.features.map((f) => String(f))));
  }
  entry.healthState = opts.degraded ? 'degraded' : computeHealthState(entry);
}

export function recordAdapterFailure(
  id: ApiProviderKey,
  opts: {
    latencyMs: number;
    status?: number;
    endpoint: string;
    message: string;
    markUnhealthy?: boolean;
    degraded?: boolean;
  }
): void {
  const entry = telemetryStore[id];
  entry.totalRequests += 1;
  entry.failedRequests += 1;
  entry.lastCheckedAt = Date.now();
  entry.lastLatencyMs = Math.max(0, Math.round(opts.latencyMs));
  if (opts.status !== undefined) entry.status = opts.status;
  if (opts.markUnhealthy) {
    entry.healthy = false;
  }
  entry.recentErrors.unshift({
    timestamp: Date.now(),
    endpoint: opts.endpoint,
    status: opts.status,
    message: String(opts.message || 'Unknown error').slice(0, 220),
  });
  if (entry.recentErrors.length > 20) {
    entry.recentErrors.length = 20;
  }
  entry.healthState = opts.degraded ? 'degraded' : computeHealthState(entry);
}

export function getAdapterTelemetrySnapshot(id: ApiProviderKey): ApiAdapterTelemetry {
  const entry = telemetryStore[id];
  return {
    ...entry,
    enabled: enabledState[id],
    healthState: computeHealthState(entry),
    recentErrors: [...entry.recentErrors],
    supportedProviders: [...entry.supportedProviders],
    features: [...entry.features],
  };
}

export function getAllAdapterTelemetrySnapshots(): ApiAdapterTelemetry[] {
  return [
    getAdapterTelemetrySnapshot('anivault'),
    getAdapterTelemetrySnapshot('anivexa'),
    getAdapterTelemetrySnapshot('renime'),
    getAdapterTelemetrySnapshot('zanix'),
    getAdapterTelemetrySnapshot('movie_api'),
  ];
}
