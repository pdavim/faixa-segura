import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';
import type {
  ComplianceCertificate,
  NeighborComplaintRecord,
  ParcelRecord,
  PostFireDnbrReport,
} from '../types/domain.ts';
import { buildCanonicalCertificatePayload, PIR_SCALE } from './pirRules.ts';

export interface CertificateSealMetadata {
  issuedAtUtcIso: string;
  issuedAtLocalPt: string;
  exportedAtUtcIso: string;
  timestampSealId: string;
  canonicalPayload: string;
  sha256Hash: string;
}

export function buildCertificateSealMetadata(
  cert: ComplianceCertificate,
  exportedAtIso?: string
): CertificateSealMetadata {
  const issuedDate = new Date(cert.issuedAt);
  const validIssued = Number.isNaN(issuedDate.getTime()) ? new Date() : issuedDate;
  const issuedAtUtcIso = validIssued.toISOString();
  const issuedAtLocalPt = validIssued.toLocaleString('pt-PT', {
    timeZone: 'Europe/Lisbon',
    dateStyle: 'short',
    timeStyle: 'medium',
  });

  const exportDate = exportedAtIso ? new Date(exportedAtIso) : new Date();
  const validExport = Number.isNaN(exportDate.getTime()) ? new Date() : exportDate;
  const exportedAtUtcIso = validExport.toISOString();

  const timestampSealId = `TS-UTC-${validIssued.getTime()}-${cert.shortCode.toUpperCase()}`;
  const canonicalPayload = buildCanonicalCertificatePayload({
    shortCode: cert.shortCode,
    parcelId: cert.parcelId,
    dico: cert.dico,
    ownerNif: cert.ownerNif,
    cleanedAreaM2: cert.cleanedAreaM2,
    pirLevelAtWork: cert.pirLevelAtWork,
    issuedAt: cert.issuedAt,
  });

  return {
    issuedAtUtcIso,
    issuedAtLocalPt,
    exportedAtUtcIso,
    timestampSealId,
    canonicalPayload,
    sha256Hash: cert.sha256Hash,
  };
}

/**
 * Ensures text only contains characters supported by WinAnsiEncoding (StandardFonts.Helvetica),
 * preserving all Portuguese diacritics (ã, õ, ç, á, é, í, ó, ú, â, ê, º, ª, °, €).
 */
export function sanitizeWinAnsi(input: string): string {
  if (!input) return '';
  return String(input)
    .normalize('NFC')
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/—/g, '-')
    .replace(/–/g, '-')
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/·/g, '|')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/×/g, 'x')
    .replace(/✓|✔|☑/g, '[OK]')
    .replace(/✗|✘|⚠/g, '[!]')
    .replace(/→|->/g, '->')
    .replace(/↑/g, 'N')
    .replace(/±/g, '+/-')
    .replace(/[\uD800-\uDFFF]/g, '')
    .replace(/[^\x20-\x7E\xA0-\xFF€]/g, '');
}

