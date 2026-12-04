# Estado de Execução dos Tickets — Auditoria Técnica FaixaSegura (FS3-001 a FS3-066)

> Este documento é o registo canónico de acompanhamento técnico da auditoria **FS3** (`66 tickets · 284 Story Points`), sincronizado com `/auditoria_1.md`.  
> **Estado atual:** **Sprint 1 100% executado e validado (`11/11 tickets · 48/48 SP`)**.

---

## Resumo Rápido — Sprint 1 (48 SP · Concluído)

1. **`FS3-001` (8 SP — Concluído):** Pool PostgreSQL/PostGIS (`src/server/db/pgPool.ts`), migrador SQL automático (`src/server/db/migrator.ts`, `db/migrations/001_sprint1_postgis_canonical_and_security.sql`), 5 repositórios transacionais em `EPSG:3763` (`src/server/db/repositories/*`) e `firestore.rules` limitadas à identidade Firebase Auth (`/users/{userId}`).
2. **`FS3-002` (5 SP — Concluído):** Routers `sprint5PlatformRouter.ts` e `sprint6PlatformRouter.ts` extintos; criados `cadastreCascadeRouter`, `aiVisionRouter`, `escrowBillingRouter`, `communityChipperRouter` e `gdprAccountRouter`; `apiV1Router.ts` reduzido a **70 linhas** (`< 120`).
3. **`FS3-003` (5 SP — Concluído):** `geminiAndOllamaService.ts` decomposto em 5 módulos em `src/server/services/ai/`, com isolamento `<untrusted_user_data>`, validação Zod JSON Schema e allowlist imutável Ollama (`gemma3:4b`, `qwen3:4b`, `glm-ocr:q8_0`) sem auto-pull.
4. **`FS3-004` (5 SP — Concluído):** Rota `POST /api/v1/webhooks/stripe` com `express.raw({ type: 'application/json' })` montada antes de `express.json()` em `server.ts` (< 150 linhas), tabela `stripe_webhook_events`, API Keys B2B/B2G com hash SHA-256, scopes (`insurtech:underwrite`, `b2g:dico:<dico>`), rate-limit dedicado e auditoria.
5. **`FS3-006` (3 SP — Concluído):** `authenticatedApiClient.ts` com retry automático único em `401` (`getIdToken(true)`), `Idempotency-Key` UUIDv4 em `POST`/`PUT`/`PATCH`/`DELETE`, proteção CSRF `X-Requested-With: FaixaSegura-SPA`, migração integral das vistas e regra AST em `eslint.config.mjs`.
6. **`FS3-007` (2 SP — Concluído):** `src/data/portugalParishesByDico.ts` (90 KB) eliminado; consumo exclusivo via `/data/parishes-by-dico.json`.
7. **`FS3-008` (8 SP — Concluído):** `MapZonesView.tsx`, `CertifyQuotesView.tsx`, `UserManagementView.tsx` e `App.tsx` fatiados em subcomponentes modulares carregados por `React.lazy()`, mantendo o chunk JS inicial **< 180 KB gzipped**.
8. **`FS3-019` (3 SP — Concluído):** Modo Quiosque Junta (`?mode=junta` / `PARISH_KIOSK`) 100% volátil em RAM (`sessionMemoryOnly`), limpeza automática em `afterprint` e temporizador regressivo de inatividade de **90 segundos**.
9. **`FS3-025` (3 SP — Concluído):** Zero grupos de vizinhos ou descontos simulados (`0%` desconto quando existem `< 2` parcelas reais num raio de 1 km + CTA transparente Diretiva Omnibus).
10. **`FS3-026` (3 SP — Concluído):** `ChipperDayCoordinatorCard.tsx` distingue estritamente Juntas Aderentes com protocolo GTF confirmado de Freguesias Sem Protocolo, com alerta preventivo contra deposição de mato seco na berma.
11. **`FS3-028` (3 SP — Concluído):** `seedCatalog.ts` removido de todos os imports estáticos de produção e carregado apenas dinamicamente quando `?sandbox=demo` está ativo.

---

## Tabela Completa de Referência (66 Tickets)

