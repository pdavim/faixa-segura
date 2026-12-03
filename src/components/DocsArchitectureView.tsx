import React, { useState } from 'react';
import { Check, Copy, Database, FileSpreadsheet, Layers, Server } from 'lucide-react';

const POSTGIS_SNIPPET = `-- Motor Espacial Determinístico em ETRS89 / PT-TM06 (EPSG:3763) + pgvector RAG
SELECT
  ROUND(ST_Area(v_parcel)::NUMERIC, 2) AS total_area_m2,
  ROUND(ST_Area(ST_Difference(ST_Intersection(v_parcel, ST_Buffer(v_buildings, 2.0)), v_third_party))::NUMERIC, 2) AS z1_inerte_0_2m,
  ROUND(ST_Area(ST_Difference(ST_Intersection(v_parcel, ST_Difference(ST_Buffer(v_buildings, 10.0), ST_Buffer(v_buildings, 2.0))), v_third_party))::NUMERIC, 2) AS z2_proxima_2_10m,
  ROUND(ST_Area(ST_Difference(ST_Intersection(v_parcel, ST_Difference(ST_Buffer(v_buildings, 50.0), ST_Buffer(v_buildings, 10.0))), v_third_party))::NUMERIC, 2) AS z3_alargada_10_50m,
  ROUND(ST_Area(v_third_party)::NUMERIC, 2) AS servidao_eredes_m2,
  ST_ClusterDBSCAN(ST_Transform(v_parcel, 3763), eps := 1000.0, minpoints := 3) OVER () AS village_cluster_id
FROM faixasegura.compute_parcel_fgc(:parcel_wgs84);

-- Pesquisa vetorial semântica sobre diplomas SGIFR (pgvector cosine distance)
SELECT diploma_pt, article_ref, verbatim_excerpt_pt
FROM faixasegura.sgifr_legal_rag_chunks
ORDER BY embedding <=> :query_embedding_768 LIMIT 4;`;

const DOCKER_REDIS_SNIPPET = `# Chaves em Memória Redis 7 (Polling assíncrono isolado do cliente móvel)
HSET fs:pir:1111 today 4 tomorrow 3 day2 2 updated_at "2026-05-24T08:00:00Z"
EXPIRE fs:pir:1111 3600

# Radar Geoespacial ANEPC (a cada 180s)
GEOADD fs:active_fires -9.2412 38.9195 "inc_2026_88412"
GEOSEARCH fs:active_fires FROMLONLAT -9.4621 38.7984 BYRADIUS 15 km WITHDIST ASC`;

