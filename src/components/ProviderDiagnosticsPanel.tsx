import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Film,
  Layers,
  Link2,
  Power,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  Tv,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../lib/utils';
import { getFirebaseIdToken } from '../lib/authSession';

type ProviderId = 'anivault' | 'anivexa' | 'renime' | 'zanix' | 'movie_api';
type HealthState = 'online' | 'degraded' | 'offline';

interface AdapterTelemetry {
  id: ProviderId;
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
  healthState: HealthState;
  status: number;
  lastCheckedAt: number | null;
  lastSuccessAt: number | null;
  lastLatencyMs: number;
  avgLatencyMs: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  partialFallbackCount: number;
  supportedProviders: string[];
  features: string[];
  recentErrors: Array<{ timestamp: number; endpoint: string; message: string; status?: number }>;
}

interface DiagnosticsPayload {
  generatedAt: number;
  adapters: AdapterTelemetry[];
  canonicalMappings: {
    totalMappings: number;
    ambiguousCount: number;
    reviewQueue: Array<{
      key: string;
      title: string;
      reason: string;
      provider: string;
      createdAt: number;
      candidates?: Array<{ id?: string; title?: string; score?: number }>;
    }>;
    sampleMappings: Array<{
      canonicalKey: string;
      title: string;
      format?: string;
      season?: number | null;
      providers?: Record<string, string>;
    }>;
  };
  cache: {
    memoryKeys: number;
    redisReady: boolean;
  };
  controls: {
    anivaultEnabled: boolean;
    anivexaEnabled: boolean;
    renimeEnabled: boolean;
    zanixEnabled: boolean;
    movieApiEnabled: boolean;
  };
}

