import type {
  AtCertifiedInvoiceRecord,
  EscrowPaymentRecord,
  ParcelDocumentRecord,
} from '../../types/domain.ts';
import { safeOutboundFetch, validateSafeExternalUrl } from '../../lib/urlSafety.ts';

/**
 * Portuguese Autoridade Tributária (AT) Certified Invoicing Integration (FS3-034)
 * - Tax discipline:
 *   * Forestry fuel-management clearing services (`ESCROW_CLEANING`): 6% VAT
 *     per Verba 4.1 / 5.4 da Lista I anexa ao Código do IVA (CIVA).
 *   * Platform technological intermediation / SaaS subscriptions: 23% standard VAT.
 * - Certified software connectors: Moloni, Vendus, InvoiceXpress (via server-side `process.env`).
 * - Strict anti-fabrication rule: NEVER invents simulated `ATCUD` codes when `AT_INVOICING_API_KEY`
 *   is absent; returns `PENDING_AT_CREDENTIALS` honestly.
 */

export const FORESTRY_CIVA_LEGAL_REF_PT =
  'Verba 4.1 / 5.4 da Lista I anexa ao CIVA — Prestações de serviços silvícolas e limpeza preventiva de matos (IVA 6%)';

export interface CivaTaxBreakdown {
  forestryServiceNetEur: number;
  forestryVatRatePct: 6;
  forestryVatAmountEur: number;
  forestryGrossEur: number;
  platformFeeNetEur: number;
  platformVatRatePct: 23;
  platformVatAmountEur: number;
  platformGrossEur: number;
  totalGrossEur: number;
  forestryVatLegalRefPt: string;
}

export function computePortugueseForestryCivaBreakdown(params: {
  purpose: EscrowPaymentRecord['purpose'];
  totalGrossEur: number;
  platformFeeGrossEur: number;
}): CivaTaxBreakdown {
  const safeGross = Math.max(0, Number(params.totalGrossEur.toFixed(2)));
  if (params.purpose !== 'ESCROW_CLEANING') {
    const net23 = Number((safeGross / 1.23).toFixed(2));
    const vat23 = Number((safeGross - net23).toFixed(2));
    return {
      forestryServiceNetEur: 0,
      forestryVatRatePct: 6,
      forestryVatAmountEur: 0,
      forestryGrossEur: 0,
      platformFeeNetEur: net23,
      platformVatRatePct: 23,
      platformVatAmountEur: vat23,
      platformGrossEur: safeGross,
      totalGrossEur: safeGross,
      forestryVatLegalRefPt: FORESTRY_CIVA_LEGAL_REF_PT,
    };
  }

  const feeGross = Math.max(0, Math.min(safeGross, Number(params.platformFeeGrossEur.toFixed(2))));
  const forestryGross = Number((safeGross - feeGross).toFixed(2));
  const forestryNet = Number((forestryGross / 1.06).toFixed(2));
  const forestryVat = Number((forestryGross - forestryNet).toFixed(2));
  const feeNet = Number((feeGross / 1.23).toFixed(2));
  const feeVat = Number((feeGross - feeNet).toFixed(2));

  return {
    forestryServiceNetEur: forestryNet,
    forestryVatRatePct: 6,
    forestryVatAmountEur: forestryVat,
    forestryGrossEur: forestryGross,
    platformFeeNetEur: feeNet,
    platformVatRatePct: 23,
    platformVatAmountEur: feeVat,
    platformGrossEur: feeGross,
    totalGrossEur: safeGross,
    forestryVatLegalRefPt: FORESTRY_CIVA_LEGAL_REF_PT,
  };
}

export interface ParsedAtQrPortaria195 {
  valid: boolean;
  issuerNif?: string;
  customerNif?: string;
  invoiceDateIso?: string;
  documentIdentifier?: string;
  atcudCode?: string;
  taxSpace?: string;
  totalGrossEur?: number;
  certificateSoftwareNumber?: string;
  errorPt?: string;
}

/**
 * Parses and validates an official Portuguese AT Invoice QR Code string
 * structured per Portaria n.º 195/2020 (`A:NIF*B:NIF*...*G:FT SEQ/1*H:ATCUD-SEQ*...*O:123.45*Q:...*R:CERT`).
 */
