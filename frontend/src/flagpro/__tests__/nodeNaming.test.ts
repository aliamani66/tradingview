import { describe, expect, it } from 'vitest';
import {
  buildNodeIdentity,
  formatNodeName,
  resolveTradeDirection,
} from '../engine/nodeIdentity';
import {
  finalizeBoxLabelsAndStyles,
  processOriginAndLSBoxes,
  processRSLinesAndTags,
} from '../engine/flagNamingEngine';
import { applyForwardExtensionAndSwaps } from '../engine/boxExtension';
import { ANTI_SL_FILTER_DEFS } from '../dashboard/analyticsEngine';
import type { Candle } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  EdgeBreakLink,
  FlagBoxItem,
  FlagProTimeframe,
} from '../types';
import { simulateFlagProTrades } from '../engine/tradeSimulator';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import {
  passportInputs,
  runPassportPipeline,
  runVisibleRolesPipeline,
} from './fixtures/legacyPipelines';

const TF_BY_TAG: Record<string, FlagProTimeframe> = {
  W1: '1W',
  D1: '1D',
  H4: '4h',
  H1: '1h',
  M15: '15m',
  M5: '5m',
  M1: '1m',
};

function makeBox(partial: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const tfTag = partial.tfTag ?? 'M5';
  return {
    id: 'box1',
    boxName: 'FLAGPRO_BOX_TEST',
    tf: TF_BY_TAG[tfTag],
    tfTag,
    swingIdx: 0,
    t1Ms: 1_700_000_000_000,
    t2Ms: 1_700_000_300_000,
    formationTimeMs: 1_700_000_000_000,
    confirmationTimeMs: 1_700_000_300_000,
    topPivotTimeMs: 1_700_000_000_000,
    bottomPivotTimeMs: 1_700_000_300_000,
    top: 2010,
    bottom: 2000,
    isMitigated: false,
    baseColor: '#fff',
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
    ...partial,
  };
}

function link(parentTfTag: string, breakDir: 'up' | 'down'): EdgeBreakLink {
  return {
    parentBoxId: `parent_${parentTfTag}`,
    parentTf: TF_BY_TAG[parentTfTag],
    parentTfTag,
    edge: breakDir === 'up' ? 'top' : 'bottom',
    edgePrice: 2050,
    breakDir,
    breakTimeMs: 1_700_000_600_000,
  };
}

const name = (
  b: FlagBoxItem,
  o?: { gen?: number; showRefTf?: boolean; separator?: '/' | ' > ' }
) => formatNodeName(buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS, o?.gen), o);

// Role strings recorded from the engine BEFORE Task 5 touched it (tests 5 and 7 pipelines),
// keyed `<tf>|<t1Ms>` -> [conciseRoleTag, fullChainRoleTag].
const LEGACY_ROLES_TEST5: Record<string, [string, string]> = {
  '15m|1700095700000': ['Origin(H1)-BE', 'Origin(H1)-BE'],
  '5m|1700095700000': ['Origin(H1)-BE', 'Origin(H1)-BE'],
};
const LEGACY_ROLES_TEST7: Record<string, [string, string]> = {
  '15m|1700377100000': ['Origin(H4)-BU', 'Origin(H4)-BU'],
  '15m|1700535500000': ['Flag-BE', 'Flag-BE'],
  '15m|1700604200000': ['Flag-BU', 'Flag-BU'],
  '5m|1700377100000': ['Origin(H4)-BU', 'Origin(H4)-BU'],
  '5m|1700535500000': ['Flag-BE', 'Flag-BE'],
  '5m|1700604200000': ['Flag-BU', 'Flag-BU'],
};
// `<boxId>|<roleTag>|<isBuy>|<hitTP>|<realizedR>` of every evaluated trade in the test-7 pipeline.
// After Task 2 (`didDepart` requires `minDeparturePrice`) and removing synthetic FTR fabrication, no synthetic FTR trade exists.
const LEGACY_TRADES_TEST7: string[] = [];

function roleMap(boxes: FlagBoxItem[]): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = {};
  for (const b of boxes) out[`${b.tf}|${b.t1Ms}`] = [b.conciseRoleTag, b.fullChainRoleTag];
  return out;
}

