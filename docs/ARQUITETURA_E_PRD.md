# FaixaSegura — Documento de Arquitetura Técnica, PRD Completo & Matriz de Rastreabilidade (2026 · v2.6.0)

> **Âmbito Legal e Territorial:** Decreto-Lei n.º 82/2021 (SGIFR, na redação consolidada do DL n.º 49/2023 e DL n.º 56/2025), **Despacho n.º 675/2026, de 21 de janeiro** (normas técnicas das 3 zonas de interface e Tabela do Anexo I), **Despacho n.º 3440/2026** (prorrogação do prazo nacional de gestão de combustível para **30 de junho de 2026**), **Decreto-Lei n.º 169/2001** (proteção de sobreiros e azinheiras) e **Lei n.º 54/2005** (Domínio Público Hídrico — 10 m APA). Cobertura integral dos **308 municípios e 3.092 freguesias de Portugal**.

---

## 1. Visão Executiva e Proposta de Valor

O **FaixaSegura (v2.6.0)** converte a complexidade jurídica, cartográfica, florestal e seguradora da gestão de combustível rural em Portugal numa **WebApp Mobile & Tablet-First (PWA Local-First)** de diagnóstico instantâneo ao centímetro, vigilância multiespectral 3D (Ortofotos DGT 25 cm RGB+NIR + LiDAR 50 cm + Copernicus Sentinel-2 L2A) e prova forense criptográfica independente (`Ed25519` + `RFC 3161 .tsr` + `SHA-256` + Passe `Apple/Google Wallet .pkpass`).

Responde diretamente às cinco necessidades críticas de proprietários, herdeiros, empreiteiros florestais, Juntas/Câmaras Municipais e seguradoras:
1. **"Quais os metros quadrados exatos que sou obrigado a limpar nas 3 zonas (0–2 m, 2–10 m, 10–50/100 m) — e o que pertence à E-REDES ('Zona Azul'), à APA (DPH 10 m) ou está isento?"**
2. **"Posso usar motorroçadora com lâmina metálica, motosserra ou fazer queima hoje ou no próximo sábado — e como escoo os sobrantes sem queimar ('Dia do Destroçador')?"**
3. **"Qual o volume 3D real de biomassa (m³/ton), a máquina adequada sem risco de capotamento, o preço justo de mercado (Portal BASE) e os subsídios públicos (AIGP/OIGP/Condomínio de Aldeia/Fundo Ambiental) a que tenho direito?"**
4. **"Como provo 100% offline à GNR/SEPNA, à Câmara Municipal e ao perito do seguro Multirriscos que limpei dentro do prazo legal (30 de junho de 2026) e que a minha habitação cumpre os 6 pontos estruturais 'Casa Resiliente'?"**
5. **"Como exijo vistoria e execução coerciva ao terreno vizinho em infração com pacote SIG imediato para o QGIS municipal?"**

---

## 2. Benchmark de Mercado: Comparação com Soluções Existentes

