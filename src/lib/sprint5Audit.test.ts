import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { INITIAL_PARCELS, INITIAL_PROVIDERS } from '../data/seedCatalog.ts';
import { buildLocalParcelRecord, buildLocalQuoteLead } from './offlineParcelBuilder.ts';
import {
  buildGeohashGroupBuyCircle,
  decodeGeohashBounds,
  encodeGeohash,
  runDbscanParcelClusteringEpsg3763,
} from './villageGroupBuyEngine.ts';
import {
  crossCheckProviderAgainstPortalBase,
  evaluateHonestMunicipalityPartnerCoverage,
  fetchPortalBaseMunicipalityBenchmark,
} from '../server/services/providerVerificationService.ts';
import {
  EscrowReleaseConflictError,
  createStripeConnectCheckoutSession,
  releaseEscrowTransferToContractor,
  verifyStripeWebhookSignature,
} from '../server/services/stripeConnectEscrowService.ts';
import {
  acceptSignedCollaboratorInvite,
  appendGdprAuditEvent,
  buildGdprPortabilityZipArchive,
  createSignedCollaboratorInvite,
  executeGdprRightToErasure,
  verifyAuditChainIntegrity,
} from '../server/services/gdprComplianceService.ts';
import {
  buildGtfQgisZipPackage,
  buildGtfSpatialTriageQueue,
  computeGtfCompositePriorityScore,
} from '../server/routes/gtfB2gRouter.ts';
import { getOrInitEd25519KeyPair } from '../server/services/cryptoSigningService.ts';
import type {
  ComplianceCertificate,
  EscrowPaymentRecord,
  GdprAuditEvent,
  NeighborComplaintRecord,
  ParcelCollaborator,
  ParcelRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
} from '../types/domain.ts';

test('FS2-005 & FS2-006: Workspace hygiene, server.ts < 150 lines, and Sprint 5 technical docs synced', () => {
  const rootDir = process.cwd();
  assert.equal(
    fs.existsSync(path.join(rootDir, 'public/assets/aistudio')),
    false,
    'public/assets/aistudio must not exist in workspace'
  );
  assert.equal(
    fs.existsSync(path.join(rootDir, 'bun.lock')),
    false,
    'bun.lock must not exist alongside package-lock.json'
  );

  const serverLines = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8').split('\n').length;
  assert.ok(serverLines < 150, `server.ts must stay < 150 lines (got ${serverLines})`);

  const prdDoc = fs.readFileSync(path.join(rootDir, 'docs/ARQUITETURA_E_PRD.md'), 'utf8');
  assert.ok(prdDoc.includes('ST_ClusterDBSCAN'));
  assert.ok(prdDoc.includes('Stripe Connect'));
  assert.ok(prdDoc.includes('Art.º 20.º'));

  const setupDoc = fs.readFileSync(path.join(rootDir, 'docs/server-setup.md'), 'utf8');
  assert.ok(setupDoc.includes('STRIPE_SECRET_KEY'));
  assert.ok(setupDoc.includes('STRIPE_WEBHOOK_SECRET'));
});

test('FS2-026: Honest partner coverage reports 0 operators and 24h-48h notice without fake Math.max(len, 2)', () => {
  const bragancaCoverage = evaluateHonestMunicipalityPartnerCoverage({
    municipality: 'Bragança',
    dico: '0402',
    providers: INITIAL_PROVIDERS,
  });

  assert.equal(bragancaCoverage.matchedProvidersCount, 0);
  assert.equal(bragancaCoverage.onboardingStatus, 'RECRUITING_PARTNERS_24_48H');
  assert.equal(
    bragancaCoverage.onboardingNoticePt,
    'Estamos a validar operadores certificados em Bragança — deixa o teu pedido e notificamos em 24h–48h.'
  );

  const parcelBraganca = {
    ...buildLocalParcelRecord({
      label: 'Lameiro Bragança',
      parish: 'Sé, Santa Maria e Meixedo',
      dico: '0402',
      landClass: 'FOREST_SCRUB',
      vertices: INITIAL_PARCELS[0].vertices,
    }),
    municipality: 'Bragança',
    dico: '0402',
    dicofre: '040250',
  };

  const honestLead = buildLocalQuoteLead({
    parcel: parcelBraganca,
    ownerName: 'Manuel Trás-os-Montes',
    ownerPhone: '912345678',
    preferredWindow: 'Próximos 15 dias',
    includeDebrisRemoval: true,
    matchedProvidersCount: 0,
  });

  assert.equal(honestLead.matchedProvidersCount, 0);
  assert.equal(honestLead.onboardingStatus, 'RECRUITING_PARTNERS_24_48H');
  assert.ok(honestLead.onboardingNoticePt?.includes('24h–48h'));
});

