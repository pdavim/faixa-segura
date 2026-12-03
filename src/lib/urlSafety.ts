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

export interface DnsLookupRecord {
  address: string;
  family?: number;
}

export type DnsLookupAllFn = (hostname: string) => Promise<DnsLookupRecord[]>;

/**
 * Validates all DNS A / AAAA records returned for an outbound hostname so attackers cannot use
 * DNS rebinding (e.g. sslip.io / nip.io / short-TTL records resolving to 127.0.0.1, 10.x, or 169.254.169.254) (FS2-004).
 */
export function validateResolvedDnsAddresses(addresses: DnsLookupRecord[]): {
  valid: boolean;
  blockedIp?: string;
  reasonPt?: string;
} {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return {
      valid: false,
      reasonPt: 'Não foi possível resolver registos DNS públicos para o domínio externo.',
    };
  }
  for (const rec of addresses) {
    const ip = String(rec?.address ?? '').trim();
    if (!ip || isPrivateOrReservedIpOrHost(ip)) {
      return {
        valid: false,
        blockedIp: ip || 'empty',
        reasonPt: `Resolução DNS bloqueada por segurança (endereço interno/reservado ${ip || 'desconhecido'}).`,
      };
    }
  }
  return { valid: true };
}

async function defaultNodeDnsLookupAll(hostname: string): Promise<DnsLookupRecord[]> {
  // If hostname is already an IP literal, validate it directly without DNS query
  if (parseIpv4Octets(hostname) || hostname.includes(':')) {
    return [{ address: hostname.replace(/^\[|\]$/g, '') }];
  }
  const proc =
    typeof globalThis !== 'undefined'
      ? (
          globalThis as unknown as {
            process?: { getBuiltinModule?: (id: string) => unknown };
          }
        ).process
      : undefined;
  if (proc && typeof proc.getBuiltinModule === 'function') {
    const dnsMod = proc.getBuiltinModule('dns') as {
      promises?: {
        lookup?: (
          host: string,
          opts: { all: true; verbatim?: boolean }
        ) => Promise<DnsLookupRecord[]>;
      };
    } | null;
    if (dnsMod?.promises?.lookup) {
      return dnsMod.promises.lookup(hostname, { all: true, verbatim: true });
    }
  }
  return [{ address: hostname }];
}

/**
 * Resolves all DNS A/AAAA records for `hostname` on the server and blocks private, loopback,
 * link-local, CGNAT, or cloud metadata IPs before opening any outbound socket (FS2-004).
 */
export async function resolveAndValidateSafeHostDns(
  hostname: string,
  lookupImpl: DnsLookupAllFn = defaultNodeDnsLookupAll
): Promise<{
  valid: boolean;
  addresses: DnsLookupRecord[];
  blockedIp?: string;
  reasonPt?: string;
}> {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (isPrivateOrReservedIpOrHost(cleanHost)) {
    return {
      valid: false,
      addresses: [],
      blockedIp: cleanHost,
      reasonPt: 'Host privado, local ou de metadados bloqueado antes da resolução DNS.',
    };
  }
  try {
    const records = await lookupImpl(cleanHost);
    const check = validateResolvedDnsAddresses(records);
    return {
      valid: check.valid,
      addresses: records,
      blockedIp: check.blockedIp,
      reasonPt: check.reasonPt,
    };
  } catch {
    return {
      valid: false,
      addresses: [],
      reasonPt: `Falha na resolução DNS segura para ${cleanHost}.`,
    };
  }
}

export interface SafeOutboundFetchOptions extends SafeUrlValidationOptions {
  lookupImpl?: DnsLookupAllFn;
  fetchImpl?: typeof fetch;
  skipDnsLookup?: boolean;
}

export interface SafeOutboundRequestInit extends RequestInit {
  timeoutMs?: number;
}

/**
 * Hardened server-side `fetch` wrapper (FS2-004):
 * 1) Validates URL protocol (`https:` by default), rejects embedded credentials & private literals.
 * 2) Resolves DNS A/AAAA records and rejects DNS rebinding to loopback / RFC1918 / 169.254.169.254.
 * 3) Forces `redirect: 'error'` so 301/302/307 redirects cannot pivot to internal endpoints.
 */
export async function safeOutboundFetch(
  rawUrl: string,
  init: SafeOutboundRequestInit = {},
  options: SafeOutboundFetchOptions = {}
): Promise<Response> {
  const urlCheck = validateSafeExternalUrl(rawUrl, options);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.reasonPt || 'URL externo bloqueado pela política de segurança.');
  }

  if (!options.skipDnsLookup) {
    const dnsCheck = await resolveAndValidateSafeHostDns(urlCheck.hostname, options.lookupImpl);
    if (!dnsCheck.valid) {
      throw new Error(dnsCheck.reasonPt || 'Endereço DNS resolvido bloqueado por segurança.');
    }
  }

  const { timeoutMs, ...restInit } = init;
  const effectiveSignal =
    restInit.signal ??
    (typeof timeoutMs === 'number' && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);

  const fetchFn = options.fetchImpl ?? fetch;
  return fetchFn(urlCheck.normalizedUrl, {
    ...restInit,
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    redirect: 'error',
  });
}

