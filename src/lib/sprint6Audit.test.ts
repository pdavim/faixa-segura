import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { isParishDeskKioskMode } from './appShellMode.ts';
import {
  DEFAULT_HOME_HARDENING_6POINT,
  evaluateHomeHardening6Point,
  getResilientFloraByClimateZone,
  inferDefaultClimateZoneFromDistrict,
  summarizeParishChipperRequests,
} from './homeHardeningAndFloraEngine.ts';
import {
  computePostFireDnbrAndAshErosionReport,
  computeTopographicChimneyRothermel300m,
} from './parcelHazardMonitor.ts';
import {
  generateComplianceCertificatePdf,
  generateParishKioskA4InstructionsPdf,
  generatePostFireDnbrDossierPdf,
} from './pdfTemplates.ts';
import { detectSentinel2ClearingCompletion } from './pirTrendEngine.ts';
import {
  buildOpenSslTsVerifyCliCommand,
  isCertificateInOfflinePocketPass,
  saveCertificateToOfflinePocketPass,
} from './qrVerification.ts';
import { compute3dBiomassAndMachineryBulletin } from './spatialEngine.ts';
import { evaluateParcelPublicGrantsEligibility } from './vectorContextIngestor.ts';
import { verifyB2bInsurtechApiKeyValue } from '../server/middlewares/security.ts';
import { computeB2bUnderwritingScore } from '../server/routes/insurtechApiRouter.ts';
import {
  buildRfc3161Sha256DerRequest,
  generateCertificateWalletPkpassZip,
  issueRfc3161TimestampToken,
  verifyRfc3161TimestampToken,
} from '../server/services/cryptoSigningService.ts';
import {
  answerLegalQuestionRagGrounded,
  retrieveRelevantLegalChunks,
} from '../server/services/geminiAndOllamaService.ts';
import { createAppStateStore } from '../server/state/appStateStore.ts';

test('FS2-035: RFC 3161 Trusted Timestamping DER request, token issuance, and verification', async () => {
  const sampleSha256 = 'a'.repeat(64);
  const derReq = buildRfc3161Sha256DerRequest(sampleSha256);
  assert.equal(derReq[0], 0x30, 'RFC 3161 TimeStampReq must start with ASN.1 SEQUENCE tag 0x30');
  assert.ok(derReq.byteLength > 40);

  const minted = await issueRfc3161TimestampToken(sampleSha256, '2026-06-01T10:00:00.000Z');
  assert.ok(minted.rfc3161TokenBase64.length > 32);

  const check = verifyRfc3161TimestampToken({
    rfc3161TokenBase64: minted.rfc3161TokenBase64,
    expectedSha256Hex: sampleSha256,
  });
  assert.equal(check.valid, true);
  assert.equal(check.messageImprintMatches, true);

  const cli = buildOpenSslTsVerifyCliCommand('FS-20260524-7D9E', sampleSha256);
  assert.match(cli, /openssl ts -verify -digest a{64} -in FS-20260524-7D9E\.tsr/);
});

test('FS2-036 & FS2-054: Home Hardening 6-point SGIFR checklist & Resilient Flora Guide by climate zone', () => {
  const full6 = evaluateHomeHardening6Point({
    guttersCleanNoNeedles: true,
    chimneySparkMesh3mm: true,
    shuttersNonWoodOrProtected: true,
    noReedHeatherFence10m: true,
    gasAndFirewoodCleared10m: true,
    waterSprinklerHoseReady: true,
  });
  assert.equal(full6.score0to100, 100);
  assert.equal(full6.grade, 'A');
  assert.equal(full6.insurerDiscountEligible, true);

  const partial = evaluateHomeHardening6Point({
    ...DEFAULT_HOME_HARDENING_6POINT,
    guttersCleanNoNeedles: false,
    gasAndFirewoodCleared10m: false,
  });
  assert.equal(partial.insurerDiscountEligible, false);
  assert.ok(partial.criticalGapsPt.length >= 2);

  assert.equal(inferDefaultClimateZoneFromDistrict('Porto'), 'NORTE_ATLANTICO');
  assert.equal(inferDefaultClimateZoneFromDistrict('Évora'), 'SUL_MEDITERRANICO');
  assert.equal(inferDefaultClimateZoneFromDistrict('Castelo Branco'), 'CENTRO_INTERIOR');

  const southFlora = getResilientFloraByClimateZone('SUL_MEDITERRANICO');
  assert.ok(southFlora.length >= 2);
  assert.ok(southFlora.some((p) => /Alfarrobeira|Medronheiro/i.test(p.commonNamePt)));
});