| Plataforma | Foco Principal | Pontos Fortes | Diferenciação Técnica FaixaSegura v2.6.0 |
| :--- | :--- | :--- | :--- |
| **App BUPi / GeoPortal eBUPi** *(Justiça / DGT)* | Georreferenciação gratuita de limites rústicos (RGG). | Dados abertos oficiais; adoção massiva em 2025–2026. | Não calcula faixas de 2m/10m/50m/100m, declive ou biomassa; no FaixaSegura funciona como fonte de importação direta (`GeoJSON`, `KML/KMZ`, `GML`, `DXF`, `SHP.zip`) e balcão sénior (`?mode=junta`). |
| **Queimas e Queimadas** *(ICNF)* | Registo obrigatório e autorização autárquica de queimas. | Canal administrativo vinculativo perante GNR e Câmaras. | FaixaSegura cobre maquinaria mecânica (fio de nylon vs. disco metálico), Regra dos 30s horária e alternativa comunitária sem fogo (*ChipperDay*). |
| **Fogos.pt / Fogos Agora PT** | Monitorização em tempo real de incêndios ativos ANEPC. | Rapidez exemplar em emergência reativa. | FaixaSegura atua antes (prevenção legal), durante (radar ANEPC + corredor Rothermel 300×300 m) e depois do fogo (relatório Sentinel-2 $\Delta\text{NBR}$ e alerta de erosão de cinzas). |
| **Tesselo / Overstory** *(B2B Enterprise)* | Monitorização satélite de biomassa para redes elétricas. | Elevada precisão multiespectral Sentinel-2. | Democratiza deteção Sentinel-2 ($\Delta\text{NDVI}$ + $\Delta\text{BSI}$) + LiDAR 50 cm para famílias, condomínios de aldeia e seguradoras. |
| **Fire Aside** *(EUA — Defensible Space)* | Inspeção digital de faixas defensivas para moradores e seguros. | Relatório fotográfico acionável para subscrição de risco. | Adaptado nativamente ao DL n.º 82/2021 + Despacho n.º 675/2026, com assinatura offline `Ed25519`, carimbo `RFC 3161` e API B2B InsurTech. |

---

## 3. Product Requirements Document (PRD) — 6 Pilares Funcionais Completos

### 3.1 Pilar 1: Raio-X Geométrico Booleano `EPSG:3763`, Relevo 3D & Bússola de Campo
- **Seleção e Onboarding Sem Fricção:** Inspeção em 1 toque nas coleções OGC da DGT (`cadastro`, `cos`, `crus`, `caop`), importação multi-formato BUPi (`RGG`), passeio perimetral GPS offline ou extração híbrida de **Caderneta Predial Rústica AT** (`< 10 ms` Regex + OCR VLM com redação automática de NIF).
- **Decomposição Booleana Exata em `ETRS89 / PT-TM06` (`EPSG:3763`):**
  - **Zona 1 — Interface Imediata (`0–2 m`):** Faixa inerte (`#E11D48`) medida de paredes exteriores, anexos e alpendres (com botão 1-toque **"Anexar Alpendre"**).
  - **Zona 2 — Interface Próxima (`2–10 m`):** Desbaste rigoroso (`#EA580C`), desramação 50% (`< 8 m`) / mín. `4 m` (`>= 8 m`), afastamento `> 4 m` (`10 m` pinheiro/eucalipto) e cálculo de sobreposição de ramos sobre telhados (`roofOverhangM2`).
  - **Zona 3 — Interface Alargada (`10–50 m` ou `10–100 m`):** Tabela do Anexo I do Despacho n.º 675/2026 (`#F59E0B`).
  - **Servidão de Terceiros — "Zona Azul" (`#06B6D4`):** Corredores `7–10 m` da **E-REDES** (MT/AT) e rede viária subtraídos automaticamente à área e orçamento do proprietário.
- **Perspetiva `3D Relevo` & Modelo Direcional Rothermel `300 × 300 m`:** Alerta de risco de capotamento de trator (`>= 25%` / `>= 40%`), eixo de cumeada/encosta dominante e **Corredor Topográfico Crítico** de efeito chaminé.
- **Modo "Walk-the-Line" GPS + Bússola:** Orientação no mato em ecrã inteiro com vibração háptica ao cruzar os `2 m`, `10 m` e `50 m`.

### 3.2 Pilar 2: Semáforo Operacional, Humidade do Solo & Coordenação Comunitária
- **Semáforo IPMA (`rcm` 1–5) + Regra dos 30s Horária + Planeador de 5 Dias (`.ics`):** Determina legalidade diária e janela matinal segura (`06h30–11h00`).
- **Série Hidrológica de 7 Dias:** Humidade do solo superficial (`0–7 cm`), zona radicular (`7–28 cm`) e défice de pressão de vapor (`VPD`) via ECMWF/IFS Open-Meteo.
- **Dia do Destroçador na Aldeia (*ChipperDay*):** Agregação comunitária por freguesia (`DICOFRE`); quando `>= 5` vizinhos sinalizam sobrantes junto ao portão, dispara rota conjunta de biotrituração evitando queimas e fumo.
- **Assistente Jurídico-Florestal *RAG-Grounded*:** Respostas fundamentadas com citações textuais exatas do DL n.º 82/2021, Despacho n.º 675/2026 e DL n.º 169/2001 (`pgvector` + FTS português).

