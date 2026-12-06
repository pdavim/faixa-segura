import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { computeParcelFgc } from './spatialEngine';
import {
  DEFAULT_REGULATORY_DEADLINES_BY_YEAR,
  getStatutoryDeadlineStatus,
  parseDreRssForFuelManagementDispatches,
  resolveRegulatoryDeadlineForYear,
} from './pirRules';
import { parsePushDeepLinkMessage } from '../hooks/usePWAInstall';
import {
  buildMunicipalSeoMetadata,
  injectMunicipalSeoIntoHtml,
} from '../server/services/municipalSsrSeo';
import {
  EscrowReleaseConflictError,
  createEmbeddedEscrowPaymentIntent,
  createStripeConnectCheckoutSession,
  releaseEscrowTransferToContractor,
  verifyProviderStripeConnectKyc,
} from '../server/services/stripeConnectEscrowService';
import {
  computePortugueseForestryCivaBreakdown,
  issueAtCertifiedInvoiceForEscrow,
  parseAndVerifyAtQrCodePortaria195,
} from '../server/services/atCertifiedInvoicingService';
import { executeGdprRightToErasure } from '../server/services/gdprComplianceService';
import {
  SGIFR_LEGAL_CORPUS_CHUNKS,
  answerLegalQuestionRagGrounded,
  retrieveRelevantLegalChunks,
} from '../server/services/ai/legalRagService';
import {
  dewarpAndSauvolaBinarizeDocumentBuffer,
  validateExtractedCadernetaAgainstCaop,
} from '../server/services/ai/cadernetaOcrService';
import { verifyBeforeAfterStructuralHomography } from '../server/services/ai/perimeterAndPhotoAuditService';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  GdprAuditEvent,
  ParcelRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
} from '../types/domain';

const TEST_VERTICES = [
  { lat: 39.921, lon: -8.144 },
  { lat: 39.921, lon: -8.1425 },
  { lat: 39.9198, lon: -8.1425 },
  { lat: 39.9198, lon: -8.144 },
];

function makeParcel(id: string, ownerUid: string): ParcelRecord {
  const spatial = computeParcelFgc({
    vertices: TEST_VERTICES,
    buildingCenter: { lat: 39.9204, lon: -8.14325 },
    landClass: 'FOREST_SCRUB',
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
  });
  return {
    id,
    label: `Quinta Privada ${id}`,
    district: 'Leiria',
    municipality: 'Pedrógão Grande',
    parish: 'Pedrógão Grande',
    dico: '1013',
    dicofre: '101304',
    matrixArticle: 'Art.º 88 Sec. A',
    bupiRggId: 'RGG-1013-088',
    isPriorityParish: true,
    landClass: 'FOREST_SCRUB',
    hasPavedAccess: true,
    roadFrontageM: 35,
    vertices: TEST_VERTICES,
    buildingCenter: { lat: 39.9204, lon: -8.14325 },
    hasEredesLine: false,
    eredesType: 'Sem linha aérea',
    hasProtectedOaks: false,
    protectedOakNotes: '',
    userNotes: 'Chave do portão com o vizinho Manuel',
    photos: [
      {
        id: 'ph-1',
        stage: 'BEFORE',
        zoneLabel: 'Zona 1',
        takenAt: '2026-04-01T10:00:00Z',
        lat: 39.9204,
        lon: -8.14325,
        azimuthDeg: 90,
        azimuthCardinal: 'E',
        aiAuditPassed: true,
        aiNotes: 'OK',
        previewDataUrl: 'data:image/jpeg;base64,AAAA',
      },
    ],
    avgSlopePct: 14,
    hazardLevel: 4,
    neighborInfo: {
      bupiRef: 'RGG-1013-089',
      vegetationDescription: 'Mato',
      shrubHeightM: 1.1,
      dominantSpecies: 'Eucalyptus globulus',
      ndvi: 0.58,
    },
    ndviHistory: [],
    ownerUid,
    sharedViewerUids: ['coheir-1'],
    sharedViewerEmails: ['coheir@example.com'],
    spatial,
  };
}

