/**
 * AnOvA Core — Secure VPS Gateway Client (Server-Side Boundary Only)
 *
 * Security invariants:
 * - Connects ONLY over HTTPS with default Node TLS certificate validation enabled.
 * - Authenticates with the least-privilege Gateway client token (`VPS_GATEWAY_CLIENT_TOKEN`).
 * - NEVER uses or transmits the Master Secret (`VPS_AGENT_SECRET`) from the web app server for metrics.
 * - NEVER returns raw Gateway credentials or Master Secret in any payload, error, or log.
 * - Strictly enforces explicit `metrics:read` scope on top of `identity` scope.
 * - Never silently upgrades an `identity`-only credential to `metrics:read`.
 * - Strictly allowlists approved read-only telemetry fields and drops all other fields.
 */

export const DEFAULT_VPS_GATEWAY_URL = 'https://agent.anova.cc.cd';
export const VPS_GATEWAY_BASE_PATH = '/gateway';
export const VPS_METRICS_READ_SCOPE = 'metrics:read';

export interface VpsGatewayConfig {
  gatewayUrl: string;
  gatewayBasePath: string;
  clientToken: string;
  gatewayUrlConfigured: boolean;
  clientTokenConfigured: boolean;
  missingSecrets: string[];
  configured: boolean;
  urlValid: boolean;
  urlError: string | null;
  legacyMasterSecretPresent: boolean;
  isTemporaryQuickTunnel: boolean;
}

export interface GatewayIdentityResult {
  ok: boolean;
  configured: boolean;
  gatewayReachable: boolean;
  authenticated: boolean;
  revokedOrInvalid: boolean;
  httpStatus: number | null;
  clientId: string | null;
  clientName: string | null;
  scopes: string[];
  hasIdentityScope: boolean;
  hasMetricsReadScope: boolean;
  code:
    | 'OK'
    | 'UNCONFIGURED'
    | 'INVALID_GATEWAY_URL'
    | 'GATEWAY_UNREACHABLE'
    | 'TOKEN_INVALID_OR_REVOKED'
    | 'GATEWAY_ERROR';
  error: string | null;
  checkedAt: string;
}

export interface ApprovedPm2Process {
  id: number | null;
  name: string;
  status: string;
}

export interface ApprovedGatewayTelemetry {
  timestamp: string;
  cpu: {
    usagePercent: number;
    cores: number;
  };
  memory: {
    usedBytes: number;
    totalBytes: number;
    usagePercent: number;
  };
  disk: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number;
  };
  uptimeSeconds: number;
  nodeVersion: string;
  pm2: ApprovedPm2Process[];
}

export interface GatewayMetricsResult {
  ok: boolean;
  httpStatus: number | null;
  identity: GatewayIdentityResult;
  telemetry: ApprovedGatewayTelemetry | null;
  code:
    | 'OK'
    | 'UNCONFIGURED'
    | 'INVALID_GATEWAY_URL'
    | 'GATEWAY_UNREACHABLE'
    | 'TOKEN_INVALID_OR_REVOKED'
    | 'SCOPE_MISSING_METRICS_READ'
    | 'GATEWAY_METRICS_ROUTE_MISSING'
    | 'GATEWAY_ERROR';
  error: string | null;
  checkedAt: string;
}

export interface GatewayClientOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  allowLoopbackForTest?: boolean;
  timeoutMs?: number;
}

function isBlockedPrivateOrMetadataHost(host: string): boolean {
  const h = host.toLowerCase();
  if (
    h === 'metadata.google.internal' ||
    h === 'metadata' ||
    h === '0.0.0.0' ||
    h === '::' ||
    h === '[::]' ||
    h === '::1' ||
    h === '[::1]' ||
    h === 'localhost' ||
    h.startsWith('127.') ||
    h.startsWith('169.254.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('fe80:') ||
    h.startsWith('[fe80:')
  ) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function validateGatewayBaseUrl(
  rawUrl: string,
  opts: { allowLoopbackForTest?: boolean } = {}
): { valid: boolean; normalized: string; error: string | null } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: true, normalized: DEFAULT_VPS_GATEWAY_URL, error: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'VPS_GATEWAY_URL is not a valid URL.' };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalized: '',
      error: 'VPS_GATEWAY_URL must not contain embedded credentials.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost';

  if (opts.allowLoopbackForTest && isLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/gateway$/i, '');
    return { valid: true, normalized: `${parsed.origin}${cleanPath}`, error: null };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalized: '',
      error: 'VPS_GATEWAY_URL must use HTTPS with valid TLS certificates.',
    };
  }

  if (isBlockedPrivateOrMetadataHost(host)) {
    return {
      valid: false,
      normalized: '',
      error: 'VPS_GATEWAY_URL cannot target private, loopback, or cloud metadata addresses.',
    };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/gateway$/i, '');
  return { valid: true, normalized: `${parsed.origin}${cleanPath}`, error: null };
}

