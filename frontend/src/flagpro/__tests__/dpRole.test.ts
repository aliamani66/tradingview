import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { assignDpLinks, computeEdgeBreakEvents } from '../engine/edgeBreakEngine';
import { doesBoxPassRoleFilter } from '../engine/flagNamingEngine';
import { selectSmartVisibleBoxes } from '../engine/smartProximityEngine';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import { buildOriginScenario, runScenarioAt, scenarioSettings } from './fixtures/originScenario';
import {
  BoxRoleVisibility,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProTimeframe,
} from '../types';

const m5 = (snap: FlagProComputedSnapshot, t1: number) =>
  snap.boxes.find((b) => b.tf === '5m' && Math.abs(b.t1Ms - t1) <= 300_000)!;

const NO_ROLES: BoxRoleVisibility = { origin: false, ls: false, rs: false, swap: false, dp: false, flag: false };

function makeBox(p: Partial<FlagBoxItem> & { id: string; tf: FlagProTimeframe }): FlagBoxItem {
  return {
    boxName: p.id,
    tfTag: p.tf.toUpperCase(),
    swingIdx: 0,
    t1Ms: 0,
    t2Ms: 0,
    formationTimeMs: 0,
    confirmationTimeMs: 0,
    topPivotTimeMs: 0,
    bottomPivotTimeMs: 0,
    top: 0,
    bottom: 0,
    isMitigated: false,
    baseColor: '#fff',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: true,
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
    rsTags: [],
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    drawColor: '#fff',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...p,
  };
}

function candlesFrom(startMs: number, stepMs: number, hl: Array<[number, number]>): Candle[] {
  return hl.map(([high, low], i) => ({
    timestamp: startMs + i * stepMs,
    open: (high + low) / 2,
    high,
    low,
    close: (high + low) / 2,
    volume: 100,
    spread: 15,
  }));
}

