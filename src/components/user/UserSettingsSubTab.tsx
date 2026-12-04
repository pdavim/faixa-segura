import React, { useState } from 'react';
import { LogOut, Moon, RefreshCw, Sun, User as UserIcon } from 'lucide-react';
import type {
  MunicipalityInfo,
  ParcelRecord,
  UserAccountProfile,
  UserAppSettings,
} from '../../types/domain.ts';
import { DEFAULT_USER_APP_SETTINGS } from '../../lib/userWorkspaceStore.ts';
import { AccountGdprAndAuditPanel } from '../AccountGdprAndAuditPanel.tsx';

export interface UserSettingsSubTabProps {
  profile: UserAccountProfile;
  activeParcel: ParcelRecord;
  allMunicipalities: MunicipalityInfo[];
  isCloudSession: boolean;
  isFirebaseConfigured: boolean;
  isOnline: boolean;
  darkMode: boolean;
  userSettings: UserAppSettings;
  pendingSyncCount: number;
  isSyncing: boolean;
  lastSyncedAtIso: string | null;
  storageBackend: 'indexeddb' | 'localstorage' | 'memory';
  onUpdateProfile: (params: {
    displayName: string;
    email: string;
    nif: string;
    phone: string;
    preferredDico: string;
  }) => Promise<void>;
  onUpdateSettings: (nextSettings: UserAppSettings) => void;
  onManualSync: () => Promise<void>;
  onSignInGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onOpenThemeSubTab: () => void;
}

