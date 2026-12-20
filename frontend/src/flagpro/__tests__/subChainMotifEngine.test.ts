import { describe, expect, it } from 'vitest';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import {
  describeMotifFa,
  matchesSubChainMotif,
  mineRecurringSubChains,
  resolveCoreRoleOfTarget,
  ruleSpecificityScore,
  upsertRuleSortedBySpecificity,
} from '../engine/subChainMotifEngine';
import {
  boxAllowedByZoneLock,
  collectZoneLockRequiredTfs,
  tradeAllowedByZoneLock,
} from '../engine/zoneLock';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  SubChainMotifSpec,
  ZoneFilterRule,
  ZoneLockSettings,
} from '../types';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const BASE_TS = 1_700_000_000_000;

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 200,
  lotSize: 0.01,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'fixed_2r',
  slModeOverride: 'atr_buffer',
};

function makeOutcome(mode: StopLossMode, hitTP: number): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1998,
    riskPrice: 2,
    riskPips: 20,
    hitTP,
    isClosed: true,
    exitTimeMs: BASE_TS + 300_000,
    exitPrice: hitTP > 0 ? 2000 + hitTP * 2 : 1998,
    standardR: hitTP > 0 ? hitTP : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: hitTP > 0 ? hitTP : -1,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: hitTP > 0 ? 0.1 : 1,
    scaleOutClosed: true,
    scaleOutExitTimeMs: BASE_TS + 300_000,
    beOnlyHitTP: hitTP,
    beOnlyClosed: true,
    beOnlyExitTimeMs: BASE_TS + 300_000,
    tpTimes: [BASE_TS + 60_000, hitTP >= 2 ? BASE_TS + 120_000 : 0, 0, 0],
    maeBeforeTp: [0.1, 0, 0, 0],
    stoppedOut: hitTP === 0,
  };
}

function makeSetupWithParents(params: {
  id: string;
  weekIdx: number;
  hitTP: number;
  parents: Array<{ tf: '1h' | '4h' | '1D' | '1W'; tfTag: string; role: string; aligned: boolean }>;
}): SimulatedTradeSetup {
  const entry = BASE_TS + params.weekIdx * WEEK_MS;
  const slModes = Object.fromEntries(
    STOP_LOSS_MODES_ORDER.map((m) => [m, makeOutcome(m, params.hitTP)])
  ) as Record<StopLossMode, SingleSlModeOutcome>;
  return {
    id: params.id,
    boxId: `box_${params.id}`,
    boxName: 'M1 ▲ Mouth(M5)',
    roleTag: 'Mouth-BU ⬅ M5',
    conciseRole: 'Mouth(M5)',
    originSourceTfTag: '',
    tf: '1m',
    tfTag: 'M1',
    isBuy: true,
    boxStartTimeMs: entry - 120_000,
    confirmTimeMs: entry - 60_000,
    entryTimeMs: entry,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1998,
    risk: 2,
    riskPips: 20,
    spreadPips: 1,
    tp1: 2002,
    tp2: 2004,
    tp3: 2006,
    tp4: 2008,
    tp1TimeMs: params.hitTP >= 1 ? entry + 60_000 : 0,
    tp2TimeMs: params.hitTP >= 2 ? entry + 120_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: params.hitTP,
    isClosed: true,
    exitTimeMs: entry + 180_000,
    realizedR: params.hitTP > 0 ? params.hitTP : -1,
    scaleOutAvgR: params.hitTP > 0 ? params.hitTP : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M1 ▲ Mouth(M5)',
    identity: {
      tf: '1m',
      tfTag: 'M1',
      roles: ['Mouth'],
      lsRefTfTag: '',
      originRefTfTag: '',
      dpRefTfTag: '',
      mouthParentTfTag: 'M5',
      swapSourceRole: '',
      swapGeneration: 0,
      isBullish: true,
    },
    slModes,
    passport: {
      boxTfTag: 'M1',
      primaryRole: 'M1 ▲ Mouth(M5)',
      shortChartTitle: 'M1 ▲ Mouth(M5)',
      descriptionFa: 'test',
      anchorIp: null,
      reactionCount: 0,
      reactions: [],
      evolutionChain: [],
      evolutionChainText: '',
      causalChainNodes: [],
      causalChainText: '',
      fractalParents: params.parents.map((p, idx) => ({
        boxId: `p_${idx}`,
        tf: p.tf,
        tfTag: p.tfTag,
        role: p.role,
        isBullish: p.aligned,
        aligned: p.aligned,
      })),
      fractalChainText: '',
      mtfAlignment: 'aligned',
      swapGeneration: 0,
      parentBoxId: '',
    },
    color: '#38bdf8',
  };
}

