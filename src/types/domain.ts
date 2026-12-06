export type LandClass = 'FOREST_SCRUB' | 'AGRICULTURE' | 'URBAN_BUILT';

export type PirLevel = 1 | 2 | 3 | 4 | 5;

export type PermissionStatus = 'ALLOWED' | 'CONDITIONAL' | 'PROHIBITED';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface PtTm06Coord {
  x: number; // Easting relative to central meridian (meters, EPSG:3763)
  y: number; // Northing relative to origin (meters, EPSG:3763)
}

export interface MunicipalityInfo {
  dico: string;
  dicofreDefault: string;
  name: string;
  district: string;
  regionGroup: 'AML' | 'AMP' | 'CENTRO_NORTE';
  defaultCenter: LatLon;
  basePirToday: PirLevel;
  basePirTomorrow: PirLevel;
  basePirDay2: PirLevel;
  isPriorityParishDefault: boolean;
}

export type LatLonMultiPolygon = LatLon[][][];

export type StructureRuleType = 'STANDARD_BUILDING_2M' | 'TIMBER_DEPOT_10M_BARE';

export interface DetectedVectorBuilding {
  id: string;
  role: 'OWN' | 'NEIGHBOR';
  structureType?: StructureRuleType;
  label: string;
  source: 'OSM_OVERPASS' | 'CADASTRO_SEED' | 'USER_DEFINED' | 'CV_ORTHOPHOTO_25CM';
  footprint: LatLon[];
  areaM2: number;
  distanceToParcelEdgeM: number;
}

export type EasementCategory =
  | 'EREDES_MT_AT'
  | 'REN_MAT'
  | 'PUBLIC_ROAD'
  | 'RAILWAY';

export interface DetectedLinearEasement {
  id: string;
  category: EasementCategory;
  installationType?: 'AEREO' | 'SUBTERRANEO';
  positionalDisclaimerPt?: string;
  label: string;
  operatorLabel: string;
  bufferHalfWidthM: number;
  centerline: LatLon[];
  source: 'OSM_OVERPASS' | 'EREDES_OPENDATA' | 'CADASTRO_SEED' | 'USER_DEFINED';
}

export type ExemptFeatureCategory =
  | 'RIPARIAN_WATERWAY'
  | 'IRRIGATED_AGRICULTURE'
  | 'IMPERVIOUS_WATER';

export interface DetectedExemptFeature {
  id: string;
  category: ExemptFeatureCategory;
  label: string;
  legalBasis: string;
  bufferHalfWidthM?: number;
  centerline?: LatLon[];
  polygon?: LatLon[];
  source:
    | 'OSM_OVERPASS'
    | 'COS_DGT'
    | 'APA_SNIRH_WFS'
    | 'ICNF_RNAP_RN2000'
    | 'IFAP_ISIP_OPEN_DATA'
    | 'CADASTRO_SEED'
    | 'USER_DEFINED';
}

export interface DetectedTimberDepot {
  id: string;
  label: string;
  structureType?: 'TIMBER_DEPOT_10M_BARE';
  footprint: LatLon[];
  bufferRadiusM?: number; // Default 10 m mandatory bare-mineral immediate interface (Despacho n.º 675/2026)
  source?: 'OSM_OVERPASS' | 'COS_DGT' | 'CADASTRO_SEED' | 'USER_DEFINED';
}

export interface ApaWaterDomainPreventiveBlock {
  active: boolean;
  requiresPriorApaPermit: boolean;
  legalBasisPt: string;
  warningPt: string;
}

export interface OperationalWaterPoint {
  id: string;
  code: string;
  kind: 'HIDRANTE' | 'CHARCA' | 'TANQUE' | 'RESERVATORIO_DFCI' | 'CAPTACAO_FLUVIAL';
  operationalOrder: 1 | 2;
  labelPt: string;
  coordinatesWgs84: LatLon;
  distanceToParcelEdgeM: number;
  capacityM3?: number;
  fireTruckAccessible: boolean;
  source: 'ICNF_SGIFR_WFS' | 'OSM_OVERPASS' | 'MUNICIPAL_DFCI_SEED';
}

export interface IcnfForestRoadSegment {
  id: string;
  networkTier: 'REDE_PRIMARIA_FGC' | 'REDE_SECUNDARIA_VIARIA_10M' | 'COLO_CUMEADA_CONTIGUO';
  corridorWidthM: number;
  labelPt: string;
  lineWgs84: LatLon[];
}

export interface ParcelVectorContext {
  detectedAtIso: string;
  sourceMode: 'LIVE_OVERPASS_WFS' | 'SYNTHESIZED_CADASTRE';
  sourceSummaryPt: string;
  searchRadiusM: number;
  isSettlementInterface100m?: boolean;
  cosDominantClass?: 'EXCLUSIVE_AGRICULTURE' | 'FOREST_SCRUB' | 'URBAN_INTERFACE';
  settlementName?: string;
  humanVerifiedCount?: number;
  excludedUndergroundCablesCount?: number;
  eredesPositionalDisclaimerPt?: string;
  apaWaterDomainBlock?: ApaWaterDomainPreventiveBlock;
  nearestWaterPoint?: OperationalWaterPoint;
  icnfForestRoadSegments?: IcnfForestRoadSegment[];
  icnfPrimaryFgcIntersects?: boolean;
  powerLines?: Array<{
    id: string;
    voltageClass: string;
    placement: 'AERIAL' | 'UNDERGROUND';
    corridorWidthM: number;
    lineWgs84: LatLon[];
  }>;
  roads?: Array<{
    id: string;
    corridorWidthM: number;
    lineWgs84: LatLon[];
  }>;
  buildings: DetectedVectorBuilding[];
  easements: DetectedLinearEasement[];
  exemptFeatures: DetectedExemptFeature[];
  timberDepots?: DetectedTimberDepot[];
  neighborParcels?: Array<{
    id: string;
    label: string;
    bupiRef: string;
    polygon: LatLon[];
    ndvi: number;
  }>;
}

export interface SpatialZoneBreakdown {
  totalAreaM2: number;
  perimeterM: number;
  centroidWgs84: LatLon;
  centroidPtTm06: PtTm06Coord;
  zone1ImmediateM2: number; // 0-2m (#E11D48)
  zone2NearM2: number;      // 2-10m (#EA580C)
  zone3ExtendedM2: number;  // 10-50m/100m (#F59E0B)
  mandatoryCleanAreaM2: number;
  thirdPartyEasementM2: number; // E-REDES / Vias (#06B6D4)
  exemptAreaM2: number;         // Isenta (#4ADE80)
  estimatedEredesSavingsEur: number;
  polygons: {
    parcel: LatLon[];
    buildingFootprint: LatLon[];
    zone1Immediate: LatLon[];
    zone2Near: LatLon[];
    zone3Extended: LatLon[];
    thirdPartyCorridor: LatLon[];
    exemptCore: LatLon[];
    neighborRiskParcel: LatLon[];
  };
  multiPolygons?: {
    ownBuildings: LatLonMultiPolygon;
    neighborBuildings: LatLonMultiPolygon;
    zone1Immediate: LatLonMultiPolygon;
    zone2Near: LatLonMultiPolygon;
    zone3Extended: LatLonMultiPolygon;
    neighborInducedObligation: LatLonMultiPolygon;
    thirdPartyCorridor: LatLonMultiPolygon;
    riparianAndAgriExempt: LatLonMultiPolygon;
    exemptCore: LatLonMultiPolygon;
    neighborRiskOverflow: LatLonMultiPolygon;
  };
  decompositionMeta?: {
    engineVersion: 'BOOLEAN_EPSG3763_V2';
    outerBufferRadiusM: 10 | 50 | 100;
    ownBuildingsCount: number;
    ownBuildingsAreaM2: number;
    neighborBuildingsWithin50mCount: number;
    neighborInducedCleanAreaM2: number;
    eredesEasementM2: number;
    roadEasementM2: number;
    riparianProtectedM2: number;
    timberDepotBuffer10mM2?: number;
    hasApaWaterDomainBlock?: boolean;
    apaWaterDomainWarningPt?: string;
    eredesPositionalDisclaimerPt?: string;
    neighborOverflowRiskM2: number;
    vectorSourceLabel: string;
  };
  neighborMinDistanceM: number;
  neighborDirection: string;
}