test('FS2-048: Anonymized HITL Active Learning store and PostGIS cv_hitl_feedback schema', () => {
  const stores = createAppStateStore({ skipInfraInit: true });
  assert.ok(Array.isArray(stores.activeLearningFeedbackStore));
  assert.ok(stores.activeLearningFeedbackStore.length >= 1);
  assert.equal(stores.activeLearningFeedbackStore[0].explicitGdprOptIn, true);

  const sql = fs.readFileSync(path.resolve(process.cwd(), 'db/schema_postgis.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS (faixasegura\.)?cv_hitl_feedback/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS vector/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS (faixasegura\.)?sgifr_legal_rag_chunks/);
});

test('FS2-049: Community ChipperDay route triggers automatically at >= 5 parish neighbors', () => {
  const stores = createAppStateStore({ skipInfraInit: true });
  const targetParcel = stores.parcelsStore[0];
  const before = summarizeParishChipperRequests({
    requests: stores.chipperPickupStore,
    dicofre: targetParcel.dicofre,
    parish: targetParcel.parish,
    municipality: targetParcel.municipality,
    dico: targetParcel.dico,
  });
  assert.equal(before.activeRequestsCount, 4);
  assert.equal(before.routeTriggered, false);
  assert.equal(before.remainingToTrigger, 1);

  const fifth = {
    ...stores.chipperPickupStore[0],
    id: 'chip-5th',
    estimatedSlashM3: 3.5,
  };
  const after = summarizeParishChipperRequests({
    requests: [fifth, ...stores.chipperPickupStore],
    dicofre: targetParcel.dicofre,
    parish: targetParcel.parish,
    municipality: targetParcel.municipality,
    dico: targetParcel.dico,
  });
  assert.equal(after.activeRequestsCount, 5);
  assert.equal(after.routeTriggered, true);
  assert.equal(after.remainingToTrigger, 0);
});

test('FS2-050: Parish Desk Kiosk URL detection (?mode=junta) and A4 color PDF generator', async () => {
  assert.equal(isParishDeskKioskMode('?mode=junta'), true);
  assert.equal(isParishDeskKioskMode('?mode=bupi'), true);
  assert.equal(isParishDeskKioskMode('?junta=1'), true);
  assert.equal(isParishDeskKioskMode('?tab=map'), false);

  const { parcelsStore } = createAppStateStore({ skipInfraInit: true });
  const pdfBytes = await generateParishKioskA4InstructionsPdf(
    parcelsStore[0],
    'https://faixasegura.pt'
  );
  assert.ok(pdfBytes.byteLength > 1500);
  const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
  assert.equal(header, '%PDF-');
});

test('FS2-053: Apple/Google Wallet .pkpass archive & Offline Pocket Pass storage', () => {
  const { certificatesStore: certs } = createAppStateStore({ skipInfraInit: true });
  const pkpassBytes = generateCertificateWalletPkpassZip(certs[0], 'https://faixasegura.pt');
  const unzipped = unzipSync(pkpassBytes);
  assert.ok(unzipped['pass.json'], 'pass.json must exist inside .pkpass archive');
  assert.ok(unzipped['manifest.json'], 'manifest.json must exist inside .pkpass archive');
  assert.ok(unzipped['signature'], 'signature must exist inside .pkpass archive');

  const passJson = JSON.parse(Buffer.from(unzipped['pass.json']).toString('utf8'));
  assert.equal(passJson.serialNumber, certs[0].shortCode);

  const memMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memMap.set(k, v);
    },
  };
  saveCertificateToOfflinePocketPass(certs[0], mockStorage);
  assert.equal(isCertificateInOfflinePocketPass(certs[0].shortCode, mockStorage), true);
});

