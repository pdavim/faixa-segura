/**
 * Outbound URL & Endpoint Safety Validator (FS-002)
 * Protects server-side fetches, inference service URLs, webhooks, and Web Push endpoints
 * from targeting loopback, private RFC1918, carrier-grade NAT, link-local, or cloud metadata hosts.
 */

export interface SafeUrlValidationOptions {
  allowHttp?: boolean;
  allowedHostSuffixes?: string[];
}

export interface SafeUrlValidationResult {
  valid: boolean;
  normalizedUrl: string;
  hostname: string;
  reasonPt?: string;
}

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
  '0.0.0.0',
  '::',
  '::1',
  '[::1]',
  '[::]',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.corp',
  '.lan',
];

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

export function isPrivateOrReservedIpOrHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (BLOCKED_EXACT_HOSTS.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx))) return true;

  // Block hexadecimal/octal single-integer IPv4 representations (e.g. 0x7f000001, 2130706433)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 127) return true; // 127.0.0.0/8 Loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local & Cloud Metadata (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // Multicast & Reserved
    return false;
  }

  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), and IPv4-mapped IPv6
  if (host.includes(':')) {
    if (host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') {
      return true;
    }
    if (host.startsWith('fc') || host.startsWith('fd')) return true; // fc00::/7 Unique Local
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true; // fe80::/10 Link-Local
    }
    if (host.startsWith('::ffff:')) {
      const mappedPart = host.slice('::ffff:'.length);
      if (isPrivateOrReservedIpOrHost(mappedPart)) return true;
      // Hex IPv4 mapped form e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
      const hexGroups = mappedPart.split(':');
      if (hexGroups.length === 2) {
        const hi = Number.parseInt(hexGroups[0], 16);
        const lo = Number.parseInt(hexGroups[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          if (isPrivateOrReservedIpOrHost(reconstructed)) return true;
        }
      }
    }
  }

  return false;
}

export function validateSafeExternalUrl(
  rawUrl: string,
  options: SafeUrlValidationOptions = {}
): SafeUrlValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: '',
      hostname: '',
      reasonPt: 'URL externo vazio.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      hostname: '',
      reasonPt: 'Formato de URL inválido.',
    };
  }

  const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return {
      valid: false,
      normalizedUrl: '',
      hostname: parsed.hostname,
      reasonPt: `Protocolo ${parsed.protocol} não permitido (exigido HTTPS).`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: '',
      hostname: parsed.hostname,
      reasonPt: 'Credenciais embutidas no URL não são permitidas.',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isPrivateOrReservedIpOrHost(hostname)) {
    return {
      valid: false,
      normalizedUrl: '',
      hostname,
      reasonPt: 'Endereços privados, locais ou de metadados internos estão bloqueados.',
    };
  }

  if (options.allowedHostSuffixes && options.allowedHostSuffixes.length > 0) {
    const matchesAllowlist = options.allowedHostSuffixes.some((suffix) => {
      const clean = suffix.toLowerCase().replace(/^\./, '');
      return hostname === clean || hostname.endsWith(`.${clean}`);
    });
    if (!matchesAllowlist) {
      return {
        valid: false,
        normalizedUrl: '',
        hostname,
        reasonPt: `Domínio ${hostname} fora da lista de serviços autorizados.`,
      };
    }
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    hostname,
  };
}

export const ALLOWED_WEBPUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'googleapis.com',
  'push.services.mozilla.com',
  'mozilla.com',
  'web.push.apple.com',
  'push.apple.com',
  'notify.windows.com',
];
