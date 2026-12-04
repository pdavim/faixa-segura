# Security Specification — FaixaSegura 2026 (FS3-001 Canonical PostGIS + Scoped Firestore Anchor)

## 1. Data Invariants & Canonical Persistence Boundary

1. **Single Canonical Domain Store (PostgreSQL 16 + PostGIS `EPSG:3763`)**: All parcels (`faixasegura.user_parcels`), Ed25519/RFC-3161 certificates (`faixasegura.compliance_certificates`), marketplace quotes (`faixasegura.quote_leads`), Stripe escrow records (`faixasegura.escrow_payments`), ChipperDay pickups (`faixasegura.chipper_pickup_requests`), and SHA-256 audit chains (`faixasegura.gdpr_audit_log`) are stored exclusively in PostgreSQL/PostGIS via server-side parameterized transactions.
2. **Firestore Scope Restricted to Identity Anchor**: Firestore only permits `/users/{userId}` (`UserPublicProfile`, non-PII) and `/users/{userId}/private/{docId}` (`UserPrivateInfo`, strictly `docId == 'profile'`, owner-isolated PII).
3. **Global Default-Deny on Retired Subcollections**: Any direct client read or write to `/users/{userId}/parcels/{parcelId}`, `/users/{userId}/history/{entryId}`, or any undeclared collection is unconditionally rejected (`allow read, write: if false`).
4. **Master Gate & Atomic Registration**: `/users/{userId}/private/profile` cannot be read, created, or updated unless `/users/{userId}` exists (`exists(...) || existsAfter(...)`).
5. **Verified Identity & Immutability**: Every write requires `request.auth != null && request.auth.token.email_verified == true`. Immutable fields (`uid`, `createdAt`) cannot be altered on update, and `updatedAt` must equal `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Unauthenticated Create on `/users/user_1`** -> `PERMISSION_DENIED`
2. **Unverified Email Spoof (`email_verified: false`) on `/users/user_1`** -> `PERMISSION_DENIED`
3. **Cross-Tenant Identity Spoofing (`attacker_9` writing `/users/user_1`)** -> `PERMISSION_DENIED`
4. **Payload UID Mismatch (`incoming.uid = "user_2"` inside `/users/user_1`)** -> `PERMISSION_DENIED`
5. **Orphaned PII Write (`/users/orphan_user/private/profile` without `/users/orphan_user` anchor)** -> `PERMISSION_DENIED`
6. **Shadow / Ghost Field Injection (`isAdmin: true` on `/users/user_1`)** -> `PERMISSION_DENIED`
7. **PII Cross-User Read (`user_2` or even `admin` reading `/users/user_1/private/profile`)** -> `PERMISSION_DENIED`
8. **ID Poisoning (160-char invalid document ID with `$%`)** -> `PERMISSION_DENIED`
9. **Value Poisoning on Update (`displayName` of 250 chars > `maxLength: 100`)** -> `PERMISSION_DENIED`
10. **Client-Forged Timestamp (`createdAt != request.time`)** -> `PERMISSION_DENIED`
11. **Direct Client Bypass Write to Retired `/users/user_1/parcels/parcel-101`** -> `PERMISSION_DENIED`
12. **Direct Client Bypass Write/List on Retired `/users/user_1/history/hist_01`** -> `PERMISSION_DENIED`

## 3. Automated Test Runner

Verified via `npx --yes tsx --test src/lib/firestore.rules.test.ts` and `@firebase/eslint-plugin-security-rules`.