export interface SatelliteObservation {
  date: string;
  ndvi: number;
  ndmi: number;
  bsi?: number;
  nbr?: number;
  cloudCoverPct: number;
  validPixelRatio?: number; // FS3-017: fraction [0..1] of valid non-cloud/non-cirrus/non-shadow pixels
}

export type OrthophotoSemanticClass =
  | 'MINERAL_INERT_BARE'
  | 'PAVED_ROAD_IMPERVIOUS'
  | 'BUILT_ROOF_STRUCTURE'
  | 'LOW_HERBACEOUS_CLEARED'
  | 'SHRUB_SCRUB_FUEL'
  | 'TREE_CANOPY_CROWN'
  | 'WATER_RIPARIAN';

export interface CanopyFireBridge {
  id: string;
  kind: 'CROWN_TO_CROWN' | 'CROWN_TO_ROOF' | 'CROWN_CONTINUITY' | 'ROOF_OVERHANG';
  fromCrownId: string;
  toTargetId: string;
  fromWgs84: LatLon;
  toWgs84: LatLon;
  gapMeters: number;
  edgeGapMeters?: number;
  thresholdMeters: number;
  overhangAreaM2?: number;
  severity: 'CRITICAL' | 'HIGH';
  rulePt: string;
  lineWgs84?: [LatLon, LatLon];
  notePt?: string;
}

export interface DetectedTreeCrown {
  id: string;
  centerWgs84: LatLon;
  centerPtTm06: PtTm06Coord;
  areaM2: number;
  diameterM: number;
  polygonWgs84: LatLon[];
  speciesGroup: 'RESINOUS_EUCALYPT' | 'BROADLEAF_QUERCUS';
  distanceToBuildingWallM: number;
  nearestCrownDistanceM: number;
  nearestCrownGapM?: number;
  zoneCode: 'ZONE_1' | 'ZONE_2' | 'ZONE_3' | 'EASEMENT' | 'EXEMPT' | 'OUTSIDE';
  heightP90M?: number;
  baseCrownHeightM?: number;
  stratumClass?:
    | 'HERBACEOUS'
    | 'HERBACEOUS_LOW'
    | 'SHRUB_LOW'
    | 'SHRUB_TALL'
    | 'SHRUB_STRATUM'
    | 'TREE_UNDER_8M'
    | 'TREE_OVER_8M'
    | 'CROWN_LOW_LADDER'
    | 'CROWN_PRUNED';
  overhangsRoofM2?: number;
  roofOverhangM2?: number;
  connectedCanopyClusterId?: string;
  violationRulePt: string | null;
  originalViolationRulePt?: string | null;
  humanOverride?: 'PROTECTED_QUERCUS' | 'PRUNED_COMPLIANT';
}

export interface DetectedRoofStructure {
  id: string;
  label: string;
  centerWgs84: LatLon;
  areaM2: number;
  rawAerialAreaM2?: number;
  footprintWgs84: LatLon[];
  orthogonalizedMbr?: boolean;
  occludedReconstructed?: boolean;
  confidence: number;
  isUnmappedInOsm: boolean;
  role: 'OWN' | 'NEIGHBOR';
  distanceToParcelEdgeM: number;
  lidarMeanChmM?: number;
  reviewStatus?: 'UNREVIEWED' | 'ACCEPTED' | 'DISMISSED';
}

export interface Zone1MicroHazard {
  id: string;
  kind: 'FIREWOOD_PILE' | 'GAS_CYLINDER_SHED' | 'COMBUSTIBLE_HEDGE' | 'ROOF_GUTTER_LITTER';
  labelPt: string;
  centerWgs84: LatLon;
  distanceToWallM: number;
  severity: 'HIGH' | 'MEDIUM';
  remediationPt: string;
}

export interface AnexoIDespacho675ZoneEvaluation {
  zone: 'ZONE_2' | 'ZONE_3';
  shrubCoverPct: number;
  meanShrubHeightM: number;
  maxAllowedHeightM: 1.5 | 1.25 | 0.8 | 0.5 | 0.2;
  ndviAbove035Pct: number;
  lidarShrubPixelsCount: number;
  compliant: boolean;
  matrixTierPt: string;
  ruleSummaryPt: string;
}

export interface ZoneCvComplianceMetrics {
  zone1BareMineralPct: number;
  zone1Compliant: boolean;
  zone1MicroHazardsCount?: number;
  zone2CanopyPct: number;
  zone2ShrubPct: number;
  zone2CrownsUnder5mCount: number;
  zone3CanopyPct: number;
  zone3ShrubPct: number;
  zone3MeanCrownSpacingM: number;
  crownSpacingViolationsCount: number;
  roofOverhangCount?: number;
  totalRoofOverhangM2?: number;
  occludedRoofsRecoveredCount?: number;
  ladderFuelContinuityCount?: number;
  discardedFalseRoofsByLidarCount?: number;
  anexo1Zone2?: AnexoIDespacho675ZoneEvaluation;
  anexo1Zone3?: AnexoIDespacho675ZoneEvaluation;
  easementCanopyIntrusionPct: number;
  overallStatus: 'COMPLIANT' | 'ATTENTION' | 'NON_COMPLIANT';
  auditSummaryPt: string;
}

export interface ParcelOrthophotoCvAnalysis {
  analyzedAtIso: string;
  engineMode: 'ONNX_MICROSERVICE' | 'REAL_ORTHOPHOTO_PIXEL_CV' | 'OFFLINE_SYNTHETIC_CV';
  engineTransparencyBadgePt?: string;
  requiresMandatoryHitlValidation?: boolean;
  hitlConfirmedAtIso?: string;
  nirBandUsed?: boolean;
  lidarChmUsed?: boolean;
  lidarMeanChmM?: number;
  meanNdvi25cm?: number;
  meanCanopyHeightM?: number;
  totalRoofOverhangM2?: number;
  discardedFalseRoofsByLidarCount?: number;
  tileCacheHit?: boolean;
  tileCacheElapsedMs?: number;
  imagerySourceLabel: string;
  modelProfile: string;
  rasterWidthPx: number;
  rasterHeightPx: number;
  gsdMetersPerPx: number;
  bboxWgs84: [number, number, number, number];
  leafletBounds: [[number, number], [number, number]];
  overlayDataUrl?: string;
  classAreasM2: Record<OrthophotoSemanticClass, number>;
  crowns: DetectedTreeCrown[];
  detectedRoofs: DetectedRoofStructure[];
  propagationBridges?: CanopyFireBridge[];
  zone1MicroHazards?: Zone1MicroHazard[];
  unmappedRoofsCount: number;
  fusedIntoVectorContext?: boolean;
  zoneCompliance: ZoneCvComplianceMetrics;
}

