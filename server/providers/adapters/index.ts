import { getCanonicalDiagnosticsSummary } from '../../core/canonicalIdentity.ts';
import { getCacheStats } from '../../cache.ts';
import { checkAniVaultAdapterHealth } from './anivaultAdapter.ts';
import { checkAnivexaAdapterHealth } from './anivexaAdapter.ts';
import { checkRenimeAdapterHealth } from './renimeAdapter.ts';
import { checkZanixAdapterHealth, resolveZanixUrl } from './zanixAdapter.ts';
import { checkMovieApiAdapterHealth, resolveMovieApiUrl } from './movieApiAdapter.ts';
import {
  getAllAdapterTelemetrySnapshots,
  isAdapterEnabled,
  setAdapterEnabled,
} from './telemetry.ts';
import type { ApiProviderKey } from './types.ts';

export * from './types.ts';
export * from './telemetry.ts';
export * from './anivaultAdapter.ts';
export * from './anivexaAdapter.ts';
export * from './renimeAdapter.ts';
export * from './zanixAdapter.ts';
export * from './movieApiAdapter.ts';
export * from '../providerConfigStore.ts';

export async function refreshAllAdapterHealth() {
  // Ensure dynamic config URLs are synced into telemetry before probing
  resolveZanixUrl();
  resolveMovieApiUrl();

  const [anivault, anivexa, renime, zanix, movie_api] = await Promise.all([
    checkAniVaultAdapterHealth().catch((e) => ({
      id: 'anivault' as const,
      ok: false,
      configured: true,
      healthState: 'offline' as const,
      status: 0,
      latencyMs: 0,
      baseUrl: 'https://api.anova.cc.cd',
      providers: [],
      error: e?.message || 'Health check failed',
    })),
    checkAnivexaAdapterHealth().catch((e) => ({
      id: 'anivexa' as const,
      ok: false,
      configured: true,
      healthState: 'offline' as const,
      status: 0,
      latencyMs: 0,
      baseUrl: 'https://api2.anova.cc.cd',
      providers: [],
      error: e?.message || 'Health check failed',
    })),
    checkRenimeAdapterHealth().catch((e) => ({
      id: 'renime' as const,
      ok: false,
      configured: true,
      healthState: 'offline' as const,
      status: 0,
      latencyMs: 0,
      baseUrl: 'https://api3.anova.cc.cd',
      providers: [],
      error: e?.message || 'Health check failed',
    })),
    checkZanixAdapterHealth().catch((e) => ({
      id: 'zanix' as const,
      ok: false,
      configured: resolveZanixUrl().configured,
      healthState: 'offline' as const,
      status: 0,
      latencyMs: 0,
      baseUrl: resolveZanixUrl().url,
      providers: ['r-cloud', 't-cloud'],
      error: e?.message || 'Zanix health check failed',
    })),
    checkMovieApiAdapterHealth().catch((e) => ({
      id: 'movie_api' as const,
      ok: false,
      configured: resolveMovieApiUrl().configured,
      healthState: 'offline' as const,
      status: 0,
      latencyMs: 0,
      baseUrl: resolveMovieApiUrl().url,
      providers: ['novaverse-movie-api'],
      error: e?.message || 'Movie API health check failed',
    })),
  ]);
  return { anivault, anivexa, renime, zanix, movie_api };
}

export async function getAdaptersDiagnosticsSummary(forceRefreshHealth: boolean = false) {
  resolveZanixUrl();
  resolveMovieApiUrl();

  let liveHealth: Awaited<ReturnType<typeof refreshAllAdapterHealth>> | null = null;
  const snapshots = getAllAdapterTelemetrySnapshots();
  const neverChecked = snapshots.some((s) => s.configured && s.lastCheckedAt === null);

  if (forceRefreshHealth || neverChecked) {
    liveHealth = await refreshAllAdapterHealth();
  }

  return {
    generatedAt: Date.now(),
    adapters: getAllAdapterTelemetrySnapshots(),
    liveHealth,
    canonicalMappings: getCanonicalDiagnosticsSummary(),
    cache: getCacheStats(),
    controls: {
      anivaultEnabled: isAdapterEnabled('anivault'),
      anivexaEnabled: isAdapterEnabled('anivexa'),
      renimeEnabled: isAdapterEnabled('renime'),
      zanixEnabled: isAdapterEnabled('zanix'),
      movieApiEnabled: isAdapterEnabled('movie_api'),
    },
  };
}

export function toggleAdapterState(id: ApiProviderKey, enabled: boolean) {
  setAdapterEnabled(id, enabled);
  return { id, enabled: isAdapterEnabled(id) };
}
