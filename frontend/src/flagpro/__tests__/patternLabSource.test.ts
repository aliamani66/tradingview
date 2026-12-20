import { describe, expect, it } from 'vitest';
import { mapRunSummary, type StoredRun } from '../backtest/backtestApi';
import { runToSnapshot } from '../dashboard/dataSource';
import type { BacktestTrade } from '../backtest/tradePass';

const sourceModules = import.meta.glob('../dashboard/patternLab/source.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function makeTrade(overrides: Partial<BacktestTrade> = {}): BacktestTrade {
  return {
    id: 'tr_1',
    boxId: 'box_1',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    entryPrice: 2000,
    entryTimeMs: 1700000000000,
    departureTimeMs: 1699999000000,
    boxTop: 2002,
    boxBottom: 1998,
    boxMid: 2000,
    boxCreatedMs: 1699990000000,
    nodeTypeKey: 'M5 ▲ Origin(H4)',
    conciseRole: 'Origin(H4)',
    slModes: {
      fixed_pips: {
        slPrice: 1995,
        riskPrice: 5,
        riskPips: 50,
        fixedR: 2,
        fixedIsClosed: true,
        fixedExitTimeMs: 1700003600000,
        fixedOutcomeLabel: 'Win',
        scaleOutR: 1.5,
        scaleOutClosed: true,
        scaleOutExitTimeMs: 1700003600000,
        scaleOutHitTP: 2,
        scaleOutOutcomeLabel: 'Win',
        beOnlyR: 1.5,
        beOnlyClosed: true,
        beOnlyExitTimeMs: 1700003600000,
        beOnlyOutcomeLabel: 'Win',
        maxHitTP: 2,
        maeR: 0.2,
        mfeR: 2.1,
      },
      atr_buffer: {
        slPrice: 1995,
        riskPrice: 5,
        riskPips: 50,
        fixedR: 2,
        fixedIsClosed: true,
        fixedExitTimeMs: 1700003600000,
        fixedOutcomeLabel: 'Win',
        scaleOutR: 1.5,
        scaleOutClosed: true,
        scaleOutExitTimeMs: 1700003600000,
        scaleOutHitTP: 2,
        scaleOutOutcomeLabel: 'Win',
        beOnlyR: 1.5,
        beOnlyClosed: true,
        beOnlyExitTimeMs: 1700003600000,
        beOnlyOutcomeLabel: 'Win',
        maxHitTP: 2,
        maeR: 0.2,
        mfeR: 2.1,
      },
      pure_atr: {
        slPrice: 1995,
        riskPrice: 5,
        riskPips: 50,
        fixedR: 2,
        fixedIsClosed: true,
        fixedExitTimeMs: 1700003600000,
        fixedOutcomeLabel: 'Win',
        scaleOutR: 1.5,
        scaleOutClosed: true,
        scaleOutExitTimeMs: 1700003600000,
        scaleOutHitTP: 2,
        scaleOutOutcomeLabel: 'Win',
        beOnlyR: 1.5,
        beOnlyClosed: true,
        beOnlyExitTimeMs: 1700003600000,
        beOnlyOutcomeLabel: 'Win',
        maxHitTP: 2,
        maeR: 0.2,
        mfeR: 2.1,
      },
      box_percent: {
        slPrice: 1995,
        riskPrice: 5,
        riskPips: 50,
        fixedR: 2,
        fixedIsClosed: true,
        fixedExitTimeMs: 1700003600000,
        fixedOutcomeLabel: 'Win',
        scaleOutR: 1.5,
        scaleOutClosed: true,
        scaleOutExitTimeMs: 1700003600000,
        scaleOutHitTP: 2,
        scaleOutOutcomeLabel: 'Win',
        beOnlyR: 1.5,
        beOnlyClosed: true,
        beOnlyExitTimeMs: 1700003600000,
        beOnlyOutcomeLabel: 'Win',
        maxHitTP: 2,
        maeR: 0.2,
        mfeR: 2.1,
      },
    },
    ...overrides,
  } as BacktestTrade;
}

function makeRun(overrides: Partial<StoredRun> = {}): StoredRun {
  return {
    id: 'run_A',
    symbol: 'XAUUSD',
    fromMs: 1699900000000,
    toMs: 1702000000000,
    stepSec: 60,
    spreadPips: 0.8,
    htfAlignment: 'ny_close',
    tradesCount: 1,
    createdAtMs: 1702000001000,
    status: 'completed',
    rawStatus: 'completed',
    completedUntilMs: 1702000000000,
    chunksDone: 2,
    chunksTotal: 2,
    meta: { engineVersion: 2, digits: 2, pointSize: 0.01, gaps: [] },
    trades: [makeTrade()],
    ...overrides,
  } as StoredRun;
}

