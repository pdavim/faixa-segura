# FaixaSegura — Gestão Legal de Combustível, Monitorização 3D/Satélite & Prova Forense SGIFR (Portugal 2026 · v2.6.0)

Plataforma WebApp Mobile & Tablet-First (PWA Local-First) para diagnóstico geométrico ao centímetro de faixas de gestão de combustível, semáforo diário de maquinaria e queimas, visão computacional 3D sobre ortofotos DGT 25 cm + LiDAR 50 cm + Sentinel-2 L2A, marketplace florestal com pagamento *Escrow* e emissão de **Auto Digital de Conformidade Preventiva** com assinatura assimétrica **Ed25519**, carimbo temporal forense **RFC 3161 (`.tsr`)** e passe offline **Apple/Google Wallet (`.pkpass`)**.

> **Enquadramento Legal Consolidado (2026):**
> - **Decreto-Lei n.º 82/2021, de 13 de outubro** (Sistema de Gestão Integrada de Fogos Rurais — SGIFR, na redação consolidada do DL n.º 49/2023 e DL n.º 56/2025).
> - **Despacho n.º 675/2026, de 21 de janeiro** (normas técnicas das 3 zonas concêntricas de interface `0–2 m`, `2–10 m` e `10–50/100 m` + Tabela do Anexo I).
> - **Despacho n.º 3440/2026** (prorrogação do prazo anual obrigatório de limpeza para **30 de junho de 2026**).
> - **Decreto-Lei n.º 169/2001** (proteção legal de Sobreiro *Quercus suber* e Azinheira *Quercus rotundifolia* — autorização prévia ICNF), **Decreto-Lei n.º 92/2019** (espécies invasoras) e **Lei n.º 54/2005** (Domínio Público Hídrico — faixa ripícola de 10 m APA).
> - **Cobertura Administrativa:** 308 municípios (`DICO`) e 3.092 freguesias (`DICOFRE`) de Portugal.

---

## Índice

