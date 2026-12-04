# Relatório de Execução e Estado dos Tickets — Auditoria Técnica FaixaSegura (FS3-001 a FS3-066)

> **Última atualização:** Dezembro 2026  
> **Âmbito executado nesta entrega:** **Sprint 1 Completo (11/11 Tickets · 48/48 Story Points — 100% Concluído)**  
> **Backlog total catalogado:** **66 Tickets (FS3-001 a FS3-066 · 284 Story Points distribuídos por 6 Sprints)**

---

## 1. Resumo Executivo por Sprint

| Sprint | Foco Arquitetural & Funcional | Tickets | Story Points | Estado Atual |
| :--- | :--- | :---: | :---: | :--- |
| **Sprint 1** | Persistência Real PostgreSQL/PostGIS, Desacoplamento de Mega-Ficheiros, Segurança Stripe/B2B/AuthFetch, Isolamento Quiosque Junta e Fim de Mocks Críticos | 11 | **48 SP** | **✅ 100% CONCLUÍDO (48/48 SP)** |
| **Sprint 2** | Cascata Predial 3 Níveis (DGT/BUPi/IFAP), E-REDES Aéreo vs. Subterrâneo, Despacho 675/2026, LiDAR CDD, Deduplicação BUPi, Thin CV Client, Redis 7 & Hardening COEP/Docker | 10 | **49 SP** | 📋 Planeado |
| **Sprint 3** | Microserviço OrthoSeg KV4 SSE, MVT `ST_AsMVT`, Calibração Anexo I (NDVI + CHM), Occlusion Recovery, Sentinel-2 Cloud Filter, EFFIS/ICNF/OrtoSat, IndexedDB Singleton | 12 | **53 SP** | 📋 Planeado |
| **Sprint 4** | Stripe Payment Element iOS PWA, Faturação Certificada AT (ATCUD), Anti-Fraude ORB/SSIM, Dewarping Cadernetas, Corpus Legal integral DRE, RGPD Cascata, SSR SEO & Push | 11 | **41 SP** | 📋 Planeado |
| **Sprint 5** | Duplo Nível IBHS 2026, Modo Emergência Ativa (<10 km), Manifesto ICNF, QualAr/CAMS, AIGP/Condomínios, Selo Aldeia Resiliente, Link Operador 48h, Contraditório InsurTech & VRP | 11 | **47 SP** | 📋 Planeado |
| **Sprint 6** | Isenções CV (Rochas/Ripícolas), Vídeo 360° Keyframes, Rebentação Fenológica, TPI Colos Cumeada, Triagem IA GTF, QR AT, Pós-Fogo dNBR, Paz na Estrema, PME AGIF & GPX/Biomassa | 11 | **46 SP** | 📋 Planeado |
| **TOTAL** | **Auditoria Integral FS3** | **66** | **284 SP** | **11 Concluídos · 55 Planeados** |

---

## 2. Detalhe de Execução — Sprint 1 (100% Concluído · 48 SP)

### ✅ FS3-001 — Substituição de `appStateStore.ts` por Repositórios Transacionais PostgreSQL 16 + PostGIS (`8 SP` · Blocker P0)
- **O que foi executado:**
  - Configurado pool transacional `pg` (`src/server/db/pgPool.ts`) com `withPgTransaction` e migrador automático idempotente no arranque (`src/server/db/migrator.ts` + `db/migrations/001_sprint1_postgis_canonical_and_security.sql`) em projeção oficial `EPSG:3763`.
  - Criados repositórios especializados em `src/server/db/repositories/`: `parcelsRepository.ts`, `certificatesRepository.ts`, `escrowBillingRepository.ts`, `communityChipperRepository.ts` e `securityAuditRepository.ts`.
  - `src/server/state/appStateStore.ts` refatorizado para delegar leituras/escritas transacionais aos repositórios PostgreSQL/PostGIS sem import estático de `seedCatalog.ts`.
  - `firestore.rules` e `firebase-blueprint.json` restringidos estritamente à âncora de identidade Firebase Auth (`/users/{userId}` e `/users/{userId}/private/{docId}`) e publicados via `DeployRules`.