export type AnexoISoilRegime = 'IRRIGATED_HERBACEOUS' | 'RAINFED_SCRUB' | 'FOREST_UNDERSTORY';

export interface CasaSeguraChecklistState {
  roofAndGuttersClean: boolean;
  emberMesh3mmVents: boolean;
  doubleGlazedOrShutters: boolean;
  firewoodAndGasOver10m: boolean;
  nonCombustibleZone0to2m: boolean;
  emergencyVehicleAccess35m: boolean;
}

export interface CasaSeguraScoreResult {
  score0to100: number;
  grade: 'A' | 'B' | 'C' | 'D';
  insurerDiscountEligible: boolean;
  criticalGapsPt: string[];
  summaryPt: string;
}

export interface BiomassAndMachineryEstimate {
  estimatedDryBiomassTons: number;
  brushcutterHours: number;
  forestryMulcherHours: number;
  recommendedMachineryPt: string;
  slopeFactor: number;
  estimatedFairCostMinEur: number;
  estimatedFairCostMaxEur: number;
}

export interface RothermelThreatSector {
  criticalBearingDeg: number;
  criticalSectorCardinalPt: string;
  upslopeAlignmentFactor: number;
  prevailingWindDeg: number;
  prevailingWindLabelPt: string;
  relativeSpreadIndex: number;
  priorityDefenseNotePt: string;
}

export interface ParcelRecord {
  id: string;
  label: string;
  parish: string;
  municipality: string;
  district: string;
  dico: string;
  dicofre: string;
  matrixArticle: string;
  bupiRggId: string;
  landClass: LandClass;
  anexoISoilRegime?: AnexoISoilRegime;
  measuredShrubHeightCm?: number;
  avgSlopePct: number;
  hasPavedAccess: boolean;
  roadFrontageM: number;
  hazardLevel: 1 | 2 | 3 | 4 | 5;
  hazardStatus?: 'OFFICIAL_LIVE' | 'CACHED_STALE' | 'UNAVAILABLE_RETRY';
  isPriorityParish: boolean;
  hasProtectedOaks: boolean;
  protectedOakNotes: string;
  userNotes?: string;
  photos?: PhotoEvidence[];
  vertices: LatLon[];
  buildingCenter: LatLon;
  hasEredesLine: boolean;
  eredesType: 'MT 15kV (Faixa 7m)' | 'AT 60kV (Faixa 10m)' | 'Sem linha aérea';
  ndviHistory: SatelliteObservation[];
  satelliteSourceLabel?: string;
  satelliteClearedDetectedDate?: string;
  elevationMeta?: {
    minElevationM: number;
    maxElevationM: number;
    reliefM: number;
    aspectLabelPt: string;
    sourceLabel: string;
    sampledPointsCount?: number;
  };
  neighborInfo: {
    bupiRef: string;
    vegetationDescription: string;
    shrubHeightM: number;
    dominantSpecies: string;
    ndvi: number;
  };
  casaSegura?: CasaSeguraChecklistState;
  casaSeguraChecklist?: CasaSeguraChecklistState;
  ownerUid?: string;
  sharedViewerUids?: string[];
  sharedViewerEmails?: string[];
  clientRevision?: number;
  updatedAtIso?: string;
  dirtyOffline?: boolean;
  isDemoSeed?: boolean;
  vectorContext?: ParcelVectorContext;
  cvAnalysis?: ParcelOrthophotoCvAnalysis;
  spatial: SpatialZoneBreakdown;
}

export interface DailyPirForecast {
  dateLabel: string;
  isoDate: string;
  pirLevel: PirLevel;
  designation: string;
  tempMaxC: number;
  humidityMinPct: number;
  windKmh: number;
  ruleOf30sTriggered?: boolean;
  safeMorningWindowPt?: string;
  nylonTrimmer: { status: PermissionStatus; summary: string };
  metalBladeMachinery: { status: PermissionStatus; summary: string };
  debrisBurning: { status: PermissionStatus; summary: string };
  affiliateTip?: {
    title: string;
    reason: string;
    category: string;
  };
}

export interface ActiveFireIncident {
  id: string;
  municipality: string;
  parish: string;
  district?: string;
  nature: 'Mato' | 'Povoamento Florestal' | 'Agrícola' | 'Situação Crítica';
  status: 'Em Curso' | 'Em Resolução' | 'Em Conclusão' | 'Vigilância' | 'Despacho';
  lat: number;
  lon: number;
  distanceKm: number;
  operatives: number;
  vehicles: number;
  aerialMeans: number;
  startedAt: string;
  source:
    | 'ANEPC Proteção Civil (Tempo Real)'
    | 'ANEPC / API Aberta'
    | 'Simulação Preventiva Regional';
  anepcNaturezaCode?: string;
  updatedAtIso?: string;
}

export interface PhotoEvidence {
  id: string;
  stage: 'BEFORE' | 'AFTER';
  zoneLabel: string;
  takenAt: string;
  lat: number;
  lon: number;
  azimuthDeg: number;
  azimuthCardinal: string;
  aiAuditPassed: boolean;
  aiNotes: string;
  exifVerified?: boolean;
  distanceToParcelM?: number;
  vegetationCoverPct?: number;
  photogrammetricVerification?: PhotogrammetricBeforeAfterVerification;
  previewDataUrl?: string;
}

export interface ComplianceCertificate {
  id: string;
  shortCode: string;
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  parish: string;
  dico: string;
  dicofre: string;
  matrixArticle: string;
  bupiRggId: string;
  ownerName: string;
  ownerNif: string;
  cleanedAreaM2: number;
  pirLevelAtWork: PirLevel;
  executionMode: 'CONTRACTOR' | 'SELF';
  contractorName?: string;
  contractorNif?: string;
  invoiceRef?: string;
  photos: PhotoEvidence[];
  protectedSpeciesCheck: string;
  sha256Hash: string;
  ed25519Signature?: string;
  ed25519KeyId?: string;
  ed25519PublicKeyPem?: string;
  rfc3161TsrBase64?: string;
  rfc3161TimestampIso?: string;
  rfc3161Authority?: string;
  casaSeguraScore?: number;
  insurtechGrade?: 'A' | 'B' | 'C' | 'D';
  satelliteCorroboration?: SatelliteClearingCorroboration;
  gtfSignedToken?: string;
  certificateStatus?: 'VALID' | 'REVOKED_BY_OWNER' | 'REDACTED_GDPR_ART17';
  issuedAt: string;
  spatialSnapshot: SpatialZoneBreakdown;
}

