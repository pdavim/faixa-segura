import { useCallback, useState } from 'react';
import type React from 'react';
import type L from 'leaflet';
import type {
  CadastralCascadeCandidate,
  CadastralPointResolutionResponse,
  LatLon,
  MunicipalityInfo,
  ParcelRecord,
} from '../types/domain.ts';
import { computeNormalizedGeometryMd5Epsg3763 } from '../lib/ptProjections.ts';
import { buildLocalParcelRecord } from '../lib/offlineParcelBuilder.ts';
import type {
  MultiParcelArchiveCandidate,
  MultiParcelArchiveParseResult,
} from '../lib/bupiImporter.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';
import { synthesizeDeterministicCadastreContext } from '../lib/vectorContextIngestor.ts';
import type { MapToolMode } from '../components/map/MapCanvasCore.tsx';

export function useCadastralSnapAndBatch(params: {
  activeParcel: ParcelRecord;
  municipalities: MunicipalityInfo[];
  isOnline: boolean;
  mapInstanceRef: React.MutableRefObject<L.Map | null>;
  onSelectParcel: (parcelId: string) => void;
  onCreateParcel: (newParcel: ParcelRecord) => void;
  onUpdateParcel?: (updatedParcel: ParcelRecord) => void;
  onNavigateTab: (tab: 'today' | 'map' | 'certify' | 'providers' | 'docs', subMode?: string) => void;
  setMapToolMode: React.Dispatch<React.SetStateAction<MapToolMode>>;
}) {
  const {
    activeParcel,
    municipalities,
    isOnline,
    mapInstanceRef,
    onSelectParcel,
    onCreateParcel,
    onUpdateParcel,
    onNavigateTab,
    setMapToolMode,
  } = params;

  const [snapResolution, setSnapResolution] = useState<CadastralPointResolutionResponse | null>(
    null
  );
  const [snapLoading, setSnapLoading] = useState(false);
  const [snapSelectedCandidateIndex, setSnapSelectedCandidateIndex] = useState(0);
  const [batchArchiveResult, setBatchArchiveResult] =
    useState<MultiParcelArchiveParseResult | null>(null);

  const handleResolveSnapPoint = useCallback(
    async (pt: LatLon, simulateRggConflict = false) => {
      setSnapLoading(true);
      setSnapSelectedCandidateIndex(0);
      try {
        const qs = new URLSearchParams({
          lat: pt.lat.toFixed(6),
          lon: pt.lon.toFixed(6),
        });
        if (simulateRggConflict) {
          qs.set('simulateRggConflict', '1');
        }
        const resp = await authFetch(`/api/v1/parcels/resolve-point?${qs.toString()}`);
        if (resp.ok) {
          const data = (await resp.json()) as CadastralPointResolutionResponse;
          setSnapResolution(data);
          if (data.primaryCandidate?.verticesWgs84[0]) {
            mapInstanceRef.current?.panTo([pt.lat, pt.lon]);
          }
          setSnapLoading(false);
          return;
        }
      } catch {
        // Offline fallback below
      }

      const offlineVertices: LatLon[] = [
        { lat: Number((pt.lat - 0.00024).toFixed(6)), lon: Number((pt.lon - 0.00032).toFixed(6)) },
        { lat: Number((pt.lat - 0.00022).toFixed(6)), lon: Number((pt.lon + 0.00034).toFixed(6)) },
        { lat: Number((pt.lat + 0.00025).toFixed(6)), lon: Number((pt.lon + 0.00031).toFixed(6)) },
        { lat: Number((pt.lat + 0.00023).toFixed(6)), lon: Number((pt.lon - 0.0003).toFixed(6)) },
      ];
      const offlineCand: CadastralCascadeCandidate = {
        candidateId: `offline-snap-${Date.now()}`,
        tier: '1B_BUPI_RGG',
        tierBadgePt: 'Nível 1B · Síntese Local Offline',
        referenceCode: `RGG-${activeParcel.dico}-LOCAL`,
        labelPt: `Prédio ${activeParcel.municipality} (Offline)`,
        dico: activeParcel.dico,
        dicofre: activeParcel.dicofre,
        municipality: activeParcel.municipality,
        parish: activeParcel.parish,
        areaM2: 1850,
        landClassRecommendation: 'FOREST_SCRUB',
        verticesWgs84: offlineVertices,
        geometryNormalizedMd5: computeNormalizedGeometryMd5Epsg3763(offlineVertices),
        hasRggBoundaryConflict: false,
        overlapAreaM2: 0,
        overlapPct: 0,
        sourceAuthorityPt: 'Motor Local EPSG:3763 (Sem Rede)',
      };
      setSnapResolution({
        resolved: true,
        queriedPoint: pt,
        tier: '1B_BUPI_RGG',
        tierSummaryPt: 'Polígono gerado localmente em EPSG:3763 para confirmação num toque.',
        sourceMode: 'DETERMINISTIC_PT_FALLBACK',
        hasRggBoundaryConflict: false,
        overlapAreaM2: 0,
        overlapPct: 0,
        primaryCandidate: offlineCand,
        candidates: [offlineCand],
      });
      setSnapLoading(false);
    },
    [
      activeParcel.dico,
      activeParcel.dicofre,
      activeParcel.municipality,
      activeParcel.parish,
      mapInstanceRef,
    ]
  );

  const handleConfirmSnapOwnParcel = useCallback(
    async (candidate: CadastralCascadeCandidate, customLabel: string) => {
      const targetDico =
        candidate.dico && municipalities.some((m) => m.dico === candidate.dico)
          ? candidate.dico
          : activeParcel.dico;
      const muniSuffix = candidate.municipality ? ` (${candidate.municipality})` : '';
      const cleanLabel =
        muniSuffix && customLabel.endsWith(muniSuffix)
          ? customLabel.slice(0, -muniSuffix.length).trim()
          : customLabel.trim();
      let created: ParcelRecord | null = null;
      if (isOnline) {
        try {
          const res = await authFetch('/api/parcels', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              label: cleanLabel,
              dico: targetDico,
              bupiRggId: candidate.referenceCode,
              vertices: candidate.verticesWgs84,
              landClass: candidate.landClassRecommendation,
              hasEredesLine: false,
            }),
          });
          if (res.ok) {
            created = (await res.json()) as ParcelRecord;
          }
        } catch {
          // Local fallback below
        }
      }
      if (!created) {
        created = buildLocalParcelRecord({
          label: cleanLabel,
          dico: targetDico,
          matrixArticle:
            candidate.tier === '1A_DGT_CADASTRE'
              ? `NIP ${candidate.referenceCode}`
              : `Ref. ${candidate.referenceCode}`,
          vertices: candidate.verticesWgs84,
          landClass: candidate.landClassRecommendation,
          hasEredesLine: false,
          municipalities,
        });
      }
      onCreateParcel(created);
      setSnapResolution(null);
      setMapToolMode('INSPECT');
    },
    [activeParcel.dico, isOnline, municipalities, onCreateParcel, setMapToolMode]
  );

  const handleAssignSnapNeighborParcel = useCallback(
    (candidate: CadastralCascadeCandidate) => {
      const baseCtx =
        activeParcel.vectorContext ??
        synthesizeDeterministicCadastreContext({
          parcelVertices: activeParcel.vertices,
          buildingCenter: activeParcel.buildingCenter,
          hasEredesLine: activeParcel.hasEredesLine,
          eredesType: activeParcel.eredesType,
          hasProtectedOaks: activeParcel.hasProtectedOaks,
        });
      const updatedNeighborParcels = [
        {
          id: candidate.candidateId,
          label: candidate.labelPt,
          bupiRef: candidate.referenceCode,
          polygon: candidate.verticesWgs84,
          ndvi: 0.72,
        },
        ...(baseCtx.neighborParcels ?? []).filter((n) => n.id !== candidate.candidateId),
      ];
      onUpdateParcel?.({
        ...activeParcel,
        neighborInfo: {
          ...activeParcel.neighborInfo,
          bupiRef: candidate.referenceCode,
        },
        vectorContext: {
          ...baseCtx,
          neighborParcels: updatedNeighborParcels,
        },
      });
      setSnapResolution(null);
      onNavigateTab('certify', 'neighbor');
    },
    [activeParcel, onNavigateTab, onUpdateParcel]
  );

  const handleImportSelectedBatchParcels = useCallback(
    async (selectedCandidates: MultiParcelArchiveCandidate[]) => {
      let lastCreated: ParcelRecord | null = null;
      for (const item of selectedCandidates) {
        let created: ParcelRecord | null = null;
        if (isOnline) {
          try {
            const res = await authFetch('/api/parcels', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                label: item.label,
                dico: activeParcel.dico,
                bupiRggId: item.bupiRggCode,
                matrixArticle: item.matrixArticle,
                vertices: item.verticesWgs84,
                landClass: 'FOREST_SCRUB',
                hasEredesLine: false,
              }),
            });
            if (res.ok) {
              created = (await res.json()) as ParcelRecord;
            }
          } catch {
            // Local fallback below
          }
        }
        if (!created) {
          created = buildLocalParcelRecord({
            label: item.label,
            dico: activeParcel.dico,
            matrixArticle: item.matrixArticle || item.bupiRggCode || 'Importação em Lote',
            vertices: item.verticesWgs84,
            landClass: 'FOREST_SCRUB',
            hasEredesLine: false,
            municipalities,
          });
        }
        onCreateParcel(created);
        lastCreated = created;
      }
      setBatchArchiveResult(null);
      if (lastCreated) {
        onSelectParcel(lastCreated.id);
      }
      setMapToolMode('INSPECT');
    },
    [activeParcel.dico, isOnline, municipalities, onCreateParcel, onSelectParcel, setMapToolMode]
  );

  return {
    snapResolution,
    setSnapResolution,
    snapLoading,
    snapSelectedCandidateIndex,
    setSnapSelectedCandidateIndex,
    batchArchiveResult,
    setBatchArchiveResult,
    handleResolveSnapPoint,
    handleConfirmSnapOwnParcel,
    handleAssignSnapNeighborParcel,
    handleImportSelectedBatchParcels,
  };
}