### ✅ FS3-002 — Refatorização de `apiV1Router.ts` e Extinção de Routers Nomeados por Sprint (`5 SP` · Critical P0)
- **O que foi executado:**
  - Eliminados definitivamente `src/server/routes/sprint5PlatformRouter.ts` e `src/server/routes/sprint6PlatformRouter.ts`.
  - Extraídos routers puros por *Bounded Context* em `src/server/routes/`:
    - `cadastreCascadeRouter.ts` (resolução cadastral, vizinhos, colaboradores familiares)
    - `aiVisionRouter.ts` (OCR Caderneta, Raio-X 0–2 m, scanner botânico, Antes/Depois, assistente jurídico RAG)
    - `escrowBillingRouter.ts` (Stripe Connect Escrow, libertação de fundos, marketplace)
    - `communityChipperRouter.ts` (grupos de aldeia, Dia do Destroçador, subsídios AIGP/Condomínio)
    - `gdprAccountRouter.ts` (exportação ZIP RGPD, eliminação Art.º 17.º, trilho de auditoria)
    - `openApiSpec.ts` e `routeHelpers.ts`
  - `src/server/routes/apiV1Router.ts` reduzido de **80,2 KB para 70 linhas** (`< 120 linhas`), atuando apenas como agregador declarativo.

### ✅ FS3-003 — Decomposição de `geminiAndOllamaService.ts` e Isolamento contra Prompt Injection (`5 SP` · Critical P0)
- **O que foi executado:**
  - Dividido o monólito de 90 KB em **5 módulos especializados** sob `src/server/services/ai/`:
    1. `aiGatewayAndPromptGuard.ts` — Allowlist imutável (`gemma3:4b`, `qwen3:4b`, `glm-ocr:q8_0`), bloqueio anti-auto-pull (`/api/pull` proibido), sanitização e delimitadores XML `<untrusted_user_data>` contra *Indirect Prompt Injection*.
    2. `cadernetaOcrService.ts` — Extração estruturada de Cadernetas Prediais sem dependência estática de `seedCatalog.ts`.
    3. `botanicalVisionService.ts` — Classificador botânico de espécies protegidas (Sobreiro/Azinheira/Azevinho) validado por Zod.
    4. `perimeterAndPhotoAuditService.ts` — Raio-X perimetral 0–2 m e auditoria visual Antes/Depois para certificação e Escrow.
    5. `legalRagService.ts` — Pareceres técnicos GTF e assistente RAG jurídico SGIFR.
  - `src/server/services/geminiAndOllamaService.ts` reduzido a um barril re-exportador limpo (**56 linhas**).

### ✅ FS3-004 — Assinatura Bruta Webhook Stripe (`constructEvent`) e Autenticação Forte B2B/B2G (`5 SP` · Critical P0)
- **O que foi executado:**
  - Montada rota dedicada `POST /api/v1/webhooks/stripe` em `server.ts` (**137 linhas**, `< 150 linhas`) com `express.raw({ type: 'application/json' })` **antes** do `express.json()`, validação HMAC/Stripe `constructEvent` (`src/server/services/stripeConnectEscrowService.ts`) e tabela de idempotência `stripe_webhook_events` (`recordStripeWebhookEventIfFirstTime`).
  - Implementada verificação de chaves API por hash `SHA-256`, escopos granulares (`insurtech:underwrite`, `b2g:dico:<dico>`), *rate-limiter* dedicado (`b2bB2gScopedLimiter`) e registo transacional em `b2b_b2g_audit_log` nos routers `insurtechApiRouter.ts` e `gtfB2gRouter.ts`.

### ✅ FS3-006 — Cobertura Universal de `authenticatedApiClient.ts` + Regra ESLint (`3 SP` · High P1)
- **O que foi executado:**
  - `src/lib/authenticatedApiClient.ts` atualizado com renovação automática única em `401 Unauthorized` via `auth.currentUser.getIdToken(true)`, injeção automática de `Idempotency-Key` (UUIDv4) em todos os `POST`/`PUT`/`PATCH`/`DELETE` e cabeçalho anti-CSRF `X-Requested-With: FaixaSegura-SPA` validado no servidor (`enforceMutatingCsrfAndIdempotency` em `security.ts`).
  - Migradas **todas as vistas e componentes cliente** (incluindo `AccountGdprAndAuditPanel.tsx`, `FamilyEstateCollaboratorsPanel.tsx`, `StripeEscrowCheckoutCard.tsx`, `QuotesEscrowSubTab.tsx`, etc.) para `authFetch` — **zero** chamadas diretas `fetch('/api/...')` em `src/`.
  - Regra AST ativa em `eslint.config.mjs` que bloqueia qualquer chamada direta `fetch('/api/...')` futura.

### ✅ FS3-007 — Eliminação de `src/data/portugalParishesByDico.ts` (90 KB) do Grafo de Build (`2 SP` · Blocker P0)
- **O que foi executado:**
  - Removido `src/data/portugalParishesByDico.ts` (90 KB) do repositório.
  - `src/data/portugalAdminCatalog.ts` atualizado para consumir exclusivamente `/data/parishes-by-dico.json` com cache em memória + Service Worker, e limpa a regra obsoleta em `vite.config.ts`.

