import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Compass,
  Rocket,
  Loader2,
  ArrowRight,
  X,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plus,
  Trash2,
  Search,
} from 'lucide-react';
import { useStellar } from '../context/StellarContext';
import {
  fetchCampaignStateData,
  CampaignState,
  useFactoryContract,
} from '../hooks/useCrowdfundingContract';
import { DEFAULT_VERIFIER_ADDRESS, getExplorerContractUrl } from '../config';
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-[#0d0807] border border-white/15 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="flex justify-between items-center p-5 border-b border-white/[0.08] bg-white/[0.02]">
          <div>
            <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
              <Compass size={18} className="text-accent" /> Explore <span className="font-serif italic font-normal text-accent">Campaigns</span>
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
              className="w-full bg-black/40 border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-accent/50"
            />
          </div>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto">
          {filteredCampaigns.length === 0 ? (
            <div className="text-center flex flex-col items-center py-12">
              <Rocket className="text-muted-foreground mb-4 opacity-50" size={44} />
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
                    className="bg-black/20 border border-white/10 hover:border-accent/50 rounded-xl p-5 cursor-pointer group transition-all hover:bg-white/[0.02]"
                  >
                    <div className="flex justify-between items-start mb-3">
                      <h3 className="font-semibold text-base line-clamp-1 group-hover:text-accent transition-colors">
                        {campaign.title}
                      </h3>
                    </div>

                    <div className="text-[10px] text-muted-foreground font-mono mb-4 bg-white/5 p-1.5 rounded inline-block truncate max-w-full">
                      {campaign.id}
                    </div>

                    {isLoadingStates && !isLoaded ? (
                      <div className="flex justify-center py-2">
                        <Loader2 className="animate-spin text-muted-foreground" size={20} />
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1 mb-3">
                          <div className="flex justify-between text-xs">
                            <span className="text-white font-semibold">{raisedXlm.toFixed(2)} XLM</span>
                            <span className="text-muted-foreground">of {goalXlm} XLM</span>
                          </div>
                          <div className="h-1.5 w-full bg-black/40 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-accent rounded-full transition-all duration-1000"
                              style={{ width: `${progress}%` }}
                            />
                          </div>
                        </div>

                        <div className="flex justify-between items-center mt-4 pt-3 border-t border-white/5 text-xs">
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

export function CreateCampaignModal({ isOpen, onClose, initialDraft }: ModalProps) {
  const { pubKey, balance, setActiveContractId, fetchGlobalCampaigns } = useStellar();
  const { createCampaign, isSubmitting } = useFactoryContract();

  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [description, setDescription] = useState(initialDraft?.description ?? '');
  const [goal, setGoal] = useState(initialDraft ? String(initialDraft.goalXlm) : '100');
  const [duration, setDuration] = useState('10');
  const [durationUnit, setDurationUnit] = useState('minutes');
  const [vetoWindowSecs, setVetoWindowSecs] = useState('300');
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
            title: 'Milestone 1: Prototype & Invoice',
            percent: '40',
            dueOffsetMinutes: '60',
            checklistText: 'invoice, photo_proof',
          },
          {
            title: 'Milestone 2: Final Delivery',
            percent: '60',
            dueOffsetMinutes: '120',
            checklistText: 'delivery_receipt, final_report',
          },
        ]
  );

  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [successContractId, setSuccessContractId] = useState('');

  const applyDraft = (d: CopilotDraft) => {
    setTitle(d.title);
    setDescription(d.description);
    setGoal(String(d.goalXlm));
    setMilestones(
      d.milestones.map((m) => ({
        title: m.title,
        percent: String(m.percent),
        dueOffsetMinutes: String(m.dueOffsetMinutes),
        checklistText: m.checklist.join(', '),
      }))
    );
  };

  if (!isOpen) return null;

  const numericBalance = parseFloat(balance || '0');
  const hasEnoughBalance = numericBalance > 2;
  const totalPct = milestones.reduce((acc, m) => acc + (parseFloat(m.percent) || 0), 0);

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
    onClose();
  };

  const handleClose = () => {
    setSuccessContractId('');
    setError('');
    setStatusMessage('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-[#0d0807] border border-white/15 rounded-2xl shadow-2xl w-full max-w-5xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="flex justify-between items-center px-5 py-4 border-b border-white/[0.08] bg-white/[0.02]">
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
            <Rocket size={18} className="text-accent" /> Launch Milestone <span className="font-serif italic font-normal text-accent">Campaign</span>
          </h2>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors disabled:opacity-50"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto">
          {successContractId ? (
            <div className="flex flex-col items-center justify-center text-center py-8 max-w-md mx-auto animate-in zoom-in-95">
              <div className="w-16 h-16 rounded-full bg-green-500/20 border border-green-500/30 flex items-center justify-center mb-4 text-green-400">
                <CheckCircle2 size={32} />
              </div>
              <h3 className="text-xl font-semibold mb-2">Campaign Created via Factory</h3>
              <p className="text-sm text-muted-foreground mb-6">
                Deployed, initialized, and registered on Stellar Testnet in one transaction.
              </p>

              <div className="w-full bg-black/30 p-4 rounded-xl border border-white/10 mb-6">
                <div className="text-xs text-muted-foreground mb-1 uppercase tracking-wider">
                  Contract ID
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-sm text-accent break-all bg-white/5 p-2 rounded text-left">
                    {successContractId}
                  </code>
                  <button
                    onClick={() => navigator.clipboard.writeText(successContractId)}
                    className="p-2 bg-white/10 hover:bg-white/20 rounded transition-colors text-white"
                    title="Copy to clipboard"
                  >
                    <Copy size={16} />
                  </button>
                </div>
                <a
                  href={getExplorerContractUrl(successContractId)}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground hover:text-white transition-colors"
                >
                  View on Stellar Expert <ExternalLink size={12} />
                </a>
              </div>

              <button
                onClick={handleFinish}
                className="w-full py-3 bg-accent text-accent-foreground rounded-xl font-semibold hover:scale-[1.02] transition-transform"
              >
                Go to my Campaign Dashboard
              </button>
            </div>
          ) : (
            <form onSubmit={handleDeploy} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-5 lg:sticky lg:top-0">
                <CopilotChat onApply={applyDraft} disabled={isSubmitting} />
              </div>

              <div className="lg:col-span-7 flex flex-col gap-4">

              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Campaign Title
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Solar Microgrid Pilot"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full bg-black/20 border border-white/10 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-accent/50 text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Description
                </label>
                <textarea
                  rows={2}
                  placeholder="What are you building and how will funds be used?"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full bg-black/20 border border-white/10 rounded-lg px-4 py-2 text-sm focus:outline-none focus:border-accent/50 text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Goal (XLM)
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    disabled={isSubmitting}
                    className="w-full bg-black/20 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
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
                      className="w-1/2 bg-black/20 border border-white/10 rounded-lg px-2.5 py-2.5 text-sm text-white"
                    />
                    <select
                      value={durationUnit}
                      onChange={(e) => setDurationUnit(e.target.value)}
                      disabled={isSubmitting}
                      className="w-1/2 bg-black/20 border border-white/10 rounded-lg px-2 py-2.5 text-sm text-white"
                    >
                      <option value="minutes" className="bg-card">
                        Mins
                      </option>
                      <option value="hours" className="bg-card">
                        Hours
                      </option>
                      <option value="days" className="bg-card">
                        Days
                      </option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Veto Window (sec)
                  </label>
                  <input
                    type="number"
                    min="15"
                    required
                    value={vetoWindowSecs}
                    onChange={(e) => setVetoWindowSecs(e.target.value)}
                    disabled={isSubmitting}
                    className="w-full bg-black/20 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Verifier Address
                </label>
                <input
                  type="text"
                  required
                  value={verifierAddress}
                  onChange={(e) => setVerifierAddress(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full bg-black/20 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Milestones ({totalPct}% / 100%)
                  </span>
                  <button
                    type="button"
                    onClick={addMilestone}
                    className="text-xs text-accent flex items-center gap-1 hover:underline"
                  >
                    <Plus size={14} /> Add Milestone
                  </button>
                </div>

                <div className="space-y-2.5">
                  {milestones.map((m, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono text-muted-foreground">#{idx + 1}</span>
                        <input
                          type="text"
                          value={m.title}
                          onChange={(e) => updateMilestone(idx, 'title', e.target.value)}
                          placeholder="Milestone title"
                          className="flex-1 bg-black/20 border border-white/10 rounded px-2.5 py-1.5 text-xs text-white"
                        />
                        <input
                          type="number"
                          min="1"
                          max="100"
                          value={m.percent}
                          onChange={(e) => updateMilestone(idx, 'percent', e.target.value)}
                          className="w-16 bg-black/20 border border-white/10 rounded px-2 py-1.5 text-xs text-white font-mono"
                          title="Share %"
                        />
                        <span className="text-xs text-muted-foreground">%</span>
                        {milestones.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeMilestone(idx)}
                            className="text-red-400 hover:text-red-300"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={m.checklistText}
                          onChange={(e) => updateMilestone(idx, 'checklistText', e.target.value)}
                          placeholder="Checklist (comma-separated, e.g. invoice, photo)"
                          className="bg-black/20 border border-white/10 rounded px-2.5 py-1.5 text-xs text-white"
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
                            className="w-20 bg-black/20 border border-white/10 rounded px-2 py-1 text-xs text-white font-mono"
                          />
                          <span>mins after previous</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {error && (
                <div className="text-red-400 text-sm bg-red-500/10 p-3 rounded-lg border border-red-500/20">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting || !hasEnoughBalance || !pubKey}
                className="w-full mt-1 py-3.5 bg-accent hover:bg-[#f0c065] text-accent-foreground rounded-xl font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 size={18} className="animate-spin" /> {statusMessage}
                  </>
                ) : (
                  'Create Campaign via Factory'
                )}
              </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
