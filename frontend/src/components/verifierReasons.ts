// Plain-language versions of the verifier's reason codes.
export function describeReason(reason: string): string {
  if (reason.startsWith('missing_checklist_item:')) {
    return `No file was uploaded for "${reason.slice('missing_checklist_item:'.length)}".`;
  }
  if (reason.startsWith('llm_error:')) return 'The AI review could not run, so the milestone was rejected to be safe.';
  const map: Record<string, string> = {
    all_checks_passed: 'Every checklist item was met, with no fraud signals and enough confidence.',
    checklist_items_not_met: 'Some checklist items were not met by the evidence.',
    fraud_signals_detected: 'The evidence showed signs of possible fraud.',
    low_confidence: 'The AI was not confident enough (needs at least 70%).',
    no_checklist_items_evaluated: 'No checklist items could be evaluated.',
    invalid_llm_output: 'The AI review returned an unusable answer, so the milestone was rejected to be safe.',
    evidence_unavailable: 'The evidence could not be downloaded from IPFS.',
    empty_manifest: 'The evidence bundle contained no files.',
    hash_mismatch: 'A file did not match its recorded fingerprint, so it may have been altered.',
    duplicate_evidence_hash: 'A file was already used as evidence for another campaign.',
  };
  return map[reason] ?? reason.replace(/_/g, ' ');
}
