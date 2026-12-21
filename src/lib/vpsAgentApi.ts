import {
  getAuthSessionSnapshot,
  getFirebaseIdToken,
  registerAuthLogoutCleanup,
} from './authSession';

/**
 * AnOvA Core — Secure VPS Gateway Client Interface
 *
 * Frontend contract and fail-closed client for the protected VPS backend proxy (/api/vps/*).
 * - Establishes a server-side HttpOnly Admin session with in-memory CSRF protection.
 * - Immediately terminates the server-side VPS session on Admin logout.
 * - Never stores Gateway credentials, Master Secrets, or CSRF tokens in localStorage/sessionStorage.
 * - Never exposes VPS_AGENT_SECRET or VPS_GATEWAY_CLIENT_TOKEN in client bundles.
 * - Never fabricates live telemetry or pretends the Gateway is connected when unconfigured/revoked/scope-denied.
 */

export type VpsBackendConnectionState =
  | 'unconfigured'
  | 'offline'
  | 'connected'
  | 'unauthorized'
  | 'scope_denied'
  | 'error';

export type AllowlistedLifecycleAction = 'start' | 'stop' | 'restart';

export type AllowlistedServiceKey =
  | 'anivault-api'
  | 'anivexa-api'
  | 'anivault-tunnel'
  | 'anivexa-tunnel';

export interface AllowlistedServiceDefinition {
  key: AllowlistedServiceKey;
  label: string;
  category: 'API Service' | 'Cloudflare Tunnel';
  description: string;
  supportedActions: AllowlistedLifecycleAction[];
}

export const EXISTING_VPS_SERVICES: AllowlistedServiceDefinition[] = [
  {
    key: 'anivault-api',
    label: 'Anivault API',
    category: 'API Service',
    description: 'Primary Anivault anime catalog, metadata, and stream extraction backend.',
    supportedActions: [],
  },
  {
    key: 'anivexa-api',
    label: 'Anivexa API',
    category: 'API Service',
    description: 'Secondary Anivexa provider and fallback dub/stream resolver service.',
    supportedActions: [],
  },
  {
    key: 'anivault-tunnel',
    label: 'Anivault Cloudflare Tunnel',
    category: 'Cloudflare Tunnel',
    description: 'Encrypted cloudflared ingress tunnel routing public traffic to Anivault API.',
    supportedActions: [],
  },
  {
    key: 'anivexa-tunnel',
    label: 'Anivexa Cloudflare Tunnel',
    category: 'Cloudflare Tunnel',
    description: 'Encrypted cloudflared ingress tunnel routing public traffic to Anivexa API.',
    supportedActions: [],
  },
];

export interface VpsPm2Process {
  id: number | null;
  name: string;
  status: string;
}

export interface VpsAgentStatusResponse {
  configured: boolean;
  connected: boolean;
  gatewayUrl?: string;
  gatewayReachable?: boolean;
  authenticated?: boolean;
  revokedOrInvalid?: boolean;
  clientId?: string | null;
  clientName?: string | null;
  scopes?: string[];
  requiredScope?: string;
  metricsAuthorized?: boolean;
  sessionActive?: boolean;
  readOnly?: boolean;
  dockerDisabled?: boolean;
  temporaryTunnel?: boolean;
  agentVersion?: string;
  hostname?: string;
  os?: string;
  nodeVersion?: string | null;
  dockerAvailable?: boolean;
  dockerVersion?: string;
  lastHeartbeatAt?: string;
  code?: string;
  message?: string;
}

export interface VpsMetricSample {
  timestamp: string;
  cpuPercent: number;
  memoryPercent: number;
  networkRxKbps?: number;
  networkTxKbps?: number;
}

export interface VpsResourceMetrics {
  cpu: {
    usagePercent: number;
    cores: number;
    loadAverage: [number, number, number] | null;
  };
  memory: {
    usedBytes: number;
    totalBytes: number;
    usagePercent: number;
  };
  disk: {
    hostDiskAvailable?: boolean;
    hostCapacityLabel?: string;
    usedBytes: number | null;
    totalBytes: number | null;
    availableBytes?: number | null;
    usagePercent: number | null;
    mountPoint?: string;
    isContainerOverlay?: boolean;
    filesystemLabel?: string;
    overlay?: {
      usedBytes: number;
      totalBytes: number;
      availableBytes?: number;
      usagePercent: number;
    };
  };
  uptimeSeconds: number;
  nodeVersion?: string;
  pm2?: VpsPm2Process[];
  docker: {
    status: 'running' | 'stopped' | 'degraded' | 'unavailable';
    engineVersion?: string;
    runningContainers: number | null;
    stoppedContainers: number | null;
    totalContainers: number | null;
  };
  network: {
    rxBytesTotal: number | null;
    txBytesTotal: number | null;
    rxBytesPerSec: number | null;
    txBytesPerSec: number | null;
    interfaceName?: string;
  };
  history?: VpsMetricSample[];
  collectedAt: string;
  readOnly?: boolean;
}

