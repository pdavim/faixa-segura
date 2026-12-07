# Plano de Arquitetura e Execução — Integração `@pdavim/agent-harness` & Padrões ARTEX no FaixaSegura

Documento de planeamento técnico, matriz de conformidade e referência de implementação para os blocos críticos **`[FS-003]`**, **`[FS3-003]`**, **`[FS-047]`**, **Arquitetura Dual-Graph para Propriedades Rústicas** e **Ciclo Proof-Gate + Agente Retester (`[FS-056]`)**.

---

## 1. Visão Geral e Paralelos Estruturais ARTEX ↔ FaixaSegura

O **FaixaSegura** partilha quatro invariantes arquiteturais diretas com o motor **ARTEX**:

1. **Governança de Saída e Blindagem de Rede (`PinnedDialer` + `EgressNoiseGovernor`)**:
   - Os servidores cartográficos e ambientais do Estado Português (`ogcapi.dgterritorio.gov.pt`, `cdd.dgterritorio.gov.pt`, `.icnf.pt`, `.ipma.pt`, `.apambiente.pt`) e da ESA (`dataspace.copernicus.eu`) aplicam limites estritos e devolvem frequentemente `HTTP 429` ou `HTTP 503`.
   - O `EgressNoiseGovernor` aplica *Token Bucket* por domínio + semáforo de concorrência + *jitter* uniforme + *backoff* exponencial automático + deduplicação *singleflight* (`coalesceGet: true`), evitando o bloqueio do IP da VPS enquanto o `PinnedDialer` valida os registos DNS `A`/`AAAA` antes da ligação e bloqueia redes privadas/loopback/metadados contra SSRF e *DNS rebinding*.
2. **Envelopes Criptográficos Nonce + Prova Literal SHA-256 (`wrapUntrustedInput` + `filterVerifiedClaims`)**:
   - Notas de empreiteiros no terreno e texto OCR extraído de Cadernetas Prediais das Finanças são isolados com delimitadores criptográficos efémeros (`<<<UNTRUSTED_DATA_START_[NONCE]>>>`), mascarando NIFs de 9 dígitos em RAM antes de qualquer envio ao modelo (`$1****$2`) e exigindo citação literal (`evidenceQuote >= 8 chars`) verificada deterministicamente sobre o texto fonte sanitizado.
3. **Arquitetura Dual-Graph para Propriedades Rústicas**:
   - **Asset Graph (Grafo Físico e Cadastral Multi-Ano)**: Nós estáveis e partilhados entre vizinhos e épocas de incêndio — parcelas cadastrais (`CADASTRAL_PARCEL`), edificações (`BUILDING_STRUCTURE`), linhas/pontos de água (`WATER_COURSE_APA`), corredores aéreos MT/AT (`EREDES_AERIAL_CORRIDOR`) e copas/pontes de propagação detetadas pelo OrthoSeg KVM (`ORTHOSEG_TREE_CROWN`).
   - **Exploration / Compliance Graph (Grafo Sazonal de Inspeção e Conformidade)**: Eventos operacionais por época de fogos (`fireSeasonYear`: `2025`, `2026`, ...) ligados por `target_asset_node_id` — diagnósticos FGC/Sentinel-2, notificações GNR/GTF, orçamentos Marketplace, vereditos do Agente Retester e Certificados Ed25519 + RFC 3161.
4. **Ciclo Proof-Gate + Agente Retester para Libertação de Escrow (`[FS-056]`)**:
   - Em vez de libertar pagamentos Stripe Connect apenas com base no upload de uma fotografia pelo prestador, o Agente Retester cruza três sinais independentes:
     1. Pré-filtro determinístico CPU (`< 1 ms`) de ordem temporal, desvio geodésico Haversine (`<= 25,0 m`) e orientação de bússola (`<= 35,0°`);
     2. Auditoria visual estruturada `gemma3:4b` sobre par Antes/Depois normalizado via `sharp` (`<= 896×896 px`, JPEG `80%`, EXIF privado removido, `think: false`, *system prompt* 100% estático para `q8_0` KV prefix cache);
     3. Variação multiespectral Copernicus Sentinel-2 L2A ($\Delta\text{NDVI} = \text{NDVI}_{\text{antes}} - \text{NDVI}_{\text{depois}}$), calibrada para nebulosidade e oclusão por coberto arbóreo conservado (ex.: sobro/azinheira).
   - Emite exclusivamente um veredito tri-estado estrito: **`CONFORME`**, **`AINDA_EM_INCUMPRIMENTO`** ou **`INCONCLUSIVO`** antes de autorizar a transferência Stripe Connect e assinar o Auto QR Ed25519.

---

## 2. Matriz de Requisitos e Estado de Implementação

