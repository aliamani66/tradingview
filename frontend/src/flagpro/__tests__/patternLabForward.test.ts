import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  trackForwardDemo,
} from '../dashboard/patternLab/forward';
import { buildReproducibleReportJson } from '../dashboard/patternLab/report';
import { ForwardPanel } from '../dashboard/patternLab/ForwardPanel';

describe('patternLab forward demo tracker & reproducible report (PL-44)', () => {
  it('counts only entries strictly after max(frozenAtMs, lastDataTimeMs), deduplicates overlapping files, updates open->closed, and strips vault data before reveal', () => {
    const tracker = trackForwardDemo({
      versionId: 'v1',
      symbol: 'EURUSD',
      frozenAtMs: 5000,
      lastDataTimeMs: 6000, // effective start > 6000!
      records: [
        { opportunityKey: 'old', symbol: 'EURUSD', entryTimeMs: 5500, exitTimeMs: 7000, isClosed: true, netMoney: 50, riskMoney: 10, origin: 'demo' },
        { opportunityKey: 'eq', symbol: 'EURUSD', entryTimeMs: 6000, exitTimeMs: 7000, isClosed: true, netMoney: 50, riskMoney: 10, origin: 'demo' },
        { opportunityKey: 'wrong_sym', symbol: 'GBPUSD', entryTimeMs: 6500, exitTimeMs: 7000, isClosed: true, netMoney: 50, riskMoney: 10, origin: 'demo' },
        // Same opportunityKey appearing twice across overlapping files: first open, then closed!
        { opportunityKey: 'fwd_1', symbol: 'EURUSD', entryTimeMs: 6500, exitTimeMs: 0, isClosed: false, netMoney: 0, riskMoney: 10, origin: 'demo' },
        { opportunityKey: 'fwd_1', symbol: 'EURUSD', entryTimeMs: 6500, exitTimeMs: 8000, isClosed: true, netMoney: 25, riskMoney: 10, origin: 'demo' },
      ],
    });

    expect(tracker.effectiveStartExclusiveMs).toBe(6000);
    expect(tracker.trades).toHaveLength(1);
    expect(tracker.trades[0].opportunityKey).toBe('fwd_1');
    expect(tracker.trades[0].isClosed).toBe(true);
    expect(tracker.closedNetMoney).toBe(25);

    const json = buildReproducibleReportJson({
      versionId: 'v1',
      profileSignature: 'plp_abc',
      seed: 7,
      vaultRevealed: false,
      vaultData: { secretNet: -99 },
      forward: tracker,
    });
    const parsed = JSON.parse(json);
    expect(parsed.vaultData).toBeUndefined();
    expect(parsed.forward.closedNetMoney).toBe(25);

    const html = renderToStaticMarkup(React.createElement(ForwardPanel, { summary: tracker }));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('$25');
  });
});
