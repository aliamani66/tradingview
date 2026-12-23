import { describe, expect, it } from 'vitest';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';
import {
  buildBoxScaleHierarchy,
  discoverInnerReactionNodesForParent,
} from '../engine/scaleHierarchyEngine';

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b',
    boxName: partial.boxName ?? 'b',
    tf: partial.tf ?? '1h',
    tfTag: partial.tfTag ?? 'H1',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? 1_000_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 1_000_000,
    t2Ms: partial.t2Ms ?? 4_600_000,
    formationTimeMs: partial.formationTimeMs ?? 4_600_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 8_200_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? 4_600_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? 1_000_000,
    top: partial.top ?? 2050,
    bottom: partial.bottom ?? 2000,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#22c55e',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? true,
    isPreIP: partial.isPreIP ?? false,
    isLSBull: partial.isLSBull ?? false,
    lsSourceTfTag: partial.lsSourceTfTag ?? '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: partial.isBOFlag ?? false,
    isRSBull: partial.isRSBull ?? false,
    isOInner: partial.isOInner ?? false,
    isOInnerBull: partial.isOInnerBull ?? false,
    originSourceTfTag: partial.originSourceTfTag ?? '',
    isSwap: partial.isSwap ?? false,
    isSwapBull: partial.isSwapBull ?? false,
    swapSourceRole: partial.swapSourceRole ?? '',
    swapBreakTimeMs: 0,
    rsTags: partial.rsTags ? [...partial.rsTags] : [],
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

describe('P2-14: Nested Scale hierarchy (Scale 1 / Scale 2 / Scale 3 with empty-TF skip)', () => {
  it('assigns Scale1=H1, Scale2=M15, Scale3=M5 when M5 is inside M15 inside H1', () => {
    const h1 = makeBox({
      id: 'h1',
      tf: '1h',
      tfTag: 'H1',
      top: 2050,
      bottom: 2000,
      t1Ms: 1_000_000,
      confirmationTimeMs: 10_000_000,
    });
    const m15 = makeBox({
      id: 'm15',
      tf: '15m',
      tfTag: 'M15',
      top: 2030,
      bottom: 2010,
      t1Ms: 3_000_000,
      confirmationTimeMs: 6_000_000,
    });
    const m5 = makeBox({
      id: 'm5',
      tf: '5m',
      tfTag: 'M5',
      top: 2022,
      bottom: 2014,
      t1Ms: 3_500_000,
      confirmationTimeMs: 5_000_000,
    });

    const hier = buildBoxScaleHierarchy(h1, [h1, m15, m5], 12_000_000);
    expect(hier.levels.map((l) => `Scale${l.scale}=${l.tfTag}`)).toEqual([
      'Scale1=H1',
      'Scale2=M15',
      'Scale3=M5',
    ]);
  });

  it('skips empty M5 and assigns Scale1=H1, Scale2=M15, Scale3=M1 when M1 is inside M15', () => {
    const h1 = makeBox({
      id: 'h1',
      tf: '1h',
      tfTag: 'H1',
      top: 2050,
      bottom: 2000,
      t1Ms: 1_000_000,
      confirmationTimeMs: 10_000_000,
    });
    const m15 = makeBox({
      id: 'm15',
      tf: '15m',
      tfTag: 'M15',
      top: 2030,
      bottom: 2010,
      t1Ms: 3_000_000,
      confirmationTimeMs: 6_000_000,
    });
    const m1 = makeBox({
      id: 'm1',
      tf: '1m',
      tfTag: 'M1',
      top: 2021,
      bottom: 2016,
      t1Ms: 4_000_000,
      confirmationTimeMs: 4_600_000,
    });

    const hier = buildBoxScaleHierarchy(h1, [h1, m15, m1], 12_000_000);
    expect(hier.levels.map((l) => `Scale${l.scale}=${l.tfTag}`)).toEqual([
      'Scale1=H1',
      'Scale2=M15',
      'Scale3=M1',
    ]);
  });

  it('skips empty H4 and assigns Scale1=D1, Scale2=H1, and enforces no look-ahead at asOfTimeMs', () => {
    const d1 = makeBox({
      id: 'd1',
      tf: '1D',
      tfTag: 'D1',
      top: 2100,
      bottom: 2000,
      t1Ms: 1_000_000,
      confirmationTimeMs: 90_000_000,
    });
    const h1Past = makeBox({
      id: 'h1_past',
      tf: '1h',
      tfTag: 'H1',
      top: 2040,
      bottom: 2015,
      t1Ms: 20_000_000,
      confirmationTimeMs: 30_000_000,
    });
    const m15Future = makeBox({
      id: 'm15_future',
      tf: '15m',
      tfTag: 'M15',
      top: 2030,
      bottom: 2020,
      t1Ms: 25_000_000,
      confirmationTimeMs: 120_000_000, // after asOfTimeMs!
    });

    const hier = buildBoxScaleHierarchy(d1, [d1, h1Past, m15Future], 95_000_000);
    expect(hier.levels.map((l) => `Scale${l.scale}=${l.tfTag}`)).toEqual([
      'Scale1=D1',
      'Scale2=H1',
    ]);
  });
});

describe('P2-15: discoverInnerReactionNodesForParent (1-2 live non-LS reaction nodes)', () => {
  it('picks the 2 live Origin and RS/Swap nodes inside confirmed H1 ▲, skipping LS-only and mitigated nodes', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS };
    const h1 = makeBox({
      id: 'h1_parent',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2060,
      bottom: 2000,
      t1Ms: 1_000_000,
      confirmationTimeMs: 10_000_000,
      isMitigated: false,
    });

    // Pure LS inside H1 (must be excluded)
    const lsOnly = makeBox({
      id: 'm15_ls_only',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      isPreIP: true,
      isLSBull: true,
      top: 2025,
      bottom: 2015,
      t1Ms: 2_000_000,
      confirmationTimeMs: 4_000_000,
    });

    // Mitigated node inside H1 (must be excluded)
    const deadNode = makeBox({
      id: 'm15_dead',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      isMitigated: true,
      mitigationTimeMs: 9_000_000,
      top: 2035,
      bottom: 2025,
      t1Ms: 2_500_000,
      confirmationTimeMs: 5_000_000,
    });

    // Live Origin near bottom of H1
    const liveOrigin = makeBox({
      id: 'm15_live_origin',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      top: 2014,
      bottom: 2004,
      t1Ms: 3_000_000,
      confirmationTimeMs: 5_500_000,
    });

    // Live RS/Swap in upper half of H1 (non-overlapping with liveOrigin)
    const liveRsSwap = makeBox({
      id: 'm15_live_rs_swap',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      isBOFlag: true,
      isRSBull: true,
      isSwap: true,
      isSwapBull: true,
      top: 2052,
      bottom: 2040,
      t1Ms: 4_000_000,
      confirmationTimeMs: 6_500_000,
    });

    const pool = [h1, lsOnly, deadNode, liveOrigin, liveRsSwap];
    const hier = buildBoxScaleHierarchy(h1, pool, 12_000_000);
    const picked = discoverInnerReactionNodesForParent({
      rootBox: h1,
      hierarchy: hier,
      candidatePool: pool,
      settings,
      asOfTimeMs: 12_000_000,
    });

    expect(picked.map((b) => b.id).sort()).toEqual(['m15_live_origin', 'm15_live_rs_swap']);
    expect(picked.some((b) => b.id === 'm15_ls_only')).toBe(false);
    expect(picked.some((b) => b.id === 'm15_dead')).toBe(false);
  });
});
