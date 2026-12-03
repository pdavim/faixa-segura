# FaixaSegura — Documento de Arquitetura Técnica e PRD Completo (2026)

> **Âmbito Legal e Territorial:** Decreto-Lei n.º 82/2021 (SGIFR, na redação consolidada do DL n.º 49/2023 e DL n.º 56/2025), **Despacho n.º 675/2026, de 21 de janeiro** (normas técnicas das 3 zonas de interface) e **Despacho n.º 3440/2026** (prorrogação do prazo nacional de gestão de combustível para **30 de junho de 2026**). Cobertura integral dos **308 municípios e 3.092 freguesias de Portugal** (Continente e Regiões Autónomas).

---

## 1. Visão Executiva e Proposta de Valor

O **FaixaSegura** converte a complexidade jurídica, cartográfica e meteorológica da gestão de combustível rural em Portugal numa **WebApp Mobile & Tablet-First (PWA)** de diagnóstico instantâneo ao centímetro, vigilância multiespectral por satélite/ortofoto + LiDAR e prova documental criptográfica assimétrica (`Ed25519` + `RFC 3161` + `SHA-256`).

Responde diretamente às três perguntas críticas de qualquer proprietário ou herdeiro:
1. **"Quais os metros quadrados exatos que sou obrigado a limpar — e o que pertence à E-REDES ('Zona Azul'), à APA (DPH 10 m) ou à Câmara?"**
2. **"Posso usar motorroçadora de lâmina metálica, motosserra ou fazer queima este sábado sem incorrer em contraordenação grave?"**
3. **"Como provo offline à GNR/SEPNA, à Câmara Municipal e à Seguradora Multirriscos que limpei dentro do prazo legal (30 de junho de 2026) — e como exijo limpeza coerciva ao terreno vizinho abandonado?"**

---

## 2. Benchmark de Mercado: Comparação com Soluções Existentes

| Plataforma | Foco Principal | Pontos Fortes | Limitações face ao FaixaSegura |
| :--- | :--- | :--- | :--- |
| **App BUPi / GeoPortal eBUPi** *(Justiça / DGT)* | Georreferenciação gratuita de limites rústicos (RGG). | Dados abertos oficiais; adoção massiva em 2025–2026. | Não calcula faixas de 2m/10m/50m/100m, não alerta prazos nem liga a prestadores. *(No FaixaSegura funciona como fonte de importação em 1 toque).* |
| **Queimas e Queimadas** *(ICNF)* | Registo obrigatório e autorização autárquica de queimas. | Canal administrativo vinculativo perante GNR e Câmaras. | Interface pouco ergonómica no terreno; ignora maquinaria mecânica (motorroçadoras/discos) e crescimento do mato. |
| **Fogos.pt / Fogos Agora PT** | Monitorização em tempo real de incêndios ativos ANEPC. | Rapidez exemplar em emergência reativa. | 100% reativos: atuam quando o fogo já deflagrou; não previnem coimas nem apoiam a gestão preventiva antes de 30 de junho. |
| **Tesselo / Overstory / E-REDES** *(B2B Enterprise)* | Monitorização satélite e IA de biomassa junto a linhas elétricas. | Elevada precisão multiespectral Sentinel-2. | Exclusivos para utilities/grandes gestores florestais (contratos de dezenas de milhares de euros); inacessíveis a famílias. |
| **Fire Aside** *(EUA — Defensible Space)* | Inspeção digital de faixas defensivas para moradores e seguradoras. | Modelo validado de relatório fotográfico acionável. | Exclusivo para o mercado norte-americano e dependente de vistoria presencial prévia dos bombeiros. |

---

## 3. Product Requirements Document (PRD) — 4 Motores de Utilidade Contínua