### 3.3 Pilar 3: Visão Computacional 3D, Satélite Sentinel-2, Botânica & Pós-Incêndio
- **OrthoSeg KVM v2 (`RGB + NIR 25 cm` + `CHM LiDAR 50 cm`):** Segmentação de copas e edifícios com cache de mosaicos `200 × 200 m` em `EPSG:3763`, grafo R-Tree de continuidade de copas e *Active Learning* anonimizado (`cv_hitl_feedback` exportável em **COCO JSON** e **OGC GeoPackage** apenas mediante opt-in RGPD explícito).
- **Scanner Botânico IA (`SpeciesScannerModal`) & Guia de Flora Resiliente:** Protege Sobreiro, Azinheira e Azevinho (`INCONCLUSIVE_DO_NOT_CUT` abaixo de `75%` de confiança), sinaliza invasoras (Acácias, Háquea, Erva-das-pampas) e sugere espécies autóctones resilientes por zona climática.
- **Casa Resiliente (6 Pontos SGIFR/AGIF Nov 2026) & Raio-X 4 Cantos:** Auditoria estrutural da envolvente da habitação (`0–100` pontos, classes `A–D`, elegibilidade para desconto Multirriscos).
- **Corroboração Satélite de Limpeza ($\Delta\text{NDVI} \ge 0,18$ + subida $\Delta\text{BSI}$) & Relatório Pós-Incêndio ($\Delta\text{NBR}$):** Deteção remota orbital via Copernicus CDSE (com máscara de nuvens `SCL`) e dossier PDF pós-fogo com alerta de escorrência outonal de cinzas.

### 3.4 Pilar 4: Provas Criptográficas Forenses (`Ed25519` + `RFC 3161` + `.pkpass`)
- **Auto Digital de Conformidade Preventiva (PDF A4 de 2 Páginas):** Validação geométrica EXIF/GPS/Azimute antes da VLM, slider comparativo Antes/Depois, score "Casa Resiliente", selo de corroboração satélite, assinatura assimétrica **`Ed25519`** verificável 100% offline via JWKS (`/.well-known/faixasegura-jwks.json`) e carimbo temporal forense **`RFC 3161` (`.tsr`)** verificável com `openssl ts -verify`.
- **Passe Offline de Bolso (`.pkpass` + Lock-Screen PNG):** Acesso instantâneo sem rede móvel em fiscalizações da GNR/SEPNA.

### 3.5 Pilar 5: Orçamentação 3D, Subsídios Públicos & Marketplace *Escrow*
- **Boletim Técnico de Obra 3D:** Estima volume de biomassa (`m³` e `t`), acessibilidade pelo portão (`m`), classe de maquinaria, horas de trabalho e intervalo justo de mercado vs. risco de coima.
- **Elegibilidade Automática a Subsídios Públicos:** Cruzamento espacial com perímetros **AIGP**, **OIGP**, **Condomínio de Aldeia** e **Fundo Ambiental SGIFR**.
- **Marketplace Verificado, Portal BASE, Compras Coletivas & Stripe Connect *Escrow*:** Operadores validados (Módulo-11, CAE, ICNF, Seguro RC e contratos públicos **Portal BASE**), descontos coletivos `geohash6` + **`ST_ClusterDBSCAN(eps=1000m, minPoints=3)`**, e retenção de pagamento Stripe (`card`, `mb_way`, `multibanco`) libertada apenas após emissão do Auto `Ed25519`.

