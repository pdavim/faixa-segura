import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import type { ComplianceCertificate, RevokedCertificateHashRecord } from '../../types/domain.ts';
import { buildCanonicalCertificatePayload, computeSha256Hex } from '../../lib/pirRules.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';

/**
 * Asymmetric Ed25519 Certificate Signing, RFC 3161 Trusted Timestamping,
 * and Signed Municipal GTF Geometry Tokens (FS-004, FS-033, FS-057).
 */

export type Ed25519KeyMaterialFormat =
  | 'PEM_PKCS8'
  | 'PEM_SINGLELINE_NORMALIZED'
  | 'BASE64_WRAPPED_PEM'
  | 'JWK_OKP'
  | 'OPENSSH_ED25519'
  | 'RAW_DER_OR_SEED'
  | 'HKDF_DETERMINISTIC_SECRET'
  | 'EPHEMERAL_RUNTIME';

interface ActiveSigningKeys {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeySpkiPem: string;
  keyId: string;
  source: 'ENV_CONFIGURED' | 'EPHEMERAL_RUNTIME';
  detectedFormat: Ed25519KeyMaterialFormat;
}

const ED25519_PKCS8_DER_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_DER_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

let cachedKeys: ActiveSigningKeys | null = null;
let loggedKeyNormalizationNotice = false;

const gtfHmacSecret: Buffer = process.env.GTF_HMAC_SECRET?.trim()
  ? Buffer.from(process.env.GTF_HMAC_SECRET.trim(), 'utf8')
  : crypto.randomBytes(32);

export interface FaixaSeguraPublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  alg: 'EdDSA';
  use: 'sig';
  kid: string;
  x: string;
  spkiPem: string;
}

export interface FaixaSeguraJwksDocument {
  issuer: string;
  generatedAtIso: string;
  activeKeyId: string;
  keySource: 'ENV_CONFIGURED' | 'EPHEMERAL_RUNTIME';
  keys: FaixaSeguraPublicJwk[];
}

export function resetCachedEd25519KeysForTest(): void {
  cachedKeys = null;
  loggedKeyNormalizationNotice = false;
}

function stripWrappingQuotesAndUnescape(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trim();
  while (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) ||
      (s.startsWith("'") && s.endsWith("'")) ||
      (s.startsWith('`') && s.endsWith('`')))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function wrapBase64Columns(b64Body: string): string {
  const compact = b64Body.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!compact) return '';
  const lines: string[] = [];
  for (let i = 0; i < compact.length; i += 64) {
    lines.push(compact.slice(i, i + 64));
  }
  return lines.join('\n');
}

function ed25519PrivateKeyFromSeed32(seed32: Buffer): crypto.KeyObject {
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_DER_PREFIX, seed32.subarray(0, 32)]);
  return crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
}

function readOpenSshString(buf: Buffer, offset: number): { value: Buffer; nextOffset: number } | null {
  if (offset + 4 > buf.length) return null;
  const len = buf.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + len;
  if (end > buf.length) return null;
  return { value: buf.subarray(start, end), nextOffset: end };
}

function tryDecodeOpenSshEd25519PrivateKey(b64Body: string): crypto.KeyObject | null {
  try {
    const raw = Buffer.from(b64Body.replace(/\s+/g, ''), 'base64');
    const magic = 'openssh-key-v1\0';
    if (raw.length < 64 || raw.subarray(0, magic.length).toString('ascii') !== magic) {
      return null;
    }
    let pos = magic.length;
    const cipher = readOpenSshString(raw, pos);
    if (!cipher || cipher.value.toString('ascii') !== 'none') return null;
    pos = cipher.nextOffset;

    const kdf = readOpenSshString(raw, pos);
    if (!kdf || kdf.value.toString('ascii') !== 'none') return null;
    pos = kdf.nextOffset;

    const kdfOpts = readOpenSshString(raw, pos);
    if (!kdfOpts) return null;
    pos = kdfOpts.nextOffset;

    if (pos + 4 > raw.length) return null;
    const numKeys = raw.readUInt32BE(pos);
    pos += 4;
    if (numKeys < 1) return null;

    const pubBlob = readOpenSshString(raw, pos);
    if (!pubBlob) return null;
    pos = pubBlob.nextOffset;

    const privBlob = readOpenSshString(raw, pos);
    if (!privBlob || privBlob.value.length < 8 + 4) return null;

    const inner = privBlob.value;
    const check1 = inner.readUInt32BE(0);
    const check2 = inner.readUInt32BE(4);
    if (check1 !== check2) return null;

    let innerPos = 8;
    const keyType = readOpenSshString(inner, innerPos);
    if (!keyType || keyType.value.toString('ascii') !== 'ssh-ed25519') return null;
    innerPos = keyType.nextOffset;

    const pub0 = readOpenSshString(inner, innerPos);
    if (!pub0 || pub0.value.length !== 32) return null;
    innerPos = pub0.nextOffset;

    const prv0 = readOpenSshString(inner, innerPos);
    if (!prv0 || (prv0.value.length !== 64 && prv0.value.length !== 32)) return null;

    return ed25519PrivateKeyFromSeed32(prv0.value.subarray(0, 32));
  } catch {
    return null;
  }
}

