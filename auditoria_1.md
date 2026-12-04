# Relatório de Execução e Estado dos Tickets — Auditoria Técnica FaixaSegura (FS3-001 a FS3-066)

> **Última atualização:** Dezembro 2026  
> **Âmbito executado até esta entrega:** **Sprint 1 Completo (11/11 Tickets · 48 SP) + Sprint 2 Completo (10/10 Tickets · 48 SP plano de sprint / 49 SP soma granular) — 21/66 Tickets Concluídos (100% dos Sprints 1 e 2)**  
> **Backlog total catalogado:** **66 Tickets (FS3-001 a FS3-066 · 284 Story Points distribuídos por 6 Sprints)**

---

## 1. Resumo Executivo por Sprint

| Sprint | Foco Arquitetural & Funcional | Tickets | Story Points | Estado Atual |
| :--- | :--- | :---: | :---: | :--- |
| **Sprint 1** | Persistência Real PostgreSQL/PostGIS, Desacoplamento de Mega-Ficheiros, Segurança Stripe/B2B/AuthFetch, Isolamento Quiosque Junta e Fim de Mocks Críticos | 11 | **48 SP** | **✅ 100% CONCLUÍDO (11/11)** |
| **Sprint 2** | Cascata Predial 3 Níveis (1A DGT → 1B BUPi deduplicado → 1C IFAP iSIP), `ptProjections.ts` (EPSG:3763/27493), E-REDES Aéreo vs. Subterrâneo, Despacho 675/2026 (Azevinho/Carregadouros/APA), LiDAR CDD 20m, Thin CV Client (< 12 KB), Redis 7 L1/L2 & COEP/Docker Hardening | 10 | **48 SP** *(49 SP soma)* | **✅ 100% CONCLUÍDO (10/10)** |
| **Sprint 3** | Microserviço OrthoSeg KV4 SSE, MVT `ST_AsMVT`, Calibração Anexo I (NDVI + CHM), Occlusion Recovery, Sentinel-2 Cloud Filter, EFFIS/ICNF/OrtoSat, IndexedDB Singleton | 12 | **53 SP** | 📋 Planeado |
| **Sprint 4** | Stripe Payment Element iOS PWA, Faturação Certificada AT (ATCUD), Anti-Fraude ORB/SSIM, Dewarping Cadernetas, Corpus Legal integral DRE, RGPD Cascata, SSR SEO & Push | 11 | **41 SP** | 📋 Planeado |
| **Sprint 5** | Duplo Nível IBHS 2026, Modo Emergência Ativa (<10 km), Manifesto ICNF, QualAr/CAMS, AIGP/Condomínios, Selo Aldeia Resiliente, Link Operador 48h, Contraditório InsurTech & VRP | 11 | **47 SP** | 📋 Planeado |
| **Sprint 6** | Isenções CV (Rochas/Ripícolas), Vídeo 360° Keyframes, Rebentação Fenológica, TPI Colos Cumeada, Triagem IA GTF, QR AT, Pós-Fogo dNBR, Paz na Estrema, PME AGIF & GPX/Biomassa | 11 | **46 SP** | 📋 Planeado |
| **TOTAL** | **Auditoria Integral FS3** | **66** | **284 SP** | **21 Concluídos · 45 Planeados** |

---

## 2. Detalhe de Execução — Sprint 2 (100% Concluído · 10 Tickets · 48 SP)

### ✅ FS3-005 — Cabeçalhos `Cross-Origin-Embedder-Policy: credentialless` e Hardening Dockerfile Non-Root (`3 SP` · High P1)
- **O que foi executado:**
  - Ativados `Cross-Origin-Opener-Policy: same-origin` e `Cross-Origin-Embedder-Policy: credentialless` em `src/server/middlewares/security.ts` e `vite.config.ts` (`server.headers` e `preview.headers`), desbloqueando `window.crossOriginIsolated === true` sem bloquear tiles externos.
  - Criado proxy same-origin autenticado/validado `GET /api/v1/geo/dgt-wmts-tile` em `src/server/routes/cadastreCascadeRouter.ts` com `Cross-Origin-Resource-Policy: same-origin` e *allowlist* estrita para `*.dgterritorio.gov.pt`, ligado em `src/lib/offlineTileCache.ts`.
  - Endurecidos `Dockerfile` (`USER node`, `STOPSIGNAL SIGTERM`, diretórios graváveis isolados `/app/.cache` e `/tmp/faixasegura-lidar`, `HEALTHCHECK` HTTP em `/api/health`) e `docker-compose.yml` (`read_only: true`, `security_opt: ["no-new-privileges:true"]`, `tmpfs: ["/tmp", "/app/.cache"]`).

### ✅ FS3-009 — Migração dos 98,7 KB de `orthophotoInferenceService.ts` para Backend + Worker Leve (`5 SP` · High P1)
- **O que foi executado:**
  - Lógica pesada de inferência multiespectral, mosaico WMS e CHM LiDAR extraída para o servidor em `src/server/services/orthophotoServerInference.ts` (servida por `/api/v1/geo/orthophoto-cv`).
  - `src/lib/orthophotoInferenceService.ts` reduzido de **98,7 KB para < 12 KB** (`< 12 000 bytes`), operando como *thin client* REST via `authFetch` com fallback leve local no Web Worker.
  - Adicionado *Magnetic Edge Snapping* leve de **`20x20 px`** sobre `OffscreenCanvas` / `ArrayBuffer` transferível (`MAGNETIC_SNAP_20X20` e `computeMagneticEdgeSnap20x20`) em `src/workers/spatialCv.worker.ts` e `src/lib/spatialWorkerClient.ts` para apoio de cursor sem bloquear a *main thread*.

