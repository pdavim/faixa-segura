import React, { useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Leaf, Upload, X } from 'lucide-react';
import type { BotanicalSpeciesScanResult, ParcelRecord } from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface SpeciesScannerModalProps {
  parcel: ParcelRecord;
  onClose: () => void;
  onMarkProtectedOaks?: (speciesLabelPt: string) => void;
}

type LeafTrait =
  | 'NEEDLES'
  | 'LEATHERY_SPINY_EVERGREEN'
  | 'GLOSSY_UNDULATE_SPINY_RED_BERRIES'
  | 'BIPINNATE_YELLOW_FLOWERS'
  | 'LANCEOLATE_AROMATIC'
  | 'BROAD_DECIDUOUS';

type BarkTrait =
  | 'THICK_CORKY_FISSURED'
  | 'SMOOTH_PEELING_STRIPS'
  | 'DARK_SCALY_PLATES'
  | 'SMOOTH_GREY_GREEN';

function localOfflineBotanicalFallback(
  leafType: LeafTrait,
  barkType: BarkTrait
): BotanicalSpeciesScanResult {
  if (leafType === 'GLOSSY_UNDULATE_SPINY_RED_BERRIES') {
    return {
      commonNamePt: 'Azevinho Espontâneo',
      scientificName: 'Ilex aquifolium',
      confidencePct: 95,
      legalStatus: 'PROHIBITED_HOLLY',
      legalBasisPt: 'Decreto-Lei n.º 423/89 + Despacho n.º 675/2026 (Proteção Integral do Azevinho)',
      pruningOrFellingActionPt:
        'CORTE TOTAL OU PARCIAL ESTRITAMENTE PROIBIDO (incluindo arranque ou desramação), mesmo em faixa de gestão de combustível. Limpar apenas estrato herbáceo seco envolvente.',
      spacingRequirementM: 4,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (barkType === 'THICK_CORKY_FISSURED' || leafType === 'LEATHERY_SPINY_EVERGREEN') {
    const isCork = barkType === 'THICK_CORKY_FISSURED';
    return {
      commonNamePt: isCork ? 'Sobreiro' : 'Azinheira',
      scientificName: isCork ? 'Quercus suber' : 'Quercus rotundifolia',
      confidencePct: 92,
      legalStatus: 'ICNF_PERMIT_QUERCUS',
      legalBasisPt: 'Decreto-Lei n.º 169/2001 (Proteção do Sobreiro e Azinheira)',
      pruningOrFellingActionPt:
        'Abate e poda condicionados a autorização prévia obrigatória do ICNF. Apenas limpeza de mato sob a copa sem ferir raízes nem cortiça.',
      spacingRequirementM: 4,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (leafType === 'BIPINNATE_YELLOW_FLOWERS') {
    return {
      commonNamePt: 'Mimosa / Acácia',
      scientificName: 'Acacia dealbata',
      confidencePct: 94,
      legalStatus: 'INVASIVE_MANDATORY_CONTROL',
      legalBasisPt: 'Decreto-Lei n.º 92/2019 (Espécies Exóticas Invasoras)',
      pruningOrFellingActionPt:
        'Remoção prioritária na faixa de gestão de combustível; recomenda-se descasque/anelamento para travar rebentação.',
      spacingRequirementM: 4,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  if (leafType === 'NEEDLES' || leafType === 'LANCEOLATE_AROMATIC' || barkType === 'SMOOTH_PEELING_STRIPS') {
    const isPine = leafType === 'NEEDLES';
    return {
      commonNamePt: isPine ? 'Pinheiro-bravo' : 'Eucalipto-comum',
      scientificName: isPine ? 'Pinus pinaster' : 'Eucalyptus globulus',
      confidencePct: 92,
      legalStatus: 'HIGH_FUEL_RESINOUS',
      legalBasisPt: 'Anexo I do Despacho n.º 675/2026 + DL n.º 82/2021',
      pruningOrFellingActionPt:
        'Espécie de elevada inflamabilidade: exige afastamento mínimo de 10 m entre copas e desramação até 4 m do solo.',
      spacingRequirementM: 10,
      providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
    };
  }
  return {
    commonNamePt: 'Folhosa Autóctone (Carvalho / Castanheiro)',
    scientificName: 'Quercus robur / Castanea sativa',
    confidencePct: 86,
    legalStatus: 'STANDARD_BROADLEAF',
    legalBasisPt: 'Anexo I do Despacho n.º 675/2026',
    pruningOrFellingActionPt:
      'Afastamento mínimo de 4 m entre copas na Zona 3 (10–50 m) e ausência de ramos sobre o telhado.',
    spacingRequirementM: 4,
    providerLabel: 'Chave Dicotómica Silvícola Offline (ICNF)',
  };
}

export const SpeciesScannerModal: React.FC<SpeciesScannerModalProps> = ({
  parcel,
  onClose,
  onMarkProtectedOaks,
}) => {
  const [tab, setTab] = useState<'KEY' | 'PHOTO'>('KEY');
  const [leafType, setLeafType] = useState<LeafTrait>('LEATHERY_SPINY_EVERGREEN');
  const [barkType, setBarkType] = useState<BarkTrait>('THICK_CORKY_FISSURED');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [result, setResult] = useState<BotanicalSpeciesScanResult | null>(null);
  const [appliedToParcel, setAppliedToParcel] = useState(false);

  const handlePhotoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorPt(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImagePreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const biogeographicContext = {
    dicofre: parcel.dicofre,
    dico: parcel.dico,
    cosForestClassPt: parcel.landClass,
  };

  const runBotanicalKey = async () => {
    setLoading(true);
    setErrorPt(null);
    setAppliedToParcel(false);
    try {
      const resp = await authFetch('/api/v1/ai/species-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'botanical_key',
          parcelId: parcel.id,
          biogeographicContext,
          traits: { leafType, barkType },
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as BotanicalSpeciesScanResult;
        setResult(data);
      } else {
        setResult(localOfflineBotanicalFallback(leafType, barkType));
      }
    } catch {
      setResult(localOfflineBotanicalFallback(leafType, barkType));
    } finally {
      setLoading(false);
    }
  };

  const runGeminiVisionScan = async (overrideBase64?: string) => {
    const targetPreview = overrideBase64 ?? imagePreview;
    if (!targetPreview) {
      setErrorPt('Carregue uma fotografia de folha ou casca antes de analisar.');
      return;
    }
    setLoading(true);
    setErrorPt(null);
    setAppliedToParcel(false);
    try {
      const resp = await authFetch('/api/v1/ai/species-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'gemini',
          parcelId: parcel.id,
          biogeographicContext,
          imageBase64: targetPreview,
          userNotes: notes.trim() || undefined,
        }),
      });
      const json = (await resp.json()) as BotanicalSpeciesScanResult & { error?: string };
      if (!resp.ok) {
        setErrorPt(
          json.error ||
            'Serviço de visão indisponível neste momento. Utilize o separador Chave Botânica Offline.'
        );
        return;
      }
      setResult(json);
    } catch {
      setErrorPt('Sem ligação de rede para visão remota. Utilize a Chave Botânica Offline.');
    } finally {
      setLoading(false);
    }
  };

  const isStrictProtected =
    result?.legalStatus === 'PROHIBITED_HOLLY' ||
    result?.legalStatus === 'ICNF_PERMIT_QUERCUS' ||
    result?.legalStatus === 'PROTECTED_QUERCUS';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="species-scanner-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-slate-900 dark:text-slate-100 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Identificação Silvícola · DL n.º 169/2001 · DL n.º 423/89 · Despacho n.º 675/2026
            </p>
            <h2 id="species-scanner-title" className="mt-1 text-lg font-bold tracking-tight">
              Verificador de Espécies Protegidas e Invasoras
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar Verificador de Espécies"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1">
          <button
            type="button"
            onClick={() => {
              setTab('KEY');
              setErrorPt(null);
            }}
            className={`flex-1 min-h-[42px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'KEY'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Chave Botânica Offline (ICNF)
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('PHOTO');
              setErrorPt(null);
            }}
            className={`flex-1 min-h-[42px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'PHOTO'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Fotografia Folha / Casca
          </button>
        </div>

        {tab === 'KEY' ? (
          <div className="mt-4 space-y-3">
            <div>
              <label
                htmlFor="species-leaf-select"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Morfologia da Folha
              </label>
              <select
                id="species-leaf-select"
                value={leafType}
                onChange={(e) => setLeafType(e.target.value as LeafTrait)}
                className="mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="LEATHERY_SPINY_EVERGREEN">
                  Folha persistente coriácea, verde-escura c/ página inferior esbranquiçada (Sobreiro / Azinheira)
                </option>
                <option value="GLOSSY_UNDULATE_SPINY_RED_BERRIES">
                  Folha muito brilhante ondulada com espinhos agudos e bagas vermelhas (Azevinho Espontâneo)
                </option>
                <option value="NEEDLES">
                  Agulhas longas agrupadas aos pares e pinhas (Conífera / Pinheiro)
                </option>
                <option value="LANCEOLATE_AROMATIC">
                  Folha alongada em foice com forte aroma a óleo essencial (Eucalipto)
                </option>
                <option value="BIPINNATE_YELLOW_FLOWERS">
                  Folha recomposta miúda plumosa / flores amarelas em pompom (Acácia / Mimosa)
                </option>
                <option value="BROAD_DECIDUOUS">
                  Folha larga lobada ou serrada caduca (Carvalho / Castanheiro / Fruteira)
                </option>
              </select>
            </div>

            <div>
              <label
                htmlFor="species-bark-select"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Textura do Tronco / Casca
              </label>
              <select
                id="species-bark-select"
                value={barkType}
                onChange={(e) => setBarkType(e.target.value as BarkTrait)}
                className="mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="THICK_CORKY_FISSURED">
                  Casca espessa suberosa / cortiça esponjosa ou alaranjada após tiradia
                </option>
                <option value="DARK_SCALY_PLATES">
                  Casca dura cinzento-escura finamente fendilhada em placas pequenas
                </option>
                <option value="SMOOTH_PEELING_STRIPS">
                  Casca lisa que destaca em longas fitas secas pendentes
                </option>
                <option value="SMOOTH_GREY_GREEN">
                  Casca lisa cinzento-esverdeada sem cortiça (ex.: Azevinho / Folhosas jovens)
                </option>
              </select>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={runBotanicalKey}
              className="min-h-[48px] w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-2.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Leaf className="w-4 h-4 shrink-0" />
              {loading ? 'A classificar exemplar…' : 'Classificar Estatuto Legal da Árvore'}
            </button>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <label
              htmlFor="species-photo-input"
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 p-5 cursor-pointer hover:border-emerald-600 transition-colors"
            >
              <Upload className="w-5 h-5 text-slate-500 dark:text-slate-400" />
              <span className="mt-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                Carregar fotografia de folha, fruto ou casca
              </span>
              <span className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                JPG, PNG ou WebP · Processado no servidor sem expor chaves no navegador
              </span>
              <input
                id="species-photo-input"
                type="file"
                accept="image/*"
                onChange={handlePhotoFileChange}
                className="sr-only"
              />
            </label>

            {imagePreview && (
              <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                <img
                  src={imagePreview}
                  alt="Pré-visualização da amostra botânica carregada"
                  referrerPolicy="no-referrer"
                  className="h-36 w-full object-cover"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="species-notes-input"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Observações de campo (opcional)
              </label>
              <input
                id="species-notes-input"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ex.: exemplar adulto junto ao muro sul de Sintra"
                className="mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => void runGeminiVisionScan()}
                className="min-h-[48px] w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-emerald-700 hover:bg-slate-800 dark:hover:bg-emerald-800 px-4 py-2.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4 shrink-0" />
                {loading ? 'A analisar fotografia…' : 'Analisar Fotografia Botânica'}
              </button>

              <button
                type="button"
                data-testid="species-photo-ambiguous-sample-btn"
                disabled={loading}
                onClick={() => {
                  const samplePng =
                    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
                  setImagePreview(samplePng);
                  void runGeminiVisionScan(samplePng);
                }}
                className="min-h-[48px] w-full inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
              >
                Testar Amostra Baixa Nitidez
              </button>
            </div>
          </div>
        )}

        {errorPt && (
          <div className="mt-4 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-800 dark:text-rose-300">
            {errorPt}
          </div>
        )}

        {result && (
          <div
            data-testid={
              result.legalStatus === 'INCONCLUSIVE_DO_NOT_CUT' || result.inconclusive
                ? 'species-inconclusive-warning'
                : 'species-scan-result'
            }
            className={`mt-4 rounded-xl border p-4 space-y-3 ${
              result.legalStatus === 'PROHIBITED_HOLLY'
                ? 'border-rose-400/80 dark:border-rose-600/70 bg-rose-50/90 dark:bg-rose-950/35'
                : result.legalStatus === 'INCONCLUSIVE_DO_NOT_CUT' || result.inconclusive
                  ? 'border-amber-400/80 dark:border-amber-600/70 bg-amber-50/90 dark:bg-amber-950/35'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span>{result.providerLabel}</span>
              <span>·</span>
              <span className="font-mono tabular-nums">
                Confiança {result.confidencePct}% · Copa mín. {result.spacingRequirementM} m
              </span>
            </div>

            <div className="flex items-start gap-2">
              {(result.legalStatus === 'INCONCLUSIVE_DO_NOT_CUT' ||
                result.legalStatus === 'PROHIBITED_HOLLY' ||
                result.inconclusive) && (
                <AlertTriangle
                  className={`w-5 h-5 shrink-0 mt-0.5 ${
                    result.legalStatus === 'PROHIBITED_HOLLY'
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                  aria-hidden="true"
                />
              )}
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {result.commonNamePt}{' '}
                <span className="font-normal italic text-slate-600 dark:text-slate-400">
                  ({result.scientificName})
                </span>
              </h3>
            </div>

            <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
              Enquadramento: {result.legalBasisPt}
            </p>
            <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {result.pruningOrFellingActionPt}
            </p>

            {result.biogeographicPriorNotePt && (
              <p
                data-testid="species-biogeographic-prior-note"
                className="text-[11px] text-slate-600 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800 pt-2"
              >
                Priors Biogeográficos IFN6 / COS2023 ({parcel.municipality} · DICOFRE {parcel.dicofre}):{' '}
                {result.biogeographicPriorNotePt}
              </p>
            )}

            {result.inconclusiveFieldGuide && result.inconclusiveFieldGuide.length > 0 && (
              <div
                data-testid="species-comparative-field-guide"
                className="pt-2 border-t border-amber-300/70 dark:border-amber-800/60 space-y-2"
              >
                <p className="text-xs font-bold text-slate-900 dark:text-white">
                  Guia Visual Comparativo de Proteção Estrita (Antes de Qualquer Corte):
                </p>
                <div className="divide-y divide-amber-200/80 dark:divide-amber-900/50 text-xs">
                  {result.inconclusiveFieldGuide.map((entry) => (
                    <div key={entry.scientificName} className="py-2 space-y-0.5">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {entry.speciesPt}{' '}
                        <span className="font-normal italic text-slate-600 dark:text-slate-400">
                          ({entry.scientificName})
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-700 dark:text-slate-300">
                        <strong>Folha:</strong> {entry.leafTraitsPt} · <strong>Casca:</strong>{' '}
                        {entry.barkTraitsPt}
                      </p>
                      <p className="text-[11px] text-amber-900 dark:text-amber-300 font-medium">
                        {entry.legalProtectionPt}
                      </p>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setTab('KEY')}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  Confirmar na Chave Botânica Offline (ICNF)
                </button>
              </div>
            )}

            {isStrictProtected && onMarkProtectedOaks && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onMarkProtectedOaks(`${result.commonNamePt} (${result.scientificName})`);
                    setAppliedToParcel(true);
                  }}
                  className="min-h-[44px] inline-flex items-center gap-2 rounded-lg border border-emerald-700/40 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 text-xs font-semibold text-emerald-900 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {appliedToParcel
                    ? `Registado em ${parcel.label}`
                    : result.legalStatus === 'PROHIBITED_HOLLY'
                      ? `Registar Interdição Integral (Azevinho) em ${parcel.label}`
                      : `Registar Proteção ICNF em ${parcel.label}`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
