import React, { useEffect, useRef } from 'react';
import { Sparkles, Send, Loader2, RotateCcw, ArrowUpRight } from 'lucide-react';
import { useCopilot, type CopilotDraft } from '../context/useCopilot';

export type { CopilotDraft };

const STARTER_PROMPTS = [
  '50 XLM solar microgrid for 10 classrooms in 2 milestones',
  '200 XLM community water filtration unit in 3 milestones',
  '500 XLM open-source Soroban SDK audit in 3 milestones',
];

interface CopilotChatProps {
  onApply: (draft: CopilotDraft) => void;
  disabled?: boolean;
  applyLabel?: string;
  compact?: boolean;
  hideHeader?: boolean;
}

export function CopilotChat({
  onApply,
  disabled,
  applyLabel = 'Use this plan',
  compact = false,
  hideHeader = false,
}: CopilotChatProps) {
  const { messages, input, setInput, busy, error, sendMessage, clearChat } = useCopilot();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const latestDraftIdx = messages.map((m) => !!m.draft).lastIndexOf(true);

  return (
    <section
      className={compact ? 'flex flex-col h-full min-h-0' : 'rounded-2xl bg-white/[0.025] border border-white/10 p-4 flex flex-col gap-3'}
      aria-label="Campaign copilot"
    >
      {!hideHeader && (
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.06]">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="w-6 h-6 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center text-accent">
              <Sparkles size={13} />
            </span>
            <span>Plan it with the AI copilot</span>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={clearChat}
              className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/5 transition-colors"
              title="Start a new chat"
            >
              <RotateCcw size={11} /> Clear
            </button>
          )}
        </div>
      )}

      <div
        ref={scrollRef}
        className={`overflow-y-auto pr-1 space-y-3 ${compact ? 'flex-1 min-h-0 py-3' : 'max-h-72 py-1'}`}
        aria-live="polite"
      >
        {messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Describe what you are building and Accord Copilot will structure a funding goal, milestone split, and verifiable evidence checklists. Nothing deploys until you sign.
            </p>
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground/80 font-semibold">
                Try a prompt
              </div>
              <div className="flex flex-col gap-1.5">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={busy || disabled}
                    onClick={() => sendMessage(prompt)}
                    className="text-left text-xs px-3 py-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.07] hover:border-accent/30 text-foreground/85 transition-colors flex items-center justify-between gap-2 group"
                  >
                    <span className="line-clamp-1">{prompt}</span>
                    <ArrowUpRight size={13} className="text-muted-foreground group-hover:text-accent shrink-0 transition-colors" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
              <div
                className={`rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed max-w-[92%] ${
                  m.role === 'user'
                    ? 'bg-accent text-accent-foreground font-medium rounded-br-sm'
                    : 'bg-white/[0.05] border border-white/[0.07] text-foreground/95 rounded-bl-sm'
                }`}
              >
                <p>{m.content}</p>
                {m.draft && (
                  <div className="mt-3 p-3 rounded-xl bg-black/40 border border-accent/25 space-y-2 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-semibold text-foreground text-sm">{m.draft.title}</p>
                      <span className="font-mono text-accent font-semibold shrink-0">{m.draft.goalXlm} XLM</span>
                    </div>
                    <div className="space-y-1 text-muted-foreground">
                      {m.draft.milestones.map((ms, j) => (
                        <p key={j} className="leading-snug">
                          <span className="text-foreground/90 font-medium">
                            {j + 1}. {ms.title}
                          </span>{' '}
                          <span className="font-mono text-accent/90">({ms.percent}%)</span> — needs{' '}
                          {ms.checklist.join(', ')}
                        </p>
                      ))}
                    </div>
                    {i === latestDraftIdx && (
                      <button
                        type="button"
                        onClick={() => onApply(m.draft!)}
                        disabled={disabled}
                        className="mt-1 w-full py-2 px-3 rounded-lg bg-accent hover:bg-[#f0c065] text-accent-foreground font-semibold transition-colors disabled:opacity-50"
                      >
                        {applyLabel}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-accent py-1">
            <Loader2 size={13} className="animate-spin" /> Drafting campaign structure…
          </div>
        )}
      </div>

      {error && (
        <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-2.5 py-1.5" role="alert">
          {error}
        </p>
      )}

      <div className={`flex gap-2 ${compact ? 'pt-3 border-t border-white/[0.07]' : ''}`}>
        <input
          type="text"
          value={input}
          maxLength={2000}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              sendMessage();
            }
          }}
          disabled={busy || disabled}
          placeholder={messages.length ? 'Ask for edits or milestone tweaks…' : 'Describe your project…'}
          aria-label="Message the copilot"
          className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-accent/60 text-foreground placeholder:text-muted-foreground/60"
        />
        <button
          type="button"
          onClick={() => sendMessage()}
          disabled={busy || disabled || !input.trim()}
          aria-label="Send"
          className="px-3.5 rounded-xl bg-accent hover:bg-[#f0c065] text-accent-foreground font-semibold disabled:opacity-40 transition-colors flex items-center justify-center shrink-0"
        >
          <Send size={15} />
        </button>
      </div>
    </section>
  );
}
