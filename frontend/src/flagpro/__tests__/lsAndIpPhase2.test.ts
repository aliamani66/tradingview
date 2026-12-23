import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProSettings,
} from '../types';
import { IndependentPivotRegistry } from '../engine/independentPivots';
import {
  RoleWorkspace,
  processOriginAndLSBoxes,
} from '../engine/flagNamingEngine';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';

function makeSettings(): FlagProSettings {
  return {
    ...DEFAULT_FLAGPRO_SETTINGS,
    enableLS: true,
    enableOInner: true,
    timeframes: {
      ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
      '5m': {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'],
        showBoxes: true,
        useAsIndepPivot: true,
        originIpSource: 'auto_htf',
      },
      '1m': {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'],
        showBoxes: true,
        useAsIndepPivot: false,
        originIpSource: 'auto_htf',
      },
    },
  };
}

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'box_1',
    boxName: partial.boxName ?? 'box_1',
    tf: partial.tf ?? '1m',
    tfTag: partial.tfTag ?? 'M1',
    swingIdx: partial.swingIdx ?? 0,
    isBullish: partial.isBullish ?? false,
    top: partial.top ?? 2010,
    bottom: partial.bottom ?? 2008,
    t1Ms: partial.t1Ms ?? 1_000_000,
    t2Ms: partial.t2Ms ?? 1_060_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 1_000_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? 1_000_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? 1_060_000,
    formationTimeMs: partial.formationTimeMs ?? 1_060_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 1_120_000,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#ef4444',
    baseWidth: 1,
    baseStyle: 'solid',
    isPreIP: partial.isPreIP ?? false,
    isLSBull: partial.isLSBull ?? false,
    lsSourceTfTag: partial.lsSourceTfTag ?? '',
    targetIPTimeMs: partial.targetIPTimeMs ?? 0,
    targetIPIsHigh: partial.targetIPIsHigh ?? false,
    isOInner: partial.isOInner ?? false,
    isOInnerBull: partial.isOInnerBull ?? false,
    originSourceTfTag: partial.originSourceTfTag ?? '',
    isBOFlag: partial.isBOFlag ?? false,
    isRSBull: partial.isRSBull ?? false,
    rsTags: partial.rsTags ? [...partial.rsTags] : [],
    isSwap: partial.isSwap ?? false,
    isSwapBull: partial.isSwapBull ?? false,
    swapSourceRole: partial.swapSourceRole ?? '',
    swapBreakTimeMs: partial.swapBreakTimeMs ?? 0,
    conciseRoleTag: partial.conciseRoleTag ?? '',
    fullChainRoleTag: partial.fullChainRoleTag ?? '',
    displayLabel: partial.displayLabel ?? '',
    nodeTypeKey: partial.nodeTypeKey ?? '',
    drawColor: '#ef4444',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

describe('P2-03: Separate box-edge lock from real structural turn IP to eliminate false LS(HTF)', () => {
  it('does NOT tag an M1 bear box above a mid-trend M5 continuation box as LS(M5)', () => {
    const settings = makeSettings();
    const reg = new IndependentPivotRegistry(settings, 0.01);

    // Mid-trend M5 bearish continuation flag: bottom forms first (2_000_000), pullback top second (2_300_000)
    reg.registerBoxEdgesAsIndependentPivots({
      tf: '5m',
      bottomPivotTimeMs: 2_000_000,
      bottomPrice: 2000,
      topPivotTimeMs: 2_300_000,
      topPrice: 2005,
    });

    const m1BearAboveM5 = makeBox({
      id: 'm1_bear_above',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      top: 2012,
      bottom: 2009,
      t1Ms: 1_500_000,
      t2Ms: 1_560_000,
      shapeStartMs: 1_500_000,
    });

    processOriginAndLSBoxes({
      boxes: [m1BearAboveM5],
      indepPivots: reg.getAll(),
      settings,
    });

    expect(m1BearAboveM5.lsSourceTfTag).not.toBe('M5');
    expect(m1BearAboveM5.isPreIP).toBe(false);
    expect(m1BearAboveM5.rsTags).not.toContain('LS');
  });

  it('DOES tag an M1 bear box as LS(M5) when M5 has a real structural turn pivot below it', () => {
    const settings = makeSettings();
    const reg = new IndependentPivotRegistry(settings, 0.01);

    // Real M5 structural turning low registered from boxDetector Step 2
    reg.upsertPivot({
      timestampMs: 2_300_000,
      price: 1995,
      isHigh: false,
      tf: '5m',
      hasIP: true,
      fromBoxEdgeLock: false,
      isStructuralTurn: true,
    });

    const m1BearBeforeTurn = makeBox({
      id: 'm1_bear_before_real_turn',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      top: 2012,
      bottom: 2009,
      t1Ms: 1_500_000,
      t2Ms: 1_560_000,
      shapeStartMs: 1_500_000,
    });

    const ws = new RoleWorkspace();
    const m1Clone = makeBox({ ...m1BearBeforeTurn, rsTags: [] });

    processOriginAndLSBoxes({
      boxes: [m1BearBeforeTurn],
      indepPivots: reg.getAll(),
      settings,
    });
    processOriginAndLSBoxes({
      boxes: [m1Clone],
      indepPivots: reg.getAll(),
      settings,
      roleWorkspace: ws,
      fastSaturated: true,
    });

    expect(m1BearBeforeTurn.isPreIP).toBe(true);
    expect(m1BearBeforeTurn.lsSourceTfTag).toBe('M5');
    expect(m1Clone.isPreIP).toBe(true);
    expect(m1Clone.lsSourceTfTag).toBe('M5');
  });
});