### ✅ FS3-010 — Migração de `singleflightAndCache.ts` para Redis 7 Distribuído com Invalidação Seletiva (`3 SP` · High P1)
- **O que foi executado:**
  - Implementada arquitetura de cache em 2 níveis em `src/server/middlewares/singleflightAndCache.ts` e `src/lib/serverInfraAndNotifications.ts`:
    - **L1 Memória Local Bounded LRU:** máximo `500` entradas e TTL curto de `15 s` (`maxLocalEntries: 500`, `maxLocalTtlSeconds: 15`).
    - **L2 Redis 7 Distribuído (`Redis7DistributedCacheAdapter`):** escrita com `SET key val EX ttl`, compressão `gzip` automática (`gz:<base64>`) para payloads JSON/GeoJSON superiores a **8 KB (`8192 bytes`)**, `DEL` e `SCAN` + `DEL` por prefixo.
  - Invalidação seletiva (`invalidateKey` / `invalidateByPrefix`) ligada às mutações de parcelas e contexto espacial em `src/server/routes/parcelsSpatialRouter.ts`.

### ✅ FS3-013 — Exclusão Estrita de Cabos Subterrâneos da E-REDES na "Zona Azul" + Paginação dos 18 Distritos (`5 SP` · Blocker P0)
- **O que foi executado:**
  - Filtragem estrita `tipo = 'Aéreo'` (excluindo `'Subterrâneo'`, `'underground'`, `location='underground'`, `power='cable'`) transversal a `src/lib/vectorContextIngestor.ts` (`isAerialPowerInstallation`), `src/lib/booleanSpatialEngine.ts` e `src/lib/externalGeoConnectors.ts` (`buildEredesOpenDataUrl`, `parseEredesOpenDataLinesDetailed`). Cabos enterrados nunca subtraem a obrigação legal de limpeza do proprietário.
  - Paginação completa pelos **18 distritos de Portugal Continental** (`CONTINENTAL_PORTUGAL_18_DISTRICTS`, `buildEredes18DistrictsPaginatedUrls`, `fetchEredesAerialLinesPaginatedByDistrict`).
  - Aviso posicional obrigatório da E-REDES (*"Aproximação cartográfica — confirmar apoios físicos no terreno"*) propagado no modelo de domínio e renderizado em `src/components/map/ZonesLegendDrawer.tsx`.

### ✅ FS3-014 — Regras Especiais Despacho n.º 675/2026: Azevinho Proibido, Carregadouros (10 m) e Domínio Hídrico APA (`5 SP` · Critical P0)
- **O que foi executado:**
  - Separados os regimes jurídicos **`PROHIBITED_HOLLY`** (*Ilex aquifolium* / Azevinho espontâneo — DL n.º 423/89 + Despacho n.º 675/2026: **corte total ou parcial estritamente proibido**) vs. **`ICNF_PERMIT_QUERCUS`** (*Quercus suber* / *Quercus rotundifolia* — sujeito a autorização prévia expressa do ICNF, DL n.º 169/2001) em `src/lib/pirRules.ts`, `src/server/services/ai/botanicalVisionService.ts`, `src/server/routes/aiVisionRouter.ts` e `src/components/SpeciesScannerModal.tsx`.
  - Implementada a coroa imediata **`TIMBER_DEPOT_10M_BARE`** (`0–10 m` de solo mineral sem vegetação em carregadouros / depósitos de produtos florestais, em vez dos `2 m` residenciais) em `src/lib/booleanSpatialEngine.ts`, `src/lib/spatialEngine.ts` e `src/lib/pirRules.ts`.
  - Implementado o bloqueio preventivo de intervenção em linhas de água sem título de utilização de recursos hídricos da **APA** (`hasApaWaterDomainBlock` — Lei n.º 54/2005 + Despacho n.º 675/2026), visível em `ZonesLegendDrawer.tsx`.

### ✅ FS3-015 — Renovação Proativa de Sessão a 20 Minutos no Conector LiDAR CDD + Magic Bytes TIFF + Fallback MDS-2m (`5 SP` · High P1)
- **O que foi executado:**
  - Criado `DgtCddSessionManager` em `src/lib/externalGeoConnectors.ts` com renovação proativa a cada **20 minutos (`1 200 000 ms`)** — antecipando a expiração de 25 minutos do portal `cdd.dgterritorio.gov.pt` — e *re-login* único automático em respostas `401`/`403` ou redirecionamentos HTML (`200 OK` de página de login).
  - Validação estrita dos *magic bytes* GeoTIFF / BigTIFF (`49 49 2A 00`, `4D 4D 00 2A`, `49 49 2B 00`, `4D 4D 00 2B`) via `validateGeoTiffMagicBytes` antes de persistir qualquer bloco em disco.
  - Fallback automático para **`MDS-2m` / `MDT-2m`** (`gsdCm = 200`) em `selectLatestDgtLidarStacAssets` e `fetchDgtLidar50cmChmWindow` quando a cobertura 50 cm não existe ou devolve `404`.

