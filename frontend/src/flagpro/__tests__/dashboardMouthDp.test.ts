import { describe, expect, it } from 'vitest';
import { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { buildMouthDpTable, MouthDpGroup } from '../dashboard/mouthDpTable';
import type { NodeIdentity, NodeRoleKind } from '../engine/nodeIdentity';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
} from '../types';

function makeDummySlModes(): Record<StopLossMode, SingleSlModeOutcome> {
  const base: SingleSlModeOutcome = {
    mode: 'atr_buffer',
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 1_700_000_600_000,
    exitPrice: 2010,
    standardR: 2,
    scaleOutHitTP: 2,
    scaleOutAvgR: 1.25,
    outcomeLabel: 'Win_1:2',
  };
  return {
    fixed_pips: { ...base, mode: 'fixed_pips' },
    atr_buffer: base,
    pure_atr: { ...base, mode: 'pure_atr' },
    box_percent: { ...base, mode: 'box_percent' },
  };
}

interface MouthDpFixtureOpts {
  id: string;
  isBuy?: boolean;
  effectiveR?: number;
  netMoney?: number;
  isOpen?: boolean;
  hasIdentity?: boolean;
  roles?: NodeRoleKind[];
  dpRefTfTag?: string;
  mouthParentTfTag?: string;
  mouthBreakDir?: 'up' | 'down' | null;
  dpBreakDir?: 'up' | 'down' | null;
}

function makeTrade(opts: MouthDpFixtureOpts): EvaluatedMoneyTrade {
  const isBuy = opts.isBuy ?? true;
  const effectiveR = opts.effectiveR ?? 1;
  const netMoney = opts.netMoney ?? effectiveR * 2;
  const isOpen = opts.isOpen ?? false;

  const identity: NodeIdentity | undefined =
    opts.hasIdentity === false
      ? undefined
      : {
          tf: '5m',
          tfTag: 'M5',
          roles: opts.roles ?? [],
          lsRefTfTag: '',
          originRefTfTag: '',
          dpRefTfTag: opts.dpRefTfTag ?? '',
          mouthParentTfTag: opts.mouthParentTfTag ?? '',
          swapSourceRole: '',
          swapGeneration: 0,
          isBullish: isBuy,
        };

  const setup: SimulatedTradeSetup & {
    isOpen?: boolean;
    mouthBreakDir?: 'up' | 'down' | null;
    dpBreakDir?: 'up' | 'down' | null;
    mouthParentTfTag?: string;
  } = {
    id: opts.id,
    boxId: `box_${opts.id}`,
    boxName: `Box ${opts.id}`,
    roleTag: 'Flag-BU',
    conciseRole: 'Flag-BU',
    originSourceTfTag: '',
    tf: '5m',
    tfTag: 'M5',
    isBuy,
    boxStartTimeMs: 1_700_000_000_000,
    confirmTimeMs: 1_700_000_300_000,
    entryTimeMs: 1_700_000_600_000,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: isBuy ? 1995 : 2005,
    risk: 5,
    riskPips: 5,
    spreadPips: 1,
    tp1: isBuy ? 2005 : 1995,
    tp2: isBuy ? 2010 : 1990,
    tp3: isBuy ? 2015 : 1985,
    tp4: isBuy ? 2020 : 1980,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: effectiveR > 0 ? 2 : 0,
    isClosed: !isOpen,
    exitTimeMs: isOpen ? 0 : 1_700_000_900_000,
    realizedR: effectiveR,
    scaleOutAvgR: effectiveR,
    smartScore: 70,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    identity,
    slModes: makeDummySlModes(),
    color: '#38bdf8',
    isOpen,
    mouthBreakDir: opts.mouthBreakDir ?? null,
    dpBreakDir: opts.dpBreakDir ?? null,
    mouthParentTfTag: opts.mouthParentTfTag,
  };

  return {
    setup,
    effectiveR,
    riskPips: 5,
    riskMoney: 2,
    grossMoney: netMoney + 0.24,
    commissionMoney: 0.24,
    netMoney,
    isWin: effectiveR > 0 || netMoney > 0,
    hitTP: effectiveR > 0 ? 2 : 0,
    outcomeLabel: isOpen ? 'Open_Trade' : effectiveR > 0 ? 'Win_1:2' : 'Loss_SL',
  };
}