describe('FlagPro structured node identity', () => {
  it.each([
    [{ tfTag: 'M5', isBullish: true }, 'M5 ▲ Flag'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: false, originSourceTfTag: 'H4', rsTags: ['Origin'] }, 'M5 ▼ Origin(H4)'],
    [{ tfTag: 'M15', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', rsTags: ['LS'] }, 'M15 ▲ LS(H4)'],
    [{ tfTag: 'M5', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['LS', 'Origin'] }, 'M5 ▲ LS(H4)/Origin(H4)'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', isBOFlag: true, isRSBull: true, rsTags: ['Origin', 'RS'] }, 'M5 ▲ Origin(H4)/RS'],
    [{ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] }, 'M1 ▼ Swap1[LS]'],
    [{ tfTag: 'M1', isSwap: true, isSwapBull: true, swapSourceRole: 'Flag', rsTags: ['S-Flag'] }, 'M1 ▲ Swap1[Flag]'],
    [{ tfTag: 'M5', isBullish: true, dpLinks: [link('H4', 'up')] }, 'M5 ▲ DP(H4)'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['Origin'], dpLinks: [link('H4', 'up')] }, 'M5 ▲ Origin(H4)/DP(H4)'],
    [{ tfTag: 'M1', isBullish: true, mouthLinks: [link('H4', 'up')] }, 'M1 ▲ Mouth(H4)'],
  ] as Array<[Partial<FlagBoxItem>, string]>)('formats %j as %s', (partial, expected) => {
    expect(name(makeBox(partial))).toBe(expected);
  });

  it('swap generation prints Swap1[Role], Swap2[Role], Swap3[Swap2]', () => {
    const lsSwap = makeBox({ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] });
    expect(name(lsSwap, { gen: 1 })).toBe('M1 ▼ Swap1[LS]');
    expect(name(lsSwap, { gen: 2 })).toBe('M1 ▼ Swap2[LS]');
    const originSwap = makeBox({ tfTag: 'M5', isSwap: true, isSwapBull: false, swapSourceRole: 'Origin', rsTags: ['S-Origin'] });
    expect(name(originSwap, { gen: 2 })).toBe('M5 ▼ Swap2[Origin]');
  });

  it('a plain multi-generation swap carries Swap2[Swap1] and Swap3[Swap2]', () => {
    const b = makeBox({ tfTag: 'M1', isSwap: true, isSwapBull: true, swapSourceRole: 'Swap', rsTags: ['S-Swap'] });
    expect(name(b, { gen: 2 })).toBe('M1 ▲ Swap2[Swap1]');
    expect(name(b, { gen: 3 })).toBe('M1 ▲ Swap3[Swap2]');
  });

  it('formats causalChainText cleanly for a 3-swap chain with Origin and LS roles', () => {
    const settings = DEFAULT_FLAGPRO_SETTINGS;
    const n0 = makeBox({ id: 'n0', tfTag: 'M5', isBullish: false, t1Ms: 1_700_000_000_000 });
    const n1 = makeBox({
      id: 'n1',
      tfTag: 'M5',
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'n0',
      rsTags: ['Origin', 'S-Flag'],
      t1Ms: 1_700_000_300_000,
    });
    const n2 = makeBox({
      id: 'n2',
      tfTag: 'M5',
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Origin',
      swapParentBoxId: 'n1',
      rsTags: ['S-Origin'],
      t1Ms: 1_700_000_600_000,
    });
    const n3 = makeBox({
      id: 'n3',
      tfTag: 'M5',
      isPreIP: true,
      isLSBull: true,
      lsSourceTfTag: 'H4',
      targetIPTimeMs: 1_700_000_900_000,
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Swap',
      swapParentBoxId: 'n2',
      rsTags: ['LS', 'S-Swap'],
      t1Ms: 1_700_000_900_000,
    });
    buildBoxPassportsAndChains({
      activeBoxes: [n0, n1, n2, n3],
      allComputedBoxes: [n0, n1, n2, n3],
      settings,
      digits: 2,
    });
    expect(n3.displayLabel).toBe('M5 ▲ LS(H4)/Swap3[Swap2]');
    expect(n3.passport!.causalChainText).toBe(
      'M5 ▼ Flag ➔ M5 ▲ Origin(H4)/Swap1[Flag] ➔ M5 ▼ Swap2[Origin] ➔ M5 ▲ LS(H4)/Swap3[Swap2]'
    );
  });

  it('a multi-timeframe anchor label uses commas inside parentheses', () => {
    expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4/H1', rsTags: ['Origin'] }))).toBe('M5 ▲ Origin(H4,H1)');
    expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4+H1', rsTags: ['Origin'] }))).toBe('M5 ▲ Origin(H4,H1)');
  });

  it('same-timeframe origin has no parentheses', () => {
    expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: '', rsTags: ['Origin'] }))).toBe('M5 ▲ Origin');
  });

  it('the full-chain separator joins tokens with " > "', () => {
    const b = makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', isBOFlag: true, isRSBull: true, rsTags: ['Origin', 'RS'] });
    expect(name(b, { separator: ' > ' })).toBe('M5 ▲ Origin(H4) > RS');
  });

  it('dp and mouth refs use the link with the highest parent timeframe', () => {
    const b = makeBox({ tfTag: 'M1', dpLinks: [link('H1', 'down'), link('H4', 'down')], mouthLinks: [link('M15', 'up'), link('H1', 'up')] });
    const id = buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS);
    expect(id.dpRefTfTag).toBe('H4');
    expect(id.mouthParentTfTag).toBe('H1');
  });

  it('mouth always prints its parent tag, even when references are hidden', () => {
    const b = makeBox({ tfTag: 'M1', isBullish: true, mouthLinks: [link('H4', 'up')], dpLinks: [link('H4', 'up')] });
    expect(name(b, { showRefTf: false })).toBe('M1 ▲ DP/Mouth(H4)');
  });

  it('direction priority is Origin > DP > Swap > RS > LS > own', () => {
    const b = makeBox({ isBullish: false, isPreIP: true, isLSBull: false, isBOFlag: true, isRSBull: true, rsTags: ['LS', 'RS'] });
    expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(true); // RS beats LS
    b.isSwap = true;
    b.isSwapBull = false;
    b.swapSourceRole = 'LS';
    expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(false); // Swap beats RS
    b.dpLinks = [link('H4', 'up')];
    expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(true); // DP beats Swap
    b.isOInner = true;
    b.isOInnerBull = false;
    expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(false); // Origin beats DP
  });

  it('a disabled role does not decide the direction', () => {
    const b = makeBox({ isBullish: true, isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] });
    expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(false);
    expect(resolveTradeDirection(b, { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: false })).toBe(true);
    const d = makeBox({ isBullish: false, dpLinks: [link('H4', 'up')] });
    expect(resolveTradeDirection(d, DEFAULT_FLAGPRO_SETTINGS)).toBe(true);
    expect(resolveTradeDirection(d, { ...DEFAULT_FLAGPRO_SETTINGS, enableDP: false })).toBe(false);
  });

  it('pipeline: every box label equals its formatted identity and every trade direction equals the name direction', () => {
    for (const snap of [runVisibleRolesPipeline(), runPassportPipeline()]) {
      expect(snap.boxes.length).toBeGreaterThan(0);
      for (const b of snap.boxes) {
        expect(b.passport!.shortChartTitle).toBe(b.displayLabel);
        expect(b.identity).toBeDefined();
        expect(b.displayLabel.includes(b.identity!.isBullish ? ' ▲ ' : ' ▼ ')).toBe(true);
        expect(b.nodeTypeKey).toBe(formatNodeName(b.identity!, { showRefTf: true }));
        expect(resolveTradeDirection(b, snap.activeSettings)).toBe(b.isBullish);
      }
      for (const t of snap.allEvaluatedTrades) {
        expect(t.nodeName!.includes(t.isBuy ? ' ▲ ' : ' ▼ ')).toBe(true);
        expect(t.identity!.isBullish).toBe(t.isBuy);
        expect(t.nodeTypeKey).toBeTruthy();
      }
    }
  });

  it('legacy role strings and trade outcomes are unchanged', () => {
    expect(roleMap(runVisibleRolesPipeline().boxes)).toEqual(LEGACY_ROLES_TEST5);
    const snap7 = runPassportPipeline();
    expect(roleMap(snap7.boxes)).toEqual(LEGACY_ROLES_TEST7);
    expect(
      snap7.allEvaluatedTrades.map(
        (t) => `${t.boxId}|${t.roleTag}|${t.isBuy}|${t.hitTP}|${t.realizedR}`
      )
    ).toEqual(LEGACY_TRADES_TEST7);
  });

  it('showOriginSourceTag=false hides the reference in the label but not in nodeTypeKey', () => {
    const b = makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['Origin'] });
    finalizeBoxLabelsAndStyles([b], { ...DEFAULT_FLAGPRO_SETTINGS, showOriginSourceTag: false });
    expect(b.displayLabel).toBe('M5 ▲ Origin');
    expect(b.nodeTypeKey).toBe('M5 ▲ Origin(H4)');
  });

  it('simulator: with enableOInner off an Origin box trades in its own direction and uses no Origin anchor', () => {
    const snap = runPassportPipeline();
    const origin = snap.boxes.find((b) => b.tf === '5m' && b.isOInner && b.isOInnerBull)!;
    expect(origin).toBeTruthy();
    const { chartCandles, mtfCandles, settings } = passportInputs();
    // Inject a pullback to origin.top right after real departure (>= minDeparturePrice) so the own-direction test enters
    const pullbackIdx = chartCandles.findIndex((c) => c.timestamp >= 1700408600000);
    const candlesWithPullback = chartCandles.map((c, idx) =>
      idx === pullbackIdx ? { ...c, low: origin.top - 0.3 } : c
    );
    const simulate = (enableOInner: boolean) =>
      simulateFlagProTrades({
        // Origin direction (bearish) opposite to the box's own direction (bullish)
        boxes: [{ ...origin, isOInnerBull: false, isBullish: true }],
        indepPivots: snap.independentPivots,
        chartCandles: candlesWithPullback,
        mtfCandles,
        settings: { ...settings, enableOInner },
        pointSize: snap.pointSize,
        pipSize: snap.pipSize,
        digits: snap.digits,
      }).allEvaluatedTrades[0];
    const on = simulate(true);
    const off = simulate(false);
    expect(on?.isBuy ?? false).toBe(false); // Origin direction decides (a bearish setup may not even enter)
    expect(off.isBuy).toBe(true); // Origin off: own direction decides
    expect(off.nodeName!.includes(' ▲ ')).toBe(true);
  });
});

