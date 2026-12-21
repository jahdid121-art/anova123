import fs from 'fs';
import path from 'path';

export interface PersistedProvidersConfig {
  zanixApiUrl: string;
  movieApiUrl: string;
  updatedAt: number;
}

const PROVIDERS_CONFIG_FILE = path.resolve(process.cwd(), '.anova-providers-config.json');

const DEFAULT_CONFIG: PersistedProvidersConfig = {
  zanixApiUrl: '',
  movieApiUrl: '',
  updatedAt: 0,
};

let cachedConfig: PersistedProvidersConfig | null = null;

/**
 * Validates an upstream provider base URL against SSRF / metadata / unsafe protocols.
 * Never invents or guesses IPs; only accepts explicitly provided valid HTTP(S) base URLs.
 */
export function validateProviderBaseUrl(rawUrl: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Invalid URL format. Provide a full https:// or http:// URL.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, normalized: '', error: 'Only http:// and https:// URLs are supported.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '', error: 'Embedded credentials in URL are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();

  // Block cloud metadata endpoints and link-local / unspecified addresses
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '[::]' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host.startsWith('[fe80:')
  ) {
    return {
      valid: false,
      normalized: '',
      error: 'Cloud metadata and link-local addresses are blocked for security.',
    };
  }

  // Block legacy unapproved railway/vercel mirrors
  if (/(?:^|\.)(?:railway\.app|vercel\.app)$/i.test(host)) {
    return {
      valid: false,
      normalized: '',
      error: 'Legacy unapproved mirror domains are not permitted.',
    };
  }

  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  return { valid: true, normalized };
}

export function readPersistedProvidersConfig(): PersistedProvidersConfig {
  if (cachedConfig) return { ...cachedConfig };
  try {
    if (fs.existsSync(PROVIDERS_CONFIG_FILE)) {
      const raw = fs.readFileSync(PROVIDERS_CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const zanixCheck = validateProviderBaseUrl(String(parsed.zanixApiUrl || ''));
        const movieCheck = validateProviderBaseUrl(String(parsed.movieApiUrl || ''));
        cachedConfig = {
          zanixApiUrl: zanixCheck.valid ? zanixCheck.normalized : '',
          movieApiUrl: movieCheck.valid ? movieCheck.normalized : '',
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        };
        return { ...cachedConfig };
      }
    }
  } catch (err: any) {
    console.warn('[ProvidersConfig] Failed to read persisted config:', err?.message || err);
  }
  cachedConfig = { ...DEFAULT_CONFIG };
  return { ...cachedConfig };
}

export function updatePersistedProvidersConfig(patch: {
  zanixApiUrl?: string;
  movieApiUrl?: string;
}): { ok: boolean; config: PersistedProvidersConfig; error?: string } {
  const current = readPersistedProvidersConfig();
  let nextZanix = current.zanixApiUrl;
  let nextMovie = current.movieApiUrl;

  if (patch.zanixApiUrl !== undefined) {
    const check = validateProviderBaseUrl(patch.zanixApiUrl);
    if (!check.valid) {
      return { ok: false, config: current, error: `Zanix URL: ${check.error}` };
    }
    nextZanix = check.normalized;
  }

  if (patch.movieApiUrl !== undefined) {
    const check = validateProviderBaseUrl(patch.movieApiUrl);
    if (!check.valid) {
      return { ok: false, config: current, error: `Movie API URL: ${check.error}` };
    }
    nextMovie = check.normalized;
  }

  const next: PersistedProvidersConfig = {
    zanixApiUrl: nextZanix,
    movieApiUrl: nextMovie,
    updatedAt: Date.now(),
  };

  try {
    const tmpPath = `${PROVIDERS_CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmpPath, PROVIDERS_CONFIG_FILE);
  } catch {
    fs.writeFileSync(PROVIDERS_CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  }

  cachedConfig = next;
  return { ok: true, config: { ...next } };
}

export const DEFAULT_ZANIX_API_URL = 'https://api4.anova.cc.cd';

export function getEffectiveZanixBaseUrl(): {
  url: string;
  source: 'default' | 'env' | 'admin_config' | 'unconfigured';
} {
  const envRaw = (process.env.ZANIX_API_URL || '').trim();
  if (envRaw) {
    const check = validateProviderBaseUrl(envRaw);
    if (check.valid && check.normalized) {
      return { url: check.normalized, source: 'env' };
    }
  }
  const persisted = readPersistedProvidersConfig();
  if (persisted.zanixApiUrl) {
    return { url: persisted.zanixApiUrl, source: 'admin_config' };
  }
  return { url: DEFAULT_ZANIX_API_URL, source: 'default' };
}

export function getEffectiveMovieApiBaseUrl(): {
  url: string;
  source: 'env' | 'admin_config' | 'unconfigured';
} {
  const envRaw = (process.env.MOVIE_API_URL || process.env.MOVIES_API_URL || '').trim();
  if (envRaw) {
    const check = validateProviderBaseUrl(envRaw);
    if (check.valid && check.normalized) {
      return { url: check.normalized, source: 'env' };
    }
  }
  const persisted = readPersistedProvidersConfig();
  if (persisted.movieApiUrl) {
    return { url: persisted.movieApiUrl, source: 'admin_config' };
  }
  return { url: '', source: 'unconfigured' };
}