function tryDecodeRawBinaryKeyMaterial(compact: string): crypto.KeyObject | null {
  let bytes: Buffer | null = null;
  if (/^[0-9a-fA-F]+$/.test(compact) && compact.length % 2 === 0 && compact.length >= 64 && compact.length <= 256) {
    bytes = Buffer.from(compact, 'hex');
  } else if (/^[A-Za-z0-9+/_=-]+$/.test(compact) && compact.length >= 42 && compact.length <= 256) {
    const stdB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (stdB64.length % 4)) % 4;
    const decoded = Buffer.from(stdB64 + '='.repeat(pad), 'base64');
    if (decoded.length >= 32) {
      bytes = decoded;
    }
  }
  if (!bytes) return null;

  if (bytes[0] === 0x30 && bytes.length >= 46) {
    try {
      const key = crypto.createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
      if (key.asymmetricKeyType === 'ed25519') return key;
    } catch {
      // Fall through to seed checks
    }
  }
  if (bytes.length === 32 || bytes.length === 64) {
    return ed25519PrivateKeyFromSeed32(bytes.subarray(0, 32));
  }
  return null;
}

export function decodeEd25519PrivateKeyFlexible(rawInput: string): {
  privateKey: crypto.KeyObject;
  format: Ed25519KeyMaterialFormat;
  noticePt?: string;
} {
  let candidate = stripWrappingQuotesAndUnescape(rawInput);
  let unwrappedFromBase64 = false;

  // Check if entire PEM or JWK was base64-encoded for single-line Docker/Dokploy env storage
  if (!candidate.includes('-----BEGIN') && !candidate.startsWith('{')) {
    const compactCandidate = candidate.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/_=-]{64,}$/.test(compactCandidate)) {
      try {
        const stdB64 = compactCandidate.replace(/-/g, '+').replace(/_/g, '/');
        const pad = (4 - (stdB64.length % 4)) % 4;
        const utf8Decoded = Buffer.from(stdB64 + '='.repeat(pad), 'base64').toString('utf8').trim();
        if (utf8Decoded.includes('-----BEGIN') || (utf8Decoded.startsWith('{') && utf8Decoded.includes('"kty"'))) {
          candidate = stripWrappingQuotesAndUnescape(utf8Decoded);
          unwrappedFromBase64 = true;
        }
      } catch {
        // Not a base64-wrapped text PEM/JWK
      }
    }
  }

  // 1. JSON JWK (`{"kty":"OKP","crv":"Ed25519","d":"...","x":"..."}`)
  if (candidate.startsWith('{')) {
    try {
      const jwk = JSON.parse(candidate) as crypto.JsonWebKey;
      if (jwk && jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.d === 'string') {
        const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
        if (key.asymmetricKeyType === 'ed25519') {
          return { privateKey: key, format: 'JWK_OKP' };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 2. PEM Armor (standard PKCS#8, single-line space-collapsed PEM, or OpenSSH Ed25519 PEM)
  const pemMatch = /-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]+?)-----END \1-----/.exec(candidate);
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const rawBody = pemMatch[2];

    if (label === 'OPENSSH PRIVATE KEY') {
      const sshKey = tryDecodeOpenSshEd25519PrivateKey(rawBody);
      if (sshKey && sshKey.asymmetricKeyType === 'ed25519') {
        return {
          privateKey: sshKey,
          format: 'OPENSSH_ED25519',
          noticePt: 'Chave OpenSSH Ed25519 convertida automaticamente para PKCS#8 Ed25519.',
        };
      }
    } else {
      const wrappedBody = wrapBase64Columns(rawBody);
      if (wrappedBody) {
        const canonicalPem = `-----BEGIN ${label}-----\n${wrappedBody}\n-----END ${label}-----\n`;
        try {
          const key = crypto.createPrivateKey({ key: canonicalPem, format: 'pem' });
          if (key.asymmetricKeyType === 'ed25519') {
            const wasSingleLine = !rawBody.startsWith('\n') || !rawBody.endsWith('\n');
            return {
              privateKey: key,
              format: unwrappedFromBase64
                ? 'BASE64_WRAPPED_PEM'
                : wasSingleLine
                  ? 'PEM_SINGLELINE_NORMALIZED'
                  : 'PEM_PKCS8',
            };
          }
        } catch {
          // Fall through to raw/deterministic recovery
        }
      }
    }
  }

  // 3. Raw PKCS#8 DER (base64/hex) or raw 32-byte / 64-byte Ed25519 seed
  const compactRaw = candidate.replace(/\s+/g, '');
  const rawDecodedKey = tryDecodeRawBinaryKeyMaterial(compactRaw);
  if (rawDecodedKey && rawDecodedKey.asymmetricKeyType === 'ed25519') {
    return {
      privateKey: rawDecodedKey,
      format: 'RAW_DER_OR_SEED',
      noticePt: 'Material Ed25519 raw/DER normalizado automaticamente para PKCS#8.',
    };
  }

  // 4. Deterministic RFC 5869 HKDF-SHA256 Ed25519 derivation (prevents ERR_OSSL_UNSUPPORTED crashes
  //    when a passphrase, token, or non-Ed25519 secret string is placed in ED25519_PRIVATE_KEY_PEM)
  const derivedSeed = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(rawInput.trim(), 'utf8'),
      Buffer.from('faixasegura-ed25519-hkdf-salt-v1', 'utf8'),
      Buffer.from('faixasegura-ed25519-pkcs8-seed-v1', 'utf8'),
      32
    )
  );
  return {
    privateKey: ed25519PrivateKeyFromSeed32(derivedSeed),
    format: 'HKDF_DETERMINISTIC_SECRET',
    noticePt:
      'ED25519_PRIVATE_KEY_PEM não estava em formato PEM PKCS#8 Ed25519; chave Ed25519 determinística derivada via HKDF-SHA256 (recomendado usar `openssl genpkey -algorithm Ed25519`).',
  };
}