describe('PL-03: Pattern Lab source validation, rawStatus guard, and load race protection', () => {
  it('preserves rawStatus in mapRunSummary without changing legacy completed fallback', () => {
    const unknown = mapRunSummary({
      id: 'run_unknown',
      symbol: 'EURUSD',
      from_ms: 1000,
      to_ms: 2000,
      spread_pips: 0.8,
      status: 'mystery_state',
    });
    expect(unknown.status).toBe('completed');
    expect(unknown.rawStatus).toBe('mystery_state');

    const missing = mapRunSummary({
      id: 'run_missing',
      symbol: 'EURUSD',
      from_ms: 1000,
      to_ms: 2000,
      spread_pips: 0.8,
    });
    expect(missing.status).toBe('completed');
    expect(missing.rawStatus).toBeUndefined();
  });

  it('blocks unknown rawStatus, partial meta, incomplete chunks, live source, empty data, and stale completions', () => {
    const mod = sourceModules['../dashboard/patternLab/source.ts'];
    expect(mod?.buildLabSource).toBeTypeOf('function');

    // Valid completed run
    const goodRun = makeRun();
    const goodSnap = runToSnapshot(goodRun);
    const okRes = mod!.buildLabSource({
      run: goodRun,
      rawSnapshot: goodSnap,
      sourceKind: 'run',
      loadGeneration: 3,
      requestId: 'req-3',
      activeRunId: 'run_A',
      activeLoadGeneration: 3,
    });
    expect(okRes.canStart).toBe(true);
    expect(okRes.identity.runId).toBe('run_A');
    expect(okRes.quality.missingContextCount).toBe(1);
    expect(okRes.contextPatternsEnabled).toBe(false);

    // Unknown rawStatus disguised as completed
    const unknownRun = makeRun({ rawStatus: 'mystery' } as Partial<StoredRun>);
    expect(
      mod!.buildLabSource({
        run: unknownRun,
        rawSnapshot: runToSnapshot(unknownRun),
        sourceKind: 'run',
        loadGeneration: 1,
        requestId: 'req-1',
      }).canStart
    ).toBe(false);

    // Partial meta
    const partialRun = makeRun({ meta: { partial: true, engineVersion: 2 } });
    expect(
      mod!.buildLabSource({
        run: partialRun,
        rawSnapshot: runToSnapshot(partialRun),
        sourceKind: 'run',
        loadGeneration: 1,
        requestId: 'req-1',
      }).canStart
    ).toBe(false);

    // Incomplete chunks
    const chunkRun = makeRun({ chunksDone: 1, chunksTotal: 3 });
    expect(
      mod!.buildLabSource({
        run: chunkRun,
        rawSnapshot: runToSnapshot(chunkRun),
        sourceKind: 'run',
        loadGeneration: 1,
        requestId: 'req-1',
      }).canStart
    ).toBe(false);

    // Empty trades
    const emptyRun = makeRun({ trades: [], tradesCount: 0 });
    expect(
      mod!.buildLabSource({
        run: emptyRun,
        rawSnapshot: runToSnapshot(emptyRun),
        sourceKind: 'run',
        loadGeneration: 1,
        requestId: 'req-1',
      }).canStart
    ).toBe(false);

    // Live source blocked
    expect(
      mod!.buildLabSource({
        run: goodRun,
        rawSnapshot: goodSnap,
        sourceKind: 'live',
        loadGeneration: 1,
        requestId: 'req-1',
      }).canStart
    ).toBe(false);

    // Stale late completion with same symbol but different runId or older generation
    const sameSymbolOther = makeRun({ id: 'run_B' });
    expect(
      mod!.buildLabSource({
        run: sameSymbolOther,
        rawSnapshot: runToSnapshot(sameSymbolOther),
        sourceKind: 'run',
        loadGeneration: 2,
        requestId: 'req-2',
        activeRunId: 'run_A',
        activeLoadGeneration: 3,
      }).canStart
    ).toBe(false);
  });

  it('counts row-level quality only inside allowedMaxTimeMs and disables context only when missing', () => {
    const mod = sourceModules['../dashboard/patternLab/source.ts'];
    const run = makeRun({
      trades: [
        makeTrade({ id: 't1', entryTimeMs: 1700000000000 }),
        makeTrade({ id: 't1', entryTimeMs: 1700000060000 }), // duplicate id inside allowed span
        makeTrade({ id: 't_future', entryTimeMs: 1701000000000 }), // beyond cutoff
      ],
      tradesCount: 3,
    });
    const res = mod!.buildLabSource({
      run,
      rawSnapshot: runToSnapshot(run),
      sourceKind: 'run',
      loadGeneration: 1,
      requestId: 'req-1',
      allowedMaxTimeMs: 1700500000000,
    });
    expect(res.quality.rawCount).toBe(2);
    expect(res.quality.duplicateIdCount).toBe(1);
    expect(res.quality.missingContextCount).toBe(2);
    expect(res.contextPatternsEnabled).toBe(false);
    expect(res.canStart).toBe(true);
  });
});