describe('A-01: subChainMotifEngine + ZoneLock sub-chain priority', () => {
  it('discovers recurring shared H1 aligned sub-chain across varying W1/D1 parents with strong positive CI95 & uplift', () => {
    const setups: SimulatedTradeSetup[] = [];
    const w1Roles = ['W1 ▲ Origin', 'W1 ▼ Flag', 'W1 ▲ LS', 'W1 ▼ RS'];
    const d1Roles = ['D1 ▲ Flag', 'D1 ▼ DP', 'D1 ▲ Swap1', 'D1 ▲ Origin'];

    // 20 winners inside H1 aligned (spread across 40 weeks), random W1/D1 parents: mean +1.4R
    // Using alternating +2R (TP2) and +1R (TP1) -> wait, under fixed_2r TP2=+2R, SL=-1R, TP1 if BE closed or wait:
    // Make 16 at +2R (hitTP=2) and 4 at -1R (hitTP=0) => (16*2 - 4)/20 = +1.4R exactly!
    for (let i = 0; i < 20; i++) {
      const hitTP = i % 5 === 4 ? 0 : 2;
      setups.push(
        makeSetupWithParents({
          id: `win_h1_${i}`,
          weekIdx: i * 2,
          hitTP,
          parents: [
            { tf: '1W', tfTag: 'W1', role: w1Roles[i % w1Roles.length], aligned: i % 2 === 0 },
            { tf: '1D', tfTag: 'D1', role: d1Roles[i % d1Roles.length], aligned: i % 3 === 0 },
            { tf: '1h', tfTag: 'H1', role: 'H1 ▲ Origin', aligned: true },
          ],
        })
      );
    }
    // 20 trades WITHOUT H1 aligned (counter H1) averaging -0.55R (17 SL -1R, 3 TP2 +2R => -11/20 = -0.55R)
    for (let i = 0; i < 20; i++) {
      const hitTP = i % 7 === 6 ? 2 : 0;
      setups.push(
        makeSetupWithParents({
          id: `loss_no_h1_${i}`,
          weekIdx: i * 2 + 1,
          hitTP,
          parents: [
            { tf: '1W', tfTag: 'W1', role: w1Roles[i % w1Roles.length], aligned: true },
            { tf: '1h', tfTag: 'H1', role: 'H1 ▼ Flag', aligned: false },
          ],
        })
      );
    }

    const hits = mineRecurringSubChains({
      pool: setups,
      moneyCfg: MONEY_CFG,
      lockedSlMode: 'atr_buffer',
      lockedExitModel: 'fixed_2r',
    });

    expect(hits.length).toBeGreaterThan(0);
    const topH1 = hits.find(
      (h) =>
        h.motif.parentConstraints?.some((c) => c.tfTag === 'H1' && c.aligned === true) &&
        !h.motif.parentConstraints?.some((c) => c.tfTag === 'W1' || c.tfTag === 'D1')
    );
    expect(topH1).toBeDefined();
    expect(topH1!.upliftMeanR).toBeGreaterThanOrEqual(0.15);
    expect(topH1!.ci95[0]).toBeGreaterThan(0);
    expect(topH1!.rule.requiredMotif).toBeDefined();
  });

  it('rejects H4/3-piece sub-chains via Occam razor shield when uplift < +0.15R', () => {
    const setups: SimulatedTradeSetup[] = [];
    // All 40 trades already average ~+1.4R; 20 of them have H4 aligned (+1.4R) and 20 lack H4 (+1.4R) -> uplift ~ 0R < 0.15R!
    for (let i = 0; i < 40; i++) {
      const hitTP = i % 5 === 4 ? 0 : 2;
      const parents =
        i % 2 === 0 ? [{ tf: '4h' as const, tfTag: 'H4', role: 'H4 ▲ Flag', aligned: true }] : [];
      setups.push(
        makeSetupWithParents({
          id: `flat_${i}`,
          weekIdx: i,
          hitTP,
          parents,
        })
      );
    }

    const hits = mineRecurringSubChains({
      pool: setups,
      moneyCfg: MONEY_CFG,
      lockedSlMode: 'atr_buffer',
      lockedExitModel: 'fixed_2r',
    });
    const h4Sub = hits.find((h) => h.motif.parentConstraints?.some((c) => c.tfTag === 'H4'));
    expect(h4Sub).toBeUndefined();
  });

  it('filters boxes and trades by requiredMotif in ZoneLock and includes parent TFs in collectZoneLockRequiredTfs', () => {
    const motif: SubChainMotifSpec = {
      id: 'motif_h1_aligned',
      labelFa: 'درون H1 هم‌جهت ⊃ M1 ▲ Mouth(M5)',
      parentConstraints: [{ tfTag: 'H1', aligned: true }],
    };
    const lock: ZoneLockSettings = {
      allowedTfs: ['M1'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'BUY',
      selectedZoneKeys: ['M1 ▲ Mouth(M5)'],
      grouping: 'exact',
      exitModel: 'fixed_2r',
      appliedAtMs: BASE_TS,
      rules: [
        {
          id: 'rule_subchain',
          allowedTfs: ['M1'],
          allowedHours: Array.from({ length: 24 }, (_, i) => i),
          side: 'BUY',
          selectedZoneKeys: ['M1 ▲ Mouth(M5)'],
          grouping: 'exact',
          requiredMotif: motif,
        },
      ],
    };

    expect(collectZoneLockRequiredTfs(lock)).toContain('1h');

    const goodTrade = makeSetupWithParents({
      id: 'good_tr',
      weekIdx: 0,
      hitTP: 2,
      parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Origin', aligned: true }],
    });
    const badTrade = makeSetupWithParents({
      id: 'bad_tr',
      weekIdx: 1,
      hitTP: 2,
      parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▼ Flag', aligned: false }],
    });
    expect(tradeAllowedByZoneLock(goodTrade, lock)).toBe(true);
    expect(tradeAllowedByZoneLock(badTrade, lock)).toBe(false);

    const baseBox: FlagBoxItem = {
      id: 'box_m1',
      boxName: 'M1 ▲ Mouth(M5)',
      tf: '1m',
      tfTag: 'M1',
      swingIdx: 0,
      t1Ms: BASE_TS,
      t2Ms: BASE_TS + 60_000,
      formationTimeMs: BASE_TS,
      confirmationTimeMs: BASE_TS + 60_000,
      topPivotTimeMs: BASE_TS,
      bottomPivotTimeMs: BASE_TS + 60_000,
      top: 2005,
      bottom: 2000,
      isMitigated: false,
      baseColor: '#38bdf8',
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
      conciseRoleTag: 'Mouth(M5)',
      fullChainRoleTag: 'Mouth(M5)',
      displayLabel: 'M1 ▲ Mouth(M5)',
      nodeTypeKey: 'M1 ▲ Mouth(M5)',
      drawColor: '#38bdf8',
      drawWidth: 1,
      drawStyle: 'solid',
      isMacro: false,
      hasTradeEntered: false,
      passesRoleFilter: true,
      passport: goodTrade.passport,
    };
    const wrongBox: FlagBoxItem = {
      ...baseBox,
      id: 'box_bad',
      passport: badTrade.passport,
    };
    expect(matchesSubChainMotif(goodTrade, motif)).toBe(true);
    expect(boxAllowedByZoneLock(baseBox, lock)).toBe(true);
    expect(boxAllowedByZoneLock(wrongBox, lock)).toBe(false);
    expect(DEFAULT_FLAGPRO_SETTINGS).toBeDefined();
  });

  it('upsertRuleSortedBySpecificity places more specific sub-chain rules at index 0 above general rules', () => {
    const generalRule: ZoneFilterRule = {
      id: 'gen_1',
      label: 'General M1 Mouth',
      allowedTfs: ['M1'],
      allowedHours: [8, 9, 10],
      side: 'BUY',
      selectedZoneKeys: ['M1 ▲ Mouth(M5)'],
      grouping: 'exact',
    };
    const subChainRule: ZoneFilterRule = {
      id: 'sub_1',
      label: 'SubChain H1',
      allowedTfs: ['M1'],
      allowedHours: [8, 9, 10],
      side: 'BUY',
      selectedZoneKeys: ['M1 ▲ Mouth(M5)'],
      grouping: 'exact',
      requiredMotif: {
        id: 'm1',
        labelFa: 'درون H1 هم‌جهت ⊃ M1 ▲ Mouth(M5)',
        parentConstraints: [{ tfTag: 'H1', aligned: true }],
      },
    };

    expect(ruleSpecificityScore(subChainRule)).toBeGreaterThan(ruleSpecificityScore(generalRule));
    const ordered = upsertRuleSortedBySpecificity([generalRule], subChainRule);
    expect(ordered.map((r) => r.id)).toEqual(['sub_1', 'gen_1']);
  });

  it('resolveCoreRoleOfTarget ignores bracketed source roles and applies fixed priority order', () => {
    const swapFromOrigin = {
      ...makeSetupWithParents({ id: 'swap_o', weekIdx: 0, hitTP: 2, parents: [] }),
      nodeTypeKey: 'M5 ▲ Swap1[Origin]',
      conciseRole: 'Swap1[Origin]',
      identity: undefined,
    } as SimulatedTradeSetup;
    expect(resolveCoreRoleOfTarget(swapFromOrigin)).toBe('Swap');

    const compositeOrigin = {
      ...makeSetupWithParents({ id: 'comp_o', weekIdx: 0, hitTP: 2, parents: [] }),
      nodeTypeKey: 'M5 ▲ LS(H1)/Origin(H4)/Mouth(H1)',
      conciseRole: 'LS(H1)/Origin(H4)/Mouth(H1)',
      identity: undefined,
    } as SimulatedTradeSetup;
    expect(resolveCoreRoleOfTarget(compositeOrigin)).toBe('Origin');

    const viaIdentity = {
      ...swapFromOrigin,
      identity: {
        roles: ['Mouth', 'DP'],
      },
    } as unknown as SimulatedTradeSetup;
    expect(resolveCoreRoleOfTarget(viaIdentity)).toBe('DP');

    const fallbackFlag = {
      ...swapFromOrigin,
      nodeTypeKey: 'M5 ▲ Flag',
      conciseRole: 'Flag',
    } as SimulatedTradeSetup;
    expect(resolveCoreRoleOfTarget(fallbackFlag)).toBe('Flag');
  });

  it('matches selfCoreRole and ancestorRoleContains (lineage and legacy causalChainNodes fallback) and ranks chained rules above base core-role rules', () => {
    const baseTrade = makeSetupWithParents({
      id: 't_anc',
      weekIdx: 0,
      hitTP: 2,
      parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Origin', aligned: true }],
    });
    const withLineage: SimulatedTradeSetup = {
      ...baseTrade,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      identity: undefined,
      passport: {
        ...baseTrade.passport!,
        lineage: {
          ancestors: [{ roles: ['LS(H1)'] }],
        } as never,
        causalChainNodes: ['M15 ▲ DP', 'M5 ▲ Origin(H4)'],
      },
    };
    const withLegacyOnly: SimulatedTradeSetup = {
      ...baseTrade,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      identity: undefined,
      passport: {
        ...baseTrade.passport!,
        lineage: undefined,
        causalChainNodes: ['H1 ▲ LS(H4)', 'M5 ▲ Swap1[LS]', 'M5 ▲ Origin(H4)'],
      },
    };

    const motif: SubChainMotifSpec = {
      id: 'm_core_anc',
      labelFa: 'origin with LS ancestor',
      selfCoreRole: 'Origin',
      ancestorRoleContains: 'LS',
    };
    expect(matchesSubChainMotif(withLineage, motif)).toBe(true);
    // Lineage takes precedence over legacy causalChainNodes when defined
    expect(matchesSubChainMotif(withLineage, { ...motif, ancestorRoleContains: 'DP' })).toBe(false);
    // Legacy fallback ignores the node itself (last element) and strips brackets
    expect(matchesSubChainMotif(withLegacyOnly, motif)).toBe(true);
    expect(matchesSubChainMotif(withLegacyOnly, { ...motif, ancestorRoleContains: 'Origin' })).toBe(false);
    expect(describeMotifFa('M5 ▲ Origin', motif)).toContain('جد علّی[LS]');

    const baseCoreRule: ZoneFilterRule = {
      id: 'base_core',
      allowedTfs: ['M5'],
      allowedHours: [10],
      side: 'BUY',
      selectedZoneKeys: [],
      grouping: 'tf_role_family',
      requiredMotif: {
        id: 'c_base',
        labelFa: 'M5 ▲ Origin',
        selfCoreRole: 'Origin',
      },
    };
    const chainedCoreRule: ZoneFilterRule = {
      id: 'chained_core',
      allowedTfs: ['M5'],
      allowedHours: [10],
      side: 'BUY',
      selectedZoneKeys: [],
      grouping: 'tf_role_family',
      requiredMotif: {
        id: 'c_chain',
        labelFa: 'درون H1 هم‌جهت ⊃ M5 ▲ Origin',
        selfCoreRole: 'Origin',
        parentConstraints: [{ tfTag: 'H1', aligned: true }],
      },
    };
    expect(ruleSpecificityScore(baseCoreRule)).toBe(2);
    expect(ruleSpecificityScore(chainedCoreRule)).toBeGreaterThan(ruleSpecificityScore(baseCoreRule));
    const ordered = upsertRuleSortedBySpecificity([baseCoreRule], chainedCoreRule);
    expect(ordered.map((r) => r.id)).toEqual(['chained_core', 'base_core']);
  });
});