describe('dashboardMouthDp — buildMouthDpTable', () => {
  it('splits mouth trades by parent timeframe and adds a total row', () => {
    const trades = [
      makeTrade({
        id: '1',
        roles: ['Mouth'],
        mouthParentTfTag: 'H4',
        mouthBreakDir: 'up',
        isBuy: true,
        effectiveR: 2,
        netMoney: 6,
      }),
      makeTrade({
        id: '2',
        roles: ['Mouth'],
        mouthParentTfTag: 'H1',
        mouthBreakDir: 'up',
        isBuy: true,
        effectiveR: -1,
        netMoney: -2,
      }),
      makeTrade({
        id: '3',
        roles: ['Mouth'],
        mouthParentTfTag: 'H1',
        mouthBreakDir: 'down',
        isBuy: false,
        effectiveR: 1,
        netMoney: 4,
      }),
      makeTrade({
        id: '4',
        roles: ['Mouth'],
        mouthParentTfTag: 'H4',
        mouthBreakDir: 'up',
        isBuy: true,
        effectiveR: 3,
        netMoney: 10,
        isOpen: true,
      }),
    ];

    const rows = buildMouthDpTable(trades);
    const mouthRows = rows.filter((r) => r.group === 'mouth');

    expect(mouthRows.map((r) => r.parentTfTag)).toEqual(['', 'H4', 'H1']);
    const totalRow = mouthRows.find((r) => r.parentTfTag === '')!;
    const h4Row = mouthRows.find((r) => r.parentTfTag === 'H4')!;
    const h1Row = mouthRows.find((r) => r.parentTfTag === 'H1')!;

    expect(totalRow).toEqual({
      group: 'mouth',
      parentTfTag: '',
      total: 3,
      open: 1,
      winRate: 66.7,
      profitFactor: 5,
      netMoney: 8,
    });
    expect(h4Row).toEqual({
      group: 'mouth',
      parentTfTag: 'H4',
      total: 1,
      open: 1,
      winRate: 100,
      profitFactor: 99.9,
      netMoney: 6,
    });
    expect(h1Row).toEqual({
      group: 'mouth',
      parentTfTag: 'H1',
      total: 2,
      open: 0,
      winRate: 50,
      profitFactor: 2,
      netMoney: 2,
    });
  });

  it('with-break and against-break partition the mouth trades', () => {
    const trades = [
      makeTrade({ id: '1', roles: ['Mouth'], mouthParentTfTag: 'H4', mouthBreakDir: 'up', isBuy: true, effectiveR: 2, netMoney: 4 }),
      makeTrade({ id: '2', roles: ['Mouth'], mouthParentTfTag: 'H4', mouthBreakDir: 'up', isBuy: false, effectiveR: -1, netMoney: -2 }),
      makeTrade({ id: '3', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: 'down', isBuy: false, effectiveR: 1, netMoney: 3 }),
      makeTrade({ id: '4', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: 'down', isBuy: true, effectiveR: -1, netMoney: -2 }),
      makeTrade({ id: '5', roles: ['Mouth'], mouthParentTfTag: 'M15', mouthBreakDir: null, isBuy: false, effectiveR: 1, netMoney: 2 }),
      makeTrade({ id: '6', roles: ['Mouth'], mouthParentTfTag: 'H4', mouthBreakDir: 'up', isBuy: false, isOpen: true }),
    ];

    const rows = buildMouthDpTable(trades);
    const mouthAll = rows.find((r) => r.group === 'mouth' && r.parentTfTag === '')!;
    const withAll = rows.find((r) => r.group === 'mouth_with_break' && r.parentTfTag === '')!;
    const againstAll = rows.find((r) => r.group === 'mouth_against_break' && r.parentTfTag === '')!;

    // Trade 5 has an unknown break direction (D-03): it is in the total row only.
    expect(withAll.total + againstAll.total).toBe(mouthAll.total - 1);
    expect(withAll.open + againstAll.open).toBe(mouthAll.open);
    expect(Number((withAll.netMoney + againstAll.netMoney).toFixed(2))).toBe(
      Number((mouthAll.netMoney - 2).toFixed(2))
    );
  });

  it('a buy on an up-break mouth is with the break', () => {
    const trades = [
      makeTrade({ id: 'buy_up', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: 'up', isBuy: true, effectiveR: 2, netMoney: 4 }),
      makeTrade({ id: 'sell_up', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: 'up', isBuy: false, effectiveR: -1, netMoney: -2 }),
    ];

    const rows = buildMouthDpTable(trades);
    const withTotal = rows.find((r) => r.group === 'mouth_with_break' && r.parentTfTag === '')!;
    const againstTotal = rows.find((r) => r.group === 'mouth_against_break' && r.parentTfTag === '')!;

    expect(withTotal.total).toBe(1);
    expect(withTotal.winRate).toBe(100);
    expect(againstTotal.total).toBe(1);
    expect(againstTotal.winRate).toBe(0);
  });

  it('dp vs not_dp partition all trades', () => {
    const trades = [
      makeTrade({ id: '1', roles: ['DP'], dpRefTfTag: 'H4', effectiveR: 2, netMoney: 5 }),
      makeTrade({ id: '2', roles: ['DP', 'Mouth'], dpRefTfTag: 'H1', mouthParentTfTag: 'H1', mouthBreakDir: 'up', isBuy: true, effectiveR: 1, netMoney: 2 }),
      makeTrade({ id: '3', roles: ['Origin'], effectiveR: -1, netMoney: -2 }),
      makeTrade({ id: '4', roles: ['DP'], dpRefTfTag: 'H4', isOpen: true }),
      makeTrade({ id: '5', roles: ['LS'], isOpen: true }),
    ];

    const rows = buildMouthDpTable(trades);
    const dpTotal = rows.find((r) => r.group === 'dp' && r.parentTfTag === '')!;
    const notDpTotal = rows.find((r) => r.group === 'not_dp' && r.parentTfTag === '')!;
    const dpSubRows = rows.filter((r) => r.group === 'dp' && r.parentTfTag !== '');

    expect(dpTotal.total).toBe(2);
    expect(dpTotal.open).toBe(1);
    expect(notDpTotal.total).toBe(1);
    expect(notDpTotal.open).toBe(1);
    expect(dpTotal.total + notDpTotal.total).toBe(3);
    expect(dpTotal.open + notDpTotal.open).toBe(2);
    expect(dpSubRows.map((r) => r.parentTfTag)).toEqual(['H4', 'H1']);
  });

  it('trades without identity are not_mouth and not_dp', () => {
    const trades = [
      makeTrade({ id: 'legacy_1', hasIdentity: false, effectiveR: 1.5, netMoney: 3 }),
      makeTrade({ id: 'legacy_2', hasIdentity: false, effectiveR: -1, netMoney: -2 }),
    ];

    const rows = buildMouthDpTable(trades);
    const mouth = rows.find((r) => r.group === 'mouth' && r.parentTfTag === '')!;
    const notMouth = rows.find((r) => r.group === 'not_mouth' && r.parentTfTag === '')!;
    const dp = rows.find((r) => r.group === 'dp' && r.parentTfTag === '')!;
    const notDp = rows.find((r) => r.group === 'not_dp' && r.parentTfTag === '')!;

    expect(mouth.total).toBe(0);
    expect(mouth.winRate).toBeNull();
    expect(notMouth.total).toBe(2);
    expect(notMouth.winRate).toBe(50);

    expect(dp.total).toBe(0);
    expect(dp.winRate).toBeNull();
    expect(notDp.total).toBe(2);
    expect(notDp.winRate).toBe(50);
  });

  it('empty input gives the six groups with zero totals and null ratios', () => {
    const rows = buildMouthDpTable([]);
    const expectedGroups: MouthDpGroup[] = [
      'mouth',
      'not_mouth',
      'mouth_with_break',
      'mouth_against_break',
      'dp',
      'not_dp',
    ];

    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.group)).toEqual(expectedGroups);
    for (const r of rows) {
      expect(r.parentTfTag).toBe('');
      expect(r.total).toBe(0);
      expect(r.open).toBe(0);
      expect(r.winRate).toBeNull();
      expect(r.profitFactor).toBeNull();
      expect(r.netMoney).toBe(0);
    }
  });
});

describe('D-03 — mouth with unknown break direction', () => {
  it('counts BUY and SELL with null break direction only in the total mouth row', () => {
    const trades = [
      makeTrade({ id: 'b', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: null, isBuy: true }),
      makeTrade({ id: 's', roles: ['Mouth'], mouthParentTfTag: 'H1', mouthBreakDir: null, isBuy: false }),
    ];
    const rows = buildMouthDpTable(trades);
    const total = (g: MouthDpGroup) => rows.find((r) => r.group === g && r.parentTfTag === '')!.total;
    expect(total('mouth')).toBe(2);
    expect(total('mouth_with_break')).toBe(0);
    expect(total('mouth_against_break')).toBe(0);
  });
});
