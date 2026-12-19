import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Compass,
  Rocket,
  Loader2,
  ArrowRight,
  ArrowLeft,
  X,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plus,
  Trash2,
  Search,
  Upload,
  FileText,
  Sparkles,
} from 'lucide-react';
import { useStellar } from '../context/StellarContext';
import { useCopilot } from '../context/useCopilot';
import {
  fetchCampaignStateData,
  CampaignState,
  useFactoryContract,
} from '../hooks/useCrowdfundingContract';
import { BACKEND_URL, DEFAULT_VERIFIER_ADDRESS, getExplorerContractUrl, getIpfsViewUrl } from '../config';
import { CopilotChat, type CopilotDraft } from './CopilotChat';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialDraft?: CopilotDraft | null;
}

interface WizardMilestone {
  title: string;
  percent: string;
  dueOffsetMinutes: string;
  checklistText: string;
}

export function BrowseCampaignsModal({ isOpen, onClose }: ModalProps) {
  const { globalCampaigns, setActiveContractId } = useStellar();
  const navigate = useNavigate();
  const [campaignStates, setCampaignStates] = useState<Record<string, CampaignState>>({});
  const [isLoadingStates, setIsLoadingStates] = useState(true);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;

    async function loadStates() {
      if (globalCampaigns.length === 0) {
        setIsLoadingStates(false);
        return;
      }
      setIsLoadingStates(true);
      const states: Record<string, CampaignState> = {};

      await Promise.all(
        globalCampaigns.map(async (c) => {
          try {
            const state = await fetchCampaignStateData(c.id);
            if (state) {
              states[c.id] = state;
            }
          } catch {
            console.error(`Failed to load state for ${c.id}`);
          }
        })
      );

      setCampaignStates(states);
      setIsLoadingStates(false);
    }

    loadStates();
  }, [globalCampaigns, isOpen]);

  if (!isOpen) return null;

  const filteredCampaigns = globalCampaigns.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q);
  });

  const handleSelectCampaign = (id: string) => {
    setActiveContractId(id);
    onClose();
    navigate('/dashboard');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/65 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-[#1d1921] border border-white/20 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="flex justify-between items-center p-5 border-b border-white/10 bg-[#251f29]">
          <div>
            <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
              <Compass size={18} className="text-accent" /> Explore{' '}
              <span className="font-serif italic font-normal text-accent">Campaigns</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {globalCampaigns.length} milestone contracts registered on Stellar Testnet
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <div className="px-5 sm:px-6 pt-4">
          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by campaign title or contract address…"
              className="w-full bg-[#141117] border border-white/20 rounded-xl pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-accent"
            />
          </div>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto">
          {filteredCampaigns.length === 0 ? (
            <div className="text-center flex flex-col items-center py-12">
              <Rocket className="text-muted-foreground mb-4 opacity-60" size={44} />
              <h3 className="text-lg font-semibold mb-1">No Campaigns Found</h3>
              <p className="text-sm text-muted-foreground max-w-md">
                {globalCampaigns.length === 0
                  ? 'There are currently no campaigns registered in the Factory contract.'
                  : 'No campaigns match your search filter.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredCampaigns.map((campaign) => {
                const state = campaignStates[campaign.id];
                const isLoaded = !!state;

                const goalXlm = isLoaded ? Number(state.goal) : 0;
                const raisedXlm = isLoaded ? Number(state.totalRaised) : 0;
                const progress =
                  isLoaded && goalXlm > 0
                    ? Math.min(100, Math.max(0, (raisedXlm / goalXlm) * 100))
                    : 0;

                return (
                  <div
                    key={campaign.id}
                    onClick={() => handleSelectCampaign(campaign.id)}
                    className="bg-[#151218] border border-white/15 hover:border-accent/60 rounded-xl p-5 cursor-pointer group transition-all hover:bg-[#231e28]"
                  >
                    <div className="flex justify-between items-start mb-3">
                      <h3 className="font-semibold text-base line-clamp-1 group-hover:text-accent transition-colors text-foreground">
                        {campaign.title}
                      </h3>
                    </div>

                    <div className="text-[11px] text-muted-foreground font-mono mb-4 bg-white/[0.06] px-2 py-1 rounded inline-block truncate max-w-full">
                      {campaign.id}
                    </div>

                    {isLoadingStates && !isLoaded ? (
                      <div className="flex justify-center py-2">
                        <Loader2 className="animate-spin text-muted-foreground" size={20} />
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1.5 mb-3">
                          <div className="flex justify-between text-xs">
                            <span className="text-foreground font-semibold">{raisedXlm.toFixed(2)} XLM</span>
                            <span className="text-muted-foreground">of {goalXlm} XLM</span>
                          </div>
                          <div className="h-2 w-full bg-white/10 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-accent rounded-full transition-all duration-1000"
                              style={{ width: `${progress}%` }}
                            />
                          </div>
                        </div>

                        <div className="flex justify-between items-center mt-4 pt-3 border-t border-white/10 text-xs">
                          <div className="text-muted-foreground">
                            {new Date(campaign.addedAt).toLocaleDateString()}
                          </div>
                          <div className="text-accent flex items-center gap-1 font-semibold group-hover:translate-x-1 transition-transform">
                            View <ArrowRight size={14} />
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface LaunchCampaignPanelProps {
  initialDraft?: CopilotDraft | null;
  onCancel?: () => void;
  onSuccess?: () => void;
}

export function LaunchCampaignPanel({ initialDraft, onCancel, onSuccess }: LaunchCampaignPanelProps) {
  const { pubKey, balance, setActiveContractId, fetchGlobalCampaigns } = useStellar();
  const { createCampaign, isSubmitting } = useFactoryContract();
  const { documents, addDocument, removeDocument, clearDocuments, sendMessage, openChat, busy: copilotBusy } = useCopilot();

  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [description, setDescription] = useState(initialDraft?.description ?? '');
  const [goal, setGoal] = useState(initialDraft ? String(initialDraft.goalXlm) : '2500');
  const [duration, setDuration] = useState('3');
  const [durationUnit, setDurationUnit] = useState('days');
  const [vetoWindowSecs, setVetoWindowSecs] = useState('86400');
  const [verifierAddress, setVerifierAddress] = useState(DEFAULT_VERIFIER_ADDRESS);
  const [milestones, setMilestones] = useState<WizardMilestone[]>(
    initialDraft?.milestones?.length
      ? initialDraft.milestones.map((m) => ({
          title: m.title,
          percent: String(m.percent),
          dueOffsetMinutes: String(m.dueOffsetMinutes),
          checklistText: m.checklist.join(', '),
        }))
      : [
          {
            title: 'Core Indexer & RPC Parsing',
            percent: '50',
            dueOffsetMinutes: '14400',
            checklistText: 'PR merged on main, testnet RPC tests passing',
          },
          {
            title: 'SDK Methods & NPM Release',
            percent: '50',
            dueOffsetMinutes: '15840',
            checklistText: 'npm package published, README examples',
          },
        ]
  );

  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [successContractId, setSuccessContractId] = useState('');
  const [uploadingDoc, setUploadingDoc] = useState(false);

  const numericBalance = parseFloat(balance || '0');
  const hasEnoughBalance = numericBalance > 2;
  const totalPct = milestones.reduce((acc, m) => acc + (parseFloat(m.percent) || 0), 0);

  const handleDocumentUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!BACKEND_URL) {
      setError('Configure VITE_BACKEND_URL to upload campaign documents.');
      return;
    }
    setError('');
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
    } catch (err: any) {
      setError(err?.message || 'Document upload failed.');
    } finally {
      setUploadingDoc(false);
    }
  };

  const addMilestone = () => {
    setMilestones((prev) => [
      ...prev,
      {
        title: `Milestone ${prev.length + 1}`,
        percent: '0',
        dueOffsetMinutes: '60',
        checklistText: 'invoice',
      },
    ]);
  };

  const removeMilestone = (idx: number) => {
    if (milestones.length <= 1) return;
    setMilestones((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateMilestone = (idx: number, field: keyof WizardMilestone, value: string) => {
    setMilestones((prev) => prev.map((m, i) => (i === idx ? { ...m, [field]: value } : m)));
  };

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasEnoughBalance) {
      setError('Insufficient balance to pay for transaction fees.');
      return;
    }
    if (!title.trim() || parseFloat(goal) <= 0) {
      setError('Please provide a valid title and goal.');
      return;
    }
    if (Math.round(totalPct * 100) !== 10_000) {
      setError(`Milestone shares must total 100% (currently ${totalPct}%).`);
      return;
    }

    const parsedMilestones = milestones.map((m) => ({
      title: m.title.trim() || 'Milestone',
      amountBps: Math.round((parseFloat(m.percent) || 0) * 100),
      dueOffsetMinutes: Math.max(1, parseInt(m.dueOffsetMinutes, 10) || 60),
      checklist: m.checklistText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    }));

    if (parsedMilestones.some((m) => m.amountBps <= 0 || m.checklist.length === 0)) {
      setError('Each milestone needs a positive % share and at least one checklist item.');
      return;
    }

    setError('');
    try {
      const contractId = await createCampaign(
        pubKey,
        {
          title: title.trim(),
          description: description.trim(),
          ...(documents.length ? { documents } : {}),
          goalXlm: parseFloat(goal),
          durationMinutes:
            parseInt(duration, 10) *
            (durationUnit === 'days' ? 1440 : durationUnit === 'hours' ? 60 : 1),
          vetoWindowSecs: Math.max(15, parseInt(vetoWindowSecs, 10) || 300),
          verifierAddress: verifierAddress.trim(),
          milestones: parsedMilestones,
        },
        setStatusMessage
      );

      setSuccessContractId(contractId);
      clearDocuments();
      await fetchGlobalCampaigns();
    } catch (err: any) {
      setError(err.message || 'Deployment failed.');
    }
  };

  const handleFinish = () => {
    const id = successContractId;
    setSuccessContractId('');
    setError('');
    setStatusMessage('');
    if (id) {
      setActiveContractId(id);
    }
    onSuccess?.();
  };

  return (
    <section className="space-y-8 max-w-3xl">
      <div className="flex flex-wrap items-end justify-between gap-3 pb-5 border-b border-white/10">
        <div>
          <h2 className="text-2xl sm:text-3xl font-black tracking-[-0.04em] flex items-center gap-2.5 text-foreground">
            <Rocket size={20} className="text-accent" /> Launch Milestone{' '}
            <span className="font-serif italic font-normal text-accent">Campaign</span>
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Stuck on scope or splits? Draft it in Copilot below.
          </p>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft size={13} /> Back to campaign
          </button>
        )}
      </div>

      <div>
        {successContractId ? (
          <div className="flex flex-col items-center justify-center text-center py-8 max-w-md mx-auto">
            <div className="w-16 h-16 rounded-full bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center mb-4 text-emerald-300">
              <CheckCircle2 size={32} />
            </div>
            <h3 className="text-xl font-semibold mb-2 text-foreground">Campaign Created via Factory</h3>
            <p className="text-sm text-muted-foreground mb-6">
              Deployed, initialized, and registered on Stellar Testnet in one transaction.
            </p>

            <div className="w-full bg-[#141117] p-4 rounded-xl border border-white/15 mb-6">
              <div className="text-xs text-muted-foreground mb-1.5 uppercase tracking-wider">
                Contract ID
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-sm text-accent break-all bg-white/[0.05] p-2 rounded text-left">
                  {successContractId}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(successContractId)}
                  className="p-2 bg-white/10 hover:bg-white/20 rounded transition-colors text-foreground"
                  title="Copy to clipboard"
                >
                  <Copy size={16} />
                </button>
              </div>
              <a
                href={getExplorerContractUrl(successContractId)}
                target="_blank"
                rel="noreferrer"
                className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground hover:text-accent transition-colors"
              >
                View on Stellar Expert <ExternalLink size={12} />
              </a>
            </div>

            <button
              type="button"
              onClick={handleFinish}
              className="w-full py-3 bg-accent hover:bg-[#f7c96a] text-accent-foreground rounded-xl font-semibold transition-colors"
            >
              Go to my Campaign Dashboard
            </button>
          </div>
        ) : (
          <form onSubmit={handleDeploy} className="flex flex-col gap-4">
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                Campaign Title
              </label>
              <input
                type="text"
                required
                placeholder="Soroban Event Indexer (JS SDK)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={isSubmitting}
                className="w-full bg-white/[0.04] border border-white/10 rounded-lg px-3.5 py-2.5 text-sm focus:outline-none focus:border-accent/70 focus:bg-white/[0.06] text-foreground placeholder:text-muted-foreground/60 transition-colors"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                Description
              </label>
              <textarea
                rows={2}
                placeholder="What you're building, scope, and what counts as done."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={isSubmitting}
                className="w-full bg-white/[0.04] border border-white/10 rounded-lg px-3.5 py-2.5 text-sm focus:outline-none focus:border-accent/70 focus:bg-white/[0.06] text-foreground placeholder:text-muted-foreground/60 transition-colors"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Goal (XLM)
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full bg-white/[0.04] border border-white/10 rounded-lg px-3.5 py-2.5 text-sm text-foreground font-mono focus:outline-none focus:border-accent/70 transition-colors"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Funding Window
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min="1"
                    required
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    disabled={isSubmitting}
                    className="w-1/2 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-2.5 text-sm text-foreground font-mono focus:outline-none focus:border-accent/70 transition-colors"
                  />
                  <select
                    value={durationUnit}
                    onChange={(e) => setDurationUnit(e.target.value)}
                    disabled={isSubmitting}
                    className="w-1/2 bg-white/[0.04] border border-white/10 rounded-lg px-2 py-2.5 text-sm text-foreground focus:outline-none focus:border-accent/70 transition-colors"
                  >
                    <option value="minutes" className="bg-card">Mins</option>
                    <option value="hours" className="bg-card">Hours</option>
                    <option value="days" className="bg-card">Days</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Veto Window (sec)
                </label>
                <input
                  type="number"
                  min="15"
                  required
                  value={vetoWindowSecs}
                  onChange={(e) => setVetoWindowSecs(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full bg-white/[0.04] border border-white/10 rounded-lg px-3.5 py-2.5 text-sm text-foreground font-mono focus:outline-none focus:border-accent/70 transition-colors"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                Verifier Address
              </label>
              <input
                type="text"
                required
                value={verifierAddress}
                onChange={(e) => setVerifierAddress(e.target.value)}
                disabled={isSubmitting}
                className="w-full bg-white/[0.04] border border-white/10 rounded-lg px-3.5 py-2.5 text-xs font-mono text-foreground focus:outline-none focus:border-accent/70 transition-colors"
              />
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Documents ({documents.length}/5 optional)
                  </span>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Proposal, agreement, or quotes (PDF/PNG/JPEG, 10 MB max). Read by AI Verifier &amp; optionally Copilot.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {documents.length > 0 && (
                    <button
                      type="button"
                      disabled={copilotBusy || isSubmitting}
                      onClick={() => {
                        openChat();
                        sendMessage('Draft the campaign title, goal, milestones, and checklists from the attached documents.', true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent text-xs font-semibold transition-colors disabled:opacity-45"
                    >
                      <Sparkles size={12} /> Draft from Docs
                    </button>
                  )}
                  <label
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#27222c] hover:bg-[#312b38] border border-white/15 text-foreground text-xs font-medium cursor-pointer transition-colors ${
                      documents.length >= 5 || uploadingDoc || isSubmitting ? 'opacity-45 pointer-events-none' : ''
                    }`}
                  >
                    {uploadingDoc ? <Loader2 size={12} className="animate-spin text-accent" /> : <Upload size={12} />}
                    <span>Add File</span>
                    <input
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                      className="hidden"
                      disabled={uploadingDoc || documents.length >= 5 || isSubmitting}
                      onChange={(e) => {
                        handleDocumentUpload(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>

              {documents.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {documents.map((d) => (
                    <div
                      key={d.cid}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#151218] border border-white/15 text-xs"
                    >
                      <a
                        href={getIpfsViewUrl(d.cid)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-accent hover:underline truncate min-w-0"
                      >
                        <FileText size={13} className="shrink-0" />
                        <span className="truncate">{d.name}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => removeDocument(d.cid)}
                        className="text-muted-foreground hover:text-rose-300 shrink-0"
                        aria-label={`Remove ${d.name}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Milestones ({totalPct}% / 100%)
                </span>
                <button
                  type="button"
                  onClick={addMilestone}
                  className="text-xs text-accent flex items-center gap-1 hover:underline font-medium"
                >
                  <Plus size={14} /> Add Milestone
                </button>
              </div>

              <div className="divide-y divide-white/10 border-t border-white/10">
                {milestones.map((m, idx) => {
                  const mins = parseInt(m.dueOffsetMinutes, 10) || 0;
                  const humanDue =
                    mins >= 1440
                      ? `≈ ${(mins / 1440).toFixed(mins % 1440 === 0 ? 0 : 1)}d`
                      : mins >= 60
                      ? `≈ ${(mins / 60).toFixed(mins % 60 === 0 ? 0 : 1)}h`
                      : `${mins}m`;
                  return (
                  <div
                    key={idx}
                    className="py-4 space-y-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-accent font-semibold">#{idx + 1}</span>
                      <input
                        type="text"
                        value={m.title}
                        onChange={(e) => updateMilestone(idx, 'title', e.target.value)}
                        placeholder="Milestone title"
                        className="flex-1 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:border-accent/70 transition-colors"
                      />
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={m.percent}
                        onChange={(e) => updateMilestone(idx, 'percent', e.target.value)}
                        className="w-16 bg-white/[0.04] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-foreground font-mono focus:outline-none focus:border-accent/70 transition-colors"
                        title="Share %"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                      {milestones.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeMilestone(idx)}
                          className="text-rose-400 hover:text-rose-300"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={m.checklistText}
                        onChange={(e) => updateMilestone(idx, 'checklistText', e.target.value)}
                        placeholder="Deliverables (e.g. PR merged, tests passing)"
                        className="bg-white/[0.04] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:border-accent/70 transition-colors"
                      />
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span>Due +</span>
                        <input
                          type="number"
                          min="1"
                          value={m.dueOffsetMinutes}
                          onChange={(e) =>
                            updateMilestone(idx, 'dueOffsetMinutes', e.target.value)
                          }
                          className="w-20 bg-white/[0.04] border border-white/10 rounded-lg px-2 py-1 text-xs text-foreground font-mono focus:outline-none focus:border-accent/70 transition-colors"
                        />
                        <span>min ({humanDue})</span>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>

            {!hasEnoughBalance && pubKey && (
              <div className="text-xs text-amber-200 bg-amber-500/15 border border-amber-400/35 rounded-xl px-3.5 py-2.5">
                Need testnet XLM (&gt; 2 XLM) in <span className="font-mono">{pubKey.slice(0, 6)}…{pubKey.slice(-4)}</span> to deploy via Factory.
              </div>
            )}

            {error && (
              <div className="text-red-300 text-sm bg-red-500/15 p-3 rounded-xl border border-red-400/35">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !hasEnoughBalance || !pubKey}
              className="w-full mt-1 py-3.5 bg-accent hover:bg-[#f7c96a] text-accent-foreground rounded-xl font-semibold transition-colors disabled:opacity-45 flex items-center justify-center gap-2"
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={18} className="animate-spin" /> {statusMessage}
                </>
              ) : (
                'Create Campaign via Factory'
              )}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

export function CreateCampaignModal({ isOpen, onClose, initialDraft }: ModalProps) {
  const [appliedDraft, setAppliedDraft] = useState<CopilotDraft | null>(initialDraft ?? null);
  const [version, setVersion] = useState(0);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-md">
      <div className="bg-[#1d1921] border border-white/20 rounded-2xl shadow-2xl w-full max-w-5xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="flex justify-between items-center px-5 py-4 border-b border-white/10 bg-[#251f29]">
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
            <Rocket size={18} className="text-accent" /> Launch Milestone{' '}
            <span className="font-serif italic font-normal text-accent">Campaign</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>
        <div className="p-5 sm:p-6 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5">
            <CopilotChat
              onApply={(d) => {
                setAppliedDraft(d);
                setVersion((v) => v + 1);
              }}
            />
          </div>
          <div className="lg:col-span-7">
            <LaunchCampaignPanel
              key={version}
              initialDraft={appliedDraft}
              onSuccess={onClose}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
