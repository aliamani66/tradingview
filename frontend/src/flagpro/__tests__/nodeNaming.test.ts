import { describe, expect, it } from 'vitest';
import {
  buildNodeIdentity,
  formatNodeName,
  resolveTradeDirection,
} from '../engine/nodeIdentity';
import { finalizeBoxLabelsAndStyles } from '../engine/flagNamingEngine';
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
  o?: { gen?: number; showRefTf?: boolean; separator?: '+' | ' > ' }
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
  '5m|1700199200000': ['FTR-BU', 'FTR-BU'],
  '5m|1700582600000': ['FTR-BE', 'FTR-BE'],
  '5m|1700466200000': ['FTR-BU', 'FTR-BU'],
};
// `<boxId>|<roleTag>|<isBuy>|<hitTP>|<realizedR>` of every evaluated trade in the test-7 pipeline.
// After Task 2 (`didDepart` requires `minDeparturePrice`), the linear trend in test-7 never pulls back after real departure.
const LEGACY_TRADES_TEST7: string[] = [
  '5m_ftr_be_1700582900000_1700608100000|FTR-BE|false|4|4',
];

function roleMap(boxes: FlagBoxItem[]): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = {};
  for (const b of boxes) out[`${b.tf}|${b.t1Ms}`] = [b.conciseRoleTag, b.fullChainRoleTag];
  return out;
}

describe('FlagPro structured node identity', () => {
  it.each([
    [{ tfTag: 'M5', isBullish: true }, 'M5 BU'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: false, originSourceTfTag: 'H4', rsTags: ['Origin'] }, 'M5 Origin(H4) BE'],
    [{ tfTag: 'M15', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', rsTags: ['LS'] }, 'M15 LS(H4) BU'],
    [{ tfTag: 'M5', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['LS', 'Origin'] }, 'M5 LS(H4)+Origin(H4) BU'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', isBOFlag: true, isRSBull: true, rsTags: ['Origin', 'RS'] }, 'M5 Origin(H4)+RS BU'],
    [{ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] }, 'M1 S-LS BE'],
    [{ tfTag: 'M1', isSwap: true, isSwapBull: true, swapSourceRole: 'Flag', rsTags: ['S-Flag'] }, 'M1 Swap BU'],
    [{ tfTag: 'M5', isBullish: true, dpLinks: [link('H4', 'up')] }, 'M5 DP(H4) BU'],
    [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['Origin'], dpLinks: [link('H4', 'up')] }, 'M5 Origin(H4)+DP(H4) BU'],
    [{ tfTag: 'M1', isBullish: true, mouthLinks: [link('H4', 'up')] }, 'M1 Mouth(H4) BU'],
  ] as Array<[Partial<FlagBoxItem>, string]>)('formats %j as %s', (partial, expected) => {
    expect(name(makeBox(partial))).toBe(expected);
  });

  it('swap generation is written only from G2', () => {
    const b = makeBox({ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] });
    expect(name(b, { gen: 1 })).toBe('M1 S-LS BE');
    expect(name(b, { gen: 2 })).toBe('M1 S-LS-G2 BE');
  });

  it('a plain swap carries the generation as Swap-G2', () => {
    const b = makeBox({ tfTag: 'M1', isSwap: true, isSwapBull: true, swapSourceRole: 'Flag', rsTags: ['S-Flag'] });
    expect(name(b, { gen: 2 })).toBe('M1 Swap-G2 BU');
  });

  it('a multi-timeframe anchor label is printed as one token', () => {
    expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4/H1', rsTags: ['Origin'] }))).toBe('M5 Origin(H4/H1) BU');
  });

  it('same-timeframe origin has no parentheses', () => {
    expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: '', rsTags: ['Origin'] }))).toBe('M5 Origin BU');
  });

  it('the full-chain separator joins tokens with " > "', () => {
    const b = makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', isBOFlag: true, isRSBull: true, rsTags: ['Origin', 'RS'] });
    expect(name(b, { separator: ' > ' })).toBe('M5 Origin(H4) > RS BU');
  });

  it('dp and mouth refs use the link with the highest parent timeframe', () => {
    const b = makeBox({ tfTag: 'M1', dpLinks: [link('H1', 'down'), link('H4', 'down')], mouthLinks: [link('M15', 'up'), link('H1', 'up')] });
    const id = buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS);
    expect(id.dpRefTfTag).toBe('H4');
    expect(id.mouthParentTfTag).toBe('H1');
  });

  it('mouth always prints its parent tag, even when references are hidden', () => {
    const b = makeBox({ tfTag: 'M1', isBullish: true, mouthLinks: [link('H4', 'up')], dpLinks: [link('H4', 'up')] });
    expect(name(b, { showRefTf: false })).toBe('M1 DP+Mouth(H4) BU');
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
        expect(b.displayLabel).not.toMatch(/\[|Flag/);
        expect(b.passport!.shortChartTitle).toBe(b.displayLabel);
        if (b.identity) {
          expect(b.displayLabel.endsWith(b.identity.isBullish ? ' BU' : ' BE')).toBe(true);
          expect(b.nodeTypeKey).toBe(formatNodeName(b.identity, { showRefTf: true }));
          expect(resolveTradeDirection(b, snap.activeSettings)).toBe(b.isBullish);
        } else {
          expect(b.rsTags).toContain('FTR'); // FTR boxes keep the label made by the reaction engine
          expect(b.displayLabel).toMatch(/ FTR B[UE]$/);
        }
      }
      for (const t of snap.allEvaluatedTrades) {
        expect(t.nodeName!.endsWith(t.isBuy ? ' BU' : ' BE')).toBe(true);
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
    expect(b.displayLabel).toBe('M5 Origin BU');
    expect(b.nodeTypeKey).toBe('M5 Origin(H4) BU');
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
    expect(off.nodeName!.endsWith(' BU')).toBe(true);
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
    expect(box.passport!.shortChartTitle.endsWith(' BE')).toBe(true);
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
});
