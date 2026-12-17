import React, { useState } from 'react';
import { Sparkles, Send, Loader2 } from 'lucide-react';
import { BACKEND_URL } from '../config';

// Shape returned by POST /api/copilot/chat (agent/copilot.js chatDraft).
export interface CopilotDraft {
  title: string;
  description: string;
  goalXlm: number;
  milestones: { title: string; percent: number; dueOffsetMinutes: number; checklist: string[] }[];
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  draft?: CopilotDraft;
}

const MAX_MESSAGES = 12; // matches COPILOT_MAX_MESSAGES on the server

export function CopilotChat({ onApply, disabled }: { onApply: (draft: CopilotDraft) => void; disabled?: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    // Keep the newest turns so long chats stay under the server's limit.
    const next = [...messages, { role: 'user' as const, content: text }].slice(-MAX_MESSAGES);
    setMessages(next);
    setInput('');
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
      setError(err.message || 'The copilot is unavailable.');
    } finally {
      setBusy(false);
    }
  };

  const latestDraftIdx = messages.map((m) => !!m.draft).lastIndexOf(true);

  return (
    <section className="rounded-xl bg-white/[0.03] p-4 space-y-3" aria-label="Campaign copilot">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Sparkles size={16} className="text-accent" /> Plan it with the AI copilot
      </div>
      {messages.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Describe your project and the copilot drafts a goal, milestones and evidence checklists. Ask for changes, then
          use the plan to fill the form below. Nothing is launched until you sign.
        </p>
      )}

      {messages.length > 0 && (
        <div className="space-y-2 max-h-72 overflow-y-auto" aria-live="polite">
          {messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
              <div
                className={`rounded-xl px-3 py-2 text-sm max-w-[90%] ${
                  m.role === 'user' ? 'bg-accent/15 text-foreground' : 'bg-white/5 text-foreground/90'
                }`}
              >
                <p>{m.content}</p>
                {m.draft && (
                  <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                    <p className="font-semibold text-foreground">
                      {m.draft.title} · {m.draft.goalXlm} XLM
                    </p>
                    {m.draft.milestones.map((ms, j) => (
                      <p key={j}>
                        {j + 1}. {ms.title} ({ms.percent}%) needs {ms.checklist.join(', ')}
                      </p>
                    ))}
                    {i === latestDraftIdx && (
                      <button
                        type="button"
                        onClick={() => onApply(m.draft!)}
                        disabled={disabled}
                        className="mt-2 px-3 py-1.5 rounded-lg bg-accent text-accent-foreground font-semibold disabled:opacity-50"
                      >
                        Use this plan
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 size={12} className="animate-spin" /> Drafting…
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          maxLength={2000}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // This sits inside the launch form: Enter must send the chat, not submit the form.
            if (e.key === 'Enter') {
              e.preventDefault();
              send();
            }
          }}
          disabled={busy || disabled}
          placeholder={messages.length ? 'Ask for changes…' : 'e.g. A solar water pump for a village farm'}
          aria-label="Message the copilot"
          className="flex-1 bg-black/20 border border-white/10 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent/50 text-white"
        />
        <button
          type="button"
          onClick={send}
          disabled={busy || disabled || !input.trim()}
          aria-label="Send"
          className="px-3 rounded-lg bg-accent text-accent-foreground disabled:opacity-50"
        >
          <Send size={16} />
        </button>
      </div>
    </section>
  );
}
