import React, { useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Download,
  FileText,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { EnforcementNoticeSimulationResult, ParcelRecord } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface EnforcementNoticeSimulatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeParcel?: ParcelRecord;
  onRequestExpress72hQuote?: () => void;
}

export const EnforcementNoticeSimulatorModal: React.FC<EnforcementNoticeSimulatorModalProps> = ({
  isOpen,
  onClose,
  activeParcel,
  onRequestExpress72hQuote,
}) => {
  const [rawNoticeText, setRawNoticeText] = useState(
    'Notificação de Gestão de Combustível (Art.º 58.º DL n.º 82/2021) — Fica V. Ex.ª notificado para proceder à limpeza voluntária da faixa de 50 m no prazo máximo de 10 dias a contar da receção deste ofício.'
  );
  const [noticeDateIso, setNoticeDateIso] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [voluntaryDays, setVoluntaryDays] = useState<number>(10);
  const [entityType, setEntityType] = useState<'PESSOA_SINGULAR' | 'PESSOA_COLETIVA'>(
    'PESSOA_SINGULAR'
  );
  const [ownerName, setOwnerName] = useState<string>('');
  const [ownerNif, setOwnerNif] = useState<string>('');
  const [imageBase64, setImageBase64] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(false);
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<EnforcementNoticeSimulationResult | null>(null);

  if (!isOpen) return null;

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await authFetch('/api/v1/ai/enforcement-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: activeParcel?.id,
          rawNoticeText,
          imageBase64,
          noticeDateIso,
          voluntaryComplianceDays: voluntaryDays,
          entityType,
        }),
      });
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Não foi possível analisar a notificação.');
      }
      const data = (await resp.json()) as EnforcementNoticeSimulationResult;
      setResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao simular prazo legal.');
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadResponsePdf = async () => {
    setDownloadingPdf(true);
    try {
      const resp = await authFetch('/api/v1/ai/enforcement-notice/response-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelId: activeParcel?.id,
          rawNoticeText,
          noticeDateIso,
          voluntaryComplianceDays: voluntaryDays,
          entityType,
          ownerName: ownerName.trim() || 'Titular do Prédio Notificado',
          ownerNif: ownerNif.trim() || '999999990',
        }),
      });
      if (!resp.ok) throw new Error('Falha ao gerar PDF');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `minuta-resposta-gtf-${noticeDateIso}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setErrorMsg('Não foi possível descarregar a minuta PDF neste momento.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="enforcement-notice-modal-title"
    >
      <div className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-xl overflow-hidden my-8">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-800">
          <div>
            <div className="text-xs text-amber-300">
              Apoio de Urgência · Art.º 57.º, 58.º e 72.º do DL n.º 82/2021
            </div>
            <h2 id="enforcement-notice-modal-title" className="text-lg font-bold text-white">
              Recebi uma Notificação da Câmara ou GNR — E agora?
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar simulador de notificação"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[82vh] overflow-y-auto">
          <form onSubmit={handleAnalyze} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Data do ofício / receção</span>
                <input
                  type="date"
                  value={noticeDateIso}
                  onChange={(e) => setNoticeDateIso(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white tabular-nums"
                />
              </label>

              <label className="block space-y-1 text-xs text-slate-300">
                <span>Prazo voluntário indicado (dias)</span>
                <input
                  type="number"
                  min={5}
                  max={90}
                  value={voluntaryDays}
                  onChange={(e) => setVoluntaryDays(Number(e.target.value) || 10)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white tabular-nums"
                />
              </label>

              <label className="block space-y-1 text-xs text-slate-300">
                <span>Tipo de titular</span>
                <select
                  value={entityType}
                  onChange={(e) =>
                    setEntityType(e.target.value as 'PESSOA_SINGULAR' | 'PESSOA_COLETIVA')
                  }
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                >
                  <option value="PESSOA_SINGULAR">Pessoa Singular / Herança</option>
                  <option value="PESSOA_COLETIVA">Pessoa Coletiva / Empresa</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1 text-xs text-slate-300">
              <span>Texto da carta / auto da Câmara Municipal ou GNR SEPNA</span>
              <textarea
                rows={3}
                value={rawNoticeText}
                onChange={(e) => setRawNoticeText(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Nome do titular (para minuta PDF)</span>
                <input
                  type="text"
                  placeholder="Ex.: Manuel António Silva"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                />
              </label>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>NIF (para minuta PDF)</span>
                <input
                  type="text"
                  placeholder="Ex.: 123456789"
                  value={ownerNif}
                  onChange={(e) => setOwnerNif(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white tabular-nums"
                />
              </label>
              <label className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0">
                <Upload className="w-4 h-4 text-amber-400" />
                <span>{imageBase64 ? 'Foto da carta anexada' : 'Fotografar Carta (Opcional)'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={loading}
                className="px-5 py-2.5 text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {loading ? 'A calcular prazos e coima...' : 'Calcular Prazo Voluntário e Defesa Legal'}
              </button>
            </div>
          </form>

          {errorMsg && (
            <div className="p-3.5 rounded-lg border border-red-700/60 bg-red-950/40 text-sm text-red-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {result && (
            <div className="space-y-5 pt-4 border-t border-slate-800">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 tabular-nums">
                <div className="p-4 rounded-lg border border-slate-800 bg-slate-950">
                  <div className="text-xs text-slate-400 inline-flex items-center gap-1">
                    <CalendarClock className="w-3.5 h-3.5 text-amber-400" /> Data-Limite Voluntária
                  </div>
                  <div className="text-lg font-bold text-white mt-1">
                    {result.voluntaryDeadlineIso}
                  </div>
                  <div className="text-xs text-amber-300 mt-0.5">
                    {result.isOverdue
                      ? `Prazo ultrapassado há ${Math.abs(result.remainingDays)} dia(s)`
                      : `Restam ${result.remainingDays} dia(s) para evitar execução coerciva`}
                  </div>
                </div>

                <div className="p-4 rounded-lg border border-slate-800 bg-slate-950">
                  <div className="text-xs text-slate-400">Coima Evitada (Art.º 72.º DL 82/2021)</div>
                  <div className="text-lg font-bold text-red-300 mt-1">
                    {result.statutoryFineMinEur.toLocaleString('pt-PT')} € –{' '}
                    {result.statutoryFineMaxEur.toLocaleString('pt-PT')} €
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {result.isPriorityParish ? 'Freguesia Prioritária APPF' : 'Regime Geral SGIFR'}
                  </div>
                </div>

                <div className="p-4 rounded-lg border border-slate-800 bg-slate-950">
                  <div className="text-xs text-slate-400">Custo Execução Coerciva Municipal</div>
                  <div className="text-lg font-bold text-amber-200 mt-1">
                    ~{result.estimatedCoerciveClearingCostEur.toLocaleString('pt-PT')} €
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    Cobrado pela Câmara em caso de inércia
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-sm font-semibold text-white">
                  Passos Imediatos Recomendados ({result.express72hWindowLabelPt})
                </div>
                <ul className="space-y-1.5 text-sm text-slate-300">
                  {result.recommendedImmediateStepsPt.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              </div>

              <div className="p-4 rounded-lg border border-slate-800 bg-slate-950 space-y-2">
                <div className="text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-emerald-400" />
                  Minuta Formal para Enviar ao Gabinete Técnico Florestal (GTF) / GNR
                </div>
                <pre className="text-xs text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                  {result.formalResponseDraftPt}
                </pre>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleDownloadResponsePdf}
                  disabled={downloadingPdf}
                  className="px-4 py-2.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-4 h-4" />
                  {downloadingPdf
                    ? 'A gerar PDF...'
                    : 'Descarregar Minuta de Resposta GTF (PDF)'}
                </button>

                {onRequestExpress72hQuote && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onRequestExpress72hQuote();
                    }}
                    className="px-4 py-2.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Zap className="w-4 h-4" />
                    Pedir Orçamento Expresso 72h (Brigada Credenciada)
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