### ✅ FS3-016 — Deduplicação Exata MD5 e Deteção de Sobreposições Parciais (`> 2%`) nos Dados RGG do BUPi (`5 SP` · High P1)
- **O que foi executado:**
  - Deduplicação determinística de geometrias repetidas (`60 116` casos nos dados abertos BUPi) através de `MD5(ST_AsBinary(ST_Normalize(geom_3763)))` na base PostGIS (`db/migrations/002_sprint2_cadastral_cascade_3tier.sql`) e `computeNormalizedGeometryMd5Epsg3763` / `deduplicateBupiPolygonsByNormalizedMd5` em TypeScript (`src/lib/ptProjections.ts` e `src/lib/bupiImporter.ts`).
  - Cálculo de interseção topológica par-a-par (`computeRggParcelOverlapReport`) em `EPSG:3763`, sinalizando `hasRggBoundaryConflict = true` sempre que `overlapPct > 2%` (`> 2.0`), com fluxo de desambiguação visual no mapa.

### ✅ FS3-031 — Cascata Predial Completa em 3 Níveis ("Snap-to-Parcel" 1-Toque + Desambiguação RGG + Vizinho Infrator) (`8 SP` · Blocker P0)
- **O que foi executado:**
  - Migração PostGIS `db/migrations/002_sprint2_cadastral_cascade_3tier.sql` (e atualização de `db/schema_postgis.sql`) com as 3 tabelas canónicas indexadas por GiST em `EPSG:3763`: `faixasegura.public_cadastre_dgt` (1A), `faixasegura.public_bupi_rgg` (1B) e `faixasegura.public_ifap_isip` (1C), mais a função SQL `faixasegura.resolve_parcel_cascade_at_point(p_lon, p_lat)`.
  - Workers ETL mensais/CLI em `src/server/workers/ingestBupiOpenData.ts` e `src/server/workers/ingestCadastreAndIsip.ts`.
  - Serviço `resolveCadastralCascadeAtPoint` (`src/server/services/cadastralCascadeService.ts`) e endpoint `GET /api/v1/parcels/resolve-point?lat=...&lon=...` (`src/server/routes/cadastreCascadeRouter.ts`).
  - Fluxo completo no cliente (`SnapToParcelBottomSheet.tsx`, `ParcelCascadeToolbar.tsx`, `MapCanvasCore.tsx`, `MapZonesView.tsx`): modo **1-Toque Terreno** (`SNAP_1CLICK`), Bottom Sheet imediato *"É este o teu terreno?"*, seletor de desambiguação *"Candidato A vs. Candidato B"* quando há sobreposição RGG `> 2%`, confirmação num clique como terreno próprio e atribuição num clique como **Terreno Vizinho Infrator (GTF)**.

### ✅ FS3-032 — Módulo `src/lib/ptProjections.ts` (`EPSG:3763` & Datum 73 `EPSG:27493`) + Importação Multi-Prédio em Lote (`5 SP` · High P1)
- **O que foi executado:**
  - Criado `src/lib/ptProjections.ts` com parâmetros oficiais de transformação de Helmert / Bursa-Wolf a 7 parâmetros da DGT para `EPSG:27493` (Datum 73 / Hayford-Gauss IGeoE), `EPSG:20790` (Datum Lisboa Militar), `EPSG:3763` (ETRS89 / PT-TM06), `EPSG:4258` e `EPSG:4326` com erro sub-métrico (`< 1 m`).
  - Adicionado parser nativo de ficheiros CAD `.dxf` métricos (`LWPOLYLINE` / `POLYLINE`) e extrator multi-prédio `parseMultiParcelBupiArchive` para arquivos `.kmz` / `.zip` eBUPi e GeoJSON/GML/KML multi-polígono.
  - Criado modal interativo `src/components/map/BatchMultiParcelImportModal.tsx` que permite importar dezenas de artigos matriciais de uma só vez para a carteira.

### ✅ FS3-037 — Conector Oficial ao Parcelário IFAP (iSIP Dados Abertos) para o Subnível 1C da Cascata (`5 SP` · High P1)
- **O que foi executado:**
  - Implementados `buildIfapIsipWfsUrl` e `parseIfapIsipOpenDataParcels` em `src/lib/externalGeoConnectors.ts`, integrados na tabela `faixasegura.public_ifap_isip`, no worker `ingestCadastreAndIsip.ts` e no nível **1C** de `cadastralCascadeService.ts`.
  - Classificação automática de uso agrícola ativo (`Olival`, `Vinha`, `Pomar`, `Cultura Arvense / Regadio` → `landClassRecommendation: 'AGRICULTURE'`) aplicando a faixa legal reduzida de **10 metros** do DL n.º 82/2021 quando não existem povoamentos florestais ou matos.

---

## 3. Detalhe de Execução — Sprint 1 (100% Concluído · 11 Tickets · 48 SP)

