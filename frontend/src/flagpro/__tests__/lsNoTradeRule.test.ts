import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProSettings,
  SimulatedTradeSetup,
} from '../types';
import {
  buildNodeIdentity,
  formatNodeName,
  isLsOnlyNonTradableBox,
  isLsOnlyRoles,
} from '../engine/nodeIdentity';
import { simulateFlagProTrades } from '../engine/tradeSimulator';
import { simulateTimelineTrades } from '../backtest/tradePass';
import type { NodeTimeline } from '../backtest/nodeTimeline';
import type { BacktestRunSpec } from '../backtest/runSettings';
import { buildReactionTable } from '../dashboard/reactionTable';

function makeSettings(): FlagProSettings {
  return {
    ...DEFAULT_FLAGPRO_SETTINGS,
    enableTradeSimulation: true,
    enableLS: true,
    enableRS: true,
    enableOInner: true,
    enableSwap: true,
    enableDP: true,
    entryTimeframe: '1m',
    timeframes: {
      ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
      '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: true },
      '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true },
    },
  };
}

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b1',
    boxName: partial.boxName ?? 'b1',
    tf: partial.tf ?? '1m',
    tfTag: partial.tfTag ?? 'M1',
    swingIdx: 0,
    t1Ms: 60_000 * 5,
    shapeStartMs: 60_000 * 5,
    t2Ms: 60_000 * 8,
    formationTimeMs: 60_000 * 8,
    confirmationTimeMs: 60_000 * 10,
    topPivotTimeMs: 60_000 * 5,
    bottomPivotTimeMs: 60_000 * 8,
    top: 2010,
    bottom: 2008,
    isMitigated: false,
    mitigationTimeMs: 0,
    baseColor: '#ef4444',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: false,
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: false,
    isRSBull: false,
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    swapBreakTimeMs: 0,
    rsTags: [],
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    nodeTypeKey: '',
    drawColor: '#ef4444',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

function makeM1SeriesForBearRetest(): Candle[] {
  // 40 1m bars starting at 60_000 * 1:
  // Box [2008, 2010] confirmed at bar 10 (600_000).
  // Price departs below 2008 - 0.30 (2007.7) on bars 11..15, returns to 2008 on bar 18, then drops to 1990 on bars 19..30.
  const candles: Candle[] = [];
  for (let i = 1; i <= 40; i++) {
    const ts = i * 60_000;
    let open = 2009;
    let high = 2010;
    let low = 2008;
    let close = 2008.5;
    if (i >= 11 && i <= 16) {
      open = 2007.5;
      high = 2007.6;
      low = 2005.0;
      close = 2005.5;
    } else if (i === 17) {
      open = 2005.5;
      high = 2007.2;
      low = 2005.2;
      close = 2007.0;
    } else if (i === 18) {
      // Touch entry edge (2008) for SELL without hitting SL above 2010
      open = 2007.0;
      high = 2008.2;
      low = 2006.8;
      close = 2007.5;
    } else if (i >= 19) {
      open = 2007.0 - (i - 19) * 1.5;
      high = open + 0.3;
      low = open - 2.0;
      close = open - 1.5;
    }
    candles.push({ timestamp: ts, open, high, low, close, volume: 100 });
  }
  return candles;
}