describe('P2-04: Preserve real self-TF LS in auto_htf mode without degrading to Flag', () => {
  it('keeps self-TF M1 LS intact when auto_htf is active and matches fastSaturated vs normal paths', () => {
    const settings = makeSettings();
    const reg = new IndependentPivotRegistry(settings, 0.01);

    // An M5 structural turn much earlier (so usingCrossTf=true and ips.length > 0)
    reg.upsertPivot({
      timestampMs: 1_000_000,
      price: 2020,
      isHigh: true,
      tf: '5m',
      hasIP: true,
      fromBoxEdgeLock: false,
      isStructuralTurn: true,
    });

    // An M1-only sharp low after an M1 bear box (marked by boxDetector as isPreIP=true, lsSourceTfTag='')
    const buildSelfLsBox = () =>
      makeBox({
        id: 'm1_self_ls',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        top: 2010,
        bottom: 2008,
        t1Ms: 1_500_000,
        t2Ms: 1_560_000,
        shapeStartMs: 1_500_000,
        isPreIP: true,
        isLSBull: false,
        lsSourceTfTag: '',
        targetIPTimeMs: 1_620_000,
        targetIPIsHigh: false,
      });

    const buildEarlierBear = () =>
      makeBox({
        id: 'm1_origin_bear',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        t1Ms: 1_100_000,
        t2Ms: 1_160_000,
        shapeStartMs: 1_100_000,
      });

    const normalBox = buildSelfLsBox();
    const fastBox = buildSelfLsBox();

    processOriginAndLSBoxes({
      boxes: [buildEarlierBear(), normalBox],
      indepPivots: reg.getAll(),
      settings,
    });
    processOriginAndLSBoxes({
      boxes: [buildEarlierBear(), fastBox],
      indepPivots: reg.getAll(),
      settings,
      roleWorkspace: new RoleWorkspace(),
      fastSaturated: true,
    });

    const normalName = formatNodeName(buildNodeIdentity(normalBox, settings));
    const fastName = formatNodeName(buildNodeIdentity(fastBox, settings));

    expect(normalBox.isPreIP).toBe(true);
    expect(normalBox.rsTags).toContain('LS');
    expect(normalName).toBe('M1 ▼ LS');
    expect(fastBox.isPreIP).toBe(true);
    expect(fastBox.rsTags).toContain('LS');
    expect(fastName).toBe(normalName);
  });

  it('upgrades a self-TF LS box to LS(M5) when an M5 structural turn also matches it', () => {
    const settings = makeSettings();
    const reg = new IndependentPivotRegistry(settings, 0.01);

    reg.upsertPivot({
      timestampMs: 1_800_000,
      price: 1998,
      isHigh: false,
      tf: '5m',
      hasIP: true,
      fromBoxEdgeLock: false,
      isStructuralTurn: true,
    });

    const buildBox = () =>
      makeBox({
        id: 'm1_upgrade_ls',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        t1Ms: 1_500_000,
        t2Ms: 1_560_000,
        shapeStartMs: 1_500_000,
        isPreIP: true,
        isLSBull: false,
        lsSourceTfTag: '',
        targetIPTimeMs: 1_800_000,
        targetIPIsHigh: false,
      });

    const normalBox = buildBox();
    const fastBox = buildBox();

    processOriginAndLSBoxes({ boxes: [normalBox], indepPivots: reg.getAll(), settings });
    processOriginAndLSBoxes({
      boxes: [fastBox],
      indepPivots: reg.getAll(),
      settings,
      roleWorkspace: new RoleWorkspace(),
      fastSaturated: true,
    });

    expect(formatNodeName(buildNodeIdentity(normalBox, settings))).toBe('M1 ▼ LS(M5)');
    expect(formatNodeName(buildNodeIdentity(fastBox, settings))).toBe('M1 ▼ LS(M5)');
  });
});