test('FS2-058: Portal BASE CPV 77200000-2 & 77312000-0 municipal reference benchmark & contractor NIF track', async () => {
  process.env.NODE_ENV = 'test';
  const providerTrack = crossCheckProviderAgainstPortalBase('509123456');
  assert.ok(providerTrack.contractsCount >= 2);
  assert.ok(providerTrack.totalAdjudicatedEur > 100_000);
  assert.ok(
    providerTrack.contracts.some(
      (c) => c.cpvCode === '77312000-0' || c.cpvCode === '77200000-2'
    )
  );

  const benchmark = await fetchPortalBaseMunicipalityBenchmark({
    dico: '1111',
    municipality: 'Sintra',
    district: 'Lisboa',
    cleanAreaM2: 2400,
    slopePct: 18,
    includeDebris: true,
  });

  assert.equal(benchmark.dico, '1111');
  assert.ok(benchmark.medianEurPerHa >= 2000 && benchmark.medianEurPerHa <= 3500);
  assert.ok(benchmark.calibratedEurPerM2 > 0.25);
  assert.ok(benchmark.calibratedFairMaxEur > benchmark.calibratedFairMinEur);
});

test('FS2-051 & FS2-055: Geohash6 anonymized group-buy circle & ST_ClusterDBSCAN (eps=1000m, minPoints=3) in EPSG:3763', () => {
  const sintraBase = INITIAL_PARCELS[0];
  const gh6 = encodeGeohash(
    sintraBase.spatial.centroidWgs84.lat,
    sintraBase.spatial.centroidWgs84.lon,
    6
  );
  assert.equal(gh6.length, 6);

  const bounds = decodeGeohashBounds(gh6);
  assert.equal(bounds.diffuseRadiusM, 650);

  const p1 = { ...sintraBase, id: 'sintra-cluster-1', isDemoSeed: false };
  const p2 = {
    ...buildLocalParcelRecord({
      label: 'Quinta Vizinha Norte',
      parish: 'Colares',
      dico: '1111',
      landClass: 'FOREST_SCRUB',
      vertices: sintraBase.vertices.map((v) => ({
        lat: Number((v.lat + 0.0022).toFixed(6)),
        lon: Number((v.lon + 0.0018).toFixed(6)),
      })),
    }),
    id: 'sintra-cluster-2',
  };
  const p3 = {
    ...buildLocalParcelRecord({
      label: 'Pinhal Vizinho Sul',
      parish: 'Colares',
      dico: '1111',
      landClass: 'FOREST_SCRUB',
      vertices: sintraBase.vertices.map((v) => ({
        lat: Number((v.lat - 0.0021).toFixed(6)),
        lon: Number((v.lon - 0.0015).toFixed(6)),
      })),
    }),
    id: 'sintra-cluster-3',
  };
  // Distant Sintra outlier > 4 km away -> must be classified as noise (-2) and excluded
  const pOutlier = {
    ...buildLocalParcelRecord({
      label: 'Lote Isolado Pêro Pinheiro',
      parish: 'Pêro Pinheiro',
      dico: '1111',
      landClass: 'FOREST_SCRUB',
      vertices: sintraBase.vertices.map((v) => ({
        lat: Number((v.lat + 0.055).toFixed(6)),
        lon: Number((v.lon + 0.065).toFixed(6)),
      })),
    }),
    id: 'sintra-outlier-far',
  };

  const circle = buildGeohashGroupBuyCircle({
    anchorParcel: p1,
    allParcels: [p1, p2, p3],
    explicitEntries: [],
    appBaseUrl: 'https://faixasegura.pt',
  });
  assert.ok(circle.whatsappShareUrl.startsWith('https://wa.me/?text='));
  assert.equal(circle.whatsappMessagePt.includes('Quinta Vizinha Norte'), false);

  const bundles = runDbscanParcelClusteringEpsg3763({
    parcels: [p1, p2, p3, pOutlier],
    epsMeters: 1000,
    minPoints: 3,
    dicoFilter: '1111',
  });

  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].parcelCount, 3);
  assert.deepEqual(
    bundles[0].parcelIds.sort(),
    ['sintra-cluster-1', 'sintra-cluster-2', 'sintra-cluster-3']
  );
  assert.ok(bundles[0].maxInterParcelDistanceM <= 1000);
  assert.equal(bundles[0].mobilizationDiscountPct, 18);
});