export function getVpsGatewayConfig(
  env: NodeJS.ProcessEnv = process.env,
  opts: { allowLoopbackForTest?: boolean } = {}
): VpsGatewayConfig {
  const rawUrlEnv = (env.VPS_GATEWAY_URL || '').trim();
  const gatewayUrlConfigured = Boolean(rawUrlEnv);
  const rawUrl = rawUrlEnv || DEFAULT_VPS_GATEWAY_URL;
  const urlCheck = validateGatewayBaseUrl(rawUrl, opts);
  // Least-privilege client credential ONLY — never falls back to VPS_AGENT_SECRET (Master Secret)
  const clientToken = (env.VPS_GATEWAY_CLIENT_TOKEN || '').trim();
  const clientTokenConfigured = Boolean(clientToken);
  const legacyMasterSecretPresent = Boolean((env.VPS_AGENT_SECRET || '').trim());

  const missingSecrets: string[] = [];
  if (!gatewayUrlConfigured) missingSecrets.push('VPS_GATEWAY_URL');
  if (!clientTokenConfigured) missingSecrets.push('VPS_GATEWAY_CLIENT_TOKEN');

  return {
    gatewayUrl: urlCheck.valid ? urlCheck.normalized : DEFAULT_VPS_GATEWAY_URL,
    gatewayBasePath: VPS_GATEWAY_BASE_PATH,
    clientToken,
    gatewayUrlConfigured,
    clientTokenConfigured,
    missingSecrets,
    configured: Boolean(gatewayUrlConfigured && urlCheck.valid && clientTokenConfigured),
    urlValid: urlCheck.valid,
    urlError: urlCheck.error,
    legacyMasterSecretPresent,
    isTemporaryQuickTunnel: urlCheck.normalized.includes('.trycloudflare.com'),
  };
}

