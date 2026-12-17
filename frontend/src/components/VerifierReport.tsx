import React, { useEffect, useState } from 'react';
import { Bot, CheckCircle2, XCircle, HelpCircle, AlertTriangle, ExternalLink, Loader2 } from 'lucide-react';
import { getIpfsViewUrl } from '../config';
import { describeReason } from './verifierReasons';

// Shape written by agent/verifier.js (makeReport) and pinned to IPFS.
export interface VerifierReportData {
  approve: boolean;
  reason: string;
  items?: { item: string; status: 'met' | 'not_met' | 'unclear' | string; reason?: string; file?: string }[];
  fraud_signals?: string[];
  confidence?: number;
  model?: string;
  timestamp?: string;
}

const STATUS_ICON: Record<string, React.ReactNode> = {
  met: <CheckCircle2 size={14} className="text-green-400 shrink-0 mt-0.5" />,
  not_met: <XCircle size={14} className="text-red-400 shrink-0 mt-0.5" />,
};

export function VerifierReport({ cid }: { cid: string }) {
  const [report, setReport] = useState<VerifierReportData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Parent keys this component by cid, so state starts fresh for each report.
    let cancelled = false;
    fetch(getIpfsViewUrl(cid))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        if (cancelled) return;
        if (data && typeof data.approve === 'boolean' && typeof data.reason === 'string') setReport(data);
        else setFailed(true);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [cid]);

  const rawLink = (
    <a href={getIpfsViewUrl(cid)} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-accent inline-flex items-center gap-1">
      Raw report <ExternalLink size={11} />
    </a>
  );

  if (failed) {
    return <div className="text-xs text-muted-foreground flex items-center gap-2">Verifier report could not be loaded. {rawLink}</div>;
  }
  if (!report) {
    return (
      <div className="text-xs text-muted-foreground flex items-center gap-2">
        <Loader2 size={12} className="animate-spin" /> Loading the verifier's review…
      </div>
    );
  }

  const items = report.items ?? [];
  const fraud = report.fraud_signals ?? [];
  const confidence = Math.round(Math.max(0, Math.min(1, Number(report.confidence) || 0)) * 100);

  return (
    <section className="rounded-xl bg-white/[0.03] p-4 space-y-3" aria-label="AI verifier review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Bot size={16} className="text-accent" /> AI verifier review
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
            report.approve ? 'bg-green-500/15 text-green-300' : 'bg-red-500/15 text-red-300'
          }`}
        >
          {report.approve ? 'Approved' : 'Rejected'}
        </span>
      </div>

      <p className="text-sm text-foreground/90">{describeReason(report.reason)}</p>

      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((it, i) => (
            <li key={`${it.item}-${i}`} className="flex items-start gap-2 text-xs">
              {STATUS_ICON[it.status] ?? <HelpCircle size={14} className="text-yellow-400 shrink-0 mt-0.5" />}
              <div className="min-w-0">
                <span className="font-semibold text-foreground">{it.item}</span>
                <span className="text-muted-foreground">
                  {' '}
                  · {it.status === 'met' ? 'met' : it.status === 'not_met' ? 'not met' : 'unclear'}
                </span>
                {it.reason && <p className="text-muted-foreground mt-0.5">{it.reason}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}

      {fraud.length > 0 && (
        <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-300 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={13} /> Fraud signals
          </div>
          {fraud.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
        </div>
      )}

      <div>
        <div className="flex justify-between text-xs text-muted-foreground mb-1">
          <span>AI confidence</span>
          <span>{confidence}% · needs 70%</span>
        </div>
        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div className={`h-full rounded-full ${confidence >= 70 ? 'bg-accent' : 'bg-red-400'}`} style={{ width: `${confidence}%` }} />
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        The AI reads the evidence; fixed rules in code make the decision, and backers can still veto.
        {report.model ? ` Model: ${report.model}.` : ''} {rawLink}
      </p>
    </section>
  );
}
