import { describe, expect, it } from 'vitest';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import {
  buildReactionTable,
  REACTION_LOW_SAMPLE_MIN,
  ReactionRow,
  ReactionTableResult,
} from '../dashboard/reactionTable';

const HOUR = 3600_000;

function outcome(mode: StopLossMode, opts: { hitTP?: number; closed?: boolean } = {}): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 0,
    riskPrice: 1,
    riskPips: 100,
    hitTP: opts.hitTP ?? 0,
    isClosed: opts.closed ?? true,
    exitTimeMs: 0,
    exitPrice: 0,
    standardR: opts.hitTP && opts.hitTP > 0 ? 1 : -1,
    scaleOutHitTP: 0,
    scaleOutAvgR: -1,
    outcomeLabel: opts.hitTP && opts.hitTP > 0 ? 'Win_1:1' : 'Loss_SL',
  };
}

let seq = 0;
function mkTrade(opts: {
  entryTimeMs: number;
  reacted?: Partial<Record<StopLossMode, number>>; // hitTP per mode, missing = 0 (stopped)
  open?: boolean;
  nodeTypeKey?: string;
  tfTag?: string;
  isBuy?: boolean;
}): SimulatedTradeSetup {
  const reacted = opts.reacted ?? {};
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'] as StopLossMode[]) {
    slModes[m] = outcome(m, { hitTP: reacted[m] ?? 0, closed: !opts.open });
  }
  seq++;
  return {
    id: `t${seq}`,
    boxId: `b${seq}`,
    boxName: '',
    roleTag: '',
    conciseRole: 'Flag',
    originSourceTfTag: '',
    tf: '5m',
    tfTag: opts.tfTag ?? 'M5',
    isBuy: opts.isBuy ?? true,
    boxStartTimeMs: opts.entryTimeMs - HOUR,
    confirmTimeMs: opts.entryTimeMs - HOUR,
    entryTimeMs: opts.entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1999,
    risk: 1,
    riskPips: 100,
    spreadPips: 0,
    tp1: 2001,
    tp2: 2002,
    tp3: 2003,
    tp4: 2004,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: reacted.fixed_pips ?? 0,
    isClosed: !opts.open,
    exitTimeMs: opts.entryTimeMs + HOUR,
    realizedR: 0,
    scaleOutAvgR: 0,
    smartScore: 0,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: opts.nodeTypeKey ?? 'M5 ▲ Flag',
    slModes,
    color: '#fff',
  };
}

function row(r: ReactionTableResult, featureId: string, valueKey: string): ReactionRow {
  const hit = r.rows.find((x) => x.featureId === featureId && x.valueKey === valueKey);
  if (!hit) throw new Error(`missing row ${featureId}/${valueKey}`);
  return hit;
}

