import { Router, type Response } from 'express';
import {
  createRequireSuperAdmin,
  type SuperAdminAuthDeps,
  type SuperAdminRequest,
} from '../middleware/requireSuperAdmin.ts';
import {
  clearVpsSessionCookie,
  createRequireVpsAdminSession,
  createVpsAdminSession,
  destroyVpsAdminSession,
  extractVpsSessionIdFromRequest,
  setVpsSessionCookie,
  verifyCsrfProtection,
  type VpsSessionRequest,
} from '../vps/gatewaySession.ts';
import {
  fetchGatewayReadOnlyMetrics,
  getVpsGatewayConfig,
  verifyGatewayIdentity,
  VPS_GATEWAY_BASE_PATH,
  VPS_METRICS_READ_SCOPE,
  type ApprovedGatewayTelemetry,
  type GatewayClientOptions,
} from '../vps/gatewayClient.ts';

const ALLOWLISTED_SERVICES = new Set([
  'anivault-api',
  'anivexa-api',
  'anivault-tunnel',
  'anivexa-tunnel',
]);

const ALLOWLISTED_ACTIONS = new Set(['start', 'stop', 'restart']);
const SAFE_CONTAINER_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

interface VpsAuditEntry {
  id: string;
  timestamp: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  targetType: 'container' | 'service' | 'agent' | 'session';
  targetId: string;
  targetName: string;
  action: string;
  status: 'success' | 'denied' | 'failed';
  message: string;
}

interface MetricHistorySample {
  timestamp: string;
  cpuPercent: number;
  memoryPercent: number;
}

export interface VpsAgentProbeResult {
  configured: boolean;
  gatewayReachable: boolean;
  authenticated: boolean;
  metricsAuthorized: boolean;
  scopes: string[];
  healthOk: boolean;
  healthStatus: number | null;
  metricsOk: boolean;
  metricsStatus: number | null;
  isTemporaryQuickTunnel: boolean;
  readOnly: true;
  checkedAt: string;
  error: string | null;
}

export interface VpsProxyRouterDeps {
  authDeps?: SuperAdminAuthDeps;
  gatewayOptions?: GatewayClientOptions;
}

const serverAuditBuffer: VpsAuditEntry[] = [];
const metricHistoryBuffer: MetricHistorySample[] = [];

