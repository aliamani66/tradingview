import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem, FlagProTimeframe, SimulatedTradeSetup, StopLossMode } from '../types';
import { computeEntryMarketContext, resolveRoomRForSlMode } from '../engine/entryContextEngine';

const M1_MS = 60_000;
const HOUR_MS = 3_600_000;
const BASE_MS = Date.UTC(2025, 2, 10, 12, 0, 0);

function makeBox(opts: {
  id: string;
  tf: FlagProTimeframe;
  tfTag: string;
  isBullish: boolean;
  bottom: number;
  top: number;
  t1Ms: number;
  confirmationTimeMs?: number;
  isMitigated?: boolean;
  mitigationTimeMs?: number;
  nodeTypeKey?: string;
}): FlagBoxItem {
  const role = opts.isBullish ? '▲ Origin' : '▼ Flag';
  const nodeTypeKey = opts.nodeTypeKey ?? `${opts.tfTag} ${role}`;
  return {
    id: opts.id,
    boxName: nodeTypeKey,
    tf: opts.tf,
    tfTag: opts.tfTag,
    swingIdx: 0,
    t1Ms: opts.t1Ms,
    t2Ms: opts.t1Ms + 600_000,
    formationTimeMs: opts.t1Ms + 600_000,
    confirmationTimeMs: opts.confirmationTimeMs ?? opts.t1Ms + 600_000,
    topPivotTimeMs: opts.t1Ms,
    bottomPivotTimeMs: opts.t1Ms + 300_000,
    top: opts.top,
    bottom: opts.bottom,
    isMitigated: opts.isMitigated ?? false,
    mitigationTimeMs: opts.mitigationTimeMs,
    baseColor: '#000',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: opts.isBullish,
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: true,
    isRSBull: false,
    isOInner: opts.isBullish,
    isOInnerBull: opts.isBullish,
    originSourceTfTag: opts.tfTag,
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    rsTags: [],
    conciseRoleTag: opts.isBullish ? 'Origin' : 'Flag',
    fullChainRoleTag: role,
    displayLabel: nodeTypeKey,
    nodeTypeKey,
    drawColor: '#000',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
  };
}

function makeFlatM1Series(startMs: number, count: number, startPrice = 2000, stepPerBar = 0): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const p = startPrice + i * stepPerBar;
    out.push({
      timestamp: startMs + i * M1_MS,
      open: p,
      high: p + 0.5,
      low: p - 0.5,
      close: p + stepPerBar * 0.5,
      volume: 100,
    });
  }
  return out;
}

