import crypto from 'node:crypto';
import type { ComplianceCertificate } from '../../types/domain.ts';
import { buildCanonicalCertificatePayload, computeSha256Hex } from '../../lib/pirRules.ts';
import { validateSafeExternalUrl } from '../../lib/urlSafety.ts';

/**
 * Asymmetric Ed25519 Certificate Signing, RFC 3161 Trusted Timestamping,
 * and Signed Municipal GTF Geometry Tokens (FS-004, FS-033, FS-057).
 */

interface ActiveSigningKeys {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeySpkiPem: string;
  keyId: string;
  source: 'ENV_CONFIGURED' | 'EPHEMERAL_RUNTIME';
}

let cachedKeys: ActiveSigningKeys | null = null;
const gtfHmacSecret: Buffer = process.env.GTF_HMAC_SECRET?.trim()
  ? Buffer.from(process.env.GTF_HMAC_SECRET.trim(), 'utf8')
  : crypto.randomBytes(32);

export function getOrInitEd25519KeyPair(): ActiveSigningKeys {
  if (cachedKeys) return cachedKeys;

  const envPriv = process.env.ED25519_PRIVATE_KEY_PEM?.trim();
  const envPub = process.env.ED25519_PUBLIC_KEY_PEM?.trim();

  if (envPriv) {
    try {
      const normalizedPriv = envPriv.replace(/\\n/g, '\n');
      const privateKey = crypto.createPrivateKey(normalizedPriv);
      const publicKey = envPub
        ? crypto.createPublicKey(envPub.replace(/\\n/g, '\n'))
        : crypto.createPublicKey(privateKey);
      const publicKeySpkiPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const fingerprint = crypto
        .createHash('sha256')
        .update(publicKeySpkiPem)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase();
      cachedKeys = {
        privateKey,
        publicKey,
        publicKeySpkiPem,
        keyId: `FS-ED25519-${fingerprint}`,
        source: 'ENV_CONFIGURED',
      };
      return cachedKeys;
    } catch {
      // Fall back to runtime generated Ed25519 keypair
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeySpkiPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = crypto
    .createHash('sha256')
    .update(publicKeySpkiPem)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();

  cachedKeys = {
    privateKey,
    publicKey,
    publicKeySpkiPem,
    keyId: `FS-ED25519-${fingerprint}`,
    source: 'EPHEMERAL_RUNTIME',
  };
  return cachedKeys;
}

export function signCanonicalPayloadEd25519(canonicalPayload: string): {
  signatureHex: string;
  publicKeySpkiPem: string;
  keyId: string;
} {
  const keys = getOrInitEd25519KeyPair();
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
      ? crypto.createPublicKey(params.publicKeySpkiPem)
      : getOrInitEd25519KeyPair().publicKey;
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
function buildRfc3161Sha256DerRequest(sha256Hex: string): Buffer {
  const hashBytes = Buffer.from(sha256Hex, 'hex');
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

export async function issueRfc3161TimestampToken(
  sha256Hex: string,
  issuedAtIso = new Date().toISOString()
): Promise<Rfc3161TimestampResult> {
  const configuredTsaUrl = process.env.RFC3161_TSA_URL?.trim();
  if (configuredTsaUrl) {
    const urlCheck = validateSafeExternalUrl(configuredTsaUrl, { allowHttp: false });
    if (urlCheck.valid) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3200);
      try {
        const derReq = buildRfc3161Sha256DerRequest(sha256Hex);
        const resp = await fetch(urlCheck.normalizedUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/timestamp-query',
            Accept: 'application/timestamp-reply',
            'User-Agent': 'FaixaSegura-SGIFR/2026',
          },
          body: Uint8Array.from(derReq),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const tsrBuf = Buffer.from(await resp.arrayBuffer());
          if (tsrBuf.length > 32 && tsrBuf[0] === 0x30) {
            return {
              rfc3161TimestampIso: issuedAtIso,
              rfc3161Authority: `RFC 3161 TSA (${urlCheck.hostname})`,
              rfc3161TokenBase64: tsrBuf.toString('base64'),
              externalTsaUsed: true,
            };
          }
        }
      } catch {
        // Fall through to local signed UTC receipt
      } finally {
        clearTimeout(timer);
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
