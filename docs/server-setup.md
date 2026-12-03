# Linux Server Setup — Enabling Memory Overcommit for Redis

This guide explains how to resolve the Redis startup warning observed in Linux / Docker / Dokploy deployment logs by enabling kernel memory overcommit (`vm.overcommit_memory = 1`) on the host machine.

---

## 1. Symptoms in Deployment Logs

When starting the `faixasegura-redis` container on a Linux VPS or Dokploy host where memory overcommit is set to the default heuristic mode (`0`), Redis logs the following warning on startup:

```text
# WARNING Memory overcommit must be enabled! Without it, a background save or replication may fail under low memory condition. Being disabled, it can also cause failures without low memory condition, see https://github.com/jemalloc/jemalloc/issues/1328. To fix this issue add 'vm.overcommit_memory = 1' to /etc/sysctl.conf and then reboot or run the command 'sysctl vm.overcommit_memory=1' for this to take effect.
```

### Why This Happens

1. **Copy-on-Write (`fork`) & `jemalloc` Allocations**: Redis relies on POSIX `fork()` for background persistence/replication and uses the `jemalloc` allocator. When `vm.overcommit_memory` is `0`, the Linux kernel may reject virtual memory allocations or `madvise`/`mmap` operations even when plenty of physical RAM is free (see `jemalloc` issue `#1328`).
2. **Host Kernel Scope (Docker Limitation)**: `vm.overcommit_memory` is a **non-namespaced Linux kernel parameter**. Unprivileged Docker containers cannot override `vm.*` sysctls inside `docker-compose.yml` (`sysctl` writes to `/proc/sys/vm/overcommit_memory` inside a container fail with `Read-only file system` or `invalid argument`). Therefore, this setting **must be applied on the Linux host OS** via SSH.

---

## 2. Step-by-Step Fix on the Linux Host

Connect to your Linux server (Ubuntu, Debian, RHEL, Rocky, AlmaLinux, etc.) via SSH with `sudo` or `root` privileges and follow these steps.

### Step 1: Check the Current Kernel Setting

```bash
sysctl vm.overcommit_memory
```

If the output is `vm.overcommit_memory = 0`, memory overcommit is not yet enabled.

### Step 2: Persist `vm.overcommit_memory = 1` in `/etc/sysctl.conf`

Add `vm.overcommit_memory = 1` to `/etc/sysctl.conf` so the setting survives server reboots. The command below updates an existing entry if present, or appends it safely if missing:

```bash
if grep -qE '^\s*vm\.overcommit_memory\s*=' /etc/sysctl.conf 2>/dev/null; then
  sudo sed -i 's/^\s*vm\.overcommit_memory\s*=.*/vm.overcommit_memory = 1/' /etc/sysctl.conf
else
  echo 'vm.overcommit_memory = 1' | sudo tee -a /etc/sysctl.conf
fi
```

> **Note for newer systemd distributions (Ubuntu 24.04+ / Debian 13+)**: Some minimal cloud images ignore `/etc/sysctl.conf` unless `/etc/sysctl.d/99-sysctl.conf` symlinks to it. To guarantee persistence across all systemd versions, you can also mirror the setting in `/etc/sysctl.d/`:
>
> ```bash
> echo 'vm.overcommit_memory = 1' | sudo tee /etc/sysctl.d/99-redis-overcommit.conf
> ```

### Step 3: Apply the Setting Immediately (No Reboot Required)

Reload `/etc/sysctl.conf` and apply the runtime kernel parameter immediately:

```bash
sudo sysctl -p /etc/sysctl.conf
sudo sysctl vm.overcommit_memory=1
```

*(If you also created `/etc/sysctl.d/99-redis-overcommit.conf`, you can run `sudo sysctl --system` to reload all sysctl configuration files.)*

### Step 4: Verify the Active Value

Confirm that the kernel now reports `1`:

```bash
sysctl vm.overcommit_memory
# Expected output:
# vm.overcommit_memory = 1

cat /proc/sys/vm/overcommit_memory
# Expected output:
# 1
```

### Step 5: Restart Redis and Verify Clean Logs

Restart the Redis service (either from your Dokploy compose directory or local Docker Compose project) so Redis re-checks the kernel setting at startup:

```bash
docker compose restart faixasegura-redis
docker compose logs --tail=30 faixasegura-redis
```

The `# WARNING Memory overcommit must be enabled!` message will no longer appear in the container logs.

---

## 3. Built-In Container Mitigations in FaixaSegura

Even before you apply the host-level `sysctl` change above, `docker-compose.yml` configures `faixasegura-redis` defensively as a bounded in-memory LRU cache:

```yaml
command: redis-server --save "" --appendonly no --maxmemory 128mb --maxmemory-policy allkeys-lru --stop-writes-on-bgsave-error no --loglevel warning
```