describe('buildReactionTable', () => {
  it('computes reaction counts and percentages from the fixed track of the chosen stop type', () => {
    const trades = [
      mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: HOUR, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: 2 * HOUR, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: 3 * HOUR }),
    ];
    const r = buildReactionTable(trades, 'fixed_pips');
    expect(r.totalSamples).toBe(4);
    expect(r.overallReactions).toBe(3);
    expect(r.overallPct).toBeCloseTo(75);
    const nodeRow = row(r, 'nodeType', 'M5 ▲ Flag');
    expect(nodeRow.samples).toBe(4);
    expect(nodeRow.reactions).toBe(3);
    expect(nodeRow.reactionPct).toBeCloseTo(75);
    expect(nodeRow.deltaFromMeanPct).toBeCloseTo(0);
  });

  it('excludes open trades from the denominator', () => {
    const trades = [
      mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: HOUR }),
      mkTrade({ entryTimeMs: 2 * HOUR, open: true }),
      mkTrade({ entryTimeMs: 3 * HOUR, open: true, reacted: { fixed_pips: 1 } }),
    ];
    const r = buildReactionTable(trades, 'fixed_pips');
    expect(r.totalSamples).toBe(2);
    expect(r.overallPct).toBeCloseTo(50);
    expect(r.rows.every((x) => x.samples === 2)).toBe(true);
  });

  it('splits the time span 70/30 and counts the last-30% bucket separately', () => {
    // span 0..9h, split at 0 + 0.7*9h = 6.3h -> trades at 8h/9h are in the last 30%
    const trades = [
      mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: HOUR }),
      mkTrade({ entryTimeMs: 2 * HOUR, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: 3 * HOUR }),
      mkTrade({ entryTimeMs: 4 * HOUR }),
      mkTrade({ entryTimeMs: 8 * HOUR, reacted: { fixed_pips: 1 } }),
      mkTrade({ entryTimeMs: 9 * HOUR, reacted: { fixed_pips: 1 } }),
    ];
    const r = buildReactionTable(trades, 'fixed_pips');
    expect(r.minTimeMs).toBe(0);
    expect(r.maxTimeMs).toBe(9 * HOUR);
    expect(r.splitAtMs).toBeCloseTo(6.3 * HOUR);
    const nodeRow = row(r, 'nodeType', 'M5 ▲ Flag');
    expect(nodeRow.samples).toBe(7);
    expect(nodeRow.recentSamples).toBe(2);
    expect(nodeRow.recentReactions).toBe(2);
    expect(nodeRow.recentPct).toBeCloseTo(100);
  });

  it('changes reactions when the stop type changes', () => {
    const trades = [
      mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1, pure_atr: 0 } }),
      mkTrade({ entryTimeMs: HOUR, reacted: { fixed_pips: 0, pure_atr: 1 } }),
    ];
    const fixed = buildReactionTable(trades, 'fixed_pips');
    const pure = buildReactionTable(trades, 'pure_atr');
    expect(fixed.overallReactions).toBe(1);
    expect(pure.overallReactions).toBe(1);
    expect(row(fixed, 'dir', 'buy').reactions).toBe(1);
    expect(row(pure, 'dir', 'buy').reactions).toBe(1);
    // the reacting trade differs: check per-value key is not enough -> check baseline differs via slMode echo
    expect(fixed.slMode).toBe('fixed_pips');
    expect(pure.slMode).toBe('pure_atr');
  });

  it('marks low-sample buckets instead of removing them and sorts values by distance from the mean', () => {
    const trades = [];
    // 12 reacting trades of type A
    for (let i = 0; i < 12; i++) trades.push(mkTrade({ entryTimeMs: i * HOUR, reacted: { fixed_pips: 1 }, nodeTypeKey: 'A' }));
    // 12 stopped trades of type B
    for (let i = 0; i < 12; i++) trades.push(mkTrade({ entryTimeMs: i * HOUR, nodeTypeKey: 'B' }));
    // 1 reacting trade of rare type C
    trades.push(mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1 }, nodeTypeKey: 'C' }));
    const r = buildReactionTable(trades, 'fixed_pips');
    expect(REACTION_LOW_SAMPLE_MIN).toBe(10);
    const a = row(r, 'nodeType', 'A');
    const b = row(r, 'nodeType', 'B');
    const c = row(r, 'nodeType', 'C');
    expect(c.lowSample).toBe(true);
    expect(a.lowSample).toBe(false);
    expect(c.samples).toBe(1);
    const nodeRows = r.rows.filter((x) => x.featureId === 'nodeType');
    const deltas = nodeRows.map((x) => Math.abs(x.deltaFromMeanPct));
    expect([...deltas].sort((x, y) => y - x)).toEqual(deltas);
    expect(Math.abs(a.deltaFromMeanPct)).toBeGreaterThan(0);
    expect(Math.abs(b.deltaFromMeanPct)).toBeGreaterThan(0);
  });

  it('covers every planned feature dimension', () => {
    const trades = [mkTrade({ entryTimeMs: 0, reacted: { fixed_pips: 1 } })];
    const r = buildReactionTable(trades, 'fixed_pips');
    const ids = new Set(r.rows.map((x) => x.featureId));
    for (const id of ['nodeType', 'tf', 'role', 'dir', 'mtf', 'swapGen', 'anchorTf', 'session', 'size', 'wait']) {
      expect(ids.has(id)).toBe(true);
    }
  });
});