function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const clean = sanitizeWinAnsi(text);
  const paragraphs = clean.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.trim().split(/\s+/);
    let current = '';
    for (const word of words) {
      if ((current + ' ' + word).trim().length <= maxCharsPerLine) {
        current = (current + ' ' + word).trim();
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/**
 * Template #1: Relatório Oficial de Conformidade Preventiva (PDF A4 — 2 Páginas Vetoriais c/ Selo Temporal & SHA-256)
 */
export async function generateComplianceCertificatePdf(
  cert: ComplianceCertificate,
  publicBaseUrl: string,
  options?: { exportedAtIso?: string }
): Promise<Uint8Array> {
  const sealMeta = buildCertificateSealMetadata(cert, options?.exportedAtIso);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    sanitizeWinAnsi(`Relatório Oficial de Conformidade SGIFR #${cert.shortCode}`)
  );
  pdfDoc.setAuthor('FaixaSegura — Sistema Auditável SGIFR');
  pdfDoc.setSubject(
    sanitizeWinAnsi(
      `Selo Temporal UTC: ${sealMeta.issuedAtUtcIso} | SHA-256: ${sealMeta.sha256Hash}`
    )
  );
  pdfDoc.setKeywords([
    'SGIFR',
    'DL 82/2021',
    'Despacho 675/2026',
    cert.shortCode,
    sealMeta.timestampSealId,
    sealMeta.sha256Hash,
  ]);
  pdfDoc.setCreationDate(new Date(sealMeta.issuedAtUtcIso));
  pdfDoc.setModificationDate(new Date(sealMeta.exportedAtUtcIso));

  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const verifyUrl = `${publicBaseUrl.replace(/\/$/, '')}/?verify=${encodeURIComponent(cert.shortCode)}`;
  const qrDataUrl = await QRCode.toDataURL(verifyUrl, { margin: 1, width: 160 });
  const qrImage = await pdfDoc.embedPng(qrDataUrl);

  // ==================== PÁGINA 1 ====================
  const p1 = pdfDoc.addPage([595.28, 841.89]); // A4
  const { width, height } = p1.getSize();

  // Institutional Slate Header (#0F172A)
  p1.drawRectangle({ x: 0, y: height - 82, width, height: 82, color: rgb(0.06, 0.09, 0.16) });
  p1.drawRectangle({ x: 0, y: height - 86, width, height: 4, color: rgb(0.08, 0.33, 0.18) }); // Pine accent

  p1.drawText(sanitizeWinAnsi('FAIXASEGURA | RELATÓRIO OFICIAL AUDITÁVEL DE GESTÃO DE COMBUSTÍVEL (SGIFR)'), {
    x: 36,
    y: height - 26,
    size: 8.8,
    font: fontBold,
    color: rgb(0.29, 0.87, 0.5),
  });
  p1.drawText(sanitizeWinAnsi('RELATÓRIO OFICIAL DE CONFORMIDADE PREVENTIVA'), {
    x: 36,
    y: height - 46,
    size: 14.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  p1.drawText(sanitizeWinAnsi(`DOC: #${cert.shortCode}`), {
    x: width - 180,
    y: height - 45,
    size: 10.5,
    font: fontMono,
    color: rgb(0.98, 0.8, 0.08),
  });
  p1.drawText(
    sanitizeWinAnsi(
      `DL n.º 82/2021 + Despacho n.º 675/2026 | Selo Temporal UTC: ${sealMeta.issuedAtUtcIso}`
    ),
    {
      x: 36,
      y: height - 63,
      size: 8,
      font: fontReg,
      color: rgb(0.75, 0.82, 0.9),
    }
  );
  p1.drawText(
    sanitizeWinAnsi(`SHA-256: ${sealMeta.sha256Hash}`),
    {
      x: 36,
      y: height - 75,
      size: 7.4,
      font: fontMono,
      color: rgb(0.56, 0.82, 0.98),
    }
  );

  let y = height - 108;

  // Section 1
  p1.drawText(sanitizeWinAnsi('1. IDENTIFICAÇÃO DO PRÉDIO E ENQUADRAMENTO CADASTRAL'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 16;

  const s1Rows = [
    ['Designação / Local:', `${cert.parcelLabel} (${cert.parish})`],
    ['Município / Códigos:', `${cert.municipality} (DICO: ${cert.dico} | DICOFRE: ${cert.dicofre})`],
    ['Artigo Matricial / BUPi:', `${cert.matrixArticle} | ID BUPi: ${cert.bupiRggId}`],
    [
      'Centroide Oficial:',
      `${cert.spatialSnapshot.centroidWgs84.lat.toFixed(6)}° N, ${cert.spatialSnapshot.centroidWgs84.lon.toFixed(6)}° W (ETRS89 X:${cert.spatialSnapshot.centroidPtTm06.x}m Y:${cert.spatialSnapshot.centroidPtTm06.y}m)`,
    ],
    ['Titular / Detentor:', `${cert.ownerName} | NIF: ${cert.ownerNif}`],
  ];

  for (const [label, val] of s1Rows) {
    p1.drawText(sanitizeWinAnsi(label), { x: 42, y, size: 9, font: fontBold, color: rgb(0.28, 0.33, 0.41) });
    p1.drawText(sanitizeWinAnsi(val), { x: 168, y, size: 9, font: fontReg, color: rgb(0.06, 0.09, 0.16) });
    y -= 14;
  }

  y -= 10;
  p1.drawText(sanitizeWinAnsi('2. AUDITORIA GEOMÉTRICA DE FAIXAS (DL n.º 82/2021 + DESPACHO n.º 675/2026)'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 18;

  // Table header
  p1.drawRectangle({ x: 36, y: y - 4, width: width - 72, height: 18, color: rgb(0.94, 0.96, 0.98) });
  p1.drawText(sanitizeWinAnsi('ZONA DE INTERVENÇÃO LEGALMENTE EXIGÍVEL'), { x: 44, y, size: 8.5, font: fontBold });
  p1.drawText(sanitizeWinAnsi('ÁREA (m²)'), { x: 365, y, size: 8.5, font: fontBold });
  p1.drawText(sanitizeWinAnsi('ESTADO'), { x: 455, y, size: 8.5, font: fontBold });
  y -= 18;

  const sp = cert.spatialSnapshot;
  const zoneRows = [
    ['Zona 1: Interface Imediata (0-2 m da alvenaria - Faixa Inerte)', sp.zone1ImmediateM2.toFixed(2), 'EXECUTADA', rgb(0.88, 0.11, 0.28)],
    ['Zona 2: Interface Próxima (2-10 m edifícios - Desbaste)', sp.zone2NearM2.toFixed(2), 'EXECUTADA', rgb(0.92, 0.35, 0.05)],
    ['Zona 3: Interface Alargada (10-50 m solo florestal/mato)', sp.zone3ExtendedM2.toFixed(2), 'EXECUTADA', rgb(0.85, 0.47, 0.02)],
    ['Servidão de Terceiros (Rede Aérea E-REDES / Vias)', sp.thirdPartyEasementM2.toFixed(2), 'EXCLUÍDA (*)', rgb(0.02, 0.52, 0.78)],
    ['Zona Interior Isenta de Obrigação Legal', sp.exemptAreaM2.toFixed(2), 'ISENTA', rgb(0.09, 0.64, 0.29)],
  ] as const;

  for (const [zName, zArea, zState, zColor] of zoneRows) {
    p1.drawRectangle({ x: 42, y: y + 1, width: 6, height: 6, color: zColor });
    p1.drawText(sanitizeWinAnsi(zName), { x: 54, y, size: 8.5, font: fontReg, color: rgb(0.1, 0.12, 0.18) });
    p1.drawText(sanitizeWinAnsi(zArea), { x: 365, y, size: 8.5, font: fontMono, color: rgb(0.1, 0.12, 0.18) });
    p1.drawText(sanitizeWinAnsi(zState), { x: 455, y, size: 8.5, font: fontBold, color: zColor });
    p1.drawLine({ start: { x: 36, y: y - 4 }, end: { x: width - 36, y: y - 4 }, thickness: 0.4, color: rgb(0.85, 0.88, 0.92) });
    y -= 16;
  }

  p1.drawText(
    sanitizeWinAnsi(
      `Área Total da Parcela: ${sp.totalAreaM2.toFixed(2)} m² | Total Limpeza Executada: ${cert.cleanedAreaM2.toFixed(2)} m² | (*) Art. 49.º DL 82/2021`
    ),
    { x: 36, y: y - 2, size: 8, font: fontReg, color: rgb(0.35, 0.4, 0.48) }
  );

  y -= 24;

  // Static Vector Cartography Diagram Box (EPSG:3763 Schematic)
  const mapBoxH = 175;
  p1.drawRectangle({
    x: 36,
    y: y - mapBoxH,
    width: width - 72,
    height: mapBoxH,
    color: rgb(0.11, 0.18, 0.13),
    borderColor: rgb(0.75, 0.8, 0.86),
    borderWidth: 1,
  });

  // Parcel dashed yellow frame
  const mx = 70;
  const my = y - mapBoxH + 28;
  const mw = width - 220;
  const mh = mapBoxH - 48;
  p1.drawRectangle({
    x: mx,
    y: my,
    width: mw,
    height: mh,
    color: rgb(0.16, 0.28, 0.2),
    borderColor: rgb(0.98, 0.8, 0.08),
    borderWidth: 2,
  });
  // Zone 3 Amber
  p1.drawCircle({ x: mx + mw * 0.4, y: my + mh * 0.48, size: 54, color: rgb(0.96, 0.62, 0.04), opacity: 0.35 });
  // Zone 2 Orange
  p1.drawCircle({ x: mx + mw * 0.4, y: my + mh * 0.48, size: 30, color: rgb(0.92, 0.35, 0.05), opacity: 0.5 });
  // Zone 1 Crimson
  p1.drawCircle({ x: mx + mw * 0.4, y: my + mh * 0.48, size: 17, color: rgb(0.88, 0.11, 0.28), opacity: 0.75 });
  // Building white footprint
  p1.drawRectangle({ x: mx + mw * 0.4 - 9, y: my + mh * 0.48 - 7, width: 18, height: 14, color: rgb(1, 1, 1) });
  // E-REDES Cyan corridor strip
  if (sp.thirdPartyEasementM2 > 0) {
    p1.drawRectangle({
      x: mx,
      y: my + mh - 18,
      width: mw,
      height: 18,
      color: rgb(0.02, 0.71, 0.83),
      opacity: 0.55,
    });
  }

  // Map Legend on the right of diagram
  const lx = mx + mw + 16;
  let ly = y - 24;
  p1.drawText(sanitizeWinAnsi('CARTOGRAFIA EPSG:3763'), { x: lx, y: ly, size: 8, font: fontBold, color: rgb(1, 1, 1) });
  ly -= 16;
  const legendItems = [
    ['Limite Prédio (BUPi)', rgb(0.98, 0.8, 0.08)],
    ['Z1 Inerte (0-2 m)', rgb(0.88, 0.11, 0.28)],
    ['Z2 Próxima (2-10 m)', rgb(0.92, 0.35, 0.05)],
    ['Z3 Alargada (10-50 m)', rgb(0.96, 0.62, 0.04)],
    ['Servidão E-REDES', rgb(0.02, 0.71, 0.83)],
  ] as const;
  for (const [lbl, col] of legendItems) {
    p1.drawRectangle({ x: lx, y: ly + 1, width: 8, height: 8, color: col });
    p1.drawText(sanitizeWinAnsi(lbl), { x: lx + 12, y: ly + 1, size: 7.5, font: fontReg, color: rgb(0.9, 0.94, 0.98) });
    ly -= 14;
  }
  p1.drawText(sanitizeWinAnsi('Escala: 0 ___ 25m ___ 50m | Norte N'), {
    x: mx,
    y: y - mapBoxH + 10,
    size: 7.5,
    font: fontMono,
    color: rgb(0.85, 0.9, 0.88),
  });

  y = y - mapBoxH - 22;

  // Section 3: Operational Conditions
  p1.drawText(sanitizeWinAnsi('3. CONDIÇÕES DE SEGURANÇA OPERACIONAL NA DATA DOS TRABALHOS'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 16;
  const pirMeta = PIR_SCALE[cert.pirLevelAtWork];
  const s3Rows = [
    ['Data/Hora de Registo:', new Date(cert.issuedAt).toLocaleString('pt-PT')],
    ['Índice PIR / IPMA (rcm):', `Nível ${cert.pirLevelAtWork} - ${pirMeta.designation.toUpperCase()} (Concelho DICO ${cert.dico})`],
    ['Conformidade Maquinaria:', 'Operação executada em conformidade com o Art.º 68.º do DL n.º 82/2021'],
    [
      'Entidade Executora:',
      cert.executionMode === 'CONTRACTOR'
        ? `Prestador Registado: ${cert.contractorName ?? 'Parceiro'} | NIF: ${cert.contractorNif ?? '-'} | Doc: ${cert.invoiceRef ?? '-'}`
        : 'Execução por Meios Próprios do Titular',
    ],
  ];
  for (const [lbl, val] of s3Rows) {
    p1.drawText(sanitizeWinAnsi(lbl), { x: 42, y, size: 9, font: fontBold, color: rgb(0.28, 0.33, 0.41) });
    p1.drawText(sanitizeWinAnsi(val), { x: 168, y, size: 9, font: fontReg, color: rgb(0.06, 0.09, 0.16) });
    y -= 14;
  }

  p1.drawText(sanitizeWinAnsi(`Página 1 de 2 | Certificado #${cert.shortCode}`), {
    x: 36,
    y: 26,
    size: 8,
    font: fontMono,
    color: rgb(0.45, 0.5, 0.58),
  });

  // ==================== PÁGINA 2 ====================
  const p2 = pdfDoc.addPage([595.28, 841.89]);
  p2.drawRectangle({ x: 0, y: height - 58, width, height: 58, color: rgb(0.06, 0.09, 0.16) });
  p2.drawText(sanitizeWinAnsi('EVIDÊNCIA FOTOGRÁFICA GEORREFERENCIADA E SELO CRIPTOGRÁFICO SHA-256'), {
    x: 36,
    y: height - 30,
    size: 11,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  p2.drawText(sanitizeWinAnsi(`Certificado #${cert.shortCode} | Página 2 de 2`), {
    x: 36,
    y: height - 45,
    size: 8.5,
    font: fontMono,
    color: rgb(0.75, 0.82, 0.9),
  });

  let y2 = height - 84;
  p2.drawText(sanitizeWinAnsi('4. REGISTO FOTOGRÁFICO COMPARATIVO COM TELEMETRIA EXIF / GPS VALIDADA'), {
    x: 36,
    y: y2,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y2 -= 18;

  for (const photo of cert.photos) {
    const cardH = 84;
    p2.drawRectangle({
      x: 36,
      y: y2 - cardH,
      width: width - 72,
      height: cardH,
      color: rgb(0.97, 0.98, 0.99),
      borderColor: rgb(0.8, 0.84, 0.9),
      borderWidth: 0.8,
    });
    const stageLabel = photo.stage === 'BEFORE' ? 'ANTES DA INTERVENÇÃO' : 'APÓS INTERVENÇÃO (VALIDADO)';
    p2.drawText(sanitizeWinAnsi(`[${stageLabel}] ${photo.zoneLabel}`), {
      x: 48,
      y: y2 - 18,
      size: 9.5,
      font: fontBold,
      color: photo.stage === 'AFTER' ? rgb(0.08, 0.33, 0.18) : rgb(0.55, 0.25, 0.04),
    });
    p2.drawText(
      sanitizeWinAnsi(
        `Timestamp: ${new Date(photo.takenAt).toLocaleString('pt-PT')} | GPS: ${photo.lat.toFixed(5)}° N, ${photo.lon.toFixed(5)}° W | Azimute: ${photo.azimuthDeg}° (${photo.azimuthCardinal})`
      ),
      { x: 48, y: y2 - 34, size: 8, font: fontMono, color: rgb(0.25, 0.3, 0.38) }
    );
    const noteLines = wrapTextLines(`Parecer Técnico: ${photo.aiNotes}`, 86);
    noteLines.slice(0, 2).forEach((ln, idx) => {
      p2.drawText(ln, { x: 48, y: y2 - 50 - idx * 12, size: 8.5, font: fontReg, color: rgb(0.12, 0.16, 0.22) });
    });
    y2 -= cardH + 12;
  }

  y2 -= 8;
  p2.drawText(sanitizeWinAnsi('5. LISTA DE VERIFICAÇÃO TÉCNICA (DESPACHO N.º 675/2026 & QUERCÍNEAS)'), {
    x: 36,
    y: y2,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y2 -= 18;

  const checks = [
    '[X] Faixa Inerte (0-2 m): Solo mineral / pavimento livre de ervas secas e manta morta.',
    '[X] Descontinuidade Horizontal: Estrato arbustivo cortado (< 20 cm de altura nos termos técnicos).',
    '[X] Descontinuidade Vertical: Desramação efetuada (50% da altura da árvore / mín. 4 m acima do solo).',
    '[X] Afastamento a Edifícios: Ausência de projeção de copas sobre telhados e afastamento > 5 metros.',
    `[X] Proteção Legal de Quercíneas: ${cert.protectedSpeciesCheck}`,
    ...(typeof cert.casaSeguraScore === 'number'
      ? [
          `[X] Autoprotecao Estrutural "Casa Resiliente" (AGIF/SGIFR Nov 2026): ${cert.casaSeguraScore}/100 pts (${cert.casaSeguraScore >= 85 ? 'Escalao Preferencial Multirriscos' : 'Registada'}).`,
        ]
      : []),
    ...(cert.satelliteCorroboration?.corroborated
      ? [
          `[X] ${cert.satelliteCorroboration.sealLabelPt}: dNDVI -${cert.satelliteCorroboration.deltaNdviDrop.toFixed(2)} e dBSI +${cert.satelliteCorroboration.deltaBsiRise.toFixed(2)} (${cert.satelliteCorroboration.postClearDateIso}).`,
        ]
      : []),
  ];
  for (const chk of checks) {
    const lines = wrapTextLines(chk, 92);
    for (const ln of lines) {
      p2.drawText(ln, { x: 42, y: y2, size: 8.8, font: fontReg, color: rgb(0.1, 0.14, 0.2) });
      y2 -= 14;
    }
  }

  // Seal Box with Explicit Cryptographic Timestamp Seal, Canonical Payload & SHA-256
  const sealY = 64;
  const sealH = 148;
  p2.drawRectangle({
    x: 36,
    y: sealY,
    width: width - 72,
    height: sealH,
    color: rgb(0.94, 0.97, 1.0),
    borderColor: rgb(0.01, 0.52, 0.78),
    borderWidth: 1.2,
  });
  p2.drawImage(qrImage, { x: 48, y: sealY + 28, width: 92, height: 92 });
  p2.drawText(sanitizeWinAnsi('SCAN P/ AUDITORIA'), {
    x: 52,
    y: sealY + 14,
    size: 7,
    font: fontBold,
    color: rgb(0.01, 0.4, 0.63),
  });

  p2.drawText(
    sanitizeWinAnsi('6. SELO DE TEMPO CRIPTOGRÁFICO, ED25519, RFC 3161 (.TSR) & SHA-256'),
    {
      x: 152,
      y: sealY + 128,
      size: 9,
      font: fontBold,
      color: rgb(0.01, 0.4, 0.63),
    }
  );
  p2.drawText(
    sanitizeWinAnsi(
      `Selo de Tempo (Emissão UTC): ${sealMeta.issuedAtUtcIso} (${sealMeta.issuedAtLocalPt} PT)`
    ),
    {
      x: 152,
      y: sealY + 111,
      size: 7.8,
      font: fontMono,
      color: rgb(0.06, 0.09, 0.16),
    }
  );
  p2.drawText(
    sanitizeWinAnsi(
      `ID Selo: ${sealMeta.timestampSealId}${cert.ed25519KeyId ? ` | Ed25519: ${cert.ed25519KeyId}` : ''}`
    ),
    {
      x: 152,
      y: sealY + 97,
      size: 7.6,
      font: fontMono,
      color: rgb(0.08, 0.33, 0.18),
    }
  );
  p2.drawText(
    sanitizeWinAnsi(
      cert.rfc3161TimestampIso
        ? `Carimbo Forense RFC 3161 (.tsr): ${cert.rfc3161TimestampIso} | PDF: ${sealMeta.exportedAtUtcIso}`
        : `Relatório PDF Gerado em (UTC): ${sealMeta.exportedAtUtcIso}`
    ),
    {
      x: 152,
      y: sealY + 83,
      size: 7.4,
      font: fontMono,
      color: rgb(0.25, 0.3, 0.38),
    }
  );
  p2.drawText(sanitizeWinAnsi(`URL de Verificação: ${verifyUrl}`), {
    x: 152,
    y: sealY + 69,
    size: 7.6,
    font: fontMono,
    color: rgb(0.06, 0.09, 0.16),
  });
  p2.drawText(sanitizeWinAnsi('Hash Criptográfico SHA-256 (64 hex):'), {
    x: 152,
    y: sealY + 53,
    size: 8,
    font: fontBold,
    color: rgb(0.06, 0.09, 0.16),
  });
  p2.drawText(sanitizeWinAnsi(sealMeta.sha256Hash), {
    x: 152,
    y: sealY + 39,
    size: 7.5,
    font: fontMono,
    color: rgb(0.01, 0.35, 0.58),
  });
  const edSigShort = cert.ed25519Signature
    ? `${cert.ed25519Signature.slice(0, 34)}... (Ed25519 Key ${cert.ed25519KeyId ?? 'FS-2026'})`
    : 'Assinatura Ed25519 gerada pelo servidor no registo online';
  const rfcSealLine = cert.rfc3161TimestampIso
    ? `RFC 3161 Time-Stamp: ${cert.rfc3161TimestampIso} (${cert.rfc3161Authority ?? 'TSA Qualificada'})`
    : `Selo Temporal Aplicacional: ${sealMeta.timestampSealId}`;
  const insurtechLine =
    typeof cert.casaSeguraScore === 'number'
      ? `Dossiê InsurTech Casa Segura: ${cert.casaSeguraScore}/100 (Classe ${cert.insurtechGrade ?? 'A'}) | Prova Art. 49.º/68.º DL 82/2021`
      : 'Nota Jurídica: Dossiê técnico de diligência preventiva georreferenciada (GNR/SEPNA, Município e Seguradora).';

  p2.drawText(
    sanitizeWinAnsi(
      `Assinatura Ed25519: ${edSigShort}`
    ),
    {
      x: 152,
      y: sealY + 25,
      size: 6.9,
      font: fontMono,
      color: rgb(0.08, 0.33, 0.18),
    }
  );
  p2.drawText(
    sanitizeWinAnsi(`${rfcSealLine} | ${insurtechLine}`),
    { x: 152, y: sealY + 11, size: 6.6, font: fontReg, color: rgb(0.32, 0.37, 0.45) }
  );

  p2.drawText(
    sanitizeWinAnsi(
      `Página 2 de 2 | Selo UTC: ${sealMeta.issuedAtUtcIso} | SHA-256: ${sealMeta.sha256Hash.slice(0, 24)}...`
    ),
    {
      x: 36,
      y: 26,
      size: 7.8,
      font: fontMono,
      color: rgb(0.45, 0.5, 0.58),
    }
  );

  return pdfDoc.save();
}

/**
 * Template #2: Requerimento Formal "Vizinho Incumpridor" (PDF A4 — 2 Páginas)
 */
export async function generateNeighborComplaintPdf(
  record: NeighborComplaintRecord,
  publicBaseUrl: string
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const signedSig = record.gtfSignedToken || record.signedGtfSig;
  const tokenQuery = signedSig ? `?sig=${encodeURIComponent(signedSig)}` : '';
  const gtfUrl = `${publicBaseUrl.replace(/\/$/, '')}/api/v1/gtf/${encodeURIComponent(record.reqCode)}/package.zip${tokenQuery}`;
  const qrDataUrl = await QRCode.toDataURL(gtfUrl, { margin: 1, width: 160 });
  const qrImage = await pdfDoc.embedPng(qrDataUrl);

  const p1 = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = p1.getSize();

  p1.drawRectangle({ x: 0, y: height - 76, width, height: 76, color: rgb(0.06, 0.09, 0.16) });
  p1.drawRectangle({ x: 0, y: height - 80, width, height: 4, color: rgb(0.66, 0.33, 0.97) }); // Violet alert accent

  p1.drawText(sanitizeWinAnsi('PARTICIPAÇÃO TÉCNICA FUNDAMENTADA | GESTÃO DE COMBUSTÍVEL EM PRÉDIO CONFINANTE'), {
    x: 36,
    y: height - 28,
    size: 8.8,
    font: fontBold,
    color: rgb(0.84, 0.7, 0.99),
  });
  p1.drawText(sanitizeWinAnsi('REQUERIMENTO DE FISCALIZAÇÃO E EXECUÇÃO COERCIVA'), {
    x: 36,
    y: height - 48,
    size: 14,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  p1.drawText(sanitizeWinAnsi(`Artigos 49.º, 57.º e 58.º do DL n.º 82/2021 | Ref: ${record.reqCode}`), {
    x: 36,
    y: height - 64,
    size: 8.5,
    font: fontMono,
    color: rgb(0.8, 0.85, 0.92),
  });

  let y = height - 104;
  p1.drawText(sanitizeWinAnsi(`Exmo.(a) Senhor(a) Presidente da Câmara Municipal de ${record.municipality}`), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.06, 0.09, 0.16),
  });
  y -= 14;
  p1.drawText(
    sanitizeWinAnsi(
      'C/ Conhecimento: Gabinete Técnico Florestal (GTF) / SMPC e Guarda Nacional Republicana (Núcleo SEPNA)'
    ),
    { x: 36, y, size: 8.5, font: fontReg, color: rgb(0.3, 0.35, 0.42) }
  );

  y -= 24;
  p1.drawText(sanitizeWinAnsi('1. IDENTIFICAÇÃO DO REQUERENTE (PROPRIETÁRIO / MORADOR EM RISCO)'), {
    x: 36,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 15;

  const reqRows = [
    ['Nome Completo / NIF:', `${record.complainantName} | NIF: ${record.complainantNif}`],
    ['Morada do Edifício:', `${record.complainantAddress} (${record.parish}, ${record.municipality})`],
    ['Contactos p/ Notificação:', `Tel: ${record.complainantPhone} | Email: ${record.complainantEmail}`],
    ['Diligência Própria:', record.ownCertRef ? `Faixa própria executada e certificada (#${record.ownCertRef})` : 'Propriedade habitacional confinante mantida limpa'],
  ];
  for (const [lbl, val] of reqRows) {
    p1.drawText(sanitizeWinAnsi(lbl), { x: 42, y, size: 8.8, font: fontBold, color: rgb(0.28, 0.33, 0.41) });
    p1.drawText(sanitizeWinAnsi(val), { x: 168, y, size: 8.8, font: fontReg, color: rgb(0.06, 0.09, 0.16) });
    y -= 14;
  }

  y -= 12;
  p1.drawText(sanitizeWinAnsi('2. IDENTIFICAÇÃO GEORREFERENCIADA DO PRÉDIO EM INCUMPRIMENTO (VIZINHO)'), {
    x: 36,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.48, 0.18, 0.78),
  });
  y -= 15;

  const nbRows = [
    ['Freguesia / DICOFRE:', `${record.parish}, ${record.municipality} (DICOFRE: ${record.dicofre})`],
    ['Confrontação Relativa:', `Estrema ${record.confrontationSide} da habitação do Requerente`],
    [
      'Coordenadas WGS84:',
      `${record.neighborCentroidWgs84.lat.toFixed(6)}° N, ${record.neighborCentroidWgs84.lon.toFixed(6)}° W`,
    ],
    [
      'Coordenadas PT-TM06:',
      `X: ${record.neighborCentroidPtTm06.x.toFixed(1)} m, Y: ${record.neighborCentroidPtTm06.y.toFixed(1)} m (EPSG:3763 Oficial)`,
    ],
    [
      'Cota Mínima à Fachada:',
      `VEGETAÇÃO CONTÍNUA A ${record.minDistanceFacadeM.toFixed(2)} METROS DA PAREDE EXTERIOR`,
    ],
    [
      'Biomassa / Espécies:',
      `${record.dominantSpecies} (Altura est.: ${record.shrubHeightM.toFixed(2)} m | Satélite Sentinel-2 NDVI: ${record.neighborNdvi.toFixed(2)})`,
    ],
  ];
  for (const [lbl, val] of nbRows) {
    p1.drawText(sanitizeWinAnsi(lbl), { x: 42, y, size: 8.8, font: fontBold, color: rgb(0.28, 0.33, 0.41) });
    p1.drawText(sanitizeWinAnsi(val), { x: 168, y, size: 8.8, font: fontReg, color: rgb(0.06, 0.09, 0.16) });
    y -= 14;
  }

  y -= 14;
  // Vector distance diagram
  const diagH = 115;
  p1.drawRectangle({
    x: 36,
    y: y - diagH,
    width: width - 72,
    height: diagH,
    color: rgb(0.11, 0.14, 0.2),
    borderColor: rgb(0.66, 0.33, 0.97),
    borderWidth: 1,
  });
  // Purple neighbor polygon on left
  p1.drawRectangle({
    x: 64,
    y: y - diagH + 22,
    width: 165,
    height: diagH - 44,
    color: rgb(0.66, 0.33, 0.97),
    opacity: 0.45,
    borderColor: rgb(0.84, 0.7, 0.99),
    borderWidth: 1.5,
  });
  p1.drawText(sanitizeWinAnsi('PRÉDIO CONFINANTE EM INFRAÇÃO'), {
    x: 74,
    y: y - 46,
    size: 7.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  p1.drawText(sanitizeWinAnsi(`NDVI Satélite: ${record.neighborNdvi.toFixed(2)} (Carga Alta)`), {
    x: 74,
    y: y - 60,
    size: 7.5,
    font: fontMono,
    color: rgb(0.92, 0.85, 1),
  });

  // White building on right + red distance line
  p1.drawRectangle({ x: 315, y: y - diagH + 34, width: 70, height: 46, color: rgb(1, 1, 1) });
  p1.drawText(sanitizeWinAnsi('HABITAÇÃO'), { x: 325, y: y - diagH + 54, size: 7.5, font: fontBold, color: rgb(0.06, 0.09, 0.16) });
  p1.drawLine({
    start: { x: 229, y: y - diagH + 57 },
    end: { x: 315, y: y - diagH + 57 },
    thickness: 2,
    color: rgb(0.95, 0.25, 0.35),
  });
  p1.drawText(sanitizeWinAnsi(`${record.minDistanceFacadeM.toFixed(2)} m`), {
    x: 254,
    y: y - diagH + 64,
    size: 9,
    font: fontBold,
    color: rgb(0.98, 0.8, 0.08),
  });
  p1.drawText(sanitizeWinAnsi('Faixa obrigatória 50 m (DL 82/2021)'), {
    x: 400,
    y: y - diagH + 54,
    size: 8,
    font: fontReg,
    color: rgb(0.85, 0.9, 0.96),
  });

  y = y - diagH - 22;
  p1.drawText(sanitizeWinAnsi('3. FUNDAMENTAÇÃO FACTUAL E ENQUADRAMENTO JURÍDICO'), {
    x: 36,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 16;

  const bodyLines = wrapTextLines(record.formalPetitionText, 92);
  const p1Body = bodyLines.slice(0, 12);
  const p2Body = bodyLines.slice(12);

  for (const ln of p1Body) {
    p1.drawText(ln, { x: 36, y, size: 8.8, font: fontReg, color: rgb(0.1, 0.14, 0.2) });
    y -= 13;
  }

  p1.drawText(sanitizeWinAnsi(`Página 1 de 2 | Dossiê GTF #${record.reqCode}`), {
    x: 36,
    y: 26,
    size: 8,
    font: fontMono,
    color: rgb(0.45, 0.5, 0.58),
  });

  // ==================== PÁGINA 2 ====================
  const p2 = pdfDoc.addPage([595.28, 841.89]);
  p2.drawRectangle({ x: 0, y: height - 54, width, height: 54, color: rgb(0.06, 0.09, 0.16) });
  p2.drawText(sanitizeWinAnsi(`CONTINUAÇÃO DO REQUERIMENTO E DOSSIÊ SIG MUNICIPAL | #${record.reqCode}`), {
    x: 36,
    y: height - 32,
    size: 10.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  let y2 = height - 80;
  for (const ln of p2Body) {
    p2.drawText(ln, { x: 36, y: y2, size: 9, font: fontReg, color: rgb(0.1, 0.14, 0.2) });
    y2 -= 13.5;
  }

  y2 -= 14;
  p2.drawText(sanitizeWinAnsi('4. PEDIDO DE INTERVENÇÃO URGENTE (EXECUÇÃO COERCIVA)'), {
    x: 36,
    y: y2,
    size: 10,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y2 -= 16;

  const pedidos = [
    'a) A realização de vistoria técnica prioritária pelo Gabinete Técnico Florestal (GTF) ou patrulha GNR/SEPNA;',
    'b) A notificação imediata do(s) proprietário(s) (via acesso autárquico à matriz AT/BUPi ou edital de 5 dias);',
    'c) Mantendo-se o incumprimento, a EXECUÇÃO COERCIVA imediata dos trabalhos pela Câmara Municipal, a expensas do infrator (Art.º 58.º DL 82/2021);',
    'd) A comunicação ao Requerente, por via eletrónica, do número de registo do processo administrativo.',
  ];
  for (const item of pedidos) {
    for (const ln of wrapTextLines(item, 92)) {
      p2.drawText(ln, { x: 42, y: y2, size: 8.8, font: fontReg, color: rgb(0.1, 0.14, 0.2) });
      y2 -= 13.5;
    }
    y2 -= 3;
  }

  y2 -= 24;
  p2.drawText(
    sanitizeWinAnsi(`Pede deferimento,   ${record.municipality}, ${new Date(record.issuedAt).toLocaleDateString('pt-PT')}`),
    { x: 36, y: y2, size: 9.5, font: fontBold, color: rgb(0.06, 0.09, 0.16) }
  );
  y2 -= 32;
  p2.drawText(sanitizeWinAnsi('Assinatura do Requerente: _______________________________________________________'), {
    x: 36,
    y: y2,
    size: 9,
    font: fontReg,
    color: rgb(0.2, 0.25, 0.32),
  });

  // Municipal GTF GeoJSON QR Footer
  const boxY = 86;
  p2.drawRectangle({
    x: 36,
    y: boxY,
    width: width - 72,
    height: 106,
    color: rgb(0.96, 0.94, 1.0),
    borderColor: rgb(0.66, 0.33, 0.97),
    borderWidth: 1.2,
  });
  p2.drawImage(qrImage, { x: 48, y: boxY + 9, width: 88, height: 88 });
  p2.drawText(sanitizeWinAnsi('DOSSIÊ GEOGRÁFICO DIGITAL P/ GABINETE TÉCNICO FLORESTAL (SIG / QGIS / ARCGIS)'), {
    x: 148,
    y: boxY + 82,
    size: 8.5,
    font: fontBold,
    color: rgb(0.42, 0.13, 0.66),
  });
  p2.drawText(sanitizeWinAnsi('O técnico municipal pode descarregar diretamente o polígono GeoJSON / KML em:'), {
    x: 148,
    y: boxY + 64,
    size: 8.2,
    font: fontReg,
    color: rgb(0.15, 0.18, 0.25),
  });
  p2.drawText(sanitizeWinAnsi(gtfUrl), {
    x: 148,
    y: boxY + 46,
    size: 7.5,
    font: fontMono,
    color: rgb(0.06, 0.09, 0.16),
  });
  p2.drawText(sanitizeWinAnsi('Sistema de Coordenadas: CRS84 (WGS84) + Atributos Métricos PT-TM06 (EPSG:3763).'), {
    x: 148,
    y: boxY + 24,
    size: 7.5,
    font: fontReg,
    color: rgb(0.35, 0.4, 0.48),
  });

  return pdfDoc.save();
}

/**
 * Template #3: Folha A4 de Instruções Visuais a Cores — Balcão Junta de Freguesia / BUPi ("FaixaSegura Sénior" — FS2-050)
 * Zero login, zero email, large high-contrast typography for elderly rural landowners.
 */
export async function generateParishKioskA4InstructionsPdf(
  parcel: ParcelRecord,
  publicBaseUrl = 'https://faixasegura.pt'
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(`Folha de Instruções de Limpeza — ${parcel.parish} (${parcel.municipality})`));
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  const qrUrl = `${publicBaseUrl.replace(/\/$/, '')}/?mode=junta`;
  const qrDataUrl = await QRCode.toDataURL(qrUrl, { margin: 1, width: 140 });
  const qrImage = await pdfDoc.embedPng(qrDataUrl);

  // Header Banner
  page.drawRectangle({ x: 0, y: height - 92, width, height: 92, color: rgb(0.06, 0.12, 0.2) });
  page.drawRectangle({ x: 0, y: height - 97, width, height: 5, color: rgb(0.09, 0.64, 0.29) });
  page.drawText(sanitizeWinAnsi('BALCÃO DA JUNTA DE FREGUESIA / BUPi — GUIA PRÁTICO DE LIMPEZA'), {
    x: 36,
    y: height - 30,
    size: 10.5,
    font: fontBold,
    color: rgb(0.45, 0.92, 0.62),
  });
  page.drawText(sanitizeWinAnsi('COMO LIMPAR O SEU TERRENO ATÉ 30 DE JUNHO DE 2026'), {
    x: 36,
    y: height - 56,
    size: 16,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    sanitizeWinAnsi(
      `${parcel.municipality} | Freguesia: ${parcel.parish} | Referência: ${parcel.matrixArticle} (${parcel.bupiRggId})`
    ),
    { x: 36, y: height - 78, size: 10, font: fontReg, color: rgb(0.88, 0.92, 0.97) }
  );

  let y = height - 126;
  page.drawText(sanitizeWinAnsi('1. AS 3 FAIXAS OBRIGATÓRIAS À VOLTA DA CASA (DESPACHO N.º 675/2026)'), {
    x: 36,
    y,
    size: 12,
    font: fontBold,
    color: rgb(0.06, 0.12, 0.2),
  });
  y -= 18;

  // High-contrast Color Visual Diagram
  const diagH = 158;
  page.drawRectangle({
    x: 36,
    y: y - diagH,
    width: width - 72,
    height: diagH,
    color: rgb(0.96, 0.98, 0.96),
    borderColor: rgb(0.7, 0.78, 0.74),
    borderWidth: 1.2,
  });
  const cx = 155;
  const cy = y - diagH / 2;
  page.drawCircle({ x: cx, y: cy, size: 62, color: rgb(0.96, 0.62, 0.04), opacity: 0.35 });
  page.drawCircle({ x: cx, y: cy, size: 38, color: rgb(0.92, 0.35, 0.05), opacity: 0.55 });
  page.drawCircle({ x: cx, y: cy, size: 22, color: rgb(0.88, 0.11, 0.28), opacity: 0.85 });
  page.drawRectangle({ x: cx - 11, y: cy - 9, width: 22, height: 18, color: rgb(1, 1, 1) });

  const bands = [
    [
      'VERMELHO (0 a 2 metros da parede):',
      `Área no seu terreno: ${parcel.spatial.zone1ImmediateM2.toFixed(0)} m² — Chão totalmente limpo (brita, laje ou terra sem ervas secas, lenha ou botijas).`,
      rgb(0.82, 0.08, 0.24),
    ],
    [
      'LARANJA (2 a 10 metros da casa):',
      `Área: ${parcel.spatial.zone2NearM2.toFixed(0)} m² — Cortar mato rente e podar ramos até 4 m de altura. Nenhuma copa a menos de 5 m do telhado.`,
      rgb(0.85, 0.32, 0.04),
    ],
    [
      'AMARELO (10 a 50 metros no mato):',
      `Área: ${parcel.spatial.zone3ExtendedM2.toFixed(0)} m² — Mato abaixo de 20 cm. Copas afastadas 4 m (ou 10 m em pinheiros e eucaliptos).`,
      rgb(0.72, 0.45, 0.02),
    ],
  ] as const;

  let by = y - 22;
  for (const [bTitle, bDesc, bCol] of bands) {
    page.drawRectangle({ x: 242, y: by - 1, width: 10, height: 10, color: bCol });
    page.drawText(sanitizeWinAnsi(bTitle), { x: 258, y: by, size: 9.8, font: fontBold, color: bCol });
    by -= 13;
    for (const ln of wrapTextLines(bDesc, 54)) {
      page.drawText(ln, { x: 258, y: by, size: 8.8, font: fontReg, color: rgb(0.12, 0.15, 0.2) });
      by -= 12;
    }
    by -= 6;
  }

  y = y - diagH - 26;
  page.drawText(sanitizeWinAnsi('2. REGRAS DE OURO PARA EVITAR COIMAS E ACIDENTES'), {
    x: 36,
    y,
    size: 12,
    font: fontBold,
    color: rgb(0.06, 0.12, 0.2),
  });
  y -= 20;

  const goldenRules = [
    `AREA TOTAL A LIMPAR NO LOTE: ${parcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m² (de ${parcel.spatial.totalAreaM2.toFixed(0)} m² totais).`,
    parcel.hasProtectedOaks
      ? 'ATENÇÃO SOBREIROS E AZINHEIRAS: É PROIBIDO CORTAR sem licença do ICNF (DL 169/2001). Limpe apenas o mato por baixo.'
      : 'SOBREIROS, AZINHEIRAS E AZEVINHOS: Nunca abata árvores protegidas sem licença prévia do ICNF.',
    parcel.hasEredesLine
      ? `LINHA ELÉTRICA E-REDES: ${parcel.spatial.thirdPartyEasementM2.toFixed(0)} m² debaixo dos cabos são obrigação da E-REDES (Ligue 800 506 506).`
      : 'DIAS DE CALOR E VENTO (Risco Muito Elevado / Máximo): Proibido usar disco metálico ou fazer queimadas.',
    'SOBRANTES SEM FOGO: Peça na Junta de Freguesia o "Dia do Destroçador na Aldeia" em vez de queimar.',
  ];

  for (const rule of goldenRules) {
    for (const ln of wrapTextLines(`[OK] ${rule}`, 84)) {
      page.drawText(ln, { x: 42, y, size: 10.2, font: fontReg, color: rgb(0.08, 0.11, 0.16) });
      y -= 16;
    }
    y -= 4;
  }

  // Bottom Contact & QR Box
  const footerY = 48;
  page.drawRectangle({
    x: 36,
    y: footerY,
    width: width - 72,
    height: 112,
    color: rgb(0.94, 0.97, 1.0),
    borderColor: rgb(0.06, 0.35, 0.58),
    borderWidth: 1.2,
  });
  page.drawImage(qrImage, { x: 48, y: footerY + 12, width: 88, height: 88 });
  page.drawText(sanitizeWinAnsi('CONTACTOS ÚTEIS PARA APOIO AO PROPRIETÁRIO'), {
    x: 150,
    y: footerY + 86,
    size: 10.5,
    font: fontBold,
    color: rgb(0.06, 0.28, 0.48),
  });
  page.drawText(sanitizeWinAnsi('Linha SOS Ambiente e Território (GNR / SEPNA): 808 200 520'), {
    x: 150,
    y: footerY + 66,
    size: 9.8,
    font: fontBold,
    color: rgb(0.08, 0.12, 0.18),
  });
  page.drawText(sanitizeWinAnsi('Avarias / Faixas Rede Elétrica E-REDES: 800 506 506 | Emergência: 112'), {
    x: 150,
    y: footerY + 48,
    size: 9.5,
    font: fontReg,
    color: rgb(0.15, 0.2, 0.28),
  });
  page.drawText(
    sanitizeWinAnsi(
      `Coordenadas PT-TM06 (EPSG:3763): X=${parcel.spatial.centroidPtTm06.x} m | Y=${parcel.spatial.centroidPtTm06.y} m`
    ),
    { x: 150, y: footerY + 28, size: 8.5, font: fontMono, color: rgb(0.25, 0.32, 0.4) }
  );
  page.drawText(sanitizeWinAnsi('Folha impressa gratuitamente no Balcão BUPi / Junta — Sem registo de dados pessoais.'), {
    x: 150,
    y: footerY + 12,
    size: 8,
    font: fontReg,
    color: rgb(0.35, 0.42, 0.5),
  });

  return pdfDoc.save();
}

/**
 * Template #4: Dossier Técnico Pós-Incêndio Sentinel-2 dNBR & Erosão Outonal (FS2-059)
 */
export async function generatePostFireDnbrDossierPdf(
  parcel: ParcelRecord,
  report: PostFireDnbrReport
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(`Dossier Pós-Incêndio dNBR — ${parcel.label}`));
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  page.drawRectangle({ x: 0, y: height - 80, width, height: 80, color: rgb(0.14, 0.08, 0.08) });
  page.drawRectangle({ x: 0, y: height - 84, width, height: 4, color: rgb(0.88, 0.24, 0.12) });
  page.drawText(sanitizeWinAnsi('FAIXASEGURA | AVALIAÇÃO RADIOMÉTRICA PÓS-INCÊNDIO SENTINEL-2 (dNBR)'), {
    x: 36,
    y: height - 28,
    size: 9,
    font: fontBold,
    color: rgb(0.98, 0.72, 0.55),
  });
  page.drawText(sanitizeWinAnsi('DOSSIER DE SEVERIDADE DE FOGO E ESTABILIZAÇÃO DE SOLOS'), {
    x: 36,
    y: height - 50,
    size: 14,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    sanitizeWinAnsi(`Prédio: ${parcel.label} (${parcel.bupiRggId}) | Concelho: ${parcel.municipality}`),
    { x: 36, y: height - 68, size: 8.8, font: fontMono, color: rgb(0.9, 0.86, 0.84) }
  );

  let y = height - 114;
  const rows = [
    ['Janela Multiespectral Sentinel-2:', `${report.preFireDateIso} (Pré-Fogo) -> ${report.postFireDateIso} (Pós-Fogo)`],
    ['Índice NBR (B8A - B12 / B8A + B12):', `NBR Pré: ${report.nbrPreFire.toFixed(3)} | NBR Pós: ${report.nbrPostFire.toFixed(3)} | dNBR: ${report.deltaNbr.toFixed(3)}`],
    ['Classe Oficial USGS / EFFIS:', report.severityLabelPt],
    ['Área Estimada Afetada:', `${report.estimatedAffectedAreaM2.toFixed(1)} m² (${report.estimatedAffectedAreaPct}% de ${parcel.spatial.totalAreaM2.toFixed(1)} m²)`],
    ['Risco Escorrência Cinzas Outono:', report.autumnAshErosionRisk],
  ];
  for (const [lbl, val] of rows) {
    page.drawText(sanitizeWinAnsi(lbl), { x: 36, y, size: 9.2, font: fontBold, color: rgb(0.25, 0.28, 0.34) });
    page.drawText(sanitizeWinAnsi(val), { x: 215, y, size: 9.2, font: fontReg, color: rgb(0.08, 0.1, 0.14) });
    y -= 18;
  }

  y -= 12;
  page.drawText(sanitizeWinAnsi('PARECER HIDROLÓGICO E RISCO DE ESCORRÊNCIA OUTONAL'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.68, 0.18, 0.08),
  });
  y -= 16;
  for (const ln of wrapTextLines(report.autumnErosionAdvisoryPt, 88)) {
    page.drawText(ln, { x: 36, y, size: 9.2, font: fontReg, color: rgb(0.12, 0.14, 0.18) });
    y -= 14;
  }

  y -= 16;
  page.drawText(sanitizeWinAnsi('MEDIDAS DE ESTABILIZAÇÃO DE EMERGÊNCIA PÓS-INCÊNDIO (EEPI / ICNF)'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.08, 0.33, 0.18),
  });
  y -= 16;
  for (const act of report.emergencyStabilizationActionsPt) {
    for (const ln of wrapTextLines(`- ${act}`, 88)) {
      page.drawText(ln, { x: 42, y, size: 9, font: fontReg, color: rgb(0.12, 0.14, 0.18) });
      y -= 14;
    }
    y -= 4;
  }

  y -= 16;
  page.drawText(sanitizeWinAnsi('SÍNTESE PARA SEGURADORA MULTIRRISCOS / FUNDO DE EMERGÊNCIA MUNICIPAL'), {
    x: 36,
    y,
    size: 10.5,
    font: fontBold,
    color: rgb(0.06, 0.24, 0.45),
  });
  y -= 16;
  for (const ln of wrapTextLines(report.insuranceClaimSummaryPt, 88)) {
    page.drawText(ln, { x: 36, y, size: 9, font: fontMono, color: rgb(0.1, 0.14, 0.2) });
    y -= 14;
  }

  return pdfDoc.save();
}

/**
 * Template #5 (FS3-036): Ficha Pré-Preenchida de Manifesto de Corte de Resinosas (SiNMP Nemátodo)
 * & Requerimento Prévio ICNF de Intervenção em Sobreiro / Azinheira (DL n.º 169/2001).
 */
export async function generateIcnfManifestAndQuercusPdf(params: {
  manifest: import('../types/domain.ts').IcnfForestryManifestSummary;
  ownerName: string;
  ownerNif: string;
  matrixArticle: string;
}): Promise<Uint8Array> {
  const { manifest } = params;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    sanitizeWinAnsi(`Manifesto ICNF SiNMP e Quercineas — ${manifest.manifestId}`)
  );
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  page.drawRectangle({ x: 0, y: height - 86, width, height: 86, color: rgb(0.06, 0.2, 0.14) });
  page.drawText(
    sanitizeWinAnsi('DOSSIÊ PRÉ-PREENCHIDO ICNF — SiNMP (RESINOSAS) & DL 169/2001 (SOBRO/AZINHO)'),
    { x: 36, y: height - 30, size: 10, font: fontBold, color: rgb(0.55, 0.94, 0.72) }
  );
  page.drawText(
    sanitizeWinAnsi(`MANIFESTO TÉCNICO DE DESBASTE FGC #${manifest.manifestId}`),
    { x: 36, y: height - 52, size: 14, font: fontBold, color: rgb(1, 1, 1) }
  );
  page.drawText(
    sanitizeWinAnsi(
      `${manifest.municipality} · ${manifest.parish} (DICOFRE ${manifest.dicofre}) | Artigo: ${params.matrixArticle}`
    ),
    { x: 36, y: height - 72, size: 9.5, font: fontReg, color: rgb(0.86, 0.93, 0.89) }
  );

  let y = height - 116;
  const rows: Array<[string, string]> = [
    ['Declarante / Titular', `${params.ownerName} (NIF: ${params.ownerNif})`],
    [
      'Coordenadas Oficiais ETRS89 / PT-TM06 (EPSG:3763)',
      `X = ${manifest.centroidPtTm06.x.toFixed(2)} m | Y = ${manifest.centroidPtTm06.y.toFixed(2)} m`,
    ],
    [
      'Enquadramento Fitossanitário (SiNMP)',
      'Zona de Restrição NMP (Bursaphelenchus xylophilus — DL n.º 95/2011)',
    ],
    [
      'Árvores a Desbastar na FGC (Despacho n.º 675/2026)',
      `${manifest.estimatedResinousTreesToFell} exemplares (afastamento obrigatório 10 m entre copas)`,
    ],
    [
      'Volume Estimado Pinheiro-bravo (Pinus pinaster)',
      `${manifest.estimatedPinusVolumeM3.toFixed(2)} m3 (sujeito a Manifesto SiNMP prévio ao transporte)`,
    ],
    [
      'Volume Estimado Eucalipto (Eucalyptus globulus)',
      `${manifest.estimatedEucalyptusVolumeM3.toFixed(2)} m3 (comunicação SiCOR / DL n.º 31/2020)`,
    ],
    [
      'Quercíneas Protegidas Inventariadas (DL n.º 169/2001)',
      `${manifest.protectedQuercusCount} exemplar(es) — Modalidade: ${manifest.quercusRequestedAction}`,
    ],
  ];

  for (const [label, val] of rows) {
    page.drawText(sanitizeWinAnsi(label), {
      x: 36,
      y,
      size: 9,
      font: fontBold,
      color: rgb(0.08, 0.28, 0.18),
    });
    y -= 14;
    page.drawText(sanitizeWinAnsi(val), {
      x: 36,
      y,
      size: 9.5,
      font: fontMono,
      color: rgb(0.1, 0.14, 0.2),
    });
    y -= 20;
  }

  y -= 8;
  page.drawText(sanitizeWinAnsi('RESUMO PRONTO A COPIAR PARA OS PORTAIS OFICIAIS ICNF (SiNMP / RU):'), {
    x: 36,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.06, 0.2, 0.14),
  });
  y -= 16;
  for (const ln of wrapTextLines(manifest.copyReadySummaryPt, 88)) {
    page.drawText(ln, { x: 36, y, size: 8.8, font: fontReg, color: rgb(0.12, 0.15, 0.2) });
    y -= 13.5;
  }

  y -= 14;
  page.drawText(
    sanitizeWinAnsi(`Portal SiNMP: ${manifest.sinmpPortalUrl}   |   Balcão RU ICNF: ${manifest.icnfRuPortalUrl}`),
    { x: 36, y, size: 8.5, font: fontMono, color: rgb(0.2, 0.3, 0.42) }
  );

  return pdfDoc.save();
}

/**
 * Template #6 (FS3-051): Minuta Oficial de Resposta à Câmara Municipal / GTF / GNR SEPNA
 * comunicando o início imediato da execução voluntária dentro do prazo legal.
 */
export async function generateMunicipalEnforcementResponsePdf(params: {
  simulation: import('../types/domain.ts').EnforcementNoticeSimulationResult;
  ownerName: string;
  ownerNif: string;
}): Promise<Uint8Array> {
  const { simulation } = params;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(`Minuta Resposta Notificacao GTF — ${simulation.noticeId}`));
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  page.drawRectangle({ x: 0, y: height - 82, width, height: 82, color: rgb(0.12, 0.15, 0.24) });
  page.drawText(
    sanitizeWinAnsi('MINUTA FORMAL DE COMUNICAÇÃO DE INÍCIO DE LIMPEZA VOLUNTÁRIA (SGIFR)'),
    { x: 36, y: height - 30, size: 10, font: fontBold, color: rgb(0.98, 0.78, 0.32) }
  );
  page.drawText(
    sanitizeWinAnsi(`PRAZO VOLUNTÁRIO ATÉ ${simulation.voluntaryDeadlineIso} (${simulation.voluntaryComplianceDays} DIAS)`),
    { x: 36, y: height - 52, size: 13.5, font: fontBold, color: rgb(1, 1, 1) }
  );
  page.drawText(
    sanitizeWinAnsi(`Requerente: ${params.ownerName} | NIF: ${params.ownerNif}`),
    { x: 36, y: height - 70, size: 9.5, font: fontReg, color: rgb(0.85, 0.89, 0.95) }
  );

  let y = height - 114;
  for (const paragraph of simulation.formalResponseDraftPt.split('\n\n')) {
    for (const ln of wrapTextLines(paragraph, 88)) {
      page.drawText(ln, { x: 36, y, size: 9.5, font: fontReg, color: rgb(0.1, 0.14, 0.2) });
      y -= 14;
    }
    y -= 10;
  }

  y -= 12;
  page.drawText(sanitizeWinAnsi('ENQUADRAMENTO CONTRAORDENACIONAL EVITADO COM EXECUÇÃO VOLUNTÁRIA:'), {
    x: 36,
    y,
    size: 9.5,
    font: fontBold,
    color: rgb(0.65, 0.15, 0.12),
  });
  y -= 15;
  page.drawText(
    sanitizeWinAnsi(
      `Coima prevista (Art. 72. DL 82/2021): ${simulation.statutoryFineMinEur} EUR a ${simulation.statutoryFineMaxEur} EUR + Despesa Coerciva Est.: ~${simulation.estimatedCoerciveClearingCostEur} EUR`
    ),
    { x: 36, y, size: 8.8, font: fontMono, color: rgb(0.15, 0.18, 0.24) }
  );

  y -= 42;
  page.drawText(
    sanitizeWinAnsi(`Data: ${new Date().toLocaleDateString('pt-PT')}   |   Assinatura: __________________________________________`),
    { x: 36, y, size: 9.5, font: fontReg, color: rgb(0.15, 0.2, 0.28) }
  );

  return pdfDoc.save();
}