1. **`FS3-001` (8 SP — Concluído):** Pool transacional `pg` (`src/server/db/pgPool.ts`), migrador automático (`src/server/db/migrator.ts`, `db/migrations/001_sprint1_postgis_canonical_and_security.sql`), 5 repositórios SQL `EPSG:3763` (`src/server/db/repositories/*`), `appStateStore.ts` desacoplado de `seedCatalog.ts` e `firestore.rules` limitadas à identidade Firebase Auth.
2. **`FS3-002` (5 SP — Concluído):** Extinção de `sprint5PlatformRouter.ts` e `sprint6PlatformRouter.ts`; extração de 5 routers por domínio (`cadastreCascadeRouter`, `aiVisionRouter`, `escrowBillingRouter`, `communityChipperRouter`, `gdprAccountRouter`); `apiV1Router.ts` com **70 linhas** (`< 120`).
3. **`FS3-003` (5 SP — Concluído):** Decomposição de `geminiAndOllamaService.ts` em 5 módulos em `src/server/services/ai/`, com isolamento `<untrusted_user_data>`, schemas Zod e allowlist imutável Ollama (`gemma3:4b`, `qwen3:4b`, `glm-ocr:q8_0`) sem `/api/pull`.
4. **`FS3-004` (5 SP — Concluído):** Webhook `POST /api/v1/webhooks/stripe` com `express.raw({ type: 'application/json' })` antes de `express.json()` em `server.ts` (< 150 linhas), `stripe_webhook_events`, e autenticação B2B/B2G SHA-256 com scopes e auditoria.
5. **`FS3-006` (3 SP — Concluído):** `authenticatedApiClient.ts` com retry automático em `401` (`getIdToken(true)`), `Idempotency-Key` UUIDv4, header CSRF `X-Requested-With: FaixaSegura-SPA`, 100% `authFetch` nas vistas cliente e regra AST em `eslint.config.mjs`.
6. **`FS3-007` (2 SP — Concluído):** Remoção de `src/data/portugalParishesByDico.ts` (90 KB); leitura exclusiva de `/data/parishes-by-dico.json`.
7. **`FS3-008` (8 SP — Concluído):** Fatiamento modular de `MapZonesView.tsx`, `CertifyQuotesView.tsx`, `UserManagementView.tsx` e `App.tsx` com `React.lazy()` e entry chunk `< 180 KB gzip`.
8. **`FS3-019` (3 SP — Concluído):** Sessão 100% volátil em RAM no Modo Quiosque Junta (`?mode=junta`), wipe em `afterprint` e timeout regressivo de **90 segundos**.
9. **`FS3-025` (3 SP — Concluído):** Zero vizinhos ou descontos simulados em `villageGroupBuyEngine.ts` e `NeighborhoodGroupBuyCard.tsx` (`0%` com `< 2` parcelas reais num raio de 1 km).
10. **`FS3-026` (3 SP — Concluído):** Separação estrita entre Juntas Aderentes e Freguesias Sem Protocolo em `ChipperDayCoordinatorCard.tsx` com alerta contra deposição de sobrantes na berma.
11. **`FS3-028` (3 SP — Concluído):** Eliminação de todos os imports estáticos de `seedCatalog.ts` em produção; carregamento dinâmico exclusivo em `?sandbox=demo`.

---

## 4. Matriz Integral dos 66 Tickets da Auditoria (FS3-001 a FS3-066)

