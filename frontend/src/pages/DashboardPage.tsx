import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  Send,
  ExternalLink,
  Activity,
  Trophy,
  Clock,
  Target,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
  Zap,
  Sparkles,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useStellar } from '../context/StellarContext';
import { useCopilot } from '../context/useCopilot';
import { useCrowdfundingContract, TxStatus } from '../hooks/useCrowdfundingContract';
import { useToast } from '../components/Toast';
import { ContractInfoPanel } from '../components/ContractInfoPanel';
import { Navbar } from '../components/Navbar';
import { MilestonePanel } from '../components/MilestonePanel';
import { CROWDFUND_CONTRACT_ID, getExplorerContractUrl } from '../config';

export function DashboardPage() {
  const {
    pubKey,
    balance,
    campaign,
    recentDonations,
    fetchBalance,
    fetchCampaignState,
    addDonationEvent,
    appError,
    activeContractId,
    globalCampaigns,
    milestoneVersion,
  } = useStellar();
  const { openChat } = useCopilot();
  const { toast } = useToast();
  const { donate, donateGasless, isSubmitting } = useCrowdfundingContract(activeContractId);
  const navigate = useNavigate();

  const [isGaslessMode, setIsGaslessMode] = useState(false);
  const [sponsorAvailable, setSponsorAvailable] = useState(false);

  const [amount, setAmount] = useState('10');
  const [txStatus, setTxStatus] = useState<TxStatus>('idle');
  const [txMessage, setTxMessage] = useState('');
  const [txHash, setTxHash] = useState('');

  useEffect(() => {
    const backendUrl = import.meta.env.VITE_BACKEND_URL;
    if (!backendUrl) return;
    fetch(`${backendUrl}/api/sponsor-status`)
      .then((r) => r.json())
      .then((d) => setSponsorAvailable(!!d.available))
      .catch(() => setSponsorAvailable(false));
  }, []);

  useEffect(() => {
    if (!pubKey) {
      navigate('/');
    }
  }, [pubKey, navigate]);

  const activeTitle = useMemo(() => {
    if (activeContractId === CROWDFUND_CONTRACT_ID) return 'Official Campaign';
    return globalCampaigns?.find((c) => c.id === activeContractId)?.title || 'Custom Campaign';
  }, [activeContractId, globalCampaigns]);

  const myTransactions = useMemo(
    () => recentDonations.filter((d) => d.donor === pubKey),
    [recentDonations, pubKey]
  );

  const displayedDonations = recentDonations;

  const hasBadge = useMemo(
    () => recentDonations.some((d) => d.donor === pubKey && parseFloat(d.amount.toString()) >= 100),
    [recentDonations, pubKey]
  );

  const progressPercent =
    campaign && campaign.goal > 0 ? Math.min((campaign.totalRaised / campaign.goal) * 100, 100) : 0;

  const timeRemainingText = useMemo(() => {
    if (!campaign) return '48 hours left';
    // oxlint-disable-next-line react/purity
    const now = Math.floor(Date.now() / 1000);
    const diff = campaign.deadline - now;
    if (diff <= 0) return 'Campaign ended';
    if (diff < 3600) return `${Math.max(1, Math.ceil(diff / 60))} mins left`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} hours left`;
    const days = Math.floor(diff / 86400);
    const hours = Math.floor((diff % 86400) / 3600);
    if (days < 7) return `${days}d ${hours}h left`;
    if (days > 100) return '48 hours left';
    return `${days} days left`;
  }, [campaign]);

  const inlineError = useMemo(() => {
    if (campaign && campaign.status !== 'active') {
      return 'Campaign has ended.';
    }
    if (!amount) return null;
    const parsedAmount = parseFloat(amount);
    if (parsedAmount <= 0) return 'Amount must be greater than 0.';
    if (!isGaslessMode) {
      if (balance === 'Not Funded' || parseFloat(balance || '0') < parsedAmount) {
        return 'Insufficient XLM balance for this transaction.';
      }
    }
    return null;
  }, [amount, balance, campaign, isGaslessMode]);

  const isPending =
    isSubmitting || txStatus === 'preparing' || txStatus === 'signing' || txStatus === 'confirming';

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isPending) {
        e.preventDefault();
        e.returnValue = 'Transaction is pending. Are you sure you want to leave?';
        return e.returnValue;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isPending]);

  const handleSendTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount || inlineError || isPending) return;

    setTxStatus('preparing');
    setTxMessage('Preparing transaction...');
    setTxHash('');

    const statusHandler = (msg: string) => {
      setTxMessage(msg);
      if (msg.includes('sign')) setTxStatus('signing');
      else if (msg.includes('Submitting') || msg.includes('sponsor')) setTxStatus('confirming');
    };

    try {
      let hash: string;

      if (isGaslessMode) {
        try {
          hash = await donateGasless(pubKey, amount, statusHandler);
        } catch (gaslessErr: any) {
          if (gaslessErr.fallback) {
            toast('Gas sponsorship limit reached — submitting as a normal paid transaction.', 'info');
            setIsGaslessMode(false);
            hash = await donate(pubKey, amount, statusHandler);
          } else {
            throw gaslessErr;
          }
        }
      } else {
        hash = await donate(pubKey, amount, statusHandler);
      }

      const donatedAmount = parseFloat(amount);
      addDonationEvent({
        id: hash,
        donor: pubKey,
        amount: donatedAmount,
        timestamp: new Date().toISOString(),
      });
      setTxStatus('success');
      setTxMessage('Donation successful!');
      setTxHash(hash);
      fetchBalance(pubKey);
      setAmount('');
      toast(isGaslessMode ? 'Donation successful! (Gas sponsored by Accord)' : 'Donation successful!', 'success');
      fetchCampaignState();
    } catch (err: any) {
      console.error(err);
      setTxStatus('error');
      setTxMessage(err?.message || 'Transaction failed');
      toast(err?.message || 'Transaction failed', 'error');
    }
  };

  return (
    <div className="font-sans antialiased text-foreground bg-background min-h-screen flex flex-col relative overflow-x-hidden">
      {isPending && (
        <div className="fixed top-0 left-0 w-full h-1 z-[9999] bg-accent/20 overflow-hidden">
          <div className="w-full h-full bg-accent animate-loading-bar rounded-r-full" />
        </div>
      )}

      {/* Atmospheric crimson/obsidian wash matching Accord landing */}
      <div className="fixed inset-0 z-0 pointer-events-none">
        <div
          className="absolute inset-x-0 top-0 h-[68vh]"
          style={{
            background:
              'radial-gradient(ellipse 48% 58% at 18% 0%, rgba(150, 28, 14, 0.42) 0%, rgba(150, 28, 14, 0) 100%), ' +
              'radial-gradient(ellipse 52% 52% at 82% 0%, rgba(170, 40, 18, 0.28) 0%, rgba(170, 40, 18, 0) 100%), ' +
              'linear-gradient(to bottom, #260705 0%, #130403 42%, #050505 100%)',
          }}
        />
      </div>

      <div className="z-10 relative flex-1 flex flex-col w-full">
        <Navbar />

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-7">
          {appError && (
            <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-300 flex items-center text-sm">
              <span>{appError}</span>
            </div>
          )}

          {/* Editorial Campaign Hero Strip */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 rounded-2xl border border-white/10 bg-[#0d0807]/75 p-6 sm:p-7 flex flex-col justify-between gap-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                    <Target size={13} className="text-accent" /> Campaign Progress
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-black tracking-[-0.04em] text-foreground mt-1.5">
                    {activeTitle}
                  </h1>
                  <a
                    href={getExplorerContractUrl(activeContractId)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground hover:text-accent mt-1 transition-colors"
                  >
                    {activeContractId.slice(0, 8)}…{activeContractId.slice(-6)} <ExternalLink size={11} />
                  </a>
                </div>

                {campaign && (
                  <span className="px-3 py-1 rounded-full bg-white/[0.06] border border-white/15 text-foreground text-xs font-semibold capitalize inline-flex items-center gap-1.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${campaign.status === 'active' ? 'bg-accent animate-pulse' : 'bg-muted-foreground'}`} />
                    {campaign.status}
                  </span>
                )}
              </div>

              {campaign ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <div className="text-4xl sm:text-5xl font-serif italic text-accent leading-none">
                      {progressPercent.toFixed(0)}%
                    </div>
                    <div className="text-muted-foreground font-mono text-sm">
                      <strong className="text-foreground">{campaign.totalRaised}</strong> / {campaign.goal} XLM
                    </div>
                  </div>

                  <div className="w-full bg-white/10 rounded-full h-2.5 overflow-hidden">
                    <div
                      className="bg-accent h-full rounded-full transition-all duration-1000 ease-out"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>

                  <div className="pt-2 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock size={13} className="text-accent/80" /> Deadline: {timeRemainingText}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-foreground/80">
                      <ShieldCheck size={14} className="text-accent" /> All-or-Nothing Escrow Vault ·{' '}
                      <span className="text-muted-foreground hidden sm:inline">Funds locked on-chain until goal is reached</span>
                    </span>
                  </div>
                </div>
              ) : (
                <div className="animate-pulse flex flex-col gap-3">
                  <div className="h-10 w-24 bg-white/10 rounded-lg" />
                  <div className="h-3 w-full bg-white/10 rounded-full" />
                </div>
              )}
            </div>

            {/* Badges & AI Copilot Quick Entry */}
            <div className="lg:col-span-4 flex flex-col gap-4">
              <div className="flex-1 rounded-2xl border border-white/10 bg-[#0d0807]/75 p-5 flex flex-col justify-between">
                <h2 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                  <Trophy size={13} className="text-accent" /> Your Badges
                </h2>
                <div className="flex-1 flex flex-col items-center justify-center py-3 text-center">
                  {hasBadge ? (
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-12 h-12 rounded-full bg-accent/15 border border-accent/40 flex items-center justify-center text-2xl">
                        🏅
                      </div>
                      <div>
                        <div className="font-semibold text-accent text-sm">Top Supporter</div>
                        <div className="text-xs text-muted-foreground">Donated &gt; 100 XLM</div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3 opacity-70">
                      <div className="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center">
                        <Trophy size={17} className="text-muted-foreground" />
                      </div>
                      <span className="text-sm text-muted-foreground">None yet</span>
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={openChat}
                className="rounded-2xl border border-accent/30 bg-gradient-to-br from-[#230b08]/85 to-[#0d0807]/90 hover:border-accent/60 p-4 text-left transition-all group flex items-center justify-between gap-3"
              >
                <div>
                  <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Sparkles size={13} className="text-accent" /> Accord{' '}
                    <span className="font-serif italic font-normal text-accent">Copilot</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Draft milestones &amp; checklists with AI anytime
                  </p>
                </div>
                <span className="px-3 py-1.5 rounded-full bg-accent/15 group-hover:bg-accent text-accent group-hover:text-accent-foreground text-xs font-semibold transition-colors shrink-0">
                  Open Chat
                </span>
              </button>
            </div>
          </section>

          {/* Main Workspace Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Primary Column: Milestones + Live Feed */}
            <div className="lg:col-span-7 flex flex-col gap-6 order-2 lg:order-1">
              {campaign && (campaign.milestoneCount ?? 0) > 0 && (
                <MilestonePanel
                  contractId={activeContractId}
                  pubKey={pubKey}
                  campaign={campaign}
                  useSponsor={isGaslessMode && sponsorAvailable}
                  onRefresh={fetchCampaignState}
                  refreshKey={milestoneVersion}
                />
              )}

              {/* Activity Feed */}
              <div className="rounded-2xl border border-white/10 bg-[#0d0807]/75 p-5 sm:p-6 flex flex-col h-[340px]">
                <div className="flex justify-between items-center mb-4 pb-3 border-b border-white/[0.08]">
                  <div>
                    <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                      <Activity size={14} className="text-accent" /> Activity Feed
                    </h2>
                    <p className="text-xs text-muted-foreground/75 mt-0.5">
                      Live stream of all public contributions across Stellar
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent uppercase tracking-widest bg-accent/10 px-2.5 py-1 rounded-full border border-accent/25 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
                    Live
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto pr-1 space-y-2">
                  {!campaign ? (
                    <div className="flex flex-col gap-2.5">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="h-12 bg-white/5 rounded-xl animate-pulse w-full" />
                      ))}
                    </div>
                  ) : displayedDonations.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-muted-foreground opacity-65 text-sm">
                      <Activity size={28} className="mb-2 opacity-50" />
                      <p>No activity yet.</p>
                    </div>
                  ) : (
                    displayedDonations.map((event) => {
                      const timeAgo = Math.floor((new Date().getTime() - new Date(event.timestamp).getTime()) / 60000);
                      const isTopSupporter = parseFloat(event.amount.toString()) >= 100;

                      return (
                        <div
                          key={event.id}
                          className="px-3.5 py-2.5 rounded-xl bg-black/30 border border-white/[0.06] flex items-center justify-between hover:border-white/15 transition-colors text-xs sm:text-sm"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center font-mono text-[11px] text-accent shrink-0 border border-white/10">
                              {event.donor.slice(0, 2)}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="font-mono text-foreground/90 truncate">
                                {event.donor.slice(0, 5)}...{event.donor.slice(-4)}
                              </span>
                              <span className="text-muted-foreground text-xs hidden sm:inline">donated</span>
                              <strong className="text-accent font-mono bg-accent/10 px-2 py-0.5 rounded-md text-xs">
                                {event.amount} XLM
                              </strong>
                              {isTopSupporter && <span title="Top Supporter Badge Earned">🏅</span>}
                            </div>
                          </div>
                          <span className="text-xs text-muted-foreground shrink-0 ml-2">
                            {timeAgo < 1 ? 'Just now' : `${timeAgo}m ago`}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Right Action Rail: Donate + My Transactions */}
            <div className="lg:col-span-5 flex flex-col gap-6 order-1 lg:order-2">
              {/* Make a Donation */}
              <div className="p-5 sm:p-6 border border-white/10 rounded-2xl bg-[#0d0807]/85 relative overflow-hidden">
                <div className="absolute top-0 inset-x-0 h-0.5 bg-gradient-to-r from-accent/80 via-accent/30 to-transparent" />
                <h2 className="text-base font-bold tracking-tight mb-4 flex items-center gap-2 text-foreground">
                  <Send size={16} className="text-accent" /> Make a Donation
                </h2>

                <form onSubmit={handleSendTransaction} className="flex flex-col gap-4">
                  <div className="relative flex items-center border border-white/10 bg-black/40 rounded-xl overflow-hidden focus-within:border-accent/60 transition-colors">
                    <input
                      type="number"
                      step="1"
                      min="1"
                      placeholder="10"
                      value={amount}
                      onChange={(e) => {
                        if (Number(e.target.value) >= 0 || e.target.value === '') {
                          setAmount(e.target.value);
                          setTxStatus('idle');
                        }
                      }}
                      required
                      disabled={txStatus === 'loading' || (campaign && campaign.status !== 'active')}
                      className="w-full bg-transparent px-4 py-3.5 text-lg text-foreground font-mono placeholder:text-white/25 focus:outline-none disabled:opacity-50"
                    />
                    <div className="pr-4 font-mono text-muted-foreground font-semibold text-sm">XLM</div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-muted-foreground font-medium">Quick Amount:</span>
                    {[5, 10, 25, 50, 100].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={campaign && campaign.status !== 'active'}
                        onClick={() => {
                          setAmount(preset.toString());
                          setTxStatus('idle');
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-mono font-medium transition-colors border disabled:opacity-50 disabled:cursor-not-allowed ${
                          amount === preset.toString()
                            ? 'bg-accent text-accent-foreground border-accent font-semibold'
                            : 'bg-white/[0.04] hover:bg-white/[0.09] text-foreground/80 border-white/10'
                        }`}
                      >
                        {preset} XLM{preset === 100 ? ' 🏅' : ''}
                      </button>
                    ))}
                  </div>

                  {inlineError && (amount !== '' || (campaign && campaign.status !== 'active')) && txStatus === 'idle' && (
                    <div className="text-red-400 text-xs sm:text-sm flex items-center gap-1.5">
                      <XCircle size={14} className="shrink-0" /> <span>{inlineError}</span>
                    </div>
                  )}

                  {sponsorAvailable && (
                    <button
                      type="button"
                      disabled={isPending || (campaign && campaign.status !== 'active')}
                      onClick={() => setIsGaslessMode((v) => !v)}
                      className={`w-full py-3 px-3.5 rounded-xl border flex items-center justify-between transition-all text-left disabled:opacity-40 disabled:cursor-not-allowed ${
                        isGaslessMode
                          ? 'bg-accent/15 border-accent/55 text-foreground'
                          : 'bg-white/[0.03] border-white/10 text-foreground/80 hover:border-accent/40'
                      }`}
                      title={isGaslessMode ? 'Click to pay network fees yourself' : 'Let Accord sponsor your Soroban gas fee'}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${
                          isGaslessMode ? 'bg-accent text-accent-foreground' : 'bg-white/10 text-accent'
                        }`}>
                          <Zap size={17} />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold">
                              {isGaslessMode ? 'Gas Sponsored Mode Enabled' : 'Sponsor My Gas Fee'}
                            </span>
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30">
                              {isGaslessMode ? 'Active' : 'Zero Fee'}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {isGaslessMode ? 'Accord pays your Stellar transaction fee' : 'Click to donate without paying fees'}
                          </p>
                        </div>
                      </div>
                      <CheckCircle2 size={16} className={isGaslessMode ? 'text-accent' : 'text-white/20'} />
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={isPending || !!inlineError || !amount}
                    className={`w-full py-3.5 rounded-xl text-sm sm:text-base font-semibold transition-all flex justify-center items-center gap-2 disabled:opacity-45 ${
                      txStatus === 'success'
                        ? 'bg-green-500 text-black'
                        : txStatus === 'error'
                        ? 'bg-red-500 text-white'
                        : 'bg-accent hover:bg-[#f0c065] text-accent-foreground'
                    }`}
                  >
                    {isPending ? (
                      <>
                        <Loader2 size={17} className="animate-spin shrink-0" />
                        <span className="truncate">{txMessage}</span>
                      </>
                    ) : txStatus === 'success' ? (
                      <>
                        <CheckCircle2 size={17} className="shrink-0" /> Donation Successful
                      </>
                    ) : txStatus === 'error' ? (
                      <>
                        <XCircle size={17} className="shrink-0" /> Retry Donation
                      </>
                    ) : isGaslessMode ? (
                      <>
                        <Zap size={16} className="shrink-0" /> Donate Now (Gas Sponsored)
                      </>
                    ) : (
                      'Donate Now'
                    )}
                  </button>

                  {txStatus === 'error' && (
                    <div className="text-red-400 text-xs text-center bg-red-500/10 p-2.5 rounded-lg border border-red-500/20 break-words">
                      {txMessage}
                    </div>
                  )}

                  {txStatus === 'success' && txHash && (
                    <div className="text-center">
                      <a
                        href={`https://stellar.expert/explorer/testnet/tx/${txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-muted-foreground hover:text-accent underline inline-flex items-center gap-1"
                      >
                        View transaction on Stellar Expert <ExternalLink size={10} />
                      </a>
                    </div>
                  )}
                </form>
              </div>

              {/* My Transactions */}
              <div className="rounded-2xl border border-white/10 bg-[#0d0807]/75 p-5 sm:p-6 flex flex-col h-[340px]">
                <div className="mb-4 pb-3 border-b border-white/[0.08]">
                  <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                    <Wallet size={14} className="text-accent" /> My Transactions
                  </h2>
                  <p className="text-xs text-muted-foreground/75 mt-0.5">
                    Contributions sent from your connected wallet
                  </p>
                </div>

                <div className="flex-1 overflow-y-auto pr-1 space-y-2.5">
                  {!campaign ? (
                    <div className="flex flex-col gap-2.5">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="h-12 bg-white/5 rounded-xl animate-pulse w-full" />
                      ))}
                    </div>
                  ) : myTransactions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-muted-foreground opacity-65 text-sm">
                      <p>No transactions yet.</p>
                    </div>
                  ) : (
                    myTransactions.map((event) => {
                      const timeAgo = Math.floor((new Date().getTime() - new Date(event.timestamp).getTime()) / 60000);
                      return (
                        <div
                          key={event.id}
                          className="bg-black/35 p-3.5 rounded-xl border border-white/[0.06] flex flex-col gap-1 hover:border-white/15 transition-colors"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-accent font-mono bg-accent/10 px-2 py-0.5 rounded text-sm font-semibold">
                              {event.amount} XLM
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {timeAgo < 1 ? 'Just now' : `${timeAgo}m ago`}
                            </span>
                          </div>
                          <span className="text-xs text-muted-foreground font-mono">
                            Tx ID: {event.id.slice(0, 12)}...
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Contract Transparency Panel */}
          <div className="pb-16">
            <ContractInfoPanel defaultExpanded={false} className="max-w-none" />
          </div>
        </main>
      </div>
    </div>
  );
}
