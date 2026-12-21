import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createVpsProxyRouter } from '../server/routes/vpsProxy.ts';
import {
  clearAllVpsAdminSessions,
  VPS_SESSION_COOKIE_NAME,
} from '../server/vps/gatewaySession.ts';
import {
  getVpsGatewayConfig,
  sanitizeApprovedTelemetry,
  validateGatewayBaseUrl,
} from '../server/vps/gatewayClient.ts';

interface MockGatewayState {
  tokens: Record<
    string,
    {
      clientId: string;
      name: string;
      scopes: string[];
      revoked: boolean;
    }
  >;
  metricsCalls: number;
  lastAuthHeader: string | null;
}

function createMockGatewayServer(state: MockGatewayState) {
  const app = express();

  const authenticate = (req: express.Request, res: express.Response) => {
    const auth = String(req.headers.authorization || '');
    state.lastAuthHeader = auth;
    if (!auth.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized' });
      return null;
    }
    const token = auth.slice('Bearer '.length).trim();
    const record = state.tokens[token];
    if (!record || record.revoked) {
      res.status(401).json({ error: 'Invalid or revoked client token' });
      return null;
    }
    return record;
  };

  app.get('/gateway/me', (req, res) => {
    const client = authenticate(req, res);
    if (!client) return;
    res.json({
      id: client.clientId,
      name: client.name,
      scopes: client.scopes,
    });
  });

  app.get('/gateway/metrics', (req, res) => {
    state.metricsCalls += 1;
    const client = authenticate(req, res);
    if (!client) return;
    if (!client.scopes.includes('metrics:read')) {
      return res.status(403).json({ error: 'Missing required scope: metrics:read' });
    }

    // Intentionally inject forbidden sensitive fields to prove allowlist filtering strips them!
    return res.json({
      timestamp: '2026-12-18T11:30:00.000Z',
      cpu: { percent: 24.5, cores: 4 },
      memory: { usedBytes: 2_147_483_648, totalBytes: 8_589_934_592, percent: 25.0 },
      disk: {
        usedBytes: 42_949_672_960,
        totalBytes: 107_374_182_400,
        availableBytes: 64_424_509_440,
        percent: 40.0,
      },
      uptimeSeconds: 172800,
      nodeVersion: 'v22.14.0',
      pm2: [
        {
          id: 0,
          name: 'anova-monitor-agent',
          status: 'online',
          pm2_env: { VPS_AGENT_SECRET: 'LEAKED_SECRET_MUST_BE_STRIPPED' },
        },
        {
          id: 1,
          name: 'anivault-api',
          status: 'online',
        },
      ],
      // Forbidden fields that must NEVER pass through
      env: { VPS_AGENT_SECRET: 'LEAKED_ENV_SECRET', DB_PASS: 'top-secret' },
      secrets: ['should-never-appear'],
      commandOutput: 'root:x:0:0:root:/root:/bin/bash',
      filesystem: ['/etc/shadow', '/root/.ssh/id_rsa'],
    });
  });

  return app;
}

async function startServer(app: express.Express): Promise<{
  server: http.Server;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const SUPER_ADMIN_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJGYUVmQUxZcGJLYzhwanpCdjFoZGhpaXhIYjIyIn0.superadminsig';
const REGULAR_USER_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJub24tYWRtaW4tdWlkLTEyMyJ9.regularusersig';

function buildTestApp(gatewayBaseUrl: string, envOverrides: NodeJS.ProcessEnv) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());

  const router = createVpsProxyRouter({
    authDeps: {
      isConfigured: () => true,
      verifyToken: async (token: string) => {
        if (token === SUPER_ADMIN_JWT) {
          return {
            uid: 'FaEfALYpbKc8pjzBv1hdhiixHb22',
            email: 'mdido406@gmail.com',
            email_verified: true,
            auth_time: Math.floor(Date.now() / 1000),
          };
        }
        if (token === REGULAR_USER_JWT) {
          return {
            uid: 'non-admin-uid-123',
            email: 'user@example.com',
            email_verified: true,
            auth_time: Math.floor(Date.now() / 1000),
          };
        }
        throw new Error('Invalid Firebase ID token');
      },
      isSuperAdmin: (uid?: string | null) => uid === 'FaEfALYpbKc8pjzBv1hdhiixHb22',
      isSuperAdminEmailMatch: () => true,
    },
    gatewayOptions: {
      allowLoopbackForTest: true,
      env: {
        VPS_GATEWAY_URL: gatewayBaseUrl,
        ...envOverrides,
      },
    },
  });

  app.use('/api/vps', router);
  return app;
}

