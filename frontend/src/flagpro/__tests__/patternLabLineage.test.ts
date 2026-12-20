import { describe, expect, it } from 'vitest';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagBoxItem } from '../types';

function makeBox(overrides: Partial<FlagBoxItem> & { id: string }): FlagBoxItem {
  return {
    boxName: overrides.id,
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 0,
    t1Ms: 1_000_000,
    t2Ms: 2_000_000,
    formationTimeMs: 1_000_000,
    confirmationTimeMs: 1_100_000,
    topPivotTimeMs: 1_000_000,
    bottomPivotTimeMs: 1_050_000,
    top: 2002,
    bottom: 1998,
    isMitigated: false,
    baseColor: '#00e676',
    isBull: true,
    isOrigin: false,
    isLS: false,
    isBOFlag: false,
    isSwap: false,
    rsTags: [],
    conciseRoleTag: 'Flag',
    displayLabel: 'M5 ▲ Flag',
    nodeTypeKey: 'M5 ▲ Flag',
    ...overrides,
  } as unknown as FlagBoxItem;
}

describe('PL-07: decision-time versioned structural lineage on BoxNodePassport', () => {
  it('records 3-generation swap ancestry with edge kind, knownAtMs separate from formation, and preserves display text', () => {
    const gen0 = makeBox({
      id: 'g0',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isOInner: true,
      originSourceTfTag: 'H4',
      formationTimeMs: 1000,
      confirmationTimeMs: 1200,
      conciseRoleTag: 'Origin(H4)',
    });
    const gen1 = makeBox({
      id: 'g1',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Origin',
      swapParentBoxId: 'g0',
      formationTimeMs: 2000,
      confirmationTimeMs: 2200,
      swapBreakTimeMs: 2500,
    });
    const gen2 = makeBox({
      id: 'g2',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Swap',
      swapParentBoxId: 'g1',
      formationTimeMs: 3000,
      confirmationTimeMs: 3200,
      swapBreakTimeMs: 3600,
    });

    const settings = { ...DEFAULT_FLAGPRO_SETTINGS };
    buildBoxPassportsAndChains({
      activeBoxes: [gen2],
      allComputedBoxes: [gen0, gen1, gen2],
      settings,
      digits: 2,
      decisionTimeMs: 4000,
    } as any);

    const lineage = (gen2.passport as any)?.lineage;
    expect(lineage).toBeDefined();
    expect(lineage.version).toBe(1);
    expect(lineage.decisionTimeMs).toBe(4000);
    expect(lineage.complete).toBe(true);
    expect(lineage.cycleDetected).toBe(false);
    expect(lineage.self.nodeId).toBe('g2');
    expect(lineage.self.swapGeneration).toBe(2);
    expect(lineage.self.knownAtMs).toBe(3600);
    expect(lineage.ancestors).toHaveLength(2);
    expect(lineage.ancestors[0].nodeId).toBe('g1');
    expect(lineage.ancestors[0].edgeFromChild).toBe('swap_parent');
    expect(lineage.ancestors[0].knownAtMs).toBe(2500);
    expect(lineage.ancestors[1].nodeId).toBe('g0');
    expect(lineage.ancestors[1].roles).toContain('Origin');
    expect(lineage.ancestors[1].refTfs).toContain('H4');

    // Legacy label & causalChainText stay intact
    expect(gen2.passport?.causalChainText).toContain('➔');
  });

  it('flags missing parent as incomplete and detects cycles safely', () => {
    const missingParent = makeBox({
      id: 'orphan',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'does_not_exist',
      swapBreakTimeMs: 2000,
    });
    buildBoxPassportsAndChains({
      activeBoxes: [missingParent],
      allComputedBoxes: [missingParent],
      settings: { ...DEFAULT_FLAGPRO_SETTINGS },
      digits: 2,
    });
    const orphanLineage = (missingParent.passport as any)?.lineage;
    expect(orphanLineage?.complete).toBe(false);
    expect(orphanLineage?.cycleDetected).toBe(false);

    // Cycle: cycA <-> cycB
    const cycA = makeBox({
      id: 'cycA',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Swap',
      swapParentBoxId: 'cycB',
      swapBreakTimeMs: 2000,
    });
    const cycB = makeBox({
      id: 'cycB',
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Swap',
      swapParentBoxId: 'cycA',
      swapBreakTimeMs: 2100,
    });
    buildBoxPassportsAndChains({
      activeBoxes: [cycA],
      allComputedBoxes: [cycA, cycB],
      settings: { ...DEFAULT_FLAGPRO_SETTINGS },
      digits: 2,
    });
    const cycLineage = (cycA.passport as any)?.lineage;
    expect(cycLineage?.cycleDetected).toBe(true);
    expect(cycLineage?.complete).toBe(false);
  });

  it('excludes evolution/ancestry facts not yet known at decisionTimeMs', () => {
    const p = makeBox({
      id: 'p_early',
      isOInner: true,
      originSourceTfTag: 'H1',
      formationTimeMs: 1000,
      confirmationTimeMs: 1200,
    });
    const child = makeBox({
      id: 'c_mid',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Origin',
      swapParentBoxId: 'p_early',
      formationTimeMs: 2000,
      confirmationTimeMs: 2200,
      swapBreakTimeMs: 5000, // known AFTER decisionTimeMs = 3000!
    });
    buildBoxPassportsAndChains({
      activeBoxes: [child],
      allComputedBoxes: [p, child],
      settings: { ...DEFAULT_FLAGPRO_SETTINGS },
      digits: 2,
      decisionTimeMs: 3000,
    } as any);

    const lineage = (child.passport as any)?.lineage;
    expect(lineage).toBeDefined();
    expect(lineage.decisionTimeMs).toBe(3000);
    // Because swapBreakTimeMs (5000) > decisionTimeMs (3000), that edge is NOT known at decision time
    expect(lineage.ancestors).toHaveLength(0);
    expect(lineage.complete).toBe(false);
  });
});