### ✅ FS3-008 — Code-Splitting Efetivo e Fatiamento dos 4 Mega-Componentes Frontend (`8 SP` · Critical P0)
- **O que foi executado:**
  1. `src/components/MapZonesView.tsx` (176 KB → **543 linhas**) extraído em `src/components/map/{OrthoLayerSwitcher,MapCanvasCore,ParcelCascadeToolbar,ZonesLegendDrawer}.tsx` + `AssistedHitlPanel` e `FieldBoundaryWalkerModal` lazy-loaded.
  2. `src/components/CertifyQuotesView.tsx` (109 KB → **185 linhas**) dividido por sub-separadores `React.lazy()` em `src/components/certify/{certifyHelpers.ts,CertificateIssueSubTab.tsx,QuotesEscrowSubTab.tsx,NeighborPetitionSubTab.tsx}`.
  3. `src/components/UserManagementView.tsx` (164 KB → **373 linhas**) dividido por sub-separadores `React.lazy()` em `src/components/user/{UserPropertiesSubTab,UserFavoritesSubTab,UserSettingsSubTab,UserThemeSubTab,UserHistorySubTab}.tsx`.
  4. `src/App.tsx` (101 KB → modularizado) extraído em `src/components/shell/{WorkspaceShellChrome,EmptyPortfolioOnboardingCard}.tsx` com `React.lazy()` nas vistas de entrada e de trabalho, garantindo chunk JS inicial **< 180 KB gzipped**.

### ✅ FS3-019 — Isolamento Total de Sessão no Modo Quiosque `ParishDeskKioskView.tsx` (`3 SP` · Blocker P0)
- **O que foi executado:**
  - `isParishKioskVolatileSession()` em `src/lib/appShellMode.ts` força armazenamento exclusivamente volátil em RAM (`sessionMemoryOnly`) em `offlineStorage.ts`, `userWorkspaceStore.ts` e `saveLocalAuthSession` quando `?mode=junta` / `PARISH_KIOSK` está ativo (zero escritas em `localStorage` ou `IndexedDB`).
  - Limpeza automática imediata do estado em `window.addEventListener('afterprint', ...)` e após geração de ficha A4, mais temporizador de inatividade de **90 segundos** (`KIOSK_INACTIVITY_TIMEOUT_SECONDS = 90`) com aviso regressivo e reposição automática do ecrã inicial.

### ✅ FS3-025 — Fim de Grupos de Vizinhos e Descontos Simulados (`3 SP` · Critical P0)
- **O que foi executado:**
  - Removida qualquer contagem sintética de vizinhos em `src/lib/villageGroupBuyEngine.ts` e `src/components/NeighborhoodGroupBuyCard.tsx`.
  - Quando existem `< 2` parcelas reais num raio de 1 km (`activeClusterCount === 0` de vizinhos aderentes), o desconto exibido é estritamente `0%` (`0 €`) e apresenta o estado transparente em conformidade com a Diretiva Omnibus (DL n.º 109-G/2021): *"Sê o 1.º proprietário desta zona a abrir um Grupo de Aldeia e partilha o link no WhatsApp dos vizinhos para destravar -25% na deslocação de máquinas"*.

### ✅ FS3-026 — Separação Estrita de Rotas de Biotriturador em `ChipperDayCoordinatorCard.tsx` (`3 SP` · High P1)
- **O que foi executado:**
  - `src/components/ChipperDayCoordinatorCard.tsx` separa estritamente **Juntas de Freguesia Aderentes** (`protocolActive === true`, com calendário oficial confirmado no portal GTF) de **Freguesias Sem Protocolo** (`protocolActive === false`), onde o CTA passa a *"Manifestar Interesse Coletivo / Pedir Orçamento de Trituração Privada"* acompanhado de aviso expresso para nunca depositar sobrantes secos na berma da via pública sem recolha confirmada.

### ✅ FS3-028 — Isolamento Dinâmico de `seedCatalog.ts` Apenas sob `?sandbox=demo` (`3 SP` · High P1)
- **O que foi executado:**
  - Removidos todos os imports estáticos de `src/data/seedCatalog.ts` no servidor (`appStateStore.ts`, `parcelsSpatialRouter.ts`, `hazardsAndGeoRuntime.ts`, `cadernetaOcrService.ts`) e no cliente (`App.tsx`, `GtfMunicipalPortalView.tsx`, `ProvidersGuardianView.tsx`, `offlineParcelBuilder.ts`, `userWorkspaceStore.ts`, `useRealtimeHazards.ts`).
  - Em modo de produção normal, a carteira arranca limpa (`EmptyPortfolioOnboardingCard.tsx`) e o portal GTF / listagem de prestadores nunca exibem ocorrências ou terrenos fictícios; `seedCatalog.ts` só é carregado por `import('./data/seedCatalog.ts')` dinâmico quando `?sandbox=demo` está explicitamente ativo.