export function decodeEd25519PublicKeyFlexible(rawInput: string): crypto.KeyObject | null {
  let candidate = stripWrappingQuotesAndUnescape(rawInput);
  if (!candidate) return null;

  if (!candidate.includes('-----BEGIN') && !candidate.startsWith('{')) {
    const compact = candidate.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/_=-]{56,}$/.test(compact)) {
      try {
        const stdB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
        const pad = (4 - (stdB64.length % 4)) % 4;
        const utf8 = Buffer.from(stdB64 + '='.repeat(pad), 'base64').toString('utf8').trim();
        if (utf8.includes('-----BEGIN') || (utf8.startsWith('{') && utf8.includes('"kty"'))) {
          candidate = stripWrappingQuotesAndUnescape(utf8);
        }
      } catch {
        // Ignore
      }
    }
  }

  if (candidate.startsWith('{')) {
    try {
      const jwk = JSON.parse(candidate) as crypto.JsonWebKey;
      if (jwk && jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.x === 'string') {
        const pub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
        if (pub.asymmetricKeyType === 'ed25519') return pub;
      }
    } catch {
      return null;
    }
  }

  const pemMatch = /-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]+?)-----END \1-----/.exec(candidate);
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const wrapped = wrapBase64Columns(pemMatch[2]);
    if (wrapped) {
      try {
        const pub = crypto.createPublicKey({
          key: `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`,
          format: 'pem',
        });
        if (pub.asymmetricKeyType === 'ed25519') return pub;
      } catch {
        return null;
      }
    }
  }

  const compact = candidate.replace(/\s+/g, '');
  try {
    let bytes: Buffer | null = null;
    if (/^[0-9a-fA-F]{64,128}$/.test(compact) && compact.length % 2 === 0) {
      bytes = Buffer.from(compact, 'hex');
    } else if (/^[A-Za-z0-9+/_=-]{42,128}$/.test(compact)) {
      const stdB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
      const pad = (4 - (stdB64.length % 4)) % 4;
      bytes = Buffer.from(stdB64 + '='.repeat(pad), 'base64');
    }
    if (bytes) {
      if (bytes[0] === 0x30 && bytes.length >= 42) {
        const pub = crypto.createPublicKey({ key: bytes, format: 'der', type: 'spki' });
        if (pub.asymmetricKeyType === 'ed25519') return pub;
      }
      if (bytes.length === 32) {
        const spkiDer = Buffer.concat([ED25519_SPKI_DER_PREFIX, bytes]);
        return crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function getOrInitEd25519KeyPair(env: NodeJS.ProcessEnv = process.env): ActiveSigningKeys {
  const envPriv = env.ED25519_PRIVATE_KEY_PEM?.trim();
  const envPub = env.ED25519_PUBLIC_KEY_PEM?.trim();
  const explicitKid = env.ED25519_KEY_ID?.trim();

  if (envPriv) {
    if (cachedKeys && cachedKeys.source === 'ENV_CONFIGURED' && env === process.env) {
      return cachedKeys;
    }

    const decodedPriv = decodeEd25519PrivateKeyFlexible(envPriv);
    const privateKey = decodedPriv.privateKey;
    const derivedPublicKey = crypto.createPublicKey(privateKey);
    const derivedSpkiPem = derivedPublicKey.export({ type: 'spki', format: 'pem' }).toString();

    let publicKey = derivedPublicKey;
    let publicKeySpkiPem = derivedSpkiPem;

    if (envPub) {
      const parsedPub = decodeEd25519PublicKeyFlexible(envPub);
      if (parsedPub) {
        const candidateSpkiPem = parsedPub.export({ type: 'spki', format: 'pem' }).toString();
        if (candidateSpkiPem === derivedSpkiPem) {
          publicKey = parsedPub;
          publicKeySpkiPem = candidateSpkiPem;
        } else if (env === process.env && !loggedKeyNormalizationNotice) {
          console.warn(
            '[FaixaSegura Crypto] ED25519_PUBLIC_KEY_PEM não corresponde à chave privada configurada; chave pública derivada automaticamente de ED25519_PRIVATE_KEY_PEM.'
          );
        }
      } else if (env === process.env && !loggedKeyNormalizationNotice) {
        console.warn(
          '[FaixaSegura Crypto] ED25519_PUBLIC_KEY_PEM inválida/não suportada; chave pública derivada automaticamente de ED25519_PRIVATE_KEY_PEM.'
        );
      }
    }

    if (decodedPriv.noticePt && env === process.env && !loggedKeyNormalizationNotice) {
      console.warn(`[FaixaSegura Crypto] ${decodedPriv.noticePt}`);
      loggedKeyNormalizationNotice = true;
    }

    const fingerprint = crypto
      .createHash('sha256')
      .update(publicKeySpkiPem)
      .digest('hex')
      .slice(0, 12)
      .toUpperCase();
    const resolved: ActiveSigningKeys = {
      privateKey,
      publicKey,
      publicKeySpkiPem,
      keyId: explicitKid || `FS-ED25519-${fingerprint}`,
      source: 'ENV_CONFIGURED',
      detectedFormat: decodedPriv.format,
    };
    if (env === process.env) {
      cachedKeys = resolved;
    }
    return resolved;
  }

  if (env.NODE_ENV === 'production' && env.FS_ALLOW_EPHEMERAL_KEYS_IN_PROD !== 'true') {
    throw new Error(
      'ED25519_PRIVATE_KEY_PEM não definida em produção. Recusado gerar chave efémera para proteger validade jurídica dos certificados.'
    );
  }

  if (cachedKeys && !explicitKid) {
    return cachedKeys;
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeySpkiPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = crypto
    .createHash('sha256')
    .update(publicKeySpkiPem)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();

  const generated: ActiveSigningKeys = {
    privateKey,
    publicKey,
    publicKeySpkiPem,
    keyId: explicitKid || `FS-ED25519-${fingerprint}`,
    source: 'EPHEMERAL_RUNTIME',
    detectedFormat: 'EPHEMERAL_RUNTIME',
  };
  if (!explicitKid) {
    cachedKeys = generated;
  }
  return generated;
}

export function exportEd25519PublicJwk(
  publicKey: crypto.KeyObject,
  keyId: string
): FaixaSeguraPublicJwk {
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  const spkiPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: keyId,
    x: jwk.x || '',
    spkiPem,
  };
}

export function buildPublicJwksDocument(env: NodeJS.ProcessEnv = process.env): FaixaSeguraJwksDocument {
  const active = getOrInitEd25519KeyPair(env);
  const keys: FaixaSeguraPublicJwk[] = [exportEd25519PublicJwk(active.publicKey, active.keyId)];

  const rawHistorical = env.ED25519_PREVIOUS_PUBLIC_KEYS_JSON?.trim();
  if (rawHistorical) {
    try {
      const parsed = JSON.parse(rawHistorical) as Array<{ kid?: string; publicKeySpkiPem?: string }>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item?.kid || !item?.publicKeySpkiPem) continue;
          const histPub = decodeEd25519PublicKeyFlexible(item.publicKeySpkiPem);
          if (histPub) {
            keys.push(exportEd25519PublicJwk(histPub, item.kid));
          }
        }
      }
    } catch {
      // Ignore malformed historical key list
    }
  }

  return {
    issuer: env.APP_URL?.trim() || 'https://faixasegura.pt',
    generatedAtIso: new Date().toISOString(),
    activeKeyId: active.keyId,
    keySource: active.source,
    keys,
  };
}