export interface NeighborComplaintRecord {
  id: string;
  reqCode: string;
  parcelId: string;
  municipality: string;
  parish: string;
  dicofre: string;
  complainantName: string;
  complainantNif: string;
  complainantAddress: string;
  complainantPhone: string;
  complainantEmail: string;
  ownCertRef?: string;
  minDistanceFacadeM: number;
  confrontationSide: string;
  shrubHeightM: number;
  dominantSpecies: string;
  neighborNdvi: number;
  hazardClassLabel: string;
  formalPetitionText: string;
  neighborCentroidWgs84: LatLon;
  neighborCentroidPtTm06: PtTm06Coord;
  neighborPolygon: LatLon[];
  buildingPolygon: LatLon[];
  gtfSignedToken?: string;
  signedGtfSig?: string;
  issuedAt: string;
}

export interface ForestryProvider {
  id: string;
  nif: string;
  nifModulo11Valid?: boolean;
  nifChecksumValid?: boolean;
  companyName: string;
  caeCode: '02400' | '81300' | '02100' | '02200';
  phoneWhatsapp: string;
  email: string;
  hasRcInsurance: boolean;
  rcPolicyNumber?: string;
  rcInsurancePolicyNumber?: string;
  rcValidUntilIso?: string;
  hasSparkArrestor: boolean;
  hasIcnfOakCredential: boolean;
  icnfCredentialCode?: string;
  icnfOperatorCode?: string;
  machinery: string[];
  coveredDicos: string[];
  coveredMunicipalities: string[];
  minAreaM2: number;
  rating: number;
  completedCertificates: number;
  verified: boolean;
}

export interface ProviderQuoteBid {
  id: string;
  quoteId: string;
  providerId: string;
  providerName: string;
  providerNif: string;
  providerRating?: number;
  hasIcnfCredential?: boolean;
  priceEur: number;
  estimatedDays: number;
  earliestStartDateIso: string;
  includesDebrisChipping: boolean;
  machinerySummaryPt: string;
  notesPt: string;
  createdAtIso: string;
}

export interface EscrowMilestoneState {
  status: 'AWAITING_BIDS' | 'ADJUDICATED_30_HELD' | 'COMPLETED_100_RELEASED';
  selectedBidId?: string;
  totalAgreedEur: number;
  upfrontDeposit30Eur: number;
  completionRelease70Eur: number;
  adjudicatedAtIso?: string;
  releasedCertificateShortCode?: string;
  releasedAtIso?: string;
  paymentRailLabelPt: string;
}

export interface CollectiveVillageCluster {
  clusterId: string;
  municipality: string;
  parish: string;
  radiusMeters: number;
  parcelCount: number;
  totalMandatoryAreaM2: number;
  discountPct: number;
  estimatedSavingsPerOwnerEur: number;
  mobilizationNotePt: string;
}

export interface AigpGrantEligibility {
  eligible: boolean;
  programCode: 'AIGP' | 'CONDOMINIO_ALDEIA' | 'BOTH' | 'NONE';
  programTitlePt: string;
  fundingRatePct: number;
  estimatedSupportEur: number;
  managingEntityPt: string;
  summaryPt: string;
  officialPortalUrl: string;
}

export interface BotanicalComparativeFieldEntry {
  speciesPt: string;
  scientificName: string;
  leafTraitsPt: string;
  barkTraitsPt: string;
  acornOrBerryPt: string;
  legalProtectionPt: string;
}

export interface BotanicalSpeciesScanResult {
  commonNamePt: string;
  scientificName: string;
  confidencePct: number;
  legalStatus:
    | 'PROHIBITED_HOLLY'
    | 'ICNF_PERMIT_QUERCUS'
    | 'PROTECTED_QUERCUS'
    | 'INVASIVE_MANDATORY_CONTROL'
    | 'HIGH_FUEL_RESINOUS'
    | 'STANDARD_BROADLEAF'
    | 'INCONCLUSIVE_DO_NOT_CUT';
  legalBasisPt: string;
  pruningOrFellingActionPt: string;
  spacingRequirementM: 4 | 10;
  providerLabel: string;
  inconclusive?: boolean;
  inconclusiveFieldGuide?: BotanicalComparativeFieldEntry[];
}

export type CadastralCascadeTier =
  | '1A_DGT_CADASTRE'
  | '1B_BUPI_RGG'
  | '1C_IFAP_ISIP'
  | 'NONE';

export interface CadastralCascadeCandidate {
  candidateId: string;
  tier: Exclude<CadastralCascadeTier, 'NONE'>;
  tierBadgePt: string;
  referenceCode: string;
  labelPt: string;
  dico?: string;
  dicofre?: string;
  municipality?: string;
  parish?: string;
  areaM2: number;
  landClassRecommendation: LandClass;
  ifapCropGroupPt?: string;
  verticesWgs84: LatLon[];
  geometryNormalizedMd5: string;
  hasRggBoundaryConflict: boolean;
  overlapAreaM2: number;
  overlapPct: number;
  sourceAuthorityPt: string;
}

export interface CadastralPointResolutionResponse {
  resolved: boolean;
  queriedPoint: LatLon;
  tier: CadastralCascadeTier;
  tierSummaryPt: string;
  sourceMode: 'POSTGIS_3TIER_CASCADE' | 'LIVE_OGC_WFS_CASCADE' | 'DETERMINISTIC_PT_FALLBACK';
  hasRggBoundaryConflict: boolean;
  overlapAreaM2: number;
  overlapPct: number;
  primaryCandidate: CadastralCascadeCandidate | null;
  candidates: CadastralCascadeCandidate[];
}

export type HouseCornerCardinal = 'NORTE' | 'SUL' | 'NASCENTE' | 'POENTE';

export type HousePerimeterMicroHazardClass =
  | 'FIREWOOD_PILE_0_2M'
  | 'GAS_CYLINDER_EXPOSED'
  | 'DRY_REED_HEATHER_FENCE'
  | 'UNREMOVED_SLASH_PILE'
  | 'UNPRUNED_LOWER_TRUNK_4M';

export interface HousePerimeterMicroHazardDetection {
  id: string;
  corner: HouseCornerCardinal;
  hazardClass: HousePerimeterMicroHazardClass;
  labelPt: string;
  zoneBand: 'ZONA_1_0_2M' | 'ZONA_2_2_10M';
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  confidencePct: number;
  boxNormalized: [number, number, number, number]; // [ymin, xmin, ymax, xmax] in 0..1000
  boxRelative0to1?: [number, number, number, number]; // [ymin, xmin, ymax, xmax] in 0..1 post-EXIF
  estimatedDistanceWallM: number;
  remediationPt: string;
  legalBasisPt: string;
}

export interface HouseMicroHazardsAuditResult {
  auditedAtIso: string;
  overallStatus: 'CLEAR' | 'ACTION_REQUIRED' | 'CRITICAL_RISK';
  providerUsed: string;
  cacheHit?: boolean;
  cornersEvaluated: HouseCornerCardinal[];
  postExifDimensionsByCorner?: Partial<
    Record<HouseCornerCardinal, { width: number; height: number; exifOrientationApplied: boolean }>
  >;
  detections: HousePerimeterMicroHazardDetection[];
  summaryPt: string;
}