describe('DP role on the spec 6.1 scenario', () => {
  it('before (3) no node is DP', () => {
    const s = buildOriginScenario();
    expect(runScenarioAt(s, s.tBreakA! - 60_000).boxes.some((b) => b.dpLinks?.length)).toBe(false);
  });

  it('from (3), [2] is DP(H4) and [1] stays Origin(H4)', () => {
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tBreakA! + 120_000);
    expect(m5(snap, s.box2!.t1).nodeTypeKey).toBe('M5 ▲ DP(H4)');
    expect(m5(snap, s.box1.t1).nodeTypeKey).toBe('M5 ▲ Origin(H4)');
    const link = m5(snap, s.box2!.t1).dpLinks![0];
    expect(link).toMatchObject({ parentTf: '4h', parentTfTag: 'H4', edge: 'top', breakDir: 'up' });
    expect(Math.abs(link.breakTimeMs - s.tBreakA!)).toBeLessThanOrEqual(60_000);
    expect(Math.abs(link.edgePrice - s.priceA)).toBeLessThan(0.5);
  });

  it('with only one node before the break it is Origin+DP', () => {
    const s = buildOriginScenario({ onlyOneNode: true });
    expect(m5(runScenarioAt(s, s.tBreakA! + 120_000), s.box1.t1).nodeTypeKey).toBe('M5 ▲ Origin(H4)/DP(H4)');
  });

  it('a node confirmed after the break is not DP', () => {
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tEnd);
    const dpBoxes = snap.boxes.filter((b) => b.dpLinks?.length);
    expect(dpBoxes.length).toBeGreaterThan(0);
    for (const b of dpBoxes) {
      for (const l of b.dpLinks!) expect(b.confirmationTimeMs).toBeLessThanOrEqual(l.breakTimeMs);
    }
  });

  it('bearish mirror gives M5 ▼ DP(H4)', () => {
    const s = buildOriginScenario({ bearish: true });
    const snap = runScenarioAt(s, s.tBreakA! + 120_000);
    expect(m5(snap, s.box2!.t1).nodeTypeKey).toBe('M5 ▼ DP(H4)');
    expect(m5(snap, s.box1.t1).nodeTypeKey).toBe('M5 ▼ Origin(H4)');
    expect(m5(snap, s.box2!.t1).dpLinks![0]).toMatchObject({ parentTf: '4h', edge: 'bottom', breakDir: 'down' });
  });

  it('a pending node that fails produces no DP', () => {
    const s = buildOriginScenario({ failBelowB: true });
    expect(
      runScenarioAt(s, s.tEnd).boxes.some((b) => b.dpLinks?.some((l) => Math.abs(l.edgePrice - s.priceA) < 0.5))
    ).toBe(false);
  });

  it('originIpSource "self" on 5m gives no DP on 5m', () => {
    const s = buildOriginScenario();
    const d = scenarioSettings();
    const snap = runScenarioAt(s, s.tBreakA! + 120_000, {
      timeframes: { ...d.timeframes, '5m': { ...d.timeframes['5m'], originIpSource: 'self' } },
    });
    expect(snap.boxes.some((b) => b.tf === '5m' && b.dpLinks?.length)).toBe(false);
  });

  it('enableDP=false removes DP from names and direction', () => {
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tBreakA! + 120_000, { enableDP: false });
    const b2 = m5(snap, s.box2!.t1);
    expect(b2.nodeTypeKey).toBe('M5 ▲ Flag');
    expect(b2.dpLinks).toBeUndefined();
  });

  it('a DP-only box passes the role filter only when the DP tick is on', () => {
    const box = makeBox({
      id: 'dp',
      tf: '5m',
      dpLinks: [
        { parentBoxId: 'p', parentTf: '4h', parentTfTag: 'H4', edge: 'top', edgePrice: 1, breakDir: 'up', breakTimeMs: 1 },
      ],
    });
    expect(doesBoxPassRoleFilter(box, { ...NO_ROLES, dp: true })).toBe(true);
    expect(doesBoxPassRoleFilter(box, { ...NO_ROLES, flag: true })).toBe(false);
  });

  it('Mouth box passes role filter when flag is off, and DP/Mouth stay visible under setups_only', () => {
    const dpBox = makeBox({
      id: 'dp_s', tf: '5m', tfTag: 'M5', passesRoleFilter: true, t1Ms: 1_700_000_000_000,
      dpLinks: [{ parentBoxId: 'p', parentTf: '4h', parentTfTag: 'H4', edge: 'top', edgePrice: 1, breakDir: 'up', breakTimeMs: 1 }],
    });
    const mouthBox = makeBox({
      id: 'mouth_s', tf: '5m', tfTag: 'M5', passesRoleFilter: true, t1Ms: 1_700_000_300_000,
      mouthLinks: [{ parentBoxId: 'p', parentTf: '4h', parentTfTag: 'H4', edge: 'top', edgePrice: 1, breakDir: 'up', breakTimeMs: 1 }],
    });
    expect(doesBoxPassRoleFilter(mouthBox, { ...NO_ROLES })).toBe(true);

    const visible = selectSmartVisibleBoxes({
      activeBoxes: [dpBox, mouthBox],
      chartCandles: candlesFrom(1_700_000_000_000, 300_000, [
        [102, 100], [103, 100], [104, 101], [103, 100],
      ]),
      chartTf: '5',
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, smartDisplayMode: false, boxDisplayFilter: 'setups_only' },
      pointSize: 0.01,
      pipSize: 0.1,
      limitStartTimeMs: 0,
    });
    expect(visible.visibleBoxes.map((b) => b.id).sort()).toEqual(['dp_s', 'mouth_s']);
  });
});