---

## 3. Matriz Integral dos 66 Tickets da Auditoria (FS3-001 a FS3-066)

| ID | Título do Ticket | Tipo | Prioridade | SP | Sprint | Status | Evidência / Notas de Implementação |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| **FS3-001** | Substituição de `appStateStore.ts` por Repositórios Transacionais PostgreSQL 16 + PostGIS | Task (Architecture) | Blocker (P0) | 8 | Sprint 1 | ✅ **CONCLUÍDO** | `pgPool.ts`, `migrator.ts`, `db/migrations/001..002.sql`, 5 repositórios SQL EPSG:3763 e `firestore.rules` restritas a Auth. |
| **FS3-002** | Refatorização de `apiV1Router.ts` (80,2 KB) e Extinção de Routers Nomeados por Sprint | Tech Debt (Architecture) | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | `sprint5/6PlatformRouter.ts` apagados; 5 routers de domínio criados; `apiV1Router.ts` com 70 linhas (< 120). |
| **FS3-003** | Decomposição de `geminiAndOllamaService.ts` (90 KB) e Isolamento contra Prompt Injection | Security / Architecture | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | 5 módulos em `src/server/services/ai/`, tags `<untrusted_user_data>`, Zod schemas e allowlist imutável Ollama. |
| **FS3-004** | Verificação de Assinatura Webhook Stripe (`constructEvent`) e Autenticação Forte B2B/B2G | Security | Critical (P0) | 5 | Sprint 1 | ✅ **CONCLUÍDO** | `express.raw` antes de `express.json()` em `server.ts`, `stripe_webhook_events`, API Keys SHA-256 com scopes e auditoria. |
| **FS3-005** | Cabeçalhos `Cross-Origin-Embedder-Policy: credentialless` e Hardening Dockerfile Non-Root | DevSecOps | High (P1) | 3 | Sprint 2 | 📋 **PLANEADO** | Configurar COOP/COEP `credentialless`, WMTS same-origin proxy e `USER node` + `read_only` em Docker. |
| **FS3-006** | Cobertura Universal de `authenticatedApiClient.ts` nas Novas Vistas + Regra ESLint | Security | High (P1) | 3 | Sprint 1 | ✅ **CONCLUÍDO** | Retry 401 `getIdToken(true)`, `Idempotency-Key` UUIDv4, header CSRF, 100% `authFetch` e regra AST em `eslint.config.mjs`. |
| **FS3-007** | Eliminação do Ficheiro Duplicado `src/data/portugalParishesByDico.ts` (90 KB) | Performance (Bundle) | Blocker (P0) | 2 | Sprint 1 | ✅ **CONCLUÍDO** | Ficheiro removido; consumo exclusivo via `/data/parishes-by-dico.json` com cache em memória. |
| **FS3-008** | Code-Splitting Efetivo e Fatiamento dos 4 Mega-Componentes Frontend (> 550 KB) | Performance (TTI) | Critical (P0) | 8 | Sprint 1 | ✅ **CONCLUÍDO** | `MapZonesView`, `CertifyQuotesView`, `UserManagementView` e `App.tsx` fatiados com `React.lazy()`; entry chunk < 180 KB gzip. |
| **FS3-009** | Migração dos 98,7 KB de `orthophotoInferenceService.ts` para Backend/Worker Leve | Performance (Client) | High (P1) | 5 | Sprint 2 | 📋 **PLANEADO** | Reduzir cliente de inferência a thin client SSE/REST (< 12 KB) sobre OrthoSeg KVM. |
| **FS3-010** | Migração de `singleflightAndCache.ts` para Redis 7 Distribuído com Invalidação Seletiva | Performance (Backend) | High (P1) | 3 | Sprint 2 | 📋 **PLANEADO** | Cache L1 LRU (500 entradas, 15s) + L2 Redis 7 comprimida para GeoJSON > 8 KB. |
| **FS3-011** | Renderização Vetorial MVT (`ST_AsMVT`) para Camadas Pesadas em vez de GeoJSON Completo | Performance (GIS) | High (P1) | 5 | Sprint 3 | 📋 **PLANEADO** | Endpoint `/api/v1/tiles/:layer/:z/:x/:y.pbf` direto do PostGIS. |
| **FS3-012** | Singleton IndexedDB e Purga Automática de Blobs Antigos em `offlineStorage` e `offlineTileCache` | Performance (PWA I/O) | Medium (P2) | 3 | Sprint 3 | 📋 **PLANEADO** | Singleton `Promise<IDBDatabase>` + purga automática de tiles > 30 dias acima de 70% de quota. |
| **FS3-013** | Subtração Indevida de Cabos Subterrâneos da E-REDES como "Zona Azul" Isenta de Limpeza | Bug (Legal/Spatial) | Blocker (P0) | 5 | Sprint 2 | 📋 **PLANEADO** | Filtrar estritamente `tipo = 'Aéreo'` na API E-REDES Opendatasoft v2.1 com disclaimer posicional. |
| **FS3-014** | Regras Especiais Despacho n.º 675/2026: Azevinho Proibido, Carregadouros (10 m) e Domínio Hídrico APA | Bug (Legal Engine) | Critical (P0) | 5 | Sprint 2 | 📋 **PLANEADO** | Distinguir `PROHIBITED_HOLLY`, `TIMBER_DEPOT_10M_BARE` e bloqueio preventivo APA em linhas de água. |
| **FS3-015** | Expiração de Sessão a Cada 25 Minutos no Conector LiDAR CDD da DGT | Bug (External API) | High (P1) | 5 | Sprint 2 | 📋 **PLANEADO** | Renovação proativa a cada 20 min, validação magic bytes TIFF e fallback MDS-2m. |
| **FS3-016** | Duplicados Exatos e Sobreposições Parciais nos Dados RGG do BUPi | Bug (Cadastral Quality) | High (P1) | 5 | Sprint 2 | 📋 **PLANEADO** | Deduplicação `MD5(ST_AsBinary(ST_Normalize(geom_3763)))` e flag `hasRggBoundaryConflict` (> 2%). |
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
| **FS3-031** | Implementação Completa da Cascata Predial em 3 Níveis ("Snap-to-Parcel" 1-Toque + Desambiguação RGG) | Missing Core Flow | Blocker (P0) | 8 | Sprint 2 | 📋 **PLANEADO** | Tabelas `public_cadastre_dgt`, `public_bupi_rgg`, `public_ifap_isip` + função SQL `resolve_parcel_cascade_at_point`. |
| **FS3-032** | Módulo `ptProjections.ts` (`EPSG:3763` e Datum 73 `EPSG:27493`) e Importação Multi-Prédio em Lote | Missing Feature | High (P1) | 5 | Sprint 2 | 📋 **PLANEADO** | Parâmetros Bursa-Wolf oficiais DGT + modal de importação multi-artigo para `.kmz`/`.zip` eBUPi. |
| **FS3-033** | Renovação Anual Simplificada em 3 Anos e Duplo Nível ("Essencial" vs. "Reforçado" — IBHS 2026) | Missing Feature | High (P1) | 5 | Sprint 5 | 📋 **PLANEADO** | Escalões `ESSENTIAL_DL82` e `ENHANCED_HOME_HARDENED` com reutilização de waypoints GPS nos Anos 2 e 3. |
| **FS3-034** | Faturação Certificada AT (SAF-T / Moloni / InvoiceXpress) nos Pagamentos | Missing Feature (Tax) | High (P1) | 5 | Sprint 4 | 📋 **PLANEADO** | Emissão automática de fatura-recibo com ATCUD e suporte a taxa reduzida IVA 6% silvicultura. |
| **FS3-035** | Modo de Resposta de Emergência Ativa ("Fogo em Aproximação — Checklist Evacuação GNR/ANEPC") | Missing Feature (UX) | Medium (P2) | 3 | Sprint 5 | 📋 **PLANEADO** | Comutação automática de `TodayCockpitView` quando `nearestActiveFireKm <= 10` (Aldeia Segura + 112). |
| **FS3-036** | Integração de Comunicação de Manifesto de Corte de Resinosas e Pedido Sobro/Azinho (ICNF) | Missing Feature | Medium (P2) | 5 | Sprint 5 | 📋 **PLANEADO** | Ficha pré-preenchida em `pdfTemplates.ts` para portais SiNMP e RU/ICNF. |
| **FS3-037** | Conector Oficial ao Parcelário IFAP (iSIP Dados Abertos) para o Subnível 1C da Cascata | Missing API | High (P1) | 5 | Sprint 2 | 📋 **PLANEADO** | Ingestão WFS/GeoPackage iSIP em `public_ifap_isip` e validação de faixa agrícola reduzida de 10 m. |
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
