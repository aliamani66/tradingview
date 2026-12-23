import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  ZigZagPivot,
} from '../types';
import { detectRtpLinksAndTagBoxes, formatRtpCanvasLabel } from '../engine/rtpEngine';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b1',
    boxName: partial.boxName ?? 'b1',
    tf: partial.tf ?? '1h',
    tfTag: partial.tfTag ?? 'H1',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? 10_000_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 10_000_000,
    t2Ms: partial.t2Ms ?? 13_600_000,
    formationTimeMs: partial.formationTimeMs ?? 13_600_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 17_200_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? 13_600_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? 10_000_000,
    top: partial.top ?? 2015,
    bottom: partial.bottom ?? 2013,
    isMitigated: false,
    mitigationTimeMs: 0,
    baseColor: '#22c55e',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? true,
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
    drawColor: '#22c55e',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

function makeWaveCandles(params: {
  anchorTs: number;
  anchorPrice: number;
  peakTs: number;
  peakPrice: number;
  returnTs: number;
  returnPrice: number;
  breakAnchorMidway?: boolean;
}): Candle[] {
  const { anchorTs, anchorPrice, peakTs, peakPrice, returnTs, returnPrice, breakAnchorMidway } = params;
  const midTs = Math.floor((peakTs + returnTs) / 2);
  return [
    { timestamp: anchorTs, open: anchorPrice + 2, high: anchorPrice + 5, low: anchorPrice, close: anchorPrice + 4, volume: 10 },
    { timestamp: peakTs, open: peakPrice - 5, high: peakPrice, low: anchorPrice + 10, close: peakPrice - 2, volume: 10 },
    {
      timestamp: midTs,
      open: returnPrice + 20,
      high: returnPrice + 25,
      low: breakAnchorMidway ? anchorPrice - 1 : returnPrice + 5,
      close: returnPrice + 10,
      volume: 10,
    },
    { timestamp: returnTs, open: returnPrice + 3, high: returnPrice + 6, low: returnPrice, close: returnPrice + 5, volume: 10 },
    { timestamp: returnTs + 3_600_000, open: returnPrice + 5, high: returnPrice + 25, low: returnPrice + 4, close: returnPrice + 22, volume: 10 },
  ];
}