describe('edge-break events', () => {
  const T0 = 1_700_006_400_000;

  it('emits only the upper-edge event for a bullish parent and only the lower-edge event for a bearish parent', () => {
    // 4h parent box: top 110 at bar 2, bottom 100 at bar 5 (formation), outside bar at 8 breaking both edges
    const c1 = candlesFrom(T0, 60_000, [
      [105, 104], [108, 106], [110, 107], [108, 105], [104, 102],
      [103, 100], [104, 101], [106, 103], [112, 98], [107, 104],
    ]);
    const bullParent = makeBox({
      id: 'p_bull', tf: '4h', isBullish: true, top: 110, bottom: 100,
      topPivotTimeMs: T0 + 2 * 60_000, bottomPivotTimeMs: T0 + 5 * 60_000, formationTimeMs: T0 + 5 * 60_000,
    });
    const bearParent = makeBox({
      id: 'p_bear', tf: '4h', isBullish: false, top: 110, bottom: 100,
      topPivotTimeMs: T0 + 2 * 60_000, bottomPivotTimeMs: T0 + 5 * 60_000, formationTimeMs: T0 + 5 * 60_000,
    });

    const bullEvents = computeEdgeBreakEvents({
      boxes: [bullParent],
      chartCandles: c1,
      chartTf: '1',
      mtfCandles: { '1m': c1 },
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(bullEvents).toHaveLength(1);
    expect(bullEvents[0]).toMatchObject({
      parentBoxId: 'p_bull',
      edge: 'top',
      breakDir: 'up',
      edgePrice: 110,
      breakTimeMs: T0 + 8 * 60_000,
      legStartPrice: 100,
      legStartTimeMs: T0 + 5 * 60_000,
    });

    const bearEvents = computeEdgeBreakEvents({
      boxes: [bearParent],
      chartCandles: c1,
      chartTf: '1',
      mtfCandles: { '1m': c1 },
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(bearEvents).toHaveLength(1);
    expect(bearEvents[0]).toMatchObject({
      parentBoxId: 'p_bear',
      edge: 'bottom',
      breakDir: 'down',
      edgePrice: 100,
      breakTimeMs: T0 + 8 * 60_000,
      legStartPrice: 106,
      legStartTimeMs: T0 + 7 * 60_000,
    });
  });

  it('when 5m candles start after the break time, no 5m DP is assigned and nothing throws', () => {
    const H = 3_600_000;
    // 1h series: parent top 110 (bar 1), bottom 100 (bar 3, formation), break above 110 at bar 6
    const h1 = candlesFrom(T0, H, [
      [105, 103], [110, 104], [108, 102], [104, 100], [106, 101], [108, 104], [111, 105], [113, 108],
    ]);
    const breakMs = T0 + 6 * H;
    const m5c = candlesFrom(breakMs + 2 * H, 300_000, [[112, 110], [113, 111], [112, 110], [114, 111]]);
    const parent = makeBox({
      id: 'p', tf: '4h', top: 110, bottom: 100,
      topPivotTimeMs: T0 + H, bottomPivotTimeMs: T0 + 3 * H, formationTimeMs: T0 + 3 * H,
    });
    const late5m = makeBox({
      id: 'c', tf: '5m', isBullish: true, top: 113, bottom: 111,
      t1Ms: m5c[0].timestamp, topPivotTimeMs: m5c[1].timestamp, bottomPivotTimeMs: m5c[2].timestamp,
      formationTimeMs: m5c[2].timestamp, confirmationTimeMs: m5c[3].timestamp,
    });
    const settings = scenarioSettings();
    let events: ReturnType<typeof computeEdgeBreakEvents> = [];
    expect(() => {
      events = computeEdgeBreakEvents({
        boxes: [parent, late5m],
        chartCandles: m5c,
        chartTf: '5',
        mtfCandles: { '1h': h1, '5m': m5c },
        settings,
      });
      assignDpLinks({ events, boxes: [parent, late5m], settings });
    }).not.toThrow();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ edge: 'top', breakTimeMs: breakMs, legStartTimeMs: T0 + 3 * H });
    expect(late5m.dpLinks).toBeUndefined();
  });

  it('settings saved without dp / enableDP load with defaults', () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_FLAGPRO_SETTINGS));
    for (const tf of Object.keys(saved.timeframes)) delete saved.timeframes[tf].visibleRoles.dp;
    delete saved.enableDP;
    saved.timeframes['5m'].showBoxes = false;
    const merged = mergeLoadedSettings(JSON.parse(JSON.stringify(saved)));
    expect(merged.timeframes['5m'].visibleRoles.dp).toBe(true);
    expect(merged.enableDP).toBe(true);
    expect(merged.timeframes['5m'].showBoxes).toBe(false);
  });
});

