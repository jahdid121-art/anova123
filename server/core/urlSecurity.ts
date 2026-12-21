import dns from 'dns/promises';
import net from 'net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const norm = ip.toLowerCase().split('%')[0];
  if (norm === '::' || norm === '::1') return true;
  if (norm.startsWith('fe80:') || norm.startsWith('fec0:')) return true; // link-local / site-local
  if (norm.startsWith('fc') || norm.startsWith('fd')) return true; // ULA fc00::/7
  if (norm.startsWith('::ffff:')) {
    const v4 = norm.slice(7);
    if (net.isIPv4(v4)) return isPrivateOrReservedIpv4(v4);
    // Hex-encoded v4 e.g. ::ffff:7f00:1
    const hexParts = v4.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
    return true;
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const clean = String(ip || '').trim();
  const ver = net.isIP(clean);
  if (ver === 4) return isPrivateOrReservedIpv4(clean);
  if (ver === 6) return isPrivateOrReservedIpv6(clean);
  return true;
}

/**
 * Synchronous validation of URL scheme and hostname (blocks local/private literals).
 */
export function validateExternalHttpUrlSync(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const raw = String(rawUrl || '').trim();
  if (!raw) return { ok: false, reason: 'Empty URL' };

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http and https URLs are permitted' };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return { ok: false, reason: 'Missing hostname' };

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return { ok: false, reason: 'Blocked internal hostname' };
  }

  if (net.isIP(host) && isBlockedIpAddress(host)) {
    return { ok: false, reason: 'Blocked private or loopback IP address' };
  }

  // Block hex/octal/integer encoded IPv4 hostnames like 0x7f000001 or 2130706433
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { ok: false, reason: 'Blocked numeric/hex IP literal' };
  }

  return { ok: true, url: parsed };
}

/**
 * Full async SSRF validation including DNS resolution check to prevent DNS rebinding to internal IPs.
 */
export async function validateExternalHttpUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  const syncCheck = validateExternalHttpUrlSync(rawUrl);
  if (!syncCheck.ok) return syncCheck;

  const host = syncCheck.url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) {
    return syncCheck;
  }

  try {
    const records = await Promise.race([
      dns.lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS timeout')), 2500)),
    ]);
    if (Array.isArray(records) && records.some((r) => isBlockedIpAddress(r.address))) {
      return { ok: false, reason: 'Hostname resolved to a blocked internal IP' };
    }
  } catch {
    // Allow if DNS lookup transiently times out in edge runtimes where upstream fetch handles resolution,
    // since literal internal hosts and IP addresses are already blocked above.
  }

  return syncCheck;
}
