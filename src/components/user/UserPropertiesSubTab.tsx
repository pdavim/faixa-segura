import React, { Suspense, useMemo, useState } from 'react';
import { lazyWithRetry } from '../../lib/lazyWithRetry.tsx';
import {
  CheckCircle2,
  Download,
  Edit3,
  FileCheck2,
  FileText,
  FolderOpen,
  PenTool,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  LandClass,
  LatLon,
  MunicipalityInfo,
  ParcelDocumentCategory,
  ParcelDocumentRecord,
  ParcelRecord,
  UserAccountProfile,
} from '../../types/domain.ts';
import { buildLocalParcelRecord, extractCadernetaOffline } from '../../lib/offlineParcelBuilder.ts';
import {
  PARCEL_DOCUMENT_CATEGORY_LABELS,
  applyParcelUpdate,
  buildDefaultRectangleAroundCenter,
  buildParcelDocumentRecord,
  buildParcelLocalLlmNotePayload,
  filterDocumentsForParcel,
  formatFileSizePt,
  formatVerticesMultiline,
  parseVerticesMultiline,
  validateDocumentUploadInput,
  validateParcelMutationInput,
} from '../../lib/userWorkspaceStore.ts';
import {
  CUSTOM_USER_INPUT_VALUE,
  buildBupiCodeOptions,
  buildMatrixArticleOptions,
  findMunicipalityByDico,
  getDistrictsList,
  getMunicipalitiesByDistrict,
  getParishesByMunicipality,
  resolveDropdownOrCustomValue,
} from '../../data/portugalAdminCatalog.ts';

const ParcelPolygonMapModal = lazyWithRetry(
  () => import('../ParcelPolygonMapModal.tsx').then((m) => ({ default: m.ParcelPolygonMapModal })),
  'Editor de Polígono'
);

const LAND_CLASS_LABELS: Record<LandClass, string> = {
  FOREST_SCRUB: 'Florestal / Mato Contínuo',
  AGRICULTURE: 'Agrícola / Pomar / Olival',
  URBAN_BUILT: 'Urbano Consolidado / Jardim',
};

export interface UserPropertiesSubTabProps {
  profile: UserAccountProfile;
  parcels: ParcelRecord[];
  activeParcel: ParcelRecord;
  allMunicipalities: MunicipalityInfo[];
  parcelDocuments: ParcelDocumentRecord[];
  onSelectParcel: (parcelId: string) => void;
  onCreateParcel: (created: ParcelRecord) => Promise<void> | void;
  onUpdateParcel: (updated: ParcelRecord) => Promise<void> | void;
  onDeleteParcel: (parcelId: string) => Promise<{ ok: boolean; error?: string }>;
  onUploadParcelDocument: (doc: ParcelDocumentRecord) => Promise<void> | void;
  onDeleteParcelDocument: (docId: string) => Promise<void> | void;
  onNavigateTab: (
    tab: 'today' | 'map' | 'certify' | 'providers' | 'docs' | 'user',
    subMode?: string
  ) => void;
}

