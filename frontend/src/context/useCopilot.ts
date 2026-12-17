import { createContext, useContext } from 'react';
import type { CampaignDocument } from '../hooks/useCrowdfundingContract';

export type { CampaignDocument };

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

export type WorkspaceView = 'campaign' | 'launch';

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
  sendMessage: (overrideText?: string, forceIncludeDocs?: boolean) => Promise<void>;
  clearChat: () => void;
  documents: CampaignDocument[];
  addDocument: (doc: CampaignDocument) => void;
  removeDocument: (cid: string) => void;
  clearDocuments: () => void;
  useDocsInCopilot: boolean;
  setUseDocsInCopilot: (v: boolean) => void;
  workspaceView: WorkspaceView;
  setWorkspaceView: (view: WorkspaceView) => void;
  pendingDraft: CopilotDraft | null;
  draftVersion: number;
  requestLaunchWithDraft: (draft?: CopilotDraft) => void;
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
  documents: [],
  addDocument: NOOP,
  removeDocument: NOOP,
  clearDocuments: NOOP,
  useDocsInCopilot: true,
  setUseDocsInCopilot: NOOP,
  workspaceView: 'campaign',
  setWorkspaceView: NOOP,
  pendingDraft: null,
  draftVersion: 0,
  requestLaunchWithDraft: NOOP,
};

export const CopilotContext = createContext<CopilotContextValue>(FALLBACK_COPILOT_CONTEXT);

export function useCopilot() {
  return useContext(CopilotContext);
}