### 3.6 Pilar 6: Heranças Indivisas, Portal B2G GTF, API B2B InsurTech, Quiosque & SEO
- **Heranças Indivisas (`HEAD_OF_ESTATE` / `CO_HEIR` / `FAMILY_GUARDIAN`):** Gestão partilhada com convites assinados HMAC e aprovação conjunta de orçamentos.
- **Portal B2G Autárquico (`GTF`):** Fila de triagem espacial prioritária, mapa municipal anonimizado, geometria assinada (`?format=kml|geojson`) e pacote `.zip` nativo para **QGIS**.
- **API B2B InsurTech & Banca (`POST /api/v1/b2b/underwriting-score`):** Avaliação de risco de incêndio e conformidade mediante chave `X-B2B-Api-Key` e consentimento explícito do titular.
- **Modo Quiosque Sénior (`?mode=junta`) & SEO Municipal SSR (`/regras/:concelho/:freguesia`):** Balcão simplificado de 1 clique com folha A4 a cores para Juntas de Freguesia e páginas públicas indexáveis para todo o país.
- **Privacidade, Cadeia de Auditoria & Direitos RGPD (`Art.º 20.º` & `Art.º 17.º`):** Exportação integral de portabilidade em `.zip` (`/api/v1/account/gdpr-export.zip`), Direito ao Apagamento com revogação anónima de hashes (`HTTP 410 Gone`) e registo imutável encadeado `SHA-256`.

---

## 4. Arquitetura Técnica Modular (`src/server/` + PostGIS + `pgvector` + OpenAPI 3.1 v2.6.0)

- **`server.ts` (`< 150` linhas):** Bootstrap HTTP + WebSocket (`/ws/hazards`), captura `rawBody` para `Stripe-Signature`, cabeçalhos `Content-Security-Policy` estritos, publicação `/.well-known/faixasegura-jwks.json`, SSR de páginas municipais `/regras/...` e encerramento gracioso `SIGTERM`/`SIGINT`.
- **Routers por Domínio (`src/server/routes/`):** `parcelsSpatialRouter.ts`, `certificatesMarketplaceRouter.ts`, `gtfB2gRouter.ts`, `sprint5PlatformRouter.ts`, `sprint6PlatformRouter.ts`, `insurtechApiRouter.ts` e `apiV1Router.ts` (`/api/v1/openapi.json` v2.6.0).
- **Serviços Backend (`src/server/services/`):** `cryptoSigningService.ts` (`Ed25519` + `RFC 3161` + `.pkpass`), `geminiAndOllamaService.ts` (auditoria fotográfica, scanner botânico, extrator híbrido Caderneta AT, micro-perigos 4 cantos e RAG jurídico), `stripeConnectEscrowService.ts`, `providerVerificationService.ts`, `gdprComplianceService.ts`, `hazardsAndGeoRuntime.ts` e `municipalSsrSeo.ts`.
- **Esquema Relacional Geoespacial & Vetorial (`db/schema_postgis.sql`):** Tabelas `land_cover_zones` / `subdivided_land_cover_zones` (`ST_Subdivide`), `fire_hazard_zones` / `subdivided_hazard_zones`, `external_receptors`, `user_parcels` (com `zone_immediate_0_2m_geom`, `zone_near_2_10m_geom`, `zone_extended_10_50m_geom`), `compliance_certificates`, `neighbor_complaints`, `forestry_providers`, `quote_bids`, `escrow_milestones`, `lidar_chm_tiles_cache`, `orthoseg.processed_tiles`, `icnf_sgif_municipal_history`, `parcel_collaborators`, `stripe_escrow_charges`, `geohash6_group_buy_leads`, `cluster_quote_bundles`, `portal_base_forestry_contracts`, `gdpr_audit_log`, `revoked_certificate_hashes`, `cv_hitl_feedback`, `chipper_pickup_requests`, `aigp_official_perimeters`, `icnf_burnt_perimeters` e `sgifr_legal_rag_chunks` (`vector(768)` HNSW + GIN FTS).

---

## 5. Matriz de Rastreabilidade Integral — Auditoria (`FS-001`..`FS-066`) & Sprints 1 a 6

