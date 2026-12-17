import { createContext, useContext } from 'react';

export interface CopilotDraft {
  title: string;
  description: string;
  goalXlm: number;
  milestones: { title: string; percent: number; dueOffsetMinutes: number; checklist: string[] }[];
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  draft?: CopilotDraft;
}

export interface CopilotContextValue {
  messages: ChatMessage[];
  input: string;
  setInput: (val: string) => void;
  busy: boolean;
  error: string;
  isOpen: boolean;
  openChat: () => void;
  closeChat: () => void;
  toggleChat: () => void;
  sendMessage: (overrideText?: string) => Promise<void>;
  clearChat: () => void;
  pendingDraft: CopilotDraft | null;
  launchModalOpen: boolean;
  launchKey: number;
  requestLaunchWithDraft: (draft?: CopilotDraft) => void;
  closeLaunchModal: () => void;
}

const NOOP = () => {};

export const FALLBACK_COPILOT_CONTEXT: CopilotContextValue = {
  messages: [],
  input: '',
  setInput: NOOP,
  busy: false,
  error: '',
  isOpen: false,
  openChat: NOOP,
  closeChat: NOOP,
  toggleChat: NOOP,
  sendMessage: async () => {},
  clearChat: NOOP,
  pendingDraft: null,
  launchModalOpen: false,
  launchKey: 0,
  requestLaunchWithDraft: NOOP,
  closeLaunchModal: NOOP,
};

export const CopilotContext = createContext<CopilotContextValue>(FALLBACK_COPILOT_CONTEXT);

export function useCopilot() {
  return useContext(CopilotContext);
}