export function parseAndVerifyAtQrCodePortaria195(qrRaw: string): ParsedAtQrPortaria195 {
  const trimmed = (qrRaw || '').trim();
  if (trimmed.length < 24 || !trimmed.includes('*')) {
    return {
      valid: false,
      errorPt: 'Código QR fiscal AT inválido (formato Portaria n.º 195/2020 esperado com separadores *).',
    };
  }

  const fields = new Map<string, string>();
  for (const part of trimmed.split('*')) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = part.slice(0, colonIdx).trim().toUpperCase();
    const val = part.slice(colonIdx + 1).trim();
    fields.set(key, val);
  }

  const issuerNif = fields.get('A') || '';
  const customerNif = fields.get('B') || '999999990';
  const rawDate = fields.get('F') || '';
  const docId = fields.get('G') || '';
  const atcud = fields.get('H') || '';
  const grossStr = fields.get('O') || '';
  const certNumber = fields.get('R') || '';

  if (!/^\d{9}$/.test(issuerNif)) {
    return { valid: false, errorPt: 'Campo A (NIF emitente) inválido no QR AT.' };
  }
  if (!atcud || atcud === '0' || !/^[A-Z0-9]{4,}-\d+$/i.test(atcud)) {
    return {
      valid: false,
      errorPt: 'Campo H (ATCUD série validada pela AT) ausente ou inválido no QR fiscal.',
    };
  }
  if (!docId || !grossStr || !Number.isFinite(Number(grossStr))) {
    return {
      valid: false,
      errorPt: 'Campos obrigatórios G (documento) ou O (total com impostos) inválidos no QR AT.',
    };
  }

  const invoiceDateIso =
    /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : rawDate;

  return {
    valid: true,
    issuerNif,
    customerNif,
    invoiceDateIso,
    documentIdentifier: docId,
    atcudCode: atcud.toUpperCase(),
    taxSpace: fields.get('I1') || 'PT',
    totalGrossEur: Number(Number(grossStr).toFixed(2)),
    certificateSoftwareNumber: certNumber || undefined,
  };
}

function resolveConfiguredAtProvider(
  env: NodeJS.ProcessEnv = process.env
): 'MOLONI' | 'VENDUS' | 'INVOICEXPRESS' | null {
  const raw = (env.AT_INVOICING_PROVIDER || '').trim().toUpperCase();
  if (raw === 'MOLONI' || raw === 'VENDUS' || raw === 'INVOICEXPRESS') {
    return raw;
  }
  return null;
}

/**
 * Issues a Portuguese AT-certified invoice via Moloni / Vendus / InvoiceXpress upon confirmed
 * Stripe payment (`payment_intent.succeeded` / `checkout.session.completed`), or returns an honest
 * `PENDING_AT_CREDENTIALS` record when `AT_INVOICING_API_KEY` is not set.
 */