| Sprint | Tickets Originais (`FS-*`) & Execução (`FS2-*`) | Estado | Módulos Chave Verificados |
| :--- | :--- | :---: | :--- |
| **Sprint 1** *(Fundação, Segurança, Performance & EPSG:3763)* | `FS-001..003`, `FS-006..008`, `FS-013..014`, `FS-019`, `FS-025` | **100% Concluído** | `server.ts` (`<150` linhas), `src/server/*`, `urlSafety.ts`, `vite.config.ts` (`React.lazy` + `manualChunks`), WebP `<120 KB`/`<25 KB`, `booleanSpatialEngine.ts`, `pdfTemplates.ts` (`sanitizeWinAnsi`), `appShellMode.ts` |
| **Sprint 2** *(Motor Legal 675/2026, 30 Junho & Conectores PT)* | `FS-012`, `FS-015..017`, `FS-031..032`, `FS-037`, `FS-040..042` | **100% Concluído** | `spatialEngine.ts`, `pirRules.ts` (`2026-06-30`), `bupiImporter.ts`, `externalGeoConnectors.ts` (DGT 25cm RGB/NIR, OGC, E-REDES, APA/ICNF WFS + Circuit Breakers), `db/schema_postgis.sql` (`ST_Subdivide`, `ST_MakeValid`) |
| **Sprint 3** *(Visão 3D OrthoSeg + LiDAR 50cm & PWA Field-Ready)* | `FS-009..011`, `FS-020`, `FS-022..024`, `FS-038`, `FS-043..045` | **100% Concluído** | `orthophotoInferenceService.ts` (`/v2/analyze-area` + LiDAR CHM + R-Tree), `spatialCv.worker.ts`, `offlineTileCache.ts` (`200 MB` quota guard), `offlineStorage.ts` (`409` revision sync), `QrCertificateScannerModal.tsx` |
| **Sprint 4** *(Ed25519 Offline, Sentinel-2, VLM & GTF)* | `FS-004..005`, `FS-018`, `FS-021`, `FS-027..029`, `FS-033`, `FS-039`, `FS-046..047`, `FS-053` | **100% Concluído** | `cryptoSigningService.ts`, `qrVerification.ts`, `firestore.rules`, `sentinel2CdseConnector.ts`, `pirTrendEngine.ts`, `regionalIncidentsEngine.ts`, `BeforeAfterCurtainSlider.tsx`, `gtfB2gRouter.ts` |
| **Sprint 5** *(Marketplace B2B, Stripe Escrow, BASE, Heranças, SEO & RGPD)* | `FS-026`, `FS-030`, `FS-034..036`, `FS-049..050`, `FS-052`, `FS-054..056`, `FS-058..059` | **100% Concluído** | `stripeConnectEscrowService.ts`, `providerVerificationService.ts`, `villageGroupBuyEngine.ts` (`geohash6` + `ST_ClusterDBSCAN`), `FamilyEstateCollaboratorsPanel.tsx`, `FieldBoundaryWalkerModal.tsx`, `municipalSsrSeo.ts`, `gdprComplianceService.ts` |
| **Sprint 6** *(RFC 3161, Wallet, Casa Resiliente, Botânica, OCR, dNBR, 3D, RAG & Quiosque)* | `FS-048`, `FS-051`, `FS-057`, `FS-060..066` + `FS2-035..036`, `FS2-048..050`, `FS2-052..054`, `FS2-056..057`, `FS2-059`, `FS2-063..066` | **100% Concluído** | `sprint6PlatformRouter.ts`, `insurtechApiRouter.ts`, `HomeHardeningAndResilientFloraPanel.tsx`, `SpeciesScannerModal.tsx`, `CadernetaHybridExtractorCard.tsx`, `HousePerimeterXrayPanel.tsx`, `ChipperDayCoordinatorCard.tsx`, `LegalRagAssistantCard.tsx`, `ParishDeskKioskView.tsx` |