describe('passport direction follows the traded direction', () => {
  const settings = DEFAULT_FLAGPRO_SETTINGS;
  // LS bullish + Swap bearish: Swap outranks LS, so the node is traded (and named) bearish
  const multiRole = (p: Partial<FlagBoxItem> = {}) =>
    makeBox({
      isPreIP: true,
      isLSBull: true,
      targetIPTimeMs: 1_700_000_000_000,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'LS',
      isBullish: true,
      ...p,
    });

  it('description direction, identity and name suffix agree for an LS+Swap node', () => {
    const box = multiRole({ id: 'ls_swap' });
    buildBoxPassportsAndChains({ activeBoxes: [box], allComputedBoxes: [box], settings, digits: 2 });
    expect(resolveTradeDirection(box, settings)).toBe(false);
    expect(box.identity!.isBullish).toBe(false);
    expect(box.passport!.descriptionFa).toContain('نزولی');
    expect(box.passport!.descriptionFa).not.toContain('صعودی');
    expect(box.passport!.shortChartTitle.includes(' ▼ ')).toBe(true);
  });

  it('alignment is computed on the traded direction of a multi-role parent', () => {
    const parent = multiRole({
      id: 'htf',
      tfTag: 'H1',
      t1Ms: 1_699_990_000_000,
      top: 2020,
      bottom: 1990,
    });
    const child = makeBox({ id: 'child', tfTag: 'M5', isBullish: false, top: 2010, bottom: 2000 });
    buildBoxPassportsAndChains({
      activeBoxes: [child],
      allComputedBoxes: [parent, child],
      settings,
      digits: 2,
    });
    const fp = child.passport!.fractalParents;
    expect(fp).toHaveLength(1);
    expect(fp[0].isBullish).toBe(false);
    expect(fp[0].aligned).toBe(true);
    expect(child.passport!.mtfAlignment).toBe('aligned');
  });

  it('DP and Mouth boxes get DP/Mouth roleTags, survive pure_flag filter, and form Swap1[DP]/Swap1[Mouth]', () => {
    const dpBox = makeBox({ id: 'dp_only', tfTag: 'M5', isBullish: true, dpLinks: [link('H4', 'up')] });
    const mouthBox = makeBox({ id: 'mouth_only', tfTag: 'M1', isBullish: false, mouthLinks: [link('H4', 'down')] });
    finalizeBoxLabelsAndStyles([dpBox, mouthBox], DEFAULT_FLAGPRO_SETTINGS);

    expect(dpBox.conciseRoleTag).toBe('DP-BU');
    expect(mouthBox.conciseRoleTag).toBe('Mouth-BE');

    const pureFlagDef = ANTI_SL_FILTER_DEFS.find((d) => d.id === 'pure_flag')!;
    expect(pureFlagDef.matches({ roleTag: dpBox.conciseRoleTag, identity: dpBox.identity } as never)).toBe(false);
    expect(pureFlagDef.matches({ roleTag: mouthBox.conciseRoleTag, identity: mouthBox.identity } as never)).toBe(false);
    expect(pureFlagDef.matches({ roleTag: 'Flag-BU', identity: buildNodeIdentity(makeBox({ id: 'plain' }), DEFAULT_FLAGPRO_SETTINGS) } as never)).toBe(true);

    const T0 = 1_700_000_000_000;
    const m5Series: Candle[] = Array.from({ length: 12 }, (_, i) => ({
      timestamp: T0 + i * 300_000,
      open: i < 5 ? 102 : 95,
      high: i < 5 ? 105 : 99,
      low: i < 5 ? 100 : 94,
      close: i < 5 ? 103 : 96,
      volume: 100,
    }));
    const srcDp = makeBox({
      id: 'src_dp', tf: '5m', tfTag: 'M5', isBullish: true,
      top: 105, bottom: 100, t1Ms: T0, t2Ms: T0 + 10 * 300_000,
      formationTimeMs: T0 + 300_000, confirmationTimeMs: T0 + 2 * 300_000,
      dpLinks: [link('H4', 'up')],
    });
    const targetSw = makeBox({
      id: 'sw_dp', tf: '5m', tfTag: 'M5', isBullish: false,
      top: 104, bottom: 98, t1Ms: T0 + 4 * 300_000, t2Ms: T0 + 10 * 300_000,
      formationTimeMs: T0 + 5 * 300_000, confirmationTimeMs: T0 + 6 * 300_000,
    });
    applyForwardExtensionAndSwaps({
      boxes: [srcDp, targetSw],
      chartCandles: m5Series,
      chartTf: '5',
      mtfCandles: { '5m': m5Series },
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pipSize: 0.1,
    });
    expect(targetSw.isSwap).toBe(true);
    expect(targetSw.swapSourceRole).toBe('DP');
    expect(formatNodeName(buildNodeIdentity(targetSw, DEFAULT_FLAGPRO_SETTINGS, 1))).toBe('M5 ▼ Swap1[DP]');
  });

  it('Origin matches via shapeStartMs after backward extension, and RS matches same-TF & final bar break', () => {
    const T0 = 1_700_000_000_000;
    const MIN = 60_000;
    const h1IpTime = T0 + 10 * MIN;
    const extendedOrigin = makeBox({
      id: 'ext_origin',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      t1Ms: T0 + 2 * MIN, // extended backward BEFORE IP!
      shapeStartMs: T0 + 12 * MIN, // actual shape started AFTER IP!
      t2Ms: T0 + 20 * MIN,
      formationTimeMs: T0 + 15 * MIN,
      confirmationTimeMs: T0 + 16 * MIN,
    });
    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true, originIpSource: '1h' as const },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true },
      },
    };
    processOriginAndLSBoxes({
      boxes: [extendedOrigin],
      indepPivots: [{
        id: 'ip_h1',
        timestampMs: h1IpTime,
        price: 1990,
        isHigh: false,
        hasIP: true,
        fromBoxEdgeLock: false,
        sourceTfs: ['1h'],
        tfTags: ['H1'],
        color: '#ffffff',
      }],
      settings,
    });
    expect(extendedOrigin.isOInner).toBe(true);
    expect(extendedOrigin.originSourceTfTag).toBe('H1');

    // RS matching: final candle break & same-TF preference over earlier cross-TF box
    const m5Series: Candle[] = [
      { timestamp: T0, open: 100, high: 101, low: 99, close: 100, volume: 100 },
      { timestamp: T0 + 5 * MIN, open: 100, high: 101, low: 99, close: 100, volume: 100 },
      { timestamp: T0 + 10 * MIN, open: 100, high: 103, low: 99, close: 102, volume: 100 },
      { timestamp: T0 + 15 * MIN, open: 102, high: 105, low: 101, close: 104, volume: 100 }, // last bar breaks 104!
    ];
    const lsBox = makeBox({
      id: 'ls_m5',
      tf: '5m',
      tfTag: 'M5',
      isPreIP: true,
      isLSBull: false,
      targetIPIsHigh: false,
      targetIPTimeMs: T0,
      lsAnchorIpPrice: 104,
      isBullish: false,
      top: 104,
      bottom: 98,
      t1Ms: T0,
      t2Ms: T0 + 15 * MIN,
    });
    const crossH1 = makeBox({
      id: 'cand_h1',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      t1Ms: T0,
      t2Ms: T0 + 60 * MIN,
      bottom: 103,
      top: 105,
    });
    const sameM5 = makeBox({
      id: 'cand_m5',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      t1Ms: T0 + 5 * MIN,
      t2Ms: T0 + 25 * MIN,
      bottom: 103,
      top: 105,
    });
    processRSLinesAndTags({
      boxes: [lsBox, crossH1, sameM5],
      chartCandles: m5Series,
      mtfCandles: { '5m': m5Series },
      settings: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(sameM5.isBOFlag).toBe(true);
    expect(crossH1.isBOFlag).toBe(false);
  });
});