function recordAudit(
  req: SuperAdminRequest,
  entry: Omit<VpsAuditEntry, 'id' | 'timestamp' | 'actorUid' | 'actorEmail' | 'actorRole'>
) {
  serverAuditBuffer.unshift({
    id: `vps-audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    actorUid: req.superAdmin?.uid || 'unknown',
    actorEmail: req.superAdmin?.email || 'verified-super-admin',
    actorRole: 'super_admin',
    ...entry,
  });
  if (serverAuditBuffer.length > 200) {
    serverAuditBuffer.length = 200;
  }
}

function recordMetricSample(telemetry: ApprovedGatewayTelemetry) {
  const ts = telemetry.timestamp || new Date().toISOString();
  const cpuPercent = Number(telemetry.cpu.usagePercent ?? 0);
  const memoryPercent = Number(telemetry.memory.usagePercent ?? 0);
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(memoryPercent)) return;

  const last = metricHistoryBuffer[metricHistoryBuffer.length - 1];
  if (last && last.timestamp === ts) return;

  metricHistoryBuffer.push({ timestamp: ts, cpuPercent, memoryPercent });
  if (metricHistoryBuffer.length > 24) {
    metricHistoryBuffer.splice(0, metricHistoryBuffer.length - 24);
  }
}

export async function probeVpsAgentReadOnly(
  _force = false,
  gatewayOptions?: GatewayClientOptions
): Promise<VpsAgentProbeResult> {
  const cfg = getVpsGatewayConfig(gatewayOptions?.env, {
    allowLoopbackForTest: gatewayOptions?.allowLoopbackForTest,
  });
  const nowIso = new Date().toISOString();

  if (!cfg.configured) {
    const missingList =
      cfg.missingSecrets.length > 0
        ? cfg.missingSecrets.join(' and ')
        : 'VPS_GATEWAY_URL and VPS_GATEWAY_CLIENT_TOKEN';
    return {
      configured: false,
      gatewayReachable: false,
      authenticated: false,
      metricsAuthorized: false,
      scopes: [],
      healthOk: false,
      healthStatus: null,
      metricsOk: false,
      metricsStatus: null,
      isTemporaryQuickTunnel: cfg.isTemporaryQuickTunnel,
      readOnly: true,
      checkedAt: nowIso,
      error:
        cfg.urlError ||
        `Server configuration error: missing required server-side secret(s): ${missingList}. Configure them in the server runtime environment.`,
    };
  }

  const metricsRes = await fetchGatewayReadOnlyMetrics(gatewayOptions);
  if (metricsRes.ok && metricsRes.telemetry) {
    recordMetricSample(metricsRes.telemetry);
  }

  return {
    configured: true,
    gatewayReachable: metricsRes.identity.gatewayReachable,
    authenticated: metricsRes.identity.authenticated,
    metricsAuthorized: metricsRes.identity.hasMetricsReadScope && metricsRes.ok,
    scopes: metricsRes.identity.scopes,
    healthOk: metricsRes.identity.ok,
    healthStatus: metricsRes.identity.httpStatus,
    metricsOk: metricsRes.ok,
    metricsStatus: metricsRes.httpStatus,
    isTemporaryQuickTunnel: cfg.isTemporaryQuickTunnel,
    readOnly: true,
    checkedAt: metricsRes.checkedAt,
    error: metricsRes.ok ? null : metricsRes.error,
  };
}

function respondReadOnlyBlocked(
  req: SuperAdminRequest,
  res: Response,
  targetType: 'container' | 'service' | 'agent',
  targetId: string,
  action: string
) {
  const message =
    'Read-only monitoring mode active: Docker controls, shell execution, and service start/stop/restart actions remain disabled.';
  recordAudit(req, {
    targetType,
    targetId,
    targetName: targetId,
    action,
    status: 'denied',
    message,
  });

  return res.status(403).json({
    success: false,
    readOnly: true,
    dockerDisabled: true,
    error: message,
  });
}

function adaptApprovedTelemetry(telemetry: ApprovedGatewayTelemetry) {
  recordMetricSample(telemetry);

  return {
    cpu: {
      usagePercent: telemetry.cpu.usagePercent,
      cores: telemetry.cpu.cores,
      loadAverage: null,
    },
    memory: {
      usedBytes: telemetry.memory.usedBytes,
      totalBytes: telemetry.memory.totalBytes,
      usagePercent: telemetry.memory.usagePercent,
    },
    disk: {
      hostDiskAvailable: telemetry.disk.totalBytes > 0,
      hostCapacityLabel:
        telemetry.disk.totalBytes > 0
          ? 'VPS Disk Capacity (Read-Only)'
          : 'Host disk capacity: Unavailable',
      usedBytes: telemetry.disk.totalBytes > 0 ? telemetry.disk.usedBytes : null,
      totalBytes: telemetry.disk.totalBytes > 0 ? telemetry.disk.totalBytes : null,
      availableBytes: telemetry.disk.totalBytes > 0 ? telemetry.disk.availableBytes : null,
      usagePercent: telemetry.disk.totalBytes > 0 ? telemetry.disk.usagePercent : null,
      mountPoint: telemetry.disk.totalBytes > 0 ? '/' : 'Unavailable',
      isContainerOverlay: false,
      filesystemLabel: 'Approved read-only disk telemetry',
      overlay:
        telemetry.disk.totalBytes > 0
          ? {
              usedBytes: telemetry.disk.usedBytes,
              totalBytes: telemetry.disk.totalBytes,
              availableBytes: telemetry.disk.availableBytes,
              usagePercent: telemetry.disk.usagePercent,
            }
          : undefined,
    },
    uptimeSeconds: telemetry.uptimeSeconds,
    nodeVersion: telemetry.nodeVersion,
    pm2: telemetry.pm2,
    docker: {
      status: 'unavailable' as const,
      engineVersion: `Read-Only Gateway (Node ${telemetry.nodeVersion})`,
      runningContainers: null,
      stoppedContainers: null,
      totalContainers: null,
    },
    network: {
      rxBytesTotal: null,
      txBytesTotal: null,
      rxBytesPerSec: null,
      txBytesPerSec: null,
      interfaceName: 'Not exposed by read-only Gateway',
    },
    history: [...metricHistoryBuffer],
    collectedAt: telemetry.timestamp,
    readOnly: true,
  };
}

function mapPm2StatusToServiceState(
  pm2Status?: string
): 'active' | 'inactive' | 'restarting' | 'degraded' | 'unknown' {
  const s = (pm2Status || '').trim().toLowerCase();
  if (s === 'online') return 'active';
  if (s === 'stopped') return 'inactive';
  if (s === 'launching') return 'restarting';
  if (s === 'errored') return 'degraded';
  return 'unknown';
}

function matchAllowlistedServiceKey(
  name: string
): 'anivault-api' | 'anivexa-api' | 'anivault-tunnel' | 'anivexa-tunnel' | null {
  const n = name.trim().toLowerCase();
  const isTunnel = n.includes('tunnel') || n.includes('cloudflared');
  if (n.includes('anivault')) return isTunnel ? 'anivault-tunnel' : 'anivault-api';
  if (n.includes('anivexa')) return isTunnel ? 'anivexa-tunnel' : 'anivexa-api';
  return null;
}

function adaptPm2Services(telemetry: ApprovedGatewayTelemetry) {
  const pm2List = Array.isArray(telemetry.pm2) ? telemetry.pm2 : [];
  const serviceMeta: Array<{
    key: 'anivault-api' | 'anivexa-api' | 'anivault-tunnel' | 'anivexa-tunnel';
    label: string;
    category: 'API Service' | 'Cloudflare Tunnel';
  }> = [
    { key: 'anivault-api', label: 'Anivault API', category: 'API Service' },
    { key: 'anivexa-api', label: 'Anivexa API', category: 'API Service' },
    { key: 'anivault-tunnel', label: 'Anivault Cloudflare Tunnel', category: 'Cloudflare Tunnel' },
    { key: 'anivexa-tunnel', label: 'Anivexa Cloudflare Tunnel', category: 'Cloudflare Tunnel' },
  ];

  const matched = new Map<string, { id: number | null; name: string; status: string }>();
  for (const proc of pm2List) {
    if (!proc?.name) continue;
    const key = matchAllowlistedServiceKey(proc.name);
    if (key && !matched.has(key)) {
      matched.set(key, proc);
    }
  }

  return serviceMeta.map((meta) => {
    const hit = matched.get(meta.key);
    return {
      key: meta.key,
      label: meta.label,
      category: meta.category,
      status: hit ? mapPm2StatusToServiceState(hit.status) : ('unknown' as const),
      supportedActions: [] as Array<'start' | 'stop' | 'restart'>,
      lastCheckedAt: telemetry.timestamp,
    };
  });
}

function buildGatewayStatusPayload(
  req: VpsSessionRequest,
  cfg: ReturnType<typeof getVpsGatewayConfig>,
  metricsRes: Awaited<ReturnType<typeof fetchGatewayReadOnlyMetrics>>
) {
  const { identity, telemetry } = metricsRes;
  const gatewayEndpoint = `${cfg.gatewayUrl}${VPS_GATEWAY_BASE_PATH}`;
  const connected = Boolean(metricsRes.ok && telemetry && identity.authenticated && identity.hasMetricsReadScope);

  return {
    configured: cfg.configured,
    connected,
    gatewayUrl: gatewayEndpoint,
    gatewayReachable: identity.gatewayReachable,
    authenticated: identity.authenticated,
    revokedOrInvalid: identity.revokedOrInvalid,
    clientId: identity.clientId,
    clientName: identity.clientName,
    scopes: identity.scopes,
    requiredScope: VPS_METRICS_READ_SCOPE,
    metricsAuthorized: Boolean(identity.authenticated && identity.hasMetricsReadScope),
    sessionActive: Boolean(req.vpsSession),
    readOnly: true,
    dockerDisabled: true,
    temporaryTunnel: cfg.isTemporaryQuickTunnel,
    agentVersion: telemetry?.nodeVersion
      ? `AnOvA Core Gateway (Node ${telemetry.nodeVersion})`
      : 'AnOvA Core Gateway (Read-Only)',
    hostname: identity.clientName || 'anova-monitor-agent',
    os: 'AnOvA Core VPS (Read-Only Telemetry)',
    nodeVersion: telemetry?.nodeVersion || null,
    dockerAvailable: false,
    lastHeartbeatAt: telemetry?.timestamp || (identity.authenticated ? identity.checkedAt : undefined),
    code: metricsRes.code,
    message: connected
      ? 'Connected to AnOvA Core Gateway with verified metrics:read scope (read-only).'
      : metricsRes.error || 'AnOvA Core Gateway is not ready for telemetry.',
  };
}

/**
 * Factory for the Protected AnOvA Core VPS Gateway Router.
 *
 * Authentication & Security Architecture:
 * - `POST /api/vps/session` requires verified Firebase Super Admin Bearer token + CSRF origin/header check,
 *   then establishes a server-side session backed by an `HttpOnly; Secure; SameSite=None; Partitioned` cookie.
 * - `POST /api/vps/session/logout` validates CSRF, destroys the server-side session immediately, and clears the cookie.
 * - All other `/api/vps/*` routes require either the active server-side HttpOnly session cookie or a verified
 *   Firebase Super Admin Bearer token, and enforce CSRF token checks on state-changing requests.
 * - Gateway requests use ONLY `VPS_GATEWAY_CLIENT_TOKEN` over HTTPS and require explicit `metrics:read` scope.
 * - Master Secret (`VPS_AGENT_SECRET`) is never used for telemetry and never returned to the browser.
 */
export function createVpsProxyRouter(deps: VpsProxyRouterDeps = {}) {
  const router = Router();
  const requireSuperAdminGate = createRequireSuperAdmin(deps.authDeps);
  const requireVpsSession = createRequireVpsAdminSession(deps.authDeps);
  const gwOpts = deps.gatewayOptions;

  // 1. Establish secure server-side Admin VPS session (HttpOnly cookie + CSRF token)
  router.post('/session', requireSuperAdminGate, (req: VpsSessionRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const csrf = verifyCsrfProtection(req, null, { requireSessionToken: false });
    if (!csrf.ok) {
      return res.status(403).json({
        success: false,
        error: csrf.error || 'CSRF check failed.',
        code: 'CSRF_VALIDATION_FAILED',
      });
    }

    const existingId = extractVpsSessionIdFromRequest(req);
    if (existingId) {
      destroyVpsAdminSession(existingId);
    }

    const session = createVpsAdminSession({
      uid: req.superAdmin!.uid,
      email: req.superAdmin!.email,
    });
    setVpsSessionCookie(res, session.id, req, 3600);

    recordAudit(req, {
      targetType: 'session',
      targetId: session.uid,
      targetName: 'Admin VPS Session',
      action: 'session_create',
      status: 'success',
      message: 'Established server-side HttpOnly Admin VPS session with CSRF protection.',
    });

    return res.json({
      success: true,
      data: {
        authenticated: true,
        uid: session.uid,
        email: session.email,
        csrfToken: session.csrfToken,
        expiresAt: new Date(session.expiresAt).toISOString(),
      },
    });
  });

  // 2. Terminate server-side Admin VPS session immediately on logout
  router.post('/session/logout', requireVpsSession, (req: VpsSessionRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cookieId = extractVpsSessionIdFromRequest(req);
    if (cookieId) {
      destroyVpsAdminSession(cookieId);
    }
    if (req.vpsSession?.id) {
      destroyVpsAdminSession(req.vpsSession.id);
    }
    clearVpsSessionCookie(res, req);

    recordAudit(req, {
      targetType: 'session',
      targetId: req.superAdmin?.uid || 'unknown',
      targetName: 'Admin VPS Session',
      action: 'session_logout',
      status: 'success',
      message: 'Terminated server-side Admin VPS session.',
    });

    return res.json({
      success: true,
      data: {
        terminated: true,
      },
    });
  });

  // 3. Live Gateway status + identity + metrics:read authorization check
  const handleStatusOrCheck = async (req: VpsSessionRequest, res: Response, actionName: string) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getVpsGatewayConfig(gwOpts?.env, {
      allowLoopbackForTest: gwOpts?.allowLoopbackForTest,
    });

    if (!cfg.configured) {
      const missingList =
        cfg.missingSecrets.length > 0
          ? cfg.missingSecrets.join(' and ')
          : 'VPS_GATEWAY_URL and VPS_GATEWAY_CLIENT_TOKEN';
      const configError =
        cfg.urlError ||
        `Server configuration error: missing required server-side secret(s): ${missingList}. Configure them in the server runtime environment.`;
      recordAudit(req, {
        targetType: 'agent',
        targetId: 'gateway',
        targetName: 'AnOvA Core Gateway',
        action: actionName,
        status: 'denied',
        message: configError,
      });
      return res.status(503).json({
        success: false,
        configured: false,
        connected: false,
        code: cfg.urlValid ? 'UNCONFIGURED' : 'INVALID_GATEWAY_URL',
        data: {
          configured: false,
          connected: false,
          gatewayUrl: cfg.gatewayUrlConfigured ? `${cfg.gatewayUrl}${VPS_GATEWAY_BASE_PATH}` : undefined,
          gatewayReachable: false,
          authenticated: false,
          revokedOrInvalid: false,
          clientId: null,
          clientName: null,
          scopes: [],
          requiredScope: VPS_METRICS_READ_SCOPE,
          metricsAuthorized: false,
          sessionActive: Boolean(req.vpsSession),
          readOnly: true,
          dockerDisabled: true,
          code: cfg.urlValid ? 'UNCONFIGURED' : 'INVALID_GATEWAY_URL',
          message: configError,
        },
        error: configError,
      });
    }

    const metricsRes = await fetchGatewayReadOnlyMetrics(gwOpts);
    const payload = buildGatewayStatusPayload(req, cfg, metricsRes);

    if (metricsRes.code === 'TOKEN_INVALID_OR_REVOKED') {
      recordAudit(req, {
        targetType: 'agent',
        targetId: 'gateway',
        targetName: 'AnOvA Core Gateway',
        action: actionName,
        status: 'denied',
        message: metricsRes.error || 'Gateway token invalid or revoked.',
      });
      return res.status(401).json({
        success: false,
        code: metricsRes.code,
        data: payload,
        error: metricsRes.error || 'Gateway client credential was rejected or revoked.',
      });
    }

    if (metricsRes.code === 'SCOPE_MISSING_METRICS_READ') {
      recordAudit(req, {
        targetType: 'agent',
        targetId: 'gateway',
        targetName: 'AnOvA Core Gateway',
        action: actionName,
        status: 'denied',
        message: 'Gateway credential verified with identity scope only; metrics:read scope missing.',
      });
      return res.status(403).json({
        success: false,
        code: metricsRes.code,
        data: payload,
        error:
          metricsRes.error ||
          'Gateway credential has identity scope only. Explicit metrics:read scope is required.',
      });
    }

    if (!metricsRes.ok) {
      return res.status(502).json({
        success: false,
        code: metricsRes.code,
        data: payload,
        error: metricsRes.error || 'AnOvA Core Gateway verification failed.',
      });
    }

    return res.json({
      success: true,
      data: payload,
    });
  };

  router.get('/status', requireVpsSession, (req: VpsSessionRequest, res: Response) =>
    handleStatusOrCheck(req, res, 'status')
  );

  router.get('/agent/check', requireVpsSession, (req: VpsSessionRequest, res: Response) =>
    handleStatusOrCheck(req, res, 'agent_check_get')
  );

  router.post('/agent/check', requireVpsSession, (req: VpsSessionRequest, res: Response) =>
    handleStatusOrCheck(req, res, 'agent_check_post')
  );

  // 4. Strictly read-only, scope-enforced (`metrics:read`) approved telemetry
  router.get('/metrics', requireVpsSession, async (req: VpsSessionRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const metricsRes = await fetchGatewayReadOnlyMetrics(gwOpts);

    if (metricsRes.code === 'UNCONFIGURED' || metricsRes.code === 'INVALID_GATEWAY_URL') {
      return res.status(503).json({
        success: false,
        configured: false,
        connected: false,
        code: metricsRes.code,
        error: metricsRes.error,
      });
    }

    if (metricsRes.code === 'TOKEN_INVALID_OR_REVOKED') {
      return res.status(401).json({
        success: false,
        configured: true,
        connected: false,
        code: metricsRes.code,
        error: metricsRes.error,
      });
    }

    if (metricsRes.code === 'SCOPE_MISSING_METRICS_READ') {
      recordAudit(req, {
        targetType: 'agent',
        targetId: 'metrics',
        targetName: 'VPS Metrics',
        action: 'GET /metrics',
        status: 'denied',
        message: 'Denied metrics request: credential lacks explicit metrics:read scope.',
      });
      return res.status(403).json({
        success: false,
        configured: true,
        connected: false,
        code: metricsRes.code,
        scopes: metricsRes.identity.scopes,
        requiredScope: VPS_METRICS_READ_SCOPE,
        error: metricsRes.error,
      });
    }

    if (!metricsRes.ok || !metricsRes.telemetry) {
      return res.status(502).json({
        success: false,
        configured: true,
        connected: false,
        code: metricsRes.code,
        error: metricsRes.error || 'Unable to fetch approved telemetry from AnOvA Core Gateway.',
      });
    }

    return res.json({
      success: true,
      readOnly: true,
      data: adaptApprovedTelemetry(metricsRes.telemetry),
    });
  });

  // 5. Read-only PM2 process & allowlisted service telemetry (requires metrics:read)
  router.get('/services', requireVpsSession, async (req: VpsSessionRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const metricsRes = await fetchGatewayReadOnlyMetrics(gwOpts);

    if (metricsRes.code === 'UNCONFIGURED' || metricsRes.code === 'INVALID_GATEWAY_URL') {
      return res.status(503).json({
        success: false,
        configured: false,
        connected: false,
        code: metricsRes.code,
        error: metricsRes.error,
      });
    }

    if (metricsRes.code === 'TOKEN_INVALID_OR_REVOKED') {
      return res.status(401).json({
        success: false,
        code: metricsRes.code,
        error: metricsRes.error,
      });
    }

    if (metricsRes.code === 'SCOPE_MISSING_METRICS_READ') {
      return res.status(403).json({
        success: false,
        code: metricsRes.code,
        error: metricsRes.error,
      });
    }

    if (!metricsRes.ok || !metricsRes.telemetry) {
      return res.status(502).json({
        success: false,
        code: metricsRes.code,
        error: metricsRes.error || 'Unable to fetch PM2 telemetry from AnOvA Core Gateway.',
      });
    }

    return res.json({
      success: true,
      readOnly: true,
      pm2: metricsRes.telemetry.pm2,
      data: adaptPm2Services(metricsRes.telemetry),
    });
  });

  // 6. Strictly disabled lifecycle mutations & Docker controls (Read-Only enforcement)
  router.post(
    '/services/:action(start|stop|restart)',
    requireVpsSession,
    (req: VpsSessionRequest, res: Response) => {
      const action = (req.params.action || '').trim().toLowerCase();
      const serviceKey = String(req.body?.serviceKey || req.body?.service || '').trim();
      if (!ALLOWLISTED_ACTIONS.has(action) || !ALLOWLISTED_SERVICES.has(serviceKey)) {
        return res.status(400).json({
          success: false,
          error: 'Service key or lifecycle action is not allowlisted.',
        });
      }
      return respondReadOnlyBlocked(req, res, 'service', serviceKey, action);
    }
  );

  router.post(
    '/services/:serviceKey/:action',
    requireVpsSession,
    (req: VpsSessionRequest, res: Response) => {
      const serviceKey = (req.params.serviceKey || '').trim();
      const action = (req.params.action || '').trim().toLowerCase();
      if (!ALLOWLISTED_SERVICES.has(serviceKey) || !ALLOWLISTED_ACTIONS.has(action)) {
        return res.status(400).json({
          success: false,
          error: 'Service key or lifecycle action is not allowlisted.',
        });
      }
      return respondReadOnlyBlocked(req, res, 'service', serviceKey, action);
    }
  );

  router.get('/containers', requireVpsSession, async (_req: VpsSessionRequest, res: Response) => {
    const identity = await verifyGatewayIdentity(gwOpts);
    if (!identity.configured) {
      return res.status(503).json({
        success: false,
        configured: false,
        connected: false,
        readOnly: true,
        dockerDisabled: true,
        data: [],
        error: identity.error,
      });
    }
    if (identity.revokedOrInvalid) {
      return res.status(401).json({
        success: false,
        code: identity.code,
        readOnly: true,
        dockerDisabled: true,
        data: [],
        error: identity.error,
      });
    }
    return res.json({
      success: true,
      readOnly: true,
      dockerDisabled: true,
      data: [],
    });
  });

  router.get('/containers/:id', requireVpsSession, (req: VpsSessionRequest, res: Response) => {
    const id = (req.params.id || '').trim();
    if (!SAFE_CONTAINER_ID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid container ID.' });
    }
    return respondReadOnlyBlocked(req, res, 'container', id, 'inspect');
  });

  router.get('/containers/:id/logs', requireVpsSession, (req: VpsSessionRequest, res: Response) => {
    const id = (req.params.id || '').trim();
    if (!SAFE_CONTAINER_ID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid container ID.' });
    }
    return respondReadOnlyBlocked(req, res, 'container', id, 'view_logs');
  });

  router.post(
    '/containers/:id/:action',
    requireVpsSession,
    (req: VpsSessionRequest, res: Response) => {
      const id = (req.params.id || '').trim();
      const action = (req.params.action || '').trim().toLowerCase();
      if (!SAFE_CONTAINER_ID_REGEX.test(id) || !ALLOWLISTED_ACTIONS.has(action)) {
        return res.status(400).json({ success: false, error: 'Invalid container ID or action.' });
      }
      return respondReadOnlyBlocked(req, res, 'container', id, action);
    }
  );

  router.all('/docker/*', requireVpsSession, (req: VpsSessionRequest, res: Response) => {
    return respondReadOnlyBlocked(req, res, 'container', req.path, req.method);
  });

  router.get('/audit-logs', requireVpsSession, (_req: VpsSessionRequest, res: Response) => {
    return res.json({
      success: true,
      readOnly: true,
      data: serverAuditBuffer,
    });
  });

  router.use(requireVpsSession, (_req: VpsSessionRequest, res: Response) => {
    return res.status(404).json({
      success: false,
      error: 'Unknown VPS Gateway endpoint.',
    });
  });

  return router;
}

export const vpsProxyRouter = createVpsProxyRouter();