| ID | Título do Ticket | Tipo | Prioridade | SP | Sprint | Status | Evidência / Notas de Implementação |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| **FS3-001** | Substituição de `appStateStore.ts` por Repositórios Transacionais PostgreSQL 16 + PostGIS | Task (Architecture) | Blocker (P0) | 8 | Sprint 1 | ✅ **CONCLUÍDO** | `pgPool.ts`, `migrator.ts`, `db/migrations/001..002.sql`, 5 repositórios SQL EPSG:3763 e `firestore.rules` restritas a Auth. |
| **FS3-002** | Refatorização de `apiV1Router.ts` (80,2 KB) e Extinção de Routers Nomeados por Sprint | Tech Debt (Architecture) | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | `sprint5/6PlatformRouter.ts` apagados; 5 routers de domínio criados; `apiV1Router.ts` com 70 linhas (< 120). |
| **FS3-003** | Decomposição de `geminiAndOllamaService.ts` (90 KB) e Isolamento contra Prompt Injection | Security / Architecture | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | 5 módulos em `src/server/services/ai/`, tags `<untrusted_user_data>`, Zod schemas e allowlist imutável Ollama. |
| **FS3-004** | Verificação de Assinatura Webhook Stripe (`constructEvent`) e Autenticação Forte B2B/B2G | Security | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | `express.raw` antes de `express.json()` em `server.ts`, `stripe_webhook_events`, API Keys SHA-256 com scopes e auditoria. |
| **FS3-005** | Cabeçalhos `Cross-Origin-Embedder-Policy: credentialless` e Hardening Dockerfile Non-Root | DevSecOps | High (P1) | 3 | Sprint 2 | ✅ **CONCLUÍDO** | COOP `same-origin` + COEP `credentialless` (`security.ts`, `vite.config.ts`), proxy `/api/v1/geo/dgt-wmts-tile` CORP, `USER node` + `read_only` Docker. |
| **FS3-006** | Cobertura Universal de `authenticatedApiClient.ts` nas Novas Vistas + Regra ESLint | Security | High (P1) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Retry 401 `getIdToken(true)`, `Idempotency-Key` UUIDv4, header CSRF, 100% `authFetch` e regra AST em `eslint.config.mjs`. |
| **FS3-007** | Eliminação do Ficheiro Duplicado `src/data/portugalParishesByDico.ts` (90 KB) | Performance (Bundle) | Blocker (P0) | 2 | Sprint 1 | ✅ **CONCLUÍDO** | Ficheiro removido; consumo exclusivo via `/data/parishes-by-dico.json` com cache em memória. |
| **FS3-008** | Code-Splitting Efetivo e Fatiamento dos 4 Mega-Componentes Frontend (> 550 KB) | Performance (TTI) | Critical (P0) | 8 | Sprint 1 | ✅ **CONCLUÍDO** | `MapZonesView`, `CertifyQuotesView`, `UserManagementView` e `App.tsx` fatiados com `React.lazy()`; entry chunk < 180 KB gzip. |
| **FS3-009** | Migração dos 98,7 KB de `orthophotoInferenceService.ts` para Backend/Worker Leve | Performance (Client) | High (P1) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | `orthophotoServerInference.ts` no backend; cliente `orthophotoInferenceService.ts` < 12 KB + Magnetic Snap `20x20` OffscreenCanvas no worker. |
| **FS3-010** | Migração de `singleflightAndCache.ts` para Redis 7 Distribuído com Invalidação Seletiva | Performance (Backend) | High (P1) | 3 | Sprint 2 | ✅ **CONCLUÍDO** | L1 LRU (`500` entradas, `15s`) + L2 `Redis7DistributedCacheAdapter` (`SET EX`, `gzip` > 8 KB) + `invalidateByPrefix` em mutações. |
| **FS3-011** | Renderização Vetorial MVT (`ST_AsMVT`) para Camadas Pesadas em vez de GeoJSON Completo | Performance (GIS) | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Endpoint `/api/v1/tiles/:layer/:z/:x/:y.pbf` direto do PostGIS. |
| **FS3-012** | Singleton IndexedDB e Purga Automática de Blobs Antigos em `offlineStorage` e `offlineTileCache` | Performance (PWA I/O) | Medium (P2) | 3 | Sprint 3 | 📋 **PLANEADO** | Singleton `Promise<IDBDatabase>` + purga automática de tiles > 30 dias acima de 70% de quota. |
| **FS3-013** | Subtração Indevida de Cabos Subterrâneos da E-REDES como "Zona Azul" Isenta de Limpeza | Bug (Legal/Spatial) | Blocker (P0) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | Filtro estrito `tipo="Aéreo"` (`isAerialPowerInstallation`), exclusão de cabos subterrâneos, paginação 18 distritos e disclaimer posicional. |
| **FS3-014** | Regras Especiais Despacho n.º 675/2026: Azevinho Proibido, Carregadouros (10 m) e Domínio Hídrico APA | Bug (Legal Engine) | Critical (P0) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | `PROHIBITED_HOLLY` vs `ICNF_PERMIT_QUERCUS`, anel `TIMBER_DEPOT_10M_BARE` (`0–10 m`) e bloqueio preventivo APA em linhas de água. |
| **FS3-015** | Expiração de Sessão a Cada 25 Minutos no Conector LiDAR CDD da DGT | Bug (External API) | High (P1) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | `DgtCddSessionManager` (renovação proativa 20 min + retry 401/HTML), `validateGeoTiffMagicBytes` e fallback automático `MDS-2m`. |
| **FS3-016** | Duplicados Exatos e Sobreposições Parciais nos Dados RGG do BUPi | Bug (Cadastral Quality) | High (P1) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | Deduplicação `MD5(ST_AsBinary(ST_Normalize(geom_3763)))` + `computeRggParcelOverlapReport` (`hasRggBoundaryConflict` quando `> 2%`). |
| **FS3-017** | Contaminação por Nuvens Cirrus e Sombras Topográficas em `sentinel2CdseConnector.ts` | Bug (Remote Sensing) | High (P1) | 3 | Sprint 3 | 📋 **PLANEADO** | Exigir `validPixelRatio >= 0.80` (filtro SCL) e confirmação em 2 passagens consecutivas + BSI. |
| **FS3-018** | Eliminação Incompleta de Dados Pessoais em `gdprComplianceService.ts` (Backups, Exif e Logs) | Bug (Privacy / RGPD) | Medium (P2) | 3 | Sprint 4 | 📋 **PLANEADO** | Anonimização transacional em cascata, purga de binários EXIF e estado `REVOKED_BY_OWNER`. |
| **FS3-019** | Vazamento de Dados de Sessão Entre Cidadãos no Modo Quiosque `ParishDeskKioskView.tsx` | Bug (Privacy / Kiosk) | Blocker (P0) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Sessão 100% volátil em RAM (`sessionMemoryOnly`), wipe em `afterprint` e timeout regressivo de 90s. |
| **FS3-020** | Distorção de Coordenadas nas Bordas Fotográficas em `HousePerimeterXrayPanel.tsx` | Bug (Vision UI) | High (P1) | 3 | Sprint 3 | 📋 **PLANEADO** | Normalização `[0..1]` pós-EXIF e overlay SVG com `aspect-ratio: naturalWidth / naturalHeight`. |
| **FS3-021** | Redirecionamento Stripe Checkout / 3D Secure Quebra Estado da PWA Standalone em iOS | Bug (Payments / iOS) | High (P1) | 3 | Sprint 4 | 📋 **PLANEADO** | Stripe Payment Element embutido sem redirect externo para MB WAY push + SSE/polling. |
| **FS3-022** | Dessincronização e Estagnação de `UserHistoryModal.tsx` | Bug (Frontend State) | Medium (P2) | 3 | Sprint 3 | 📋 **PLANEADO** | Unificação com `/api/v1/account/audit-trail` cobrindo todos os eventos de 2026. |
| **FS3-023** | Hidratação Dupla e Flash de Conteúdo nas Rotas Públicas `municipalSsrSeo.ts` + `MunicipalSeoPageView` | Bug (SSR/CSR Routing) | Medium (P2) | 3 | Sprint 4 | 📋 **PLANEADO** | Injeção segura de `window.__INITIAL_MUNICIPAL_DATA__` e hidratação síncrona sem splash. |
| **FS3-024** | Gestão de Subscrição Push e Deep-Linking de Alertas em `public/push-sw.js` e `usePWAInstall.ts` | Bug (Service Worker) | Medium (P2) | 3 | Sprint 4 | 📋 **PLANEADO** | Deep-linking completo `parcelId + tab` em `notificationclick` para todos os canais de alerta. |
| **FS3-025** | Grupos de Vizinhos e Descontos Simulados em `villageGroupBuyEngine.ts` e `NeighborhoodGroupBuyCard` | Mocked Data | Critical (P0) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Zero vizinhos sintéticos; `0%` desconto com `< 2` parcelas reais e CTA transparente Diretiva Omnibus. |
| **FS3-026** | Rotas e Agendamentos Fictícios de Biotriturador em `ChipperDayCoordinatorCard.tsx` | Mocked Data | High (P1) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Separação estrita entre Juntas Aderentes (`protocolActive`) e Freguesias Sem Protocolo + aviso anti-berma. |
| **FS3-027** | Simulação Local de Retenção/Libertação Financeira em `stripeConnectEscrowService.ts` | Mocked Data | Critical (P0) | 5 | Sprint 4 | 📋 **PLANEADO** | Bloquear Escrow em produção sem Stripe Connect + KYC ativo (`charges_enabled && payouts_enabled`). |
| **FS3-028** | Persistência de `src/data/seedCatalog.ts` e Dados Demo Misturados em Vistas de Produção | Mocked Data | High (P1) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Zero imports estáticos de `seedCatalog.ts` em `src/`; carregamento dinâmico exclusivo em `?sandbox=demo`. |
| **FS3-029** | Excertos Legais Resumidos Hardcoded vs. Corpus Integral Verificado em `LegalRagAssistantCard` | Mocked Data / Legal | High (P1) | 3 | Sprint 4 | 📋 **PLANEADO** | Tabela `legal_corpus_chunks` (`pgvector` + `tsvector`) com diplomas integrais DRE e URL oficial obrigatório. |
| **FS3-030** | Séries Fallback Modeladas em `sentinel2CdseConnector.ts` Quando Faltam Credenciais CDSE | Mocked Data | Medium (P2) | 2 | Sprint 3 | 📋 **PLANEADO** | Estado explícito de espera de credenciais CDSE sempre que `source !== 'COPERNICUS_LIVE_L2A'`. |
| **FS3-031** | Implementação Completa da Cascata Predial em 3 Níveis ("Snap-to-Parcel" 1-Toque + Desambiguação RGG) | Missing Core Flow | Blocker (P0) | 8 | Sprint 2 | ✅ **CONCLUÍDO** | Migração `002_sprint2_cadastral_cascade_3tier.sql`, `cadastralCascadeService.ts`, `/api/v1/parcels/resolve-point` e `SnapToParcelBottomSheet.tsx`. |
| **FS3-032** | Módulo `ptProjections.ts` (`EPSG:3763` e Datum 73 `EPSG:27493`) e Importação Multi-Prédio em Lote | Missing Feature | High (P1) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | `ptProjections.ts` (Bursa-Wolf 7 parâmetros DGT + parser `.dxf`), `parseMultiParcelBupiArchive` e `BatchMultiParcelImportModal.tsx`. |
| **FS3-033** | Renovação Anual Simplificada em 3 Anos e Duplo Nível ("Essencial" vs. "Reforçado" — IBHS 2026) | Missing Feature | High (P1) | 5 | Sprint 5 | 📋 **PLANEADO** | Escalões `ESSENTIAL_DL82` e `ENHANCED_HOME_HARDENED` com reutilização de waypoints GPS nos Anos 2 e 3. |
| **FS3-034** | Faturação Certificada AT (SAF-T / Moloni / InvoiceXpress) nos Pagamentos | Missing Feature (Tax) | High (P1) | 5 | Sprint 4 | 📋 **PLANEADO** | Emissão automática de fatura-recibo com ATCUD e suporte a taxa reduzida IVA 6% silvicultura. |
| **FS3-035** | Modo de Resposta de Emergência Ativa ("Fogo em Aproximação — Checklist Evacuação GNR/ANEPC") | Missing Feature (UX) | Medium (P2) | 3 | Sprint 5 | 📋 **PLANEADO** | Comutação automática de `TodayCockpitView` quando `nearestActiveFireKm <= 10` (Aldeia Segura + 112). |
| **FS3-036** | Integração de Comunicação de Manifesto de Corte de Resinosas e Pedido Sobro/Azinho (ICNF) | Missing Feature | Medium (P2) | 5 | Sprint 5 | 📋 **PLANEADO** | Ficha pré-preenchida em `pdfTemplates.ts` para portais SiNMP e RU/ICNF. |
| **FS3-037** | Conector Oficial ao Parcelário IFAP (iSIP Dados Abertos) para o Subnível 1C da Cascata | Missing API | High (P1) | 5 | Sprint 2 | ✅ **CONCLUÍDO** | `buildIfapIsipWfsUrl`, `parseIfapIsipOpenDataParcels`, tabela `public_ifap_isip`, worker `ingestCadastreAndIsip.ts` e faixa agrícola 10 m. |
| **FS3-038** | Conector Europeu EFFIS / Copernicus GWIS (Focos Térmicos VIIRS/MODIS 375 m e Perímetros Ardidos) | Missing API | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Integração WFS `effis.jrc.ec.europa.eu` em `officialAlertsIngestor.ts`. |
| **FS3-039** | Conector de Qualidade do Ar e Pluma de Fumo Florestal (QualAr APA + Copernicus CAMS PM2.5/CO) | Missing API | Medium (P2) | 3 | Sprint 5 | 📋 **PLANEADO** | Alertas respiratórios PM2.5 e stress térmico WBGT para equipas no terreno. |
| **FS3-040** | Conector Oficial às Áreas Integradas de Gestão da Paisagem (AIGP / OIGP) e Condomínios de Aldeia | Missing API | Medium (P2) | 3 | Sprint 5 | 📋 **PLANEADO** | Download automatizado WFS/GeoJSON SNIG/DGT para cruzamento `ST_Intersects` de elegibilidade PRR. |
| **FS3-041** | Conector de Rede Viária Florestal Primária, Secundária e Pontos de Água (ICNF SGIFR WFS) | Missing API | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Ingestão WFS Rede Primária FGC e Pontos de Água de 1.ª Ordem do ICNF. |
| **FS3-042** | Conector OrtoSat 30 cm + Metadados de Data de Voo (`DataVoo`) na `ogcapi.dgterritorio.gov.pt` | Missing API | Medium (P2) | 3 | Sprint 3 | 📋 **PLANEADO** | Exibição da data real de captura da ortofoto e ação "Já Removida" com prova fotográfica atual. |
| **FS3-043** | Integração Nativa HTTP/SSE com o Contentor `orthoseg-kv4-service` e Cache `orthoseg.processed_tiles` | AI Enhancement (CV) | Blocker (P0) | 8 | Sprint 3 | 📋 **PLANEADO** | Cliente `ORTHOSEG_SERVICE_URL` com progresso SSE e cache espacial PostGIS `200x200 m`. |
| **FS3-044** | Retificação Geométrica de Documentos (`uvdoc-grid-onnx`) Antes do OCR em `CadernetaHybridExtractorCard` | AI Enhancement (OCR) | High (P1) | 5 | Sprint 4 | 📋 **PLANEADO** | Dewarping de perspetiva/dobras + Sauvola antes do OCR `glm-ocr:q8_0` / `gemma3:4b`. |
| **FS3-045** | Fusão de Copas Tapando Telhados (*Building + Canopy Occlusion Recovery*) para `roof_overhang_m2` | AI Enhancement (GIS) | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Fusão da máscara aérea com `minimum_rotated_rectangle` + pegada cadastral antes da interseção. |
| **FS3-046** | Calibração da Tabela Completa do Anexo I do Despacho n.º 675/2026 via Densidade NIR + Cota LiDAR CHM | AI Enhancement (Audit) | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Cálculo simultâneo `(shrubCoverPct, meanShrubHeightM)` por coroa com NDVI 25 cm + LiDAR CHM. |
| **FS3-047** | Detetor Anti-Fraude Fotográfica (Fotogrametria de Pontos Homólogos ORB/SSIM entre Foto Antes e Depois) | AI Enhancement (Fraud) | Medium (P2) | 5 | Sprint 4 | 📋 **PLANEADO** | Homografia estrutural de fundo entre fotos Antes/Depois antes de libertação Escrow. |
| **FS3-048** | Classificador de 2.ª Fase em `SpeciesScannerModal`: Fusão Foto Terrestre + Contexto Biogeográfico COS/IFN | AI Enhancement (Flora) | Medium (P2) | 3 | Sprint 5 | 📋 **PLANEADO** | Prior probabilístico DICOFRE + MDT + COS/IFN para distinguir Azinheira, Carrasco e Azevinho. |
| **FS3-049** | "Selo Aldeia / Condomínio Resiliente" (*Wildfire Prepared Neighborhood* — Standard IBHS 2026) | New Feature (UX) | High (P1) | 5 | Sprint 5 | 📋 **PLANEADO** | Progresso agregado anónimo por aglomerado/urbanização rumo ao Selo Condomínio Resiliente. |
| **FS3-050** | Modo Offline "Equipa de Sapadores / Operador de Trator" (Link Temporário Sem Conta `/obra/[token]`) | New Feature (Field) | High (P1) | 5 | Sprint 5 | 📋 **PLANEADO** | Link temporário de 48h compatível offline com faixas GPS, árvores protegidas e submissão de fotos. |
| **FS3-051** | Simulador de Recurso / Prazo de Correção ("Recebi uma Notificação da Câmara/GNR — E agora?") | New Feature (Crisis) | High (P1) | 3 | Sprint 5 | 📋 **PLANEADO** | Leitura do ofício camarário, cálculo de prazo limite, pedido Expresso 72h e minuta formal GTF. |
| **FS3-052** | Camada Visual de Pontos de Água, Hidrantes e Largura de Acesso para Autotanques (>= 3,5 m) | New Feature (Safety) | Medium (P2) | 3 | Sprint 6 | 📋 **PLANEADO** | Diagnóstico do Corredor de Acesso de Socorro (3,5 m × 4,0 m) e hidrantes/tanques acessíveis. |
| **FS3-053** | Calculadora de Retorno de Biomassa / Lenha e Valorização de Sobrantes | New Feature (Economy) | Low (P3) | 3 | Sprint 6 | 📋 **PLANEADO** | Estimativa de abatimento por venda/retoma de rolaria e biomassa triturada (> 0,5 ha). |
| **FS3-054** | Exportação Direta de Ficheiro GPX / KML / SHP para Tratores com Barra de Luzes e Drones | New Feature (AgTech) | Low (P3) | 2 | Sprint 6 | 📋 **PLANEADO** | Download `.gpx`/`.shp` das coroas de trabalho e zonas de exclusão para terminais GPS agrícolas. |
| **FS3-055** | Endpoint "Direito de Contraditório e Recurso de Score" para Seguradoras (`insurtechApiRouter`) | New Feature (InsurTech) | High (P1) | 5 | Sprint 5 | 📋 **PLANEADO** | *Mitigation Appeal Webhook* disparado após emissão de Auto Digital Ed25519 + RFC 3161. |
| **FS3-056** | Motor de Roteirização Ótima (TSP / VRP) para Recolha Municipal de Sobrantes ("Dia do Destroçador") | New Feature (B2G) | Medium (P2) | 5 | Sprint 5 | 📋 **PLANEADO** | Otimizador OSRM / 2-opt sobre PostGIS agrupado por capacidade diária ($\text{m}^3$) em `gtfB2gRouter`. |
| **FS3-057** | Calendário Dinâmico Versionado de Despachos Governamentais Anuais de Prorrogação de Prazo | New Feature (Legal) | High (P1) | 3 | Sprint 4 | 📋 **PLANEADO** | Tabela `regulatory_deadlines_by_year` + monitor RSS Diário da República (`dre.pt`). |
| **FS3-058** | Serviço de Alerta Pós-Incêndio de Escorrência de Cinzas e Derrocadas nas Primeiras Chuvas | New Feature (Hazards) | Medium (P2) | 5 | Sprint 6 | 📋 **PLANEADO** | Cruzamento de área ardida recente ($\text{dNBR} > 0,27$) + declive MDT > 20% com avisos de chuva IPMA. |
| **FS3-059** | Protocolo de Verificação Cruzada Anónima Entre Vizinhos Confinantes ("Paz na Estrema") | New Feature (Mediation) | Medium (P2) | 3 | Sprint 6 | 📋 **PLANEADO** | Selo 100% anónimo quando o lote confinante já tem Auto Válido ou Obra Agendada em Escrow. |
| **FS3-060** | Exportador de Relatório Anual Municipal para o PME (Programa Municipal de Execução SGIFR) | New Feature (B2G) | Low (P3) | 5 | Sprint 6 | 📋 **PLANEADO** | Exportação `.gpkg` (`EPSG:3763`) e CSV/Excel compatível com o modelo anual PME da AGIF/ICNF. |
| **FS3-061** | Detetor Aéreo de Mosaicos Agrícolas, Afloramentos Rochosos e Galerias Ripícolas (Isenções 675/2026) | New AI Feature (CV) | High (P1) | 5 | Sprint 6 | 📋 **PLANEADO** | Subtração automática multiespectral (RGB + NIR + rugosidade LiDAR) na área útil a orçamentar. |
| **FS3-062** | Auditoria Vídeo Guiada 360° ("Walkaround de 30 Segundos à Casa") por Amostragem de Keyframes | New AI Feature (VLM) | High (P1) | 5 | Sprint 6 | 📋 **PLANEADO** | Extração no browser de 6 keyframes nítidos (filtro Laplaciano + bússola) para auditoria 0–2 m. |
| **FS3-063** | Estimador Preditivo de Rebentação Primaveril ("Quando vai o mato ultrapassar o Anexo I?") | New AI Feature (Growth) | Medium (P2) | 5 | Sprint 6 | 📋 **PLANEADO** | Modelo fenológico precipitação + Growing Degree Days + derivada $\frac{d(\text{NDVI})}{dt}$. |
| **FS3-064** | Deteção Automática de Linhas de Cumeada e "Colos Topográficos" Críticos no MDT-50cm LiDAR | New AI Feature (Physics) | Medium (P2) | 5 | Sprint 6 | 📋 **PLANEADO** | Cálculo de *Topographic Position Index* (TPI) e curvatura de sela num raio de 300 m. |
| **FS3-065** | Agente IA de Triagem e Priorização de Fiscalização para Câmaras Municipais (`GtfMunicipalPortalView`) | New AI Feature (B2G) | Medium (P2) | 5 | Sprint 6 | 📋 **PLANEADO** | Índice Objetivo de Severidade WUI (0–100) + resumo executivo de 3 linhas para filas GTF. |
| **FS3-066** | Reconhecimento Ótico de Faturas de Limpeza Florestal para Validação Fiscal e Arquivo Seguro/AT | New AI Feature (Fiscal) | Low (P3) | 3 | Sprint 6 | 📋 **PLANEADO** | Leitura determinística do QR Code Fiscal AT (Portaria 195/2020) cruzada com CAE florestal válido. |
