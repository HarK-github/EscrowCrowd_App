import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, Send, Loader2, RotateCcw, ArrowUpRight, Paperclip, FileText, X, Wallet } from 'lucide-react';
import { BACKEND_URL } from '../config';
import { useCopilot, type CopilotDraft } from '../context/useCopilot';
import { useStellar } from '../context/StellarContext';

export type { CopilotDraft };

const STARTER_PROMPTS = [
  'How does the 33% milestone veto and refund work?',
  "Summarize the active campaign's status",
  'Solar microgrid for 10 classrooms (120 XLM, 2 milestones)',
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
  const {
    messages,
    input,
    setInput,
    busy,
    error,
    sendMessage,
    clearChat,
    documents,
    addDocument,
    removeDocument,
    useDocsInCopilot,
    setUseDocsInCopilot,
  } = useCopilot();
  const { pubKey, connectWallet, isConnecting } = useStellar();
  const locked = !pubKey;
  const blocked = busy || disabled || locked;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [uploadErr, setUploadErr] = useState('');

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const handleAttach = async (file: File | undefined) => {
    if (!file) return;
    if (!BACKEND_URL) {
      setUploadErr('Configure VITE_BACKEND_URL to upload documents.');
      return;
    }
    setUploadErr('');
    setUploadingDoc(true);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch(`${BACKEND_URL}/api/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': file.name,
        },
        body: buf,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Document upload failed');
      addDocument({ cid: data.cid, sha256: data.sha256, name: file.name, mime: data.mime });
      setUseDocsInCopilot(true);
    } catch (err: any) {
      setUploadErr(err?.message || 'Upload failed');
    } finally {
      setUploadingDoc(false);
    }
  };

  const latestDraftIdx = messages.map((m) => !!m.draft).lastIndexOf(true);

  return (
    <section
      className={compact ? 'flex flex-col h-full min-h-0' : 'rounded-2xl bg-[#1d1921] border border-white/15 p-4 flex flex-col gap-3'}
      aria-label="Campaign copilot"
    >
      {!hideHeader && (
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/10">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="w-6 h-6 rounded-lg bg-accent/20 border border-accent/40 flex items-center justify-center text-accent">
              <Sparkles size={13} />
            </span>
            <span>Plan it with the AI copilot</span>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={clearChat}
              className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/10 transition-colors"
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
        {messages.length === 0 && locked ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Accord Copilot answers questions about how milestone escrow works, explains the campaign you are viewing, and drafts or edits a funding goal, milestone split and verifiable checklists.
            </p>
            <div className="rounded-xl bg-[#27222c] border border-accent/35 p-3 space-y-2">
              <p className="text-xs text-foreground font-medium">Connect a Stellar wallet to chat with Copilot.</p>
              <button
                type="button"
                onClick={() => connectWallet()}
                disabled={isConnecting}
                className="w-full py-2 px-3 rounded-lg bg-accent hover:bg-[#f7c96a] text-accent-foreground text-xs font-semibold transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Wallet size={13} /> {isConnecting ? 'Connecting…' : 'Connect wallet'}
              </button>
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Ask how Accord works, check on the active campaign, or describe what you are building — or attach a proposal, agreement, or quote PDF — and Accord Copilot will draft a funding goal, milestone split, and verifiable checklists.
            </p>
            {documents.length > 0 && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => sendMessage('Draft a milestone campaign plan based on the attached documents.', true)}
                className="w-full py-2.5 px-3 rounded-xl bg-accent hover:bg-[#f7c96a] text-accent-foreground text-xs font-semibold transition-colors flex items-center justify-center gap-2"
              >
                <Sparkles size={13} /> Draft plan from attached documents ({documents.length})
              </button>
            )}
            <div className="space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">
                Try a prompt
              </div>
              <div className="flex flex-col gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={blocked}
                    onClick={() => sendMessage(prompt)}
                    className="text-left text-xs px-3 py-2.5 rounded-xl bg-[#27222c] hover:bg-[#312b38] border border-white/15 hover:border-accent/50 text-foreground transition-colors flex items-center justify-between gap-2 group"
                  >
                    <span className="line-clamp-2">{prompt}</span>
                    <ArrowUpRight size={14} className="text-muted-foreground group-hover:text-accent shrink-0 transition-colors" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
              <div
                className={`rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed max-w-[94%] ${
                  m.role === 'user'
                    ? 'bg-accent text-accent-foreground font-medium rounded-br-sm'
                    : 'bg-[#27222c] border border-white/15 text-foreground rounded-bl-sm'
                }`}
              >
                <p>{m.content}</p>
                {m.draft && (
                  <div className="mt-3 p-3 rounded-xl bg-[#141117] border border-accent/35 space-y-2 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-semibold text-foreground text-sm">{m.draft.title}</p>
                      <span className="font-mono text-accent font-semibold shrink-0">{m.draft.goalXlm} XLM</span>
                    </div>
                    <div className="space-y-1.5 text-muted-foreground">
                      {m.draft.milestones.map((ms, j) => (
                        <p key={j} className="leading-snug">
                          <span className="text-foreground font-medium">
                            {j + 1}. {ms.title}
                          </span>{' '}
                          <span className="font-mono text-accent">({ms.percent}%)</span> — needs{' '}
                          {ms.checklist.join(', ')}
                        </p>
                      ))}
                    </div>
                    {i === latestDraftIdx && (
                      <button
                        type="button"
                        onClick={() => onApply(m.draft!)}
                        disabled={disabled}
                        className="mt-1 w-full py-2 px-3 rounded-lg bg-accent hover:bg-[#f7c96a] text-accent-foreground font-semibold transition-colors disabled:opacity-50"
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
            <Loader2 size={13} className="animate-spin" /> Thinking…
          </div>
        )}
      </div>

      {/* Attached campaign documents bar */}
      {documents.length > 0 && (
        <div className="rounded-xl bg-[#151218] border border-white/15 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[11px] text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useDocsInCopilot}
                onChange={(e) => setUseDocsInCopilot(e.target.checked)}
                className="accent-[#f2b94b]"
              />
              <span>Draft based on attached documents ({documents.length}/5)</span>
            </label>
            {messages.length > 0 && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => sendMessage('Re-draft the campaign plan incorporating the attached documents.', true)}
                className="text-[11px] text-accent hover:underline font-medium"
              >
                Draft from docs
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {documents.map((doc) => (
              <span
                key={doc.cid}
                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-white/[0.08] border border-white/15 text-foreground max-w-[170px]"
              >
                <FileText size={10} className="text-accent shrink-0" />
                <span className="truncate">{doc.name}</span>
                <button
                  type="button"
                  onClick={() => removeDocument(doc.cid)}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={`Remove ${doc.name}`}
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {(error || uploadErr) && (
        <p className="text-xs text-red-300 bg-red-500/15 border border-red-400/35 rounded-lg px-2.5 py-1.5" role="alert">
          {error || uploadErr}
        </p>
      )}

      <div className={`flex gap-2 ${compact ? 'pt-3 border-t border-white/10' : ''}`}>
        <label
          className={`px-3 rounded-xl bg-[#27222c] hover:bg-[#312b38] border border-white/15 text-foreground cursor-pointer flex items-center justify-center shrink-0 transition-colors ${
            documents.length >= 5 || uploadingDoc || locked ? 'opacity-45 pointer-events-none' : ''
          }`}
          title="Attach proposal/quote PDF or image (max 5)"
        >
          {uploadingDoc ? <Loader2 size={15} className="animate-spin text-accent" /> : <Paperclip size={15} />}
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
            className="hidden"
            disabled={uploadingDoc || documents.length >= 5 || locked}
            onChange={(e) => {
              handleAttach(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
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
          disabled={blocked}
          placeholder={
            locked ? 'Connect a wallet to chat…' : messages.length ? 'Ask a question or request edits…' : 'Ask a question or describe your project…'
          }
          aria-label="Message the copilot"
          className="flex-1 bg-[#141117] border border-white/20 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-accent text-foreground placeholder:text-muted-foreground/75"
        />
        <button
          type="button"
          onClick={() => sendMessage()}
          disabled={blocked || !input.trim()}
          aria-label="Send"
          className="px-3.5 rounded-xl bg-accent hover:bg-[#f7c96a] text-accent-foreground font-semibold disabled:opacity-40 transition-colors flex items-center justify-center shrink-0"
        >
          <Send size={15} />
        </button>
      </div>
    </section>
  );
}