test('FS2-056 & FS2-057: Public Grants spatial eligibility & B2B InsurTech constant-time API key + underwriting score', () => {
  const { parcelsStore: parcels, certificatesStore: certs } = createAppStateStore({ skipInfraInit: true });

  const grants = evaluateParcelPublicGrantsEligibility(parcels[0]);
  assert.equal(grants.programs.length, 4);
  assert.equal(grants.anyEligible, true);
  assert.ok(grants.totalEstimatedFirstYearSupportEur > 0);

  assert.equal(
    verifyB2bInsurtechApiKeyValue('b2b-secret-key-2026', 'b2b-secret-key-2026,secondary-key').valid,
    true
  );
  assert.equal(
    verifyB2bInsurtechApiKeyValue('wrong-key', 'b2b-secret-key-2026').valid,
    false
  );

  const uwScore = computeB2bUnderwritingScore({
    parcel: parcels[0],
    certificates: certs,
  });
  assert.equal(uwScore.policyholderConsentVerified, true);
  assert.ok(uwScore.despacho675ComplianceScore0to100 >= 70);
  assert.ok(['A_PRIME', 'B_STANDARD_PLUS'].includes(uwScore.underwritingGrade));
});

test('FS2-059, FS2-063, FS2-064 & FS2-065: Post-fire dNBR PDF, 3D Biomass Bulletin, Rothermel 300m Chimney & Sentinel-2 Clearing Check', async () => {
  const { parcelsStore: parcels } = createAppStateStore({ skipInfraInit: true });
  const parcel = parcels[0];

  // FS2-059: Severe post-fire dNBR triggers critical autumn ash erosion alert + valid PDF
  const dnbrSevere = computePostFireDnbrAndAshErosionReport(parcel, {
    preFireNbr: 0.52,
    postFireNbr: -0.28,
  });
  assert.ok(dnbrSevere.deltaNbr >= 0.66);
  assert.equal(dnbrSevere.usgsSeverityClass, 'HIGH_SEVERITY');
  assert.equal(dnbrSevere.autumnAshErosionRisk, 'CRITICO_ESCORRENCIA_CINZAS');
  const dnbrPdf = await generatePostFireDnbrDossierPdf(parcel, dnbrSevere);
  assert.equal(Buffer.from(dnbrPdf.slice(0, 5)).toString('ascii'), '%PDF-');

  // FS2-063: Narrow gate (< 2.6m) blocks heavy wheeled tractor
  const narrowBulletin = compute3dBiomassAndMachineryBulletin(parcel, { gateWidthM: 2.1 });
  assert.equal(narrowBulletin.heavyTractorAccessible, false);
  assert.notEqual(narrowBulletin.recommendedMachineryClass, 'TRATOR_DESTROCADOR_FLORESTAL');
  assert.ok(narrowBulletin.estimatedCanopyVolumeM3 > 0);

  // FS2-064 & FS2-052: 300x300m Rothermel chimney corridor & ridgeline
  const rothermel = computeTopographicChimneyRothermel300m(parcel);
  assert.equal(rothermel.gridSizeMeters, 300);
  assert.ok(rothermel.criticalCorridorPolygonWgs84.length >= 4);
  assert.ok(rothermel.slopeSpreadMultiplier >= 1.0);

  // FS2-065: Sentinel-2 spectral clearing detector (dNDVI >= 0.18 drop + BSI rise)
  const satCorrob = detectSentinel2ClearingCompletion([
    { date: '2026-04-15', ndvi: 0.68, ndmi: 0.24, bsi: 0.14, cloudCoverPct: 4 },
    { date: '2026-05-20', ndvi: 0.39, ndmi: 0.06, bsi: 0.41, cloudCoverPct: 3 },
  ]);
  assert.equal(satCorrob.corroborated, true);
  assert.ok(satCorrob.deltaNdviDrop >= 0.18);
});

