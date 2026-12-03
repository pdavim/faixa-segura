# Security Summary

**Reviewed Files**: 56
**Issues Resolved**: 8

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Sign-In Checks on Backend Mutations | `server.ts` | 1528 | State-mutating API endpoints (`/api/parcels`, `/api/certificates`, `/api/quotes`, `/api/providers`, `/api/neighbor-complaints`) accepted unauthenticated requests. | High | Fixed | Added Firebase ID token Bearer verification (`requireAuth` / `attachAuthContext`), strict schema validation, and per-route rate limiting in `src/server/middlewares/security.ts`. |
| Unrestricted Outbound Service URLs | `server.ts` | 1120 | Push subscription and external inference endpoints could be pointed at loopback, private network, or cloud metadata addresses. | High | Fixed | Added `src/lib/urlSafety.ts` (`validateSafeExternalUrl`) blocking loopback, private IPv4/IPv6 ranges, single-integer IPs, and metadata hosts while enforcing domain allowlists for Web Push. |
| Forged Compliance Seals | `src/lib/pirRules.ts` | 566 | Compliance certificates relied solely on a public SHA-256 hash that anyone knowing the field order could recompute. | High | Fixed | Added asymmetric Ed25519 private-key signing and RFC 3161 trusted timestamp seals on the server (`src/server/services/cryptoSigningService.ts`) with WebCrypto public-key verification in the browser (`src/lib/qrVerification.ts`). |
| Unauthenticated Municipal GTF Geometry Downloads | `server.ts` | 2090 | Municipal GTF GeoJSON/KML export routes exposed private complaint coordinates by sequential request code alone. | High | Fixed | Required either an authenticated owner session or a constant-time verified HMAC signature token (`verifyGtfGeometryToken`) on `/api/gtf/complaint/:reqCode.geojson`, `.kml`, and `/api/v1/gtf/:shortCode/geometry`. |
| Firestore Admin & Co-Heir Access Rules | `firestore.rules` | 31 | Admin recovery and read-only family parcel sharing needed verified email checks and bounded list guards without exposing private PII. | High | Fixed | Hardened `firestore.rules` and `firebase-blueprint.json` with `email_verified == true` checks, bounded `<= 10` viewer arrays, and strict `/users/{userId}/private/profile` owner-only isolation, verified via ESLint and deployed. |
| Browser-Only Photo Audit Bypass | `src/components/CertifyQuotesView.tsx` | 238 | Field photo vegetation checks ran only in the client browser and could be bypassed via crafted API payloads. | Medium | Fixed | Added server-side image EXIF/GPS boundary check and vegetation-cover verification via `sharp` and Gemini multimodal analysis (`POST /api/v1/ai/photo-audit`). |
| Container & Network Privilege Boundaries | `Dockerfile` / `docker-compose.yml` | 1 | Container image ran as `root` by default and database/cache services shared a single flat Docker bridge network. | Medium | Fixed | Switched runtime container to non-root `USER node` and isolated PostgreSQL, Redis, and inference containers inside an `internal: true` backend network. |
| Exposed Infrastructure Diagnostics | `server.ts` | 785 | Public `/api/health` returned internal database, cache, and runtime topology details. | Low | Fixed | Split public `/api/health` (minimal readiness + public Ed25519 verification key) from admin-only `/api/health/admin`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `src/server/services/geminiAndOllamaService.ts` | Gemini (`GEMINI_API_KEY`), Copernicus, Pl@ntNet (`PLANTNET_API_KEY`), InsurTech (`INSURTECH_B2B_API_KEYS`), VAPID, and Ed25519 signing keys are loaded exclusively from server `process.env` with safe runtime fallbacks and never bundled into client code. |
| Request Validation & Rate Limiting | `src/server/middlewares/security.ts` | Every mutating route validates payload structure and coordinate bounds with `zod`, sets strict security headers, and enforces `express-rate-limit` quotas. |
| Cryptographic Non-Repudiation & Wallet Passes | `src/server/services/cryptoSigningService.ts` | Compliance certificates combine SHA-256 digests, Ed25519 asymmetric signatures (`/.well-known/faixasegura-jwks.json`), binary RFC 3161 `.tsr` timestamp tokens (`openssl ts -verify`), and signed `.pkpass` archives verifiable offline or via QR code. |
| Firestore Zero-Trust Rules | `firestore.rules` | Default-deny catch-all, verified-email requirement, immutable identity/timestamp checks, strict `hasOnly` schema blueprints, and owner-only PII subcollection isolation. |
| Provider Tax, Licensing & Portal BASE Integrity | `src/server/services/providerVerificationService.ts` | Validates Portuguese NIF check digits (Autoridade Tributária Modulo-11), forestry CAE codes (`02400`/`02100`/`02200`/`81300`), ICNF operator codes, RC insurance policies, and public forestry contracts on Portal BASE (`CPV 77200000-2` / `77312000-0`). |
| Stripe Connect Escrow & Webhook Verification | `src/server/services/stripeConnectEscrowService.ts` | Verifies `Stripe-Signature` HMAC-SHA256 over raw request bytes with `crypto.timingSafeEqual` and `<= 300s` replay protection; blocks contractor fund transfers (`HTTP 409`) until a valid Ed25519-signed `ComplianceCertificate` exists for the parcel. |
| Family Estate RBAC & GDPR Rights (Art. 17 & 20) | `src/server/services/gdprComplianceService.ts` | Signs co-heir invitations with HMAC-SHA256, restricts expense approval to `HEAD_OF_ESTATE` / `CO_HEIR`, maintains a SHA-256 hash-chained append-only audit log, exports full `.ZIP` portability archives (`/api/v1/account/gdpr-export.zip`), and redacts erased accounts while retaining only anonymized `REDACTED_GDPR_ART17` certificate hashes (`HTTP 410`). |
| B2B InsurTech & Anonymized HITL Active Learning | `src/server/routes/insurtechApiRouter.ts`, `src/server/routes/sprint6CommunityRouter.ts` | Verifies `X-B2B-Api-Key` in constant time (`verifyB2bInsurtechApiKeyValue`) and requires `policyholderConsent=true` before disclosing underwriting scores; HITL polygon corrections (`cv_hitl_feedback`) require explicit GDPR opt-in and strip owner identity, parcel IDs, and exact WGS84 coordinates (retaining only anonymized 64×64 m patches). |