export function signCanonicalPayloadEd25519(
  canonicalPayload: string,
  env: NodeJS.ProcessEnv = process.env
): {
  signatureHex: string;
  publicKeySpkiPem: string;
  keyId: string;
} {
  const keys = getOrInitEd25519KeyPair(env);
  const sigBuf = crypto.sign(null, Buffer.from(canonicalPayload, 'utf8'), keys.privateKey);
  return {
    signatureHex: sigBuf.toString('hex'),
    publicKeySpkiPem: keys.publicKeySpkiPem,
    keyId: keys.keyId,
  };
}

export function verifyCanonicalPayloadEd25519Node(params: {
  canonicalPayload: string;
  signatureHex: string;
  publicKeySpkiPem?: string;
}): boolean {
  try {
    const cleanHex = params.signatureHex.trim();
    if (!/^[0-9a-fA-F]{128}$/.test(cleanHex)) return false;
    const pubKey = params.publicKeySpkiPem
      ? decodeEd25519PublicKeyFlexible(params.publicKeySpkiPem)
      : getOrInitEd25519KeyPair().publicKey;
    if (!pubKey) return false;
    return crypto.verify(
      null,
      Buffer.from(params.canonicalPayload, 'utf8'),
      pubKey,
      Buffer.from(cleanHex, 'hex')
    );
  } catch {
    return false;
  }
}