test('FS3-018: Non-destructive RGPD Art.º 17.º cascade anonymizes B2B/Escrow parcels, purges EXIF/photo blobs, revokes hashes & exposes client Auth deletion', () => {
  const parcelWithEscrow = makeParcel('p-escrow', 'uid-citizen-1');
  const parcelStandalone = makeParcel('p-free', 'uid-citizen-1');
  const parcelsStore: ParcelRecord[] = [parcelWithEscrow, parcelStandalone];

  const quotesStore: QuoteLead[] = [
    {
      id: 'q-unlocked',
      parcelId: 'p-escrow',
      parcelLabel: 'Quinta Privada p-escrow',
      municipality: 'Pedrógão Grande',
      dico: '1013',
      mandatoryCleanAreaM2: 1800,
      totalAreaM2: 3200,
      avgSlopePct: 14,
      landClass: 'FOREST_SCRUB',
      hasPavedAccess: true,
      roadFrontageM: 35,
      ndvi: 0.58,
      ownerName: 'João Silva',
      ownerPhone: '912345678',
      preferredWindow: 'Abril',
      includeDebrisRemoval: true,
      estimatedBudgetRange: '800€ - 1100€',
      matchedProvidersCount: 2,
      unlockedByProviderIds: ['prov-1'],
      status: 'QUOTED',
      createdAt: '2026-04-02T10:00:00Z',
    },
  ];

  const escrowPaymentsStore: EscrowPaymentRecord[] = [
    {
      escrowId: 'esc-active-1',
      purpose: 'ESCROW_CLEANING',
      actorUid: 'uid-citizen-1',
      parcelId: 'p-escrow',
      quoteId: 'q-unlocked',
      transferGroup: 'escrow_p-escrow_q-unlocked',
      amountEur: 950,
      platformFeeEur: 76,
      netContractorPayoutEur: 874,
      paymentMethods: ['mb_way', 'multibanco', 'card'],
      liveStripeConfigured: true,
      atInvoice: {
        invoiceId: 'inv-1',
        invoicingProvider: 'MOLONI',
        invoiceNumber: 'FT 2026/12',
        customerNif: '123456789',
        atcudCode: 'ABCD1234-12',
        forestryServiceNetEur: 824.53,
        forestryVatRatePct: 6,
        forestryVatLegalRefPt: 'Verba 4.1 Lista I CIVA',
        platformFeeNetEur: 61.79,
        platformVatRatePct: 23,
        totalGrossEur: 950,
        status: 'ISSUED_AT_CERTIFIED',
        noticePt: 'Emitida',
        issuedAtIso: '2026-04-02T10:05:00Z',
      },
      status: 'HELD_IN_ESCROW',
      createdAtIso: '2026-04-02T10:05:00Z',
      updatedAtIso: '2026-04-02T10:05:00Z',
    },
  ];

  const certificatesStore: ComplianceCertificate[] = [
    {
      id: 'cert-user-99',
      shortCode: 'FS-2026-9901',
      parcelId: 'p-escrow',
      parcelLabel: 'Quinta Privada',
      municipality: 'Pedrógão Grande',
      parish: 'Pedrógão Grande',
      dico: '1013',
      dicofre: '101304',
      matrixArticle: 'Art.º 88',
      bupiRggId: 'RGG-1013-088',
      ownerName: 'João Silva',
      ownerNif: '123456789',
      cleanedAreaM2: 1800,
      pirLevelAtWork: 2,
      executionMode: 'CONTRACTOR',
      photos: parcelWithEscrow.photos!,
      protectedSpeciesCheck: 'Sem corte de quercíneas',
      sha256Hash: 'a'.repeat(64),
      ed25519Signature: 'b'.repeat(128),
      issuedAt: '2026-04-05T12:00:00Z',
      spatialSnapshot: parcelWithEscrow.spatial,
    },
  ];

  const revokedStore: RevokedCertificateHashRecord[] = [];
  const auditStore: GdprAuditEvent[] = [];

  const res = executeGdprRightToErasure({
    actorUid: 'uid-citizen-1',
    actorEmail: 'joao@example.com',
    ownerNif: '123456789',
    revocationReason: 'REVOKED_BY_OWNER',
    parcelsStore,
    quotesStore,
    certificatesStore,
    neighborComplaintsStore: [],
    collaboratorsStore: [],
    escrowPaymentsStore,
    groupBuyLeadsStore: [],
    revokedCertificateHashesStore: revokedStore,
    auditLogStore: auditStore,
  });

  assert.equal(res.erasedParcelsCount, 1, 'Standalone parcel without ledger must be deleted');
  assert.equal(res.anonymizedParcelsCount, 1, 'Ledger-linked parcel must be non-destructively anonymized');
  assert.ok(res.purgedPhotoBlobsCount >= 2, 'All binary photo/EXIF evidence must be purged');
  assert.equal(parcelsStore.length, 1);
  assert.equal(parcelsStore[0].id, 'p-escrow');
  assert.equal(parcelsStore[0].ownerUid, undefined);
  assert.deepEqual(parcelsStore[0].photos, []);
  assert.equal(quotesStore[0].ownerName, 'REDACTED_GDPR_ART17');
  assert.equal(escrowPaymentsStore[0].actorUid, 'REDACTED_GDPR_ART17');
  assert.equal(escrowPaymentsStore[0].atInvoice?.customerNif, '999999990');
  assert.equal(revokedStore.length, 1);
  assert.equal(revokedStore[0].status, 'REVOKED_BY_OWNER');

  const fbSource = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  assert.ok(
    fbSource.includes('export async function deleteCurrentFirebaseAuthUser'),
    'Client-side deleteUser helper must exist without requiring firebase-admin IAM'
  );
});

