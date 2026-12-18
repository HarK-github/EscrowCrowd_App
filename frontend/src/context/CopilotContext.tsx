import React, { useCallback, useState } from 'react';
import { BACKEND_URL } from '../config';
import { useStellar } from './StellarContext';
import {
  CopilotContext,
  type CampaignDocument,
  type ChatMessage,
  type CopilotDraft,
  type WorkspaceView,
} from './useCopilot';

const MAX_MESSAGES = 12;
const MAX_DOCUMENTS = 5;

export function CopilotProvider({ children }: { children: React.ReactNode }) {
  const { pubKey, campaign, activeContractId, globalCampaigns, recentDonations } = useStellar();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [documents, setDocuments] = useState<CampaignDocument[]>([]);
  const [useDocsInCopilot, setUseDocsInCopilot] = useState(true);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('campaign');
  const [pendingDraft, setPendingDraft] = useState<CopilotDraft | null>(null);
  const [draftVersion, setDraftVersion] = useState(0);

  const openChat = useCallback(() => setIsOpen(true), []);
  const closeChat = useCallback(() => setIsOpen(false), []);
  const toggleChat = useCallback(() => setIsOpen((v) => !v), []);

  const clearChat = useCallback(() => {
    setMessages([]);
    setError('');
  }, []);

  const addDocument = useCallback((doc: CampaignDocument) => {
    setDocuments((prev) => {
      if (prev.some((d) => d.cid === doc.cid)) return prev;
      if (prev.length >= MAX_DOCUMENTS) return prev;
      return [...prev, doc];
    });
  }, []);

  const removeDocument = useCallback((cid: string) => {
    setDocuments((prev) => prev.filter((d) => d.cid !== cid));
  }, []);

  const clearDocuments = useCallback(() => {
    setDocuments([]);
  }, []);

  const requestLaunchWithDraft = useCallback((draft?: CopilotDraft) => {
    if (draft) {
      setPendingDraft(draft);
      setDraftVersion((n) => n + 1);
    }
    setWorkspaceView('launch');
  }, []);

  const sendMessage = useCallback(
    async (overrideText?: string, forceIncludeDocs?: boolean) => {
      const text = (overrideText ?? input).trim();
      if (!text || busy) return;
      if (!pubKey) {
        setError('Connect a Stellar wallet to use Accord Copilot.');
        return;
      }

      const next = [...messages, { role: 'user' as const, content: text }].slice(-MAX_MESSAGES);
      setMessages(next);
      if (overrideText === undefined) setInput('');
      setBusy(true);
      setError('');

      const attachDocs = forceIncludeDocs ?? useDocsInCopilot;
      const docsPayload =
        attachDocs && documents.length > 0
          ? documents.map(({ cid, name, mime }) => ({ cid, name, mime }))
          : undefined;
      // Latest draft in the chat, so follow-ups edit it instead of starting over.
      const currentDraft = [...messages].reverse().find((m) => m.draft)?.draft;
      // Public on-chain figures only; the server re-checks and caps these.
      const campaignContext =
        campaign && activeContractId
          ? {
              title: globalCampaigns?.find((c) => c.id === activeContractId)?.title,
              contractId: activeContractId,
              status: campaign.status,
              goalXlm: campaign.goal,
              raisedXlm: campaign.totalRaised,
              releasedXlm: campaign.released,
              deadline: campaign.deadline,
              milestoneCount: campaign.milestoneCount,
              vetoWindowSecs: campaign.vetoWindowSecs,
              recentDonationCount: recentDonations?.length ?? 0,
              myRecentDonationsXlm: (recentDonations ?? [])
                .filter((d) => d.donor === pubKey)
                .reduce((sum, d) => sum + d.amount, 0),
            }
          : undefined;

      try {
        const res = await fetch(`${BACKEND_URL}/api/copilot/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            walletAddress: pubKey,
            messages: next.map(({ role, content }) => ({ role, content })),
            ...(docsPayload ? { documents: docsPayload } : {}),
            ...(campaignContext ? { campaignContext } : {}),
            ...(currentDraft ? { currentDraft } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Copilot error (${res.status})`);
        setMessages((prev) => [...prev, { role: 'assistant', content: data.reply, draft: data.draft }]);
      } catch (err: any) {
        setError(err?.message || 'The copilot is unavailable.');
      } finally {
        setBusy(false);
      }
    },
    [busy, documents, input, messages, useDocsInCopilot, pubKey, campaign, activeContractId, globalCampaigns, recentDonations]
  );

  return (
    <CopilotContext.Provider
      value={{
        messages,
        input,
        setInput,
        busy,
        error,
        isOpen,
        openChat,
        closeChat,
        toggleChat,
        sendMessage,
        clearChat,
        documents,
        addDocument,
        removeDocument,
        clearDocuments,
        useDocsInCopilot,
        setUseDocsInCopilot,
        workspaceView,
        setWorkspaceView,
        pendingDraft,
        draftVersion,
        requestLaunchWithDraft,
      }}
    >
      {children}
    </CopilotContext.Provider>
  );
}
