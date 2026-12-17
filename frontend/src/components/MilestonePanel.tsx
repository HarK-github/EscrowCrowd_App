import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Upload,
  FileText,
  ShieldAlert,
  Clock,
  ExternalLink,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import {
  CampaignState,
  MilestoneItem,
  CampaignMetadataJson,
  MS_STATUS_LABELS,
  PHASE_LABELS,
  fetchCampaignMilestones,
  fetchCampaignMetadataJson,
  fetchDonorContribution,
  useCrowdfundingContract,
} from '../hooks/useCrowdfundingContract';
import { BACKEND_URL, getIpfsViewUrl } from '../config';
import { useToast } from './Toast';
import { VerifierReport } from './VerifierReport';

interface MilestonePanelProps {
  contractId: string;
  pubKey: string;
  campaign: CampaignState;
  useSponsor: boolean;
  onRefresh: () => Promise<void>;
  /** Changes when a milestone event arrives over the socket, so the panel re-reads milestones. */
  refreshKey?: number;
}

interface UploadedFileEntry {
  cid: string;
  sha256: string;
  name: string;
  mime: string;
  checklist_item: string;
}

export function MilestonePanel({
  contractId,
  pubKey,
  campaign,
  useSponsor,
  onRefresh,
  refreshKey = 0,
}: MilestonePanelProps) {
  const { toast } = useToast();
  const {
    finalizeCampaign,
    submitMilestone,
    vetoMilestone,
    releaseMilestone,
    claimRefund,
    isSubmitting,
  } = useCrowdfundingContract(contractId);

  const [milestones, setMilestones] = useState<MilestoneItem[]>([]);
  const [metadata, setMetadata] = useState<CampaignMetadataJson | null>(null);
  const [myDonation, setMyDonation] = useState<number>(0);
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [uploadingItem, setUploadingItem] = useState<string | null>(null);
  const [uploadedByIdx, setUploadedByIdx] = useState<Record<number, UploadedFileEntry[]>>({});
  const [actionStatus, setActionStatus] = useState('');

  const loadDetails = useCallback(async () => {
    if (!campaign.milestoneCount) return;
    const [ms, meta, don] = await Promise.all([
      fetchCampaignMilestones(contractId, campaign.milestoneCount),
      fetchCampaignMetadataJson(campaign.metaCid),
      fetchDonorContribution(contractId, pubKey),
    ]);
    setMilestones(ms);
    setMetadata(meta);
    setMyDonation(don);
  }, [contractId, campaign.milestoneCount, campaign.metaCid, pubKey]);

  useEffect(() => {
    let active = true;
    if (!campaign.milestoneCount) return;
    Promise.all([
      fetchCampaignMilestones(contractId, campaign.milestoneCount),
      fetchCampaignMetadataJson(campaign.metaCid),
      fetchDonorContribution(contractId, pubKey),
    ]).then(([ms, meta, don]) => {
      if (!active) return;
      setMilestones(ms);
      setMetadata(meta);
      setMyDonation(don);
    });
    const timer = setInterval(() => {
      if (active) setNowSec(Math.floor(Date.now() / 1000));
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [contractId, campaign.milestoneCount, campaign.metaCid, pubKey, refreshKey]);

  const phase = campaign.phase ?? 0;
  const isCreator = pubKey === campaign.creator;
  const isRefundable = phase === 3 || phase === 4 || campaign.status === 'failed' || campaign.status === 'cancelled';

  const handleFileUpload = async (
    idx: number,
    checklistItem: string,
    file: File | undefined
  ) => {
    if (!file) return;
    if (!BACKEND_URL) {
      toast('Configure VITE_BACKEND_URL to upload evidence files.', 'error');
      return;
    }

    setUploadingItem(`${idx}:${checklistItem}`);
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
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      setUploadedByIdx((prev) => {
        const current = (prev[idx] || []).filter((f) => f.checklist_item !== checklistItem);
        return {
          ...prev,
          [idx]: [
            ...current,
            {
              cid: data.cid,
              sha256: data.sha256,
              name: file.name,
              mime: data.mime,
              checklist_item: checklistItem,
            },
          ],
        };
      });
      toast(`Uploaded ${file.name} (${data.mime})`, 'success');
    } catch (err: any) {
      toast(err.message || 'Upload failed', 'error');
    } finally {
      setUploadingItem(null);
    }
  };

  const handleSubmitMilestone = async (idx: number) => {
    const files = uploadedByIdx[idx] || [];
    if (files.length === 0) {
      toast('Upload at least one evidence file first.', 'error');
      return;
    }
    if (!BACKEND_URL) {
      toast('Configure VITE_BACKEND_URL to pin the evidence manifest.', 'error');
      return;
    }
    try {
      setActionStatus('Pinning evidence manifest...');
      const manRes = await fetch(`${BACKEND_URL}/api/upload/manifest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaign: contractId, milestone: idx, files }),
      });
      const manData = await manRes.json();
      if (!manRes.ok) throw new Error(manData.error || 'Manifest pinning failed');

      await submitMilestone(pubKey, idx, manData.cid, useSponsor, setActionStatus);
      toast(`Milestone #${idx + 1} submitted on-chain.`, 'success');
      await onRefresh();
      await loadDetails();
    } catch (err: any) {
      toast(err.message || 'Milestone submission failed', 'error');
    } finally {
      setActionStatus('');
    }
  };

  const runContractAction = async (label: string, fn: () => Promise<string>) => {
    try {
      await fn();
      toast(`${label} confirmed.`, 'success');
      await onRefresh();
      await loadDetails();
    } catch (err: any) {
      toast(err.message || `${label} failed`, 'error');
    } finally {
      setActionStatus('');
    }
  };

  return (
    <div className="rounded-2xl bg-[#1d1921] p-5 sm:p-6 border border-white/15 space-y-5 shadow-lg">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.14em]">
            Milestones &amp; Escrow Verification
          </h2>
          {metadata?.title && (
            <p className="text-base font-bold text-foreground mt-1">{metadata.title}</p>
          )}
          <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-3">
            <span>Phase: <strong className="text-foreground">{PHASE_LABELS[phase] ?? campaign.status}</strong></span>
            <span>Released: <strong className="text-accent font-mono">{campaign.released ?? 0} XLM</strong></span>
            {campaign.metaCid && (
              <a
                href={getIpfsViewUrl(campaign.metaCid)}
                target="_blank"
                rel="noreferrer"
                className="text-accent hover:underline inline-flex items-center gap-1"
              >
                Metadata JSON <ExternalLink size={11} />
              </a>
            )}
          </div>
          {/* Documents the creator attached at launch (agreement, proposal, quotes) */}
          {!!metadata?.documents?.length && (
            <div className="text-xs mt-2 flex flex-wrap gap-3">
              {metadata.documents.map((d) => (
                <a
                  key={d.cid}
                  href={getIpfsViewUrl(d.cid)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent hover:underline inline-flex items-center gap-1"
                >
                  <FileText size={12} /> {d.name} <ExternalLink size={11} />
                </a>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {phase === 0 && nowSec >= campaign.deadline && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() =>
                runContractAction('Finalize campaign', () =>
                  finalizeCampaign(pubKey, useSponsor, setActionStatus)
                )
              }
              className="px-4 py-2 rounded-full bg-accent text-accent-foreground text-xs font-semibold hover:bg-[#f0c065] disabled:opacity-50"
            >
              Finalize Campaign
            </button>
          )}

          {isRefundable && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() =>
                runContractAction('Claim refund', () =>
                  claimRefund(pubKey, useSponsor, setActionStatus)
                )
              }
              className="px-4 py-2 rounded-full bg-accent text-accent-foreground text-xs font-semibold hover:bg-[#f0c065] disabled:opacity-50 flex items-center gap-1.5"
            >
              <RotateCcw size={13} /> Claim refund
            </button>
          )}
        </div>
      </div>

      {/* Public IPFS privacy warning */}
      {isCreator && phase === 1 && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span>Files are public on IPFS forever. Blur personal details first.</span>
        </div>
      )}

      {actionStatus && (
        <div className="text-xs text-accent flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" /> {actionStatus}
        </div>
      )}

      {/* Milestone Timeline */}
      <div className="space-y-4">
        {milestones.map((ms) => {
          const metaMs = metadata?.milestones?.[ms.idx];
          const checklist = metaMs?.checklist || ['evidence'];
          const prevReleased = ms.idx === 0 || milestones[ms.idx - 1]?.status === 5;
          const canCreatorSubmit =
            isCreator &&
            phase === 1 &&
            prevReleased &&
            nowSec <= ms.due &&
            (ms.status === 0 ||
              ms.status === 2 ||
              (ms.status === 4 && ms.resubmitsAfterVeto === 0));
          const canVeto =
            phase === 1 && ms.status === 3 && nowSec < ms.windowEnd && myDonation > 0;
          const canRelease = phase === 1 && ms.status === 3 && nowSec >= ms.windowEnd;
          const vetoPct =
            campaign.totalRaised > 0
              ? Math.min(100, (ms.vetoWeight / campaign.totalRaised) * 100)
              : 0;
          const filesForMs = uploadedByIdx[ms.idx] || [];

          return (
            <div
              key={ms.idx}
              className="p-4 sm:p-5 rounded-xl bg-[#151218] border border-white/15 hover:border-white/25 transition-colors space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">
                    #{ms.idx + 1} {metaMs?.title || `Milestone ${ms.idx + 1}`} (
                    {(ms.amountBps / 100).toFixed(0)}%)
                  </div>
                  <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5">
                    <Clock size={12} />
                    <span>Due: {new Date(ms.due * 1000).toLocaleString()}</span>
                    {ms.round > 0 && <span>• Round {ms.round}</span>}
                  </div>
                </div>

                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-white/10 text-white border border-white/15">
                  {MS_STATUS_LABELS[ms.status] || 'Unknown'}
                </span>
              </div>

              {/* IPFS links for submitted evidence and verifier report */}
              <div className="flex flex-wrap gap-3 text-xs">
                {ms.evidenceCid && (
                  <a
                    href={getIpfsViewUrl(ms.evidenceCid)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent hover:underline inline-flex items-center gap-1"
                  >
                    <FileText size={12} /> View Evidence Manifest <ExternalLink size={11} />
                  </a>
                )}
              </div>

              {/* The verifier agent's review, shown in full instead of as a raw IPFS link */}
              {ms.reportCid && <VerifierReport key={ms.reportCid} cid={ms.reportCid} />}

              {/* Veto progress during Approved / Vetoed */}
              {(ms.status === 3 || ms.status === 4) && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Veto weight: {vetoPct.toFixed(1)}% (33% triggers veto)</span>
                    <span>Window ends: {new Date(ms.windowEnd * 1000).toLocaleTimeString()}</span>
                  </div>
                  <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-red-400 transition-all"
                      style={{ width: `${Math.min(100, vetoPct)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Creator Evidence Uploader + Checklist */}
              {canCreatorSubmit && (
                <div className="pt-2 border-t border-white/10 space-y-2.5">
                  <div className="text-xs font-semibold text-neutral-300">
                    Evidence Checklist ({filesForMs.length}/{checklist.length})
                  </div>
                  {checklist.map((item) => {
                    const uploaded = filesForMs.find((f) => f.checklist_item === item);
                    const busy = uploadingItem === `${ms.idx}:${item}`;
                    return (
                      <div
                        key={item}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-white/5 border border-white/10 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <CheckCircle2
                            size={14}
                            className={uploaded ? 'text-green-400' : 'text-neutral-500'}
                          />
                          <span className="font-mono text-white">{item}</span>
                          {uploaded && (
                            <a
                              href={getIpfsViewUrl(uploaded.cid)}
                              target="_blank"
                              rel="noreferrer"
                              className="text-accent underline truncate max-w-[140px]"
                            >
                              {uploaded.name}
                            </a>
                          )}
                        </div>
                        <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/10 hover:bg-white/20 text-white">
                          {busy ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Upload size={12} />
                          )}
                          <span>{uploaded ? 'Replace' : 'Upload PDF/PNG/JPG'}</span>
                          <input
                            type="file"
                            accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                            className="hidden"
                            disabled={!!uploadingItem || isSubmitting}
                            onChange={(e) => handleFileUpload(ms.idx, item, e.target.files?.[0])}
                          />
                        </label>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    disabled={isSubmitting || filesForMs.length === 0}
                    onClick={() => handleSubmitMilestone(ms.idx)}
                    className="px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    Submit Milestone #{ms.idx + 1}
                  </button>
                </div>
              )}

              {/* Backer Veto & Permissionless Release */}
              {(canVeto || canRelease) && (
                <div className="flex flex-wrap gap-2 pt-2 border-t border-white/10">
                  {canVeto && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() =>
                        runContractAction(`Veto milestone #${ms.idx + 1}`, () =>
                          vetoMilestone(pubKey, ms.idx, useSponsor, setActionStatus)
                        )
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-red-500/20 border border-red-500/40 text-red-300 text-xs font-semibold hover:bg-red-500/30 flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <ShieldAlert size={13} /> Veto Milestone
                    </button>
                  )}
                  {canRelease && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() =>
                        runContractAction(`Release milestone #${ms.idx + 1}`, () =>
                          releaseMilestone(pubKey, ms.idx, useSponsor, setActionStatus)
                        )
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 text-black text-xs font-semibold hover:bg-emerald-400 disabled:opacity-50"
                    >
                      Release Milestone Funds
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
