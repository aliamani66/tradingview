import { describe, it, expect, afterEach } from 'vitest';
import {
  sanitizeValidationConfig,
  loadValidationConfig,
  LS_VALIDATION_LAB_CONFIG_KEY,
  resolveTradeExitMs,
  purgeTrainingSetups,
} from '../dashboard/validationLab';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';

function makeSlOutcome(
  mode: StopLossMode,
  hitTP: number,
  isClosed: boolean,
  exitTimeMs: number
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 50,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: 2000,
    standardR: hitTP > 0 ? hitTP : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: isClosed ? (hitTP > 0 ? 1 : -1) : 0,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
    tpTimes: [exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs],
  };
}

function makeSetup(
  id: string,
  entryTimeMs: number,
  perMode: Partial<Record<StopLossMode, { hitTP: number; isClosed: boolean; exitTimeMs: number }>> = {}
): SimulatedTradeSetup {
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const spec = perMode[m] ?? { hitTP: 2, isClosed: true, exitTimeMs: entryTimeMs + 600_000 };
    slModes[m] = makeSlOutcome(m, spec.hitTP, spec.isClosed, spec.exitTimeMs);
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: entryTimeMs + 300_000,
    tp2TimeMs: entryTimeMs + 600_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: entryTimeMs + 600_000,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M5 Origin(H4) BU',
    slModes,
    color: '#00e676',
  } as SimulatedTradeSetup;
}

afterEach(() => {
  try {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } catch {
    /* ignore */
  }
});

describe('sanitizeValidationConfig', () => {
  it('clamps NaN, negatives and kFolds < 2', () => {
    const cfg = sanitizeValidationConfig({
      trainDays: NaN,
      stepDays: -5,
      kFolds: 0,
      embargoHours: -3,
      minTrainPf: 'not-a-number',
    });
    expect(cfg.trainDays).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(cfg.trainDays)).toBe(true);
    expect(cfg.stepDays).toBeGreaterThanOrEqual(1);
    expect(cfg.kFolds).toBe(2);
    expect(cfg.embargoHours).toBe(0);
    expect(Number.isFinite(cfg.minTrainPf)).toBe(true);
  });

  it('returns defaults for null / garbage input', () => {
    expect(sanitizeValidationConfig(null)).toEqual(sanitizeValidationConfig(undefined));
    expect(sanitizeValidationConfig('junk').kFolds).toBeGreaterThanOrEqual(2);
  });

  it('loadValidationConfig falls back to defaults on corrupt localStorage JSON', () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (k === LS_VALIDATION_LAB_CONFIG_KEY ? '{broken json' : null),
      setItem: () => {},
    };
    const cfg = loadValidationConfig();
    expect(cfg).toEqual(sanitizeValidationConfig(undefined));
  });

  it('loadValidationConfig reads sanitized stored config', () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) =>
        k === LS_VALIDATION_LAB_CONFIG_KEY ? JSON.stringify({ kFolds: 4, trainDays: 30 }) : null,
      setItem: () => {},
    };
    const cfg = loadValidationConfig();
    expect(cfg.kFolds).toBe(4);
    expect(cfg.trainDays).toBe(30);
  });
});

