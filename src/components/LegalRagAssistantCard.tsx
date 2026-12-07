import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileWarning,
  Scale,
  Sparkles,
} from 'lucide-react';
import type { LegalRagGroundedAnswer, ParcelRecord } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { EnforcementNoticeSimulatorModal } from './EnforcementNoticeSimulatorModal.tsx';

interface LegalRagAssistantCardProps {
  parcel: ParcelRecord;
  onRequestExpressQuote?: () => void;
}

const PRESET_LEGAL_RAG_QUESTIONS = [
  'Tenho sobreiros nos 50m da casa, posso cortá-los sem licença do ICNF?',
  'Sou obrigado a abater árvores de fruto ou pomar regado a 8 metros da parede?',
  'Quem é responsável por limpar os 7 metros debaixo dos cabos de média tensão da E-REDES?',
  'O terreno vizinho tem silvado e eucaliptos encostados ao meu muro e já passou 30 de junho: o que faço?',
];

export const LegalRagAssistantCard: React.FC<LegalRagAssistantCardProps> = ({
  parcel,
  onRequestExpressQuote,
}) => {
  const [question, setQuestion] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [answer, setAnswer] = useState<LegalRagGroundedAnswer | null>(null);
  const [showVerbatimCitations, setShowVerbatimCitations] = useState<boolean>(true);
  const [showNoticeModal, setShowNoticeModal] = useState<boolean>(false);

  const askRagQuestion = async (rawQ: string) => {
    const cleanQ = rawQ.trim();
    if (cleanQ.length < 4) {
      setErrorPt('Escreva uma questão concreta sobre limpeza de faixas, sobreiros, coimas ou vizinhos.');
      return;
    }
    setQuestion(cleanQ);
    setErrorPt(null);
    setLoading(true);
    try {
      const resp = await authFetch('/api/v1/ai/legal-rag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: cleanQ,
          parcelId: parcel.id,
        }),
      });
      const data = (await resp.json()) as LegalRagGroundedAnswer & { error?: string };
      if (!resp.ok || !data.answerPt) {
        setErrorPt(data.error || 'Não foi possível consultar o acervo jurídico SGIFR.');
        return;
      }
      setAnswer(data);
    } catch {
      setErrorPt('Sem ligação ao motor RAG jurídico neste momento.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      aria-labelledby="legal-rag-heading"
      data-testid="legal-rag-assistant-card"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
        <div>
          <h2
            id="legal-rag-heading"
            className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"
          >
            <Scale className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0" aria-hidden="true" />
            <span>
              Assistente Jurídico-Florestal RAG-Grounded (DL n.º 82/2021 · Despacho n.º 675/2026 · DL n.º 169/2001)
            </span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Contexto injetado automaticamente: {parcel.label} ({parcel.municipality}) · Raio{' '}
            {parcel.spatial.decompositionMeta?.outerBufferRadiusM ?? 50} m · Declive{' '}
            {parcel.avgSlopePct}% · Sobreiros: {parcel.hasProtectedOaks ? 'Sim' : 'Não'} · E-REDES:{' '}
            {parcel.hasEredesLine ? 'Sim' : 'Não'}
          </p>
        </div>
        <button
          type="button"
          data-testid="open-enforcement-notice-simulator-btn"
          onClick={() => setShowNoticeModal(true)}
          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
        >
          <FileWarning className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Recebi Notificação Câmara/GNR — E agora?</span>
        </button>
      </div>

      {/* Preset Grounded Questions */}
      <div className="flex flex-wrap gap-2">
        {PRESET_LEGAL_RAG_QUESTIONS.map((preset, idx) => (
          <button
            key={preset}
            type="button"
            data-testid={`legal-rag-preset-${idx}`}
            onClick={() => void askRagQuestion(preset)}
            className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] hover:bg-slate-200 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors text-left"
          >
            {preset}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void askRagQuestion(question);
        }}
        className="flex flex-col sm:flex-row gap-2.5"
      >
        <label htmlFor="legal-rag-input" className="sr-only">
          Coloque a sua dúvida jurídica sobre gestão de combustível
        </label>
        <input
          id="legal-rag-input"
          data-testid="legal-rag-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ex.: Qual a distância mínima entre copas de pinheiro-bravo e eucalipto nos 10–50m?"
          className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]"
        />
        <button
          type="submit"
          data-testid="legal-rag-submit-btn"
          disabled={loading}
          className="min-h-[44px] px-5 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{loading ? 'A pesquisar diplomas...' : 'Consultar Artigos Oficiais'}</span>
        </button>
      </form>

      {errorPt && (
        <p role="alert" className="text-xs font-semibold text-[#DC2626]">
          {errorPt}
        </p>
      )}

      {answer && (
        <div
          data-testid="legal-rag-answer-box"
          className="rounded-xl p-4 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] space-y-3"
        >
          <p className="text-sm text-slate-900 dark:text-slate-100 leading-relaxed whitespace-pre-line">
            {answer.answerPt}
          </p>

          {/* Collapsible Verbatim Statutory Citations */}
          {answer.citations.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2">
              <button
                type="button"
                aria-expanded={showVerbatimCitations}
                data-testid="toggle-rag-citations-btn"
                onClick={() => setShowVerbatimCitations((v) => !v)}
                className="text-xs font-bold text-[#14532D] dark:text-[#4ADE80] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Excertos Legais Verbatim Citados ({answer.citations.length} artigo(s) DR/ICNF)
                </span>
                {showVerbatimCitations ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
              </button>

              {showVerbatimCitations && (
                <div
                  data-testid="legal-rag-citations-list"
                  className="divide-y divide-slate-200 dark:divide-[#263248]"
                >
                  {answer.citations.map((cit) => (
                    <div key={cit.chunkId} className="py-2.5 first:pt-1 last:pb-0.5 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white tabular-nums">
                        <span>
                          {cit.diplomaPt} · {cit.articleRefPt}
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-[11px] text-slate-500">
                            Relevância {(cit.similarityScore * 100).toFixed(0)}%
                          </span>
                          {cit.officialDreUrl && /^https:\/\/(diariodarepublica\.pt|dre\.pt)\//i.test(cit.officialDreUrl) && (
                            <a
                              href={cit.officialDreUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid={`dre-official-link-${cit.chunkId}`}
                              className="inline-flex items-center gap-1 font-semibold text-[#14532D] dark:text-[#4ADE80] hover:underline whitespace-nowrap shrink-0"
                            >
                              <span>Diário da República Oficial</span>
                              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                        “{cit.verbatimExcerptPt}”
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <p className="pt-2 border-t border-slate-200 dark:border-[#263248] text-[11px] text-slate-500 dark:text-slate-400">
            {answer.legalDisclaimerPt}
          </p>
        </div>
      )}

      <EnforcementNoticeSimulatorModal
        isOpen={showNoticeModal}
        onClose={() => setShowNoticeModal(false)}
        activeParcel={parcel}
        onRequestExpress72hQuote={onRequestExpressQuote}
      />
    </section>
  );
};