- `--save ""` and `--appendonly no`: Disables RDB and AOF background `fork()` disk snapshots since Redis is used strictly as a TTL cache.
- `--maxmemory 128mb --maxmemory-policy allkeys-lru`: Caps memory usage deterministically and evicts least-recently-used cache keys.
- `--stop-writes-on-bgsave-error no`: Prevents Redis from rejecting cache writes if background persistence is ever triggered manually.

Applying `vm.overcommit_memory = 1` on the Linux host complements these container flags, resolves the `jemalloc` virtual memory caveat completely, and keeps production logs clean.

---

## 4. Reference Values for `vm.overcommit_memory`

| Value | Kernel Mode | Behavior |
| :--- | :--- | :--- |
| `0` | Heuristic overcommit *(Linux default)* | Kernel estimates available memory heuristically; triggers the Redis / `jemalloc` startup warning. |
| `1` | **Always overcommit *(Recommended for Redis)*** | Kernel permits virtual memory allocations needed by `fork()` copy-on-write pages and `jemalloc` arenas. |
| `2` | Strict no-overcommit | Kernel refuses allocations exceeding swap + a ratio of physical RAM; unsuitable for Redis hosts. |

---

## 5. Production Cryptographic Keys & Fail-Fast Boot Checks

When deploying `faixasegura-app` with `NODE_ENV=production`, the modular server (`server.ts` -> `src/server/middlewares/envConfig.ts` & `src/server/services/cryptoSigningService.ts`) enforces **fail-fast startup validation**:

1. **`ED25519_PRIVATE_KEY_PEM` (Mandatory in Production)**:
   Generate a persistent PKCS#8 Ed25519 key pair once and store the PEM in your secret manager:
   ```bash
   openssl genpkey -algorithm Ed25519 -out faixasegura-ed25519-private.pem
   openssl pkey -in faixasegura-ed25519-private.pem -pubout -out faixasegura-ed25519-public.pem
   ```
   Set `ED25519_PRIVATE_KEY_PEM` and `ED25519_KEY_ID` (e.g., `fs-ed25519-2026-prod-v1`). Ephemeral in-memory key generation is blocked in `NODE_ENV=production` so compliance certificates remain permanently verifiable offline via `GET /.well-known/faixasegura-jwks.json`.
2. **Key Rotation Without Breaking Historical Certificates**:
   When rotating keys, keep prior public keys in `ED25519_PREVIOUS_PUBLIC_KEYS_JSON` (`[{"kid":"...","publicKeyPem":"..."}]`) so field scanners continue validating older QR codes offline.
3. **Internal Service Secrets, Stripe Connect Escrow, B2B InsurTech & Signed Collaborator Invites**:
   Configure `ORTHOSEG_INTERNAL_KEY` (`X-Innovaive-Internal-Key` for OrthoSeg v2 `/v2/analyze-area`), `DGT_LIDAR_STAC_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (verified via constant-time HMAC-SHA256 over the raw HTTP body on `POST /api/v1/payments/webhook` with a 300s replay window), `STRIPE_CONNECT_CLIENT_ID`, `PORTAL_BASE_API_URL`, `COLLABORATOR_INVITE_SECRET`, and `INSURTECH_B2B_API_KEYS` (comma-separated API keys verified via constant-time `timingSafeEqual` on `POST /api/v1/b2b/underwriting-score`) strictly as server-side environment variables (never prefixed with `VITE_`). When `STRIPE_SECRET_KEY` is omitted in staging/preview, the API honestly reports `configured: false` without fabricating simulated card charges or fake invoices.
4. **Independent RFC 3161 Forensic Timestamp Verification (`.tsr`)**:
   Every issued compliance certificate anchors its canonical SHA-256 digest via `RFC3161_TSA_URL` (default `https://freetsa.org/tsr`, with deterministic ASN.1 DER offline fallback when air-gapped) and exposes `GET /api/v1/certificates/:shortCode/timestamp.tsr?format=der`. Insurance adjusters and judicial auditors can verify the `.tsr` proof independently without trusting FaixaSegura servers:
   ```bash
   openssl ts -verify -digest <SHA256_HEX> -in <SHORT_CODE>.tsr -CAfile freetsa_cacert.pem
   ```
5. **PostgreSQL 16 + PostGIS 3.4 + `pgvector` Extension**:
   `db/schema_postgis.sql` enables `postgis`, `pgcrypto`, and `vector` (`pgvector` HNSW index on `faixasegura.sgifr_legal_rag_chunks` for the RAG-grounded SGIFR legal assistant). If your managed PostgreSQL host does not pre-bundle `pgvector`, use an image with both PostGIS 3.4 and `pgvector` installed (e.g., `supabase/postgres` or custom Alpine build with `postgresql16-pgvector`); at runtime, `geminiAndOllamaService.ts` also maintains a deterministic in-memory hybrid retriever so `/api/v1/ai/legal-rag` operates with zero downtime even before PostgreSQL is attached.