describe('resolveTradeExitMs', () => {
  const exitModel = 'fixed_2r' as const;
  const slMode: StopLossMode = 'fixed_pips';

  it('pure_zones: returns the effective exit ms for closed trade', () => {
    const t = makeSetup('a', 1000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 2500 },
    });
    expect(resolveTradeExitMs(t, 'pure_zones', slMode, exitModel)).toBe(2500);
  });

  it('pure_zones: Infinity for open/unresolved trade', () => {
    const t = makeSetup('b', 1000, {
      fixed_pips: { hitTP: 0, isClosed: false, exitTimeMs: 0 },
    });
    expect(resolveTradeExitMs(t, 'pure_zones', slMode, exitModel)).toBe(Infinity);
  });

  it('smart_analyzer: max exit across all 4 SL modes', () => {
    const t = makeSetup('c', 1000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 1600 },
      atr_buffer: { hitTP: 2, isClosed: true, exitTimeMs: 3200 },
      pure_atr: { hitTP: 2, isClosed: true, exitTimeMs: 2000 },
      box_percent: { hitTP: 2, isClosed: true, exitTimeMs: 1800 },
    });
    expect(resolveTradeExitMs(t, 'smart_analyzer', slMode, exitModel)).toBe(3200);
  });

  it('smart_analyzer: Infinity if any track is open', () => {
    const t = makeSetup('d', 1000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 1600 },
      pure_atr: { hitTP: 0, isClosed: false, exitTimeMs: 0 },
    });
    expect(resolveTradeExitMs(t, 'smart_analyzer', slMode, exitModel)).toBe(Infinity);
  });
});

describe('purgeTrainingSetups walk_forward', () => {
  const testStart = 100_000;
  const testEnd = 200_000;
  const base = {
    trainStartMs: 0,
    testStartMs: testStart,
    testEndMs: testEnd,
    kind: 'walk_forward' as const,
    selectionMode: 'pure_zones' as const,
    slMode: 'fixed_pips' as StopLossMode,
    exitModel: 'fixed_2r' as const,
  };

  function makePool() {
    const earlyClosed = makeSetup('early_closed', 10_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 50_000 },
    });
    const earlyLeak = makeSetup('early_leak', 10_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 150_000 },
    });
    const earlyOpen = makeSetup('early_open', 10_000, {
      fixed_pips: { hitTP: 0, isClosed: false, exitTimeMs: 0 },
    });
    const testTrade = makeSetup('test_trade', 150_000);
    return [earlyClosed, earlyLeak, earlyOpen, testTrade];
  }

  it('purges leaking/open train trades, keeps earlier closed, test slice correct', () => {
    const pool = makePool();
    const res = purgeTrainingSetups({ ...base, pool });
    expect(res.train.map((t) => t.id)).toEqual(['early_closed']);
    expect(res.test.map((t) => t.id)).toEqual(['test_trade']);
    expect(res.purgedCount).toBe(2);
  });
});

describe('purgeTrainingSetups purged_kfold', () => {
  const testStart = 100_000;
  const testEnd = 200_000;
  const embargoMs = 50_000;
  const base = {
    trainStartMs: 0,
    testStartMs: testStart,
    testEndMs: testEnd,
    kind: 'purged_kfold' as const,
    embargoMs,
    selectionMode: 'pure_zones' as const,
    slMode: 'fixed_pips' as StopLossMode,
    exitModel: 'fixed_2r' as const,
  };

  function makePool() {
    const beforeClosed = makeSetup('before_closed', 10_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 50_000 },
    });
    const beforeLeak = makeSetup('before_leak', 10_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 150_000 },
    });
    const beforeOpen = makeSetup('before_open', 10_000, {
      fixed_pips: { hitTP: 0, isClosed: false, exitTimeMs: 0 },
    });
    const testTrade = makeSetup('test_trade', 150_000);
    const afterEmbargo = makeSetup('after_embargo', 260_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: 320_000 },
    });
    const insideEmbargo = makeSetup('inside_embargo', testEnd + 20_000, {
      fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: testEnd + 40_000 },
    });
    return [beforeClosed, beforeLeak, beforeOpen, testTrade, afterEmbargo, insideEmbargo];
  }

  it('keeps non-overlapping trades before AND after window; purges overlap + embargo', () => {
    const pool = makePool();
    const res = purgeTrainingSetups({ ...base, pool });
    expect(res.train.map((t) => t.id)).toEqual(['before_closed', 'after_embargo']);
    expect(res.test.map((t) => t.id)).toEqual(['test_trade']);
    // before_leak + before_open + inside_embargo
    expect(res.purgedCount).toBe(3);
  });
});