export async function issueAtCertifiedInvoiceForEscrow(params: {
  escrow: EscrowPaymentRecord;
  customerNif?: string;
  customerName?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<AtCertifiedInvoiceRecord> {
  const env = params.env ?? process.env;
  const nowIso = new Date().toISOString();
  const breakdown = computePortugueseForestryCivaBreakdown({
    purpose: params.escrow.purpose,
    totalGrossEur: params.escrow.amountEur,
    platformFeeGrossEur: params.escrow.platformFeeEur,
  });

  const provider = resolveConfiguredAtProvider(env);
  const apiKey = (env.AT_INVOICING_API_KEY || '').trim();
  const baseUrlRaw = (env.AT_INVOICING_BASE_URL || '').trim();
  const invoiceId = `at-inv-${params.escrow.escrowId}`;

  if (!provider || !apiKey) {
    return {
      invoiceId,
      escrowId: params.escrow.escrowId,
      parcelId: params.escrow.parcelId,
      invoicingProvider: 'PENDING_AT_CREDENTIALS',
      forestryServiceNetEur: breakdown.forestryServiceNetEur,
      forestryVatRatePct: 6,
      forestryVatLegalRefPt: breakdown.forestryVatLegalRefPt,
      platformFeeNetEur: breakdown.platformFeeNetEur,
      platformVatRatePct: 23,
      totalGrossEur: breakdown.totalGrossEur,
      status: 'PENDING_AT_CREDENTIALS',
      noticePt:
        'Emissão automática de fatura certificada AT (ATCUD) pendente de AT_INVOICING_PROVIDER + AT_INVOICING_API_KEY (Moloni / Vendus / InvoiceXpress). Nenhum código ATCUD simulado foi gerado.',
      issuedAtIso: nowIso,
    };
  }

  const defaultProviderEndpoint =
    provider === 'VENDUS'
      ? 'https://www.vendus.pt/ws/v1.1/documents/'
      : provider === 'MOLONI'
        ? 'https://api.moloni.pt/v1/invoiceReceipts/insert/'
        : 'https://faixasegura.app.invoicexpress.com/invoice_receipts.json';

  const targetEndpoint = baseUrlRaw || defaultProviderEndpoint;
  const urlCheck = validateSafeExternalUrl(targetEndpoint, { allowHttp: false });
  if (!urlCheck.valid) {
    return {
      invoiceId,
      escrowId: params.escrow.escrowId,
      parcelId: params.escrow.parcelId,
      invoicingProvider: provider,
      forestryServiceNetEur: breakdown.forestryServiceNetEur,
      forestryVatRatePct: 6,
      forestryVatLegalRefPt: breakdown.forestryVatLegalRefPt,
      platformFeeNetEur: breakdown.platformFeeNetEur,
      platformVatRatePct: 23,
      totalGrossEur: breakdown.totalGrossEur,
      status: 'PENDING_AT_CREDENTIALS',
      noticePt: 'URL da API de faturação certificada rejeitado pela validação de segurança HTTPS.',
      issuedAtIso: nowIso,
    };
  }

  const payload = {
    type: 'FR',
    external_reference: params.escrow.escrowId,
    client: {
      fiscal_id: params.customerNif?.replace(/\D/g, '').slice(0, 9) || '999999990',
      name: params.customerName || 'Proprietário Florestal SGIFR',
      country: 'PT',
    },
    items: [
      ...(breakdown.forestryServiceNetEur > 0
        ? [
            {
              title: 'Serviços Silvícolas de Gestão de Combustível (Faixa SGIFR)',
              qty: 1,
              gross_price: breakdown.forestryGrossEur,
              tax_rate: 6,
              tax_exemption_law: FORESTRY_CIVA_LEGAL_REF_PT,
            },
          ]
        : []),
      ...(breakdown.platformFeeNetEur > 0
        ? [
            {
              title: 'Taxa de Intermediação Tecnológica e Verificação Forense FaixaSegura',
              qty: 1,
              gross_price: breakdown.platformGrossEur,
              tax_rate: 23,
            },
          ]
        : []),
    ],
  };

  try {
    const resp = params.fetchFn
      ? await params.fetchFn(urlCheck.normalizedUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
        })
      : await safeOutboundFetch(urlCheck.normalizedUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          timeoutMs: 5000,
        });

    if (resp.ok) {
      const json = (await resp.json()) as {
        number?: string;
        document_number?: string;
        atcud?: string;
        qrcode?: string;
        qr_code?: string;
      };
      const docNumber = json.number || json.document_number;
      const atcudCode = json.atcud;
      const qr = json.qrcode || json.qr_code;

      if (atcudCode && docNumber) {
        return {
          invoiceId,
          escrowId: params.escrow.escrowId,
          parcelId: params.escrow.parcelId,
          invoicingProvider: provider,
          invoiceNumber: docNumber,
          atcudCode,
          atQrPayload: qr,
          forestryServiceNetEur: breakdown.forestryServiceNetEur,
          forestryVatRatePct: 6,
          forestryVatLegalRefPt: breakdown.forestryVatLegalRefPt,
          platformFeeNetEur: breakdown.platformFeeNetEur,
          platformVatRatePct: 23,
          totalGrossEur: breakdown.totalGrossEur,
          status: 'ISSUED_AT_CERTIFIED',
          noticePt: `Fatura-Recibo certificada AT (${docNumber} · ATCUD ${atcudCode}) emitida com IVA 6% (Verba 4.1/5.4 Lista I CIVA) e anexada ao dossiê.`,
          issuedAtIso: nowIso,
        };
      }
    }
  } catch {
    // Fall through to honest pending state if upstream invoicing API fails
  }

  return {
    invoiceId,
    escrowId: params.escrow.escrowId,
    parcelId: params.escrow.parcelId,
    invoicingProvider: provider,
    forestryServiceNetEur: breakdown.forestryServiceNetEur,
    forestryVatRatePct: 6,
    forestryVatLegalRefPt: breakdown.forestryVatLegalRefPt,
    platformFeeNetEur: breakdown.platformFeeNetEur,
    platformVatRatePct: 23,
    totalGrossEur: breakdown.totalGrossEur,
    status: 'PENDING_AT_CREDENTIALS',
    noticePt: `Comunicação com ${provider} não devolveu ATCUD válido; a emissão permanece em fila para reconciliação fiscal.`,
    issuedAtIso: nowIso,
  };
}

export function buildParcelDossierDocumentFromAtInvoice(
  invoice: AtCertifiedInvoiceRecord
): ParcelDocumentRecord | null {
  if (!invoice.parcelId || !invoice.atcudCode) return null;
  const summaryJson = JSON.stringify(invoice, null, 2);
  return {
    id: `doc-${invoice.invoiceId}`,
    parcelId: invoice.parcelId,
    fileName: `Fatura_AT_${(invoice.invoiceNumber || invoice.invoiceId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`,
    category: 'FATURA_LIMPEZA',
    mimeType: 'application/json',
    sizeBytes: Buffer.byteLength(summaryJson, 'utf8'),
    notes: `ATCUD ${invoice.atcudCode} · ${invoice.forestryVatLegalRefPt}`,
    uploadedAtIso: invoice.issuedAtIso,
  };
}