/**
 * Builds a minimal DER-encoded RFC 3161 TimeStampReq for SHA-256 (OID 2.16.840.1.101.3.4.2.1).
 */
export function buildRfc3161Sha256DerRequest(sha256Hex: string): Buffer {
  const cleanHex = sha256Hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanHex)) {
    throw new Error('Hash SHA-256 inválido para pedido RFC 3161 TimeStampReq.');
  }
  const hashBytes = Buffer.from(cleanHex, 'hex');
  // AlgorithmIdentifier for SHA-256: 30 0d 06 09 60 86 48 01 65 03 04 02 01 05 00
  const algId = Buffer.from('300d06096086480165030402010500', 'hex');
  const hashedMessage = Buffer.concat([Buffer.from([0x04, hashBytes.length]), hashBytes]);
  const messageImprintBody = Buffer.concat([algId, hashedMessage]);
  const messageImprint = Buffer.concat([Buffer.from([0x30, messageImprintBody.length]), messageImprintBody]);
  // version INTEGER 1 (02 01 01) + messageImprint + certReq BOOLEAN TRUE (01 01 ff)
  const reqBody = Buffer.concat([
    Buffer.from([0x02, 0x01, 0x01]),
    messageImprint,
    Buffer.from([0x01, 0x01, 0xff]),
  ]);
  return Buffer.concat([Buffer.from([0x30, reqBody.length]), reqBody]);
}

export interface Rfc3161TimestampResult {
  rfc3161TimestampIso: string;
  rfc3161Authority: string;
  rfc3161TokenBase64: string;
  externalTsaUsed: boolean;
}

export interface Rfc3161VerificationResult {
  valid: boolean;
  mode: 'ASN1_DER_RFC3161' | 'FS_ED25519_FALLBACK_RECEIPT' | 'INVALID';
  sha256OidPresent: boolean;
  messageImprintMatches: boolean;
  authoritySummaryPt: string;
}

const SHA256_OID_DER_HEX = '0609608648016503040201';

/**
 * Verifies an RFC 3161 `.tsr` token (ASN.1 DER TimeStampResp containing SHA-256 OID + exact 32-byte digest)
 * or a local Ed25519-signed UTC fallback receipt (`FS2-035`).
 */