export interface CadernetaHybridParseResult {
  extractionStage: 'REGEX_DETERMINISTIC_FAST' | 'VLM_PRIVATE_OLLAMA' | 'VLM_CLOUD_GEMINI' | 'UNREADABLE_FALLBACK';
  elapsedMs: number;
  nifRedacted: boolean;
  dewarpingApplied?: boolean;
  sauvolaBinarized?: boolean;
  caopValidated?: boolean;
  skewCorrectionDeg?: number;
  district: string;
  municipality: string;
  dico: string;
  parish: string;
  dicofre: string;
  sectionCode: string;
  matrixArticle: string;
  bupiRggId: string;
  areaM2: number;
  landClassHint: LandClass;
  confrontationsPt: string;
  dgtOgcLookupUrl: string;
  confidencePct: number;
  providerLabel: string;
  notesPt: string;
}

export interface QuoteLead {
  id: string;
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  dico: string;
  mandatoryCleanAreaM2: number;
  totalAreaM2: number;
  avgSlopePct: number;
  landClass: LandClass;
  hasPavedAccess: boolean;
  roadFrontageM: number;
  ndvi: number;
  ownerName: string;
  ownerPhone: string;
  preferredWindow: string;
  includeDebrisRemoval: boolean;
  estimatedBudgetRange: string;
  matchedProvidersCount: number;
  onboardingStatus?: 'ACTIVE_PARTNERS' | 'RECRUITING_PARTNERS_24_48H';
  onboardingNoticePt?: string;
  portalBaseReferenceEurPerM2?: number;
  geohash6?: string;
  coheirApprovedByEmails?: string[];
  unlockedByProviderIds: string[];
  bids?: ProviderQuoteBid[];
  escrow?: EscrowMilestoneState;
  collectiveClusterId?: string;
  status: 'OPEN' | 'QUOTED' | 'COMPLETED';
  dispatchReceiptPt?: string;
  createdAt: string;
}

export type UserHistoryCategory =
  | 'PARCEL'
  | 'CERTIFICATE'
  | 'QUOTE'
  | 'NEIGHBOR'
  | 'INTERVENTION';

export interface UserHistoryRecord {
  id: string;
  uid: string;
  category: UserHistoryCategory;
  title: string;
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  referenceCode: string;
  areaM2: number;
  pirLevel: PirLevel;
  soilMoisturePct: number;
  summary: string;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAtIso: string;
}

export interface UserAccountProfile {
  uid: string;
  displayName: string;
  email: string;
  preferredDico: string;
  nif: string;
  phone: string;
}

export type ParcelDocumentCategory =
  | 'CADERNETA_PREDIAL'
  | 'BUPI_RGG'
  | 'FATURA_LIMPEZA'
  | 'AUTO_CONFORMIDADE'
  | 'AUTORIZACAO_ICNF'
  | 'OUTRO';

export interface ParcelDocumentRecord {
  id: string;
  parcelId: string;
  fileName: string;
  category: ParcelDocumentCategory;
  mimeType: string;
  sizeBytes: number;
  notes: string;
  uploadedAtIso: string;
  dataUrl?: string;
}

export type ProximityRadiusKm = 5 | 10 | 15 | 25;

export type StormHazardKind =
  | 'WINDSTORM'
  | 'DRY_THUNDERSTORM'
  | 'HEAVY_RAIN_FLOOD'
  | 'EXTREME_GUSTS';

export type StormSeverityLevel = 'YELLOW' | 'ORANGE' | 'RED';

export interface StormAlertIncident {
  id: string;
  title: string;
  kind: StormHazardKind;
  severity: StormSeverityLevel;
  municipality: string;
  district: string;
  lat: number;
  lon: number;
  radiusKm: number;
  maxWindKmh: number;
  precipitationMmH: number;
  lightningRisk: boolean;
  validUntil: string;
  source:
    | 'IPMA Avisos Oficiais (Tempo Real)'
    | 'ANEPC Proteção Civil (Tempo Real)'
    | 'IPMA Avisos Meteorológicos'
    | 'Simulação Preventiva Regional'
    | 'Teste de Proximidade no Mato';
  ipmaAreaCode?: string;
  isDistrictWideWarning?: boolean;
  anepcNaturezaCode?: string;
  operatives?: number;
  vehicles?: number;
  updatedAtIso?: string;
}

export type RealtimeTransportMode = 'websocket' | 'sse' | 'http' | 'offline';

export interface AnepcNationalSummary {
  totalOccurrences: number;
  totalOperatives: number;
  totalVehicles: number;
  totalAerial: number;
  totalFires: number;
  totalSignificant: number;
}

export interface RealtimeHazardFeedMeta {
  connected: boolean;
  transport: RealtimeTransportMode;
  anepcLive: boolean;
  ipmaLive: boolean;
  anepcSourceLabel: string;
  ipmaSourceLabel: string;
  anepcNational: AnepcNationalSummary | null;
  ipmaActiveWarningsCount: number;
  activeFireIncidentsCount: number;
  activeWeatherIncidentsCount: number;
  lastUpdatedIso: string;
  dataIntegrity?: 'OFFICIAL_LIVE' | 'DEGRADED_STALE';
  lastValidReadIso?: string;
  circuitState?:
    | 'CLOSED'
    | 'OPEN'
    | 'HALF_OPEN'
    | Record<string, 'CLOSED' | 'OPEN' | 'HALF_OPEN'>;
  contingencyWarningPt?: string;
}

export interface RealtimeHazardsSnapshotPayload {
  updatedAtIso: string;
  fires: Omit<ActiveFireIncident, 'distanceKm'>[];
  storms: StormAlertIncident[];
  meta: RealtimeHazardFeedMeta;
}

export interface SyncConflictInfo {
  parcelId: string;
  parcelLabel: string;
  localRevision: number;
  remoteRevision: number;
  localUpdatedAtIso: string;
  remoteUpdatedAtIso: string;
  localParcel: ParcelRecord;
  remoteParcel: ParcelRecord;
}

export interface UserAppSettings {
  pirAlertThreshold: 3 | 4;
  proximityAlertRadiusKm: ProximityRadiusKm;
  autoDownloadCertificatePdf: boolean;
  defaultBufferRule: '50M_BUILDING' | '100M_SETTLEMENT';
  offlineAutoSync: boolean;
  notifyQuotesWhatsapp: boolean;
  enableFireProximityAlerts?: boolean;
  enableStormProximityAlerts?: boolean;
  prioritizeForestScrubAlerts?: boolean;
  browserNotificationsEnabled?: boolean;
}

// ==================== SPRINT 5 DOMAIN TYPES ====================

export type CollaboratorRole = 'HEAD_OF_ESTATE' | 'CO_HEIR' | 'FAMILY_GUARDIAN';

export interface ParcelCollaborator {
  id: string;
  parcelId: string;
  parcelLabel: string;
  ownerUid: string;
  collaboratorUid?: string;
  collaboratorEmail: string;
  collaboratorName: string;
  role: CollaboratorRole;
  telegramChatId?: string;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  inviteTokenHash: string;
  signedInviteUrl?: string;
  approvedQuoteIds: string[];
  createdAtIso: string;
  acceptedAtIso?: string;
}

