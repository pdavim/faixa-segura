import type { Pool } from 'pg';
import type {
  ChipperPickupRequest,
  ComplianceCertificate,
  EscrowPaymentRecord,
  ForestryProvider,
  GdprAuditEvent,
  NeighborComplaintRecord,
  ParcelCollaborator,
  ParcelRecord,
  QuoteLead,
  RevokedCertificateHashRecord,
} from '../../../types/domain.ts';
import type { GroupBuyParticipantEntry } from '../../../lib/villageGroupBuyEngine.ts';
import { getConnectedPgPool } from '../pgPool.ts';
import { CertificatesMarketplaceRepository } from './certificatesRepository.ts';
import { CommunityChipperRepository } from './communityChipperRepository.ts';
import { EscrowBillingRepository } from './escrowBillingRepository.ts';
import { ParcelsPostgisRepository } from './parcelsRepository.ts';
import { SecurityAuditRepository } from './securityAuditRepository.ts';

export interface CanonicalPostgisRepositories {
  parcels: ParcelsPostgisRepository;
  certificates: CertificatesMarketplaceRepository;
  escrow: EscrowBillingRepository;
  community: CommunityChipperRepository;
  security: SecurityAuditRepository;
  hydrateAllFromPostgis(): Promise<void>;
}

export function createCanonicalPostgisRepositories(deps: {
  parcelsStore: ParcelRecord[];
  collaboratorsStore: ParcelCollaborator[];
  certificatesStore: ComplianceCertificate[];
  neighborComplaintsStore: NeighborComplaintRecord[];
  providersStore: ForestryProvider[];
  quotesStore: QuoteLead[];
  revokedCertificateHashesStore: RevokedCertificateHashRecord[];
  escrowPaymentsStore: EscrowPaymentRecord[];
  chipperPickupStore: ChipperPickupRequest[];
  groupBuyLeadsStore: GroupBuyParticipantEntry[];
  auditLogStore: GdprAuditEvent[];
  poolGetter?: () => Pool | null;
}): CanonicalPostgisRepositories {
  const poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());

  const parcels = new ParcelsPostgisRepository({
    parcelsStore: deps.parcelsStore,
    collaboratorsStore: deps.collaboratorsStore,
    poolGetter,
  });
  const certificates = new CertificatesMarketplaceRepository({
    certificatesStore: deps.certificatesStore,
    neighborComplaintsStore: deps.neighborComplaintsStore,
    providersStore: deps.providersStore,
    quotesStore: deps.quotesStore,
    revokedCertificateHashesStore: deps.revokedCertificateHashesStore,
    poolGetter,
  });
  const escrow = new EscrowBillingRepository({
    escrowPaymentsStore: deps.escrowPaymentsStore,
    poolGetter,
  });
  const community = new CommunityChipperRepository({
    chipperPickupStore: deps.chipperPickupStore,
    groupBuyLeadsStore: deps.groupBuyLeadsStore,
    poolGetter,
  });
  const security = new SecurityAuditRepository({
    auditLogStore: deps.auditLogStore,
    poolGetter,
  });

  return {
    parcels,
    certificates,
    escrow,
    community,
    security,
    async hydrateAllFromPostgis() {
      await parcels.hydrateFromPostgis();
      await certificates.hydrateFromPostgis();
    },
  };
}

export {
  ParcelsPostgisRepository,
  CertificatesMarketplaceRepository,
  EscrowBillingRepository,
  CommunityChipperRepository,
  SecurityAuditRepository,
};