export function redactGatewaySecrets(
  input: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  let out = String(input || '');
  const candidates = [
    env.VPS_GATEWAY_CLIENT_TOKEN,
    env.VPS_AGENT_SECRET,
    env.FIREBASE_SERVICE_ACCOUNT_JSON,
  ]
    .map((s) => (s || '').trim())
    .filter((s) => s.length >= 6);

  for (const secret of candidates) {
    if (out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function extractScopesFromGatewayPayload(payload: any): string[] {
  const rawCandidates = [
    payload?.scopes,
    payload?.permissions,
    payload?.client?.scopes,
    payload?.client?.permissions,
    payload?.data?.scopes,
    payload?.data?.client?.scopes,
    typeof payload?.scope === 'string' ? payload.scope.split(/[\s,]+/) : null,
    typeof payload?.client?.scope === 'string' ? payload.client.scope.split(/[\s,]+/) : null,
  ];

  const found = new Set<string>();
  for (const cand of rawCandidates) {
    if (!Array.isArray(cand)) continue;
    for (const item of cand) {
      if (typeof item === 'string') {
        const clean = item.trim().toLowerCase();
        if (clean) found.add(clean);
      }
    }
  }
  return Array.from(found);
}

/**
 * Strictly allowlists ONLY approved read-only VPS telemetry fields:
 * - CPU usage
 * - RAM usage
 * - Disk usage
 * - Server uptime
 * - Node.js version
 * - PM2 process names, IDs, and statuses
 *
 * Strips all unapproved keys (env vars, secrets, command output, filesystem paths, configs).
 */
export function sanitizeApprovedTelemetry(raw: unknown): ApprovedGatewayTelemetry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = ((raw as any).metrics && typeof (raw as any).metrics === 'object'
    ? (raw as any).metrics
    : (raw as any).data && typeof (raw as any).data === 'object'
    ? (raw as any).data
    : raw) as Record<string, any>;

  const hasTelemetryShape = Boolean(
    obj &&
      typeof obj === 'object' &&
      (obj.cpu || obj.memory || obj.disk || obj.uptimeSeconds !== undefined || Array.isArray(obj.pm2))
  );
  if (!hasTelemetryShape) return null;

  const toFiniteNonNegative = (val: unknown, fallback = 0): number => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };

  const cpuPercent = Math.min(100, toFiniteNonNegative(obj.cpu?.percent ?? obj.cpu?.usagePercent, 0));
  const cpuCores = toFiniteNonNegative(obj.cpu?.limitCores ?? obj.cpu?.cores, 0);

  const memUsed = toFiniteNonNegative(obj.memory?.usedBytes, 0);
  const memTotal = toFiniteNonNegative(obj.memory?.limitBytes ?? obj.memory?.totalBytes, 0);
  const memPercent = Math.min(
    100,
    toFiniteNonNegative(
      obj.memory?.percent ?? obj.memory?.usagePercent ?? (memTotal > 0 ? (memUsed / memTotal) * 100 : 0),
      0
    )
  );

  const diskUsed = toFiniteNonNegative(obj.disk?.usedBytes, 0);
  const diskTotal = toFiniteNonNegative(obj.disk?.totalBytes, 0);
  const diskAvail = toFiniteNonNegative(
    obj.disk?.availableBytes ?? Math.max(0, diskTotal - diskUsed),
    0
  );
  const diskPercent = Math.min(
    100,
    toFiniteNonNegative(
      obj.disk?.percent ?? obj.disk?.usagePercent ?? (diskTotal > 0 ? (diskUsed / diskTotal) * 100 : 0),
      0
    )
  );

  const uptimeSeconds = toFiniteNonNegative(obj.uptimeSeconds, 0);
  const rawNodeVer = typeof obj.nodeVersion === 'string' ? obj.nodeVersion.trim() : '';
  const nodeVersion = /^v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(rawNodeVer)
    ? rawNodeVer
    : 'Unknown';

  const rawPm2 = Array.isArray(obj.pm2) ? obj.pm2 : [];
  const pm2: ApprovedPm2Process[] = rawPm2
    .filter((item: any) => item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim())
    .slice(0, 50)
    .map((item: any) => {
      const numericId = Number(item.id ?? item.pm_id);
      const rawStatus = String(item.status ?? item.pm2_env?.status ?? 'unknown')
        .trim()
        .toLowerCase();
      const safeStatus = /^[a-z0-9_-]{1,32}$/.test(rawStatus) ? rawStatus : 'unknown';
      const safeName = String(item.name).trim().slice(0, 80);
      return {
        id: Number.isFinite(numericId) ? numericId : null,
        name: safeName,
        status: safeStatus,
      };
    });

  const ts =
    typeof obj.timestamp === 'string' && !Number.isNaN(Date.parse(obj.timestamp))
      ? obj.timestamp
      : new Date().toISOString();

  return {
    timestamp: ts,
    cpu: {
      usagePercent: cpuPercent,
      cores: cpuCores,
    },
    memory: {
      usedBytes: memUsed,
      totalBytes: memTotal,
      usagePercent: memPercent,
    },
    disk: {
      totalBytes: diskTotal,
      usedBytes: diskUsed,
      availableBytes: diskAvail,
      usagePercent: diskPercent,
    },
    uptimeSeconds,
    nodeVersion,
    pm2,
  };
}

async function fetchGatewayEndpointJson(
  cfg: VpsGatewayConfig,
  path: string,
  opts: GatewayClientOptions = {}
): Promise<{
  ok: boolean;
  reachable: boolean;
  status: number | null;
  data: any;
  error: string | null;
}> {
  const fetchFn = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const targetUrl = `${cfg.gatewayUrl}${path}`;
    const res = await fetchFn(targetUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${cfg.clientToken}`,
      },
    });

    const text = await res.text();
    let parsed: any = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const safeErr = redactGatewaySecrets(
        (parsed && typeof parsed.error === 'string' ? parsed.error : '') ||
          `Gateway returned HTTP ${res.status} on ${path}.`,
        opts.env
      );
      return {
        ok: false,
        reachable: true,
        status: res.status,
        data: parsed,
        error: safeErr,
      };
    }

    return {
      ok: true,
      reachable: true,
      status: res.status,
      data: parsed,
      error: null,
    };
  } catch (err: any) {
    const msg =
      err?.name === 'AbortError'
        ? `AnOvA Core Gateway timed out on ${path}.`
        : 'Unable to reach AnOvA Core Gateway over HTTPS.';
    return {
      ok: false,
      reachable: false,
      status: null,
      data: null,
      error: redactGatewaySecrets(msg, opts.env),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies the server-side Gateway client token against `GET /gateway/me`.
 * Always queries live so revoked tokens immediately lose access.
 */
export async function verifyGatewayIdentity(
  opts: GatewayClientOptions = {}
): Promise<GatewayIdentityResult> {
  const checkedAt = new Date().toISOString();
  const cfg = getVpsGatewayConfig(opts.env, { allowLoopbackForTest: opts.allowLoopbackForTest });

  if (!cfg.urlValid) {
    return {
      ok: false,
      configured: false,
      gatewayReachable: false,
      authenticated: false,
      revokedOrInvalid: false,
      httpStatus: null,
      clientId: null,
      clientName: null,
      scopes: [],
      hasIdentityScope: false,
      hasMetricsReadScope: false,
      code: 'INVALID_GATEWAY_URL',
      error: cfg.urlError || 'Invalid VPS_GATEWAY_URL configuration.',
      checkedAt,
    };
  }

  if (!cfg.configured) {
    const missingList =
      cfg.missingSecrets.length > 0
        ? cfg.missingSecrets.join(' and ')
        : 'VPS_GATEWAY_URL and VPS_GATEWAY_CLIENT_TOKEN';
    return {
      ok: false,
      configured: false,
      gatewayReachable: false,
      authenticated: false,
      revokedOrInvalid: false,
      httpStatus: null,
      clientId: null,
      clientName: null,
      scopes: [],
      hasIdentityScope: false,
      hasMetricsReadScope: false,
      code: 'UNCONFIGURED',
      error: `Server configuration error: missing required server-side secret(s): ${missingList}. Configure them in the server runtime environment.`,
      checkedAt,
    };
  }

  const res = await fetchGatewayEndpointJson(cfg, `${VPS_GATEWAY_BASE_PATH}/me`, opts);

  if (!res.reachable) {
    return {
      ok: false,
      configured: true,
      gatewayReachable: false,
      authenticated: false,
      revokedOrInvalid: false,
      httpStatus: null,
      clientId: null,
      clientName: null,
      scopes: [],
      hasIdentityScope: false,
      hasMetricsReadScope: false,
      code: 'GATEWAY_UNREACHABLE',
      error: res.error || 'Unable to reach AnOvA Core Gateway.',
      checkedAt,
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      configured: true,
      gatewayReachable: true,
      authenticated: false,
      revokedOrInvalid: true,
      httpStatus: res.status,
      clientId: null,
      clientName: null,
      scopes: [],
      hasIdentityScope: false,
      hasMetricsReadScope: false,
      code: 'TOKEN_INVALID_OR_REVOKED',
      error:
        res.status === 401
          ? 'Gateway client credential was rejected or revoked (HTTP 401).'
          : 'Gateway client credential is not authorized (HTTP 403).',
      checkedAt,
    };
  }

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      ok: false,
      configured: true,
      gatewayReachable: true,
      authenticated: false,
      revokedOrInvalid: false,
      httpStatus: res.status,
      clientId: null,
      clientName: null,
      scopes: [],
      hasIdentityScope: false,
      hasMetricsReadScope: false,
      code: 'GATEWAY_ERROR',
      error: res.error || 'Unexpected response from Gateway /gateway/me.',
      checkedAt,
    };
  }

  const scopes = extractScopesFromGatewayPayload(res.data);
  const clientObj = res.data.client && typeof res.data.client === 'object' ? res.data.client : res.data;
  const clientId =
    typeof clientObj?.id === 'string' || typeof clientObj?.id === 'number'
      ? String(clientObj.id).slice(0, 128)
      : typeof clientObj?.clientId === 'string'
      ? clientObj.clientId.slice(0, 128)
      : null;
  const clientName =
    typeof clientObj?.name === 'string'
      ? clientObj.name.slice(0, 128)
      : typeof clientObj?.label === 'string'
      ? clientObj.label.slice(0, 128)
      : null;

  return {
    ok: true,
    configured: true,
    gatewayReachable: true,
    authenticated: true,
    revokedOrInvalid: false,
    httpStatus: res.status,
    clientId,
    clientName,
    scopes,
    hasIdentityScope: scopes.includes('identity'),
    hasMetricsReadScope: scopes.includes(VPS_METRICS_READ_SCOPE),
    code: 'OK',
    error: null,
    checkedAt,
  };
}

/**
 * Fetches read-only VPS telemetry through the AnOvA Core Gateway.
 *
 * Enforces strict least-privilege authorization:
 * 1. Verifies client token via live `GET /gateway/me`.
 * 2. Denies immediately (401) if token is invalid or revoked.
 * 3. Denies immediately (403) if credential lacks explicit `metrics:read` scope (never upgrades `identity`).
 * 4. Queries `GET /gateway/metrics` with client token and strictly allowlists approved telemetry fields.
 */
export async function fetchGatewayReadOnlyMetrics(
  opts: GatewayClientOptions = {}
): Promise<GatewayMetricsResult> {
  const checkedAt = new Date().toISOString();
  const cfg = getVpsGatewayConfig(opts.env, { allowLoopbackForTest: opts.allowLoopbackForTest });
  const identity = await verifyGatewayIdentity(opts);

  if (!identity.ok) {
    return {
      ok: false,
      httpStatus: identity.httpStatus,
      identity,
      telemetry: null,
      code: identity.code === 'OK' ? 'GATEWAY_ERROR' : identity.code,
      error: identity.error,
      checkedAt,
    };
  }

  if (!identity.hasMetricsReadScope) {
    return {
      ok: false,
      httpStatus: 403,
      identity,
      telemetry: null,
      code: 'SCOPE_MISSING_METRICS_READ',
      error:
        'Gateway client credential is limited to identity scope. Explicit metrics:read scope authorization is required for VPS telemetry.',
      checkedAt,
    };
  }

  const metricsRes = await fetchGatewayEndpointJson(cfg, `${VPS_GATEWAY_BASE_PATH}/metrics`, opts);

  if (!metricsRes.reachable) {
    return {
      ok: false,
      httpStatus: null,
      identity,
      telemetry: null,
      code: 'GATEWAY_UNREACHABLE',
      error: metricsRes.error || 'Unable to reach Gateway /gateway/metrics.',
      checkedAt,
    };
  }

  if (metricsRes.status === 401) {
    return {
      ok: false,
      httpStatus: 401,
      identity: {
        ...identity,
        ok: false,
        authenticated: false,
        revokedOrInvalid: true,
        code: 'TOKEN_INVALID_OR_REVOKED',
        error: 'Gateway client credential was rejected or revoked during metrics fetch.',
      },
      telemetry: null,
      code: 'TOKEN_INVALID_OR_REVOKED',
      error: 'Gateway client credential was rejected or revoked (HTTP 401).',
      checkedAt,
    };
  }

  if (metricsRes.status === 403) {
    return {
      ok: false,
      httpStatus: 403,
      identity: {
        ...identity,
        hasMetricsReadScope: false,
      },
      telemetry: null,
      code: 'SCOPE_MISSING_METRICS_READ',
      error:
        metricsRes.error ||
        'Gateway denied metrics access (HTTP 403). Explicit metrics:read scope is required.',
      checkedAt,
    };
  }

  if (metricsRes.status === 404) {
    return {
      ok: false,
      httpStatus: 404,
      identity,
      telemetry: null,
      code: 'GATEWAY_METRICS_ROUTE_MISSING',
      error:
        'Gateway identity verified with metrics:read scope, but GET /gateway/metrics is not yet enabled on the deployed VPS Gateway.',
      checkedAt,
    };
  }

  if (!metricsRes.ok) {
    return {
      ok: false,
      httpStatus: metricsRes.status,
      identity,
      telemetry: null,
      code: 'GATEWAY_ERROR',
      error: metricsRes.error || 'Gateway returned an error while fetching metrics.',
      checkedAt,
    };
  }

  const telemetry = sanitizeApprovedTelemetry(metricsRes.data);
  if (!telemetry) {
    return {
      ok: false,
      httpStatus: 502,
      identity,
      telemetry: null,
      code: 'GATEWAY_ERROR',
      error: 'Gateway returned an invalid or empty telemetry payload.',
      checkedAt,
    };
  }

  return {
    ok: true,
    httpStatus: metricsRes.status ?? 200,
    identity,
    telemetry,
    code: 'OK',
    error: null,
    checkedAt,
  };
}
