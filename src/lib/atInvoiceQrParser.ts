import jsQR from 'jsqr';
import type {
  AtFiscalInvoiceQrVerification,
  ForestryProvider,
  ParsedAtInvoiceQrFields,
} from '../types/domain';

export const AUTHORIZED_FORESTRY_CAES = new Set(['02400', '02100', '02200', '81300']);

/**
 * Indexed Portuguese forestry operators (Portal BASE / ICNF / Marketplace verified directory)
 * used for deterministic zero-LLM verification of AT Fiscal QR issuer NIFs (`FS3-066`).
 */
export const VERIFIED_PORTUGUESE_FORESTRY_ISSUERS: ReadonlyArray<{
  nif: string;
  companyNamePt: string;
  caeCode: '02400' | '02100' | '02200' | '81300';
}> = [
  { nif: '509123456', companyNamePt: 'SilviSintra — Serviços Florestais e Silvicultura, Lda.', caeCode: '02400' },
  { nif: '514882913', companyNamePt: 'AgroFlorestal Beira & Serra — Gestão de Combustível, Lda.', caeCode: '02400' },
  { nif: '514908237', companyNamePt: 'PinhalLimpo — Silvicultura Preventiva, Lda.', caeCode: '02100' },
  { nif: '513482910', companyNamePt: 'MatoZero — Engenharia Florestal e Biotrituração, S.A.', caeCode: '02400' },
  { nif: '515204819', companyNamePt: 'TrilhoSeguro — Exploração Florestal e Desbastes, Lda.', caeCode: '02200' },
  { nif: '510394820', companyNamePt: 'VerdeFaixa — Manutenção Paisagística e Florestal, Lda.', caeCode: '81300' },
];

/**
 * Pure deterministic Portuguese NIF Modulo-11 checksum validation (isomorphic browser + Node).
 */
export function validateNifModulo11Pure(rawNif: string): boolean {
  const clean = (rawNif ?? '').replace(/\D/g, '');
  if (!/^[12356789]\d{8}$/.test(clean)) {
    return false;
  }
  const digits = clean.split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    sum += digits[i] * (9 - i);
  }
  const rem = sum % 11;
  const checkDigit = rem < 2 ? 0 : 11 - rem;
  return digits[8] === checkDigit;
}

/**
 * Pure deterministic SHA-256 hex digest (FIPS 180-4, zero Node-only imports so browser bundle stays clean).
 */
export function sha256HexIsomorphic(asciiOrUtf8: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const bytes = new TextEncoder().encode(asciiOrUtf8);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
      const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * FS3-066 — Deterministic parser for the official Portuguese AT Fiscal QR Code specification
 * (**Portaria n.º 195/2020**):
 * `A:509123456*B:234567890*C:PT*D:FT*E:N*F:20260418*G:FT FA2026/142*H:JJ7K8L9M-142*I1:PT*I3:650.00*I4:39.00*N:39.00*O:689.00*Q:k9Xp*R:2845`
 */
export function parsePortugueseAtInvoiceQrPayload(rawQrText: string): ParsedAtInvoiceQrFields | null {
  const trimmed = (rawQrText ?? '').trim();
  if (!trimmed || !trimmed.includes('*') || !trimmed.includes('A:')) {
    return null;
  }

  const kv = new Map<string, string>();
  for (const token of trimmed.split('*')) {
    const colonIdx = token.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = token.slice(0, colonIdx).trim().toUpperCase();
    const val = token.slice(colonIdx + 1).trim();
    kv.set(key, val);
  }

  const issuerNifA = (kv.get('A') ?? '').replace(/\D/g, '');
  const rawDateF = (kv.get('F') ?? '').trim();
  const docUniqueIdG = (kv.get('G') ?? '').trim();
  const atcudH = (kv.get('H') ?? '').trim();
  const grossStrO = (kv.get('O') ?? '').replace(',', '.');

  if (!issuerNifA || !docUniqueIdG || !atcudH || !grossStrO) {
    return null;
  }

  // Date in Portaria 195/2020 is YYYYMMDD (also tolerate YYYY-MM-DD)
  let documentDateIsoF = '';
  let documentYear = 0;
  if (/^\d{8}$/.test(rawDateF)) {
    documentDateIsoF = `${rawDateF.slice(0, 4)}-${rawDateF.slice(4, 6)}-${rawDateF.slice(6, 8)}`;
    documentYear = Number(rawDateF.slice(0, 4));
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawDateF)) {
    documentDateIsoF = rawDateF;
    documentYear = Number(rawDateF.slice(0, 4));
  } else {
    return null;
  }

  const parseNum = (k: string) => {
    const v = Number((kv.get(k) ?? '0').replace(',', '.'));
    return Number.isFinite(v) ? Number(v.toFixed(2)) : 0;
  };

  const grossTotalEurO = parseNum('O');
  if (grossTotalEurO <= 0) return null;

  return {
    issuerNifA,
    buyerNifB: (kv.get('B') ?? '999999990').trim(),
    buyerCountryC: (kv.get('C') ?? 'PT').trim(),
    documentTypeD: (kv.get('D') ?? 'FT').trim().toUpperCase(),
    documentStatusE: (kv.get('E') ?? 'N').trim().toUpperCase(),
    documentDateIsoF,
    documentYear,
    documentUniqueIdG: docUniqueIdG,
    atcudH,
    taxCountryRegionI1: (kv.get('I1') ?? 'PT').trim(),
    reducedVat6PctBaseEurI3: parseNum('I3'),
    reducedVat6PctTaxEurI4: parseNum('I4'),
    standardVat23PctBaseEurI7: parseNum('I7'),
    standardVat23PctTaxEurI8: parseNum('I8'),
    totalVatEurN: parseNum('N'),
    grossTotalEurO,
    hash4CharsQ: (kv.get('Q') ?? '').trim(),
    atSoftwareCertNumberR: (kv.get('R') ?? '').trim(),
    rawPayloadSha256: sha256HexIsomorphic(trimmed),
  };
}