1. [Catálogo Completo de Funcionalidades (Sprints 1 a 6)](#1-catálogo-completo-de-funcionalidades-sprints-1-a-6)
2. [Arquitetura Modular & Persistência Híbrida](#2-arquitetura-modular--persistência-híbrida)
3. [Integrações Oficiais, Satélite & Motores de IA](#3-integrações-oficiais-satélite--motores-de-ia)
4. [Contrato RESTful OpenAPI 3.1 (`/api/v1/openapi.json`)](#4-contrato-restful-openapi-31-apiv1openapijson)
5. [Segurança, Criptografia Forense & Conformidade RGPD](#5-segurança-criptografia-forense--conformidade-rgpd)
6. [Arranque Local, Testes Automatizados & Deploy Docker](#6-arranque-local-testes-automatizados--deploy-docker)
7. [Documentação Complementar no Repositório](#7-documentação-complementar-no-repositório)

---

## 1. Catálogo Completo de Funcionalidades (Sprints 1 a 6)

### 1.1 Cockpit Operacional Diário ("Hoje no Terreno") & Meteorologia Hiperlocal
- **Semáforo Oficial IPMA (`rcm` 1 a 5 por `DICO`):** Indica em linguagem inequívoca se hoje, amanhã ou a +2 dias é **Permitido**, **Condicionado** ou **Proibido por Lei** operar:
  1. Motorroçadora com cabeça de fio de nylon (sem lâmina metálica);
  2. Lâmina metálica, disco de corte, motosserra de risco ou grade de discos (Art.º 68.º DL n.º 82/2021);
  3. Queima de amontoados / sobrantes florestais e agrícolas (Art.º 66.º DL n.º 82/2021).
- **Regra dos 30s Horária & Micro-Meteorologia (`Open-Meteo`):** Cruza temperatura (`>= 30 °C`), humidade relativa (`<= 30%`) e rajada de vento (`>= 30 km/h`) ao nível da parcela para recomendar janelas matinais seguras (`06h30–11h00`).
- **Planeador Preventivo de 5 Dias & Lembrete `.ICS` ("Melhor Sábado para Limpar"):** Identifica automaticamente o melhor dia de fim de semana para intervir e descarrega lembrete de calendário para sexta-feira às 18h00.
- **Tendência de 7 Dias PIR + Humidade do Solo (`0–7 cm` e `7–28 cm`) + `VPD`:** Série diária via modelo terrestre **ECMWF/IFS Open-Meteo** com distinção explícita entre medição hidrológica real e contingência local.
- **Radar em Tempo Real ANEPC + Avisos IPMA + Histórico Oficial ICNF/SGIF:** Vigilância proativa num raio configurável (`5–25 km`, +20% automático em mato/floresta) via SSE/WebSocket (`/ws/hazards`), separando visualmente ocorrências ativas ao vivo (**ANEPC SADO**) do histórico plurianual oficial de área ardida (**ICNF/SGIF**).
- **Wizard de Destino de Sobrantes, Queimas & Manifesto de Corte (SiCorte / ICNF):** Valida condições meteorológicas de queima, alerta sobre quercíneas protegidas e azevinho espontâneo, e coordena alternativas sem fogo.
- **Coordenador Comunitário "Dia do Destroçador na Aldeia" (*ChipperDay*):** Permite sinalizar sobrantes junto ao portão (`m³`, destino da estilha para *mulching* ou biomassa municipal); ao atingir **>= 5 vizinhos na mesma freguesia**, aciona automaticamente pedido de rota conjunta de biotrituração à Junta/empreiteiro.
- **Assistente Jurídico-Florestal *RAG-Grounded*:** Motor híbrido (`pgvector` + pesquisa lexical portuguesa) ancorado *verbatim* nos artigos do **DL n.º 82/2021**, **Despacho n.º 675/2026** e **DL n.º 169/2001**, injetando o contexto real da parcela selecionada (declive, raio legal, servidão E-REDES, sobreiros).

### 1.2 Cartografia Métrica `EPSG:3763`, Relevo 3D & Guia de Campo GPS
- **Motor Geométrico Booleano Exato em `ETRS89 / PT-TM06` (`EPSG:3763`):** Reprojeção geodésica rigorosa (`proj4` + sanitização topológica `unkink` / `ST_MakeValid`) com suporte a polígonos com ilhas interiores (`polygon-clipping`) e índice espacial R-Tree (`rbush`), executado *off-main-thread* em **Web Worker** (`spatialCv.worker.ts`):
  - **Zona 1 — Interface Imediata (`0–2 m`):** Faixa inerte medida a partir de paredes exteriores, anexos e alpendres (`0%` vegetação / solo mineral ou pavimento incombustível).
  - **Zona 2 — Interface Próxima (`2–10 m`):** Desramação de 50% da altura em árvores `< 8 m` e mínimo `4,0 m` acima do solo em árvores `>= 8 m`; afastamento mínimo entre copas `> 4 m` (`10 m` para pinheiro-bravo e eucalipto) e zero projeção de ramos sobre telhados.
  - **Zona 3 — Interface Alargada (`10–50 m` edifícios isolados / `10–100 m` aglomerados):** Controlo do estrato arbustivo segundo a Tabela do Anexo I do Despacho n.º 675/2026 (`<= 20 cm` herbáceo regado, `<= 50 cm` mato sequeiro).
  - **Servidões de Terceiros — "Zona Azul" Isenta:** Subtração automática de corredores aéreos de Média/Alta Tensão da **E-REDES** (`7 m` a `10 m`) e rede viária, quantificando em euros a área que o proprietário **não** tem de pagar.
  - **Restrições Ambientais APA & ICNF:** Sinalização da faixa ripícola de `10 m` do Domínio Público Hídrico (Lei n.º 54/2005) e áreas RNAP / Rede Natura 2000 / Quercíneas.
- **Importador Multi-Formato BUPi / Cadastro & Extrator Híbrido de Caderneta AT:**
  - Upload direto de ficheiros oficiais **`.geojson`, `.kml`, `.kmz`, `.gml`, `.dxf` e `.zip` (Shapefile)** com deteção automática de `EPSG:3763` vs `EPSG:4326`.
  - Inspeção em 1 clique nas coleções OGC API Features da **DGT** (`cadastro`, `cos`, `crus`, `caop`).
  - Extrator híbrido de **Caderneta Predial Rústica (AT) / Certidão BUPi** (Regex determinístico `< 10 ms` para PDFs digitais + OCR multimodal para digitalizações, com anonimização automática de NIF de 9 dígitos).
- **Fundos Cartográficos Oficiais & Cache Offline Controlada:**
  - Comutação entre **Ortofoto Satélite**, **DGT Ortofotos 25 cm RGB**, **DGT 25 cm Falsa-Cor Infravermelho Próximo (NIR)** e **Topográfico** sem marca de água.
  - Cache offline em IndexedDB + Service Worker (`offlineTileCache.ts`) com verificação prévia de quota (`navigator.storage.estimate()`, mínimo livre `200 MB`, teto `150 MB` LRU e concorrência máx. `4` tiles).
- **Modo `3D Relevo` (MDT LiDAR) & Corredor Topográfico Rothermel `300 × 300 m`:**
  - Perspetiva 3D inclinada com alerta operacional de **risco de capotamento de trator** (`>= 25%` atenção operacional; `>= 40%` proibição de trator agrícola de rodas — exigência de rastos ou sapadores apeados).
  - Modelação direcional **Rothermel + Efeito Chaminé Topográfico (`300 × 300 m`)**, desenhando no mapa o **Corredor Topográfico Crítico** e o eixo tracejado de cumeada/encosta dominante.
- **Modo "Walk-the-Line" GPS + Bússola no Terreno (`FieldBoundaryWalkerModal`):** Guia em ecrã inteiro de alto contraste solar com orientação azimutal (`DeviceOrientationEvent`) e vibração háptica (`navigator.vibrate`) ao cruzar as fronteiras físicas dos `2 m`, `10 m` e `50 m`.

### 1.3 Visão Computacional 3D, IA Botânica, Casa Resiliente & Pós-Incêndio
- **Segmentação Multimodal OrthoSeg v2 (`RGB + NIR 25 cm` + `CHM = MDS - MDT LiDAR 50 cm`):**
  - Integração com microserviço ONNX (`POST /api/v1/cv/analyze-area` + stream SSE `/api/v1/cv/jobs/:jobId/stream`) e cache espacial de quadrículas `200 × 200 m` em PostGIS (`orthoseg.processed_tiles`).
  - Estratificação vertical real (`HERBACEOUS`, `SHRUB_ANEXO_I`, `TREE_UNDER_8M`, `TREE_OVER_8M`), contornos elípticos/poligonais de copas, regularização ortogonal `90°` de telhados, botão 1-toque **"Anexar Alpendre"** (expansão automática da Zona 1) e cálculo de sobreposição de ramos sobre telhados (`roofOverhangM2`) + pontes críticas de propagação (`< 4 m` / `< 10 m`).
  - Transparência total de motor na UI (distinção explícita entre inferência remota ONNX + LiDAR e modo assistido ótico local com revisão humana **HITL**).
- **Pipeline de *Active Learning* Anonimizado (`cv_hitl_feedback`):** Submissão opcional (checkbox RGPD desligada por defeito `false`) das correções feitas no `AssistedHitlPanel`, removendo PII/NIFs e permitindo exportação em **COCO JSON** e **OGC GeoPackage** para *fine-tuning* florestal.
- **Scanner IA de Espécies Protegidas vs. Invasoras (`SpeciesScannerModal`):** Identifica Sobreiro, Azinheira e Azevinho (protegidas) face a Acácias/Mimosas, Háquea-picante, Erva-das-pampas, Pinheiro-bravo e Eucalipto; quando a confiança é `<= 75%`, devolve estado conservador **`INCONCLUSIVE_DO_NOT_CUT`** com guia comparativo morfológico de 3 espécies para impedir abates ilegais acidentais.
- **Raio-X Terrestre dos 4 Cantos da Habitação (`HousePerimeterXrayPanel`):** Deteta micro-perigos nos `0–2 m` e `2–10 m` (pilhas de lenha, botijas de gás expostas, algerozes com caruma, sebes secas, sobrantes) com caixas normalizadas `[ymin, xmin, ymax, xmax]`.
- **Checklist Estrutural "Casa Resiliente" (6 Pontos SGIFR/AGIF Nov 2026) & Guia "O Que Plantar":**
  - Avalia 6 vulnerabilidades estruturais (algerozes, rede tapa-chispas `<= 3 mm`, portadas/vidro temperado, ausência de caniço/urze, gás/lenha `> 10 m` e ponto de água/mangueira `>= 25 m`), gerando score `0–100`, classe `A–D` e elegibilidade para desconto em seguro Multirriscos (impresso diretamente no Auto PDF).
  - Recomenda alternativas autóctones de baixa inflamabilidade por zona climática (**Norte Atlântico**, **Centro Interior**, **Sul Mediterrânico**) em substituição de espécies piromórficas/invasoras.
- **Relatório Pós-Incêndio Sentinel-2 $\Delta\text{NBR}$ & Alerta Outonal de Erosão de Cinzas:** Calcula severidade de área ardida ($\text{NBR} = \frac{B8A - B12}{B8A + B12}$ e $\Delta\text{NBR}$ segundo limiares USGS), avalia risco de escorrência de cinzas nas primeiras chuvas de outono em função do declive e proximidade a linhas de água APA, e gera **Dossier Técnico PDF A4** de estabilização de emergência (*mulching* de palha, barreiras de contorno em encosta e candidaturas a apoios de restauro).

### 1.4 Certificação Forense, Orçamentos 3D, Subsídios & Marketplace *Escrow*
- **Auto Digital de Conformidade Preventiva (PDF A4 Vetorial + Verificação Offline):**
  - Pré-validação anti-fraude determinística das fotos Antes/Depois (distância GPS `<= 25 m`, desvio de azimute `<= 35°`, ordem cronológica EXIF) antes de invocar auditoria VLM (`gemma3:4b` / Gemini).
  - Comparador interativo *split-screen* (**Slider Antes / Depois** com cone de visão georreferenciado).
  - **Tripla Prova Criptográfica:** Hash `SHA-256` canónico + assinatura assimétrica **`Ed25519`** verificável 100% offline pela GNR/SEPNA via WebCrypto (`/.well-known/faixasegura-jwks.json`) + carimbo temporal forense **`RFC 3161` (`.tsr`)** verificável de forma independente com `openssl ts -verify`.
  - **Cartão Offline de Bolso & Passe Apple/Google Wallet (`.pkpass`):** Guarda prova local sem rede e exporta ficheiro `.pkpass` + imagem *Lock-Screen* PNG de alto contraste para exibição imediata em fiscalização de estrada/mato.
- **Detetor Automático de Limpeza por Satélite Sentinel-2 ($\Delta\text{NDVI}$ + $\Delta\text{BSI}$):** Deteta quedas abruptas de biomassa ($\Delta\text{NDVI} \ge 0,18$) acompanhadas de subida de solo mineral exposto ($\Delta\text{BSI}$), atribuindo selo de **Corroboração Satélite Independente (ESA/Copernicus)** ao certificado.
- **Boletim Técnico de Obra 3D (Biomassa LiDAR, Maquinaria & Custo Justo):** Cruza volume 3D de biomassa ($\text{m}^3$ e toneladas via LiDAR CHM), declive médio/máximo e largura útil do portão (`m`) para recomendar a maquinaria exata (trator destroçador florestal, rastos compactos ou equipa apeada de sapadores), horas estimadas e intervalo justo de mercado face à exposição a coimas + execução coerciva.
- **Cruzamento Espacial Automático de Subsídios Públicos:** Verifica elegibilidade da parcela nos programas **AIGP**, **OIGP**, **Condomínio de Aldeia** e **Fundo Ambiental SGIFR**, calculando apoio estimado no 1.º ano (`€`) e ligando à entidade gestora.
- **Marketplace Honesto, Portal BASE, Compras em Grupo & Stripe Connect *Escrow*:**
  - Validação rigorosa de operadores florestais (NIF Módulo-11 AT, CAE `02100`/`02200`/`02400`/`81300`, código operador ICNF, apólice Seguro RC e histórico público de adjudicações no **Portal BASE** `CPV 77200000-2` e `77312000-0`).
  - **Cobertura Honesta por Concelho:** Sem fabricar números artificiais — quando existem `0` operadores registados no DICO, informa honestamente o prazo de prospeção regional (`24h–48h`).
  - **Radar de Vizinhança `geohash6` & Leilões Reversos `ST_ClusterDBSCAN`:** Agrupa pedidos próximos (`eps = 1000 m`, `minPoints = 3` em `EPSG:3763`) sem expor estremas privadas, gerando descontos coletivos de mobilização de maquinaria (`15%–35%`).
  - **Pagamentos Reais Stripe Checkout & Connect *Escrow* (`card`, `mb_way`, `multibanco`):** Arquitetura *Separate Charges and Transfers* onde a transferência final para o empreiteiro (`POST /api/v1/payments/escrow/:id/release`) é bloqueada com `409 Conflict` até existir um Auto `Ed25519` válido emitido para a parcela.

### 1.5 Heranças Indivisas, Portal B2G Municipal, API InsurTech, Quiosque Sénior & SEO
- **Heranças Indivisas & Guardião Familiar (`RBAC`):** Convites assinados HMAC (`?invite=...`) com papéis distintos **`HEAD_OF_ESTATE`** (Cabeça-de-Casal), **`CO_HEIR`** (Co-Herdeiro para aprovação conjunta de despesas/orçamentos) e **`FAMILY_GUARDIAN`** (vigia remota e receção de alertas Telegram sem permissão de despesa).
- **Portal Autárquico B2G para Gabinetes Técnicos Florestais (`GTF`):**
  - Fila de triagem espacial ordenada por índice compósito de prioridade (`0–100` combinando perigosidade ICNF, distância à fachada, declive MDT, NDVI e PIR).
  - Mapa municipal anonimizado OGC GeoJSON (`GET /api/v1/b2g/municipality/:dico/compliance-map`) sem exposição de NIFs.
  - Exportação vetorial assinada em 1 clique (`GET /api/v1/gtf/:shortCode/geometry?format=kml|geojson`) e dossier binário completo para **QGIS** (`GET /api/v1/gtf/:shortCode/package.zip` com PDF A4 + GeoJSON `EPSG:3763` + KML `WGS84` + Manifesto EXIF/Ed25519).
- **API B2B para Seguradoras e Bancos (*Wildfire Underwriting & Mortgage Risk API*):** Endpoint `POST /api/v1/b2b/underwriting-score` autenticado por chave `X-B2B-Api-Key` (comparação em tempo constante) e consentimento obrigatório do tomador (`policyholderConsent: true`), devolvendo score `0–100`, classe `A_PRIME..D_AGGRAVATED` e recomendação técnica de escalão tarifário.
- **Modo Quiosque Simplificado para Juntas de Freguesia e Balcões BUPi (`?mode=junta`):** Interface sénior *zero-login* com botões gigantes (`>= 48 px`), contraste máximo e impressão/download em 1 clique da **Folha A4 a Cores de Instruções de Limpeza** da parcela.
- **SEO Programático SSR para os 308 Concelhos e 3.092 Freguesias (`/regras/:concelho/:freguesia`):** Injeção dinâmica no servidor (`municipalSsrSeo.ts`) de `<title>`, OpenGraph, `<link rel="canonical">` e dados estruturados **Schema.org `FAQPage` / `GovernmentService`** com semáforo IPMA diário e regras locais.

---

## 2. Arquitetura Modular & Persistência Híbrida

```text
├── server.ts                                  # Bootstrap HTTP + WebSocket (< 150 linhas, graceful shutdown, JWKS)
├── db/
│   └── schema_postgis.sql                     # Esquema canónico PostgreSQL 16 + PostGIS 3.4 (EPSG:3763) + pgvector
├── firestore.rules & firebase-blueprint.json  # Regras Zero-Trust Firebase Auth/Firestore (isolamento PII /private/profile)
├── src/
│   ├── server/
│   │   ├── middlewares/                       # envConfig.ts (Zod fail-fast), security.ts (CSP, Auth, Rate-Limit), singleflightAndCache.ts
│   │   ├── state/                             # appStateStore.ts (estado transacional, revisões 409, auditoria RGPD)
│   │   ├── services/                          # cryptoSigningService.ts, geminiAndOllamaService.ts, stripeConnectEscrowService.ts,
│   │   │                                      # providerVerificationService.ts, gdprComplianceService.ts, hazardsAndGeoRuntime.ts, municipalSsrSeo.ts
│   │   └── routes/                            # apiV1Router.ts, parcelsSpatialRouter.ts, certificatesMarketplaceRouter.ts,
│   │                                          # gtfB2gRouter.ts, sprint5PlatformRouter.ts, sprint6PlatformRouter.ts, insurtechApiRouter.ts
│   ├── lib/                                   # Motores puros isomórficos (spatialEngine, booleanSpatialEngine, pirRules, pdfTemplates,
│   │                                          # qrVerification, orthophotoInferenceService, externalGeoConnectors, sentinel2CdseConnector,
│   │                                          # offlineStorage, offlineTileCache, villageGroupBuyEngine, homeHardeningAndFloraEngine, ...)
│   ├── workers/
│   │   └── spatialCv.worker.ts                # Web Worker dedicado para clipping booleano EPSG:3763 e segmentação ótica sem bloquear UI
│   └── components/                            # Vistas modulares code-split via React.lazy() + Suspense e alvos táteis >= 44-48px
└── docs/
    ├── ARQUITETURA_E_PRD.md                   # PRD detalhado, benchmark, arquitetura v2.6.0 e matriz de rastreabilidade dos 66 tickets
    └── server-setup.md                        # Guia de produção Linux/Docker/Dokploy, sysctl Redis, chaves Ed25519 e pgvector
```

- **Fonte Canónica de Verdade Espacial:** PostgreSQL 16 + PostGIS 3.4 (`EPSG:3763`) + `pgvector` para geometrias métricas, subdivisões `ST_Subdivide(..., 256)`, clusters `ST_ClusterDBSCAN`, certificados públicos `Ed25519`/`RFC 3161` e corpus jurídico RAG, complementado por cache **Redis 7** e sincronização multi-dispositivo autenticada via **Firebase Auth / Firestore** + fila offline transacional **IndexedDB** (`OfflineSyncCoordinator`).

---

## 3. Integrações Oficiais, Satélite & Motores de IA

| Domínio | Fonte / Tecnologia | Uso na Plataforma |
| :--- | :--- | :--- |
| **Cartografia, Cadastro & LiDAR 50 cm** | DGT (`ogcapi.dgterritorio.gov.pt` + WMS 25 cm RGB/NIR + STAC CDD LiDAR) | Limites prediais, COS, CRUS, CAOP, ortofotos 25 cm e Modelo Digital de Altura de Copas (`CHM = MDS - MDT`). |
| **Georreferenciação Rústica** | eBUPi / RGG | Importação direta multi-formato (`GeoJSON`, `KML/KMZ`, `GML`, `DXF`, `Shapefile .zip`) em `EPSG:3763` ou `WGS84`. |
| **Restrições Ambientais & Histórico de Fogos** | ICNF + APA (SNIRH) | Perigosidade estrutural 1–5, RNAP/Natura 2000, Quercíneas protegidas, histórico SGIF de área ardida e linhas de água (`10 m` DPH). |
| **Servidões Elétricas ("Zona Azul")** | E-REDES Open Data v2.1 | Traçados de Média e Alta Tensão (`7–10 m` subtraídos à obrigação financeira do proprietário). |
| **Meteorologia & Humidade do Solo** | IPMA (`rcm-d0..2`) + Open-Meteo IFS | Semáforo legal diário por `DICO`, avisos meteorológicos, vento/humidade horária, humidade do solo `0–28 cm` e `VPD`. |
| **Ocorrências Ativas em Tempo Real** | ANEPC / API Aberta (`prociv.gov.pt`) | Radar de incêndios rurais e tempestades num raio de `5–25 km` com alertas Web Push (VAPID) e Telegram (`@FaixaSeguraBot`). |
| **Deteção Remota Multiespectral** | Copernicus CDSE Sentinel-2 L2A | Bandas `B04`, `B08`, `B8A`, `B11`, `B12` com máscara de nuvens `SCL` para `NDVI`, `NDMI`, `BSI` (corroboração de limpeza) e `dNBR` (pós-fogo). |
| **Contratos Públicos & KYC Empresarial** | IMPIC Portal BASE + Módulo-11 AT | Preços médios municipais (`CPV 77200000-2` / `77312000-0`) e validação de NIF/CAE/ICNF de prestadores florestais. |
| **Visão Computacional & IA Jurídica** | OrthoSeg KVM (ONNX) + Ollama (`gemma3:4b`/`qwen3:4b`) / Gemini + `pgvector` | Segmentação 3D de copas/edifícios, auditoria fotográfica Antes/Depois, scanner botânico, OCR de Cadernetas AT e RAG jurídico SGIFR. |

---

## 4. Contrato RESTful OpenAPI 3.1 (`/api/v1/openapi.json`)

A especificação legível por máquina encontra-se publicada em tempo real em `GET /api/v1/openapi.json` (versão `2.6.0`). Principais grupos de endpoints:
- **Descoberta Criptográfica & Certificados:** `GET /.well-known/faixasegura-jwks.json`, `GET /api/v1/crypto/public-key`, `GET /api/v1/certificates/:shortCode/timestamp.tsr`, `GET /api/v1/certificates/:shortCode/wallet.pkpass`.
- **Geoespacial, LiDAR & Satélite:** `GET /api/v1/geo/dgt-ortho`, `GET /api/v1/geo/dgt-ortos-wms`, `POST /api/v1/geo/dgt-click-inspect`, `GET /api/v1/geo/dgt-lidar-chm`, `GET /api/v1/geo/eredes-corridors`, `GET /api/v1/geo/environmental-constraints`, `GET /api/v1/geo/soil-moisture`, `GET /api/v1/geo/sentinel2-cdse`.
- **Análise Avançada por Parcela:** `GET /api/v1/parcels/:id/grants-eligibility`, `GET /api/v1/parcels/:id/biomass-work-bulletin`, `GET /api/v1/parcels/:id/rothermel-chimney`, `GET /api/v1/parcels/:id/satellite-clearing-check`, `GET /api/v1/parcels/:id/post-fire-dnbr`, `GET /api/v1/parcels/:id/post-fire-dnbr.pdf`.
- **IA, Visão Computacional & RAG:** `POST /api/v1/cv/analyze-area`, `GET /api/v1/cv/jobs/:jobId/stream`, `POST /api/v1/ai/parse-caderneta`, `POST /api/v1/ai/house-micro-hazards`, `POST /api/v1/ai/legal-rag`, `POST /api/v1/ai/hitl-feedback`, `GET /api/v1/ai/hitl-feedback/export`.
- **Comunidade, Quiosque, Marketplace & Stripe Escrow:** `GET|POST /api/v1/community/chipper-requests`, `GET /api/v1/kiosk/instructions-pdf`, `GET /api/v1/marketplace/providers`, `GET /api/v1/marketplace/base-reference-prices`, `GET|POST /api/v1/marketplace/group-buy`, `GET /api/v1/marketplace/clusters`, `POST /api/v1/payments/checkout-session`, `POST /api/v1/payments/escrow/:escrowId/release`, `POST /api/v1/payments/webhook`.
- **B2G Autárquico, B2B InsurTech & RGPD:** `GET /api/v1/gtf/triage`, `GET /api/v1/gtf/:shortCode/geometry?format=kml|geojson`, `GET /api/v1/gtf/:shortCode/package.zip`, `GET /api/v1/b2g/municipality/:dico/compliance-map`, `POST /api/v1/b2b/underwriting-score`, `GET /api/v1/account/audit-events`, `GET /api/v1/account/gdpr-export.zip`, `DELETE /api/v1/account/gdpr-erase`.

---

## 5. Segurança, Criptografia Forense & Conformidade RGPD

- **Proteção SSRF & Controlo de Tráfego:** `validateSafeExternalUrl` bloqueia endereços privados/loopback/metadados cloud em todos os conectores externos; `express-rate-limit` calibrado para *reverse proxies* (`TRUST_PROXY_HOPS` + RFC 7239 `Forwarded`); `Content-Security-Policy` estrito e parser JSON limitado a `512 kb` por omissão.
- **Não-Repúdio Criptográfico Independente:** Assinatura `Ed25519` com chave privada exclusiva do servidor (`fail-fast` obrigatório em `NODE_ENV=production`) + carimbo temporal ASN.1 DER `RFC 3161` verificável via OpenSSL (`openssl ts -verify -digest <sha256> -in <codigo>.tsr -CAfile freetsa_cacert.pem`).
- **Direitos RGPD Integrais (Art.º 17.º e Art.º 20.º):**
  - Isolamento de dados fiscais/pessoais em `/users/{uid}/private/profile` nas regras Firestore.
  - Registo imutável *append-only* encadeado por SHA-256 (`gdpr_audit_log`).
  - Portabilidade integral em `.ZIP` (`GET /api/v1/account/gdpr-export.zip`) e Direito ao Esquecimento (`DELETE /api/v1/account/gdpr-erase`) retendo apenas hashes revogados anonimizados (`REDACTED_GDPR_ART17` -> HTTP `410 Gone`).

---

## 6. Arranque Local, Testes Automatizados & Deploy Docker

### 6.1 Desenvolvimento Local
```bash
cp .env.example .env
npm install
npm run dev
# Aplicação disponível em http://localhost:3000
# Modo Quiosque Junta/BUPi: http://localhost:3000/?mode=junta
```

### 6.2 Verificação de Tipos, Build e Suite Completa de Testes Unitários
```bash
npm run lint
npm run build
npx --yes tsx --test \
  src/lib/engine.test.ts \
  src/lib/audit2026.test.ts \
  src/lib/firestore.rules.test.ts \
  src/lib/sprint1Audit.test.ts \
  src/lib/sprint2Audit.test.ts \
  src/lib/sprint3Audit.test.ts \
  src/lib/sprint4Audit.test.ts \
  src/lib/sprint5Audit.test.ts \
  src/lib/sprint6Audit.test.ts \
  src/lib/spatialEngine.test.ts \
  src/lib/pirRules.test.ts \
  src/lib/qrVerification.test.ts
```

### 6.3 Deploy em Produção (`Docker Compose` / `Dokploy`)
```bash
docker compose up -d --build
```
O `Dockerfile` executa sob utilizador não-privilegiado (`USER node`) e o `docker-compose.yml` isola PostgreSQL 16 + PostGIS 3.4 + `pgvector` e Redis 7 numa rede interna (`internal: true`).

---

## 7. Documentação Complementar no Repositório

- [`docs/ARQUITETURA_E_PRD.md`](docs/ARQUITETURA_E_PRD.md) — Documento de Arquitetura Técnica v2.6.0, PRD detalhado e Matriz de Rastreabilidade dos 66 Tickets (`FS-001`..`FS-066` e Sprints 1–6).
- [`docs/server-setup.md`](docs/server-setup.md) — Configuração de servidor Linux (`vm.overcommit_memory=1` para Redis), geração/rotação de chaves `Ed25519`, verificação `RFC 3161` e variáveis de produção.
- [`security_spec.md`](security_spec.md) — Especificação TDD das regras Zero-Trust Firestore e invariantes de privacidade.
- [`walkthrough.md`](walkthrough.md) — Sumário de salvaguardas de segurança verificadas e cenários PoC auditados.