describe('C-02 entryContextEngine', () => {
  it('Scenario 1: measures room-to-opposing-wall and ignores boxes already broken before entryTimeMs', () => {
    const entryTimeMs = BASE_MS;
    const m1Candles = makeFlatM1Series(entryTimeMs - 16 * HOUR_MS, 16 * 60, 2000, 0);
    const targetBox = makeBox({
      id: 'target',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 1995,
      top: 2000,
      t1Ms: entryTimeMs - HOUR_MS,
    });
    const opposingH1 = makeBox({
      id: 'wall-h1',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      bottom: 2006,
      top: 2012,
      t1Ms: entryTimeMs - 6 * HOUR_MS,
      nodeTypeKey: 'H1 ▼ Mouth',
    });

    const ctx = computeEntryMarketContext({
      targetBox,
      isBuy: true,
      entryTimeMs,
      entryPrice: 2000,
      defaultRiskPrice: 10,
      pipSize: 0.1,
      aliveBoxesAtEntry: [targetBox, opposingH1],
      m1Candles,
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });

    expect(ctx.opposingWallTf).toBe('H1');
    expect(ctx.opposingWallRole).toBe('H1 ▼ Mouth');
    expect(ctx.wallDistPrice).toBeCloseTo(6, 6);
    expect(ctx.roomPips).toBeCloseTo(60, 1);
    expect(ctx.roomR).toBeCloseTo(0.6, 2);
    expect(ctx.roomBucket).toBe('blocked_lt_1r');

    // When the same wall broke 1 minute before entryTimeMs, it is no longer an obstacle
    const brokenWall: FlagBoxItem = {
      ...opposingH1,
      isMitigated: true,
      mitigationTimeMs: entryTimeMs - M1_MS,
    };
    const ctxOpen = computeEntryMarketContext({
      targetBox,
      isBuy: true,
      entryTimeMs,
      entryPrice: 2000,
      defaultRiskPrice: 10,
      pipSize: 0.1,
      aliveBoxesAtEntry: [targetBox, brokenWall],
      m1Candles,
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(ctxOpen.opposingWallTf).toBeNull();
    expect(ctxOpen.roomR).toBeNull();
    expect(ctxOpen.roomBucket).toBe('open_3r_plus');
  });

  it('Scenario 2: strictly enforces Zero Look-Ahead (future candles & future-confirmed boxes produce byte-identical output)', () => {
    const entryTimeMs = BASE_MS;
    const baseM1 = makeFlatM1Series(entryTimeMs - 16 * HOUR_MS, 16 * 60, 2000, 0.01);
    const futureM1: Candle[] = [
      ...baseM1,
      // Candle opening exactly at entryTimeMs (NOT closed yet!)
      { timestamp: entryTimeMs, open: 2010, high: 2500, low: 1500, close: 2400, volume: 99999 },
      // Future spike 1m later
      { timestamp: entryTimeMs + M1_MS, open: 2400, high: 3000, low: 1400, close: 2900, volume: 99999 },
    ];
    const targetBox = makeBox({
      id: 'target',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 2004,
      top: 2009.6,
      t1Ms: entryTimeMs - HOUR_MS,
    });
    const futureBox = makeBox({
      id: 'future-wall',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      bottom: 2012,
      top: 2018,
      t1Ms: entryTimeMs - 30 * M1_MS,
      confirmationTimeMs: entryTimeMs + 5 * M1_MS,
    });

    const cleanCtx = computeEntryMarketContext({
      targetBox,
      isBuy: true,
      entryTimeMs,
      entryPrice: 2009.6,
      defaultRiskPrice: 5,
      pipSize: 0.1,
      aliveBoxesAtEntry: [targetBox],
      m1Candles: baseM1,
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });
    const pollutedCtx = computeEntryMarketContext({
      targetBox,
      isBuy: true,
      entryTimeMs,
      entryPrice: 2009.6,
      defaultRiskPrice: 5,
      pipSize: 0.1,
      aliveBoxesAtEntry: [targetBox, futureBox],
      m1Candles: futureM1,
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });

    expect(pollutedCtx).toEqual(cleanCtx);
  });

  it('Scenario 3: detects launchedFromHtf when price bounced off a same-direction HTF box in the prior 48h', () => {
    const entryTimeMs = BASE_MS;
    const startMs = entryTimeMs - 16 * HOUR_MS;
    // 12h steady decline from 2050 -> 1980 touching H1 box [1978, 1985], then 4h bounce up to 2005
    const m1Candles: Candle[] = [];
    for (let i = 0; i < 16 * 60; i++) {
      const p = i < 12 * 60 ? 2050 - (i / (12 * 60)) * 70 : 1980 + ((i - 12 * 60) / (4 * 60)) * 25;
      m1Candles.push({
        timestamp: startMs + i * M1_MS,
        open: p,
        high: p + 0.6,
        low: p - 0.6,
        close: p,
        volume: 100,
      });
    }

    const h1Origin = makeBox({
      id: 'h1-origin',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      bottom: 1978,
      top: 1985,
      t1Ms: entryTimeMs - 20 * HOUR_MS,
      nodeTypeKey: 'H1 ▲ Origin(D1)',
    });
    const m5Target = makeBox({
      id: 'm5-flag',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 1998,
      top: 2003,
      t1Ms: entryTimeMs - 2 * HOUR_MS,
    });

    const ctx = computeEntryMarketContext({
      targetBox: m5Target,
      isBuy: true,
      entryTimeMs,
      entryPrice: 2003,
      defaultRiskPrice: 5,
      pipSize: 0.1,
      aliveBoxesAtEntry: [h1Origin, m5Target],
      m1Candles,
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });

    expect(ctx.launchedFromHtfTf).toBe('H1');
    expect(ctx.launchedFromHtfRole).toBe('H1 ▲ Origin(D1)');
    expect(ctx.h1Trend).toBe('down');

    // resolveRoomRForSlMode rescales wallDistPrice against each SL mode's riskPrice
    const setupStub = {
      risk: 5,
      entryContext: { ...ctx, wallDistPrice: 12 },
      slModes: {
        fixed_pips: { riskPrice: 4 },
        atr_buffer: { riskPrice: 6 },
        pure_atr: { riskPrice: 10 },
        box_percent: { riskPrice: 3 },
      },
    } as unknown as SimulatedTradeSetup;
    expect(resolveRoomRForSlMode(setupStub, 'fixed_pips' as StopLossMode)).toEqual({
      roomR: 3,
      roomBucket: 'open_3r_plus',
    });
    expect(resolveRoomRForSlMode(setupStub, 'pure_atr' as StopLossMode)).toEqual({
      roomR: 1.2,
      roomBucket: 'tight_1_to_2r',
    });
  });
});
