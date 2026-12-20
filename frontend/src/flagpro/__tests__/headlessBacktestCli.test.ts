import { describe, expect, it, vi } from 'vitest';
import {
  BacktestPresetRecord,
  CoverageInfo,
  StoredRun,
  StoredRunSummary,
} from '../backtest/backtestApi';
import {
  executeHeadlessBacktest,
  parseHeadlessCliArgs,
  savePresetHeadless,
} from '../backtest/headlessRunner';
import { BacktestTrade } from '../backtest/tradePass';
import { DEFAULT_FLAGPRO_SETTINGS, SingleSlModeOutcome, StopLossMode } from '../types';

const DAY_MS = 86_400_000;

function makeEvenCoverage(symbol: string, firstMs: number, lastMs: number, barsPerWeekday = 1440): CoverageInfo {
  const days: CoverageInfo['days'] = [];
  let bars = 0;
  for (let d = firstMs; d <= lastMs; d += DAY_MS) {
    const dow = new Date(d).getUTCDay();
    if (dow >= 1 && dow <= 5) {
      days.push({ day: new Date(d).toISOString().slice(0, 10), bars: barsPerWeekday });
      bars += barsPerWeekday;
    }
  }
  return { symbol, firstMs, lastMs, bars, days };
}

function makeModeOutcome(mode: StopLossMode, entryTimeMs: number, realizedR: number): SingleSlModeOutcome {
  const isWin = realizedR > 0;
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 50,
    hitTP: isWin ? 2 : 0,
    isClosed: true,
    exitTimeMs: entryTimeMs + 180_000,
    exitPrice: isWin ? 2010 : 1995,
    standardR: realizedR,
    scaleOutHitTP: isWin ? 2 : 0,
    scaleOutAvgR: realizedR,
    scaleOutClosed: true,
    scaleOutExitTimeMs: entryTimeMs + 180_000,
    outcomeLabel: isWin ? 'Win_1:2' : 'Loss_SL',
  };
}

function makeFakeTrade(idx: number, entryTimeMs: number, realizedR: number): BacktestTrade {
  const isWin = realizedR > 0;
  return {
    id: `t_${idx}`,
    boxId: `b_${idx}`,
    boxName: `M5-LS-${idx}`,
    roleTag: 'Flag-BU',
    conciseRole: 'LS',
    originSourceTfTag: 'H1',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 300_000,
    confirmTimeMs: entryTimeMs - 60_000,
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
    tp5: 2030,
    tp6: 2050,
    tp1TimeMs: isWin ? entryTimeMs + 60_000 : 0,
    tp2TimeMs: isWin ? entryTimeMs + 120_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    tp5TimeMs: 0,
    tp6TimeMs: 0,
    hitTP: isWin ? 2 : 0,
    isClosed: true,
    exitTimeMs: entryTimeMs + 180_000,
    realizedR,
    scaleOutAvgR: realizedR,
    smartScore: 1,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeKey: `nk_${idx}`,
    labelFirstSeenMs: entryTimeMs - 60_000,
    isOpen: false,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    boxGeometry: {
      t1Ms: entryTimeMs - 300_000,
      t2Ms: entryTimeMs - 60_000,
      top: 2002,
      bottom: 1998,
      confirmationTimeMs: entryTimeMs - 60_000,
    },
    color: '#00e676',
    slModes: {
      fixed_pips: makeModeOutcome('fixed_pips', entryTimeMs, realizedR),
      atr_buffer: makeModeOutcome('atr_buffer', entryTimeMs, realizedR),
      pure_atr: makeModeOutcome('pure_atr', entryTimeMs, realizedR),
      box_percent: makeModeOutcome('box_percent', entryTimeMs, realizedR),
    },
  };
}

