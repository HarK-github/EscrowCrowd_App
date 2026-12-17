import { test, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { VerifierReport } from './VerifierReport';
import { describeReason } from './verifierReasons';

afterEach(() => vi.unstubAllGlobals());

test('describeReason turns verifier codes into plain language', () => {
  expect(describeReason('missing_checklist_item:invoice')).toBe('No file was uploaded for "invoice".');
  expect(describeReason('low_confidence')).toMatch(/70%/);
  expect(describeReason('some_new_code')).toBe('some new code');
});

test('VerifierReport shows the verdict, each checklist item, fraud signals and confidence', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        approve: false,
        reason: 'checklist_items_not_met',
        items: [
          { item: 'invoice', status: 'met', reason: 'Invoice matches budget' },
          { item: 'photo_proof', status: 'not_met', reason: 'Photo is blurry' },
        ],
        fraud_signals: ['Invoice date is in the future'],
        confidence: 0.55,
        model: 'gemini-2.5-flash',
      }),
    }))
  );
  render(<VerifierReport cid="bafyreport" />);

  expect(await screen.findByText('Rejected')).toBeInTheDocument();
  expect(screen.getByText('Some checklist items were not met by the evidence.')).toBeInTheDocument();
  expect(screen.getByText('Photo is blurry')).toBeInTheDocument();
  expect(screen.getByText('Invoice date is in the future')).toBeInTheDocument();
  expect(screen.getByText('55% · needs 70%')).toBeInTheDocument();
});

test('VerifierReport falls back to the raw link when the report cannot be loaded', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
  render(<VerifierReport cid="bafymissing" />);
  expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
  expect(screen.getByText('Raw report')).toBeInTheDocument();
});
