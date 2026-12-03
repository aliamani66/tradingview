import { describe, expect, it } from 'vitest';
import { summarizeTradeStats } from '../engine/tradeStatsSummary';

type T = { isClosed: boolean; scaleOutAvgR: number; realizedR: number };
const t = (isClosed: boolean, scaleOutAvgR: number, realizedR = 0): T => ({ isClosed, scaleOutAvgR, realizedR });

describe('summarizeTradeStats (M-01 / M-02)', () => {
  it('an open trade in profit, a closed break-even, a win and a loss: wins 1, losses 1, open 1, winRate 50', () => {
    const s = summarizeTradeStats([t(false, 1.2), t(true, 0), t(true, 1.5), t(true, -1)]);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.openTrades).toBe(1);
    expect(s.winRate).toBe(50);
    expect(s.totalTrades).toBe(4);
  });

  it('winRate has 1 decimal and is 0 when nothing is decided', () => {
    expect(summarizeTradeStats([t(true, 1), t(true, 1), t(true, -1)]).winRate).toBe(66.7);
    expect(summarizeTradeStats([t(true, 0), t(false, 3)]).winRate).toBe(0);
    expect(summarizeTradeStats([]).winRate).toBe(0);
  });

  it('netR sums scaleOutAvgR (not realizedR) of closed trades only, 2 decimals', () => {
    const s = summarizeTradeStats([t(true, 2.5, 10), t(true, -1, -1), t(false, 1.2, 0)]);
    expect(s.netR).toBe(1.5);
    expect(summarizeTradeStats([t(true, 0.333), t(true, 0.333)]).netR).toBe(0.67);
  });

  it('prefers explicit rResult over scaleOutAvgR when provided on resolved trades', () => {
    const s = summarizeTradeStats([
      { isClosed: true, rResult: 2, outcome: 'win', scaleOutAvgR: 0.4 },
      { isClosed: true, rResult: -1, outcome: 'loss', scaleOutAvgR: 0.4 },
      { isClosed: true, rResult: 0, outcome: 'be', scaleOutAvgR: 0.4 },
      { isClosed: false, rResult: 1.5, outcome: 'open', scaleOutAvgR: 1.5 },
    ]);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.openTrades).toBe(1);
    expect(s.winRate).toBe(50);
    expect(s.netR).toBe(1);
  });
});