test('FS3-021 & FS3-027: Embedded MB WAY PaymentIntent & strict Stripe Connect KYC gate prevent simulated Escrow holds', async () => {
  // 1. Without STRIPE_SECRET_KEY -> DIRECT_QUOTE_ONLY_NO_ESCROW (never simulated hold)
  const noKey = await createEmbeddedEscrowPaymentIntent({
    purpose: 'ESCROW_CLEANING',
    actorUid: 'u-1',
    parcelId: 'p-1',
    quoteId: 'q-1',
    providerId: 'prov-1',
    connectedAccountId: 'acct_12345',
    amountEur: 650,
    preferredPaymentMethod: 'mb_way',
    mbWayPhone: '+351912345678',
    env: {} as NodeJS.ProcessEnv,
  });
  assert.equal(noKey.record.status, 'DIRECT_QUOTE_ONLY_NO_ESCROW');
  assert.equal(noKey.record.providerKycVerified, false);

  // 2. With STRIPE_SECRET_KEY but provider KYC payouts_enabled=false -> DIRECT_QUOTE_ONLY_NO_ESCROW
  const kycPendingFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: 'acct_pending', charges_enabled: true, payouts_enabled: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const kycCheck = await verifyProviderStripeConnectKyc({
    providerId: 'prov-pending',
    connectedAccountId: 'acct_pending',
    env: { STRIPE_SECRET_KEY: 'sk_test_mock_valid_prefix' } as unknown as NodeJS.ProcessEnv,
    fetchFn: kycPendingFetch,
  });
  assert.equal(kycCheck.kycActiveForEscrow, false);

  const blockedSession = await createStripeConnectCheckoutSession({
    purpose: 'ESCROW_CLEANING',
    actorUid: 'u-1',
    parcelId: 'p-1',
    quoteId: 'q-1',
    providerId: 'prov-pending',
    connectedAccountId: 'acct_pending',
    amountEur: 650,
    env: { STRIPE_SECRET_KEY: 'sk_test_mock_valid_prefix' } as unknown as NodeJS.ProcessEnv,
    fetchFn: kycPendingFetch,
  });
  assert.equal(blockedSession.record.status, 'DIRECT_QUOTE_ONLY_NO_ESCROW');

  // 3. With active KYC (charges_enabled && payouts_enabled) -> creates embedded PaymentIntent without external redirect
  const kycActiveFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/v1/accounts/')) {
      return new Response(
        JSON.stringify({ id: 'acct_verified', charges_enabled: true, payouts_enabled: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        id: 'pi_embedded_mbway_001',
        client_secret: 'pi_embedded_mbway_001_secret_xyz',
        next_action: {
          multibanco_display_details: { entity: '21312', reference: '409112883' },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const embedded = await createEmbeddedEscrowPaymentIntent({
    purpose: 'ESCROW_CLEANING',
    actorUid: 'u-1',
    parcelId: 'p-1',
    quoteId: 'q-1',
    providerId: 'prov-verified',
    connectedAccountId: 'acct_verified',
    amountEur: 800,
    preferredPaymentMethod: 'mb_way',
    mbWayPhone: '918765432',
    env: { STRIPE_SECRET_KEY: 'sk_test_mock_valid_prefix' } as unknown as NodeJS.ProcessEnv,
    fetchFn: kycActiveFetch,
  });

  assert.equal(embedded.record.status, 'PAYMENT_INTENT_CREATED');
  assert.equal(embedded.record.providerKycVerified, true);
  assert.equal(embedded.record.paymentIntentId, 'pi_embedded_mbway_001');
  assert.equal(embedded.record.clientSecret, 'pi_embedded_mbway_001_secret_xyz');
  assert.equal(embedded.record.checkoutUrl, undefined, 'Embedded iOS PWA flow must not depend on external redirect URL');
});

test('FS3-023: Municipal SSR injects XSS-escaped window.__INITIAL_MUNICIPAL_DATA__ and App.tsx hydrates synchronously', () => {
  const meta = buildMunicipalSeoMetadata({
    concelhoSlug: 'sintra',
    freguesiaSlug: 'colares',
    baseUrl: 'https://faixasegura.pt',
  });
  // Simulate malicious string to verify < escaping inside script block
  meta.initialOverviewPayload.statutoryDeadlineLabelPt = '30 de junho </script><script>alert(1)</script>';
  const html = injectMunicipalSeoIntoHtml(
    '<!doctype html><html><head><title>Default</title></head><body><div id="root"></div></body></html>',
    meta
  );
  assert.ok(html.includes('window.__INITIAL_MUNICIPAL_DATA__ ='));
  assert.ok(!html.includes('</script><script>alert(1)'), 'Inline JSON must escape < as \\u003c');
  assert.ok(html.includes('\\u003c/script'));

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(
    appSrc.includes("import { MunicipalSeoPageView } from './components/MunicipalSeoPageView"),
    'MunicipalSeoPageView must be eagerly imported for zero-flash synchronous SSR hydration'
  );
});

test('FS3-024: Service Worker push deep-linking & VAPID subscription rotation cover all alert channels', () => {
  const fireLink = parsePushDeepLinkMessage({
    type: 'NAVIGATE_DEEP_LINK',
    channel: 'ACTIVE_FIRE_PROXIMITY',
    parcelId: 'parcel-1013',
    url: '/?autostart=1&parcel=parcel-1013',
  });
  assert.ok(fireLink);
  assert.equal(fireLink.tab, 'map');
  assert.equal(fireLink.parcelId, 'parcel-1013');

  const chipperLink = parsePushDeepLinkMessage({
    type: 'NAVIGATE_DEEP_LINK',
    channel: 'CHIPPER_DAY_ROUTE',
    parcelId: 'parcel-202',
  });
  assert.ok(chipperLink);
  assert.equal(chipperLink.tab, 'certify');
  assert.equal(chipperLink.subMode, 'chipper');

  const swCode = fs.readFileSync(path.resolve(process.cwd(), 'public/push-sw.js'), 'utf8');
  assert.ok(swCode.includes('pushsubscriptionchange'), 'Service worker must handle VAPID key rotation');
  assert.ok(swCode.includes('NAVIGATE_DEEP_LINK'), 'Service worker must post NAVIGATE_DEEP_LINK to open clients');
});

test('FS3-029: Verbatim Diário da República legal corpus has official URLs and hybrid retrieval', async () => {
  assert.ok(SGIFR_LEGAL_CORPUS_CHUNKS.length >= 8);
  for (const chunk of SGIFR_LEGAL_CORPUS_CHUNKS) {
    assert.ok(
      chunk.officialDreUrl.startsWith('https://diariodarepublica.pt/'),
      `Chunk ${chunk.chunkId} must link to official diariodarepublica.pt`
    );
    assert.ok(chunk.verbatimExcerptPt.length >= 80);
  }

  const hollyHits = retrieveRelevantLegalChunks('Posso cortar azevinho espontâneo na faixa de 50 metros?');
  assert.ok(hollyHits.length >= 1);
  assert.ok(hollyHits[0].officialDreUrl.startsWith('https://diariodarepublica.pt/'));

  const grounded = await answerLegalQuestionRagGrounded({
    question: 'Qual o prazo oficial em 2026 para limpeza de mato?',
    parcelContext: { municipality: 'Sintra', outerBufferRadiusM: 50 },
    fetchFn: async () => new Response('offline', { status: 503 }),
  });
  assert.ok(grounded.citations.length >= 1);
  assert.ok(grounded.answerPt.includes('2026'));
});

test('FS3-034: AT-certified invoicing computes 6% forestry VAT (Verba 4.1/5.4 CIVA), avoids fake ATCUDs, and parses Portaria 195/2020 QR', async () => {
  const tax = computePortugueseForestryCivaBreakdown({
    purpose: 'ESCROW_CLEANING',
    totalGrossEur: 1000,
    platformFeeGrossEur: 80,
  });
  assert.equal(tax.forestryVatRatePct, 6);
  assert.equal(tax.platformVatRatePct, 23);
  assert.equal(tax.forestryGrossEur, 920);
  assert.equal(tax.platformGrossEur, 80);
  assert.equal(Number((tax.forestryServiceNetEur + tax.forestryVatAmountEur).toFixed(2)), 920);

  const pendingInvoice = await issueAtCertifiedInvoiceForEscrow({
    escrow: {
      escrowId: 'esc-tax-1',
      purpose: 'ESCROW_CLEANING',
      actorUid: 'u-1',
      parcelId: 'p-1',
      transferGroup: 'escrow_p-1_q-1',
      amountEur: 1000,
      platformFeeEur: 80,
      netContractorPayoutEur: 920,
      paymentMethods: ['mb_way'],
      liveStripeConfigured: true,
      status: 'HELD_IN_ESCROW',
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
    },
    env: {} as NodeJS.ProcessEnv,
  });
  assert.equal(pendingInvoice.status, 'PENDING_AT_CREDENTIALS');
  assert.equal(pendingInvoice.atcudCode, undefined, 'Never fabricate fake ATCUD without AT_INVOICING_API_KEY');

  const qr = parseAndVerifyAtQrCodePortaria195(
    'A:509123456*B:123456789*C:PT*D:FR*E:N*F:20260415*G:FR FS2026/104*H:JF7K9X2M-104*I1:PT*I3:867.92*I4:52.08*N:52.08*O:920.00*Q:abcd*R:2490'
  );
  assert.equal(qr.valid, true);
  assert.equal(qr.atcudCode, 'JF7K9X2M-104');
  assert.equal(qr.totalGrossEur, 920);
});

test('FS3-044: uvdoc perspective/skew rectification + Sauvola local binarization + CAOP validation', async () => {
  const svgDoc = Buffer.from(
    `<svg width="420" height="300" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="shadow" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#f8fafc"/>
          <stop offset="100%" stop-color="#94a3b8"/>
        </linearGradient>
      </defs>
      <rect width="420" height="300" fill="#1e293b"/>
      <g transform="translate(25,20) rotate(3)">
        <rect width="360" height="240" fill="url(#shadow)"/>
        <rect x="20" y="35" width="300" height="8" fill="#0f172a"/>
        <rect x="20" y="65" width="260" height="6" fill="#0f172a"/>
        <rect x="20" y="95" width="290" height="6" fill="#0f172a"/>
        <rect x="20" y="125" width="240" height="6" fill="#0f172a"/>
      </g>
    </svg>`
  );
  const rawPng = await sharp(svgDoc).png().toBuffer();
  const res = await dewarpAndSauvolaBinarizeDocumentBuffer(rawPng);
  assert.equal(res.dewarpingApplied, true);
  assert.equal(res.sauvolaBinarized, true);
  assert.ok(res.processedJpegBase64.startsWith('/9j/'), 'Processed JPEG raw base64 must start with JPEG magic /9j/');

  const caop = validateExtractedCadernetaAgainstCaop({
    municipality: 'Pedrógão Grande',
    parish: 'Vila Facaia',
  });
  assert.equal(caop.caopValidated, true);
  assert.equal(caop.canonicalDico, '1013');
});

test('FS3-047: Photogrammetric ORB/Harris + ZNCC + RANSAC + SSIM passes genuine same-house clearing and blocks fraudulent Escrow release', async () => {
  // Same house wall/roof/window features in upper third, dense dark green scrub before -> bright mineral soil after
  const beforeSvg = Buffer.from(
    `<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect width="320" height="240" fill="#cbd5e1"/>
      <polygon points="40,85 160,22 280,85" fill="#991b1b"/>
      <rect x="65" y="85" width="190" height="55" fill="#f8fafc" stroke="#1e293b" stroke-width="3"/>
      <rect x="92" y="98" width="28" height="28" fill="#0f172a"/>
      <rect x="198" y="98" width="28" height="28" fill="#0f172a"/>
      <rect x="148" y="96" width="24" height="42" fill="#334155"/>
      <rect x="0" y="135" width="320" height="105" fill="#14532d"/>
      <circle cx="60" cy="175" r="28" fill="#166534"/>
      <circle cx="155" cy="182" r="34" fill="#15803d"/>
      <circle cx="255" cy="172" r="30" fill="#14532d"/>
    </svg>`
  );
  const afterGenuineSvg = Buffer.from(
    `<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect width="320" height="240" fill="#cbd5e1"/>
      <polygon points="42,86 162,23 282,86" fill="#991b1b"/>
      <rect x="67" y="86" width="190" height="55" fill="#f8fafc" stroke="#1e293b" stroke-width="3"/>
      <rect x="94" y="99" width="28" height="28" fill="#0f172a"/>
      <rect x="200" y="99" width="28" height="28" fill="#0f172a"/>
      <rect x="150" y="97" width="24" height="42" fill="#334155"/>
      <rect x="0" y="135" width="320" height="105" fill="#d6d3d1"/>
    </svg>`
  );
  const afterFraudSvg = Buffer.from(
    `<svg width="320" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect width="320" height="240" fill="#020617"/>
      <circle cx="40" cy="30" r="18" fill="#f8fafc"/>
      <rect x="210" y="10" width="90" height="120" fill="#eab308"/>
      <rect x="0" y="135" width="320" height="105" fill="#1e293b"/>
    </svg>`
  );

  const beforeB64 = `data:image/jpeg;base64,${(await sharp(beforeSvg).jpeg().toBuffer()).toString('base64')}`;
  const afterGenuineB64 = `data:image/jpeg;base64,${(await sharp(afterGenuineSvg).jpeg().toBuffer()).toString('base64')}`;
  const afterFraudB64 = `data:image/jpeg;base64,${(await sharp(afterFraudSvg).jpeg().toBuffer()).toString('base64')}`;

  const genuineCheck = await verifyBeforeAfterStructuralHomography({
    beforeImageBase64: beforeB64,
    afterImageBase64: afterGenuineB64,
  });
  assert.equal(genuineCheck.evaluated, true);
  assert.equal(genuineCheck.homographyValid, true, `Expected genuine scene to pass: ${genuineCheck.verdictPt}`);

  const fraudCheck = await verifyBeforeAfterStructuralHomography({
    beforeImageBase64: beforeB64,
    afterImageBase64: afterFraudB64,
  });
  assert.equal(fraudCheck.homographyValid, false, 'Unrelated fraud photo must fail structural homography');

  await assert.rejects(
    async () =>
      releaseEscrowTransferToContractor({
        escrow: {
          escrowId: 'esc-fraud-test',
          purpose: 'ESCROW_CLEANING',
          actorUid: 'u-1',
          parcelId: 'p-1',
          transferGroup: 'escrow_p-1_q-1',
          amountEur: 700,
          platformFeeEur: 56,
          netContractorPayoutEur: 644,
          paymentMethods: ['mb_way'],
          liveStripeConfigured: true,
          photogrammetricVerification: fraudCheck,
          status: 'HELD_IN_ESCROW',
          createdAtIso: new Date().toISOString(),
          updatedAtIso: new Date().toISOString(),
        },
        certificates: [],
      }),
    (err: unknown) =>
      err instanceof EscrowReleaseConflictError &&
      err.code === 'ESCROW_PHOTOGRAMMETRIC_FRAUD_FLAGGED'
  );
});

test('FS3-057: Versioned annual regulatory deadlines & Diário da República RSS dispatch monitor', () => {
  assert.equal(DEFAULT_REGULATORY_DEADLINES_BY_YEAR[2025].statutoryDeadlineIso, '2025-05-31');
  assert.equal(DEFAULT_REGULATORY_DEADLINES_BY_YEAR[2026].statutoryDeadlineIso, '2026-06-30');
  assert.equal(DEFAULT_REGULATORY_DEADLINES_BY_YEAR[2026].isExceptionalExtension, true);

  const d2027Default = resolveRegulatoryDeadlineForYear(2027);
  assert.equal(d2027Default.statutoryDeadlineIso, '2027-05-31');
  assert.equal(d2027Default.isExceptionalExtension, false);

  const statusJune2026 = getStatutoryDeadlineStatus(new Date('2026-06-15T10:00:00Z'));
  assert.equal(statusJune2026.isPostDeadlineWindow, false);
  assert.equal(statusJune2026.deadlineLabel, '30 de junho de 2026');

  const sampleDreRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[Despacho n.º 4100/2027 - Prorrogação das faixas de gestão de combustível SGIFR]]></title>
        <link>https://diariodarepublica.pt/dr/detalhe/despacho/4100-2027</link>
        <description><![CDATA[É prorrogado até 15 de junho de 2027 o prazo de gestão de combustível.]]></description>
        <pubDate>Mon, 10 May 2027 09:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Portaria Escolar Geral</title>
        <link>https://diariodarepublica.pt/dr/detalhe/portaria/100-2027</link>
        <description>Calendário escolar.</description>
      </item>
    </channel></rss>`;

  const matched = parseDreRssForFuelManagementDispatches(sampleDreRss);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].detectedExtendedDeadlineIso, '2027-06-15');
  assert.equal(matched[0].link, 'https://diariodarepublica.pt/dr/detalhe/despacho/4100-2027');
});
