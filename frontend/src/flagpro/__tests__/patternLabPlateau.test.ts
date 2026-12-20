import { describe, expect, it } from 'vitest';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER } from '../types';
import { buildModelGrid } from '../dashboard/patternLab/modelGrid';
import { evaluatePlateau } from '../dashboard/patternLab/plateau';
import type { CompactOutcomeTrade, ModelOutcomeCell } from '../dashboard/patternLab/outcomes';

const MON_W1 = Date.UTC(2025, 0, 6, 0, 0, 0);
const WEEK = 7 * 86_400_000;
const MID = MON_W1 + 6 * WEEK; // 12 weeks -> 6 in H1, 6 in H2

function makeTrades(
  count: number,
  slMode: (typeof STOP_LOSS_MODES_ORDER)[number],
  exitModel: (typeof EXIT_STRATEGY_MODELS)[number]['model'],
  netMoneyFn: (i: number) => number,
  prefix = 'opp'
): CompactOutcomeTrade[] {
  return Array.from({ length: count }, (_, i) => {
    const net = netMoneyFn(i);
    const weekIdx = Math.floor((i * 12) / count);
    return {
      setupId: `${prefix}_${i}`,
      opportunityKey: `${prefix}_${i}`,
      entryTimeMs: MON_W1 + weekIdx * WEEK + (i % 3) * 3600_000,
      exitTimeMs: MON_W1 + weekIdx * WEEK + 7200_000,
      isClosed: true,
      appliedLot: 0.1,
      riskMoney: 10,
      netMoney: net,
      netR: net / 10,
      invalidRisk: false,
      slMode,
      exitModel,
    };
  });
}

function makeAllCells(
  overrideFn: (sl: string, ex: string) => CompactOutcomeTrade[]
): ModelOutcomeCell[] {
  const out: ModelOutcomeCell[] = [];
  for (const slMode of STOP_LOSS_MODES_ORDER) {
    for (const m of EXIT_STRATEGY_MODELS) {
      out.push({
        key: `${slMode}::${m.model}`,
        slMode,
        exitModel: m.model,
        trades: overrideFn(slMode, m.model),
        missingModelCount: 0,
        exactMaxEquityDdMoney: 0,
        exactMaxEquityDdPct: 0,
        cutoffExclusiveMs: MON_W1 + 20 * WEEK,
      });
    }
  }
  return out;
}

describe('patternLab plateau test (PL-19A)', () => {
  it('fails isolated single-cell profit, flags 23-trade intersection insufficient, and handles 6-stage stop-peer rules', () => {
    // 1. Profit only in atr_buffer::scale_25_tp1_75_tp6 (10R)
    const isolated = makeAllCells((sl, ex) =>
      makeTrades(24, sl as any, ex as any, () =>
        sl === 'atr_buffer' && ex === 'scale_25_tp1_75_tp6' ? 10 : -5
      )
    );
    const isoGrid = buildModelGrid({ canonicalKey: 'k1', outcomes: isolated, midMs: MID });
    const isoRes = evaluatePlateau({ grid: isoGrid, outcomes: isolated, midMs: MID });
    expect(isoRes.get('k1|atr_buffer|scale_25_tp1_75_tp6')!.status).toBe('failed');

    // 2. Stable 10R (positive stop peer + positive exit peer)
    const stable10R = makeAllCells((sl, ex) =>
      makeTrades(24, sl as any, ex as any, () =>
        (ex === 'scale_25_tp1_75_tp6' && (sl === 'atr_buffer' || sl === 'pure_atr')) ||
        (sl === 'atr_buffer' && ex === 'scale_50_tp1_50_tp6')
          ? 8
          : -5
      )
    );
    const s10Grid = buildModelGrid({ canonicalKey: 'k2', outcomes: stable10R, midMs: MID });
    const s10Res = evaluatePlateau({ grid: s10Grid, outcomes: stable10R, midMs: MID });
    expect(s10Res.get('k2|atr_buffer|scale_25_tp1_75_tp6')!.status).toBe('positive');

    // 3. Only 23 common trades -> insufficient (not failed!)
    const twentyThree = makeAllCells((sl, ex) =>
      makeTrades(23, sl as any, ex as any, () => 10)
    );
    const g23 = buildModelGrid({ canonicalKey: 'k3', outcomes: twentyThree, midMs: MID });
    const r23 = evaluatePlateau({ grid: g23, outcomes: twentyThree, midMs: MID });
    expect(r23.get('k3|atr_buffer|scale_25_tp1_75_tp2')!.status).toBe('insufficient');

    // 4. 6-stage scale_out_be:
    //   a) [positive, negative, unknown] -> insufficient
    const sixInsuff = makeAllCells((sl, ex) => {
      if (ex !== 'scale_out_be') return [];
      if (sl === 'atr_buffer' || sl === 'pure_atr') return makeTrades(24, sl, ex as 'scale_out_be', () => 10);
      if (sl === 'fixed_pips') return makeTrades(24, sl, ex as 'scale_out_be', () => -5);
      return makeTrades(10, sl as 'box_percent', ex as 'scale_out_be', () => 10); // box_percent insufficient
    });
    const r6Insuff = evaluatePlateau({
      grid: buildModelGrid({ canonicalKey: 's6', outcomes: sixInsuff, midMs: MID }),
      outcomes: sixInsuff,
      midMs: MID,
    });
    expect(r6Insuff.get('s6|atr_buffer|scale_out_be')!.status).toBe('insufficient');
    expect(r6Insuff.get('s6|atr_buffer|scale_out_be')!.exitAxisStatus).toBe('not_applicable');

    //   b) [positive, negative, negative] -> failed
    const sixFail = makeAllCells((sl, ex) => {
      if (ex !== 'scale_out_be') return [];
      if (sl === 'atr_buffer' || sl === 'pure_atr') return makeTrades(24, sl, ex as 'scale_out_be', () => 10);
      return makeTrades(24, sl as 'fixed_pips' | 'box_percent', ex as 'scale_out_be', () => -5);
    });
    expect(
      evaluatePlateau({
        grid: buildModelGrid({ canonicalKey: 's6', outcomes: sixFail, midMs: MID }),
        outcomes: sixFail,
        midMs: MID,
      }).get('s6|atr_buffer|scale_out_be')!.status
    ).toBe('failed');

    //   c) [positive, positive, negative] -> positive
    const sixPass = makeAllCells((sl, ex) => {
      if (ex !== 'scale_out_be') return [];
      if (sl === 'atr_buffer' || sl === 'pure_atr' || sl === 'fixed_pips') {
        return makeTrades(24, sl, ex as 'scale_out_be', () => 10);
      }
      return makeTrades(24, sl as 'box_percent', ex as 'scale_out_be', () => -5);
    });
    expect(
      evaluatePlateau({
        grid: buildModelGrid({ canonicalKey: 's6', outcomes: sixPass, midMs: MID }),
        outcomes: sixPass,
        midMs: MID,
      }).get('s6|atr_buffer|scale_out_be')!.status
    ).toBe('positive');
  });
});
