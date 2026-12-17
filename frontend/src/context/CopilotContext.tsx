import React, { useCallback, useState } from 'react';
import { BACKEND_URL } from '../config';
import {
  CopilotContext,
  type ChatMessage,
  type CopilotDraft,
} from './useCopilot';

const MAX_MESSAGES = 12;

export function CopilotProvider({ children }: { children: React.ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<CopilotDraft | null>(null);
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchKey, setLaunchKey] = useState(0);

  const openChat = useCallback(() => setIsOpen(true), []);
  const closeChat = useCallback(() => setIsOpen(false), []);
  const toggleChat = useCallback(() => setIsOpen((v) => !v), []);

  const clearChat = useCallback(() => {
    setMessages([]);
    setError('');
  }, []);

  const requestLaunchWithDraft = useCallback((draft?: CopilotDraft) => {
    if (draft) {
      setPendingDraft(draft);
    }
    setLaunchKey((n) => n + 1);
    setLaunchModalOpen(true);
  }, []);

  const closeLaunchModal = useCallback(() => {
    setLaunchModalOpen(false);
    setPendingDraft(null);
  }, []);

  const sendMessage = useCallback(
    async (overrideText?: string) => {
      const text = (overrideText ?? input).trim();
      if (!text || busy) return;

      const next = [...messages, { role: 'user' as const, content: text }].slice(-MAX_MESSAGES);
      setMessages(next);
      if (overrideText === undefined) setInput('');
      setBusy(true);
      setError('');

      try {
        const res = await fetch(`${BACKEND_URL}/api/copilot/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: next.map(({ role, content }) => ({ role, content })) }),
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
    [busy, input, messages]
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
        pendingDraft,
        launchModalOpen,
        launchKey,
        requestLaunchWithDraft,
        closeLaunchModal,
      }}
    >
      {children}
    </CopilotContext.Provider>
  );
}