export const UserSettingsSubTab: React.FC<UserSettingsSubTabProps> = ({
  profile,
  activeParcel,
  allMunicipalities,
  isCloudSession,
  isFirebaseConfigured,
  isOnline,
  darkMode,
  userSettings,
  pendingSyncCount,
  isSyncing,
  lastSyncedAtIso,
  storageBackend,
  onUpdateProfile,
  onUpdateSettings,
  onManualSync,
  onSignInGoogle,
  onSignOut,
  onOpenThemeSubTab,
}) => {
  const [profName, setProfName] = useState(profile.displayName);
  const [profEmail, setProfEmail] = useState(profile.email);
  const [profNif, setProfNif] = useState(profile.nif);
  const [profPhone, setProfPhone] = useState(profile.phone);
  const [profDico, setProfDico] = useState(profile.preferredDico || activeParcel.dico || '1111');
  const [profSaving, setProfSaving] = useState(false);
  const [profError, setProfError] = useState<string | null>(null);
  const [profSavedMsg, setProfSavedMsg] = useState<string | null>(null);
  const [cloudSignInError, setCloudSignInError] = useState<string | null>(null);

  const handleSaveUserProfileForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfError(null);
    setProfSavedMsg(null);

    const trimmedName = profName.trim();
    if (trimmedName.length < 2) {
      setProfError('Indique o nome completo do titular (mínimo 2 caracteres).');
      return;
    }
    const digitsNif = profNif.replace(/\D/g, '');
    if (digitsNif.length > 0 && digitsNif.length !== 9) {
      setProfError('O NIF deve ter exatamente 9 dígitos numéricos (ou ficar em branco).');
      return;
    }

    setProfSaving(true);
    try {
      await onUpdateProfile({
        displayName: trimmedName,
        email: profEmail.trim() || profile.email,
        nif: digitsNif,
        phone: profPhone.trim(),
        preferredDico: profDico,
      });
      setProfSavedMsg('Informações do utilizador guardadas com sucesso.');
    } catch {
      setProfError('Erro ao guardar os dados do perfil. Tente novamente.');
    } finally {
      setProfSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-6 space-y-5">
        <form
          onSubmit={(e) => void handleSaveUserProfileForm(e)}
          className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
        >
          <div className="pb-3 border-b border-slate-200 dark:border-[#263248]">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <UserIcon className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
              Informações do Utilizador &amp; Dados Fiscais
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Estes dados pré-preenchem automaticamente os Autos de Conformidade SHA-256 e requerimentos GTF.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="user-prof-name"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Nome Completo do Titular / Cabeça de Casal
              </label>
              <input
                id="user-prof-name"
                type="text"
                value={profName}
                onChange={(e) => setProfName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="user-prof-nif"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                NIF (9 dígitos)
              </label>
              <input
                id="user-prof-nif"
                type="text"
                inputMode="numeric"
                maxLength={9}
                value={profNif}
                onChange={(e) => setProfNif(e.target.value)}
                placeholder="Ex.: 218492310"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="user-prof-phone"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Telemóvel / WhatsApp
              </label>
              <input
                id="user-prof-phone"
                type="tel"
                value={profPhone}
                onChange={(e) => setProfPhone(e.target.value)}
                placeholder="Ex.: +351 912 345 678"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="user-prof-email"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Email de Notificações
              </label>
              <input
                id="user-prof-email"
                type="email"
                value={profEmail}
                onChange={(e) => setProfEmail(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="user-prof-dico"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Concelho Preferencial (DICO)
              </label>
              <select
                id="user-prof-dico"
                value={profDico}
                onChange={(e) => setProfDico(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-sm text-slate-900 dark:text-white"
              >
                {allMunicipalities.map((m) => (
                  <option key={m.dico} value={m.dico}>
                    {m.name} ({m.district} · {m.dico})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {profError && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626]">
              {profError}
            </p>
          )}
          {profSavedMsg && (
            <p role="status" className="text-xs font-semibold text-[#16A34A]">
              {profSavedMsg}
            </p>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={profSaving}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#14532D] hover:bg-[#166534] dark:bg-[#22C55E] dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap"
            >
              {profSaving ? 'A guardar...' : 'Guardar Dados do Utilizador'}
            </button>
          </div>
        </form>

        <section className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-3">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Sessão, Armazenamento Offline &amp; Sincronização Automática
          </h2>
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 tabular-nums">
            <p>
              Motor local ativo:{' '}
              <strong className="font-mono text-slate-900 dark:text-white">
                {storageBackend === 'indexeddb'
                  ? 'IndexedDB'
                  : storageBackend === 'memory'
                  ? 'Memória Volátil'
                  : 'localStorage'}
              </strong>{' '}
              · Ligação:{' '}
              <strong>
                {isOnline
                  ? 'Online (Sincronia Automática Ativa)'
                  : 'Offline no Terreno (Fila Automática)'}
              </strong>
            </p>
            <p>
              Operações pendentes na fila de sincronia:{' '}
              <strong className="font-mono text-slate-900 dark:text-white">
                {pendingSyncCount}
              </strong>
              {lastSyncedAtIso
                ? ` · Última sincronização automática: ${new Date(lastSyncedAtIso).toLocaleTimeString('pt-PT')}`
                : ''}
            </p>
          </div>

          {cloudSignInError && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626]">
              {cloudSignInError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              disabled={isSyncing || !isOnline}
              onClick={() => void onManualSync()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {isSyncing ? 'A sincronizar...' : 'Sincronizar Agora'}
            </button>

            {!isCloudSession && isFirebaseConfigured && (
              <button
                type="button"
                onClick={async () => {
                  setCloudSignInError(null);
                  try {
                    await onSignInGoogle();
                  } catch (err) {
                    setCloudSignInError(
                      err instanceof Error ? err.message : 'Não foi possível ligar a conta Google.'
                    );
                  }
                }}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap"
              >
                Associar Conta Google Cloud
              </button>
            )}

            <button
              type="button"
              onClick={() => void onSignOut()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              Terminar Sessão neste Dispositivo
            </button>
          </div>
        </section>
      </div>

      <section className="lg:col-span-6 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-5">
        <div className="pb-3 border-b border-slate-200 dark:border-[#263248] flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Configurações Diversas da Aplicação
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Personalize o modo visual de campo, os alertas meteorológicos IPMA e o comportamento dos dossiês.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-[#263248] p-3.5">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              Tema Visual · {darkMode ? 'Modo Escuro ativo' : 'Modo Solar (Claro) ativo'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Configure o Modo Escuro na definição dedicada de Tema da Galeria User.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenThemeSubTab}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {darkMode ? (
              <Moon className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
            ) : (
              <Sun className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
            )}
            Abrir Definição de Tema
          </button>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-[#263248]">
          <label
            htmlFor="setting-pir-threshold"
            className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            Limiar de Alerta Preventivo de Perigo de Incêndio Rural (IPMA RCM)
          </label>
          <select
            id="setting-pir-threshold"
            value={userSettings.pirAlertThreshold}
            onChange={(e) =>
              onUpdateSettings({
                ...userSettings,
                pirAlertThreshold: Number(e.target.value) === 3 ? 3 : 4,
              })
            }
            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          >
            <option value={3}>Avisar a partir de RCM 3 — Risco Elevado (prudência reforçada)</option>
            <option value={4}>Avisar a partir de RCM 4 — Risco Muito Elevado / Máximo (interdição legal)</option>
          </select>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-[#263248]">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Raio de Alerta de Incêndios e Tempestades nos Seus Terrenos
          </div>
          <div className="grid grid-cols-4 gap-2">
            {([5, 10, 15, 25] as const).map((km) => {
              const active = userSettings.proximityAlertRadiusKm === km;
              return (
                <button
                  key={km}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...userSettings, proximityAlertRadiusKm: km })
                  }
                  className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-mono font-semibold tabular-nums transition-colors ${
                    active
                      ? 'border-[#14532D] bg-[#14532D] text-white dark:bg-[#22C55E] dark:text-slate-950'
                      : 'border-slate-300 dark:border-[#263248] text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {km} km
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-[#263248]">
          <label
            htmlFor="setting-buffer-rule"
            className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            Enquadramento Padrão de Faixa (Decreto-Lei n.º 82/2021)
          </label>
          <select
            id="setting-buffer-rule"
            value={userSettings.defaultBufferRule}
            onChange={(e) =>
              onUpdateSettings({
                ...userSettings,
                defaultBufferRule:
                  e.target.value === '100M_SETTLEMENT' ? '100M_SETTLEMENT' : '50M_BUILDING',
              })
            }
            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
          >
            <option value="50M_BUILDING">50 metros — Edificação isolada em solo rústico</option>
            <option value="100M_SETTLEMENT">100 metros — Aglomerado populacional / interface urbana</option>
          </select>
        </div>

        <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-[#263248]">
          <div className="flex items-center justify-between gap-3 min-h-[40px] text-xs text-slate-800 dark:text-slate-200">
            <span>Sincronia offline/online automática (IndexedDB, API &amp; Cloud)</span>
            <span className="font-mono font-semibold text-[#14532D] dark:text-[#4ADE80] shrink-0">
              Permanente
            </span>
          </div>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer text-xs text-slate-800 dark:text-slate-200">
            <span>Alertar para incêndios rurais próximos de qualquer terreno da carteira</span>
            <input
              type="checkbox"
              checked={userSettings.enableFireProximityAlerts !== false}
              onChange={(e) =>
                onUpdateSettings({
                  ...userSettings,
                  enableFireProximityAlerts: e.target.checked,
                })
              }
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer text-xs text-slate-800 dark:text-slate-200">
            <span>Alertar para tempestades, vento forte e trovoada seca (IPMA)</span>
            <input
              type="checkbox"
              checked={userSettings.enableStormProximityAlerts !== false}
              onChange={(e) =>
                onUpdateSettings({
                  ...userSettings,
                  enableStormProximityAlerts: e.target.checked,
                })
              }
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer text-xs text-slate-800 dark:text-slate-200">
            <span>Prioridade reforçada (+20% raio de vigia) para terrenos em mato / floresta</span>
            <input
              type="checkbox"
              checked={userSettings.prioritizeForestScrubAlerts !== false}
              onChange={(e) =>
                onUpdateSettings({
                  ...userSettings,
                  prioritizeForestScrubAlerts: e.target.checked,
                })
              }
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer text-xs text-slate-800 dark:text-slate-200">
            <span>Transferir automaticamente o PDF A4 ao emitir um Auto SHA-256</span>
            <input
              type="checkbox"
              checked={userSettings.autoDownloadCertificatePdf}
              onChange={(e) =>
                onUpdateSettings({
                  ...userSettings,
                  autoDownloadCertificatePdf: e.target.checked,
                })
              }
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer text-xs text-slate-800 dark:text-slate-200">
            <span>Receber avisos de propostas de prestadores por WhatsApp / SMS</span>
            <input
              type="checkbox"
              checked={userSettings.notifyQuotesWhatsapp}
              onChange={(e) =>
                onUpdateSettings({
                  ...userSettings,
                  notifyQuotesWhatsapp: e.target.checked,
                })
              }
              className="w-4 h-4 rounded accent-[#14532D] shrink-0"
            />
          </label>
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-[#263248] flex justify-end">
          <button
            type="button"
            onClick={() => onUpdateSettings({ ...DEFAULT_USER_APP_SETTINGS })}
            className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            Repor Predefinições
          </button>
        </div>
      </section>

      <div className="lg:col-span-12">
        <AccountGdprAndAuditPanel ownerNif={profile.nif} />
      </div>
    </div>
  );
};