export interface DockerContainerInfo {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'dead' | 'created' | string;
  statusText: string;
  health?: 'healthy' | 'unhealthy' | 'starting' | 'none';
  cpuPercent?: number;
  memoryUsedBytes?: number;
  memoryLimitBytes?: number;
  memoryPercent?: number;
  networkRxBytes?: number;
  networkTxBytes?: number;
  ports?: string[];
  createdAt?: string;
  startedAt?: string;
  restartCount?: number;
  composeProject?: string;
}

export interface DockerContainerDetails extends DockerContainerInfo {
  platform?: string;
  restartPolicy?: string;
  pid?: number;
  mounts?: Array<{
    type: string;
    destination: string;
    mode?: string;
    rw: boolean;
  }>;
  networks?: string[];
}

export interface VpsServiceStatus {
  key: AllowlistedServiceKey;
  label: string;
  category: 'API Service' | 'Cloudflare Tunnel';
  status: 'active' | 'inactive' | 'restarting' | 'degraded' | 'unknown';
  uptimeSeconds?: number;
  pid?: number;
  memoryBytes?: number;
  supportedActions: AllowlistedLifecycleAction[];
  lastCheckedAt?: string;
}

export interface VpsAuditLogEntry {
  id: string;
  timestamp: string;
  actorUid?: string;
  actorEmail: string;
  actorRole: string;
  targetType: 'container' | 'service' | 'agent' | 'session';
  targetId: string;
  targetName: string;
  action: AllowlistedLifecycleAction | 'view_logs' | 'inspect' | string;
  status: 'success' | 'denied' | 'failed';
  message?: string;
}

export interface VpsApiResult<T> {
  ok: boolean;
  connectionState: VpsBackendConnectionState;
  data: T | null;
  error?: string;
  code?: string;
  httpStatus?: number;
}

export interface VpsAuthContext {
  uid: string;
  email: string;
  role: 'super_admin';
}

export interface VpsSessionInfo {
  authenticated: boolean;
  uid: string;
  email: string;
  expiresAt: string;
}

export const VPS_BACKEND_ENDPOINTS = {
  session: '/api/vps/session',
  sessionLogout: '/api/vps/session/logout',
  status: '/api/vps/status',
  agentCheck: '/api/vps/agent/check',
  metrics: '/api/vps/metrics',
  containers: '/api/vps/containers',
  containerDetails: (id: string) => `/api/vps/containers/${encodeURIComponent(id)}`,
  containerLogs: (id: string, tail = 150) =>
    `/api/vps/containers/${encodeURIComponent(id)}/logs?tail=${Math.min(Math.max(tail, 10), 1000)}`,
  containerAction: (id: string, action: AllowlistedLifecycleAction) =>
    `/api/vps/containers/${encodeURIComponent(id)}/${action}`,
  services: '/api/vps/services',
  serviceAction: (serviceKey: AllowlistedServiceKey, action: AllowlistedLifecycleAction) =>
    `/api/vps/services/${encodeURIComponent(serviceKey)}/${action}`,
  auditLogs: '/api/vps/audit-logs',
} as const;

const SAFE_CONTAINER_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const ALLOWLISTED_SERVICE_KEYS = new Set<AllowlistedServiceKey>(
  EXISTING_VPS_SERVICES.map((s) => s.key)
);
const ALLOWLISTED_ACTIONS = new Set<AllowlistedLifecycleAction>(['start', 'stop', 'restart']);

// Strictly in-memory CSRF token and session state — NEVER written to localStorage or sessionStorage.
let activeCsrfToken: string | null = null;
let activeSessionActive = false;

export function getVpsClientSessionState(): { sessionActive: boolean; hasCsrfToken: boolean } {
  return {
    sessionActive: activeSessionActive,
    hasCsrfToken: Boolean(activeCsrfToken),
  };
}

export function isValidContainerId(id: string): boolean {
  return typeof id === 'string' && SAFE_CONTAINER_ID_REGEX.test(id.trim());
}

export function isAllowlistedServiceKey(key: string): key is AllowlistedServiceKey {
  return ALLOWLISTED_SERVICE_KEYS.has(key as AllowlistedServiceKey);
}