## PoC Verification

### Blocked Internal Network Probe on Outbound Push & AI Routes

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unrestricted Outbound URL Target |
| Impact | High |
| Affected File | `src/lib/urlSafety.ts:105` |
| Test Scenario | `POST /api/push/subscribe` with `endpoint: "https://169.254.169.254/latest/meta-data/"` and `endpoint: "http://127.0.0.1:11434/api/generate"` |

#### How It Was Fixed
Added `validateSafeExternalUrl` to parse every outbound URL, enforce HTTPS, reject embedded credentials, block loopback, private network, link-local, hexadecimal/integer IP, and cloud metadata addresses, and require official push service host suffixes (`fcm.googleapis.com`, `push.services.mozilla.com`, `web.push.apple.com`, `notify.windows.com`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted `endpoint` arrives at `POST /api/push/subscribe` in `server.ts` | Payload parsed by Zod schema |
| 2 | Handler calls `validateSafeExternalUrl(endpoint, { allowedHostSuffixes: ALLOWED_WEBPUSH_HOST_SUFFIXES })` at `src/lib/urlSafety.ts:105` | `isPrivateOrReservedIpOrHost("169.254.169.254")` returns `true` and rejects the URL |
| 3 | Final result | **Handled Safely** (HTTP 400 returned; zero outbound network requests sent) |

#### Conclusion
**Fix Verified** - Outbound server requests cannot target internal services, private networks, or cloud metadata endpoints.

### Tampered Certificate Payload Rejected by Ed25519 Public-Key Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Forged Compliance Certificate Data |
| Impact | High |
| Affected File | `src/lib/qrVerification.ts:1086` |
| Test Scenario | Modifying `cleanedAreaM2` from `2843.70` to `9999.00` in a certificate payload while keeping the issued signature |

#### How It Was Fixed
Certificates are signed on the server with an asymmetric Ed25519 private key (`signCanonicalPayloadEd25519`), while public QR verification imports the server's SPKI public key via WebCrypto `crypto.subtle.verify` over the canonical payload.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Modified certificate payload reaches `verifyCertificateEd25519Signature` in `src/lib/qrVerification.ts:1086` | Canonical UTF-8 bytes encoded |
| 2 | `crypto.subtle.verify({ name: 'Ed25519' }, publicKey, sigBytes, dataBytes)` runs at `src/lib/qrVerification.ts:1125` | Cryptographic verification returns `false` |
| 3 | Final result | **Handled Safely** (`signatureValid: false` with tamper warning displayed) |

#### Conclusion
**Fix Verified** - Any modification to an issued certificate invalidates its Ed25519 signature without exposing signing keys to clients.

### Unauthorized Municipal GTF Geometry Scraping Blocked

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Access Check on Geospatial Complaint Exports |
| Impact | High |
| Affected File | `src/server/services/cryptoSigningService.ts:238` |
| Test Scenario | Unauthenticated `GET /api/gtf/complaint/GTF-2026-8812.geojson?sig=00000000000000000000000000000000` |

#### How It Was Fixed
Protected `/api/gtf/complaint/:reqCode.geojson` and `.kml` so unauthenticated municipal readers must present a valid HMAC-SHA256 `?sig=` token generated at complaint issuance and verified with `crypto.timingSafeEqual`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated request arrives at `/api/gtf/complaint/:reqCode.geojson` in `server.ts` | No Bearer session present; falls back to `?sig=` check |
| 2 | Calls `verifyGtfGeometryToken(reqCode, req.query.sig)` at `src/server/services/cryptoSigningService.ts:238` | Constant-time HMAC comparison returns `false` |
| 3 | Final result | **Handled Safely** (HTTP 403 returned; parcel coordinates are not disclosed) |

#### Conclusion
**Fix Verified** - Only the authenticated complainant or a municipal officer scanning the signed QR link on the formal PDF can download complaint geometries.