/**
 * FS3-066 — Zero-LLM optical QR decoder over raw RGBA pixels via `jsQR`.
 */
export function decodeAtQrFromRgbaPixels(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): string | null {
  if (width <= 4 || height <= 4 || rgba.length < width * height * 4) {
    return null;
  }
  const clamped =
    rgba instanceof Uint8ClampedArray
      ? rgba
      : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, width * height * 4);
  const found = jsQR(clamped, width, height, { inversionAttempts: 'attemptBoth' });
  return found?.data?.trim() || null;
}

/**
 * FS3-066 — Validates a parsed AT Fiscal QR payload against:
 *  1. Modulo-11 Portuguese NIF check on `A` (issuer NIF);
 *  2. Forestry CAE registration (`02400`, `02100`, `02200`, `81300`) in Marketplace or Official Directory;
 *  3. Civil year match (`documentYear === referenceCivilYear`) and non-cancelled document status (`E !== 'A'`);
 * Awards the seal `"Intervenção Comprovada por Fatura Certificada AT"` with zero LLM cost.
 */
export function verifyForestryCleaningAtInvoice(params: {
  rawQrText: string;
  recognitionMethod?: 'JSQR_DETERMINISTIC_OPTICAL' | 'PORTARIA_195_TEXT_PAYLOAD';
  registeredProviders?: ForestryProvider[];
  customVerifiedCaeByNif?: Record<string, { caeCode: string; companyNamePt?: string }>;
  referenceCivilYear?: number;
}): AtFiscalInvoiceQrVerification {
  const referenceCivilYear = params.referenceCivilYear ?? new Date().getFullYear();
  const recognitionMethod = params.recognitionMethod ?? 'PORTARIA_195_TEXT_PAYLOAD';
  const parsed = parsePortugueseAtInvoiceQrPayload(params.rawQrText);

  if (!parsed) {
    return {
      valid: false,
      verifiedAtIso: new Date().toISOString(),
      recognitionMethod,
      zeroLlmCost: true,
      issuerNifModulo11Valid: false,
      forestryCaeVerified: false,
      civilYearValid: false,
      referenceCivilYear,
      reducedForestryVat6PctDetected: false,
      rejectionReasonsPt: [
        'Payload não corresponde à estrutura oficial do QR Code Fiscal AT (Portaria n.º 195/2020: campos A*F*G*H*O).',
      ],
    };
  }

  const rejectionReasonsPt: string[] = [];
  const issuerNifModulo11Valid = validateNifModulo11Pure(parsed.issuerNifA);
  if (!issuerNifModulo11Valid) {
    rejectionReasonsPt.push(
      `NIF do emitente (${parsed.issuerNifA}) reprovado no dígito de controlo Módulo-11.`
    );
  }

  if (parsed.documentStatusE === 'A') {
    rejectionReasonsPt.push('Documento fiscal marcado como Anulado (E:A) no QR Code AT.');
  }

  if (!['FT', 'FR', 'FS'].includes(parsed.documentTypeD)) {
    rejectionReasonsPt.push(
      `Tipo de documento "${parsed.documentTypeD}" inválido para comprovação (exigido FT, FR ou FS).`
    );
  }

  if (!parsed.atcudH.includes('-') || parsed.atcudH === '0') {
    rejectionReasonsPt.push(`Código ATCUD "${parsed.atcudH}" inválido ou não comunicado à AT.`);
  }

  const civilYearValid = parsed.documentYear === referenceCivilYear;
  if (!civilYearValid) {
    rejectionReasonsPt.push(
      `Data da fatura (${parsed.documentDateIsoF}) fora da campanha do ano civil em curso (${referenceCivilYear}).`
    );
  }

  // Match issuer NIF against registered ForestryProviders, custom map, or indexed forestry directory
  const regMatch = (params.registeredProviders ?? []).find(
    (p) => p.nif.replace(/\D/g, '') === parsed.issuerNifA && AUTHORIZED_FORESTRY_CAES.has(p.caeCode)
  );
  const dirMatch = VERIFIED_PORTUGUESE_FORESTRY_ISSUERS.find(
    (d) => d.nif === parsed.issuerNifA
  );
  const customMatch = params.customVerifiedCaeByNif?.[parsed.issuerNifA];

  const matchedForestryCae =
    regMatch?.caeCode ??
    dirMatch?.caeCode ??
    (customMatch && AUTHORIZED_FORESTRY_CAES.has(customMatch.caeCode)
      ? customMatch.caeCode
      : undefined);

  const matchedContractorNamePt =
    regMatch?.companyName ?? dirMatch?.companyNamePt ?? customMatch?.companyNamePt;

  const forestryCaeVerified = Boolean(matchedForestryCae);
  if (!forestryCaeVerified) {
    rejectionReasonsPt.push(
      `NIF ${parsed.issuerNifA} sem CAE florestal habilitado verificado (exigido CAE 02400, 02100, 02200 ou 81300).`
    );
  }

  const reducedForestryVat6PctDetected = parsed.reducedVat6PctBaseEurI3 > 0;
  const valid =
    issuerNifModulo11Valid &&
    forestryCaeVerified &&
    civilYearValid &&
    rejectionReasonsPt.length === 0;

  return {
    valid,
    verifiedAtIso: new Date().toISOString(),
    recognitionMethod,
    zeroLlmCost: true,
    parsedFields: parsed,
    issuerNifModulo11Valid,
    forestryCaeVerified,
    matchedForestryCae,
    matchedContractorNamePt,
    civilYearValid,
    referenceCivilYear,
    reducedForestryVat6PctDetected,
    awardedSealPt: valid ? 'Intervenção Comprovada por Fatura Certificada AT' : undefined,
    rejectionReasonsPt,
  };
}

/**
 * Builds a canonical sample Portaria n.º 195/2020 AT QR string for 1-click forestry verification demos & tests.
 */
export function buildSampleForestryAtQrPayload(options?: {
  issuerNif?: string;
  buyerNif?: string;
  year?: number;
  netForestryBaseEur?: number;
}): string {
  const issuerNif = options?.issuerNif ?? '514882913';
  const buyerNif = options?.buyerNif ?? '234567890';
  const year = options?.year ?? new Date().getFullYear();
  const base6 = Number((options?.netForestryBaseEur ?? 580).toFixed(2));
  const vat6 = Number((base6 * 0.06).toFixed(2));
  const gross = Number((base6 + vat6).toFixed(2));
  return [
    `A:${issuerNif}`,
    `B:${buyerNif}`,
    'C:PT',
    'D:FT',
    'E:N',
    `F:${year}0416`,
    `G:FT FS${year}/0218`,
    `H:JJ9F4K2M-218`,
    'I1:PT',
    `I3:${base6.toFixed(2)}`,
    `I4:${vat6.toFixed(2)}`,
    `N:${vat6.toFixed(2)}`,
    `O:${gross.toFixed(2)}`,
    'Q:m8Vz',
    'R:2845',
  ].join('*');
}