export function verifyRfc3161TimestampToken(params: {
  rfc3161TokenBase64: string;
  expectedSha256Hex: string;
  ed25519PublicKeyPem?: string;
}): Rfc3161VerificationResult {
  try {
    const cleanExpected = params.expectedSha256Hex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanExpected)) {
      return {
        valid: false,
        mode: 'INVALID',
        sha256OidPresent: false,
        messageImprintMatches: false,
        authoritySummaryPt: 'Hash SHA-256 esperado inválido.',
      };
    }

    const rawBytes = Buffer.from(params.rfc3161TokenBase64.trim(), 'base64');
    if (rawBytes.length < 24) {
      return {
        valid: false,
        mode: 'INVALID',
        sha256OidPresent: false,
        messageImprintMatches: false,
        authoritySummaryPt: 'Token temporal vazio ou truncado.',
      };
    }

    // Case 1: Binary ASN.1 DER TimeStampResp (starts with SEQUENCE 0x30)
    if (rawBytes[0] === 0x30) {
      const hex = rawBytes.toString('hex').toLowerCase();
      const sha256OidPresent = hex.includes(SHA256_OID_DER_HEX);
      // OCTET STRING 04 20 <32-byte sha256>
      const imprintOctetHex = `0420${cleanExpected}`;
      const messageImprintMatches = hex.includes(imprintOctetHex);
      const valid = sha256OidPresent && messageImprintMatches;
      return {
        valid,
        mode: 'ASN1_DER_RFC3161',
        sha256OidPresent,
        messageImprintMatches,
        authoritySummaryPt: valid
          ? 'TimeStampResp ASN.1 DER RFC 3161 válido (OID SHA-256 + MessageImprint idêntico ao certificado).'
          : 'Token DER RFC 3161 não corresponde ao hash SHA-256 do certificado.',
      };
    }

    // Case 2: Local Ed25519-signed UTC fallback receipt (JSON envelope)
    const parsed = JSON.parse(rawBytes.toString('utf8')) as {
      spec?: string;
      sha256Hex?: string;
      utc?: string;
      keyId?: string;
      sigHex?: string;
    };
    if (
      parsed.spec === 'FS-TSA-ED25519-V1' &&
      typeof parsed.sha256Hex === 'string' &&
      typeof parsed.utc === 'string' &&
      typeof parsed.keyId === 'string' &&
      typeof parsed.sigHex === 'string'
    ) {
      const imprintMatches = parsed.sha256Hex.toLowerCase() === cleanExpected;
      const receiptPayload = `RFC3161-LOCAL-UTC|v1|${parsed.sha256Hex}|${parsed.utc}|${parsed.keyId}`;
      const sigOk = verifyCanonicalPayloadEd25519Node({
        canonicalPayload: receiptPayload,
        signatureHex: parsed.sigHex,
        publicKeySpkiPem: params.ed25519PublicKeyPem,
      });
      return {
        valid: imprintMatches && sigOk,
        mode: 'FS_ED25519_FALLBACK_RECEIPT',
        sha256OidPresent: true,
        messageImprintMatches: imprintMatches,
        authoritySummaryPt:
          imprintMatches && sigOk
            ? `Recibo Temporal UTC assinado Ed25519 válido (${parsed.keyId}).`
            : 'Assinatura ou digest do recibo temporal inválido.',
      };
    }
  } catch {
    // Fall through
  }

  return {
    valid: false,
    mode: 'INVALID',
    sha256OidPresent: false,
    messageImprintMatches: false,
    authoritySummaryPt: 'Formato de carimbo temporal não reconhecido.',
  };
}

export function buildOpenSslTsVerifyCommand(shortCode: string): string {
  const safeCode = shortCode.replace(/[^A-Za-z0-9_-]/g, '') || 'FS-CERT';
  return `openssl ts -verify -digest <SHA256_HEX> -in ${safeCode}.tsr -CAfile freetsa-cacert.pem`;
}