export const DocsArchitectureView: React.FC = () => {
  const [activeDocTab, setActiveDocTab] = useState<'prd' | 'apis' | 'spatial' | 'roadmap' | 'features'>('prd');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyCode = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 flex flex-col gap-4">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
            Documentação Técnica Detalhada &amp; PRD — FaixaSegura (v2.6.0 · 2026)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Arquitetura modular v2.6.0 (<code>src/server/</code> · OpenAPI 3.1 em <code>/api/v1/openapi.json</code> · PostgreSQL 16 + PostGIS 3.4 <code>ST_ClusterDBSCAN</code> + <code>pgvector</code> RAG, Redis 7, Ed25519 JWKS + Carimbo <code>RFC 3161</code> <code>.tsr</code> + Passe Wallet <code>.pkpass</code>, Stripe Connect Escrow, Portal BASE, GTF QGIS <code>.zip</code>, API B2B InsurTech, Balcão Junta <code>?mode=junta</code>, Dossier Pós-Fogo <code>dNBR</code>, RGPD Art.º 17.º/20.º) · DL n.º 82/2021 + Despacho n.º 675/2026 + Despacho n.º 3440/2026 (30 de junho)
          </p>
        </div>

        <div
          role="group"
          aria-label="Secções da documentação técnica"
          className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248]"
        >
          <button
            type="button"
            onClick={() => setActiveDocTab('prd')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeDocTab === 'prd'
                ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            01. PRD &amp; Benchmark
          </button>
          <button
            type="button"
            onClick={() => setActiveDocTab('apis')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeDocTab === 'apis'
                ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            02. 10 APIs &amp; IA RAG
          </button>
          <button
            type="button"
            onClick={() => setActiveDocTab('spatial')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeDocTab === 'spatial'
                ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            03. PostGIS, LiDAR &amp; 675/2026
          </button>
          <button
            type="button"
            onClick={() => setActiveDocTab('roadmap')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeDocTab === 'roadmap'
                ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            04. Modelo Negócio &amp; Sprints 1–6
          </button>
          <button
            type="button"
            onClick={() => setActiveDocTab('features')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeDocTab === 'features'
                ? 'border-[#14532D] dark:border-[#22C55E] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            05. Catálogo Completo de Features
          </button>
        </div>
      </div>

      {/* TAB 1: PRD & BENCHMARK */}
      {activeDocTab === 'prd' && (
        <div className="space-y-6">
          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 overflow-x-auto">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 mb-4">
              <FileSpreadsheet className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              01. Benchmark de Mercado: Comparação com Soluções Semelhantes
            </h2>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#263248] text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-semibold">Plataforma</th>
                  <th className="py-2.5 pr-4 font-semibold">Foco Principal</th>
                  <th className="py-2.5 pr-4 font-semibold">Pontos Fortes</th>
                  <th className="py-2.5 font-semibold">Vantagem Diferenciadora FaixaSegura</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#263248] text-slate-700 dark:text-slate-300">
                <tr>
                  <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-white">App BUPi / eBUPi (Estado)</td>
                  <td className="py-3 pr-4">Georreferenciação cadastral gratuita (RGG).</td>
                  <td className="py-3 pr-4">Dados abertos oficiais e adoção massiva.</td>
                  <td className="py-3">BUPi não calcula faixas 2m/10m/50m nem alerta prazos; no FaixaSegura serve de importação multi-formato (<code>GML/KML/DXF/SHP.zip</code>) + Balcão Junta (<code>?mode=junta</code>).</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-white">Queimas e Queimadas (ICNF)</td>
                  <td className="py-3 pr-4">Comunicação prévia / autorização de queimas.</td>
                  <td className="py-3 pr-4">Canal administrativo vinculativo junto da GNR.</td>
                  <td className="py-3">FaixaSegura abrange maquinaria mecânica (roçadoras metálicas vs nylon) + Regra dos 30s num cockpit solar anti-reflexo.</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-white">Fogos.pt / Google Wildfire</td>
                  <td className="py-3 pr-4">Emergência ativa e meios ANEPC em curso.</td>
                  <td className="py-3 pr-4">Rapidez exemplar após ignição.</td>
                  <td className="py-3">Atua antes (faixas FGC, Chaminé Rothermel 300m, Casa Resiliente 6 pontos), durante (radar 15 km SSE/WS) e após o fogo (dossier <code>dNBR</code> USGS e erosão de cinzas).</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-white">Tesselo / Overstory (B2B)</td>
                  <td className="py-3 pr-4">Biomassa satélite para utilities elétricas.</td>
                  <td className="py-3 pr-4">Elevado rigor multiespectral Sentinel-2.</td>
                  <td className="py-3">Democratiza Sentinel-2 (NDVI/NDMI/BSI + corroborador espectral de limpeza) + LiDAR 50 cm DGT para famílias e condomínios de aldeia.</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-slate-900 dark:text-white">Fire Aside (EUA — WUI)</td>
                  <td className="py-3 pr-4">Relatórios defensivos casa-a-casa e seguros.</td>
                  <td className="py-3 pr-4">Prova acionável validada por seguradoras.</td>
                  <td className="py-3">Adaptado ao DL 82/2021 + Despacho 675/2026 com API B2B InsurTech (<code>/api/v1/b2b/underwriting-score</code>) e Auto assinado <code>Ed25519 + RFC 3161</code>.</td>
                </tr>
              </tbody>
            </table>
          </section>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                02. Quatro Dores Reais Resolvidas (Todo o Território Continental)
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                1. <strong>Incerteza Geométrica:</strong> Separa exatamente os metros obrigatórios (0–2 m, 2–10 m, 10–50 m) da zona isenta, da servidão E-REDES ("Zona Azul"), do Domínio Público Hídrico APA (10 m) e das quercíneas protegidas.<br />
                2. <strong>Risco Contraordenacional ao Sábado:</strong> Traduz o índice IPMA (RCM 1–5) + Regra dos 30s em permissão clara para fio de nylon vs. disco metálico até ao prazo prorrogado de <strong>30 de junho de 2026</strong> (Despacho n.º 3440/2026).<br />
                3. <strong>Vizinho Incumpridor:</strong> Gera requerimento técnico fundamentado com exportação direta <code>GeoJSON/KML</code> (<code>/api/v1/gtf/:shortCode/geometry</code>) e pacote QGIS 1-clique (<code>.zip</code>) para execução coerciva camarária.<br />
                4. <strong>Prova Criptográfica Offline:</strong> Emite Auto PDF A4 assinado com chave assimétrica <strong>Ed25519</strong> + carimbo temporal <strong>RFC 3161</strong> (<code>.tsr</code>) + passe <strong>Apple/Google Wallet (<code>.pkpass</code>)</strong> verificável sem rede pela GNR/SEPNA.
              </p>
            </div>
            <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                03. Princípios Mobile, Tablet &amp; Balcão Junta ("Solar Field Mode")
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Desenhado com superfície clara anti-reflexo por omissão (<code>#F8FAFC</code> / <code>#14532D</code>), contornos cartográficos de alta visibilidade sobre ortofoto e relevo 3D sem marcas d&apos;água (<code>#FACC15</code> amarelo laser, <code>#E11D48</code> carmesim, <code>#06B6D4</code> ciano elétrico), alvos táteis mínimos de 44×44 px e Modo Quiosque dedicado para Juntas de Freguesia (<code>?mode=junta</code>) com folha A4 impressa a cores.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: 10 APIS & IA RAG */}
      {activeDocTab === 'apis' && (
        <div className="space-y-6">
          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 overflow-x-auto">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 mb-4">
              <Server className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              Catálogo de 10 Integrações Oficiais, STAC LiDAR, Pl@ntNet, InsurTech B2B e OpenAPI 3.1
            </h2>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#263248] text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-4">Domínio</th>
                  <th className="py-2 pr-4">Entidade Oficial</th>
                  <th className="py-2 pr-4">Serviço / Endpoint</th>
                  <th className="py-2">Estratégia de Cache / Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#263248] text-slate-700 dark:text-slate-300">
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">1. Cadastro, COS, CRUS, CAOP &amp; LiDAR 50cm</td>
                  <td className="py-2.5 pr-4">DGT / CDD STAC</td>
                  <td className="py-2.5 pr-4 font-mono">ogcapi.dgterritorio.gov.pt + cdd.dgterritorio.gov.pt</td>
                  <td className="py-2.5">Cache de tiles 200×200 m EPSG:3763 + Deteção ExceptionReport</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">2. Polígonos Rústicos RGG &amp; AIGP</td>
                  <td className="py-2.5 pr-4">eBUPi / DGT / ICNF</td>
                  <td className="py-2.5 pr-4 font-mono">bupi.gov.pt + Perímetros AIGP / Áreas Ardidas</td>
                  <td className="py-2.5">Importação GML/KML/DXF/SHP.zip + elegibilidade PDR2020/PEPACC</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">3. Perigosidade, RNAP &amp; Botânica</td>
                  <td className="py-2.5 pr-4">ICNF + APA + Pl@ntNet</td>
                  <td className="py-2.5 pr-4 font-mono">geocatalogo.icnf.pt + my-api.plantnet.org</td>
                  <td className="py-2.5">Bloqueio preventivo de Sobreiro/Azinheira (DL 169/2001) e DPH 10 m</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">4. Edificado, Altimetria &amp; Chaminé 300m</td>
                  <td className="py-2.5 pr-4">GEO API PT + OSM + DGT</td>
                  <td className="py-2.5 pr-4 font-mono">json.geoapi.pt/gps/&#123;lat&#125;,&#123;lon&#125;</td>
                  <td className="py-2.5">Buffers 50 m + vetor Rothermel 300×300 m de propagação crítica</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">5. Linhas Aéreas MT / AT (&quot;Zona Azul&quot;)</td>
                  <td className="py-2.5 pr-4">E-REDES Open Data</td>
                  <td className="py-2.5 pr-4 font-mono">e-redes.opendatasoft.com/api/explore/v2.1</td>
                  <td className="py-2.5">Trimestral em PostGIS (Subtração 7 m MT / 10 m AT)</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">6. Índice Diário PIR (rcm)</td>
                  <td className="py-2.5 pr-4">IPMA Open Data</td>
                  <td className="py-2.5 pr-4 font-mono">api.ipma.pt/.../rcm/rcm-d&#123;0,1,2&#125;.json</td>
                  <td className="py-2.5">Horário em Redis (TTL 3600s + selo integridade live/stale)</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">7. Fogos Rurais Ativos</td>
                  <td className="py-2.5 pr-4">prociv.gov.pt / API Aberta</td>
                  <td className="py-2.5 pr-4 font-mono">prociv.gov.pt SSE + api.apiaberta.pt</td>
                  <td className="py-2.5">Stream SSE + WebSocket /ws/hazards (raio 15 km)</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">8. Sentinel-2 (NDVI/NDMI/BSI/dNBR) &amp; OrthoSeg v2</td>
                  <td className="py-2.5 pr-4">Copernicus + OrthoSeg KVM</td>
                  <td className="py-2.5 pr-4 font-mono">sh.dataspace.copernicus.eu + /v2/analyze-area</td>
                  <td className="py-2.5">4 bandas RGBN + CHM LiDAR + HITL ativo (<code>cv_hitl_feedback</code>)</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">9. Contratos Públicos Florestais</td>
                  <td className="py-2.5 pr-4">IMPIC — Portal BASE</td>
                  <td className="py-2.5 pr-4 font-mono">base.gov.pt (CPV 77200000-2 / 77312000-0)</td>
                  <td className="py-2.5">Benchmark municipal €/ha &amp; validação de NIF adjudicatário</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-semibold">10. Subscrição Habitação &amp; Carimbo Temporal</td>
                  <td className="py-2.5 pr-4">Seguradoras B2B + TSA RFC 3161</td>
                  <td className="py-2.5 pr-4 font-mono">/api/v1/b2b/underwriting-score + freetsa.org/tsr</td>
                  <td className="py-2.5">Chave <code>X-B2B-Api-Key</code> constant-time + prova binária <code>.tsr</code></td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Arquitetura Modular <code>src/server/</code>, Assistente RAG <code>pgvector</code> &amp; OpenAPI 3.1 (v2.6.0)
              </h3>
              <a
                href="/api/v1/openapi.json"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-mono font-semibold text-[#0284C7] dark:text-[#38BDF8] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                /api/v1/openapi.json
              </a>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              O ponto de entrada <code>server.ts</code> (&lt; 150 linhas) delega rotas em <code>parcelsSpatialRouter</code>, <code>certificatesMarketplaceRouter</code>, <code>gtfB2gRouter</code>, <code>sprint5PlatformRouter</code>, <code>insurtechApiRouter</code>, <code>sprint6PlatformRouter</code> e <code>apiV1Router</code> (documentado em <code>/api/v1/openapi.json</code>), com cabeçalhos <code>Content-Security-Policy</code> estritos, validação HMAC <code>Stripe-Signature</code> em <code>rawBody</code>, chaves Ed25519 publicadas em <code>/.well-known/faixasegura-jwks.json</code> e Assistente Jurídico RAG ancorado em artigos literais do DL n.º 82/2021, Despacho n.º 675/2026, Despacho n.º 3440/2026 e DL n.º 169/2001.
            </p>
          </section>
        </div>
      )}

      {/* TAB 3: POSTGIS & DESPACHO 675/2026 */}
      {activeDocTab === 'spatial' && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Database className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
                Motor Espacial PostGIS em ETRS89 / PT-TM06 (EPSG:3763) + pgvector
              </h2>
              <button
                type="button"
                onClick={() => copyCode('postgis', POSTGIS_SNIPPET)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedId === 'postgis' ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'postgis' ? 'Copiado' : 'Copiar Query SQL'}
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              O ficheiro completo <code>/db/schema_postgis.sql</code> (incluindo colunas persistidas <code>zone_immediate_0_2m_geom</code>, <code>zone_near_2_10m_geom</code>, <code>zone_extended_10_50m_geom</code>, tabelas <code>cv_hitl_feedback</code>, <code>chipper_pickup_requests</code>, <code>aigp_official_perimeters</code>, <code>icnf_burnt_perimeters</code> e <code>sgifr_legal_rag_chunks</code>) e o <code>/docker-compose.yml</code> autónomo estão incluídos na raiz do repositório.
            </p>
            <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
              {POSTGIS_SNIPPET}
            </pre>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#0284C7]" aria-hidden="true" />
                Estrutura Geoespacial em Memória no Redis 7
              </h2>
              <button
                type="button"
                onClick={() => copyCode('redis', DOCKER_REDIS_SNIPPET)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedId === 'redis' ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'redis' ? 'Copiado' : 'Copiar Comandos Redis'}
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
              {DOCKER_REDIS_SNIPPET}
            </pre>
          </div>
        </div>
      )}

      {/* TAB 4: BUSINESS MODEL & SPRINTS 1-6 */}
      {activeDocTab === 'roadmap' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Motores de Receita &amp; Conformidade (Escrow + InsurTech B2B + GTF B2G + Bioeconomia)
            </h2>
            <div className="space-y-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              <p>
                <strong>01. Stripe Checkout &amp; Connect Escrow (Separate Charges &amp; Transfers):</strong> Suporte nativo a <code>card</code>, <code>mb_way</code> e <code>multibanco</code> com <code>transfer_group = escrow_&lt;parcelId&gt;_&lt;quoteId&gt;</code>; libertação (<code>POST /api/v1/payments/escrow/:id/release</code>) bloqueada por <code>409 Conflict</code> até existir Auto assinado por <strong>Ed25519</strong>.
              </p>
              <p>
                <strong>02. API B2B InsurTech &amp; Casa Resiliente:</strong> Subscrição de seguro multirriscos habitação em <code>POST /api/v1/b2b/underwriting-score</code> (autenticado por <code>X-B2B-Api-Key</code> e consentimento RGPD explícito), combinando faixas Despacho 675/2026 + Checklist Casa Resiliente 6 pontos + selo <code>Ed25519/RFC 3161</code> para bonificação de prémio anual até 15%.
              </p>
              <p>
                <strong>03. Heranças Indivisas, Lotes DBSCAN, Estilha Comunitária &amp; RGPD:</strong> Papéis <code>HEAD_OF_ESTATE</code> / <code>CO_HEIR</code> / <code>FAMILY_GUARDIAN</code> (14,90 €/ano), leilões reversos <code>ST_ClusterDBSCAN(eps=1000m, minPoints=3)</code>, recolha gratuita de sobrantes <em>ChipperDay</em> aos <code>&gt;= 5</code> vizinhos e direitos RGPD Art.º 20.º (<code>.zip</code>) / Art.º 17.º (<code>HTTP 410</code>).
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Sprints de Engenharia Concluídos (Sprints 1–6 · 100% Auditados)
            </h2>
            <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs text-slate-700 dark:text-slate-300">
              <div className="py-2"><strong>Sprint 1:</strong> Decomposição modular <code>server.ts</code> (&lt; 150 linhas), CSP estrito, Ed25519 JWKS offline, fila offline transacional IndexedDB e integridade live/stale.</div>
              <div className="py-2"><strong>Sprint 2:</strong> Motor booleano <code>EPSG:3763</code> com ilhas interiores (<code>polygon-clipping</code>), R-Tree <code>rbush</code>, BUPi multi-formato (<code>GML/KML/DXF/SHP.zip</code>) e Web Workers.</div>
              <div className="py-2"><strong>Sprint 3:</strong> STAC LiDAR 50 cm DGT (<code>CHM = MDS - MDT</code>), OrthoSeg v2 4 bandas RGBN + SSE, DPH 10 m APA, Quercíneas ICNF e slider Antes/Depois EXIF.</div>
              <div className="py-2"><strong>Sprint 4:</strong> Prazo legal 30 de junho de 2026 (Despacho 3440/2026), extração híbrida Caderneta AT, Casa Segura WUI e permissão progressiva GPS/Câmara.</div>
              <div className="py-2"><strong>Sprint 5:</strong> Stripe Connect Escrow, Portal BASE, Heranças Indivisas RBAC, Radar <code>geohash6</code>, Lotes <code>ST_ClusterDBSCAN</code>, Portal GTF QGIS <code>.zip</code> e RGPD Art.º 17.º/20.º.</div>
              <div className="py-2"><strong>Sprint 6:</strong> Carimbo <code>RFC 3161</code> <code>.tsr</code> + Passe Wallet <code>.pkpass</code>, Casa Resiliente 6 pontos + Guia Flora, HITL <code>cv_hitl_feedback</code>, <em>ChipperDay</em>, Quiosque Junta <code>?mode=junta</code>, Chaminé Rothermel 300 m, Boletim 3D Biomassa, Apoios Públicos, API B2B InsurTech, Dossier Pós-Fogo <code>dNBR</code>, Corroboração Sentinel-2 e Assistente RAG <code>pgvector</code>.</div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: FULL FEATURE CATALOG */}
      {activeDocTab === 'features' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Pilar A — Cockpit Operacional, PIR IPMA, Radares &amp; Alertas
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li><strong>Semáforo Diário PIR (RCM 1–5):</strong> Regras mecânicas para fio de nylon vs. disco metálico, horário limite 11h00 e prazo legal prorrogado a <strong>30 de junho de 2026</strong> (Despacho n.º 3440/2026).</li>
              <li><strong>Regra Prática dos 30 Segundos:</strong> Guia interativo de humidade fina e ignição por faísca antes de ligar maquinaria.</li>
              <li><strong>Previsão PIR 7 Dias &amp; Janela Ideal:</strong> Gráfico diário acessível com recomendação automática do melhor dia de trabalho.</li>
              <li><strong>Radar de Vizinhança Anónimo (<code>geohash6</code>) &amp; Fogos ANEPC:</strong> Desconto coletivo sem revelar estremas e stream SSE/WebSocket de ocorrências num raio de 15 km.</li>
              <li><strong>Série Sentinel-2 &amp; Detetor de Limpeza:</strong> Índices NDVI, NDMI e BSI com corroboração automática por satélite (queda <code>dNDVI &gt;= 0.18</code> + subida de solo exposto).</li>
            </ul>
          </section>

          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Pilar B — Cartografia EPSG:3763, LiDAR 50 cm, IA OrthoSeg v2 &amp; Riscos
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li><strong>Geometria Booleana Exata (Despacho 675/2026):</strong> Três faixas concêntricas (0–2 m inerte, 2–10 m próxima, 10–50 m alargada) com preservação de pátios interiores (<code>polygon-clipping</code>).</li>
              <li><strong>Subtrações &amp; Condicionantes:</strong> Servidão aérea E-REDES (&quot;Zona Azul&quot; 7 m / 10 m), Domínio Público Hídrico APA (10 m) e Quercíneas protegidas ICNF + Pl@ntNet (Sobreiro/Azinheira).</li>
              <li><strong>STAC LiDAR 50 cm DGT &amp; OrthoSeg v2 + HITL:</strong> Modelo Digital de Copas (<code>CHM = MDS - MDT</code>), segmentação 4 bandas RGBN e correção pelo proprietário (<code>cv_hitl_feedback</code> com opt-in RGPD).</li>
              <li><strong>Chaminé Topográfica Rothermel (300×300 m) &amp; Relevo 3D:</strong> Vetor de propagação crítica em vale encaixado, terreno 3D sem marcas d&apos;água e cache offline IndexedDB <code>v3</code>.</li>
              <li><strong>Importação BUPi, Caderneta AT &amp; Modo Caminhada GPS:</strong> Suporte <code>GML/KML/DXF/SHP.zip</code>, extração híbrida da Caderneta Predial (<code>pdfjs-dist</code> + Gemini) e traçado GPS Kalman no terreno.</li>
            </ul>
          </section>

          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Pilar C — Prova Criptográfica, Casa Resiliente, Junta &amp; Pós-Fogo
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li><strong>Auto PDF A4 Assinado (<code>Ed25519</code> + <code>RFC 3161</code>):</strong> Código único <code>FS-YYYYMMDD-XXXX</code>, chave pública JWKS, carimbo temporal binário <code>.tsr</code> verificável via <code>openssl ts -verify</code> e QR 100% offline para GNR/SEPNA.</li>
              <li><strong>Carteira Digital <code>.pkpass</code> &amp; Passe de Bolso Offline:</strong> Ficheiro oficial Apple/Google Wallet (<code>pass.json</code> + <code>manifest.json</code> + <code>signature</code>) e armazenamento local sem rede.</li>
              <li><strong>Auditoria Fotográfica Antes/Depois:</strong> Validação de coordenadas EXIF GPS dentro do polígono e estimativa multimodal de redução de combustível fino.</li>
              <li><strong>Checklist Casa Resiliente (6 Pontos) &amp; Guia de Flora:</strong> Pontuação estrutural AGIF/SGIFR (caleiras, rede 3 mm, portadas, sebes, lenha/gás, rega) e espécies autóctones de baixa inflamabilidade por zona climática.</li>
              <li><strong>Modo Quiosque Junta (<code>?mode=junta</code>) &amp; Dossier Pós-Fogo <code>dNBR</code>:</strong> Interface simplificada de atendimento público com Folha A4 a cores e relatório USGS <code>dNBR</code> + risco outonal de escorrência de cinzas.</li>
            </ul>
          </section>

          <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Pilar D &amp; E — Marketplace Escrow, Lotes, Apoios, GTF, InsurTech &amp; RGPD
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li><strong>Operadores Verificados &amp; Boletim 3D de Maquinaria:</strong> Validação NIF Módulo-11 + CAE + ICNF + Seguro RC + Portal BASE, cobertura honesta 24h–48h e recomendação de trator vs. lagartas conforme largura de portão e volume 3D de biomassa.</li>
              <li><strong>Stripe Connect Escrow, Lotes DBSCAN &amp; ChipperDay:</strong> Pagamento retido (Cartão, MB WAY, Multibanco) até emissão de Auto <code>Ed25519</code>, leilão reverso de aldeia (<code>ST_ClusterDBSCAN</code>) e recolha gratuita de estilha aos <code>&gt;= 5</code> vizinhos.</li>
              <li><strong>Elegibilidade a 4 Apoios Públicos &amp; API B2B InsurTech:</strong> Cruzamento espacial PDR2020/PEPACC, Condomínios de Aldeia, AIGP e Vale Floresta Segura + endpoint segurador <code>/api/v1/b2b/insurtech/underwriting-score</code>.</li>
              <li><strong>Portal GTF Municipal, Heranças, Assistente RAG &amp; RGPD:</strong> Fila multicritério GTF com pacote QGIS <code>.zip</code> e geometria <code>GeoJSON/KML</code> assinada, co-herdeiros RBAC + Telegram, Assistente Jurídico RAG (<code>pgvector</code>) e direitos RGPD Art.º 20.º (<code>.zip</code>) e Art.º 17.º (<code>HTTP 410</code>).</li>
            </ul>
          </section>
        </div>
      )}
    </div>
  );
};