### 3.1 Motor 1: Raio-X Geométrico Booleano Exato (`EPSG:3763` + Despacho n.º 675/2026)
- Seleção em 1 toque (**Snap-to-Parcel BUPi RGG / DGT Cadastro**), passeio GPS perimetral offline ou extração automática de **Caderneta Predial**.
- Decomposição booleana exata em **ETRS89 / PT-TM06 (`EPSG:3763`)**:
  - **Zona 1 — Interface Imediata (`0–2 m` da alvenaria):** Faixa inerte (`#E11D48`), eliminação total de vegetação e manta morta.
  - **Zona 2 — Interface Próxima (`2–10 m`):** Desbaste rigoroso (`#EA580C`), desramação a 50% (`< 8 m`) / mín. 4 m (`>= 8 m`), zero projeção de copas a `< 5 m` de paredes/telhados.
  - **Zona 3 — Interface Alargada (`10–50 m` florestal ou `10–100 m` aglomerado):** Controlo do estrato arbustivo (`#F59E0B`) e afastamento entre copas (`4 m` geral; `10 m` pinheiro-bravo e eucalipto).
  - **Servidão de Terceiros — "Zona Azul" (`#06B6D4`):** Corredores de `7–10 m` sob linhas aéreas MT/AT da **E-REDES** / **REN** ou rede viária municipal — subtraídos da conta do proprietário, quantificando a poupança estimada em euros.
  - **Domínio Público Hídrico (`10 m` — Lei n.º 54/2005 APA) & Quercíneas Protegidas (DL n.º 169/2001 ICNF):** Sinalização automática de restrições ambientais.

### 3.2 Motor 2: Semáforo Operacional Diário e Planeador 5 Dias (IPMA `rcm` + Regra dos 30s)
- Cruza o índice oficial de Perigo de Incêndio Rural (`rcm` 1 a 5 por código `DICO`) com a **Regra dos 30s** (`Temp >= 30 °C`, `HR <= 30%`, `Vento >= 30 km/h`).
- Determina sem ambiguidade se hoje ou nos próximos 5 dias é permitido operar **Motorroçadora com Fio de Nylon**, **Lâmina Metálica / Motosserra / Grade de Discos** ou **Queima de Amontoados**.

### 3.3 Motor 3: Sentinela Satélite (Sentinel-2 NDVI/NDMI) + OrthoSeg v2 (RGBN + CHM LiDAR) + Radar ANEPC
- Série das bandas `B04`, `B08` e `B11` do **Copernicus Sentinel-2 L2A** combinada com segmentação 4 bandas RGBN + Modelo Digital de Copas (**CHM = MDS - MDT 50 cm DGT**) via `POST /v2/analyze-area` e cache de tiles `200 × 200 m`.
- Stream em tempo real `prociv.gov.pt` SSE + WebSocket `/ws/hazards` com distinção explícita entre dados oficiais ao vivo (`OFFICIAL_LIVE`) e contingência (`DEGRADED_STALE`).

### 3.4 Motor 4: Auto Digital `Ed25519` + Pacote SIG Único `/gtf/` + Marketplace Escrow
- **Auto Digital de Conformidade Preventiva (PDF A4 Vetorial):** Registo fotográfico Antes/Depois georreferenciado, auditoria anti-fraude EXIF/GPS/Azimute, assinatura assimétrica **`Ed25519`** verificável offline via `/.well-known/faixasegura-jwks.json`, carimbo temporal **`RFC 3161`** e digest `SHA-256`.
- **Requerimento Formal "Vizinho Incumpridor" (PDF A4 + Pacote SIG Único):** Exportação sem divergência a partir de um único gerador canónico (`renderMunicipalGtfExport`) em `/api/gtf/:reqCode/geojson`, `/api/gtf/:reqCode/kml` e `/api/v1/gtf/:reqCode/package`.
- **Marketplace Honesto, Portal BASE & Stripe Connect Escrow (`/prestadores`):** Cruzamento de adjudicações públicas florestais no **Portal BASE** (`CPV 77200000-2` / `77312000-0`), cobertura honesta por concelho (aviso explícito 24h–48h quando `matchedProvidersCount === 0`), **Radar de Desconto de Vizinhança** anonimizado em `geohash6` (~1,2 km), leilões reversos de aldeia via **`ST_ClusterDBSCAN(eps=1000 m, minPoints=3)`** e pagamentos reais **Stripe Checkout & Connect** (`card`, `mb_way`, `multibanco`) com bloqueio criptográfico `409 Conflict` na libertação de fundos até emissão do Auto `Ed25519`.
- **Portal B2G para Gabinetes Técnicos Florestais (`/api/v1/gtf/triage` & `/api/v1/gtf/:shortCode/package.zip`):** Fila de triagem espacial ordenada por prioridade compósita e descarga em 1 clique de arquivo `.zip` nativo para **QGIS** (PDF A4 + GeoJSON `EPSG:3763` + KML `WGS84` + Manifesto EXIF/Ed25519).

---

## 4. Arquitetura Técnica Modular (`src/server/` + OpenAPI 3.1 v2.5.0)

