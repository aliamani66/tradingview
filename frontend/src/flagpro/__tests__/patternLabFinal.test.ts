import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { freezeBasketVersion } from '../dashboard/patternLab/freeze';
import { evaluateFinalVault } from '../dashboard/patternLab/finalEvaluation';
import { FinalPanel } from '../dashboard/patternLab/FinalPanel';
import type { StorageLike } from '../dashboard/patternLab/session';

function makeStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      m.set(k, v);
    },
    removeItem: (k) => {
      m.delete(k);
    },
  };
}

describe('patternLab freeze & final 20% vault evaluation (PL-39)', () => {
  it('blocks preview/empty versions, records exposure before vault read, deduplicates repeat calls, and keeps vault loss separate from train +100', () => {
    const frozen = freezeBasketVersion({
      versionId: 'v1',
      runId: 'run1',
      sourceMarket: 'mt5',
      symbol: 'EURUSD',
      vaultStartMs: 1000,
      vaultEndMs: 2000,
      selectedExecutionKeys: ['r1|atr_buffer|scale_25_tp1_75_tp2'],
      previewOnly: false,
      trainNetMoney: 100,
      frozenAtMs: 500,
    });

    const preview = freezeBasketVersion({
      ...frozen,
      versionId: 'v_prev',
      previewOnly: true,
    });
    expect(() =>
      evaluateFinalVault({
        version: preview,
        storage: makeStorage(),
        readVaultTrades: () => [],
      })
    ).toThrow(/preview/i);

    const store = makeStorage();
    const calls: string[] = [];
    const readVault = vi.fn(() => {
      calls.push('read_vault');
      return [
        {
          opportunityKey: 'v_1',
          entryTimeMs: 1200,
          exitTimeMs: 1500,
          isClosed: true,
          netMoney: -10,
          riskMoney: 10,
        },
      ];
    });

    const res1 = evaluateFinalVault({
      version: frozen,
      storage: store,
      readVaultTrades: readVault,
      onExposureRecorded: () => calls.push('exposure_recorded'),
    });
    expect(calls).toEqual(['exposure_recorded', 'read_vault']);
    expect(res1.exposurePriorToRequest).toBe('fresh');
    expect(res1.vaultNetMoney).toBe(-10);
    expect(res1.trainNetMoney).toBe(100);

    // Repeat identical call returns cached result without calling readVault again
    const res2 = evaluateFinalVault({
      version: frozen,
      storage: store,
      readVaultTrades: readVault,
    });
    expect(res2.signature).toBe(res1.signature);
    expect(readVault).toHaveBeenCalledTimes(1);

    const html = renderToStaticMarkup(React.createElement(FinalPanel, { result: res1 }));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('-$10');
    expect(html).toContain('$100');
  });
});
