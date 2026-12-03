import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Trash2, UserPlus, Users } from 'lucide-react';
import type {
  CollaboratorRole,
  ParcelCollaborator,
  ParcelRecord,
  QuoteLead,
} from '../types/domain.ts';
import { authFetch } from '../lib/authenticatedApiClient.ts';

interface FamilyEstateCollaboratorsPanelProps {
  parcel: ParcelRecord;
  quotes?: QuoteLead[];
  onQuoteUpdated?: (updated: QuoteLead) => void;
}

const ROLE_LABELS: Record<CollaboratorRole, string> = {
  HEAD_OF_ESTATE: 'Cabeça-de-Casal (Administração Plena)',
  CO_HEIR: 'Co-Herdeiro (Aprovação Conjunta de Orçamentos)',
  FAMILY_GUARDIAN: 'Guardião Familiar (Vigia de Alertas & Autos PDF)',
};

export const FamilyEstateCollaboratorsPanel: React.FC<FamilyEstateCollaboratorsPanelProps> = ({
  parcel,
  quotes = [],
  onQuoteUpdated,
}) => {
  const [collaborators, setCollaborators] = useState<ParcelCollaborator[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<CollaboratorRole>('CO_HEIR');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null);
  const [latestInviteToken, setLatestInviteToken] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [errorPt, setErrorPt] = useState<string | null>(null);
  const [statusMsgPt, setStatusMsgPt] = useState<string | null>(null);

  const loadCollaborators = useCallback(async () => {
    try {
      const resp = await authFetch(
        `/api/v1/parcels/${encodeURIComponent(parcel.id)}/collaborators`
      );
      if (resp.ok) {
        const data = (await resp.json()) as { collaborators?: ParcelCollaborator[] };
        setCollaborators(data.collaborators ?? []);
      }
    } catch {
      // Offline graceful state
    }
  }, [parcel.id]);

  useEffect(() => {
    void loadCollaborators();
  }, [loadCollaborators]);

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorPt(null);
    setStatusMsgPt(null);
    if (!name.trim() || !email.includes('@')) {
      setErrorPt('Indique o nome e o email do co-herdeiro ou familiar.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await authFetch(
        `/api/v1/parcels/${encodeURIComponent(parcel.id)}/collaborators/invite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            collaboratorName: name.trim(),
            collaboratorEmail: email.trim(),
            role,
            telegramChatId: telegramChatId.trim() || undefined,
          }),
        }
      );
      const data = (await resp.json()) as {
        collaborator?: ParcelCollaborator;
        signedInviteUrl?: string;
        inviteToken?: string;
        error?: string;
      };
      if (!resp.ok) {
        setErrorPt(data.error || 'Não foi possível gerar convite assinado.');
        return;
      }

      setLatestInviteUrl(data.signedInviteUrl ?? null);
      setLatestInviteToken(data.inviteToken ?? null);
      setName('');
      setEmail('');
      setTelegramChatId('');
      setStatusMsgPt('Convite criptográfico de compropriedade emitido.');
      await loadCollaborators();
    } catch {
      setErrorPt('Falha ao emitir convite de herança indivisa.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptTokenInline = async (token: string) => {
    setErrorPt(null);
    const resp = await authFetch('/api/v1/parcels/collaborators/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: token }),
    });
    const data = (await resp.json()) as { accepted?: boolean; error?: string };
    if (!resp.ok) {
      setErrorPt(data.error || 'Convite inválido.');
      return;
    }
    setStatusMsgPt('Acesso de comproprietário validado e ativado na carteira.');
    await loadCollaborators();
  };

  const handleRevoke = async (collabId: string) => {
    const resp = await authFetch(
      `/api/v1/parcels/${encodeURIComponent(parcel.id)}/collaborators/${encodeURIComponent(collabId)}`,
      { method: 'DELETE' }
    );
    if (resp.ok) {
      await loadCollaborators();
    }
  };

  const handleCoheirApproveQuote = async (quoteId: string, collabEmail: string) => {
    setErrorPt(null);
    const resp = await authFetch(`/api/v1/quotes/${encodeURIComponent(quoteId)}/coheir-approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collaboratorEmail: collabEmail }),
    });
    const data = (await resp.json()) as { lead?: QuoteLead; error?: string };
    if (!resp.ok) {
      setErrorPt(data.error || 'Não foi possível registar aprovação conjunta.');
      return;
    }
    if (data.lead && onQuoteUpdated) onQuoteUpdated(data.lead);
    setStatusMsgPt(`Aprovação conjunta registada por ${collabEmail}.`);
    await loadCollaborators();
  };

  const handleCopyInviteLink = async () => {
    if (!latestInviteUrl) return;
    try {
      await navigator.clipboard.writeText(latestInviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2200);
    } catch {
      // Ignore clipboard unavailability
    }
  };

  const parcelQuotes = quotes.filter((q) => q.parcelId === parcel.id);

  return (
    <section
      data-testid="family-estate-collaborators-panel"
      className="rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-4"
    >
      <div className="space-y-1">
        <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <Users className="w-4 h-4 text-[#14532D] dark:text-[#22C55E]" aria-hidden="true" />
          <span>Heranças Indivisas &amp; Guardião Familiar ({parcel.label})</span>
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Partilhe a gestão legal deste prédio rústico com co-herdeiros ou familiares emigrantes através de link assinado, com receção simultânea de alertas Telegram e aprovação conjunta de orçamentos.
        </p>
      </div>

      <form onSubmit={(e) => void handleInviteSubmit(e)} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="collab-name-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Nome do Co-Herdeiro / Familiar
            </label>
            <input
              id="collab-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Ana Sofia Costa (Co-Herdeira)"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label
              htmlFor="collab-email-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Email do Comproprietário
            </label>
            <input
              id="collab-email-input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="coherdeiro@familia.pt"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="collab-role-select"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Papel Jurídico na Propriedade
            </label>
            <select
              id="collab-role-select"
              value={role}
              onChange={(e) => setRole(e.target.value as CollaboratorRole)}
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs text-slate-900 dark:text-white"
            >
              <option value="CO_HEIR">{ROLE_LABELS.CO_HEIR}</option>
              <option value="FAMILY_GUARDIAN">{ROLE_LABELS.FAMILY_GUARDIAN}</option>
              <option value="HEAD_OF_ESTATE">{ROLE_LABELS.HEAD_OF_ESTATE}</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="collab-tg-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Chat ID Telegram (Opcional p/ Alertas 24/7)
            </label>
            <input
              id="collab-tg-input"
              type="text"
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
              placeholder="Ex.: 194820411"
              className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-[#263248] text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#0F3F22] dark:bg-[#22C55E] dark:hover:bg-[#16A34A] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <UserPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{submitting ? 'A assinar convite...' : 'Gerar Link Assinado de Comproprietário'}</span>
        </button>
      </form>

      {latestInviteUrl && (
        <div
          data-testid="signed-collaborator-invite-box"
          className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2 text-xs"
        >
          <div className="font-semibold text-slate-900 dark:text-white">
            Link criptográfico de convite (válido por 14 dias):
          </div>
          <code className="block font-mono text-[11px] break-all text-[#0284C7] dark:text-[#38BDF8]">
            {latestInviteUrl}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyInviteLink()}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedInvite ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
                  <span>Link Copiado</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copiar Link de Convite</span>
                </>
              )}
            </button>
            {latestInviteToken && (
              <button
                type="button"
                onClick={() => void handleAcceptTokenInline(latestInviteToken)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Confirmar Aceitação Agora
              </button>
            )}
          </div>
        </div>
      )}

      {errorPt && (
        <p role="alert" className="text-xs font-semibold text-[#DC2626]">
          {errorPt}
        </p>
      )}
      {statusMsgPt && (
        <p role="status" className="text-xs font-semibold text-[#16A34A]">
          {statusMsgPt}
        </p>
      )}

      {/* Active & Pending Collaborators List */}
      <div className="pt-3 border-t border-slate-200 dark:border-[#263248] space-y-2">
        <div className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
          Titulares e Guardiões Associados ({collaborators.length})
        </div>
        {collaborators.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Nenhum co-herdeiro convidado ainda para este prédio. Convide familiares acima para partilhar alertas de incêndio e aprovar despesas de limpeza em conjunto.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#263248]">
            {collaborators.map((c) => (
              <div
                key={c.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {c.collaboratorName} · <span className="font-mono">{c.collaboratorEmail}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {ROLE_LABELS[c.role]} ·{' '}
                    {c.status === 'ACTIVE' ? 'Acesso Ativo' : 'Convite Pendente'}
                    {c.telegramChatId ? ` · Telegram ${c.telegramChatId}` : ''}
                    {c.approvedQuoteIds.length > 0
                      ? ` · ${c.approvedQuoteIds.length} orçamento(s) aprovado(s)`
                      : ''}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {parcelQuotes[0] && c.role !== 'FAMILY_GUARDIAN' && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleCoheirApproveQuote(parcelQuotes[0].id, c.collaboratorEmail)
                      }
                      className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
                    >
                      Co-Aprovar Orçamento
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Revogar acesso de ${c.collaboratorName}`}
                    onClick={() => void handleRevoke(c.id)}
                    className="min-h-[36px] px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800/70 text-xs font-semibold text-[#DC2626] dark:text-rose-400 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Revogar</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