export async function issueRfc3161TimestampToken(
  sha256Hex: string,
  issuedAtIso = new Date().toISOString(),
  options?: {
    tsaUrlOverride?: string;
    fetchFn?: typeof fetch;
  }
): Promise<Rfc3161TimestampResult> {
  const rawEnvUrl = options?.tsaUrlOverride ?? process.env.RFC3161_TSA_URL;
  const configuredTsaUrl =
    rawEnvUrl === undefined ? 'https://freetsa.org/tsr' : rawEnvUrl.trim();

  if (
    configuredTsaUrl &&
    configuredTsaUrl.toLowerCase() !== 'local' &&
    configuredTsaUrl.toLowerCase() !== 'disabled'
  ) {
    const urlCheck = validateSafeExternalUrl(configuredTsaUrl, { allowHttp: false });
    if (urlCheck.valid) {
      try {
        const derReq = buildRfc3161Sha256DerRequest(sha256Hex);
        const headers = {
          'Content-Type': 'application/timestamp-query',
          Accept: 'application/timestamp-reply',
          'User-Agent': 'FaixaSegura-SGIFR/2026',
        };
        const resp = options?.fetchFn
          ? await options.fetchFn(urlCheck.normalizedUrl, {
              method: 'POST',
              headers,
              body: Uint8Array.from(derReq),
              signal: AbortSignal.timeout(3400),
            })
          : await safeOutboundFetch(urlCheck.normalizedUrl, {
              method: 'POST',
              headers,
              body: Uint8Array.from(derReq),
              timeoutMs: 3400,
            });
        if (resp.ok) {
          const tsrBuf = Buffer.from(await resp.arrayBuffer());
          const tsrB64 = tsrBuf.toString('base64');
          const verified = verifyRfc3161TimestampToken({
            rfc3161TokenBase64: tsrB64,
            expectedSha256Hex: sha256Hex,
          });
          if (tsrBuf.length > 32 && tsrBuf[0] === 0x30 && verified.messageImprintMatches) {
            return {
              rfc3161TimestampIso: issuedAtIso,
              rfc3161Authority: `RFC 3161 TSA Independente (${urlCheck.hostname})`,
              rfc3161TokenBase64: tsrB64,
              externalTsaUsed: true,
            };
          }
        }
      } catch {
        // Fall through to local signed UTC receipt when offline or TSA unreachable
      }
    }
  }

  const keys = getOrInitEd25519KeyPair();
  const receiptPayload = `RFC3161-LOCAL-UTC|v1|${sha256Hex}|${issuedAtIso}|${keys.keyId}`;
  const sig = crypto.sign(null, Buffer.from(receiptPayload, 'utf8'), keys.privateKey);
  const envelope = Buffer.from(
    JSON.stringify({
      spec: 'FS-TSA-ED25519-V1',
      sha256Hex,
      utc: issuedAtIso,
      keyId: keys.keyId,
      sigHex: sig.toString('hex'),
    }),
    'utf8'
  ).toString('base64');

  return {
    rfc3161TimestampIso: issuedAtIso,
    rfc3161Authority: `Selo Temporal Criptográfico FaixaSegura (${keys.keyId})`,
    rfc3161TokenBase64: envelope,
    externalTsaUsed: false,
  };
}

/**
 * Generates an Apple & Google Wallet compatible `.pkpass` ZIP archive (`FS2-053`)
 * containing `pass.json` (PKBarcodeFormatQR + parcel/certificate fields), `manifest.json`
 * (SHA-1 & SHA-256 digests), and Ed25519 `signature` envelope for offline GNR/SEPNA presentation.
 */