describe('P2-10: RTP (Return to Pivot) engine', () => {
  it('registers RTP when return retrace is ~87% without breaking the anchor pivot', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    // Anchor P = 2000, Peak = 2100 (leg = 100), Return R = 2013 => retrace = (2100 - 2013) / 100 = 87%
    const candles = makeWaveCandles({
      anchorTs: 1_000_000,
      anchorPrice: 2000,
      peakTs: 5_000_000,
      peakPrice: 2100,
      returnTs: 10_000_000,
      returnPrice: 2013,
    });
    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: 1_000_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 1, timestampMs: 5_000_000, price: 2100, isHigh: true, label: 'HH', confirmed: true },
    ];
    const box = makeBox({
      id: 'h1_rtp',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      bottom: 2013,
      top: 2018,
      bottomPivotTimeMs: 10_000_000,
      confirmationTimeMs: 13_600_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [box],
      pivotsByTf: { '1h': pivots },
      mtfCandles: { '1h': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: 20_000_000,
    });

    expect(lines).toHaveLength(1);
    expect(box.rtpLink).toBeDefined();
    expect(box.rtpLink!.retracePct).toBeCloseTo(87, 0);
    expect(formatNodeName(buildNodeIdentity(box, settings))).toBe('H1 ▲ RTP');
  });

  it('rejects return retrace of 70% (below 80% threshold)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    // Anchor 2000, Peak 2100, Return 2030 => retrace = 70%
    const candles = makeWaveCandles({
      anchorTs: 1_000_000,
      anchorPrice: 2000,
      peakTs: 5_000_000,
      peakPrice: 2100,
      returnTs: 10_000_000,
      returnPrice: 2030,
    });
    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: 1_000_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
    ];
    const box = makeBox({
      id: 'h1_no_rtp',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      bottom: 2030,
      top: 2035,
      bottomPivotTimeMs: 10_000_000,
      confirmationTimeMs: 13_600_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [box],
      pivotsByTf: { '1h': pivots },
      mtfCandles: { '1h': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: 20_000_000,
    });

    expect(lines).toHaveLength(0);
    expect(box.rtpLink).toBeUndefined();
  });

  it('rejects RTP when an intervening wick broke below the anchor pivot', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const candles = makeWaveCandles({
      anchorTs: 1_000_000,
      anchorPrice: 2000,
      peakTs: 5_000_000,
      peakPrice: 2100,
      returnTs: 10_000_000,
      returnPrice: 2013,
      breakAnchorMidway: true,
    });
    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: 1_000_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
    ];
    const box = makeBox({
      id: 'h1_broken_anchor',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      bottom: 2013,
      top: 2018,
      bottomPivotTimeMs: 10_000_000,
      confirmationTimeMs: 13_600_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [box],
      pivotsByTf: { '1h': pivots },
      mtfCandles: { '1h': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: 20_000_000,
    });

    expect(lines).toHaveLength(0);
    expect(box.rtpLink).toBeUndefined();
  });

  it('rejects cross-TF RTP when H4 box has no H4 pivots even if H1 pivot matches (N-87)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const candles = makeWaveCandles({
      anchorTs: 1_000_000,
      anchorPrice: 2000,
      peakTs: 5_000_000,
      peakPrice: 2100,
      returnTs: 10_000_000,
      returnPrice: 2012,
    });
    const h1Pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: 1_000_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
    ];
    const h4Box = makeBox({
      id: 'h4_on_h1_rtp',
      tf: '4h',
      tfTag: 'H4',
      isBullish: true,
      bottom: 2012,
      top: 2025,
      bottomPivotTimeMs: 10_000_000,
      confirmationTimeMs: 14_400_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [h4Box],
      pivotsByTf: { '4h': [], '1h': h1Pivots },
      mtfCandles: { '1h': candles, '4h': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: 20_000_000,
    });

    expect(lines).toHaveLength(0);
    expect(h4Box.rtpLink).toBeUndefined();
  });

  it('rejects skipping over an intervening peak (bearish non-consecutive highs, N-87)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const t0 = 1_000_000;
    const candles: Candle[] = [
      { timestamp: t0 + 0, open: 2095, high: 2100, low: 2090, close: 2092, volume: 10 }, // P1=2100
      { timestamp: t0 + 300_000, open: 2010, high: 2020, low: 2000, close: 2015, volume: 10 }, // L1=2000
      { timestamp: t0 + 600_000, open: 2030, high: 2040, low: 2025, close: 2032, volume: 10 }, // P2=2040 (intervening!)
      { timestamp: t0 + 900_000, open: 2020, high: 2025, low: 2010, close: 2018, volume: 10 }, // L2=2010
      { timestamp: t0 + 1_200_000, open: 2080, high: 2090, low: 2075, close: 2082, volume: 10 }, // P3=2090 (> P2!)
    ];
    const m5Pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: t0 + 0, price: 2100, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 1, timestampMs: t0 + 300_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 2, timestampMs: t0 + 600_000, price: 2040, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 3, timestampMs: t0 + 900_000, price: 2010, isHigh: false, label: 'HL', confirmed: true },
    ];
    const box = makeBox({
      id: 'm5_skip_high',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2090,
      bottom: 2080,
      topPivotTimeMs: t0 + 1_200_000,
      confirmationTimeMs: t0 + 1_500_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [box],
      pivotsByTf: { '5m': m5Pivots },
      mtfCandles: { '5m': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: t0 + 2_000_000,
    });

    expect(lines).toHaveLength(0);
    expect(box.rtpLink).toBeUndefined();
  });

  it('rejects skipping over an intervening trough (bullish non-consecutive lows, N-87)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const t0 = 1_000_000;
    const candles: Candle[] = [
      { timestamp: t0 + 0, open: 2005, high: 2010, low: 2000, close: 2008, volume: 10 }, // L1=2000
      { timestamp: t0 + 300_000, open: 2090, high: 2100, low: 2080, close: 2092, volume: 10 }, // H1=2100
      { timestamp: t0 + 600_000, open: 2058, high: 2065, low: 2050, close: 2060, volume: 10 }, // L2=2050 (intervening!)
      { timestamp: t0 + 900_000, open: 2080, high: 2090, low: 2075, close: 2082, volume: 10 }, // H2=2090
      { timestamp: t0 + 1_200_000, open: 2018, high: 2022, low: 2010, close: 2020, volume: 10 }, // L3=2010 (< L2!)
    ];
    const m5Pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: t0 + 0, price: 2000, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 1, timestampMs: t0 + 300_000, price: 2100, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 2, timestampMs: t0 + 600_000, price: 2050, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 3, timestampMs: t0 + 900_000, price: 2090, isHigh: true, label: 'LH', confirmed: true },
    ];
    const box = makeBox({
      id: 'm5_skip_low',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 2010,
      top: 2020,
      bottomPivotTimeMs: t0 + 1_200_000,
      confirmationTimeMs: t0 + 1_500_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [box],
      pivotsByTf: { '5m': m5Pivots },
      mtfCandles: { '5m': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: t0 + 2_000_000,
    });

    expect(lines).toHaveLength(0);
    expect(box.rtpLink).toBeUndefined();
  });

  it('accepts consecutive M5 peaks (88%) and consecutive M5 troughs (88%) (N-87)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const t0 = 1_000_000;
    const bearCandles: Candle[] = [
      { timestamp: t0 + 0, open: 2095, high: 2100, low: 2090, close: 2092, volume: 10 },
      { timestamp: t0 + 300_000, open: 2010, high: 2020, low: 2000, close: 2015, volume: 10 },
      { timestamp: t0 + 600_000, open: 2080, high: 2088, low: 2075, close: 2082, volume: 10 },
    ];
    const bearPivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: t0 + 0, price: 2100, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 1, timestampMs: t0 + 300_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
    ];
    const bearBox = makeBox({
      id: 'm5_consec_high',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2088,
      bottom: 2080,
      topPivotTimeMs: t0 + 600_000,
      confirmationTimeMs: t0 + 900_000,
    });

    const bearLines = detectRtpLinksAndTagBoxes({
      boxes: [bearBox],
      pivotsByTf: { '5m': bearPivots },
      mtfCandles: { '5m': bearCandles },
      chartCandles: bearCandles,
      settings,
      latestTimeMs: t0 + 1_500_000,
    });
    expect(bearLines).toHaveLength(1);
    expect(bearBox.rtpLink?.retracePct).toBeCloseTo(88, 0);
    expect(formatNodeName(buildNodeIdentity(bearBox, settings))).toBe('M5 ▼ RTP');

    const bullCandles: Candle[] = [
      { timestamp: t0 + 0, open: 2005, high: 2010, low: 2000, close: 2008, volume: 10 },
      { timestamp: t0 + 300_000, open: 2090, high: 2100, low: 2080, close: 2092, volume: 10 },
      { timestamp: t0 + 600_000, open: 2018, high: 2022, low: 2012, close: 2020, volume: 10 },
    ];
    const bullPivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: t0 + 0, price: 2000, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 1, timestampMs: t0 + 300_000, price: 2100, isHigh: true, label: 'HH', confirmed: true },
    ];
    const bullBox = makeBox({
      id: 'm5_consec_low',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 2012,
      top: 2020,
      bottomPivotTimeMs: t0 + 600_000,
      confirmationTimeMs: t0 + 900_000,
    });

    const bullLines = detectRtpLinksAndTagBoxes({
      boxes: [bullBox],
      pivotsByTf: { '5m': bullPivots },
      mtfCandles: { '5m': bullCandles },
      chartCandles: bullCandles,
      settings,
      latestTimeMs: t0 + 1_500_000,
    });
    expect(bullLines).toHaveLength(1);
    expect(bullBox.rtpLink?.retracePct).toBeCloseTo(88, 0);
    expect(formatNodeName(buildNodeIdentity(bullBox, settings))).toBe('M5 ▲ RTP');
  });

  it('ignores 1m boxes completely while keeping M5+ RTP active (N-88)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableRTP: true, rtpMinRetracePct: 80 };
    const candles = makeWaveCandles({
      anchorTs: 1_000_000,
      anchorPrice: 2000,
      peakTs: 1_300_000,
      peakPrice: 2100,
      returnTs: 1_600_000,
      returnPrice: 2012,
    });
    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: 1_000_000, price: 2000, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 1, timestampMs: 1_300_000, price: 2100, isHigh: true, label: 'HH', confirmed: true },
    ];
    const m1Box = makeBox({
      id: 'm1_rtp_skip',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      bottom: 2012,
      top: 2018,
      bottomPivotTimeMs: 1_600_000,
      confirmationTimeMs: 1_660_000,
    });
    const m5Box = makeBox({
      id: 'm5_rtp_keep',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      bottom: 2012,
      top: 2018,
      bottomPivotTimeMs: 1_600_000,
      confirmationTimeMs: 1_900_000,
    });

    const lines = detectRtpLinksAndTagBoxes({
      boxes: [m1Box, m5Box],
      pivotsByTf: { '1m': pivots, '5m': pivots },
      mtfCandles: { '1m': candles, '5m': candles },
      chartCandles: candles,
      settings,
      latestTimeMs: 3_000_000,
    });

    expect(lines).toHaveLength(1);
    expect(lines[0].boxId).toBe('m5_rtp_keep');
    expect(m1Box.rtpLink).toBeUndefined();
    expect(formatNodeName(buildNodeIdentity(m1Box, settings))).not.toContain('RTP');
    expect(m5Box.rtpLink).toBeDefined();
    expect(formatNodeName(buildNodeIdentity(m5Box, settings))).toBe('M5 ▲ RTP');
  });
});

describe('P2-11: formatRtpCanvasLabel', () => {
  it('formats same-TF RTP as "RTP" and cross-TF RTP as "RTP(H1)"', () => {
    expect(
      formatRtpCanvasLabel({
        id: 'r1',
        boxId: 'b1',
        boxTf: '1h',
        pivotTf: '1h',
        pivotTfTag: 'H1',
        isBullish: true,
        anchorTimeMs: 1000,
        anchorPrice: 2000,
        peakPrice: 2100,
        returnTimeMs: 2000,
        returnPrice: 2010,
        retracePct: 90,
      })
    ).toBe('RTP');

    expect(
      formatRtpCanvasLabel({
        id: 'r2',
        boxId: 'b2',
        boxTf: '4h',
        pivotTf: '1h',
        pivotTfTag: 'H1',
        isBullish: true,
        anchorTimeMs: 1000,
        anchorPrice: 2000,
        peakPrice: 2100,
        returnTimeMs: 2000,
        returnPrice: 2010,
        retracePct: 90,
      })
    ).toBe('RTP(H1)');
  });
});
