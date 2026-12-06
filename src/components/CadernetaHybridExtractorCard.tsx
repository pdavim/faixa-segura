import React, { useState } from 'react';
import { CheckCircle2, FileText, Upload } from 'lucide-react';
import type { CadernetaHybridParseResult } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface CadernetaHybridExtractorCardProps {
  onApplyExtracted?: (result: CadernetaHybridParseResult) => void;
}

const SAMPLE_AT_CADERNETA_TEXT = `AUTORIDADE TRIBUTÁRIA E ADUANEIRA — CADERNETA PREDIAL RÚSTICA
SERVIÇO DE FINANÇAS: SINTRA-1.º
DISTRITO: LISBOA   CONCELHO: SINTRA   FREGUESIA: COLARES (DICOFRE 111105)
ARTIGO MATRICIAL N.º: 142   SECÇÃO: G   NATUREZA: RÚSTICO
TITULAR FISCAL: ANTÓNIO COSTA RIBEIRO — NIF: 218492310
ÁREA TOTAL DO PRÉDIO (ha): 0,4850   ÁREA (m2): 4850
CONFRONTAÇÕES: NORTE Caminho Municipal; SUL Ribeira de Colares; NASCENTE RGG-111105-42`;

export const CadernetaHybridExtractorCard: React.FC<CadernetaHybridExtractorCardProps> = ({
  onApplyExtracted,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [rawText, setRawText] = useState('');
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageFileName, setImageFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [result, setResult] = useState<CadernetaHybridParseResult | null>(null);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorPt(null);
    setImageFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRunParse = async (overrideText?: string) => {
    const textPayload = (overrideText ?? rawText).trim();
    if (!textPayload && !imageBase64) {
      setErrorPt('Cole o texto da Caderneta Predial AT/BUPi ou carregue uma fotografia/scan.');
      return;
    }
    setLoading(true);
    setErrorPt(null);
    try {
      const resp = await authFetch('/api/v1/ai/parse-caderneta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: textPayload || undefined,
          fileBase64: imageBase64 || undefined,
        }),
      });
      const json = (await resp.json()) as CadernetaHybridParseResult & { error?: string };
      if (!resp.ok) {
        setErrorPt(json.error || 'Não foi possível extrair os dados matriciais.');
        return;
      }
      setResult(json);
    } catch {
      setErrorPt('Ligação indisponível ao motor híbrido Caderneta AT/BUPi.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      data-testid="caderneta-hybrid-ocr-panel"
      className="rounded-2xl border border-slate-200 dark:border-[#263248] bg-slate-50/80 dark:bg-[#0B0F17] p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="min-h-[40px] flex-1 text-left inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-[#14532D] dark:hover:text-[#4ADE80]"
        >
          <FileText className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
          <span>Importar Caderneta Predial AT / Certidão BUPi (Regex + IA RGPD)</span>
        </button>

        <button
          type="button"
          data-testid="caderneta-sample-btn"
          onClick={() => {
            setExpanded(true);
            setRawText(SAMPLE_AT_CADERNETA_TEXT);
            void handleRunParse(SAMPLE_AT_CADERNETA_TEXT);
          }}
          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          Testar Exemplo AT
        </button>
      </div>

      {expanded && (
        <div className="space-y-2.5 pt-1 border-t border-slate-200 dark:border-[#263248]">
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            PDFs digitais das Finanças são lidos localmente via Regex em &lt; 10 ms com anonimização imediata de NIF (<code className="font-mono">***</code>). Fotografias em papel aplicam retificação de grelha <code className="font-mono">uvdoc</code> + binarização adaptativa de Sauvola e validação CAOP.
          </p>

          <div>
            <label
              htmlFor="caderneta-raw-text"
              className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Texto da Caderneta Predial Rústica / BUPi
            </label>
            <textarea
              id="caderneta-raw-text"
              rows={3}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Cole aqui o texto copiado do PDF da Autoridade Tributária (Distrito, Concelho, Freguesia, Secção, Artigo)..."
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="caderneta-scan-upload"
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{imageFileName ? `Scan: ${imageFileName}` : 'Carregar Scan / Foto'}</span>
              <input
                id="caderneta-scan-upload"
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              disabled={loading}
              onClick={() => void handleRunParse()}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              {loading ? 'A extrair matriz…' : 'Extrair Artigo & DICOFRE'}
            </button>
          </div>

          {errorPt && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626] dark:text-red-400">
              {errorPt}
            </p>
          )}

          {result && (
            <div
              data-testid="caderneta-parse-result"
              className="rounded-xl border border-slate-200 dark:border-[#263248] bg-white dark:bg-[#161E2E] p-3 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{result.providerLabel}</span>
                <span className="font-mono tabular-nums">
                  {result.elapsedMs} ms · NIF: {result.nifRedacted ? '***' : 'N/A'} · CAOP:{' '}
                  {result.caopValidated ? 'Validado' : 'Parcial'}
                  {result.sauvolaBinarized ? ' · uvdoc+Sauvola' : ''}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px] tabular-nums text-slate-800 dark:text-slate-200">
                <div>
                  <span className="block text-[10px] font-sans text-slate-500">Concelho</span>
                  {result.municipality || '—'} ({result.district || '—'})
                </div>
                <div>
                  <span className="block text-[10px] font-sans text-slate-500">Freguesia / DICOFRE</span>
                  {result.parish || '—'} {result.dicofre ? `· ${result.dicofre}` : ''}
                </div>
                <div>
                  <span className="block text-[10px] font-sans text-slate-500">Matriz / Área</span>
                  {result.matrixArticle || '—'} {result.areaM2 ? `(${result.areaM2} m²)` : ''}
                </div>
              </div>

              {onApplyExtracted && (
                <button
                  type="button"
                  onClick={() => onApplyExtracted(result)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#14532D]/40 bg-emerald-50 dark:bg-emerald-950/30 text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Usar Dados Matriciais Extraídos</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
