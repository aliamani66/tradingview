import { describe, expect, it } from 'vitest';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';
import { assignMouthReactionBoxes } from '../engine/mouthEngine';
import {
  buildNodeIdentity,
  createIdentityTemplateCache,
  formatNodeName,
  resolveCachedNodeIdentity,
} from '../engine/nodeIdentity';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b',
    boxName: partial.boxName ?? 'b',
    tf: partial.tf ?? '15m',
    tfTag: partial.tfTag ?? 'M15',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? 1_000_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 1_000_000,
    t2Ms: partial.t2Ms ?? 1_900_000,
    formationTimeMs: partial.formationTimeMs ?? 1_900_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 2_000_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? 1_000_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? 1_900_000,
    top: partial.top ?? 2020,
    bottom: partial.bottom ?? 2015,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#ef4444',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? false,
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

describe('P2-08: assignMouthReactionBoxes', () => {
  it('tags a subsequent M15 ▼ box reacting to M5 ▼ Mouth(H4) with reactedToMouthParentTfTag=H4 and enforces causality', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS };

    const h4Parent = makeBox({
      id: 'h4_bear',
      tf: '4h',
      tfTag: 'H4',
      isBullish: false,
      top: 2050,
      bottom: 2020,
      t1Ms: 1_000_000,
      t2Ms: 15_000_000,
      formationTimeMs: 15_000_000,
      confirmationTimeMs: 16_000_000,
    });

    const m5Mouth = makeBox({
      id: 'm5_mouth',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2021,
      bottom: 2019,
      t1Ms: 15_500_000,
      t2Ms: 15_800_000,
      formationTimeMs: 15_800_000,
      confirmationTimeMs: 16_100_000,
      mouthLinks: [
        {
          parentBoxId: 'h4_bear',
          parentTf: '4h',
          parentTfTag: 'H4',
          edge: 'bottom',
          edgePrice: 2020,
          breakDir: 'down',
          breakTimeMs: 16_000_000,
        },
      ],
    });

    // Subsequent M15 ▼ formed AFTER M5 mouth confirmation whose top touches M5 mouth [2019..2021]
    const m15After = makeBox({
      id: 'm15_after_mouth',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 2020.5,
      bottom: 2014,
      t1Ms: 17_000_000,
      t2Ms: 17_900_000,
      formationTimeMs: 17_900_000,
      confirmationTimeMs: 18_800_000,
    });

    // Causal check: an M15 ▼ formed BEFORE M5 mouth was confirmed must NOT get MouthRx
    const m15Before = makeBox({
      id: 'm15_before_mouth',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 2020.5,
      bottom: 2014,
      t1Ms: 15_000_000,
      t2Ms: 15_900_000,
      formationTimeMs: 15_900_000,
      confirmationTimeMs: 16_000_000,
    });

    const matched = assignMouthReactionBoxes({
      mouthBoxes: [m5Mouth],
      allBoxes: [h4Parent, m5Mouth, m15After, m15Before],
      settings,
    });

    // M5 stays Mouth(H4) itself, NOT MouthRx
    expect(m5Mouth.mouthLinks?.[0]?.parentTfTag).toBe('H4');
    expect(m5Mouth.reactedToMouthParentTfTag).toBeUndefined();

    // M15 after mouth gets MouthRx(H4)
    expect(m15After.reactedToMouthParentTfTag).toBe('H4');
    expect(m15After.reactedToMouthBoxId).toBe('m5_mouth');
    expect(matched.map((b) => b.id)).toEqual(['m15_after_mouth']);

    // M15 formed before mouth confirmation does NOT get MouthRx
    expect(m15Before.reactedToMouthParentTfTag).toBeUndefined();
  });
});

describe('P2-09: MouthRx in NodeIdentity, template cache, and Persian passport', () => {
  it('formats MouthRx(H4) in nodeTypeKey, matches IdentityTemplateCache, and writes Persian passport description', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS };

    const m5Mouth = makeBox({
      id: 'm5_mouth',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2021,
      bottom: 2019,
      t1Ms: 15_500_000,
      t2Ms: 15_800_000,
      formationTimeMs: 15_800_000,
      confirmationTimeMs: 16_100_000,
      mouthLinks: [
        {
          parentBoxId: 'h4_bear',
          parentTf: '4h',
          parentTfTag: 'H4',
          edge: 'bottom',
          edgePrice: 2020,
          breakDir: 'down',
          breakTimeMs: 16_000_000,
        },
      ],
    });

    const m15After = makeBox({
      id: 'm15_after',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 2020.5,
      bottom: 2014,
      t1Ms: 17_000_000,
      t2Ms: 17_900_000,
      formationTimeMs: 17_900_000,
      confirmationTimeMs: 18_800_000,
    });

    assignMouthReactionBoxes({
      mouthBoxes: [m5Mouth],
      allBoxes: [m5Mouth, m15After],
      settings,
    });

    const directId = buildNodeIdentity(m15After, settings);
    const cache = createIdentityTemplateCache();
    const cachedTpl = resolveCachedNodeIdentity(m15After, settings, 0, cache);

    expect(formatNodeName(directId)).toBe('M15 ▼ MouthRx(H4)');
    expect(cachedTpl.nodeTypeKey).toBe('M15 ▼ MouthRx(H4)');

    buildBoxPassportsAndChains({
      activeBoxes: [m15After],
      allComputedBoxes: [m5Mouth, m15After],
      settings,
      digits: 2,
    });

    expect(m15After.nodeTypeKey).toContain('MouthRx(H4)');
    expect(m15After.passport?.descriptionFa).toContain('واکنش به دهانه');
  });
});