describe('assignDpLinks candidate rules', () => {
  const T = 1_700_006_400_000;
  const settings = scenarioSettings();
  const upBreak = {
    parentBoxId: 'p',
    parentTf: '4h' as FlagProTimeframe,
    parentTfTag: '4H',
    edge: 'top' as const,
    edgePrice: 110,
    breakDir: 'up' as const,
    breakTimeMs: T + 100 * 60_000,
    legStartTimeMs: T + 10 * 60_000,
    legStartPrice: 100,
  };
  const cand = (id: string, p: Partial<FlagBoxItem>) =>
    makeBox({
      id,
      tf: '5m',
      isBullish: true,
      topPivotTimeMs: T + 40 * 60_000,
      bottomPivotTimeMs: T + 50 * 60_000,
      formationTimeMs: T + 50 * 60_000,
      confirmationTimeMs: T + 60 * 60_000,
      ...p,
    });

  it('a later candidate with the opposite direction is not DP; the earlier same-direction one is', () => {
    const same = cand('same', { formationTimeMs: T + 50 * 60_000 });
    const opposite = cand('opposite', { isBullish: false, formationTimeMs: T + 80 * 60_000 });
    assignDpLinks({ events: [upBreak], boxes: [same, opposite], settings });
    expect(opposite.dpLinks).toBeUndefined();
    expect(same.dpLinks).toHaveLength(1);
  });

  it('a later candidate with a pivot at or before the leg start is not DP; the earlier valid one is', () => {
    const valid = cand('valid', { formationTimeMs: T + 50 * 60_000 });
    const early = cand('early', {
      topPivotTimeMs: T + 60 * 60_000,
      bottomPivotTimeMs: upBreak.legStartTimeMs,
      formationTimeMs: T + 80 * 60_000,
    });
    assignDpLinks({ events: [upBreak], boxes: [valid, early], settings });
    expect(early.dpLinks).toBeUndefined();
    expect(valid.dpLinks).toHaveLength(1);
  });

  it('does not peek inside an unclosed coarser chart formation candle when 1m is finer', () => {
    const H15 = 900_000;
    const MIN = 60_000;
    // Chart is 15m; 1m data also present covering the same period.
    // Parent 4h box forms on 15m bar 0 (T..T+15m) and confirms at T + 15m.
    // Minute T + 3m dips up above box.top BEFORE confirmation / 15m bar close; true break is at T + 16m.
    const m15 = candlesFrom(T, H15, [[108, 100], [112, 102], [114, 105]]);
    const m1Arr: Array<[number, number]> = [];
    for (let i = 0; i < 30; i++) {
      if (i === 3) m1Arr.push([111, 103]); // premature intra-bar spike inside unclosed 15m bar 0!
      else if (i === 16) m1Arr.push([112, 104]); // first post-confirmation break
      else m1Arr.push([108, 102]);
    }
    const m1 = candlesFrom(T, MIN, m1Arr);
    const parent = makeBox({
      id: 'p_15m_src',
      tf: '4h',
      isBullish: true,
      top: 110,
      bottom: 100,
      topPivotTimeMs: T,
      bottomPivotTimeMs: T,
      formationTimeMs: T,
      confirmationTimeMs: T + H15,
    });
    const events = computeEdgeBreakEvents({
      boxes: [parent],
      chartCandles: m15,
      chartTf: '15',
      mtfCandles: { '15m': m15, '1m': m1 },
      settings,
    });
    expect(events).toHaveLength(1);
    expect(events[0].breakTimeMs).toBeGreaterThanOrEqual(T + H15);
  });
});