function extractSessionCookie(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const firstPart = setCookieHeader.split(';')[0];
  assert.ok(firstPart.startsWith(`${VPS_SESSION_COOKIE_NAME}=`), 'Expected anova_vps_session cookie');
  return firstPart;
}

test('1. Unauthenticated requests to /api/vps/* return 401 and non-Super-Admin returns 403', async () => {
  clearAllVpsAdminSessions();
  const gwState: MockGatewayState = { tokens: {}, metricsCalls: 0, lastAuthHeader: null };
  const gw = await startServer(createMockGatewayServer(gwState));
  const appSrv = await startServer(
    buildTestApp(gw.baseUrl, { VPS_GATEWAY_CLIENT_TOKEN: 'tok-metrics' })
  );

  try {
    for (const ep of ['/api/vps/status', '/api/vps/metrics', '/api/vps/services', '/api/vps/containers']) {
      const res = await fetch(`${appSrv.baseUrl}${ep}`);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${ep}`);
    }

    const postCheck = await fetch(`${appSrv.baseUrl}/api/vps/agent/check`, { method: 'POST' });
    assert.equal(postCheck.status, 401);

    const nonAdmin = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Authorization: `Bearer ${REGULAR_USER_JWT}` },
    });
    assert.equal(nonAdmin.status, 403);
    assert.equal(gwState.metricsCalls, 0);
  } finally {
    await appSrv.close();
    await gw.close();
  }
});

test('2. Invalid client token returns 401 and never leaks secrets', async () => {
  clearAllVpsAdminSessions();
  const MASTER_SECRET = 'MASTER_SECRET_NEVER_EXPOSE_88421';
  const BAD_CLIENT_TOKEN = 'invalid-gateway-client-token-9911';

  const gwState: MockGatewayState = {
    tokens: {
      'valid-metrics-token': {
        clientId: 'cli-1',
        name: 'anova-admin-metrics',
        scopes: ['identity', 'metrics:read'],
        revoked: false,
      },
    },
    metricsCalls: 0,
    lastAuthHeader: null,
  };
  const gw = await startServer(createMockGatewayServer(gwState));
  const appSrv = await startServer(
    buildTestApp(gw.baseUrl, {
      VPS_GATEWAY_CLIENT_TOKEN: BAD_CLIENT_TOKEN,
      VPS_AGENT_SECRET: MASTER_SECRET,
    })
  );

  try {
    const res = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Authorization: `Bearer ${SUPER_ADMIN_JWT}` },
    });
    const text = await res.text();
    assert.equal(res.status, 401);
    const json = JSON.parse(text);
    assert.equal(json.code, 'TOKEN_INVALID_OR_REVOKED');
    assert.equal(text.includes(MASTER_SECRET), false, 'Master secret leaked in response');
    assert.equal(text.includes(BAD_CLIENT_TOKEN), false, 'Client token leaked in response');
    assert.notEqual(gwState.lastAuthHeader, `Bearer ${MASTER_SECRET}`);
    assert.equal(gwState.metricsCalls, 0);
  } finally {
    await appSrv.close();
    await gw.close();
  }
});

test('3. Identity-only token CANNOT access metrics or services (returns 403 SCOPE_MISSING_METRICS_READ)', async () => {
  clearAllVpsAdminSessions();
  const IDENTITY_TOKEN = 'identity-only-client-token-abc';
  const gwState: MockGatewayState = {
    tokens: {
      [IDENTITY_TOKEN]: {
        clientId: 'cli-identity',
        name: 'existing-identity-client',
        scopes: ['identity'],
        revoked: false,
      },
    },
    metricsCalls: 0,
    lastAuthHeader: null,
  };
  const gw = await startServer(createMockGatewayServer(gwState));
  const appSrv = await startServer(
    buildTestApp(gw.baseUrl, { VPS_GATEWAY_CLIENT_TOKEN: IDENTITY_TOKEN })
  );

  try {
    const metricsRes = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Authorization: `Bearer ${SUPER_ADMIN_JWT}` },
    });
    assert.equal(metricsRes.status, 403);
    const metricsJson = await metricsRes.json();
    assert.equal(metricsJson.code, 'SCOPE_MISSING_METRICS_READ');
    assert.deepEqual(metricsJson.scopes, ['identity']);

    const statusRes = await fetch(`${appSrv.baseUrl}/api/vps/status`, {
      headers: { Authorization: `Bearer ${SUPER_ADMIN_JWT}` },
    });
    assert.equal(statusRes.status, 403);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.data.authenticated, true);
    assert.equal(statusJson.data.metricsAuthorized, false);
    assert.equal(statusJson.data.connected, false);
    // Must have rejected before ever hitting /gateway/metrics!
    assert.equal(gwState.metricsCalls, 0);
  } finally {
    await appSrv.close();
    await gw.close();
  }
});

test('4 & 5. metrics:read token returns ONLY approved telemetry, strips sensitive fields, and loses access immediately on revocation', async () => {
  clearAllVpsAdminSessions();
  const METRICS_TOKEN = 'scoped-metrics-read-token-xyz';
  const MASTER_SECRET = 'MASTER_SECRET_DO_NOT_LEAK_7731';

  const gwState: MockGatewayState = {
    tokens: {
      [METRICS_TOKEN]: {
        clientId: 'cli-metrics',
        name: 'anova-admin-metrics',
        scopes: ['identity', 'metrics:read'],
        revoked: false,
      },
    },
    metricsCalls: 0,
    lastAuthHeader: null,
  };
  const gw = await startServer(createMockGatewayServer(gwState));
  const appSrv = await startServer(
    buildTestApp(gw.baseUrl, {
      VPS_GATEWAY_CLIENT_TOKEN: METRICS_TOKEN,
      VPS_AGENT_SECRET: MASTER_SECRET,
    })
  );

  try {
    // Authorized read-only telemetry request
    const res1 = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Authorization: `Bearer ${SUPER_ADMIN_JWT}` },
    });
    assert.equal(res1.status, 200);
    const raw1 = await res1.text();
    assert.equal(raw1.includes(MASTER_SECRET), false);
    assert.equal(raw1.includes(METRICS_TOKEN), false);
    assert.equal(raw1.includes('LEAKED_ENV_SECRET'), false);
    assert.equal(raw1.includes('LEAKED_SECRET_MUST_BE_STRIPPED'), false);
    assert.equal(raw1.includes('/etc/shadow'), false);
    assert.equal(raw1.includes('root:x:0:0'), false);

    const json1 = JSON.parse(raw1);
    assert.equal(json1.success, true);
    assert.equal(json1.readOnly, true);
    assert.equal(json1.data.cpu.usagePercent, 24.5);
    assert.equal(json1.data.memory.usagePercent, 25);
    assert.equal(json1.data.disk.usagePercent, 40);
    assert.equal(json1.data.uptimeSeconds, 172800);
    assert.equal(json1.data.nodeVersion, 'v22.14.0');
    assert.deepEqual(json1.data.pm2, [
      { id: 0, name: 'anova-monitor-agent', status: 'online' },
      { id: 1, name: 'anivault-api', status: 'online' },
    ]);
    assert.equal('env' in json1.data, false);
    assert.equal('secrets' in json1.data, false);
    assert.equal('commandOutput' in json1.data, false);
    assert.equal('filesystem' in json1.data, false);

    // Revoke token on Gateway: next request MUST immediately lose access (401)
    gwState.tokens[METRICS_TOKEN].revoked = true;
    const res2 = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Authorization: `Bearer ${SUPER_ADMIN_JWT}` },
    });
    assert.equal(res2.status, 401);
    const json2 = await res2.json();
    assert.equal(json2.code, 'TOKEN_INVALID_OR_REVOKED');
  } finally {
    await appSrv.close();
    await gw.close();
  }
});

test('6, 7 & 8. HttpOnly Admin session, CSRF protection, immediate logout termination, and Docker/PM2 read-only 403 locks', async () => {
  clearAllVpsAdminSessions();
  const METRICS_TOKEN = 'scoped-metrics-session-token';
  const gwState: MockGatewayState = {
    tokens: {
      [METRICS_TOKEN]: {
        clientId: 'cli-sess',
        name: 'anova-admin-metrics',
        scopes: ['identity', 'metrics:read'],
        revoked: false,
      },
    },
    metricsCalls: 0,
    lastAuthHeader: null,
  };
  const gw = await startServer(createMockGatewayServer(gwState));
  const appSrv = await startServer(
    buildTestApp(gw.baseUrl, { VPS_GATEWAY_CLIENT_TOKEN: METRICS_TOKEN })
  );

  try {
    // CSRF check on session creation: missing X-Requested-With fails with 403
    const badOriginSession = await fetch(`${appSrv.baseUrl}/api/vps/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SUPER_ADMIN_JWT}`,
        Origin: 'https://evil.example.com',
        'X-Requested-With': 'AnOvA-Admin-VPS',
      },
    });
    assert.equal(badOriginSession.status, 403);

    // Valid session creation sets HttpOnly cookie and returns CSRF token
    const sessionRes = await fetch(`${appSrv.baseUrl}/api/vps/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SUPER_ADMIN_JWT}`,
        'X-Requested-With': 'AnOvA-Admin-VPS',
      },
    });
    assert.equal(sessionRes.status, 200);
    const setCookie = sessionRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('HttpOnly'), 'Cookie must be HttpOnly');
    const cookieHeader = extractSessionCookie(setCookie);
    const sessionJson = await sessionRes.json();
    const csrfToken = sessionJson.data.csrfToken as string;
    assert.ok(csrfToken && csrfToken.length >= 24);

    // Cookie-only GET /api/vps/metrics works without sending Firebase Bearer again
    const metricsViaCookie = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(metricsViaCookie.status, 200);

    // POST /api/vps/agent/check WITHOUT CSRF token MUST be rejected (403)
    const missingCsrf = await fetch(`${appSrv.baseUrl}/api/vps/agent/check`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
      },
    });
    assert.equal(missingCsrf.status, 403);
    assert.equal((await missingCsrf.json()).code, 'CSRF_VALIDATION_FAILED');

    // POST /api/vps/agent/check WITH valid CSRF token succeeds (200)
    const validCsrf = await fetch(`${appSrv.baseUrl}/api/vps/agent/check`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(validCsrf.status, 200);

    // Docker & PM2 mutation endpoints MUST return 403 readOnly even with valid session + CSRF
    const dockerRestart = await fetch(`${appSrv.baseUrl}/api/vps/containers/web-1/restart`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(dockerRestart.status, 403);
    assert.equal((await dockerRestart.json()).readOnly, true);

    const pm2Restart = await fetch(`${appSrv.baseUrl}/api/vps/services/anivault-api/restart`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(pm2Restart.status, 403);

    const dockerExec = await fetch(`${appSrv.baseUrl}/api/vps/docker/exec`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(dockerExec.status, 403);

    // Logout terminates server-side session immediately
    const logoutRes = await fetch(`${appSrv.baseUrl}/api/vps/session/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'AnOvA-Admin-VPS',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(logoutRes.status, 200);

    // Reusing the old cookie after logout MUST return 401
    const afterLogout = await fetch(`${appSrv.baseUrl}/api/vps/metrics`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(afterLogout.status, 401);
    assert.equal((await afterLogout.json()).code, 'SESSION_TERMINATED');
  } finally {
    await appSrv.close();
    await gw.close();
  }
});