export type StripeCheckoutPurpose =
  | 'GUARDIAN_SUBSCRIPTION'
  | 'B2B_LEAD_UNLOCK'
  | 'ESCROW_CLEANING';

export interface ProviderStripeKycStatus {
  providerId: string;
  connectedAccountId?: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  kycActiveForEscrow: boolean;
  reasonPt: string;
}

export interface AtCertifiedInvoiceRecord {
  invoiceId: string;
  escrowId?: string;
  parcelId?: string;
  invoicingProvider: 'MOLONI' | 'VENDUS' | 'INVOICEXPRESS' | 'PENDING_AT_CREDENTIALS';
  invoiceNumber?: string;
  customerNif?: string;
  atcudCode?: string;
  atQrPayload?: string;
  forestryServiceNetEur: number;
  forestryVatRatePct: 6;
  forestryVatLegalRefPt: string;
  platformFeeNetEur: number;
  platformVatRatePct: 23;
  totalGrossEur: number;
  status: 'ISSUED_AT_CERTIFIED' | 'PENDING_AT_CREDENTIALS' | 'PROVIDER_RECEIPT_VERIFIED';
  noticePt: string;
  issuedAtIso: string;
}

export interface PhotogrammetricBeforeAfterVerification {
  evaluated: boolean;
  homographyValid: boolean;
  structuralSsim: number;
  inlierRatio: number;
  matchedKeypointsCount: number;
  totalKeypointsSampled: number;
  lowerFuelReductionDeltaPct: number;
  estimatedTranslationPx: { dx: number; dy: number };
  verdictPt: string;
}

export interface EscrowPaymentRecord {
  escrowId: string;
  purpose: StripeCheckoutPurpose;
  actorUid: string;
  ownerPiiRedacted?: boolean;
  parcelId?: string;
  quoteId?: string;
  bidId?: string;
  providerId?: string;
  connectedAccountId?: string;
  providerKycVerified?: boolean;
  transferGroup: string;
  amountEur: number;
  platformFeeEur: number;
  netContractorPayoutEur: number;
  paymentMethods: Array<'card' | 'mb_way' | 'multibanco'>;
  preferredPaymentMethod?: 'card' | 'mb_way' | 'multibanco';
  mbWayPhoneMasked?: string;
  multibancoEntityRef?: { entity: string; reference: string; amountEur: number };
  liveStripeConfigured: boolean;
  checkoutSessionId?: string;
  checkoutUrl?: string;
  paymentIntentId?: string;
  clientSecret?: string;
  transferId?: string;
  releasedCertificateShortCode?: string;
  photogrammetricVerification?: PhotogrammetricBeforeAfterVerification;
  atInvoice?: AtCertifiedInvoiceRecord;
  status:
    | 'DIRECT_QUOTE_ONLY_NO_ESCROW'
    | 'UNCONFIGURED_REQUIRED_KEY'
    | 'PAYMENT_INTENT_CREATED'
    | 'CHECKOUT_CREATED'
    | 'HELD_IN_ESCROW'
    | 'RELEASED_TO_CONTRACTOR'
    | 'SUBSCRIPTION_ACTIVE';
  createdAtIso: string;
  updatedAtIso: string;
}

export interface PortalBaseContractRef {
  contractId: string;
  cpvCode: '77200000-2' | '77312000-0';
  cpvLabelPt: string;
  contractingEntity: string;
  adjudicatarioName: string;
  adjudicatarioNif: string;
  municipality: string;
  dico: string;
  district: string;
  signingDateIso: string;
  contractPriceEur: number;
  estimatedAreaHa: number;
  unitPriceEurHa: number;
  unitPriceEurM2: number;
}

export interface PortalBaseMunicipalityBenchmark {
  dico: string;
  municipality: string;
  district: string;
  dataSource: 'PORTAL_BASE_LIVE_API' | 'PORTAL_BASE_INDEXED_24M';
  contractsSampleCount: number;
  medianEurPerHa: number;
  p25EurPerHa: number;
  p75EurPerHa: number;
  calibratedEurPerM2: number;
  calibratedFairMinEur: number;
  calibratedFairMaxEur: number;
  slopeRegimePt: string;
  includesDebrisFactor: boolean;
  recentContracts: PortalBaseContractRef[];
  verifiedAtIso: string;
}

export interface GeohashGroupBuyCircle {
  geohash6: string;
  municipality: string;
  parish: string;
  dico: string;
  centerWgs84: LatLon;
  diffuseRadiusM: number;
  participantCount: number;
  totalCleanAreaM2: number;
  discountPct: number;
  estimatedSavingsPerParcelEur: number;
  joinedParcelIds: string[];
  whatsappShareUrl: string;
  whatsappMessagePt: string;
}

export interface VillageDbscanClusterBundle {
  bundleId: string;
  clusterIndex: number;
  dico: string;
  municipality: string;
  parish: string;
  epsMeters: number;
  minPoints: number;
  parcelIds: string[];
  quoteIds: string[];
  parcelCount: number;
  totalCleanAreaM2: number;
  totalCleanAreaHa: number;
  weightedAvgSlopePct: number;
  maxInterParcelDistanceM: number;
  mobilizationDiscountPct: number;
  estimatedBundleValueEur: number;
  centroidWgs84: LatLon;
  centroidPtTm06: PtTm06Coord;
  createdAtIso: string;
}

export interface GtfTriageItem {
  shortCode: string;
  kind: 'NEIGHBOR_COMPLAINT' | 'HIGH_RISK_PARCEL' | 'COMPLIANCE_CERTIFICATE';
  municipality: string;
  parish: string;
  dico: string;
  dicofre: string;
  priorityScore0to100: number;
  priorityTier: 'CRITICA_IMEDIATA' | 'ALTA_PRIORIDADE' | 'MONITORIZACAO';
  hazardLevel: 1 | 2 | 3 | 4 | 5;
  pirLevel: PirLevel;
  minFacadeDistanceM: number;
  slopePct: number;
  ndvi: number;
  centroidWgs84: LatLon;
  centroidPtTm06: PtTm06Coord;
  legalBasisPt: string;
  qgisZipDownloadPath: string;
  issuedAtIso: string;
}

export interface GdprAuditEvent {
  id: string;
  actorUid: string;
  actorEmail?: string;
  eventType:
    | 'PARCEL_CREATED'
    | 'PARCEL_UPDATED'
    | 'PARCEL_DELETED'
    | 'SNAP_TO_PARCEL'
    | 'CADERNETA_EXTRACTED'
    | 'ORTHOSEG_ANALYZED'
    | 'CROWN_MARKED_ALREADY_REMOVED'
    | 'CHIPPER_REQUESTED'
    | 'VILLAGE_GROUP_JOINED'
    | 'ESCROW_PAYMENT'
    | 'ESCROW_PAYMENT_CREATED'
    | 'CERTIFICATE_ISSUED'
    | 'CERTIFICATE_REVOKED'
    | 'NEIGHBOR_COMPLAINT_ISSUED'
    | 'QUOTE_REQUESTED'
    | 'COLLABORATOR_INVITED'
    | 'COLLABORATOR_ACCEPTED'
    | 'COLLABORATOR_APPROVED_QUOTE'
    | 'STRIPE_CHECKOUT_INITIATED'
    | 'ESCROW_RELEASED'
    | 'BILLING_PORTAL_OPENED'
    | 'STRIPE_WEBHOOK_PROCESSED'
    | 'B2B_UNDERWRITING_QUERIED'
    | 'B2G_GTF_QUERIED'
    | 'GDPR_EXPORT_DOWNLOADED'
    | 'GDPR_ACCOUNT_ERASED';
  resourceId: string;
  summaryPt: string;
  prevChainHash: string;
  entrySha256Hash: string;
  createdAtIso: string;
}