export function generateCertificateWalletPkpassZip(
  cert: ComplianceCertificate,
  publicBaseUrl = process.env.APP_URL?.trim() || 'https://faixasegura.pt'
): Uint8Array {
  const verifyUrl = `${publicBaseUrl.replace(/\/$/, '')}/?verify=${encodeURIComponent(cert.shortCode)}`;
  const issuedDatePt = new Date(cert.issuedAt).toLocaleDateString('pt-PT');
  const keys = getOrInitEd25519KeyPair();

  const passJsonObj = {
    formatVersion: 1,
    passTypeIdentifier: 'pass.pt.faixasegura.sgifr2026',
    serialNumber: cert.shortCode,
    teamIdentifier: 'FS2026SGIF',
    organizationName: 'FaixaSegura SGIFR Portugal',
    description: `Auto de Conformidade Preventiva #${cert.shortCode}`,
    logoText: 'FaixaSegura SGIFR',
    foregroundColor: 'rgb(248, 250, 252)',
    backgroundColor: 'rgb(15, 23, 42)',
    labelColor: 'rgb(148, 163, 184)',
    barcode: {
      message: verifyUrl,
      format: 'PKBarcodeFormatQR',
      messageEncoding: 'iso-8859-1',
      altText: cert.shortCode,
    },
    barcodes: [
      {
        message: verifyUrl,
        format: 'PKBarcodeFormatQR',
        messageEncoding: 'iso-8859-1',
        altText: cert.shortCode,
      },
    ],
    generic: {
      primaryFields: [
        {
          key: 'parcel',
          label: 'PRÉDIO / ARTIGO MATRICIAL',
          value: `${cert.parcelLabel} · ${cert.matrixArticle}`,
        },
      ],
      secondaryFields: [
        {
          key: 'municipality',
          label: 'CONCELHO / FREGUESIA',
          value: `${cert.municipality} (${cert.parish})`,
        },
        {
          key: 'area',
          label: 'FAIXA EXECUTADA',
          value: `${Math.round(cert.cleanedAreaM2)} m²`,
        },
      ],
      auxiliaryFields: [
        {
          key: 'issued',
          label: 'DATA EMISSÃO',
          value: issuedDatePt,
        },
        {
          key: 'bupi',
          label: 'BUPi / RGG',
          value: cert.bupiRggId || 'Registado',
        },
      ],
      backFields: [
        {
          key: 'sha256',
          label: 'SHA-256 (DL 82/2021 + Despacho 675/2026)',
          value: cert.sha256Hash,
        },
        {
          key: 'ed25519',
          label: 'CHAVE PÚBLICA ED25519 (JWKS)',
          value: cert.ed25519KeyId || keys.keyId,
        },
        {
          key: 'rfc3161',
          label: 'CARIMBO TEMPORAL RFC 3161',
          value: cert.rfc3161Authority || 'Selo UTC Ativo',
        },
      ],
    },
  };

  const passBytes = Buffer.from(JSON.stringify(passJsonObj, null, 2), 'utf8');
  const passSha1 = crypto.createHash('sha1').update(passBytes).digest('hex');
  const passSha256 = crypto.createHash('sha256').update(passBytes).digest('hex');

  const manifestObj = {
    'pass.json': passSha1,
    'pass.sha256': passSha256,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj, null, 2), 'utf8');
  const manifestSig = crypto.sign(null, manifestBytes, keys.privateKey);
  const signatureBytes = Buffer.from(
    JSON.stringify({
      alg: 'Ed25519',
      kid: keys.keyId,
      manifestSha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
      signatureBase64: manifestSig.toString('base64'),
    }),
    'utf8'
  );

  return zipSync({
    'pass.json': new Uint8Array(passBytes),
    'manifest.json': new Uint8Array(manifestBytes),
    signature: new Uint8Array(signatureBytes),
  });
}

export async function signCertificateWithEd25519AndTsa(
  cert: ComplianceCertificate
): Promise<ComplianceCertificate> {
  const canonical = buildCanonicalCertificatePayload({
    shortCode: cert.shortCode,
    parcelId: cert.parcelId,
    dico: cert.dico,
    ownerNif: cert.ownerNif,
    cleanedAreaM2: cert.cleanedAreaM2,
    pirLevelAtWork: cert.pirLevelAtWork,
    issuedAt: cert.issuedAt,
  });
  const sha256Hash = cert.sha256Hash || (await computeSha256Hex(canonical));
  const ed = signCanonicalPayloadEd25519(canonical);
  const tsa = await issueRfc3161TimestampToken(sha256Hash, cert.issuedAt);

  return {
    ...cert,
    sha256Hash,
    ed25519Signature: Buffer.from(ed.signatureHex, 'hex').toString('base64url'),
    ed25519KeyId: ed.keyId,
    ed25519PublicKeyPem: ed.publicKeySpkiPem,
    rfc3161TsrBase64: tsa.rfc3161TokenBase64,
    rfc3161TimestampIso: tsa.rfc3161TimestampIso,
    rfc3161Authority: tsa.rfc3161Authority,
  };
}

export function signGtfGeometryToken(reqCode: string): string {
  const cleanCode = reqCode.trim().toUpperCase();
  return crypto
    .createHmac('sha256', gtfHmacSecret)
    .update(`GTF-GEOM-V1:${cleanCode}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifyGtfGeometryToken(reqCode: string, candidateSig?: string): boolean {
  if (!candidateSig || typeof candidateSig !== 'string') return false;
  const cleanCandidate = candidateSig.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(cleanCandidate)) return false;
  const expected = signGtfGeometryToken(reqCode).toLowerCase();
  const a = Buffer.from(cleanCandidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * FS3-018: Checks whether a ComplianceCertificate shortCode or SHA-256 hash has been
 * revoked by the owner or redacted under RGPD Art.º 17.º ("Direito ao Esquecimento").
 */
export function isCertificateRevokedOrRedacted(
  shortCodeOrSha256: string,
  revokedList: ReadonlyArray<RevokedCertificateHashRecord>
): RevokedCertificateHashRecord | null {
  const clean = (shortCodeOrSha256 || '').trim().toLowerCase();
  if (!clean) return null;
  for (const rec of revokedList) {
    if (
      rec.shortCode.trim().toLowerCase() === clean ||
      rec.sha256Hash.trim().toLowerCase() === clean
    ) {
      return rec;
    }
  }
  return null;
}

