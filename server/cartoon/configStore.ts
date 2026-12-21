import fs from 'fs';
import path from 'path';
import { validateExternalHttpUrlSync } from '../core/urlSecurity.ts';
import type { CartoonProviderConfig, CartoonProviderId } from './types.ts';

const CONFIG_FILE_PATH = path.resolve(process.cwd(), '.anova-cartoon-config.json');

const DEFAULT_CONFIG: CartoonProviderConfig = {
  enabled: false, // STRICT REQUIREMENT: Default OFF until configured & enabled by admin
  activeProvider: 'expert_chainsaw',
  workerApiUrl: '',
  kartoonsBaseUrl: '',
  bingeApiEnabled: false,
  updatedAt: null,
  updatedBy: null,
};

let cachedConfig: CartoonProviderConfig | null = null;

function sanitizeProviderId(value: unknown): CartoonProviderId {
  return value === 'kartoons' ? 'kartoons' : 'expert_chainsaw';
}

function parseEnvBoolean(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback;
  const norm = value.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on';
}

function loadConfigFromDisk(): CartoonProviderConfig {
  const envDefaults: CartoonProviderConfig = {
    enabled: parseEnvBoolean(process.env.CARTOON_PROVIDER_ENABLED, false),
    activeProvider: sanitizeProviderId(process.env.CARTOON_ACTIVE_PROVIDER),
    workerApiUrl: (process.env.CARTOON_WORKER_API_URL || '').trim().replace(/\/+$/, ''),
    kartoonsBaseUrl: (process.env.KARTOONS_API_BASE_URL || '').trim().replace(/\/+$/, ''),
    bingeApiEnabled: parseEnvBoolean(process.env.CARTOON_BINGEAPI_ENABLED, false),
    updatedAt: null,
    updatedBy: null,
  };

  try {
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf8'));
      if (raw && typeof raw === 'object') {
        return {
          enabled: typeof raw.enabled === 'boolean' ? raw.enabled : envDefaults.enabled,
          activeProvider: sanitizeProviderId(raw.activeProvider ?? envDefaults.activeProvider),
          workerApiUrl:
            typeof raw.workerApiUrl === 'string'
              ? raw.workerApiUrl.trim().replace(/\/+$/, '')
              : envDefaults.workerApiUrl,
          kartoonsBaseUrl:
            typeof raw.kartoonsBaseUrl === 'string'
              ? raw.kartoonsBaseUrl.trim().replace(/\/+$/, '')
              : envDefaults.kartoonsBaseUrl,
          bingeApiEnabled: typeof raw.bingeApiEnabled === 'boolean' ? raw.bingeApiEnabled : envDefaults.bingeApiEnabled,
          updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
          updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
        };
      }
    }
  } catch {
    // Fall back safely to defaults if config file is unreadable
  }

  return { ...DEFAULT_CONFIG, ...envDefaults };
}

export function getCartoonConfig(): CartoonProviderConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfigFromDisk();
  }
  return { ...cachedConfig };
}

export function resetCartoonConfigCache(): void {
  cachedConfig = null;
}

export function updateCartoonConfig(
  patch: Partial<Pick<CartoonProviderConfig, 'enabled' | 'activeProvider' | 'workerApiUrl' | 'kartoonsBaseUrl' | 'bingeApiEnabled'>>,
  actorEmail: string | null = null
): { ok: true; config: CartoonProviderConfig } | { ok: false; error: string } {
  const current = getCartoonConfig();

  let nextWorkerUrl = current.workerApiUrl;
  if (typeof patch.workerApiUrl === 'string') {
    const trimmed = patch.workerApiUrl.trim().replace(/\/+$/, '');
    if (trimmed) {
      const check = validateExternalHttpUrlSync(trimmed);
      if (!check.ok) {
        return { ok: false, error: `Invalid Cartoon Worker API URL: ${check.reason || 'blocked URL'}` };
      }
    }
    nextWorkerUrl = trimmed;
  }

  let nextKartoonsUrl = current.kartoonsBaseUrl;
  if (typeof patch.kartoonsBaseUrl === 'string') {
    const trimmed = patch.kartoonsBaseUrl.trim().replace(/\/+$/, '');
    if (trimmed) {
      const check = validateExternalHttpUrlSync(trimmed);
      if (!check.ok) {
        return { ok: false, error: `Invalid Kartoons API Base URL: ${check.reason || 'blocked URL'}` };
      }
    }
    nextKartoonsUrl = trimmed;
  }

  const next: CartoonProviderConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    activeProvider: patch.activeProvider ? sanitizeProviderId(patch.activeProvider) : current.activeProvider,
    workerApiUrl: nextWorkerUrl,
    kartoonsBaseUrl: nextKartoonsUrl,
    bingeApiEnabled: typeof patch.bingeApiEnabled === 'boolean' ? patch.bingeApiEnabled : current.bingeApiEnabled,
    updatedAt: Date.now(),
    updatedBy: actorEmail,
  };

  cachedConfig = next;
  try {
    // Persist ONLY non-secret configuration fields
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // In read-only container environments, keep updated config in memory
  }

  return { ok: true, config: { ...next } };
}

/**
 * Server-side ONLY Kartoons token reader.
 * Never exposed in any HTTP response, frontend bundle, or log statement.
 */
export function getKartoonsServerTokenPolicy() {
  const rawToken = (process.env.KARTOONS_SERVER_TOKEN || '').trim();
  const tokenConfigured = rawToken.length > 0;
  const sharedServerTokenAuthorized = parseEnvBoolean(
    process.env.KARTOONS_SERVER_TOKEN_AUTHORIZED,
    false
  );

  let policyNote =
    'Kartoons does not publish a public shared server-side token license for third-party multi-user sites. Protected Kartoons streams and subtitles remain disabled unless KARTOONS_SERVER_TOKEN is set in backend env AND KARTOONS_SERVER_TOKEN_AUTHORIZED=true confirms explicit provider authorization.';

  if (tokenConfigured && sharedServerTokenAuthorized) {
    policyNote =
      'Server-side KARTOONS_SERVER_TOKEN is configured and marked explicitly authorized via backend environment variables. Token value is never exposed to clients or admins.';
  } else if (tokenConfigured && !sharedServerTokenAuthorized) {
    policyNote =
      'KARTOONS_SERVER_TOKEN is present in backend env, but KARTOONS_SERVER_TOKEN_AUTHORIZED is not set to "true". Protected Kartoons stream endpoints remain paused to prevent unauthorized credential sharing.';
  }

  return {
    tokenConfigured,
    sharedServerTokenAuthorized,
    streamsPermitted: tokenConfigured && sharedServerTokenAuthorized,
    policyNote,
  };
}

/**
 * Internal server-side accessor for the raw token (only when explicitly permitted).
 * Never return this value from any API route.
 */
export function readAuthorizedKartoonsServerToken(): string | null {
  const policy = getKartoonsServerTokenPolicy();
  if (!policy.streamsPermitted) return null;
  const rawToken = (process.env.KARTOONS_SERVER_TOKEN || '').trim();
  return rawToken || null;
}