export interface UnifiedAuditTimelineItem {
  id: string;
  eventType: string;
  category:
    | 'PARCEL'
    | 'CADASTRE_AI'
    | 'CERTIFICATE'
    | 'NEIGHBOR'
    | 'MARKETPLACE_ESCROW'
    | 'COMMUNITY'
    | 'ACCOUNT_GDPR'
    | 'GDPR_CHAIN'
    | 'QUOTE';
  titlePt?: string;
  summaryPt: string;
  resourceId?: string;
  parcelId?: string;
  parcelLabel?: string;
  municipality?: string;
  sha256Short?: string;
  entryHashSha256?: string;
  createdAtIso: string;
  timestampIso: string;
}

export interface PaginatedAuditTrailResponse {
  items: UnifiedAuditTimelineItem[];
  nextCursor: string | null;
  hasMore: boolean;
  totalEstimate: number;
  totalCount: number;
  chainIntact?: boolean;
}

export interface RevokedCertificateHashRecord {
  shortCode: string;
  sha256Hash: string;
  ed25519KeyId?: string;
  status: 'REDACTED_GDPR_ART17' | 'REVOKED_BY_OWNER';
  revokedAtIso: string;
}

// ==================== SPRINT 6 DOMAIN TYPES ====================

export interface HomeHardeningChecklist6Point {
  guttersCleanNoNeedles: boolean;       // 1) Algerozes e caleiras limpos de caruma/folhas
  chimneySparkMesh3mm: boolean;         // 2) Rede tapa-chispas (malha <= 3 mm) em chaminés/respiros
  shuttersNonWoodOrProtected: boolean;  // 3) Portadas exteriores não inflamáveis / vidro duplo temperado
  noReedHeatherFence10m: boolean;       // 4) Ausência de vedações em caniço seco ou urze (0–10 m)
  gasAndFirewoodCleared10m: boolean;    // 5) Botijas de gás e pilhas de lenha afastadas > 10 m
  waterSprinklerHoseReady: boolean;     // 6) Ponto de água autónomo / mangueira ou aspersor perimetral
}

export interface HomeHardeningEvaluationResult {
  score0to100: number;
  grade: 'A' | 'B' | 'C' | 'D';
  insurerDiscountEligible: boolean;
  recommendedMultirriscosTierPt: string;
  completedPointsCount: number;
  criticalGapsPt: string[];
  summaryPt: string;
  normativeReferencePt: string;
}

export type ClimateFloraZone = 'NORTE_ATLANTICO' | 'CENTRO_INTERIOR' | 'SUL_MEDITERRANICO';

export interface ResilientPlantRecommendation {
  id: string;
  commonNamePt: string;
  scientificName: string;
  climateZones: ClimateFloraZone[];
  flammabilityRating: 'MUITO_BAIXA' | 'BAIXA';
  allowedBand: 'FAIXA_2_10M_ISOLADA' | 'FAIXA_10_50M_ESPACADA' | 'POMAR_HORTA_REGADIO';
  minCrownGapM: 0 | 4;
  minWallDistanceM: number;
  replacesInflammablePt: string;
  despacho675RulePt: string;
  ecologicalBenefitPt: string;
}

export interface HitlActiveLearningRecord {
  id: string;
  orthoTileId: string;
  parcelId: string;
  dico: string;
  explicitGdprOptIn: true;
  rawAiMaskSummary: {
    modelProfile: string;
    crownsCount: number;
    roofsCount: number;
    overallStatus: string;
  };
  hitlCorrectedGeoJson: {
    type: 'FeatureCollection';
    features: Array<{
      type: 'Feature';
      geometry: {
        type: 'Polygon' | 'Point';
        coordinates: unknown;
      };
      properties: Record<string, unknown>;
    }>;
  };
  submittedAtIso: string;
}

export interface ChipperPickupRequest {
  id: string;
  parcelId: string;
  parcelLabel: string;
  municipality: string;
  parish: string;
  dico: string;
  dicofre: string;
  ownerName: string;
  contactPhone: string;
  gatePinWgs84: LatLon;
  gatePinPtTm06: PtTm06Coord;
  estimatedSlashM3: number;
  biomassDestination: 'ESTILHA_COMPOSTAGEM_LOCAL' | 'CENTRAL_BIOMASSA_MUNICIPAL';
  notesPt: string;
  status: 'AGUARDA_VIZINHOS' | 'ROTA_ACIONADA_JUNTA';
  createdAtIso: string;
}

export interface ParishChipperRouteSummary {
  dicofre: string;
  parish: string;
  municipality: string;
  dico: string;
  thresholdNeighbors: number;
  activeRequestsCount: number;
  remainingToTrigger: number;
  routeTriggered: boolean;
  totalEstimatedSlashM3: number;
  avoidedOpenBurnsCount: number;
  statusBannerPt: string;
  protocolActive?: boolean;
  officialScheduleLabelPt?: string;
  gtfPortalConfirmedAtIso?: string;
  nonProtocolCtaLabelPt?: string;
  fireRiskRoadsideWarningPt?: string;
  requests: ChipperPickupRequest[];
}

export interface PublicGrantProgramMatch {
  code: 'AIGP' | 'OIGP' | 'CONDOMINIO_ALDEIA' | 'FUNDO_AMBIENTAL_SGIFR';
  titlePt: string;
  eligible: boolean;
  fundingRatePct: number;
  estimatedAnnualSupportEur: number;
  estimatedOneOffCapexEur: number;
  managingEntityPt: string;
  legalNoticeRefPt: string;
  applicationDeadlineIso: string;
  officialUrl: string;
  matchReasonPt: string;
}

export interface PublicGrantDetailedEligibility {
  parcelId: string;
  dico: string;
  dicofre: string;
  municipality: string;
  parish: string;
  anyEligible: boolean;
  inOfficialAigpPerimeter: boolean;
  aigpPerimeterCode?: string;
  inCondominioAldeia: boolean;
  totalEstimatedFirstYearSupportEur: number;
  headlineNoticePt: string;
  programs: PublicGrantProgramMatch[];
}

export interface InsurtechUnderwritingScoreResult {
  requestId: string;
  evaluatedAtIso: string;
  parcelRef: string;
  coordinatePtTm06: PtTm06Coord;
  policyholderConsentVerified: true;
  despacho675ComplianceScore0to100: number;
  structuralHazardLevel1to5: 1 | 2 | 3 | 4 | 5;
  homeHardeningScore0to100: number;
  underwritingGrade: 'A_PRIME' | 'B_STANDARD_PLUS' | 'C_CONDITIONAL' | 'D_AGGRAVATED';
  recommendedPremiumAdjustmentPct: number;
  validAnnualCertificatesCount: number;
  latestCertificate?: {
    shortCode: string;
    issuedAtIso: string;
    sha256Hash: string;
    ed25519Signed: boolean;
    rfc3161Timestamped: boolean;
    satelliteCorroborated: boolean;
  };
  actuarialRationalePt: string;
}

