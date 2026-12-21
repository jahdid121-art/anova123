import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Power,
  RefreshCw,
  Save,
  ShieldCheck,
  Tv,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchCartoonAdminConfig,
  runCartoonAdminHealthCheck,
  saveCartoonAdminConfig,
} from '../api';
import type { CartoonAdminConfigPayload, CartoonProviderId } from '../types';

export function AdminCartoonSettings({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<CartoonAdminConfigPayload | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [activeProvider, setActiveProvider] = useState<CartoonProviderId>('expert_chainsaw');
  const [workerApiUrl, setWorkerApiUrl] = useState('');
  const [kartoonsBaseUrl, setKartoonsBaseUrl] = useState('');
  const [bingeApiEnabled, setBingeApiEnabled] = useState(false);
  const [healthResult, setHealthResult] = useState<{
    provider: CartoonProviderId;
    ok: boolean;
    status: number;
    latencyMs: number;
    message: string;
  } | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchCartoonAdminConfig();
    if (!res.success || !res.data) {
      setError(
        res.error ||
          'Super Admin authentication is required to manage Cartoon provider settings.'
      );
      setPayload(null);
    } else {
      setPayload(res.data);
      setEnabled(res.data.config.enabled);
      setActiveProvider(res.data.config.activeProvider);
      setWorkerApiUrl(res.data.config.workerApiUrl || '');
      setKartoonsBaseUrl(res.data.config.kartoonsBaseUrl || '');
      setBingeApiEnabled(Boolean(res.data.config.bingeApiEnabled));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      toast.error('Server-verified Super Admin session is required to modify Cartoon settings.');
      return;
    }
    setSaving(true);
    const res = await saveCartoonAdminConfig({
      enabled,
      activeProvider,
      workerApiUrl: workerApiUrl.trim(),
      kartoonsBaseUrl: kartoonsBaseUrl.trim(),
      bingeApiEnabled,
    });
    setSaving(false);

    if (!res.success || !res.data) {
      toast.error(res.error || 'Failed to update Cartoon provider configuration.');
      return;
    }

    setPayload(res.data);
    setEnabled(res.data.config.enabled);
    setActiveProvider(res.data.config.activeProvider);
    setWorkerApiUrl(res.data.config.workerApiUrl || '');
    setKartoonsBaseUrl(res.data.config.kartoonsBaseUrl || '');
    setBingeApiEnabled(Boolean(res.data.config.bingeApiEnabled));
    toast.success('Cartoon provider settings saved.');
  };

  const handleHealthCheck = async () => {
    setCheckingHealth(true);
    setHealthResult(null);
    const res = await runCartoonAdminHealthCheck();
    setCheckingHealth(false);
    if (!res.success || !res.data) {
      toast.error(res.error || 'Cartoon health check failed.');
      return;
    }
    setHealthResult(res.data);
  };

  return (
    <div className="space-y-6 text-gray-200">
      <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#0a0d14]/70 p-6 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-black uppercase tracking-wider text-white">
            <Tv className="text-primary" size={22} />
            <span>Isolated Cartoon Provider Settings</span>
          </h2>
          <p className="mt-1 text-xs text-gray-400">
            Strictly isolated from Anime APIs (AniVault, Anivexa, ReNime) and the Movie Scraper.
            Defaults to OFF until configured and validated.
          </p>
        </div>

        <button
          type="button"
          onClick={loadConfig}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-bold text-gray-200 hover:bg-white/10 cursor-pointer"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-3 rounded-2xl border border-white/10 bg-[#0a0d14]/50 p-10 text-sm text-gray-400">
          <Loader2 size={20} className="animate-spin text-primary" />
          <span>Loading Cartoon provider status...</span>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 text-sm text-amber-200">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle size={16} />
            <span>Super Admin Verification Required</span>
          </div>
          <p className="mt-1.5 text-xs text-amber-100/90">{error}</p>
        </div>
      ) : (
        <>
          <form
            onSubmit={handleSave}
            className="space-y-6 rounded-2xl border border-white/10 bg-[#0a0d14]/60 p-6"
          >
            {/* Master ON/OFF Toggle */}
            <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-black/30 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  <Power size={16} className={enabled ? 'text-emerald-400' : 'text-amber-400'} />
                  <span>Cartoon Provider Status</span>
                </div>
                <p className="mt-1 text-xs text-gray-400">
                  Keep OFF until upstream endpoints are verified. Turning OFF does not affect Anime
                  or Movie Scraper sections.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEnabled((prev) => !prev)}
                className={`rounded-xl px-4 py-2 text-xs font-black uppercase tracking-wider transition cursor-pointer ${
                  enabled
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-zinc-800 text-zinc-300 border border-white/10'
                }`}
              >
                {enabled ? 'Enabled (ON)' : 'Disabled (OFF)'}
              </button>
            </div>

            {/* Active Provider Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-300">
                Active Cartoon Upstream Provider
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setActiveProvider('expert_chainsaw')}
                  className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                    activeProvider === 'expert_chainsaw'
                      ? 'border-primary bg-primary/10 text-white'
                      : 'border-white/10 bg-black/20 text-gray-400 hover:border-white/25'
                  }`}
                >
                  <div className="text-sm font-bold">Expert-Chainsaw Worker Adapter</div>
                  <div className="mt-1 text-xs text-gray-400">
                    Connects to your deployed Cloudflare Worker API (expert-chainsaw) with strict
                    non-anime Cartoon filtering.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveProvider('kartoons')}
                  className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                    activeProvider === 'kartoons'
                      ? 'border-primary bg-primary/10 text-white'
                      : 'border-white/10 bg-black/20 text-gray-400 hover:border-white/25'
                  }`}
                >
                  <div className="text-sm font-bold">Kartoons Adapter (Strict Auth Compliance)</div>
                  <div className="mt-1 text-xs text-gray-400">
                    Uses the fork's Cloudstream + Stremio API. Backend token and explicit shared-use authorization are required.
                  </div>
                </button>
              </div>
            </div>

            {/* Worker URL */}
            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-300">
                Expert-Chainsaw Cloudflare Worker Base URL
              </label>
              <input
                type="url"
                value={workerApiUrl}
                onChange={(e) => setWorkerApiUrl(e.target.value)}
                placeholder="https://anivault-api-anijer-up.<your-subdomain>.workers.dev"
                className="w-full rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white placeholder:text-gray-600 focus:border-primary focus:outline-none"
              />
              <p className="text-[11px] text-gray-500">
                Validated server-side against SSRF rules (public HTTPS endpoints only).
              </p>
            </div>

            {/* Kartoons Public Base URL */}
            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-300">
                Kartoons API Base URL (Optional)
              </label>
              <input
                type="url"
                value={kartoonsBaseUrl}
                onChange={(e) => setKartoonsBaseUrl(e.target.value)}
                placeholder="https://api.kartoons.to"
                className="w-full rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 text-sm text-white placeholder:text-gray-600 focus:border-primary focus:outline-none"
              />
            </div>

            {/* Optional BingeAPI iframe fallback */}
            <div className="rounded-xl border border-white/10 bg-black/30 p-4 space-y-2">
              <label className="flex items-center gap-3 text-sm font-bold text-white cursor-pointer">
                <input type="checkbox" checked={bingeApiEnabled} onChange={(e) => setBingeApiEnabled(e.target.checked)} className="h-4 w-4 accent-cyan-400" />
                <span>Enable BingeAPI iframe fallback</span>
              </label>
              <p className="text-[11px] leading-relaxed text-gray-400">Used only when the selected Cartoon provider has no validated stream. Requires TMDB_API_KEY in backend environment. Exact title/year, animation genre and non-Japanese origin must be verified; episode must exist in the requested season. BingeAPI manages its own internal servers and subtitles; Novaverse will not invent track metadata.</p>
            </div>

            {/* Server-Side Secret Status (Read-Only, NEVER displays secret value) */}
            {payload && (
              <div className="rounded-xl border border-blue-500/20 bg-blue-950/20 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
                  <KeyRound size={14} />
                  <span>Server-Side Token Status (Backend Env Only)</span>
                </div>
                <div className="flex flex-wrap gap-3 text-xs">
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/40 px-2.5 py-1 border border-white/10">
                    {payload.kartoonsPolicy.tokenConfigured ? (
                      <CheckCircle2 size={13} className="text-emerald-400" />
                    ) : (
                      <XCircle size={13} className="text-zinc-400" />
                    )}
                    <span>
                      KARTOONS_SERVER_TOKEN:{' '}
                      {payload.kartoonsPolicy.tokenConfigured ? 'Configured (Hidden)' : 'Not Set'}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/40 px-2.5 py-1 border border-white/10">
                    {payload.kartoonsPolicy.sharedServerTokenAuthorized ? (
                      <CheckCircle2 size={13} className="text-emerald-400" />
                    ) : (
                      <XCircle size={13} className="text-amber-400" />
                    )}
                    <span>
                      Shared Auth Permitted:{' '}
                      {payload.kartoonsPolicy.sharedServerTokenAuthorized ? 'Yes' : 'No (Paused)'}
                    </span>
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-gray-400">
                  {payload.kartoonsPolicy.policyNote}
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-xs font-black uppercase tracking-wider text-black hover:brightness-110 disabled:opacity-60 cursor-pointer"
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                <span>Save Cartoon Settings</span>
              </button>

              <button
                type="button"
                onClick={handleHealthCheck}
                disabled={checkingHealth}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-bold text-white hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                {checkingHealth ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Activity size={14} />
                )}
                <span>Test Active Provider</span>
              </button>
            </div>
          </form>

          {/* Live Health Result */}
          {healthResult && (
            <div
              className={`rounded-2xl border p-4 text-xs ${
                healthResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              <div className="font-bold">
                Health Check ({healthResult.provider}): {healthResult.ok ? 'Reachable' : 'Failed'}{' '}
                {healthResult.status ? `(HTTP ${healthResult.status})` : ''} •{' '}
                {healthResult.latencyMs}ms
              </div>
              <div className="mt-1 opacity-90">{healthResult.message}</div>
            </div>
          )}

          {/* Classifier Audit Summary */}
          {payload && (
            <div className="rounded-2xl border border-white/10 bg-[#0a0d14]/60 p-6 space-y-4">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <ShieldCheck size={16} className="text-primary" />
                <span>Conservative Cartoon Classifier Audit</span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-center">
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-white">
                    {payload.allowlistCounts.series}
                  </div>
                  <div className="text-[11px] text-gray-400">Allowlisted Series</div>
                </div>
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-white">
                    {payload.allowlistCounts.movies}
                  </div>
                  <div className="text-[11px] text-gray-400">Allowlisted Movies</div>
                </div>
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-emerald-400">
                    {payload.classifierStats.admittedSeries}
                  </div>
                  <div className="text-[11px] text-gray-400">Admitted Series</div>
                </div>
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-cyan-400">
                    {payload.classifierStats.admittedMovies}
                  </div>
                  <div className="text-[11px] text-gray-400">Admitted Movies</div>
                </div>
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-rose-400">
                    {payload.classifierStats.excludedAnime}
                  </div>
                  <div className="text-[11px] text-gray-400">Anime Blocked</div>
                </div>
                <div className="rounded-xl border border-white/5 bg-black/30 p-3">
                  <div className="text-lg font-black text-amber-400">
                    {payload.classifierStats.excludedAmbiguous +
                      payload.classifierStats.excludedWrongType}
                  </div>
                  <div className="text-[11px] text-gray-400">Ambiguous / Wrong Type</div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
