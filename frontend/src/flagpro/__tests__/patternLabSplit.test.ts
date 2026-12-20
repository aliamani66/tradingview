import { describe, expect, it } from 'vitest';
import { LOCKBOX_TAIL_RATIO } from '../dashboard/validationLab';
import type { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';

const splitModules = import.meta.glob('../dashboard/patternLab/split.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

function makeTrack(
  mode: StopLossMode,
  exitTimeMs: number,
  isClosed: boolean,
  r: number,
  maeR = 0.2
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1990,
    riskPrice: 10,
    riskPips: 100,
    hitTP: isClosed ? 2 : 0,
    isClosed,
    exitTimeMs,
    exitPrice: isClosed ? 2010 : 0,
    standardR: r,
    scaleOutHitTP: isClosed ? 2 : 0,
    scaleOutAvgR: r,
    outcomeLabel: isClosed ? 'Win_1:2' : 'Open_Trade',
    maeR,
    mfeR: Math.max(0, r + 0.5),
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: isClosed ? exitTimeMs : undefined,
    scaleOutMaeR: maeR,
    beOnlyHitTP: isClosed ? 2 : 0,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: isClosed ? exitTimeMs : undefined,
    beOnlyMaeR: maeR,
    tpTimes: isClosed ? [exitTimeMs] : undefined,
    maeBeforeTp: isClosed ? [maeR] : undefined,
  };
}

function makeSetup(
  id: string,
  entryTimeMs: number,
  tracks: Partial<Record<StopLossMode, SingleSlModeOutcome>> = {},
  defaultExitMs = entryTimeMs + 2 * HOUR,
  defaultClosed = true,
  defaultR = 1.5
): SimulatedTradeSetup {
  return {
    id,
    boxId: `box_${id}`,
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    entryPrice: 2000,
    entryTimeMs,
    departureTimeMs: entryTimeMs - HOUR,
    boxTop: 2002,
    boxBottom: 1998,
    boxMid: 2000,
    boxCreatedMs: entryTimeMs - 2 * HOUR,
    nodeTypeKey: 'M5 ▲ Origin(H4)',
    conciseRole: 'Origin(H4)',
    slModes: {
      fixed_pips: tracks.fixed_pips ?? makeTrack('fixed_pips', defaultExitMs, defaultClosed, defaultR),
      atr_buffer: tracks.atr_buffer ?? makeTrack('atr_buffer', defaultExitMs, defaultClosed, defaultR),
      pure_atr: tracks.pure_atr ?? makeTrack('pure_atr', defaultExitMs, defaultClosed, defaultR),
      box_percent: tracks.box_percent ?? makeTrack('box_percent', defaultExitMs, defaultClosed, defaultR),
    },
  } as unknown as SimulatedTradeSetup;
}

describe('PL-04: 80/20 split, discovery purge margin, and anti-leak masking', () => {
  it('always splits 80/20 at the reference cutoffMs and strips post-cutoff outcomes from dev rows', () => {
    const mod = splitModules['../dashboard/patternLab/split.ts'];
    expect(mod?.splitPatternLabDataset).toBeTypeOf('function');

    const minTimeMs = Date.UTC(2025, 0, 1);
    const maxTimeMs = minTimeMs + 100 * DAY;
    const expectedCutoff =
      minTimeMs + Math.round((maxTimeMs - minTimeMs) * (1 - LOCKBOX_TAIL_RATIO));

    const pool = [
      makeSetup('early_closed', minTimeMs + 5 * DAY, {}, minTimeMs + 6 * DAY, true, 2),
      makeSetup('exact_cutoff', expectedCutoff, {}, expectedCutoff + 2 * HOUR, true, 3),
      makeSetup('crosses_cutoff', expectedCutoff - 2 * HOUR, {}, expectedCutoff + 10 * HOUR, true, 99),
      makeSetup('vault_late', expectedCutoff + 5 * DAY, {}, expectedCutoff + 6 * DAY, true, -5),
    ];

    const split1 = mod!.splitPatternLabDataset({ pool, minTimeMs, maxTimeMs });
    expect(split1.cutoffMs).toBe(expectedCutoff);
    expect(split1.exclusiveEndMs).toBe(maxTimeMs + 1);
    expect(split1.devDataset.rows.map((r: SimulatedTradeSetup) => r.id)).toEqual([
      'early_closed',
      'crosses_cutoff',
    ]);
    expect(split1.vaultRows.map((r: SimulatedTradeSetup) => r.id)).toEqual([
      'exact_cutoff',
      'vault_late',
    ]);

    const crossingOriginal = split1.devDataset.rows.find(
      (r: SimulatedTradeSetup) => r.id === 'crosses_cutoff'
    )!;
    expect(crossingOriginal.slModes!.atr_buffer.isClosed).toBe(false);
    expect(crossingOriginal.slModes!.atr_buffer.standardR).toBe(0);
    expect(crossingOriginal.slModes!.atr_buffer.maeR).toBe(0);
    expect(crossingOriginal.slModes!.atr_buffer.mfeR).toBe(0);
    expect(crossingOriginal.slModes!.atr_buffer.exitTimeMs).toBe(0);
    expect(crossingOriginal.slModes!.atr_buffer.tpTimes).toBeUndefined();

    // Mutate post-cutoff profit, exit time, and MAE -> masked dev view MUST stay identical
    const mutatedPool = pool.map((s) =>
      s.id === 'crosses_cutoff'
        ? makeSetup('crosses_cutoff', s.entryTimeMs, {}, expectedCutoff + 50 * HOUR, true, -999)
        : s.id === 'vault_late'
          ? makeSetup('vault_late', s.entryTimeMs, {}, expectedCutoff + 12 * DAY, true, 777)
          : s
    );
    const split2 = mod!.splitPatternLabDataset({ pool: mutatedPool, minTimeMs, maxTimeMs });
    expect(split2.devDataset.rows).toEqual(split1.devDataset.rows);
    expect(pool[2].slModes!.atr_buffer.standardR).toBe(99);
  });

  it('enforces strict B - h discovery boundary across eligible models (including equality = open) and supports single_model slice', () => {
    const mod = splitModules['../dashboard/patternLab/split.ts'];
    expect(mod?.sliceDatasetAsOf).toBeTypeOf('function');

    const A = Date.UTC(2025, 0, 1);
    const B = A + 90 * DAY;
    const h = 24 * HOUR;
    const effectiveEnd = B - h;

    const pool = [
      makeSetup('clean_win', A + 10 * DAY, {}, A + 10 * DAY + 3 * HOUR, true, 2),
      makeSetup('exit_exact_boundary', A + 20 * DAY, {}, effectiveEnd, true, 5),
      makeSetup('exit_in_margin', A + 25 * DAY, {}, B - 2 * HOUR, true, 4),
      makeSetup(
        'one_model_late',
        A + 30 * DAY,
        {
          pure_atr: makeTrack('pure_atr', B + 5 * DAY, true, 3),
        },
        A + 30 * DAY + 2 * HOUR,
        true,
        1
      ),
      makeSetup('open_trade', A + 35 * DAY, {}, 0, false, 0),
      makeSetup('weekend_ok', A + 40 * DAY, {}, A + 40 * DAY + 4 * HOUR, true, 1),
    ];

    const disc = mod!.sliceDatasetAsOf({
      rows: pool,
      startMs: A,
      endMs: B,
      purgeMs: h,
      mode: 'discovery',
    });
    expect(disc.rows.map((r: SimulatedTradeSetup) => r.id)).toEqual(['clean_win', 'weekend_ok']);
    expect(disc.excluded.purgedBoundaryOpen).toBe(4);

    // Mask out pure_atr via eligibleSlMaskById -> one_model_late passes discovery
    const discMasked = mod!.sliceDatasetAsOf({
      rows: pool,
      startMs: A,
      endMs: B,
      purgeMs: h,
      mode: 'discovery',
      eligibleSlMaskById: {
        one_model_late: ['fixed_pips', 'atr_buffer', 'box_percent'],
      },
    });
    expect(discMasked.rows.map((r: SimulatedTradeSetup) => r.id)).toEqual([
      'clean_win',
      'one_model_late',
      'weekend_ok',
    ]);

    // Single-model slice (fixed atr_buffer): one_model_late stays even though pure_atr exits past C
    const single = mod!.sliceDatasetAsOf({
      rows: pool,
      startMs: A,
      endMs: B,
      purgeMs: h,
      mode: 'single_model',
      fixedSlMode: 'atr_buffer',
      fixedExitModel: 'scale_out_be',
    });
    expect(single.rows.map((r: SimulatedTradeSetup) => r.id)).toContain('one_model_late');
    expect(single.rows.map((r: SimulatedTradeSetup) => r.id)).not.toContain('exit_exact_boundary');
  });
});