export type UsgsBurnSeverityClass =
  | 'UNBURNED_OR_REGROWTH'
  | 'LOW_SEVERITY'
  | 'MODERATE_LOW_SEVERITY'
  | 'MODERATE_HIGH_SEVERITY'
  | 'HIGH_SEVERITY';

export interface PostFireDnbrReport {
  parcelId: string;
  evaluatedAtIso: string;
  preFireDateIso: string;
  postFireDateIso: string;
  nbrPreFire: number;
  nbrPostFire: number;
  deltaNbr: number;
  usgsSeverityClass: UsgsBurnSeverityClass;
  severityLabelPt: string;
  estimatedAffectedAreaPct: number;
  estimatedAffectedAreaM2: number;
  intersectsIcnfBurntPerimeter: boolean;
  icnfBurntPerimeterId?: string;
  autumnAshErosionRisk: 'BAIXO' | 'MODERADO' | 'CRITICO_ESCORRENCIA_CINZAS';
  autumnErosionAdvisoryPt: string;
  emergencyStabilizationActionsPt: string[];
  insuranceClaimSummaryPt: string;
}

export type ForestryMachineryClass =
  | 'TRATOR_DESTROCADOR_FLORESTAL'
  | 'TRITURADOR_RASTOS_FLORESTAL'
  | 'SAPADORES_APEADOS_TALUDE';

export interface BiomassMachineryWorkBulletin3D {
  parcelId: string;
  mandatoryCleanAreaM2: number;
  mandatoryCleanAreaHa: number;
  meanLidarChmM: number;
  estimatedCanopyVolumeM3: number;
  estimatedGreenBiomassTons: number;
  estimatedDryBiomassTons: number;
  avgSlopePct: number;
  maxSlopePct: number;
  gateAndRoadWidthM: number;
  heavyTractorAccessible: boolean;
  recommendedMachineryClass: ForestryMachineryClass;
  recommendedMachineryLabelPt: string;
  accessibilityConstraintReasonPt: string;
  estimatedTeamHours: number;
  portalBaseReferenceMedianEurHa: number;
  calibratedFairMinEur: number;
  calibratedFairMaxEur: number;
  technicalBulletinSummaryPt: string;
}

export interface TopographicChimneyRothermelModel {
  parcelId: string;
  gridSizeMeters: 300;
  cellResolutionMeters: 30;
  dominantUpslopeBearingDeg: number;
  criticalFireEntryCardinalPt: string;
  criticalSummerWindBearingDeg: number;
  criticalSummerWindLabelPt: string;
  ravineChimneyDetected: boolean;
  slopeSpreadMultiplier: number; // 1.0x .. 6.0x (Rothermel phi_s + phi_w)
  estimatedFlameLengthM: number;
  criticalCorridorPolygonWgs84: LatLon[];
  ridgelineAxisWgs84: [LatLon, LatLon];
  steepRolloverCellsPct: number;
  tacticalClearingDirectivePt: string;
}

export interface SatelliteClearingCorroboration {
  corroborated: boolean;
  twoConsecutivePassesVerified?: boolean;
  liveCdseConfigured?: boolean;
  source?: 'COPERNICUS_LIVE_L2A' | 'OPEN_CATALOG_METADATA' | 'UNCONFIGURED_CONTINGENCY';
  preClearDateIso: string;
  postClearDateIso: string;
  secondConfirmPassDateIso?: string;
  ndviBefore: number;
  ndviAfter: number;
  deltaNdviDrop: number; // positive magnitude of drop, e.g. 0.24 when 0.62 -> 0.38
  bsiBefore: number;
  bsiAfter: number;
  deltaBsiRise: number;
  minValidPixelRatio?: number;
  sealLabelPt: string;
  promptNotificationPt: string;
  contingencyBannerPt?: string;
  copernicusCollectionLabel: string;
}

export interface DgtOrthoFlightMetadata {
  collectionId: 'DGT_ORTOS_25CM' | 'DGT_ORTOSAT_30CM';
  flightDateIso: string;
  flightMonthYearPt: string;
  gsdCm: 25 | 30;
  blockCode: string;
  sourceMode: 'LIVE_OGC_DGT' | 'REGIONAL_DGT_FLIGHT_INDEX';
  mapCornerWarningPt: string;
  bannerMessagePt?: string;
}

export interface EffisThermalHotspot {
  id: string;
  sensor: 'VIIRS_375M' | 'MODIS_1KM';
  lat: number;
  lon: number;
  frpMw: number;
  brightnessK: number;
  confidence: 'low' | 'nominal' | 'high';
  acquiredAtIso: string;
}

export interface EffisBurntPerimeter {
  effisFireId: string;
  municipality: string;
  areaHa: number;
  fireDateIso: string;
  polygonWgs84: LatLon[];
}

export interface EffisParcelThermalReport {
  parcelId: string;
  evaluatedAtIso: string;
  sourceMode: 'LIVE_EFFIS_WFS' | 'SYNTHESIZED_CONTINGENCY';
  hotspotsCount: number;
  burntPerimetersCount: number;
  minDistanceToParcelEdgeM: number | null;
  nearestFrontBearingCardinalPt: string | null;
  intersectsBurntPerimeter: boolean;
  alertLevel: 'NONE' | 'WATCH_15KM' | 'IMMINENT_5KM' | 'CRITICAL_1KM';
  advisoryPt: string;
  hotspots: EffisThermalHotspot[];
  burntPerimeters: EffisBurntPerimeter[];
}

export interface LegalStatutoryCitation {
  chunkId: string;
  diplomaPt: string;
  articleRefPt: string;
  paragraphRefPt?: string;
  officialDreUrl: string;
  similarityScore: number;
  verbatimExcerptPt: string;
}

export interface LegalRagGroundedAnswer {
  question: string;
  answerPt: string;
  providerUsed: 'GEMINI_4_HYDROGEN_RAG' | 'PRIVATE_OLLAMA_RAG' | 'DETERMINISTIC_STATUTORY_RAG';
  cacheHit: boolean;
  parcelContextInjected: {
    parcelId?: string;
    municipality?: string;
    landClass?: LandClass;
    outerBufferRadiusM?: number;
    hasProtectedOaks?: boolean;
    hasEredesLine?: boolean;
    avgSlopePct?: number;
  };
  citations: LegalStatutoryCitation[];
  legalDisclaimerPt: string;
  generatedAtIso: string;
}

export interface RegulatoryDeadlineConfig {
  calendarYear: number;
  statutoryDeadlineIso: string;
  statutoryDeadlineFormattedPt: string;
  dispatchLabelPt: string;
  officialDreUrl: string;
  isExceptionalExtension: boolean;
  sourceMode: 'POSTGIS_VERSIONED_TABLE' | 'DRE_RSS_MONITOR' | 'ENV_OR_DEFAULT_STATUTORY';
  dreRssLastCheckedIso?: string;
  dreRssMatchedDispatches?: Array<{
    title: string;
    link: string;
    pubDateIso: string;
  }>;
}