export function ProviderDiagnosticsPanel({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [data, setData] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [zanixUrlInput, setZanixUrlInput] = useState('');
  const [movieUrlInput, setMovieUrlInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/providers/diagnostics${forceRefresh ? '?refresh=1' : ''}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.data) {
        throw new Error(json?.error || `HTTP ${res.status} loading diagnostics`);
      }
      const payload = json.data as DiagnosticsPayload;
      setData(payload);

      const zanixAdapter = payload.adapters.find((a) => a.id === 'zanix');
      const movieAdapter = payload.adapters.find((a) => a.id === 'movie_api');
      if (zanixAdapter && !zanixUrlInput && zanixAdapter.baseUrl) {
        setZanixUrlInput(zanixAdapter.baseUrl);
      }
      if (movieAdapter && !movieUrlInput && movieAdapter.baseUrl) {
        setMovieUrlInput(movieAdapter.baseUrl);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to fetch 5-API provider diagnostics.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [zanixUrlInput, movieUrlInput]);

  useEffect(() => {
    loadDiagnostics(false);
  }, []);

  const handleToggleProvider = async (adapterId: ProviderId, nextEnabled: boolean) => {
    if (!isSuperAdmin) {
      toast.error('Super Admin authentication is required to toggle upstream API adapters.');
      return;
    }
    setTogglingId(adapterId);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error('Firebase session token unavailable. Please re-sign in.');
      }
      const res = await fetch('/api/providers/toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ id: adapterId, enabled: nextEnabled }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `HTTP ${res.status} updating provider state`);
      }
      toast.success(`${adapterId.toUpperCase()} ${nextEnabled ? 'enabled' : 'disabled'}`);
      await loadDiagnostics(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to toggle provider state');
    } finally {
      setTogglingId(null);
    }
  };

  const handleSaveProviderUrls = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      toast.error('Super Admin authentication is required to save upstream API URLs.');
      return;
    }
    setSavingConfig(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error('Firebase session token unavailable. Please re-sign in.');
      }
      const res = await fetch('/api/providers/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          zanixApiUrl: zanixUrlInput.trim(),
          movieApiUrl: movieUrlInput.trim(),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `HTTP ${res.status} saving provider endpoints`);
      }
      if (json.diagnostics) {
        setData(json.diagnostics);
      } else {
        await loadDiagnostics(true);
      }
      toast.success('Provider endpoints saved and live health checks completed.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save provider endpoints');
    } finally {
      setSavingConfig(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="bg-[#0a0d14]/80 border border-white/10 rounded-2xl p-8 flex items-center justify-center gap-3 text-xs text-gray-300">
        <RefreshCw size={16} className="animate-spin text-primary" />
        <span>Loading 5-API provider telemetry &amp; live health diagnostics...</span>
      </div>
    );
  }

  const adapters = data?.adapters || [];
  const mappings = data?.canonicalMappings;
  const cacheStats = data?.cache;
  const onlineCount = adapters.filter((a) => a.healthState === 'online').length;
  const degradedCount = adapters.filter((a) => a.healthState === 'degraded').length;
  const offlineCount = adapters.filter((a) => a.healthState === 'offline').length;

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-[#0a0d14]/80 border border-white/10 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-white font-black text-base tracking-wide">
            <Server size={18} className="text-primary" />
            <span>AnOvA 5-API Provider Monitoring &amp; Canonical Integrity</span>
          </div>
          <p className="text-xs text-gray-400">
            Live upstream health checks (not proxy-only) across AniVault, Anivexa, ReNime, Zanix Anime API, and AnOvA Movie &amp; TV API.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-bold">
            <span className="text-emerald-400">{onlineCount} Online</span>
            <span className="text-gray-600">•</span>
            <span className="text-amber-400">{degradedCount} Degraded</span>
            <span className="text-gray-600">•</span>
            <span className="text-red-400">{offlineCount} Offline</span>
          </div>

          {cacheStats && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-bold text-gray-300">
              <Database size={13} className="text-cyan-400" />
              <span>Cache: {cacheStats.memoryKeys} keys</span>
              <span className={cn('px-1.5 py-0.5 rounded text-[10px]', cacheStats.redisReady ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-gray-400')}>
                {cacheStats.redisReady ? 'Redis' : 'Memory'}
              </span>
            </div>
          )}

          <button
            onClick={() => loadDiagnostics(true)}
            disabled={refreshing}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-black font-black text-xs hover:opacity-90 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn(refreshing && 'animate-spin')} />
            <span>{refreshing ? 'Probing 5 APIs...' : 'Run Live Health Check'}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 flex items-center gap-3 text-xs text-red-300">
          <ShieldAlert size={16} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Five API Adapter Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
        {adapters.map((adapter) => {
          const successRate =
            adapter.totalRequests > 0
              ? Math.round((adapter.successfulRequests / adapter.totalRequests) * 100)
              : null;

          const stateBadge = !adapter.enabled
            ? { label: 'Disabled', cls: 'bg-gray-500/20 text-gray-300', icon: <Power size={11} /> }
            : adapter.healthState === 'online'
            ? { label: 'Online', cls: 'bg-emerald-500/15 text-emerald-400', icon: <CheckCircle2 size={11} /> }
            : adapter.healthState === 'degraded'
            ? { label: 'Degraded', cls: 'bg-amber-500/15 text-amber-300', icon: <AlertTriangle size={11} /> }
            : { label: 'Offline', cls: 'bg-red-500/15 text-red-400', icon: <WifiOff size={11} /> };

          return (
            <div
              key={adapter.id}
              data-testid={`provider-card-${adapter.id}`}
              className={cn(
                'bg-[#0a0d14]/80 border rounded-2xl p-5 flex flex-col justify-between gap-4 transition-colors',
                !adapter.enabled
                  ? 'border-white/10 opacity-75'
                  : adapter.healthState === 'online'
                  ? 'border-emerald-500/25'
                  : adapter.healthState === 'degraded'
                  ? 'border-amber-500/30'
                  : 'border-red-500/30'
              )}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {adapter.category === 'movies_tv' ? (
                        <Film size={13} className="text-sky-400 shrink-0" />
                      ) : (
                        <Tv size={13} className="text-primary shrink-0" />
                      )}
                      <h3 className="text-sm font-black text-white truncate">{adapter.name}</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-gray-400">
                      <span className="truncate max-w-[210px] font-mono">
                        {adapter.baseUrl || (adapter.pm2Process ? `${adapter.pm2Process} (:${adapter.defaultPort}) — Not configured` : 'Unconfigured')}
                      </span>
                      {adapter.docsUrl && adapter.configured && (
                        <a
                          href={adapter.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-0.5"
                          title="Open API Endpoint"
                        >
                          Inspect <ExternalLink size={10} />
                        </a>
                      )}
                    </div>
                  </div>

                  <span
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider shrink-0',
                      stateBadge.cls
                    )}
                  >
                    {stateBadge.icon} {stateBadge.label}
                  </span>
                </div>

                {/* Metrics Grid */}
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="bg-white/5 rounded-xl p-2.5">
                    <div className="text-[10px] text-gray-400 uppercase font-bold">Response Time</div>
                    <div className="text-white font-black mt-0.5">
                      {adapter.lastLatencyMs}ms <span className="text-gray-400 font-normal">/ avg {adapter.avgLatencyMs}ms</span>
                    </div>
                  </div>
                  <div className="bg-white/5 rounded-xl p-2.5">
                    <div className="text-[10px] text-gray-400 uppercase font-bold flex items-center gap-1">
                      <Clock size={10} /> Last Success
                    </div>
                    <div className="text-white font-black mt-0.5 truncate">
                      {adapter.lastSuccessAt
                        ? new Date(adapter.lastSuccessAt).toLocaleTimeString()
                        : 'Never'}
                    </div>
                  </div>
                  <div className="bg-white/5 rounded-xl p-2.5">
                    <div className="text-[10px] text-gray-400 uppercase font-bold">Requests (OK / Fail)</div>
                    <div className="text-white font-black mt-0.5">
                      {adapter.successfulRequests} <span className="text-gray-400">/ {adapter.failedRequests}</span>
                      {successRate !== null && <span className="ml-1 text-[10px] text-cyan-400">({successRate}%)</span>}
                    </div>
                  </div>
                  <div className="bg-white/5 rounded-xl p-2.5">
                    <div className="text-[10px] text-gray-400 uppercase font-bold">HTTP Status</div>
                    <div className="text-white font-black mt-0.5">
                      {adapter.configured ? (adapter.status || 'No Resp') : 'Unset'}
                    </div>
                  </div>
                </div>

                {/* Available Features */}
                <div>
                  <div className="text-[10px] text-gray-400 uppercase font-bold mb-1.5">
                    Available Features ({adapter.features?.length || 0})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(adapter.features || []).map((feat) => (
                      <span
                        key={feat}
                        className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/20 text-[10px] font-semibold text-cyan-200"
                      >
                        {feat}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Supported Upstream Resolvers / Sources */}
                {adapter.supportedProviders.length > 0 && (
                  <div>
                    <div className="text-[10px] text-gray-400 uppercase font-bold mb-1.5">
                      Upstream Servers / Resolvers ({adapter.supportedProviders.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {adapter.supportedProviders.slice(0, 10).map((p) => (
                        <span
                          key={p}
                          className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] font-semibold text-gray-300"
                        >
                          {p}
                        </span>
                      ))}
                      {adapter.supportedProviders.length > 10 && (
                        <span className="px-2 py-0.5 rounded bg-white/5 text-[10px] text-gray-400">
                          +{adapter.supportedProviders.length - 10} more
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Recent Errors */}
                {adapter.recentErrors.length > 0 && (
                  <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-2.5 space-y-1">
                    <div className="text-[10px] font-black text-red-400 uppercase flex items-center gap-1">
                      <AlertTriangle size={11} /> Recent Errors ({adapter.recentErrors.length})
                    </div>
                    {adapter.recentErrors.slice(0, 2).map((err, idx) => (
                      <div key={idx} className="text-[11px] text-red-200/90 truncate" title={err.message}>
                        {err.status ? `[${err.status}] ` : ''}{err.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
                <span className="text-[10px] text-gray-500">
                  {adapter.lastCheckedAt
                    ? `Checked ${new Date(adapter.lastCheckedAt).toLocaleTimeString()}`
                    : 'Not probed yet'}
                </span>
                <button
                  onClick={() => handleToggleProvider(adapter.id, !adapter.enabled)}
                  disabled={!isSuperAdmin || togglingId === adapter.id}
                  title={isSuperAdmin ? 'Toggle adapter routing' : 'Super Admin required'}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                    adapter.enabled
                      ? 'bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30'
                      : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                  )}
                >
                  {togglingId === adapter.id ? 'Updating...' : adapter.enabled ? 'Disable Adapter' : 'Enable Adapter'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* VPS2 HTTPS Reverse-Proxy Endpoint Configuration (API 4 Zanix & API 5 Movie API) */}
      <form
        onSubmit={handleSaveProviderUrls}
        className="bg-[#0a0d14]/80 border border-white/10 rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-black text-white">
              <Link2 size={15} className="text-primary" />
              <span>VPS2 Server-to-Server Connection Settings (API 4 Zanix &amp; API 5 Movie API)</span>
            </div>
            <p className="text-xs text-gray-400 mt-1">
              Provide the HTTPS reverse-proxy base URLs for VPS2 services (<span className="font-mono text-gray-300">anova-zanix-api :5060</span> and <span className="font-mono text-gray-300">novaverse-movie-api :4300</span>). Saved server-side only; never exposed to browser clients.
            </p>
          </div>
          <button
            type="submit"
            disabled={!isSuperAdmin || savingConfig}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-black font-black text-xs hover:opacity-90 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Save size={14} />
            <span>{savingConfig ? 'Saving & Testing...' : 'Save & Probe VPS2 APIs'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-gray-300 block">
              API 4 — Zanix Anime API Base URL (PM2: anova-zanix-api, Port 5060)
            </label>
            <input
              type="url"
              value={zanixUrlInput}
              onChange={(e) => setZanixUrlInput(e.target.value)}
              placeholder="https://api4.anova.cc.cd"
              disabled={!isSuperAdmin}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/10 text-xs text-white font-mono placeholder:text-gray-600 focus:outline-none focus:border-primary/60 disabled:opacity-50"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-gray-300 block">
              API 5 — AnOvA Movie API Base URL (PM2: novaverse-movie-api, Port 4300)
            </label>
            <input
              type="url"
              value={movieUrlInput}
              onChange={(e) => setMovieUrlInput(e.target.value)}
              placeholder="https://movies.anova.cc.cd"
              disabled={!isSuperAdmin}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/10 text-xs text-white font-mono placeholder:text-gray-600 focus:outline-none focus:border-primary/60 disabled:opacity-50"
            />
          </div>
        </div>
      </form>

      {/* Canonical Mapping Integrity & Ambiguous Match Review Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-[#0a0d14]/80 border border-white/10 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-black text-white">
              <Layers size={16} className="text-cyan-400" />
              <span>Canonical ID Store</span>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 text-cyan-300 text-[11px] font-black">
              {mappings?.totalMappings ?? 0} tracked entries
            </span>
          </div>

          {mappings && mappings.sampleMappings.length > 0 ? (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {mappings.sampleMappings.map((item) => (
                <div
                  key={item.canonicalKey}
                  className="bg-white/5 border border-white/5 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-white truncate">{item.title}</div>
                    <div className="text-[10px] text-gray-400 truncate">
                      Key: {item.canonicalKey}
                      {item.format ? ` • ${item.format}` : ''}
                      {item.season ? ` • S${item.season}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {Object.keys(item.providers || {}).map((prov) => (
                      <span key={prov} className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-bold">
                        {prov}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-gray-500 py-6 text-center">
              Canonical identities populate automatically as anime pages and streams are resolved.
            </div>
          )}
        </div>

        <div className="bg-[#0a0d14]/80 border border-white/10 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-black text-white">
              <Activity size={16} className="text-amber-400" />
              <span>Ambiguous Match Review Queue</span>
            </div>
            <span
              className={cn(
                'px-2.5 py-1 rounded-lg text-[11px] font-black',
                (mappings?.ambiguousCount ?? 0) > 0
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-300'
              )}
            >
              {mappings?.ambiguousCount ?? 0} flagged
            </span>
          </div>

          {mappings && mappings.reviewQueue.length > 0 ? (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {mappings.reviewQueue.map((item) => (
                <div
                  key={item.key}
                  className="bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-amber-200 truncate">{item.title}</span>
                    <span className="text-[10px] text-amber-400 font-black uppercase">{item.provider}</span>
                  </div>
                  <div className="text-[11px] text-amber-100/80">{item.reason}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-gray-500 py-6 text-center">
              No ambiguous cross-provider mismatches currently flagged.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