describe('P2-05: LS-only nodes never trigger trades or reaction expectations', () => {
  it('keeps M1 ▼ LS label visible on chart but skips trading it while still trading M5 ▼ LS(M15)/RS', () => {
    const settings = makeSettings();
    const m1 = makeM1SeriesForBearRetest();

    const lsOnlyBox = makeBox({
      id: 'ls_only',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      isPreIP: true,
      isLSBull: false,
      lsSourceTfTag: '',
      rsTags: ['LS'],
    });
    const lsId = buildNodeIdentity(lsOnlyBox, settings);
    lsOnlyBox.identity = lsId;
    lsOnlyBox.displayLabel = formatNodeName(lsId);
    lsOnlyBox.nodeTypeKey = lsOnlyBox.displayLabel;

    const lsRsBox = makeBox({
      id: 'ls_rs_combo',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isPreIP: true,
      isLSBull: false,
      lsSourceTfTag: 'M15',
      isBOFlag: true,
      isRSBull: false,
      rsTags: ['LS', 'RS'],
    });
    const lsRsId = buildNodeIdentity(lsRsBox, settings);
    lsRsBox.identity = lsRsId;
    lsRsBox.displayLabel = formatNodeName(lsRsId);
    lsRsBox.nodeTypeKey = lsRsBox.displayLabel;

    expect(lsOnlyBox.displayLabel).toBe('M1 ▼ LS');
    expect(isLsOnlyRoles(lsId.roles)).toBe(true);
    expect(isLsOnlyNonTradableBox(lsOnlyBox, settings)).toBe(true);
    expect(isLsOnlyRoles(lsRsId.roles)).toBe(false);
    expect(isLsOnlyNonTradableBox(lsRsBox, settings)).toBe(false);

    const sim = simulateFlagProTrades({
      boxes: [lsOnlyBox, lsRsBox],
      indepPivots: [],
      chartCandles: m1,
      mtfCandles: { '1m': m1, '5m': m1 },
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
    });

    expect(sim.allEvaluatedTrades.some((t) => t.boxId === 'ls_only')).toBe(false);
    expect(sim.allEvaluatedTrades.some((t) => t.boxId === 'ls_rs_combo')).toBe(true);
  });

  it('skips LS-only intervals in backtest simulateTimelineTrades while trading LS/RS', () => {
    const settings = makeSettings();
    const m1 = makeM1SeriesForBearRetest();

    const lsOnlyBox = makeBox({
      id: 'bt_ls_only',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      isPreIP: true,
      isLSBull: false,
    });
    const lsId = buildNodeIdentity(lsOnlyBox, settings);
    lsOnlyBox.identity = lsId;

    const lsRsBox = makeBox({
      id: 'bt_ls_rs',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isPreIP: true,
      isLSBull: false,
      lsSourceTfTag: 'M15',
      isBOFlag: true,
      isRSBull: false,
    });
    const lsRsId = buildNodeIdentity(lsRsBox, settings);
    lsRsBox.identity = lsRsId;

    const lsName = formatNodeName(lsId);
    const lsRsName = formatNodeName(lsRsId);
    const timelines: NodeTimeline[] = [
      {
        key: 'k_ls_only',
        tf: '1m',
        intervals: [
          {
            fromMs: 60_000 * 10,
            toMs: null,
            signature: `${lsName}|S`,
            identity: lsId,
            nodeTypeKey: lsName,
            nodeName: lsName,
            isBuy: false,
            box: lsOnlyBox,
            originAnchorPrice: 0,
            dpBreakDir: null,
            mouthBreakDir: null,
            mouthParentTfTag: '',
          },
        ],
      },
      {
        key: 'k_ls_rs',
        tf: '5m',
        intervals: [
          {
            fromMs: 60_000 * 10,
            toMs: null,
            signature: `${lsRsName}|S`,
            identity: lsRsId,
            nodeTypeKey: lsRsName,
            nodeName: lsRsName,
            isBuy: false,
            box: lsRsBox,
            originAnchorPrice: 0,
            dpBreakDir: null,
            mouthBreakDir: null,
            mouthParentTfTag: '',
          },
        ],
      },
    ];

    const spec: BacktestRunSpec = {
      id: 'test_ls_no_trade',
      symbol: 'XAUUSD',
      fromMs: 60_000 * 1,
      toMs: 60_000 * 41,
      warmupMs: 0,
      runoffMs: 0,
      stepSec: 60,
      htfAlignment: 'ny_close',
      pointSize: 0.01,
      digits: 2,
      spreadPips: 0,
      settings,
    };

    const btTrades = simulateTimelineTrades({ timelines, m1, spec });
    expect(btTrades.some((t) => t.nodeKey === 'k_ls_only')).toBe(false);
    expect(btTrades.some((t) => t.nodeKey === 'k_ls_rs')).toBe(true);
  });

  it('excludes LS-only trades from buildReactionTable while keeping combined LS/RS trades', () => {
    const settings = makeSettings();
    const lsId = buildNodeIdentity(
      makeBox({ id: 'r1', isPreIP: true, isLSBull: false }),
      settings
    );
    const lsRsId = buildNodeIdentity(
      makeBox({ id: 'r2', isPreIP: true, isLSBull: false, isBOFlag: true, isRSBull: false }),
      settings
    );

    const mkTrade = (id: string, identity: ReturnType<typeof buildNodeIdentity>): SimulatedTradeSetup =>
      ({
        id,
        boxId: id,
        boxName: id,
        roleTag: 'LS',
        conciseRole: 'LS',
        originSourceTfTag: '',
        tf: '1m',
        tfTag: 'M1',
        isBuy: false,
        boxStartTimeMs: 1000,
        confirmTimeMs: 2000,
        entryTimeMs: 3000,
        waitBarsToEntry: 2,
        entryPrice: 2008,
        slPrice: 2012,
        risk: 4,
        riskPips: 40,
        spreadPips: 0,
        tp1: 2004,
        tp2: 2000,
        tp3: 1996,
        tp4: 1992,
        tp1TimeMs: 4000,
        tp2TimeMs: 0,
        tp3TimeMs: 0,
        tp4TimeMs: 0,
        hitTP: 1,
        isClosed: true,
        exitTimeMs: 5000,
        exitPrice: 2004,
        rResult: 1,
        outcome: 'WIN',
        nodeTypeKey: formatNodeName(identity),
        identity,
        slModes: {
          fixed_pips: {
            mode: 'fixed_pips',
            slPrice: 2012,
            riskPrice: 4,
            riskPips: 40,
            hitTP: 1,
            isClosed: true,
            exitTimeMs: 5000,
            exitPrice: 2004,
            standardR: 1,
            scaleOutHitTP: 1,
            scaleOutAvgR: 0.25,
            outcomeLabel: 'Win_1:1',
          },
        },
      }) as unknown as SimulatedTradeSetup;

    const table = buildReactionTable([mkTrade('t1', lsId), mkTrade('t2', lsRsId)], 'fixed_pips');
    expect(table.totalSamples).toBe(1);
  });
});