test('9. HTTPS URL validation blocks HTTP, private IPs, metadata endpoints, and Master Secret fallback', () => {
  assert.equal(validateGatewayBaseUrl('https://agent.anova.cc.cd').valid, true);
  assert.equal(validateGatewayBaseUrl('https://agent.anova.cc.cd/gateway').normalized, 'https://agent.anova.cc.cd');
  assert.equal(validateGatewayBaseUrl('http://agent.anova.cc.cd').valid, false);
  assert.equal(validateGatewayBaseUrl('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateGatewayBaseUrl('https://127.0.0.1:4100').valid, false);
  assert.equal(validateGatewayBaseUrl('https://user:pass@agent.anova.cc.cd').valid, false);

  // Even when VPS_AGENT_SECRET is present, config MUST NOT fall back to Master Secret
  const cfg = getVpsGatewayConfig({
    VPS_GATEWAY_URL: 'https://agent.anova.cc.cd',
    VPS_AGENT_SECRET: 'MASTER_SECRET_ONLY',
  });
  assert.equal(cfg.configured, false);
  assert.equal(cfg.clientToken, '');
  assert.deepEqual(cfg.missingSecrets, ['VPS_GATEWAY_CLIENT_TOKEN']);

  // Missing VPS_GATEWAY_URL must also be flagged as unconfigured with clear missingSecrets
  const missingUrlCfg = getVpsGatewayConfig({
    VPS_GATEWAY_CLIENT_TOKEN: 'some-token',
  });
  assert.equal(missingUrlCfg.configured, false);
  assert.deepEqual(missingUrlCfg.missingSecrets, ['VPS_GATEWAY_URL']);

  // Both secrets present enables configured=true
  const bothCfg = getVpsGatewayConfig({
    VPS_GATEWAY_URL: 'https://agent.anova.cc.cd',
    VPS_GATEWAY_CLIENT_TOKEN: 'some-token',
  });
  assert.equal(bothCfg.configured, true);
  assert.deepEqual(bothCfg.missingSecrets, []);

  // Sanitizer drops unknown/sensitive fields
  const sanitized = sanitizeApprovedTelemetry({
    cpu: { percent: 12, cores: 2 },
    memory: { usedBytes: 100, totalBytes: 200, percent: 50 },
    disk: { usedBytes: 10, totalBytes: 100, percent: 10 },
    uptimeSeconds: 500,
    nodeVersion: 'v20.11.1',
    pm2: [{ id: 2, name: 'anova', status: 'online', secret: 'nope' }],
    env: { SECRET: 'nope' },
  });
  assert.ok(sanitized);
  assert.deepEqual(Object.keys(sanitized!).sort(), [
    'cpu',
    'disk',
    'memory',
    'nodeVersion',
    'pm2',
    'timestamp',
    'uptimeSeconds',
  ]);
});

test('10. Live deployed Gateway https://agent.anova.cc.cd rejects unauthenticated access over validated HTTPS', async () => {
  const meRes = await fetch('https://agent.anova.cc.cd/gateway/me', {
    headers: { Accept: 'application/json' },
  });
  assert.equal(meRes.status, 401, 'Live Gateway /gateway/me must reject unauthenticated requests with 401');

  const metricsRes = await fetch('https://agent.anova.cc.cd/metrics', {
    headers: { Accept: 'application/json' },
  });
  assert.equal(metricsRes.status, 401, 'Live Gateway /metrics must reject unauthenticated requests with 401');
});

test('11. Frontend source contains zero Master Secret / Gateway Client Token values and TLS validation is never disabled', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx|html)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  for (const file of walk(srcRoot)) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('VITE_VPS_AGENT_SECRET'),
      false,
      `Forbidden VITE_VPS_AGENT_SECRET found in ${file}`
    );
    assert.equal(
      content.includes('VITE_VPS_GATEWAY_CLIENT_TOKEN'),
      false,
      `Forbidden VITE_VPS_GATEWAY_CLIENT_TOKEN found in ${file}`
    );
    assert.equal(
      content.includes('NODE_TLS_REJECT_UNAUTHORIZED'),
      false,
      `TLS bypass found in ${file}`
    );
  }

  const vpsBackendFiles = [
    path.resolve(process.cwd(), 'server.ts'),
    path.resolve(process.cwd(), 'server/routes/vpsProxy.ts'),
    ...walk(path.resolve(process.cwd(), 'server/vps')),
  ];
  for (const file of vpsBackendFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('NODE_TLS_REJECT_UNAUTHORIZED'),
      false,
      `TLS bypass found in ${file}`
    );
    assert.equal(
      content.includes('rejectUnauthorized: false'),
      false,
      `TLS rejectUnauthorized:false found in ${file}`
    );
  }
});