### 4.1 Decomposição Backend e Segurança Fail-Fast
- `server.ts` (`< 150` linhas): bootstrap HTTP/WS, captura `rawBody` para validação HMAC-SHA256 `Stripe-Signature`, `securityHeadersAndCspMiddleware` (`Content-Security-Policy` estrito), publicação `/.well-known/faixasegura-jwks.json` e encerramento gracioso `SIGTERM`/`SIGINT`.
- `src/server/state/appStateStore.ts`: estado canónico único, controlo de revisões (`409 PARCEL_REVISION_CONFLICT`), colaboradores `HEAD_OF_ESTATE` / `CO_HEIR` / `FAMILY_GUARDIAN`, registos Stripe Escrow, cadeia imutável `gdpr_audit_log` e lista `REDACTED_GDPR_ART17`.
- `src/server/routes/`: `parcelsSpatialRouter.ts`, `certificatesMarketplaceRouter.ts`, `gtfB2gRouter.ts`, `sprint5PlatformRouter.ts` e `apiV1Router.ts` (especificação pública OpenAPI 3.1 v2.5.0 em `/api/v1/openapi.json`).
- `src/server/services/`: `cryptoSigningService.ts` (`Ed25519` + `RFC 3161`), `stripeConnectEscrowService.ts` (*Separate Charges and Transfers* + Portal de Faturação), `providerVerificationService.ts` (Módulo-11 + CAE + ICNF + Portal BASE) e `gdprComplianceService.ts` (Portabilidade Art.º 20.º `.zip` + Direito ao Esquecimento Art.º 17.º).

### 4.2 Catálogo de Fontes de Dados Abertas (9 Integrações)
1. **DGT (`ogcapi.dgterritorio.gov.pt` + `cdd.dgterritorio.gov.pt`):** Coleções `cadastro`, `cos`, `crus`, `caop`, Ortofotos 25 cm e STAC LiDAR `MDT-50cm`/`MDS-50cm` (com deteção ativa de `<ServiceExceptionReport>` em HTTP 200).
2. **eBUPi / Dados.gov.pt:** Representações Gráficas Georreferenciadas (RGG) e importação multi-formato (`GeoJSON`, `GML`, `KML`, `DXF`, `Shapefile .zip`).
3. **ICNF + APA:** Perigosidade de Incêndio Rural, RNAP / Rede Natura 2000, Quercíneas Protegidas e Domínio Público Hídrico (10 m).
4. **GEO API PT + OSM:** Edifícios num raio de 100 m e geocodificação inversa.
5. **E-REDES Open Data (`e-redes.opendatasoft.com`):** Linhas aéreas MT e AT ("Zona Azul").
6. **IPMA Open Data (`api.ipma.pt`):** Índices `rcm-d0..d2.json` e avisos meteorológicos por área.
7. **ANEPC (`prociv.gov.pt` / API Aberta):** Ocorrências rurais ativas em tempo real.
8. **Copernicus Data Space (`sh.dataspace.copernicus.eu`):** Bandas `B04`, `B08` e `B11` do Sentinel-2 L2A.
9. **IMPIC — Portal BASE (`base.gov.pt`):** Contratos públicos florestais (`CPV 77200000-2` e `77312000-0`) para preços de referência municipais (`€/ha` e `€/m²`) e validação de adjudicatários por NIF.

---

## 5. Ergonomia Mobile & Tablet-First, Heranças Indivisas & Conformidade RGPD

- **Sincronização Offline Anti-Conflito:** Edições locais no campo recebem `dirtyOffline: true` e incremento de `clientRevision`, impedindo que respostas antigas de `/api/state` apaguem polígonos editados sem rede.
- **Heranças Indivisas & Guardião Familiar (`FS2-032`):** Convites assinados HMAC (`?invite=...`) com controlo de acessos `HEAD_OF_ESTATE`, `CO_HEIR` (aprovação conjunta de orçamentos) e `FAMILY_GUARDIAN` (vigia remota sem permissão de despesa).
- **Direitos RGPD & Registo Imutável (`FS2-060`):** Exportação integral Art.º 20.º em `.ZIP` (`GET /api/v1/account/gdpr-export.zip`) e apagamento em cascata Art.º 17.º (`DELETE /api/v1/account/gdpr-erase`) retendo apenas hashes SHA-256 anonimizados (`REDACTED_GDPR_ART17` -> HTTP `410 Gone`).