export function isAllowlistedAction(action: string): action is AllowlistedLifecycleAction {
  return ALLOWLISTED_ACTIONS.has(action as AllowlistedLifecycleAction);
}

/**
 * Returns Super Admin context strictly from a Firebase-authenticated & server-verified session.
 * Never reads localStorage roles or email strings.
 */
export function getSuperAdminAuthContext(): VpsAuthContext | null {
  const snap = getAuthSessionSnapshot();
  if (!snap.firebaseReady || !snap.user || !snap.serverAdmin.isSuperAdmin || !snap.uid) {
    return null;
  }
  return {
    uid: snap.serverAdmin.uid || snap.uid,
    email: snap.serverAdmin.email || snap.email || 'verified-super-admin',
    role: 'super_admin',
  };
}

/**
 * Establishes an HttpOnly server-side Admin VPS session and stores the paired CSRF token
 * strictly in JS memory.
 */
export async function establishVpsAdminSession(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsSessionInfo>> {
  if (!auth || auth.role !== 'super_admin' || !auth.uid) {
    activeCsrfToken = null;
    activeSessionActive = false;
    return {
      ok: false,
      connectionState: 'unauthorized',
      data: null,
      error: 'Server-verified Firebase Super Admin authentication is required.',
      httpStatus: 401,
    };
  }

  const firebaseToken = await getFirebaseIdToken(false);
  if (!firebaseToken) {
    activeCsrfToken = null;
    activeSessionActive = false;
    return {
      ok: false,
      connectionState: 'unauthorized',
      data: null,
      error: 'Active Firebase ID token is unavailable.',
      httpStatus: 401,
    };
  }

  try {
    const res = await fetch(VPS_BACKEND_ENDPOINTS.session, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${firebaseToken}`,
        'X-Requested-With': 'AnOvA-Admin-VPS',
      },
    });

    const rawText = await res.text();
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok || !parsed?.success || !parsed?.data?.csrfToken) {
      activeCsrfToken = null;
      activeSessionActive = false;
      return {
        ok: false,
        connectionState: res.status === 401 || res.status === 403 ? 'unauthorized' : 'error',
        data: null,
        code: parsed?.code,
        error: parsed?.error || `Failed to establish Admin VPS session (HTTP ${res.status}).`,
        httpStatus: res.status,
      };
    }

    activeCsrfToken = String(parsed.data.csrfToken);
    activeSessionActive = true;

    return {
      ok: true,
      connectionState: 'connected',
      data: {
        authenticated: true,
        uid: String(parsed.data.uid || auth.uid),
        email: String(parsed.data.email || auth.email),
        expiresAt: String(parsed.data.expiresAt || ''),
      },
      httpStatus: res.status,
    };
  } catch (err: any) {
    activeCsrfToken = null;
    activeSessionActive = false;
    return {
      ok: false,
      connectionState: 'offline',
      data: null,
      error: err?.message || 'Unable to establish Admin VPS session.',
    };
  }
}

/**
 * Terminates the server-side Admin VPS session and clears the HttpOnly cookie + in-memory CSRF token.
 * Automatically hooked into Firebase Admin logout.
 */
export async function terminateVpsAdminSession(): Promise<void> {
  const csrf = activeCsrfToken;
  const hadSession = activeSessionActive || Boolean(csrf);

  try {
    if (!hadSession) return;
    const firebaseToken = await getFirebaseIdToken(false).catch(() => null);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Requested-With': 'AnOvA-Admin-VPS',
    };
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
    if (firebaseToken) {
      headers.Authorization = `Bearer ${firebaseToken}`;
    }

    await fetch(VPS_BACKEND_ENDPOINTS.sessionLogout, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
    }).catch(() => {});
  } finally {
    activeCsrfToken = null;
    activeSessionActive = false;
  }
}

// Automatically terminate VPS server session whenever the Admin logs out
registerAuthLogoutCleanup(() => terminateVpsAdminSession());

function isStateChangingMethod(method?: string): boolean {
  const upper = (method || 'GET').toUpperCase();
  return upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
}

async function safeVpsFetch<T>(
  url: string,
  auth: VpsAuthContext | null,
  options: RequestInit = {}
): Promise<VpsApiResult<T>> {
  if (!auth || auth.role !== 'super_admin' || !auth.uid) {
    return {
      ok: false,
      connectionState: 'unauthorized',
      data: null,
      error: 'Server-verified Firebase Super Admin authentication is required for VPS management.',
      httpStatus: 401,
    };
  }

  const method = (options.method || 'GET').toUpperCase();
  if (isStateChangingMethod(method) && !activeCsrfToken) {
    await establishVpsAdminSession(auth);
  }

  const firebaseToken = await getFirebaseIdToken(false);
  if (!firebaseToken && !activeSessionActive) {
    return {
      ok: false,
      connectionState: 'unauthorized',
      data: null,
      error: 'Active Firebase ID token is unavailable. Please sign in with Firebase Authentication.',
      httpStatus: 401,
    };
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Requested-With': 'AnOvA-Admin-VPS',
      ...(firebaseToken ? { Authorization: `Bearer ${firebaseToken}` } : {}),
      ...(isStateChangingMethod(method) && activeCsrfToken
        ? { 'X-CSRF-Token': activeCsrfToken }
        : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    };

    const res = await fetch(url, {
      ...options,
      method,
      credentials: 'same-origin',
      headers: {
        ...headers,
        ...(options.headers as Record<string, string> | undefined),
      },
    });

    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    let parsed: any = null;

    if (rawText && contentType.includes('application/json')) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    } else if (rawText && rawText.trim().startsWith('{')) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    const payload = (parsed?.data !== undefined ? parsed.data : null) as T | null;
    const code = typeof parsed?.code === 'string' ? parsed.code : undefined;

    if (
      res.status === 404 ||
      res.status === 501 ||
      (!parsed && rawText.trim().toLowerCase().startsWith('<!doctype'))
    ) {
      return {
        ok: false,
        connectionState: 'unconfigured',
        data: null,
        code,
        error: 'VPS backend integration endpoints are not installed on the server yet.',
        httpStatus: res.status,
      };
    }

    if (res.status === 403 && code === 'SCOPE_MISSING_METRICS_READ') {
      return {
        ok: false,
        connectionState: 'scope_denied',
        data: payload,
        code,
        error:
          parsed?.error ||
          'Gateway credential has identity scope only. Explicit metrics:read scope is required.',
        httpStatus: res.status,
      };
    }

    if (res.status === 401 || res.status === 403) {
      if (res.status === 401 && code !== 'TOKEN_INVALID_OR_REVOKED') {
        activeSessionActive = false;
        activeCsrfToken = null;
      }
      return {
        ok: false,
        connectionState: 'unauthorized',
        data: payload,
        code,
        error: parsed?.error || 'Server rejected authorization for VPS management.',
        httpStatus: res.status,
      };
    }

    if (res.status === 503 && parsed?.configured === false) {
      return {
        ok: false,
        connectionState: 'unconfigured',
        data: payload,
        code,
        error:
          parsed?.error ||
          'AnOvA Core Gateway client credential (VPS_GATEWAY_CLIENT_TOKEN) is not configured on the server.',
        httpStatus: res.status,
      };
    }

    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return {
        ok: false,
        connectionState: 'offline',
        data: payload,
        code,
        error: parsed?.error || 'AnOvA Core Gateway is currently unreachable.',
        httpStatus: res.status,
      };
    }

    if (!res.ok || (parsed && parsed.success === false)) {
      return {
        ok: false,
        connectionState: 'error',
        data: payload,
        code,
        error: parsed?.error || `VPS endpoint returned HTTP ${res.status}`,
        httpStatus: res.status,
      };
    }

    const okPayload = (parsed?.data !== undefined ? parsed.data : parsed) as T;
    return {
      ok: true,
      connectionState: 'connected',
      data: okPayload,
      code,
      httpStatus: res.status,
    };
  } catch (err: any) {
    return {
      ok: false,
      connectionState: 'offline',
      data: null,
      error: err?.message || 'Unable to reach VPS backend integration endpoint.',
    };
  }
}

function normalizeStatusResult(
  result: VpsApiResult<VpsAgentStatusResponse>
): VpsApiResult<VpsAgentStatusResponse> {
  if (result.ok && result.data) {
    if (!result.data.configured) {
      return {
        ok: false,
        connectionState: 'unconfigured',
        data: result.data,
        code: result.data.code,
        error:
          result.data.message ||
          'AnOvA Core Gateway client credential is not configured on the server.',
        httpStatus: result.httpStatus,
      };
    }
    if (result.data.revokedOrInvalid) {
      return {
        ok: false,
        connectionState: 'unauthorized',
        data: result.data,
        code: result.data.code,
        error: result.data.message || 'Gateway client token was rejected or revoked.',
        httpStatus: result.httpStatus,
      };
    }
    if (result.data.authenticated && !result.data.metricsAuthorized) {
      return {
        ok: false,
        connectionState: 'scope_denied',
        data: result.data,
        code: result.data.code || 'SCOPE_MISSING_METRICS_READ',
        error:
          result.data.message ||
          'Gateway identity verified, but credential lacks explicit metrics:read scope.',
        httpStatus: result.httpStatus,
      };
    }
    if (!result.data.connected) {
      return {
        ok: false,
        connectionState: 'offline',
        data: result.data,
        code: result.data.code,
        error: result.data.message || 'AnOvA Core Gateway is configured but offline.',
        httpStatus: result.httpStatus,
      };
    }
  }
  return result;
}

export async function getVpsStatus(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsAgentStatusResponse>> {
  const result = await safeVpsFetch<VpsAgentStatusResponse>(VPS_BACKEND_ENDPOINTS.status, auth);
  return normalizeStatusResult(result);
}

export async function checkVpsAgent(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsAgentStatusResponse>> {
  const result = await safeVpsFetch<VpsAgentStatusResponse>(
    VPS_BACKEND_ENDPOINTS.agentCheck,
    auth,
    { method: 'POST' }
  );
  return normalizeStatusResult(result);
}

export async function getVpsMetrics(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsResourceMetrics>> {
  return safeVpsFetch<VpsResourceMetrics>(VPS_BACKEND_ENDPOINTS.metrics, auth);
}

export async function getVpsContainers(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<DockerContainerInfo[]>> {
  return safeVpsFetch<DockerContainerInfo[]>(VPS_BACKEND_ENDPOINTS.containers, auth);
}

export async function getVpsContainerDetails(
  auth: VpsAuthContext | null,
  containerId: string
): Promise<VpsApiResult<DockerContainerDetails>> {
  if (!isValidContainerId(containerId)) {
    return {
      ok: false,
      connectionState: 'error',
      data: null,
      error: 'Invalid container identifier.',
    };
  }
  return safeVpsFetch<DockerContainerDetails>(
    VPS_BACKEND_ENDPOINTS.containerDetails(containerId.trim()),
    auth
  );
}

export async function getVpsContainerLogs(
  auth: VpsAuthContext | null,
  containerId: string,
  tail = 150
): Promise<VpsApiResult<{ lines: string[]; retrievedAt?: string }>> {
  if (!isValidContainerId(containerId)) {
    return {
      ok: false,
      connectionState: 'error',
      data: null,
      error: 'Invalid container identifier.',
    };
  }
  return safeVpsFetch<{ lines: string[]; retrievedAt?: string }>(
    VPS_BACKEND_ENDPOINTS.containerLogs(containerId.trim(), tail),
    auth
  );
}

export async function executeVpsContainerAction(
  auth: VpsAuthContext | null,
  containerId: string,
  action: AllowlistedLifecycleAction
): Promise<VpsApiResult<{ message?: string; status?: string }>> {
  if (!isValidContainerId(containerId) || !isAllowlistedAction(action)) {
    return {
      ok: false,
      connectionState: 'error',
      data: null,
      error: 'Action or container identifier is not allowlisted.',
    };
  }
  return safeVpsFetch<{ message?: string; status?: string }>(
    VPS_BACKEND_ENDPOINTS.containerAction(containerId.trim(), action),
    auth,
    {
      method: 'POST',
      body: JSON.stringify({
        confirmed: true,
        requestedAt: new Date().toISOString(),
      }),
    }
  );
}

export async function getVpsServices(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsServiceStatus[]>> {
  return safeVpsFetch<VpsServiceStatus[]>(VPS_BACKEND_ENDPOINTS.services, auth);
}

export async function executeVpsServiceAction(
  auth: VpsAuthContext | null,
  serviceKey: AllowlistedServiceKey,
  action: AllowlistedLifecycleAction
): Promise<VpsApiResult<{ message?: string; status?: string }>> {
  if (!isAllowlistedServiceKey(serviceKey) || !isAllowlistedAction(action)) {
    return {
      ok: false,
      connectionState: 'error',
      data: null,
      error: 'Requested service or lifecycle action is not on the allowlist.',
    };
  }
  return safeVpsFetch<{ message?: string; status?: string }>(
    VPS_BACKEND_ENDPOINTS.serviceAction(serviceKey, action),
    auth,
    {
      method: 'POST',
      body: JSON.stringify({
        confirmed: true,
        requestedAt: new Date().toISOString(),
      }),
    }
  );
}

export async function getVpsAuditLogs(
  auth: VpsAuthContext | null
): Promise<VpsApiResult<VpsAuditLogEntry[]>> {
  return safeVpsFetch<VpsAuditLogEntry[]>(VPS_BACKEND_ENDPOINTS.auditLogs, auth);
}