describe('N-17 headlessBacktestCli', () => {
  it('parseHeadlessCliArgs parses run and presets subcommands accurately', () => {
    const runCmd = parseHeadlessCliArgs([
      'run',
      '--symbol',
      'xauusd',
      '--preset',
      'طلا ۵ دقیقه',
      '--range',
      '1y',
      '--chunk-days',
      '30',
      '--accept-gaps',
      '--json',
    ]);
    expect(runCmd).toEqual({
      command: 'run',
      symbol: 'XAUUSD',
      presetRef: 'طلا ۵ دقیقه',
      rangePreset: '1y',
      fromDate: undefined,
      toDate: undefined,
      stepSec: undefined,
      spreadPips: undefined,
      htfAlignment: undefined,
      chunkDays: 30,
      acceptGaps: true,
      resumeRunId: undefined,
      json: true,
    });

    const saveCmd = parseHeadlessCliArgs([
      'presets',
      'save',
      '--name',
      'پاک ۵ دقیقه',
      '--from-run',
      'run_1',
      '--json',
    ]);
    expect(saveCmd).toMatchObject({
      command: 'presets_save',
      name: 'پاک ۵ دقیقه',
      fromRunId: 'run_1',
      json: true,
    });

    expect(() => parseHeadlessCliArgs(['unknown'])).toThrow();
    expect(() => parseHeadlessCliArgs(['run', '--step', '120'])).toThrow();
  });

  it('executeHeadlessBacktest resolves preset, runs chunked engine, saves to DB, and reports KPIs', async () => {
    const firstMs = Date.UTC(2025, 0, 1);
    const lastMs = firstMs + 140 * DAY_MS;
    const cov = makeEvenCoverage('XAUUSD', firstMs, lastMs);
    const presetSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    presetSettings.entryTimeframe = '5m';
    presetSettings.timeframes['1m'].showBoxes = false;

    const preset: BacktestPresetRecord = {
      id: 'preset_x',
      name: 'طلا ۵ دقیقه',
      description: '',
      symbol: 'XAUUSD',
      stepSec: 300,
      spreadPips: 1.0,
      htfAlignment: 'ny_close',
      config: {
        settings: presetSettings,
        btTfConfig: {
          tfs: {
            '1W': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '1D': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '4h': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '1h': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '15m': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '5m': { showBoxes: true, useAsIndepPivot: true, showMouth: true },
            '1m': { showBoxes: false, useAsIndepPivot: false, showMouth: false },
          },
          stepSec: 300,
        },
      },
      createdAtMs: 1,
      updatedAtMs: 1,
    };

    const trades = [
      makeFakeTrade(1, firstMs + 80 * DAY_MS, 2.0),
      makeFakeTrade(2, firstMs + 85 * DAY_MS, -1.0),
    ];

    let storedSummary: StoredRunSummary | null = null;
    const savedChunks: BacktestTrade[] = [];

    const api = {
      getPreset: vi.fn(async () => preset),
      coverage: vi.fn(async () => cov),
      importStatus: vi.fn(async () => ({
        running: false,
        progressPct: 0,
        symbol: '',
        completedDays: 0,
        totalDays: 0,
        barsImported: 0,
        message: '',
        error: '',
      })),
      startRun: vi.fn(async (p) => {
        storedSummary = {
          id: p.id,
          symbol: p.symbol,
          fromMs: p.fromMs,
          toMs: p.toMs,
          stepSec: p.stepSec,
          spreadPips: p.spreadPips,
          htfAlignment: p.htfAlignment,
          tradesCount: 0,
          createdAtMs: Date.now(),
          meta: p.meta,
          status: 'running',
          completedUntilMs: p.fromMs,
          chunkDays: p.chunkDays,
          chunksDone: 0,
          chunksTotal: p.chunksTotal,
        };
        return storedSummary;
      }),
      saveRunChunk: vi.fn(async (_id, p) => {
        savedChunks.push(...p.trades);
        return {
          saved: true,
          chunksDone: p.chunkIdx + 1,
          completedUntilMs: p.toMs,
          tradesCount: savedChunks.length,
        };
      }),
      finalizeRun: vi.fn(async () => ({
        finalized: true,
        tradesCount: savedChunks.length,
        toMs: storedSummary?.toMs ?? 0,
      })),
      setRunStatus: vi.fn(async () => storedSummary!),
      getRun: vi.fn(async (id: string): Promise<StoredRun> => ({
        ...storedSummary!,
        id,
        status: 'completed',
        tradesCount: savedChunks.length,
        trades: savedChunks,
      })),
    };

    const summary = await executeHeadlessBacktest(
      {
        presetRef: 'طلا ۵ دقیقه',
        chunkDays: 90,
      },
      {
        api,
        loadM1: async (_sym, fromMs, toMs) => [
          { timestamp: fromMs, open: 2000, high: 2001, low: 1999, close: 2000, volume: 1 },
          { timestamp: toMs - 60_000, open: 2000, high: 2001, low: 1999, close: 2000, volume: 1 },
        ],
        executeChunk: async ({ spec }) => ({
          spec,
          trades,
          stats: { steps: 10, nodes: 2, trades: trades.length, openTrades: 0, elapsedMs: 5 },
          timelines: [],
        }),
      },
    );

    expect(api.getPreset).toHaveBeenCalledWith('طلا ۵ دقیقه');
    expect(api.startRun).toHaveBeenCalledTimes(1);
    expect(api.finalizeRun).toHaveBeenCalledTimes(1);
    expect(summary.symbol).toBe('XAUUSD');
    expect(summary.presetName).toBe('طلا ۵ دقیقه');
    expect(summary.stepSec).toBe(300);
    expect(summary.spreadPips).toBe(1.0);
    expect(summary.tradesCount).toBe(2);
    expect(summary.winRate).toBe(50);
    expect(summary.summaryFa).toContain('XAUUSD');
    expect(summary.summaryFa).toContain('طلا ۵ دقیقه');
  });

  it('executeHeadlessBacktest blocks on data gaps unless acceptGaps is true', async () => {
    const firstMs = Date.UTC(2025, 0, 1);
    const lastMs = firstMs + 140 * DAY_MS;
    const cov = makeEvenCoverage('XAUUSD', firstMs, lastMs);
    cov.days[Math.floor(cov.days.length / 2)].bars = 10; // inject gap

    const api = {
      getPreset: vi.fn(),
      coverage: vi.fn(async () => cov),
      importStatus: vi.fn(async () => ({
        running: false,
        progressPct: 0,
        symbol: '',
        completedDays: 0,
        totalDays: 0,
        barsImported: 0,
        message: '',
        error: '',
      })),
      startRun: vi.fn(),
      saveRunChunk: vi.fn(),
      finalizeRun: vi.fn(),
      setRunStatus: vi.fn(),
      getRun: vi.fn(),
    };

    await expect(
      executeHeadlessBacktest({ symbol: 'XAUUSD' }, { api }),
    ).rejects.toThrow('--accept-gaps');
  });

  it('savePresetHeadless creates a preset from an existing stored run', async () => {
    const runSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    runSettings.entryTimeframe = '5m';
    runSettings.timeframes['1m'].showBoxes = false;
    runSettings.slFixedPips = 6.2;

    const api = {
      getRun: vi.fn(async (): Promise<StoredRun> => ({
        id: 'run_eur_1',
        symbol: 'EURUSD',
        fromMs: Date.UTC(2025, 0, 1),
        toMs: Date.UTC(2025, 2, 1),
        stepSec: 300,
        spreadPips: 0.6,
        htfAlignment: 'ny_close',
        tradesCount: 10,
        createdAtMs: 100,
        meta: { settings: runSettings },
        status: 'completed',
        trades: [],
      })),
      savePreset: vi.fn(async (input) => ({
        id: 'preset_saved',
        name: input.name,
        description: input.description ?? '',
        symbol: input.symbol ?? '',
        stepSec: input.step_sec,
        spreadPips: input.spread_pips,
        htfAlignment: input.htf_alignment,
        config: input.config,
        createdAtMs: 100,
        updatedAtMs: 100,
      })),
    };

    const saved = await savePresetHeadless(
      { name: 'یورو ۵ دقیقه', fromRunId: 'run_eur_1' },
      api,
    );
    expect(api.getRun).toHaveBeenCalledWith('run_eur_1', { includeCarry: false });
    expect(saved.symbol).toBe('EURUSD');
    expect(saved.stepSec).toBe(300);
    expect(saved.spreadPips).toBe(0.6);
  });
});