| Código / Bloco | Descrição Técnica | Módulos Principais | Endpoints / Tabelas | Estado |
| :--- | :--- | :--- | :--- | :--- |
| **`[FS-003]`** | `PinnedDialer` anti-SSRF/DNS-rebinding + `EgressNoiseGovernor` (*token bucket* por domínio estatal, *jitter*, *singleflight* `coalesceGet: true`), limite JSON global `512kb` (`6mb` apenas em rotas multimédia/OCR), `assertSafeBboxWgs84` (`<= 50 ha`, fronteiras PT Continente + Ilhas) e `HTTP 502 UNAVAILABLE_RETRY` honesto. | `src/server/harness/pdavimAgentHarness.ts`, `src/server/harness/faixaHarness.ts`, `src/lib/externalGeoConnectors.ts`, `server.ts` | `GET /api/v1/geo/dgt-cadastre`, `GET /api/v1/telemetry/harness` | **CONCLUÍDO (100%)** |
| **`[FS3-003]`** | Extração RGPD de Caderneta Predial com mascaramento automático de NIF em memória (`$1****$2`), envelope criptográfico `wrapUntrustedInput` (`<<<UNTRUSTED_DATA_START_[NONCE]>>>`), fallback determinístico regex e verificação literal `filterVerifiedClaims` (`evidenceQuote >= 8 chars` + `proofHash` SHA-256). | `src/server/services/beforeAfterAuditService.ts` | `POST /api/v1/parcels/locate-from-caderneta` | **CONCLUÍDO (100%)** |
| **`[FS-047]`** | Auditoria forense Antes/Depois de limpeza de faixa: pré-filtro determinístico `< 1 ms` (`INVALID_TIMESTAMP_ORDER`, `GPS_DRIFT_EXCEEDED > 25 m`, `AZIMUTH_MISMATCH > 35°` com `0` tokens gastos), compressão `sharp` `896×896` JPEG 80% sem EXIF e inferência estruturada `gemma3:4b` com *system prompt* imutável. | `src/server/services/beforeAfterAuditService.ts` | `POST /api/v1/audits/before-after` | **CONCLUÍDO (100%)** |
| **Dual-Graph (ARTEX B.2)** | Separação formal entre **Asset Graph** (parcelas, edifícios, linhas de água APA, corredores E-REDES e copas OrthoSeg partilhadas entre vizinhos e anos) e **Exploration/Compliance Graph** (inspeções anuais, notificações GNR/GTF, orçamentos, vereditos Retester e Autos Ed25519 por `fire_season_year`). | `src/server/services/dualGraphComplianceService.ts`, `db/migrations/008_artex_dual_graph_and_retester_proof_gate.sql` | `GET /api/v1/graph/parcels/:parcelId`, `POST /api/v1/graph/parcels/:parcelId/events`, `faixasegura.asset_graph_nodes`, `faixasegura.compliance_exploration_events` | **CONCLUÍDO (100%)** |
| **`[FS-056]` Proof-Gate + Retester** | Agente Retester inspirado em `agent/retester.go` + `finding_workflow.go`: cruza EXIF/GPS/Azimute + `gemma3:4b` + queda $\Delta\text{NDVI}$ Sentinel-2 L2A para emitir `CONFORME` / `AINDA_EM_INCUMPRIMENTO` / `INCONCLUSIVO`, bloqueando `POST /api/v1/payments/escrow/:escrowId/release` enquanto não aprovado e emitindo Certificado Ed25519 + RFC 3161 quando `CONFORME`. | `src/server/services/escrowProofGateRetesterService.ts`, `src/server/routes/escrowBillingRouter.ts` | `POST /api/v1/escrow/:escrowId/retester-proof-gate`, `GET /api/v1/escrow/:escrowId/retester-proof-gate`, `faixasegura.escrow_retester_verdicts` | **CONCLUÍDO (100%)** |

---

## 3. Salvaguardas de Segurança e Operação em Produção (Dokploy / KVM 4)

- **Segredos Exclusivamente no Servidor**: Credenciais `OLLAMA_API_KEY`, `OLLAMA_BASIC_AUTH`, `BIFROST_VIRTUAL_KEY`, `HARNESS_TELEMETRY_KEY` e `STRIPE_SECRET_KEY` são lidas apenas em `process.env` no servidor Node.js, sem exposição ao bundle cliente Vite.
- **Sem Rota Pública de Download de Modelos**: A verificação `faixaOllamaPool.ensureAllowedModelsOnBoot('kvm4-ollama-primary')` audita passivamente `/api/tags` contra a lista fechada `['gemma3:4b', 'qwen3:4b', 'glm-ocr:q8_0']` no arranque do processo, sem expor qualquer endpoint `/api/pull`.
- **Consultas SQL Parametrizadas e Migração Idempotente**: Todas as escritas nas tabelas `asset_graph_nodes`, `compliance_exploration_events` e `escrow_retester_verdicts` usam *placeholders* parametrizados (`$1..$15`) e migração compatível com o *runner* transacional PostgreSQL 16.