export const UserPropertiesSubTab: React.FC<UserPropertiesSubTabProps> = ({
  profile,
  parcels,
  activeParcel,
  allMunicipalities,
  parcelDocuments,
  onSelectParcel,
  onCreateParcel,
  onUpdateParcel,
  onDeleteParcel,
  onUploadParcelDocument,
  onDeleteParcelDocument,
  onNavigateTab,
}) => {
  const districtsList = useMemo(() => getDistrictsList(), []);
  const initialNewMuni = useMemo(
    () =>
      findMunicipalityByDico(
        profile.preferredDico || activeParcel.dico || '1111',
        allMunicipalities
      ),
    [profile.preferredDico, activeParcel.dico, allMunicipalities]
  );

  const [parcelSearch, setParcelSearch] = useState('');
  const [showAddParcelForm, setShowAddParcelForm] = useState(() => parcels.length === 0);
  const [newLabel, setNewLabel] = useState('');
  const [newDistrict, setNewDistrict] = useState<string>(initialNewMuni.district);
  const [newDico, setNewDico] = useState<string>(initialNewMuni.dico);
  const [newParishOption, setNewParishOption] = useState<string>(
    () =>
      getParishesByMunicipality({
        dico: initialNewMuni.dico,
        municipalityName: initialNewMuni.name,
      })[0] ?? initialNewMuni.name
  );
  const [newParishCustom, setNewParishCustom] = useState('');
  const [newMatrixOption, setNewMatrixOption] = useState<string>(
    () =>
      buildMatrixArticleOptions({
        landClass: 'FOREST_SCRUB',
        dico: initialNewMuni.dico,
        municipalityName: initialNewMuni.name,
        existingParcels: parcels,
      })[0]?.value ?? 'Rústico — Art.º 204, Secção D'
  );
  const [newMatrixCustom, setNewMatrixCustom] = useState('');
  const [newBupiOption, setNewBupiOption] = useState<string>(
    () =>
      buildBupiCodeOptions({
        dico: initialNewMuni.dico,
        municipalityName: initialNewMuni.name,
        existingParcels: parcels,
      })[0]?.value ?? ''
  );
  const [newBupiCustom, setNewBupiCustom] = useState('');
  const [newLandClass, setNewLandClass] = useState<LandClass>('FOREST_SCRUB');
  const [newAvgSlope, setNewAvgSlope] = useState<number>(12);
  const [newHasEredes, setNewHasEredes] = useState(false);
  const [newHasOaks, setNewHasOaks] = useState(false);
  const [newUserNotes, setNewUserNotes] = useState('');
  const [newCadernetaRaw, setNewCadernetaRaw] = useState('');
  const [newVerticesRaw, setNewVerticesRaw] = useState('');
  const [addParcelError, setAddParcelError] = useState<string | null>(null);
  const [parcelFeedback, setParcelFeedback] = useState<string | null>(null);

  const [editingParcelId, setEditingParcelId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editDistrict, setEditDistrict] = useState('Lisboa');
  const [editDico, setEditDico] = useState('1111');
  const [editParishOption, setEditParishOption] = useState('');
  const [editParishCustom, setEditParishCustom] = useState('');
  const [editMatrixOption, setEditMatrixOption] = useState('');
  const [editMatrixCustom, setEditMatrixCustom] = useState('');
  const [editBupiOption, setEditBupiOption] = useState('');
  const [editBupiCustom, setEditBupiCustom] = useState('');
  const [editLandClass, setEditLandClass] = useState<LandClass>('FOREST_SCRUB');
  const [editSlope, setEditSlope] = useState<number>(12);
  const [editHasEredes, setEditHasEredes] = useState(false);
  const [editHasOaks, setEditHasOaks] = useState(false);
  const [editUserNotes, setEditUserNotes] = useState('');
  const [editVerticesRaw, setEditVerticesRaw] = useState('');
  const [editVerticesTouched, setEditVerticesTouched] = useState(false);
  const [showEditVertices, setShowEditVertices] = useState(true);
  const [editParcelError, setEditParcelError] = useState<string | null>(null);

  const [polygonMapTarget, setPolygonMapTarget] = useState<
    { mode: 'new' } | { mode: 'edit'; parcel: ParcelRecord } | null
  >(null);

  const [confirmDeleteParcelId, setConfirmDeleteParcelId] = useState<string | null>(null);
  const [deleteParcelError, setDeleteParcelError] = useState<string | null>(null);

  const [uploadOpenParcelId, setUploadOpenParcelId] = useState<string | null>(null);
  const [docCategory, setDocCategory] = useState<ParcelDocumentCategory>('CADERNETA_PREDIAL');
  const [docNotes, setDocNotes] = useState('');
  const [docUploadError, setDocUploadError] = useState<string | null>(null);
  const [uploadingParcelId, setUploadingParcelId] = useState<string | null>(null);

  const [familyEmailDrafts, setFamilyEmailDrafts] = useState<Record<string, string>>({});
  const [familyEmailErrors, setFamilyEmailErrors] = useState<Record<string, string | null>>({});

  const newMunicipalitiesForDistrict = useMemo(
    () => getMunicipalitiesByDistrict(newDistrict, allMunicipalities),
    [newDistrict, allMunicipalities]
  );
  const selectedNewMuni = useMemo(
    () => findMunicipalityByDico(newDico, allMunicipalities),
    [newDico, allMunicipalities]
  );
  const newParishesForMuni = useMemo(
    () =>
      getParishesByMunicipality({
        dico: selectedNewMuni.dico,
        municipalityName: selectedNewMuni.name,
      }),
    [selectedNewMuni.dico, selectedNewMuni.name]
  );
  const newMatrixOptions = useMemo(
    () =>
      buildMatrixArticleOptions({
        landClass: newLandClass,
        dico: selectedNewMuni.dico,
        municipalityName: selectedNewMuni.name,
        existingParcels: parcels,
        currentValue:
          newMatrixOption !== CUSTOM_USER_INPUT_VALUE ? newMatrixOption : undefined,
      }),
    [newLandClass, selectedNewMuni.dico, selectedNewMuni.name, parcels, newMatrixOption]
  );
  const newBupiOptions = useMemo(
    () =>
      buildBupiCodeOptions({
        dico: selectedNewMuni.dico,
        municipalityName: selectedNewMuni.name,
        existingParcels: parcels,
        currentValue:
          newBupiOption !== CUSTOM_USER_INPUT_VALUE ? newBupiOption : undefined,
      }),
    [selectedNewMuni.dico, selectedNewMuni.name, parcels, newBupiOption]
  );

  const editMunicipalitiesForDistrict = useMemo(
    () => getMunicipalitiesByDistrict(editDistrict, allMunicipalities),
    [editDistrict, allMunicipalities]
  );
  const selectedEditMuni = useMemo(
    () => findMunicipalityByDico(editDico, allMunicipalities),
    [editDico, allMunicipalities]
  );
  const editingParcelObj = useMemo(
    () => (editingParcelId ? parcels.find((p) => p.id === editingParcelId) ?? null : null),
    [editingParcelId, parcels]
  );
  const editParishesForMuni = useMemo(
    () =>
      getParishesByMunicipality({
        dico: selectedEditMuni.dico,
        municipalityName: selectedEditMuni.name,
        currentParish:
          editingParcelObj && editingParcelObj.dico === selectedEditMuni.dico
            ? editingParcelObj.parish
            : undefined,
      }),
    [selectedEditMuni.dico, selectedEditMuni.name, editingParcelObj]
  );
  const editMatrixOptions = useMemo(
    () =>
      buildMatrixArticleOptions({
        landClass: editLandClass,
        dico: selectedEditMuni.dico,
        municipalityName: selectedEditMuni.name,
        existingParcels: parcels,
        currentValue:
          editMatrixOption !== CUSTOM_USER_INPUT_VALUE ? editMatrixOption : undefined,
      }),
    [editLandClass, selectedEditMuni.dico, selectedEditMuni.name, parcels, editMatrixOption]
  );
  const editBupiOptions = useMemo(
    () =>
      buildBupiCodeOptions({
        dico: selectedEditMuni.dico,
        municipalityName: selectedEditMuni.name,
        existingParcels: parcels,
        currentValue:
          editBupiOption !== CUSTOM_USER_INPUT_VALUE ? editBupiOption : undefined,
      }),
    [selectedEditMuni.dico, selectedEditMuni.name, parcels, editBupiOption]
  );

  const filteredParcels = useMemo(() => {
    const q = parcelSearch.trim().toLowerCase();
    if (!q) return parcels;
    return parcels.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        (p.district ?? '').toLowerCase().includes(q) ||
        p.municipality.toLowerCase().includes(q) ||
        p.parish.toLowerCase().includes(q) ||
        p.bupiRggId.toLowerCase().includes(q) ||
        p.matrixArticle.toLowerCase().includes(q) ||
        (p.userNotes ?? '').toLowerCase().includes(q)
    );
  }, [parcels, parcelSearch]);

  const handleAddFamilyViewerEmail = async (parcel: ParcelRecord) => {
    const raw = (familyEmailDrafts[parcel.id] ?? '').trim().toLowerCase();
    const existing = parcel.sharedViewerEmails ?? [];
    if (!raw || raw.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
      setFamilyEmailErrors((prev) => ({
        ...prev,
        [parcel.id]: 'Indique um endereço de email válido (máx. 120 caracteres).',
      }));
      return;
    }
    if (existing.includes(raw)) {
      setFamilyEmailErrors((prev) => ({
        ...prev,
        [parcel.id]: 'Este familiar/co-herdeiro já tem acesso de leitura.',
      }));
      return;
    }
    if (existing.length >= 10) {
      setFamilyEmailErrors((prev) => ({
        ...prev,
        [parcel.id]: 'Limite máximo de 10 familiares/co-herdeiros atingido para esta parcela.',
      }));
      return;
    }
    setFamilyEmailErrors((prev) => ({ ...prev, [parcel.id]: null }));
    setFamilyEmailDrafts((prev) => ({ ...prev, [parcel.id]: '' }));
    await onUpdateParcel({
      ...parcel,
      sharedViewerEmails: [...existing, raw],
    });
  };

  const handleRemoveFamilyViewerEmail = async (parcel: ParcelRecord, emailToRemove: string) => {
    const existing = parcel.sharedViewerEmails ?? [];
    await onUpdateParcel({
      ...parcel,
      sharedViewerEmails: existing.filter((em) => em !== emailToRemove),
    });
  };

  const handleNewDistrictChange = (nextDistrict: string) => {
    setNewDistrict(nextDistrict);
    const munis = getMunicipalitiesByDistrict(nextDistrict, allMunicipalities);
    const firstMuni = munis[0] ?? allMunicipalities[0];
    setNewDico(firstMuni.dico);
    const parishes = getParishesByMunicipality({
      dico: firstMuni.dico,
      municipalityName: firstMuni.name,
    });
    setNewParishOption(parishes[0] ?? firstMuni.name);
    setNewParishCustom('');
    if (newMatrixOption !== CUSTOM_USER_INPUT_VALUE) {
      const mOpts = buildMatrixArticleOptions({
        landClass: newLandClass,
        dico: firstMuni.dico,
        municipalityName: firstMuni.name,
        existingParcels: parcels,
      });
      setNewMatrixOption(mOpts[0]?.value ?? 'Rústico — Art.º 204, Secção D');
    }
    if (newBupiOption !== CUSTOM_USER_INPUT_VALUE) {
      const bOpts = buildBupiCodeOptions({
        dico: firstMuni.dico,
        municipalityName: firstMuni.name,
        existingParcels: parcels,
      });
      setNewBupiOption(bOpts[0]?.value ?? '');
    }
  };

  const handleNewDicoChange = (nextDico: string) => {
    const muni = findMunicipalityByDico(nextDico, allMunicipalities);
    setNewDistrict(muni.district);
    setNewDico(muni.dico);
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
    });
    setNewParishOption(parishes[0] ?? muni.name);
    setNewParishCustom('');
    if (newMatrixOption !== CUSTOM_USER_INPUT_VALUE) {
      const mOpts = buildMatrixArticleOptions({
        landClass: newLandClass,
        dico: muni.dico,
        municipalityName: muni.name,
        existingParcels: parcels,
      });
      setNewMatrixOption(mOpts[0]?.value ?? 'Rústico — Art.º 204, Secção D');
    }
    if (newBupiOption !== CUSTOM_USER_INPUT_VALUE) {
      const bOpts = buildBupiCodeOptions({
        dico: muni.dico,
        municipalityName: muni.name,
        existingParcels: parcels,
      });
      setNewBupiOption(bOpts[0]?.value ?? '');
    }
  };

  const handleEditDistrictChange = (nextDistrict: string) => {
    setEditDistrict(nextDistrict);
    const munis = getMunicipalitiesByDistrict(nextDistrict, allMunicipalities);
    const firstMuni = munis[0] ?? allMunicipalities[0];
    setEditDico(firstMuni.dico);
    const parishes = getParishesByMunicipality({
      dico: firstMuni.dico,
      municipalityName: firstMuni.name,
    });
    setEditParishOption(parishes[0] ?? firstMuni.name);
    setEditParishCustom('');
    if (!editVerticesTouched) {
      setEditVerticesRaw(
        formatVerticesMultiline(buildDefaultRectangleAroundCenter(firstMuni.defaultCenter))
      );
    }
  };

  const handleEditDicoChange = (nextDico: string) => {
    const muni = findMunicipalityByDico(nextDico, allMunicipalities);
    setEditDistrict(muni.district);
    setEditDico(muni.dico);
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
    });
    setEditParishOption(parishes[0] ?? muni.name);
    setEditParishCustom('');
    if (!editVerticesTouched) {
      setEditVerticesRaw(
        formatVerticesMultiline(buildDefaultRectangleAroundCenter(muni.defaultCenter))
      );
    }
  };

  const handleExtractCadernetaIntoNewForm = () => {
    if (!newCadernetaRaw.trim()) {
      setAddParcelError(
        'Cole um excerto da Caderneta Predial para preencher automaticamente os campos.'
      );
      return;
    }
    const extracted = extractCadernetaOffline(newCadernetaRaw, allMunicipalities);
    const muni = findMunicipalityByDico(extracted.dico, allMunicipalities);
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
    });
    setNewLabel(extracted.suggestedLabel);
    setNewDistrict(muni.district);
    setNewDico(muni.dico);
    setNewParishOption(parishes[0] ?? muni.name);
    setNewParishCustom('');
    setNewMatrixOption(extracted.matrixArticle);
    setNewMatrixCustom('');
    setNewHasOaks(extracted.hasProtectedOaks);
    setNewVerticesRaw(formatVerticesMultiline(extracted.vertices));
    setAddParcelError(null);
  };

  const handleSubmitNewParcel = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddParcelError(null);
    setParcelFeedback(null);

    const validation = validateParcelMutationInput({
      label: newLabel,
      avgSlopePct: newAvgSlope,
    });
    if (!validation.valid) {
      setAddParcelError(validation.error || 'Dados inválidos.');
      return;
    }

    if (newParishOption === CUSTOM_USER_INPUT_VALUE && !newParishCustom.trim()) {
      setAddParcelError('Indique o nome da freguesia no campo personalizado.');
      return;
    }
    if (newMatrixOption === CUSTOM_USER_INPUT_VALUE && !newMatrixCustom.trim()) {
      setAddParcelError(
        'Indique o Artigo Matricial personalizado ou selecione uma opção da lista.'
      );
      return;
    }
    if (newBupiOption === CUSTOM_USER_INPUT_VALUE && !newBupiCustom.trim()) {
      setAddParcelError('Indique o código BUPi personalizado ou selecione uma opção da lista.');
      return;
    }

    const muni = findMunicipalityByDico(newDico, allMunicipalities);
    let vertices = buildDefaultRectangleAroundCenter(muni.defaultCenter);
    if (newVerticesRaw.trim()) {
      const parsed = parseVerticesMultiline(newVerticesRaw);
      if (!parsed.valid) {
        setAddParcelError(parsed.error || 'Coordenadas inválidas.');
        return;
      }
      vertices = parsed.vertices;
    }

    const resolvedParish = resolveDropdownOrCustomValue({
      selectedOption: newParishOption,
      customInput: newParishCustom,
      fallbackValue: muni.name,
    });
    const resolvedMatrix = resolveDropdownOrCustomValue({
      selectedOption: newMatrixOption,
      customInput: newMatrixCustom,
      fallbackValue: 'Rústico — Art.º 204, Secção D',
    });
    const resolvedBupi = resolveDropdownOrCustomValue({
      selectedOption: newBupiOption,
      customInput: newBupiCustom,
      fallbackValue: '',
    });

    const created = buildLocalParcelRecord({
      label: newLabel.trim(),
      district: newDistrict || muni.district,
      dico: muni.dico,
      parish: resolvedParish,
      matrixArticle: resolvedMatrix,
      bupiRggId: resolvedBupi || undefined,
      landClass: newLandClass,
      avgSlopePct: newAvgSlope,
      hasEredesLine: newHasEredes,
      hasProtectedOaks: newHasOaks,
      userNotes: newUserNotes.trim() || undefined,
      vertices,
      municipalities: allMunicipalities,
      ownerUid: profile.uid,
    });

    await onCreateParcel(created);
    setNewLabel('');
    setNewParishCustom('');
    setNewMatrixCustom('');
    setNewBupiCustom('');
    setNewUserNotes('');
    setNewCadernetaRaw('');
    setNewVerticesRaw('');
    setShowAddParcelForm(false);
    setParcelFeedback(
      `Propriedade "${created.label}" adicionada em ${created.district} · ${created.municipality} (${created.spatial.mandatoryCleanAreaM2.toFixed(0)} m² exigíveis).`
    );
  };

  const startEditingParcel = (p: ParcelRecord) => {
    const muni = findMunicipalityByDico(p.dico, allMunicipalities);
    const resolvedDistrict = p.district?.trim() || muni.district;
    const parishes = getParishesByMunicipality({
      dico: muni.dico,
      municipalityName: muni.name,
      currentParish: p.parish,
    });
    const matrixOpts = buildMatrixArticleOptions({
      landClass: p.landClass,
      dico: muni.dico,
      municipalityName: muni.name,
      existingParcels: parcels,
      currentValue: p.matrixArticle,
    });
    const bupiOpts = buildBupiCodeOptions({
      dico: muni.dico,
      municipalityName: muni.name,
      existingParcels: parcels,
      currentValue: p.bupiRggId,
    });

    setEditingParcelId(p.id);
    setConfirmDeleteParcelId(null);
    setDeleteParcelError(null);
    setEditParcelError(null);
    setEditLabel(p.label);
    setEditDistrict(resolvedDistrict);
    setEditDico(muni.dico);
    setEditParishOption(p.parish?.trim() || parishes[0] || muni.name);
    setEditParishCustom('');
    setEditMatrixOption(
      p.matrixArticle?.trim() || matrixOpts[0]?.value || 'Rústico — Art.º 204, Secção D'
    );
    setEditMatrixCustom('');
    setEditBupiOption(p.bupiRggId?.trim() || bupiOpts[0]?.value || '');
    setEditBupiCustom('');
    setEditLandClass(p.landClass);
    setEditSlope(p.avgSlopePct);
    setEditHasEredes(p.hasEredesLine);
    setEditHasOaks(p.hasProtectedOaks);
    setEditUserNotes(p.userNotes ?? '');
    setEditVerticesRaw(formatVerticesMultiline(p.vertices));
    setEditVerticesTouched(false);
    setShowEditVertices(true);
  };

  const handleSaveEditedParcel = async (e: React.FormEvent, existing: ParcelRecord) => {
    e.preventDefault();
    setEditParcelError(null);
    setParcelFeedback(null);

    const validation = validateParcelMutationInput({
      label: editLabel,
      avgSlopePct: editSlope,
    });
    if (!validation.valid) {
      setEditParcelError(validation.error || 'Verifique os campos da propriedade.');
      return;
    }

    if (editParishOption === CUSTOM_USER_INPUT_VALUE && !editParishCustom.trim()) {
      setEditParcelError('Indique o nome da freguesia no campo personalizado.');
      return;
    }
    if (editMatrixOption === CUSTOM_USER_INPUT_VALUE && !editMatrixCustom.trim()) {
      setEditParcelError(
        'Indique o Artigo Matricial personalizado ou selecione uma opção da lista.'
      );
      return;
    }
    if (editBupiOption === CUSTOM_USER_INPUT_VALUE && !editBupiCustom.trim()) {
      setEditParcelError('Indique o código BUPi personalizado ou selecione uma opção da lista.');
      return;
    }

    const muni = findMunicipalityByDico(editDico, allMunicipalities);
    const resolvedParish = resolveDropdownOrCustomValue({
      selectedOption: editParishOption,
      customInput: editParishCustom,
      fallbackValue: existing.parish || muni.name,
    });
    const resolvedMatrix = resolveDropdownOrCustomValue({
      selectedOption: editMatrixOption,
      customInput: editMatrixCustom,
      fallbackValue: existing.matrixArticle,
    });
    const resolvedBupi = resolveDropdownOrCustomValue({
      selectedOption: editBupiOption,
      customInput: editBupiCustom,
      fallbackValue: existing.bupiRggId,
    });

    let nextVertices: LatLon[] | undefined = undefined;
    const recenterOnMuniChange = !editVerticesTouched;

    if (editVerticesTouched || (showEditVertices && editVerticesRaw.trim())) {
      const parsed = parseVerticesMultiline(editVerticesRaw);
      if (!parsed.valid) {
        setEditParcelError(parsed.error || 'Vértices geográficos inválidos.');
        return;
      }
      if (editVerticesTouched || editDico === existing.dico) {
        nextVertices = parsed.vertices;
      }
    }

    const updated = applyParcelUpdate(
      existing,
      {
        label: editLabel,
        district: editDistrict || muni.district,
        dico: muni.dico,
        parish: resolvedParish,
        matrixArticle: resolvedMatrix,
        bupiRggId: resolvedBupi,
        landClass: editLandClass,
        avgSlopePct: editSlope,
        hasEredesLine: editHasEredes,
        hasProtectedOaks: editHasOaks,
        userNotes: editUserNotes,
        vertices: nextVertices,
        recenterVerticesOnMunicipalityChange: recenterOnMuniChange,
      },
      allMunicipalities
    );

    await onUpdateParcel(updated);
    setEditingParcelId(null);
    setParcelFeedback(
      `Propriedade "${updated.label}" atualizada (${updated.district} · ${updated.municipality}) · Faixa obrigatória recalculada: ${updated.spatial.mandatoryCleanAreaM2.toFixed(0)} m².`
    );
  };

  const handleConfirmDeleteParcel = async (parcel: ParcelRecord) => {
    setDeleteParcelError(null);
    setParcelFeedback(null);
    const res = await onDeleteParcel(parcel.id);
    if (!res.ok) {
      setDeleteParcelError(res.error || 'Não foi possível eliminar este terreno.');
      return;
    }
    setConfirmDeleteParcelId(null);
    if (editingParcelId === parcel.id) setEditingParcelId(null);
    if (uploadOpenParcelId === parcel.id) setUploadOpenParcelId(null);
    setParcelFeedback(`Propriedade "${parcel.label}" eliminada da sua carteira.`);
  };

  const handleFileChangeForParcel = async (
    parcel: ParcelRecord,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDocUploadError(null);
    const check = validateDocumentUploadInput({
      parcelId: parcel.id,
      fileName: file.name,
      sizeBytes: file.size,
    });
    if (!check.valid) {
      setDocUploadError(check.error || 'Ficheiro inválido.');
      return;
    }

    setUploadingParcelId(parcel.id);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('Falha ao ler ficheiro local.'));
        reader.readAsDataURL(file);
      });

      const record = buildParcelDocumentRecord({
        parcelId: parcel.id,
        fileName: file.name,
        category: docCategory,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        notes: docNotes,
        dataUrl,
      });

      await onUploadParcelDocument(record);
      setDocNotes('');
      setParcelFeedback(`Documento "${record.fileName}" associado a "${parcel.label}".`);
    } catch {
      setDocUploadError('Não foi possível ler o ficheiro selecionado no dispositivo.');
    } finally {
      setUploadingParcelId(null);
    }
  };

  const handleDownloadParcelDoc = (docRecord: ParcelDocumentRecord) => {
    const href =
      docRecord.dataUrl ||
      `data:text/plain;charset=utf-8,${encodeURIComponent(
        `Documento: ${docRecord.fileName}\nCategoria: ${PARCEL_DOCUMENT_CATEGORY_LABELS[docRecord.category]}\nRegistado em: ${docRecord.uploadedAtIso}\nNotas: ${docRecord.notes || 'Sem notas'}`
      )}`;
    const a = document.createElement('a');
    a.href = href;
    a.download = docRecord.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <label htmlFor="user-parcel-search" className="sr-only">
            Pesquisar terrenos por nome, concelho ou código BUPi
          </label>
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="user-parcel-search"
            type="search"
            value={parcelSearch}
            onChange={(e) => setParcelSearch(e.target.value)}
            placeholder="Filtrar terrenos por nome, concelho, artigo ou BUPi..."
            className="w-full min-h-[44px] pl-9 pr-3.5 py-2 rounded-xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="toolbar-draw-polygon-map-btn"
            onClick={() => {
              const currentEditParcel = editingParcelId
                ? parcels.find((p) => p.id === editingParcelId)
                : null;
              if (currentEditParcel) {
                setPolygonMapTarget({ mode: 'edit', parcel: currentEditParcel });
              } else {
                setShowAddParcelForm(true);
                setAddParcelError(null);
                setPolygonMapTarget({ mode: 'new' });
              }
            }}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <PenTool className="w-3.5 h-3.5 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
            Desenhar Polígono no Mapa
          </button>
          <button
            type="button"
            aria-expanded={showAddParcelForm}
            onClick={() => {
              setShowAddParcelForm((prev) => !prev);
              setAddParcelError(null);
            }}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#166534] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            {showAddParcelForm ? 'Fechar Formulário' : 'Adicionar Propriedade'}
          </button>
        </div>
      </div>

      {parcelFeedback && (
        <div
          role="status"
          className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-400/70 px-4 py-3 text-xs font-semibold text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-3"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#16A34A]" aria-hidden="true" />
            {parcelFeedback}
          </span>
          <button
            type="button"
            onClick={() => setParcelFeedback(null)}
            className="text-xs underline whitespace-nowrap shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {showAddParcelForm && (
        <form
          onSubmit={handleSubmitNewParcel}
          className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#263248]">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Registar Nova Propriedade (BUPi / Matriz Predial)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Calcula automaticamente as faixas regulamentares EPSG:3763 (Despacho n.º 675/2026) com sincronização offline/online automática.
              </p>
            </div>
          </div>

          <div className="space-y-2 pb-4 border-b border-slate-200 dark:border-[#263248]">
            <label
              htmlFor="new-parcel-caderneta"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Preenchimento Rápido por Texto da Caderneta Predial (Opcional)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="new-parcel-caderneta"
                type="text"
                value={newCadernetaRaw}
                onChange={(e) => setNewCadernetaRaw(e.target.value)}
                placeholder="Ex.: Prédio Rústico em Mafra, Artigo Matricial 312 Secção B, com sobreiros..."
                className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={handleExtractCadernetaIntoNewForm}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                Extrair Dados da Caderneta
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="new-parcel-label"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Designação da Propriedade *
              </label>
              <input
                id="new-parcel-label"
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Ex.: Quinta do Pinhal Velho"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="new-parcel-district"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Distrito
              </label>
              <select
                id="new-parcel-district"
                value={newDistrict}
                onChange={(e) => handleNewDistrictChange(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              >
                {districtsList.map((dist) => (
                  <option key={dist} value={dist}>
                    {dist}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="new-parcel-dico"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Concelho (DICO · {newMunicipalitiesForDistrict.length} no distrito)
              </label>
              <select
                id="new-parcel-dico"
                value={newDico}
                onChange={(e) => handleNewDicoChange(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              >
                {newMunicipalitiesForDistrict.map((m) => (
                  <option key={m.dico} value={m.dico}>
                    {m.name} ({m.dico})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <div>
                <label
                  htmlFor="new-parcel-parish"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Freguesia ({selectedNewMuni.name} · {newParishesForMuni.length} no concelho)
                </label>
                <select
                  id="new-parcel-parish"
                  value={newParishOption}
                  onChange={(e) => setNewParishOption(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                >
                  {newParishesForMuni.map((parishName) => (
                    <option key={parishName} value={parishName}>
                      {parishName}
                    </option>
                  ))}
                  <option value={CUSTOM_USER_INPUT_VALUE}>
                    Input do utilizador (inserir manualmente)
                  </option>
                </select>
              </div>
              {newParishOption === CUSTOM_USER_INPUT_VALUE && (
                <div>
                  <label
                    htmlFor="new-parcel-parish-custom"
                    className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Freguesia (Input do utilizador)
                  </label>
                  <input
                    id="new-parcel-parish-custom"
                    type="text"
                    value={newParishCustom}
                    onChange={(e) => setNewParishCustom(e.target.value)}
                    placeholder={`Ex.: Freguesia em ${selectedNewMuni.name}`}
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div>
                <label
                  htmlFor="new-parcel-matrix"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Artigo Matricial
                </label>
                <select
                  id="new-parcel-matrix"
                  value={newMatrixOption}
                  onChange={(e) => setNewMatrixOption(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                >
                  {newMatrixOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {newMatrixOption === CUSTOM_USER_INPUT_VALUE && (
                <div>
                  <label
                    htmlFor="new-parcel-matrix-custom"
                    className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Artigo Matricial (Input do utilizador)
                  </label>
                  <input
                    id="new-parcel-matrix-custom"
                    type="text"
                    value={newMatrixCustom}
                    onChange={(e) => setNewMatrixCustom(e.target.value)}
                    placeholder="Ex.: Rústico — Art.º 508, Secção E"
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div>
                <label
                  htmlFor="new-parcel-bupi"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Código BUPi (RGG)
                </label>
                <select
                  id="new-parcel-bupi"
                  value={newBupiOption}
                  onChange={(e) => setNewBupiOption(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono text-slate-900 dark:text-white"
                >
                  {newBupiOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {newBupiOption === CUSTOM_USER_INPUT_VALUE && (
                <div>
                  <label
                    htmlFor="new-parcel-bupi-custom"
                    className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Código BUPi (Input do utilizador)
                  </label>
                  <input
                    id="new-parcel-bupi-custom"
                    type="text"
                    value={newBupiCustom}
                    onChange={(e) => setNewBupiCustom(e.target.value)}
                    placeholder="Ex.: RGG-2026-41290"
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono text-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="new-parcel-landclass"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Ocupação do Solo
              </label>
              <select
                id="new-parcel-landclass"
                value={newLandClass}
                onChange={(e) => setNewLandClass(e.target.value as LandClass)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              >
                <option value="FOREST_SCRUB">Florestal / Mato Contínuo</option>
                <option value="AGRICULTURE">Agrícola / Pomar / Olival</option>
                <option value="URBAN_BUILT">Urbano Consolidado / Jardim</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="new-parcel-slope"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Declive Médio (%)
              </label>
              <input
                id="new-parcel-slope"
                type="number"
                min={0}
                max={100}
                step={0.1}
                value={newAvgSlope}
                onChange={(e) => setNewAvgSlope(Number(e.target.value))}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-col justify-center gap-2 pt-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={newHasEredes}
                  onChange={(e) => setNewHasEredes(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#14532D]"
                />
                Linha aérea E-REDES atravessa o lote (deduz servidão)
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={newHasOaks}
                  onChange={(e) => setNewHasOaks(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#14532D]"
                />
                Presença de Sobreiros / Azinheiras protegidos (ICNF)
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="new-parcel-vertices"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Vértices WGS84 (latitude, longitude por linha)
              </label>
              <button
                type="button"
                data-testid="open-new-polygon-map-btn"
                onClick={() => setPolygonMapTarget({ mode: 'new' })}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14532D]/10 dark:bg-[#22C55E]/15 border border-[#14532D] dark:border-[#22C55E] text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] hover:bg-[#14532D]/20 dark:hover:bg-[#22C55E]/25 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <PenTool className="w-3.5 h-3.5" aria-hidden="true" />
                Desenhar Propriedade no Mapa
              </button>
            </div>
            <textarea
              id="new-parcel-vertices"
              rows={4}
              value={newVerticesRaw}
              onChange={(e) => setNewVerticesRaw(e.target.value)}
              placeholder={'38.798050, -9.462580\n38.798760, -9.462520\n38.798790, -9.461640'}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Pode introduzir coordenadas manualmente ou abrir o mapa interativo para clicar e arrastar os vértices da propriedade (se ficar vazio gera polígono padrão em {selectedNewMuni.name}).
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="new-parcel-user-notes"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Notas do Utilizador (Extração &amp; Tratamento por Local LLM)
              </label>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {newUserNotes.length} / 2000 carateres
              </span>
            </div>
            <textarea
              id="new-parcel-user-notes"
              rows={3}
              maxLength={2000}
              value={newUserNotes}
              onChange={(e) => setNewUserNotes(e.target.value)}
              placeholder="Registe confrontações, acessos de trator, muros de pedra, marcos cadastrais, espécies observadas ou condicionantes no terreno para extração estruturada por modelo local (Local LLM)..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white leading-relaxed"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Guardado localmente (IndexedDB) e sincronizado automaticamente para posterior extração estruturada por Local LLM no dispositivo, sem envio para chatbots externos.
            </p>
          </div>

          {addParcelError && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626]">
              {addParcelError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowAddParcelForm(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#14532D] hover:bg-[#166534] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap"
            >
              Guardar Nova Propriedade
            </button>
          </div>
        </form>
      )}

      {filteredParcels.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            {parcelSearch.trim()
              ? `Nenhuma propriedade corresponde à pesquisa "${parcelSearch}".`
              : 'Ainda não existem propriedades registadas na sua carteira.'}
          </p>
          {parcelSearch.trim() ? (
            <button
              type="button"
              onClick={() => setParcelSearch('')}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] text-white text-xs font-semibold"
            >
              Limpar Filtro
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAddParcelForm(true)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] text-white text-xs font-semibold"
            >
              Registar Primeiro Terreno
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredParcels.map((parcel) => {
            const isSelected = parcel.id === activeParcel.id;
            const isEditing = editingParcelId === parcel.id;
            const isConfirmingDelete = confirmDeleteParcelId === parcel.id;
            const isUploadOpen = uploadOpenParcelId === parcel.id;
            const docsForParcel = filterDocumentsForParcel(parcelDocuments, parcel.id);

            return (
              <article
                key={parcel.id}
                data-testid={`parcel-card-${parcel.id}`}
                className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        Distrito: {parcel.district || findMunicipalityByDico(parcel.dico, allMunicipalities).district}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {parcel.municipality} (DICO {parcel.dico})
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Freguesia: {parcel.parish}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{parcel.bupiRggId}</span>
                      <span aria-hidden="true">·</span>
                      <span>{parcel.matrixArticle}</span>
                      {isSelected && (
                        <>
                          <span aria-hidden="true">·</span>
                          <strong className="text-[#14532D] dark:text-[#4ADE80]">
                            Terreno Ativo
                          </strong>
                        </>
                      )}
                    </div>
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                      {parcel.label}
                    </h2>
                    <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                      <span>
                        Área Total:{' '}
                        <strong className="font-mono text-slate-900 dark:text-white">
                          {parcel.spatial.totalAreaM2.toFixed(0)} m²
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Faixa Obrigatória:{' '}
                        <strong className="font-mono text-[#14532D] dark:text-[#4ADE80]">
                          {parcel.spatial.mandatoryCleanAreaM2.toFixed(0)} m²
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Declive: {parcel.avgSlopePct}%</span>
                      <span aria-hidden="true">·</span>
                      <span>{LAND_CLASS_LABELS[parcel.landClass]}</span>
                      {parcel.hasEredesLine && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Servidão E-REDES ({parcel.spatial.thirdPartyEasementM2.toFixed(0)} m²)</span>
                        </>
                      )}
                      {parcel.hasProtectedOaks && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Quercíneas Protegidas (DL 169/2001)</span>
                        </>
                      )}
                    </div>
                    {parcel.userNotes?.trim() && (
                      <div
                        data-testid={`parcel-llm-notes-${parcel.id}`}
                        className="pt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                      >
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          Notas de Campo (Local LLM ·{' '}
                          <span className="font-mono">
                            {buildParcelLocalLlmNotePayload(parcel).schemaVersion}
                          </span>
                          ):
                        </span>{' '}
                        <span>{parcel.userNotes}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isSelected}
                      onClick={() => onSelectParcel(parcel.id)}
                      aria-label={`Selecionar ${parcel.label} como terreno ativo`}
                      className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        isSelected
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                          : 'border border-[#14532D] dark:border-[#22C55E] text-[#14532D] dark:text-[#22C55E] hover:bg-[#14532D]/10'
                      }`}
                    >
                      {isSelected ? 'Selecionado' : 'Definir Ativo'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        isEditing ? setEditingParcelId(null) : startEditingParcel(parcel)
                      }
                      aria-label={`Editar propriedade ${parcel.label}`}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      {isEditing ? 'Fechar Edição' : 'Editar'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectParcel(parcel.id);
                        onNavigateTab('certify', 'certificate');
                      }}
                      aria-label={`Emitir Auto SHA-256 para ${parcel.label}`}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Auto SHA-256
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteParcelId(isConfirmingDelete ? null : parcel.id);
                        setDeleteParcelError(null);
                      }}
                      aria-label={`Eliminar propriedade ${parcel.label}`}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Eliminar
                    </button>
                  </div>
                </div>

                {isConfirmingDelete && (
                  <div
                    role="region"
                    aria-label={`Confirmar eliminação de ${parcel.label}`}
                    className="pt-3 border-t border-slate-200 dark:border-[#263248] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-[#DC2626] dark:text-rose-400">
                        {parcels.length <= 1
                          ? 'Não é possível eliminar o único terreno ativo na conta. Adicione outra propriedade primeiro caso pretenda substituir esta.'
                          : `Confirma a eliminação definitiva de "${parcel.label}" e dos respetivos ${docsForParcel.length} documento(s) local(is)?`}
                      </p>
                      {deleteParcelError && (
                        <p role="alert" className="text-xs text-[#DC2626]">
                          {deleteParcelError}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteParcelId(null);
                          setDeleteParcelError(null);
                        }}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap"
                      >
                        Cancelar
                      </button>
                      {parcels.length > 1 && (
                        <button
                          type="button"
                          onClick={() => void handleConfirmDeleteParcel(parcel)}
                          className="min-h-[40px] px-4 py-1.5 rounded-xl bg-[#DC2626] hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap"
                        >
                          Confirmar Eliminação
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isEditing && (
                  <form
                    onSubmit={(e) => void handleSaveEditedParcel(e, parcel)}
                    className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-4"
                  >
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Editar Dados Cadastrais &amp; Características do Terreno
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                      <div>
                        <label
                          htmlFor={`edit-label-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Designação da Propriedade
                        </label>
                        <input
                          id={`edit-label-${parcel.id}`}
                          type="text"
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-district-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Distrito
                        </label>
                        <select
                          id={`edit-district-${parcel.id}`}
                          value={editDistrict}
                          onChange={(e) => handleEditDistrictChange(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                        >
                          {districtsList.map((dist) => (
                            <option key={dist} value={dist}>
                              {dist}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-dico-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Concelho (DICO · {editMunicipalitiesForDistrict.length} no distrito)
                        </label>
                        <select
                          id={`edit-dico-${parcel.id}`}
                          value={editDico}
                          onChange={(e) => handleEditDicoChange(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                        >
                          {editMunicipalitiesForDistrict.map((m) => (
                            <option key={m.dico} value={m.dico}>
                              {m.name} ({m.dico})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-2">
                        <div>
                          <label
                            htmlFor={`edit-parish-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Freguesia ({selectedEditMuni.name} · {editParishesForMuni.length} no concelho)
                          </label>
                          <select
                            id={`edit-parish-${parcel.id}`}
                            value={editParishOption}
                            onChange={(e) => setEditParishOption(e.target.value)}
                            className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                          >
                            {editParishesForMuni.map((parishName) => (
                              <option key={parishName} value={parishName}>
                                {parishName}
                              </option>
                            ))}
                            <option value={CUSTOM_USER_INPUT_VALUE}>
                              Input do utilizador (inserir manualmente)
                            </option>
                          </select>
                        </div>
                        {editParishOption === CUSTOM_USER_INPUT_VALUE && (
                          <div>
                            <label
                              htmlFor={`edit-parish-custom-${parcel.id}`}
                              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                            >
                              Freguesia (Input do utilizador)
                            </label>
                            <input
                              id={`edit-parish-custom-${parcel.id}`}
                              type="text"
                              value={editParishCustom}
                              onChange={(e) => setEditParishCustom(e.target.value)}
                              placeholder={`Ex.: Freguesia em ${selectedEditMuni.name}`}
                              className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                            />
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div>
                          <label
                            htmlFor={`edit-matrix-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Artigo Matricial
                          </label>
                          <select
                            id={`edit-matrix-${parcel.id}`}
                            value={editMatrixOption}
                            onChange={(e) => setEditMatrixOption(e.target.value)}
                            className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                          >
                            {editMatrixOptions.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        {editMatrixOption === CUSTOM_USER_INPUT_VALUE && (
                          <div>
                            <label
                              htmlFor={`edit-matrix-custom-${parcel.id}`}
                              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                            >
                              Artigo Matricial (Input do utilizador)
                            </label>
                            <input
                              id={`edit-matrix-custom-${parcel.id}`}
                              type="text"
                              value={editMatrixCustom}
                              onChange={(e) => setEditMatrixCustom(e.target.value)}
                              placeholder="Ex.: Rústico — Art.º 508, Secção E"
                              className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                            />
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div>
                          <label
                            htmlFor={`edit-bupi-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Código BUPi (RGG)
                          </label>
                          <select
                            id={`edit-bupi-${parcel.id}`}
                            value={editBupiOption}
                            onChange={(e) => setEditBupiOption(e.target.value)}
                            className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
                          >
                            {editBupiOptions.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        {editBupiOption === CUSTOM_USER_INPUT_VALUE && (
                          <div>
                            <label
                              htmlFor={`edit-bupi-custom-${parcel.id}`}
                              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1"
                            >
                              Código BUPi (Input do utilizador)
                            </label>
                            <input
                              id={`edit-bupi-custom-${parcel.id}`}
                              type="text"
                              value={editBupiCustom}
                              onChange={(e) => setEditBupiCustom(e.target.value)}
                              placeholder="Ex.: RGG-2026-41290"
                              className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
                            />
                          </div>
                        )}
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-landclass-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Ocupação do Solo
                        </label>
                        <select
                          id={`edit-landclass-${parcel.id}`}
                          value={editLandClass}
                          onChange={(e) => setEditLandClass(e.target.value as LandClass)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                        >
                          <option value="FOREST_SCRUB">Florestal / Mato Contínuo</option>
                          <option value="AGRICULTURE">Agrícola / Pomar / Olival</option>
                          <option value="URBAN_BUILT">Urbano Consolidado / Jardim</option>
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-slope-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Declive Médio (%)
                        </label>
                        <input
                          id={`edit-slope-${parcel.id}`}
                          type="number"
                          min={0}
                          max={100}
                          step={0.1}
                          value={editSlope}
                          onChange={(e) => setEditSlope(Number(e.target.value))}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>

                      <div className="flex flex-col justify-center gap-1.5 pt-2">
                        <label className="inline-flex items-center gap-2 text-xs text-slate-800 dark:text-slate-200 cursor-pointer min-h-[34px]">
                          <input
                            type="checkbox"
                            checked={editHasEredes}
                            onChange={(e) => setEditHasEredes(e.target.checked)}
                            className="w-4 h-4 rounded accent-[#14532D]"
                          />
                          Linha aérea E-REDES presente
                        </label>
                        <label className="inline-flex items-center gap-2 text-xs text-slate-800 dark:text-slate-200 cursor-pointer min-h-[34px]">
                          <input
                            type="checkbox"
                            checked={editHasOaks}
                            onChange={(e) => setEditHasOaks(e.target.checked)}
                            className="w-4 h-4 rounded accent-[#14532D]"
                          />
                          Sobreiros / Azinheiras protegidos
                        </label>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`edit-vertices-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                        >
                          Vértices WGS84 (latitude, longitude por linha)
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid={`open-edit-polygon-map-${parcel.id}`}
                            onClick={() => setPolygonMapTarget({ mode: 'edit', parcel })}
                            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14532D]/10 dark:bg-[#22C55E]/15 border border-[#14532D] dark:border-[#22C55E] text-xs font-semibold text-[#14532D] dark:text-[#4ADE80] hover:bg-[#14532D]/20 dark:hover:bg-[#22C55E]/25 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                          >
                            <PenTool className="w-3.5 h-3.5" aria-hidden="true" />
                            Desenhar / Editar Propriedade no Mapa
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowEditVertices((v) => !v)}
                            className="text-xs font-semibold text-slate-600 dark:text-slate-400 underline whitespace-nowrap"
                          >
                            {showEditVertices ? 'Ocultar lista' : 'Mostrar lista'}
                          </button>
                        </div>
                      </div>
                      {showEditVertices && (
                        <textarea
                          id={`edit-vertices-${parcel.id}`}
                          rows={4}
                          value={editVerticesRaw}
                          onChange={(e) => {
                            setEditVerticesRaw(e.target.value);
                            setEditVerticesTouched(true);
                          }}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`edit-user-notes-${parcel.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                        >
                          Notas do Utilizador (Extração &amp; Tratamento por Local LLM)
                        </label>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {editUserNotes.length} / 2000 carateres
                        </span>
                      </div>
                      <textarea
                        id={`edit-user-notes-${parcel.id}`}
                        rows={3}
                        maxLength={2000}
                        value={editUserNotes}
                        onChange={(e) => setEditUserNotes(e.target.value)}
                        placeholder="Registe notas de terreno, confrontações, marcos BUPi, obstáculos de acesso ou vegetação para extração e tratamento posterior por Local LLM..."
                        className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white leading-relaxed"
                      />
                    </div>

                    {editParcelError && (
                      <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                        {editParcelError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingParcelId(null)}
                        className="min-h-[42px] px-4 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        className="min-h-[42px] px-5 py-1.5 rounded-xl bg-[#14532D] hover:bg-[#166534] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap"
                      >
                        Guardar Alterações da Propriedade
                      </button>
                    </div>
                  </form>
                )}

                <div className="pt-4 border-t border-slate-200 dark:border-[#263248] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FolderOpen
                        className="w-4 h-4 text-[#14532D] dark:text-[#22C55E] shrink-0"
                        aria-hidden="true"
                      />
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                        Documentos Carregados deste Terreno ({docsForParcel.length})
                      </h3>
                    </div>

                    <button
                      type="button"
                      aria-expanded={isUploadOpen}
                      aria-label={`Carregar documento em ${parcel.label}`}
                      onClick={() => {
                        setUploadOpenParcelId(isUploadOpen ? null : parcel.id);
                        setDocUploadError(null);
                      }}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
                    >
                      <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      {isUploadOpen ? 'Ocultar Upload' : 'Carregar Documento'}
                    </button>
                  </div>

                  {isUploadOpen && (
                    <div className="pt-2 pb-3 border-b border-slate-200 dark:border-[#263248] space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                        <div>
                          <label
                            htmlFor={`doc-cat-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Tipo de Documento
                          </label>
                          <select
                            id={`doc-cat-${parcel.id}`}
                            value={docCategory}
                            onChange={(e) =>
                              setDocCategory(e.target.value as ParcelDocumentCategory)
                            }
                            className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                          >
                            {(
                              Object.keys(
                                PARCEL_DOCUMENT_CATEGORY_LABELS
                              ) as ParcelDocumentCategory[]
                            ).map((cat) => (
                              <option key={cat} value={cat}>
                                {PARCEL_DOCUMENT_CATEGORY_LABELS[cat]}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor={`doc-notes-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Notas / Referência (Opcional)
                          </label>
                          <input
                            id={`doc-notes-${parcel.id}`}
                            type="text"
                            value={docNotes}
                            onChange={(e) => setDocNotes(e.target.value)}
                            placeholder="Ex.: Fatura limpeza maio 2026"
                            className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor={`doc-file-${parcel.id}`}
                            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Selecionar Ficheiro (máx. 4 MB)
                          </label>
                          <input
                            id={`doc-file-${parcel.id}`}
                            type="file"
                            disabled={uploadingParcelId === parcel.id}
                            accept=".pdf,.jpg,.jpeg,.png,.webp,.geojson,.kml,.txt,.csv,.doc,.docx"
                            onChange={(e) => void handleFileChangeForParcel(parcel, e)}
                            className="w-full min-h-[42px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-700 dark:text-slate-300 file:mr-2.5 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:bg-[#14532D] file:text-white dark:file:bg-[#22C55E] dark:file:text-slate-950 file:text-xs file:font-semibold"
                          />
                        </div>
                      </div>

                      {docUploadError && (
                        <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                          {docUploadError}
                        </p>
                      )}
                    </div>
                  )}

                  {docsForParcel.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Sem documentos carregados para este terreno. Guarde aqui a Caderneta Predial, o polígono RGG BUPi, faturas de limpeza ou licenças ICNF.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-[#263248]">
                      {docsForParcel.map((docItem) => (
                        <div
                          key={docItem.id}
                          className="py-2.5 first:pt-1 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5 truncate">
                              <FileText
                                className="w-3.5 h-3.5 text-slate-400 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="truncate">{docItem.fileName}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                              <span>{PARCEL_DOCUMENT_CATEGORY_LABELS[docItem.category]}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono">{formatFileSizePt(docItem.sizeBytes)}</span>
                              <span aria-hidden="true"> · </span>
                              <span>
                                {new Date(docItem.uploadedAtIso).toLocaleDateString('pt-PT')}
                              </span>
                              {docItem.notes && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span>{docItem.notes}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleDownloadParcelDoc(docItem)}
                              aria-label={`Transferir documento ${docItem.fileName}`}
                              className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              Transferir
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDeleteParcelDocument(docItem.id)}
                              aria-label={`Remover documento ${docItem.fileName}`}
                              className="min-h-[36px] px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Remover
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div
                    data-testid={`parcel-family-sharing-${parcel.id}`}
                    className="mt-4 pt-4 border-t border-slate-200 dark:border-[#263248] space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                          Partilha Familiar &amp; Herança Indivisa (Acesso de Leitura)
                        </h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {(parcel.sharedViewerEmails ?? []).length}/10 co-herdeiros ou familiares autorizados a consultar faixas e autos
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <label htmlFor={`share-email-${parcel.id}`} className="sr-only">
                        Email do familiar ou co-herdeiro
                      </label>
                      <input
                        id={`share-email-${parcel.id}`}
                        type="email"
                        maxLength={120}
                        value={familyEmailDrafts[parcel.id] ?? ''}
                        onChange={(e) =>
                          setFamilyEmailDrafts((prev) => ({
                            ...prev,
                            [parcel.id]: e.target.value,
                          }))
                        }
                        placeholder="Ex.: familiar.herdeiro@email.pt"
                        className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => void handleAddFamilyViewerEmail(parcel)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Partilhar Leitura
                      </button>
                    </div>

                    {familyEmailErrors[parcel.id] && (
                      <p role="alert" className="text-xs font-semibold text-[#DC2626]">
                        {familyEmailErrors[parcel.id]}
                      </p>
                    )}

                    {(parcel.sharedViewerEmails ?? []).length > 0 && (
                      <div className="divide-y divide-slate-200 dark:divide-[#263248] text-xs">
                        {(parcel.sharedViewerEmails ?? []).map((em) => (
                          <div
                            key={em}
                            className="py-1.5 flex items-center justify-between gap-2"
                          >
                            <span className="font-mono text-slate-700 dark:text-slate-300 truncate">
                              {em}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRemoveFamilyViewerEmail(parcel, em)}
                              aria-label={`Revogar partilha de ${em}`}
                              className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#DC2626] whitespace-nowrap shrink-0"
                            >
                              Revogar
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {polygonMapTarget && (
        <Suspense fallback={null}>
          <ParcelPolygonMapModal
            isOpen={Boolean(polygonMapTarget)}
            parcelId={
              polygonMapTarget.mode === 'edit' ? polygonMapTarget.parcel.id : 'new-parcel-draft'
            }
            parcelLabel={
              polygonMapTarget.mode === 'edit'
                ? editLabel.trim() || polygonMapTarget.parcel.label
                : newLabel.trim() || 'Nova Propriedade em Registo'
            }
            municipality={
              polygonMapTarget.mode === 'edit' ? selectedEditMuni : selectedNewMuni
            }
            landClass={polygonMapTarget.mode === 'edit' ? editLandClass : newLandClass}
            hasEredesLine={polygonMapTarget.mode === 'edit' ? editHasEredes : newHasEredes}
            initialVertices={(() => {
              if (polygonMapTarget.mode === 'edit') {
                if (editVerticesRaw.trim()) {
                  const parsed = parseVerticesMultiline(editVerticesRaw);
                  if (parsed.valid) return parsed.vertices;
                }
                return polygonMapTarget.parcel.vertices;
              }
              if (newVerticesRaw.trim()) {
                const parsed = parseVerticesMultiline(newVerticesRaw);
                if (parsed.valid) return parsed.vertices;
              }
              return buildDefaultRectangleAroundCenter(selectedNewMuni.defaultCenter);
            })()}
            onClose={() => setPolygonMapTarget(null)}
            onApplyVertices={(appliedVertices) => {
              const formatted = formatVerticesMultiline(appliedVertices);
              if (polygonMapTarget.mode === 'edit') {
                setEditVerticesRaw(formatted);
                setEditVerticesTouched(true);
                setShowEditVertices(true);
                setEditParcelError(null);
              } else {
                setNewVerticesRaw(formatted);
                setAddParcelError(null);
              }
              setPolygonMapTarget(null);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
