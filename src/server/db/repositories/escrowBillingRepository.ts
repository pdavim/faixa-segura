import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { EscrowPaymentRecord } from '../../../types/domain.ts';
import { getConnectedPgPool, withPgTransaction } from '../pgPool.ts';

export class EscrowBillingRepository {
  private readonly escrowRef: EscrowPaymentRecord[];
  private readonly processedWebhookEventIds = new Map<
    string,
    { eventType: string; payloadSha256: string; processedAtIso: string }
  >();
  private readonly poolGetter: () => Pool | null;

  constructor(deps: {
    escrowPaymentsStore: EscrowPaymentRecord[];
    poolGetter?: () => Pool | null;
  }) {
    this.escrowRef = deps.escrowPaymentsStore;
    this.poolGetter = deps.poolGetter ?? (() => getConnectedPgPool());
  }

  async upsertEscrowChargeTransactional(record: EscrowPaymentRecord): Promise<EscrowPaymentRecord> {
    const idx = this.escrowRef.findIndex((e) => e.escrowId === record.escrowId);
    if (idx !== -1) {
      this.escrowRef[idx] = record;
    } else {
      this.escrowRef.unshift(record);
    }

    const pool = this.poolGetter();
    if (pool) {
      await withPgTransaction(async (client) => {
        await client.query(
          `INSERT INTO faixasegura.stripe_escrow_charges (
             escrow_id, id, purpose, parcel_id, quote_id, actor_uid,
             amount_eur, platform_fee_eur, amount_cents, platform_fee_cents,
             currency, payment_methods, checkout_session_id, stripe_checkout_session_id,
             payment_intent_id, stripe_payment_intent_id,
             transfer_group, stripe_transfer_group, connected_account_id, stripe_connected_account_id,
             status, released_certificate_short_code, created_at, updated_at
           ) VALUES (
             $1, $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             'EUR', $10::text[], $11, $11,
             $12, $12,
             $13, $13, $14, $14,
             $15, $16, $17::timestamptz, NOW()
           )
           ON CONFLICT (escrow_id) DO UPDATE SET
             checkout_session_id = COALESCE(EXCLUDED.checkout_session_id, faixasegura.stripe_escrow_charges.checkout_session_id),
             stripe_checkout_session_id = COALESCE(EXCLUDED.stripe_checkout_session_id, faixasegura.stripe_escrow_charges.stripe_checkout_session_id),
             payment_intent_id = COALESCE(EXCLUDED.payment_intent_id, faixasegura.stripe_escrow_charges.payment_intent_id),
             stripe_payment_intent_id = COALESCE(EXCLUDED.stripe_payment_intent_id, faixasegura.stripe_escrow_charges.stripe_payment_intent_id),
             status = EXCLUDED.status,
             released_certificate_short_code = COALESCE(EXCLUDED.released_certificate_short_code, faixasegura.stripe_escrow_charges.released_certificate_short_code),
             updated_at = NOW()`,
          [
            record.escrowId,
            record.purpose,
            record.parcelId ?? null,
            record.quoteId ?? null,
            record.actorUid,
            record.amountEur,
            record.platformFeeEur,
            Math.round(record.amountEur * 100),
            Math.round(record.platformFeeEur * 100),
            record.paymentMethods,
            record.checkoutSessionId ?? null,
            record.paymentIntentId ?? null,
            record.transferGroup,
            record.connectedAccountId ?? null,
            record.status,
            record.releasedCertificateShortCode ?? null,
            record.createdAtIso,
          ]
        );
      }, pool).catch(() => {});
    }

    return record;
  }

  /**
   * Idempotently claims a Stripe webhook `event.id` (`FS3-004`).
   * Returns `{ claimed: false }` if this exact `event.id` was already processed,
   * preventing replay or duplicate escrow fund state transitions.
   */
  async claimStripeWebhookEventIdempotent(params: {
    eventId: string;
    eventType: string;
    rawPayload: Buffer | string;
    livemode?: boolean;
    escrowId?: string;
  }): Promise<{ claimed: boolean; payloadSha256: string }> {
    const cleanId = params.eventId.trim();
    const payloadSha256 = crypto
      .createHash('sha256')
      .update(params.rawPayload)
      .digest('hex');

    if (this.processedWebhookEventIds.has(cleanId)) {
      return { claimed: false, payloadSha256 };
    }

    const pool = this.poolGetter();
    if (pool) {
      const inserted = await withPgTransaction(async (client) => {
        const res = await client.query<{ event_id: string }>(
          `INSERT INTO faixasegura.stripe_webhook_events (
             event_id, event_type, payload_sha256, livemode, escrow_id
           ) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
          [cleanId, params.eventType, payloadSha256, Boolean(params.livemode), params.escrowId ?? null]
        );
        return (res.rowCount ?? 0) > 0;
      }, pool);

      if (!inserted) {
        return { claimed: false, payloadSha256 };
      }
    }

    this.processedWebhookEventIds.set(cleanId, {
      eventType: params.eventType,
      payloadSha256,
      processedAtIso: new Date().toISOString(),
    });
    return { claimed: true, payloadSha256 };
  }
}