test('FS2-033: Stripe webhook HMAC-SHA256 timingSafeEqual + Escrow 409 Conflict gate without Ed25519 Certificate', async () => {
  const webhookSecret = 'whsec_test_ephemeral_unit_suite_secret_2026';
  const nowSec = 1_760_000_000;
  const rawBody = JSON.stringify({
    id: 'evt_test_01',
    type: 'checkout.session.completed',
    data: { object: { metadata: { escrow_id: 'esc-1' } } },
  });

  const validSigHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${nowSec}.${rawBody}`, 'utf8')
    .digest('hex');

  const validCheck = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: `t=${nowSec},v1=${validSigHex}`,
    webhookSecret,
    nowUnixSeconds: nowSec,
  });
  assert.equal(validCheck.valid, true);

  const tamperedCheck = verifyStripeWebhookSignature({
    rawBody: `${rawBody} `,
    signatureHeader: `t=${nowSec},v1=${validSigHex}`,
    webhookSecret,
    nowUnixSeconds: nowSec,
  });
  assert.equal(tamperedCheck.valid, false);

  const replayCheck = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: `t=${nowSec - 450},v1=${validSigHex}`,
    webhookSecret,
    nowUnixSeconds: nowSec,
  });
  assert.equal(replayCheck.valid, false);

  // Honest unconfigured state when STRIPE_SECRET_KEY is absent
  const savedStripeKey = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const checkout = await createStripeConnectCheckoutSession({
      purpose: 'ESCROW_CLEANING',
      actorUid: 'uid-owner-1',
      parcelId: 'parcel-escrow-1',
      quoteId: 'quote-escrow-1',
      amountEur: 640,
    });
    assert.equal(checkout.record.status, 'DIRECT_QUOTE_ONLY_NO_ESCROW');
    assert.equal(checkout.record.transferGroup, 'escrow_parcel-escrow-1_quote-escrow-1');
    assert.deepEqual(checkout.record.paymentMethods, ['card', 'mb_way', 'multibanco']);

    const heldEscrow: EscrowPaymentRecord = {
      ...checkout.record,
      connectedAccountId: 'acct_contractor_kyc_ok',
      providerKycVerified: true,
      liveStripeConfigured: true,
      status: 'HELD_IN_ESCROW',
    };

    // Must reject with HTTP 409 Conflict when no valid Ed25519 certificate exists
    await assert.rejects(
      async () =>
        releaseEscrowTransferToContractor({
          escrow: heldEscrow,
          certificates: [],
        }),
      (err: unknown) =>
        err instanceof EscrowReleaseConflictError &&
        err.statusCode === 409 &&
        err.code === 'ESCROW_CERTIFICATE_MISSING'
    );

    // Sign a real Ed25519 ComplianceCertificate with AFTER photo and verify release succeeds
    const sha256Hash = crypto.createHash('sha256').update('cert-escrow-1').digest('hex');
    const keys = getOrInitEd25519KeyPair();
    const signatureBase64Url = crypto
      .sign(null, Buffer.from(`FS-2026-ESCROW1|parcel-escrow-1|${sha256Hash}`, 'utf8'), keys.privateKey)
      .toString('base64url');
    const validCert: ComplianceCertificate = {
      id: 'cert-escrow-1',
      shortCode: 'FS-2026-ESCROW1',
      parcelId: 'parcel-escrow-1',
      parcelLabel: 'Pinhal Sintra',
      municipality: 'Sintra',
      parish: 'Colares',
      dico: '1111',
      dicofre: '111105',
      matrixArticle: 'R-142',
      bupiRggId: 'RGG-2026-991',
      ownerName: 'João Proprietário',
      ownerNif: '234567890',
      cleanedAreaM2: 1850,
      pirLevelAtWork: 2,
      executionMode: 'CONTRACTOR',
      photos: [
        {
          id: 'ph-after-1',
          stage: 'AFTER',
          zoneLabel: 'Zona 2 (2-10m)',
          takenAt: new Date().toISOString(),
          lat: 38.798,
          lon: -9.446,
          azimuthDeg: 180,
          azimuthCardinal: 'S',
          aiAuditPassed: true,
          aiNotes: 'Estrato arbustivo removido e copas desramadas a 4m.',
        },
      ],
      protectedSpeciesCheck: 'Sobreiros preservados.',
      sha256Hash,
      ed25519Signature: signatureBase64Url,
      ed25519KeyId: keys.keyId,
      ed25519PublicKeyPem: keys.publicKeySpkiPem,
      issuedAt: new Date().toISOString(),
      spatialSnapshot: INITIAL_PARCELS[0].spatial,
    };

    const released = await releaseEscrowTransferToContractor({
      escrow: heldEscrow,
      certificates: [validCert],
      fetchFn: async () =>
        new Response(JSON.stringify({ id: 'tr_live_verified_01' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    assert.equal(released.updated.status, 'RELEASED_TO_CONTRACTOR');
    assert.equal(released.updated.releasedCertificateShortCode, 'FS-2026-ESCROW1');
  } finally {
    if (savedStripeKey !== undefined) {
      process.env.STRIPE_SECRET_KEY = savedStripeKey;
    }
  }
});

test('FS2-034: B2G Municipal GTF priority triage & 1-click QGIS .ZIP package in EPSG:3763', async () => {
  const scoreRes = computeGtfCompositePriorityScore({
    hazardLevel: 5,
    minFacadeDistanceM: 8.5,
    slopePct: 31,
    ndvi: 0.78,
    pirLevel: 4,
  });
  assert.ok(scoreRes.score0to100 >= 75);
  assert.equal(scoreRes.tier, 'CRITICA_IMEDIATA');

  const deps = {
    parcelsStore: [...INITIAL_PARCELS],
    certificatesStore: [] as ComplianceCertificate[],
    neighborComplaintsStore: [] as NeighborComplaintRecord[],
  };

  const triage = buildGtfSpatialTriageQueue(deps, '1111');
  assert.ok(triage.length >= 1);
  assert.ok(triage[0].qgisZipDownloadPath.includes('/package.zip'));

  const pkg = await buildGtfQgisZipPackage({
    deps,
    shortCode: triage[0].shortCode,
    appBaseUrl: 'http://localhost:3000',
  });

  // Binary PK\x03\x04 ZIP header
  assert.equal(pkg.zipBytes[0], 0x50);
  assert.equal(pkg.zipBytes[1], 0x4b);

  const unzipped = unzipSync(pkg.zipBytes);
  const fileNames = Object.keys(unzipped);
  assert.ok(fileNames.some((n) => n.endsWith('.pdf')));
  assert.ok(fileNames.includes('02_geometria_epsg3763.geojson'));
  assert.ok(fileNames.includes('03_geometria_wgs84.kml'));
  assert.ok(fileNames.includes('evidencias_georreferenciadas/manifesto_exif_ed25519.json'));
  assert.ok(fileNames.includes('LEIAME_QGIS_GTF.txt'));

  const pdfEntry = fileNames.find((n) => n.endsWith('.pdf'))!;
  const pdfHeader = strFromU8(unzipped[pdfEntry].subarray(0, 5));
  assert.equal(pdfHeader, '%PDF-');

  const geojsonObj = JSON.parse(strFromU8(unzipped['02_geometria_epsg3763.geojson'])) as {
    crs: { properties: { name: string } };
    features: Array<{ geometry: { coordinates: number[][][] } }>;
  };
  assert.equal(geojsonObj.crs.properties.name, 'urn:ogc:def:crs:EPSG::3763');
  assert.ok(geojsonObj.features.length >= 2);
});

test('FS2-032, FS2-028 & FS2-060: Signed co-heir invites, immutable SHA-256 audit chain, GDPR Art.20 ZIP & Art.17 erasure', () => {
  const ownedParcel: ParcelRecord = {
    ...INITIAL_PARCELS[0],
    id: 'parcel-heranca-01',
    ownerUid: 'uid-cabeca-casal',
    sharedViewerUids: [],
    sharedViewerEmails: [],
  };
  const parcelsStore: ParcelRecord[] = [ownedParcel];
  const collaboratorsStore: ParcelCollaborator[] = [];
  const auditLogStore: GdprAuditEvent[] = [];

  appendGdprAuditEvent(auditLogStore, {
    actorUid: 'uid-cabeca-casal',
    actorEmail: 'cabeca@familia.pt',
    eventType: 'PARCEL_CREATED',
    resourceId: ownedParcel.id,
    summaryPt: 'Prédio rústico de herança registado.',
  });

  const invite = createSignedCollaboratorInvite({
    collaboratorsStore,
    parcel: ownedParcel,
    ownerUid: 'uid-cabeca-casal',
    collaboratorEmail: 'irma.emigrante@familia.pt',
    collaboratorName: 'Maria Costa',
    role: 'CO_HEIR',
    telegramChatId: '99887766',
  });
  assert.ok(invite.signedInviteUrl.includes('invite='));

  // Reject tampered signature
  const tamperedAccept = acceptSignedCollaboratorInvite({
    rawSignedToken: `${invite.rawSignedToken}tamper`,
    actorUid: 'uid-coheir-2',
    collaboratorsStore,
    parcelsStore,
  });
  assert.equal(tamperedAccept.accepted, false);

  // Accept valid signed invite
  const validAccept = acceptSignedCollaboratorInvite({
    rawSignedToken: invite.rawSignedToken,
    actorUid: 'uid-coheir-2',
    actorEmail: 'irma.emigrante@familia.pt',
    collaboratorsStore,
    parcelsStore,
  });
  assert.equal(validAccept.accepted, true);
  assert.equal(validAccept.collaborator?.status, 'ACTIVE');
  assert.ok(ownedParcel.sharedViewerUids?.includes('uid-coheir-2'));

  appendGdprAuditEvent(auditLogStore, {
    actorUid: 'uid-coheir-2',
    actorEmail: 'irma.emigrante@familia.pt',
    eventType: 'COLLABORATOR_ACCEPTED',
    resourceId: ownedParcel.id,
    summaryPt: 'Convite de co-herdeira aceite.',
  });

  const chainCheck = verifyAuditChainIntegrity(auditLogStore);
  assert.equal(chainCheck.intact, true);
  assert.equal(chainCheck.checkedCount, 2);

  // GDPR Art. 20 Portability ZIP
  const quotesStore: QuoteLead[] = [
    buildLocalQuoteLead({
      parcel: ownedParcel,
      ownerName: 'António Cabeça-de-Casal',
      ownerPhone: '910000111',
      preferredWindow: 'Maio 2026',
      includeDebrisRemoval: true,
      matchedProvidersCount: 2,
    }),
  ];
  const certificatesStore: ComplianceCertificate[] = [
    {
      id: 'cert-user-gdpr-1',
      shortCode: 'FS-2026-GDPR01',
      parcelId: ownedParcel.id,
      parcelLabel: ownedParcel.label,
      municipality: ownedParcel.municipality,
      parish: ownedParcel.parish,
      dico: ownedParcel.dico,
      dicofre: ownedParcel.dicofre,
      matrixArticle: ownedParcel.matrixArticle,
      bupiRggId: ownedParcel.bupiRggId,
      ownerName: 'António Cabeça-de-Casal',
      ownerNif: '234567890',
      cleanedAreaM2: 1800,
      pirLevelAtWork: 2,
      executionMode: 'SELF',
      photos: [],
      protectedSpeciesCheck: 'OK',
      sha256Hash: crypto.createHash('sha256').update('gdpr-cert-01').digest('hex'),
      ed25519KeyId: 'fs26-ed25519-key',
      issuedAt: new Date().toISOString(),
      spatialSnapshot: ownedParcel.spatial,
    },
  ];
  const escrowPaymentsStore: EscrowPaymentRecord[] = [];
  const revokedHashesStore: RevokedCertificateHashRecord[] = [];

  const gdprZip = buildGdprPortabilityZipArchive({
    actorUid: 'uid-cabeca-casal',
    actorEmail: 'cabeca@familia.pt',
    parcels: parcelsStore,
    quotes: quotesStore,
    certificates: certificatesStore,
    collaborators: collaboratorsStore,
    escrowRecords: escrowPaymentsStore,
    auditEvents: auditLogStore,
  });
  const gdprFiles = unzipSync(gdprZip);
  assert.ok('02_parcelas_epsg3763.geojson' in gdprFiles);
  assert.ok(strFromU8(gdprFiles['02_parcelas_epsg3763.geojson']).includes('EPSG::3763'));

  // GDPR Art. 17 Right to Erasure cascading wipe + anonymized hash retention
  const erasure = executeGdprRightToErasure({
    actorUid: 'uid-cabeca-casal',
    actorEmail: 'cabeca@familia.pt',
    ownerNif: '234567890',
    parcelsStore,
    quotesStore,
    certificatesStore,
    neighborComplaintsStore: [],
    collaboratorsStore,
    escrowPaymentsStore,
    groupBuyLeadsStore: [],
    revokedCertificateHashesStore: revokedHashesStore,
    auditLogStore,
  });

  assert.equal(erasure.erasedParcelsCount, 1);
  assert.equal(erasure.erasedQuotesCount, 1);
  assert.equal(erasure.erasedCollaboratorsCount, 1);
  assert.equal(erasure.redactedCertificatesCount, 1);
  assert.equal(parcelsStore.length, 0);
  assert.equal(certificatesStore.length, 0);
  assert.equal(revokedHashesStore.length, 1);
  assert.equal(revokedHashesStore[0].shortCode, 'FS-2026-GDPR01');
  assert.equal(revokedHashesStore[0].status, 'REDACTED_GDPR_ART17');
  assert.equal(verifyAuditChainIntegrity(auditLogStore).intact, true);
});
