import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sparkles, X, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import { useCopilot, type CopilotDraft } from '../context/useCopilot';
import { useStellar } from '../context/StellarContext';
import { CopilotChat } from './CopilotChat';

export function GlobalCopilotDock() {
  const { isOpen, toggleChat, closeChat, messages, clearChat, requestLaunchWithDraft } = useCopilot();
  const { pubKey, connectWallet } = useStellar();
  const navigate = useNavigate();
  const location = useLocation();
  const [expanded, setExpanded] = useState(false);

  const isDashboard = location.pathname === '/dashboard';
  const hasDraft = messages.some((m) => !!m.draft);

  const handleApplyDraft = async (draft: CopilotDraft) => {
    requestLaunchWithDraft(draft);
    if (!pubKey) {
      await connectWallet();
      return;
    }
    if (!isDashboard) {
      navigate('/dashboard');
      closeChat();
    } else {
      closeChat();
    }
  };

  // On desktop /dashboard, the persistent right-side Copilot panel is already pinned open side-by-side.
  const visibilityClass = isDashboard ? 'lg:hidden' : '';

  return (
    <div className={visibilityClass}>
      {!isOpen && (
        <button
          type="button"
          onClick={toggleChat}
          aria-label="Open AI Copilot Chat"
          className="fixed bottom-5 right-5 z-[70] flex items-center gap-2.5 pl-4 pr-5 py-3 rounded-full bg-[#241c24] hover:bg-[#2f242f] border border-accent/60 hover:border-accent text-foreground shadow-[0_14px_40px_-8px_rgba(0,0,0,0.75)] backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5"
        >
          <span className="w-7 h-7 rounded-full bg-accent text-accent-foreground flex items-center justify-center shadow-sm">
            <Sparkles size={14} />
          </span>
          <span className="text-sm font-semibold tracking-tight">
            Accord <span className="font-serif italic text-accent font-normal">Copilot</span>
          </span>
          {hasDraft && <span className="w-2 h-2 rounded-full bg-accent animate-pulse" title="Draft ready" />}
        </button>
      )}

      {isOpen && (
        <aside
          aria-label="Always-available AI Copilot"
          className={`fixed bottom-4 right-4 z-[80] flex flex-col rounded-2xl bg-[#1d1921] border border-white/20 shadow-[0_24px_80px_-16px_rgba(0,0,0,0.85)] overflow-hidden transition-all duration-300 ${
            expanded
              ? 'w-[min(560px,calc(100vw-32px))] h-[min(700px,calc(100vh-32px))]'
              : 'w-[min(410px,calc(100vw-24px))] h-[min(580px,calc(100vh-32px))]'
          }`}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/15 bg-[#251f29]">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-accent/20 border border-accent/45 text-accent flex items-center justify-center">
                <Sparkles size={14} />
              </span>
              <div>
                <div className="text-sm font-bold tracking-tight text-foreground leading-none">
                  Accord <span className="font-serif italic text-accent font-normal">Copilot</span>
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Always-on campaign planner</div>
              </div>
            </div>

            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={clearChat}
                  className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors"
                  title="Clear chat"
                  aria-label="Clear chat"
                >
                  <RotateCcw size={14} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className="hidden sm:inline-flex p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors"
                title={expanded ? 'Compact view' : 'Expand chat'}
                aria-label={expanded ? 'Compact view' : 'Expand chat'}
              >
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
              <button
                type="button"
                onClick={closeChat}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors"
                title="Minimize chat"
                aria-label="Close AI Copilot"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 px-4 pb-4 flex flex-col">
            <CopilotChat
              compact
              hideHeader
              onApply={handleApplyDraft}
              applyLabel={pubKey ? 'Open in Launch Builder' : 'Connect wallet to launch'}
            />
          </div>
        </aside>
      )}
    </div>
  );
}