test('FS2-066 & FS2-005: RAG-grounded SGIFR legal assistant citations + clean workspace hygiene', async () => {
  const chunks = retrieveRelevantLegalChunks(
    'Posso cortar sobreiros na faixa dos 50 metros sem autorização do ICNF?'
  );
  assert.ok(chunks.length >= 1);
  assert.ok(chunks.some((c) => /169\/2001|Sobreiro/i.test(`${c.diplomaPt} ${c.verbatimExcerptPt}`)));

  const ragAnswer = await answerLegalQuestionRagGrounded({
    question: 'Quem limpa os 7 metros debaixo dos cabos de média tensão da E-REDES?',
    parcelContext: {
      municipality: 'Sertã',
      hasEredesLine: true,
      hasProtectedOaks: true,
    },
  });
  assert.ok(ragAnswer.answerPt.length > 30);
  assert.ok(ragAnswer.citations.length >= 1);

  // Workspace hygiene checks (FS2-005)
  const serverLines = fs
    .readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8')
    .split('\n').length;
  assert.ok(serverLines < 150, `server.ts must remain < 150 lines (actual: ${serverLines})`);
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'public/assets/aistudio')),
    false,
    'public/assets/aistudio paste directory must not exist'
  );
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'bun.lock')),
    false,
    'bun.lock must not exist alongside package-lock.json'
  );
});

test('Full Audit FS-001..066 & Sprints 1–6: Compliance PDF Casa Resiliente, PostGIS 3-zone columns, OpenAPI v2.6.0 & Docs synced', async () => {
  const rootDir = process.cwd();
  const { certificatesStore } = createAppStateStore({ skipInfraInit: true });

  // Compliance PDF renders cleanly with casaSeguraScore + RFC 3161 + Ed25519 Key ID
  const enrichedCert = {
    ...certificatesStore[0],
    casaSeguraScore: 100,
    ed25519KeyId: 'fs-ed25519-2026-main',
    rfc3161TimestampIso: '2026-05-24T10:15:00.000Z',
  };
  const certPdf = await generateComplianceCertificatePdf(
    enrichedCert,
    'https://faixasegura.pt'
  );
  assert.equal(Buffer.from(certPdf.slice(0, 5)).toString('ascii'), '%PDF-');
  assert.ok(certPdf.byteLength > 2500);

  // PostGIS 3-zone explicit columns (FS-015)
  const postgisSql = fs.readFileSync(path.join(rootDir, 'db/schema_postgis.sql'), 'utf8');
  assert.match(postgisSql, /zone_immediate_0_2m_geom/);
  assert.match(postgisSql, /zone_near_2_10m_geom/);
  assert.match(postgisSql, /zone_extended_10_50m_geom/);

  // OpenAPI 3.1 v2.6.0 routes (FS-005, FS-033, FS2-060)
  const openApiRouterSrc = fs.readFileSync(
    path.join(rootDir, 'src/server/routes/apiV1Router.ts'),
    'utf8'
  );
  assert.match(openApiRouterSrc, /version:\s*'2\.6\.0'/);
  assert.match(openApiRouterSrc, /\/api\/v1\/gtf\/\{shortCode\}\/geometry/);
  assert.match(openApiRouterSrc, /\/api\/v1\/account\/gdpr-export\.zip/);

  // Documentation completeness across all repository & in-app files
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
  assert.match(readme, /v2\.6\.0/);
  assert.match(readme, /ChipperDay/);
  assert.match(readme, /underwriting-score/);

  const prdDoc = fs.readFileSync(path.join(rootDir, 'docs/ARQUITETURA_E_PRD.md'), 'utf8');
  assert.match(prdDoc, /v2\.6\.0/);
  assert.match(prdDoc, /FS-066/);

  const setupDoc = fs.readFileSync(path.join(rootDir, 'docs/server-setup.md'), 'utf8');
  assert.match(setupDoc, /INSURTECH_B2B_API_KEYS/);
  assert.match(setupDoc, /openssl ts -verify/);

  const walkthroughDoc = fs.readFileSync(path.join(rootDir, 'walkthrough.md'), 'utf8');
  assert.match(walkthroughDoc, /B2B InsurTech & Anonymized HITL Active Learning/);

  const inAppDocs = fs.readFileSync(
    path.join(rootDir, 'src/components/DocsArchitectureView.tsx'),
    'utf8'
  );
  assert.match(inAppDocs, /v2\.6\.0/);
  assert.match(inAppDocs, /05\. Catálogo Completo de Features/);
});