| Ticket | Sprint | Prioridade | SP | Estado | Ficheiros / Módulo Principal |
| :--- | :---: | :--- | :---: | :--- | :--- |
| **FS3-001** | Sprint 1 | Blocker (P0) | 8 | ✅ Concluído | `src/server/db/*`, `src/server/repositories/*`, `firestore.rules` |
| **FS3-002** | Sprint 1 | Critical (P0) | 5 | ✅ Concluído | `src/server/routes/apiV1Router.ts` + 5 routers de domínio |
| **FS3-003** | Sprint 1 | Critical (P0) | 5 | ✅ Concluído | `src/server/services/ai/*` (5 módulos) + `geminiAndOllamaService.ts` |
| **FS3-004** | Sprint 1 | Critical (P0) | 5 | ✅ Concluído | `server.ts`, `stripeConnectEscrowService.ts`, `insurtechApiRouter.ts`, `gtfB2gRouter.ts` |
| **FS3-005** | Sprint 2 | High (P1) | 3 | 📋 Planeado | `Dockerfile`, `vite.config.ts`, `src/server/middlewares/security.ts` |
| **FS3-006** | Sprint 1 | High (P1) | 3 | ✅ Concluído | `src/lib/authenticatedApiClient.ts`, `eslint.config.mjs`, vistas cliente |
| **FS3-007** | Sprint 1 | Blocker (P0) | 2 | ✅ Concluído | `public/data/parishes-by-dico.json`, `src/data/portugalAdminCatalog.ts` |
| **FS3-008** | Sprint 1 | Critical (P0) | 8 | ✅ Concluído | `src/components/map/*`, `certify/*`, `user/*`, `shell/*`, `src/App.tsx` |
| **FS3-009** | Sprint 2 | High (P1) | 5 | 📋 Planeado | `src/lib/orthophotoInferenceService.ts`, `src/workers/spatialCv.worker.ts` |
| **FS3-010** | Sprint 2 | High (P1) | 3 | 📋 Planeado | `src/server/middlewares/singleflightAndCache.ts`, `docker-compose.yml` |
| **FS3-011** | Sprint 3 | High (P1) | 5 | 📋 Planeado | `src/server/routes/parcelsSpatialRouter.ts`, `MapZonesView.tsx` |
| **FS3-012** | Sprint 3 | Medium (P2) | 3 | 📋 Planeado | `src/lib/offlineStorage.ts`, `src/lib/offlineTileCache.ts` |
| **FS3-013** | Sprint 2 | Blocker (P0) | 5 | 📋 Planeado | `src/lib/vectorContextIngestor.ts`, `src/lib/spatialEngine.ts` |
| **FS3-014** | Sprint 2 | Critical (P0) | 5 | 📋 Planeado | `src/lib/pirRules.ts`, `src/lib/spatialEngine.ts` |
| **FS3-015** | Sprint 2 | High (P1) | 5 | 📋 Planeado | `src/lib/externalGeoConnectors.ts`, `hazardsAndGeoRuntime.ts` |
| **FS3-016** | Sprint 2 | High (P1) | 5 | 📋 Planeado | `src/lib/bupiImporter.ts`, `parcelsSpatialRouter.ts` |
| **FS3-017** | Sprint 3 | High (P1) | 3 | 📋 Planeado | `src/lib/sentinel2CdseConnector.ts`, `src/lib/pirTrendEngine.ts` |
| **FS3-018** | Sprint 4 | Medium (P2) | 3 | 📋 Planeado | `src/server/services/gdprComplianceService.ts` |
| **FS3-019** | Sprint 1 | Blocker (P0) | 3 | ✅ Concluído | `src/components/ParishDeskKioskView.tsx`, `src/lib/appShellMode.ts` |
| **FS3-020** | Sprint 3 | High (P1) | 3 | 📋 Planeado | `src/components/HousePerimeterXrayPanel.tsx` |
| **FS3-021** | Sprint 4 | High (P1) | 3 | 📋 Planeado | `src/components/StripeEscrowCheckoutCard.tsx` |
| **FS3-022** | Sprint 3 | Medium (P2) | 3 | 📋 Planeado | `src/components/UserHistoryModal.tsx`, `AccountGdprAndAuditPanel.tsx` |
| **FS3-023** | Sprint 4 | Medium (P2) | 3 | 📋 Planeado | `src/server/services/municipalSsrSeo.ts`, `MunicipalSeoPageView.tsx` |
| **FS3-024** | Sprint 4 | Medium (P2) | 3 | 📋 Planeado | `public/push-sw.js`, `src/hooks/usePWAInstall.ts` |
| **FS3-025** | Sprint 1 | Critical (P0) | 3 | ✅ Concluído | `src/lib/villageGroupBuyEngine.ts`, `NeighborhoodGroupBuyCard.tsx` |
| **FS3-026** | Sprint 1 | High (P1) | 3 | ✅ Concluído | `src/components/ChipperDayCoordinatorCard.tsx` |
| **FS3-027** | Sprint 4 | Critical (P0) | 5 | 📋 Planeado | `src/server/services/stripeConnectEscrowService.ts` |
| **FS3-028** | Sprint 1 | High (P1) | 3 | ✅ Concluído | `src/App.tsx`, `GtfMunicipalPortalView.tsx`, `ProvidersGuardianView.tsx` |
| **FS3-029** | Sprint 4 | High (P1) | 3 | 📋 Planeado | `src/components/LegalRagAssistantCard.tsx`, `gtfAndLegalRagAiService.ts` |
| **FS3-030** | Sprint 3 | Medium (P2) | 2 | 📋 Planeado | `src/lib/sentinel2CdseConnector.ts`, `PirSoilTrendPanel.tsx` |
| **FS3-031** | Sprint 2 | Blocker (P0) | 8 | 📋 Planeado | `cadastreCascadeRouter.ts`, `ParcelCascadeToolbar.tsx`, PostGIS |
| **FS3-032** | Sprint 2 | High (P1) | 5 | 📋 Planeado | `src/lib/ptProjections.ts`, `src/lib/bupiImporter.ts` |
| **FS3-033** | Sprint 5 | High (P1) | 5 | 📋 Planeado | `CertificateIssueSubTab.tsx`, `HomeHardeningAndResilientFloraPanel.tsx` |
| **FS3-034** | Sprint 4 | High (P1) | 5 | 📋 Planeado | `src/server/services/stripeConnectEscrowService.ts` |
| **FS3-035** | Sprint 5 | Medium (P2) | 3 | 📋 Planeado | `src/components/TodayCockpitView.tsx`, `useRealtimeHazards.ts` |
| **FS3-036** | Sprint 5 | Medium (P2) | 5 | 📋 Planeado | `src/lib/pdfTemplates.ts`, `CertifyQuotesView.tsx` |
| **FS3-037** | Sprint 2 | High (P1) | 5 | 📋 Planeado | `src/lib/externalGeoConnectors.ts`, `db/schema_postgis.sql` |
| **FS3-038** | Sprint 3 | High (P1) | 5 | 📋 Planeado | `src/lib/officialAlertsIngestor.ts`, `parcelHazardMonitor.ts` |
| **FS3-039** | Sprint 5 | Medium (P2) | 3 | 📋 Planeado | `src/lib/officialAlertsIngestor.ts`, `TodayCockpitView.tsx` |
| **FS3-040** | Sprint 5 | Medium (P2) | 3 | 📋 Planeado | `src/lib/vectorContextIngestor.ts`, `communityChipperRouter.ts` |
| **FS3-041** | Sprint 3 | High (P1) | 5 | 📋 Planeado | `src/lib/vectorContextIngestor.ts`, `src/lib/spatialEngine.ts` |
| **FS3-042** | Sprint 3 | Medium (P2) | 3 | 📋 Planeado | `src/lib/externalGeoConnectors.ts`, `MapZonesView.tsx` |
| **FS3-043** | Sprint 3 | Blocker (P0) | 8 | 📋 Planeado | `hazardsAndGeoRuntime.ts`, `orthophotoInferenceService.ts` |
| **FS3-044** | Sprint 4 | High (P1) | 5 | 📋 Planeado | `CadernetaHybridExtractorCard.tsx`, `cadernetaOcrService.ts` |
| **FS3-045** | Sprint 3 | High (P1) | 5 | 📋 Planeado | `src/lib/orthophotoCvPipeline.ts`, `src/lib/spatialEngine.ts` |
| **FS3-046** | Sprint 3 | High (P1) | 5 | 📋 Planeado | `src/lib/spatialEngine.ts`, `src/lib/orthophotoCvPipeline.ts` |
| **FS3-047** | Sprint 4 | Medium (P2) | 5 | 📋 Planeado | `beforeAfterAuditAiService.ts`, `BeforeAfterCurtainSlider.tsx` |
| **FS3-048** | Sprint 5 | Medium (P2) | 3 | 📋 Planeado | `SpeciesScannerModal.tsx`, `homeHardeningAndFloraEngine.ts` |
| **FS3-049** | Sprint 5 | High (P1) | 5 | 📋 Planeado | `NeighborhoodGroupBuyCard.tsx`, `MunicipalSeoPageView.tsx` |
| **FS3-050** | Sprint 5 | High (P1) | 5 | 📋 Planeado | `FieldBoundaryWalkerModal.tsx`, `CertifyQuotesView.tsx` |
| **FS3-051** | Sprint 5 | High (P1) | 3 | 📋 Planeado | `PublicWebviewHomepage.tsx`, `LegalRagAssistantCard.tsx` |
| **FS3-052** | Sprint 6 | Medium (P2) | 3 | 📋 Planeado | `MapZonesView.tsx`, `HomeHardeningAndResilientFloraPanel.tsx` |
| **FS3-053** | Sprint 6 | Low (P3) | 3 | 📋 Planeado | `QuotesEscrowSubTab.tsx`, `ChipperDayCoordinatorCard.tsx` |
| **FS3-054** | Sprint 6 | Low (P3) | 2 | 📋 Planeado | `CertificateIssueSubTab.tsx`, `src/lib/pdfTemplates.ts` |
| **FS3-055** | Sprint 5 | High (P1) | 5 | 📋 Planeado | `src/server/routes/insurtechApiRouter.ts` |
| **FS3-056** | Sprint 5 | Medium (P2) | 5 | 📋 Planeado | `src/server/routes/gtfB2gRouter.ts`, `db/schema_postgis.sql` |
| **FS3-057** | Sprint 4 | High (P1) | 3 | 📋 Planeado | `src/lib/pirRules.ts`, `hazardsAndGeoRuntime.ts` |
| **FS3-058** | Sprint 6 | Medium (P2) | 5 | 📋 Planeado | `src/lib/parcelHazardMonitor.ts`, `sentinel2CdseConnector.ts` |
| **FS3-059** | Sprint 6 | Medium (P2) | 3 | 📋 Planeado | `src/server/routes/certificatesMarketplaceRouter.ts` |
| **FS3-060** | Sprint 6 | Low (P3) | 5 | 📋 Planeado | `src/server/routes/gtfB2gRouter.ts` |
| **FS3-061** | Sprint 6 | High (P1) | 5 | 📋 Planeado | `src/lib/orthophotoCvPipeline.ts`, `src/lib/spatialEngine.ts` |
| **FS3-062** | Sprint 6 | High (P1) | 5 | 📋 Planeado | `HousePerimeterXrayPanel.tsx`, `perimeterAndSpeciesAiService.ts` |
| **FS3-063** | Sprint 6 | Medium (P2) | 5 | 📋 Planeado | `src/lib/pirTrendEngine.ts`, `sentinel2CdseConnector.ts` |
| **FS3-064** | Sprint 6 | Medium (P2) | 5 | 📋 Planeado | `src/lib/parcelHazardMonitor.ts`, `externalGeoConnectors.ts` |
| **FS3-065** | Sprint 6 | Medium (P2) | 5 | 📋 Planeado | `GtfMunicipalPortalView.tsx`, `gtfB2gRouter.ts` |
| **FS3-066** | Sprint 6 | Low (P3) | 3 | 📋 Planeado | `QuotesEscrowSubTab.tsx`, `cadernetaOcrService.ts` |
