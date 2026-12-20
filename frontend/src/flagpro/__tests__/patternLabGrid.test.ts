import { describe, expect, it } from 'vitest';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER, type StopLossMode } from '../types';
import { buildModelGrid } from '../dashboard/patternLab/modelGrid';
import type { ModelOutcomeCell } from '../dashboard/patternLab/outcomes';

const MID = Date.UTC(2025, 3, 1);

function makeOutcomeCells(): ModelOutcomeCell[] {
  const cells: ModelOutcomeCell[] = [];
  for (const slMode of STOP_LOSS_MODES_ORDER) {
    for (const meta of EXIT_STRATEGY_MODELS) {
      cells.push({
        key: `${slMode}::${meta.model}`,
        slMode,
        exitModel: meta.model,
        trades: [],
        missingModelCount: slMode === 'pure_atr' ? 2 : 0,
        exactMaxEquityDdMoney: 0,
        exactMaxEquityDdPct: 0,
        cutoffExclusiveMs: Date.UTC(2025, 6, 1),
      });
    }
  }
  return cells;
}

describe('patternLab model grid (PL-18A)', () => {
  it('builds order-independent 36-cell grid with exact peer counts and runnerR adjacency', () => {
    const baseCells = makeOutcomeCells();
    const reversedCells = [...baseCells].reverse();

    const g1 = buildModelGrid({
      canonicalKey: 'rule:alpha',
      outcomes: baseCells,
      midMs: MID,
    });
    const g2 = buildModelGrid({
      canonicalKey: 'rule:alpha',
      outcomes: reversedCells,
      midMs: MID,
    });

    expect(g1.cells).toHaveLength(36);
    expect(g2.cells.map((c) => c.executionKey)).toEqual(g1.cells.map((c) => c.executionKey));

    const twoExitPeers = g1.cells.filter((c) => c.exitPeers.length === 2);
    const threeExitPeers = g1.cells.filter((c) => c.exitPeers.length === 3);
    const noExitPeers = g1.cells.filter((c) => c.exitPeers.length === 0);

    expect(twoExitPeers).toHaveLength(16);
    expect(threeExitPeers).toHaveLength(16);
    expect(noExitPeers).toHaveLength(4);
    for (const cell of noExitPeers) {
      expect(cell.exitModel).toBe('scale_out_be');
      expect(cell.exitPeerStatus).toBe('not_applicable');
      expect(cell.stopPeers).toHaveLength(3);
    }

    // 6R with 25% TP1 -> neighbors are 3R & 10R (25%) and 6R (50%) on same SL mode
    const target = g1.cells.find(
      (c) => c.slMode === 'atr_buffer' && c.exitModel === 'scale_25_tp1_75_tp5'
    )!;
    expect(target.runnerR).toBe(6);
    expect([...target.stopPeers].sort()).toEqual([
      'rule:alpha|box_percent|scale_25_tp1_75_tp5',
      'rule:alpha|fixed_pips|scale_25_tp1_75_tp5',
      'rule:alpha|pure_atr|scale_25_tp1_75_tp5',
    ]);
    expect([...target.exitPeers].sort()).toEqual([
      'rule:alpha|atr_buffer|scale_25_tp1_75_tp3',
      'rule:alpha|atr_buffer|scale_25_tp1_75_tp6',
      'rule:alpha|atr_buffer|scale_50_tp1_50_tp5',
    ]);

    // Missing outcome count stays on its own SL cell (never borrows)
    const pureAtrCell = g1.cells.find(
      (c) => c.slMode === 'pure_atr' && c.exitModel === 'scale_25_tp1_75_tp2'
    )!;
    const atrBufCell = g1.cells.find(
      (c) => c.slMode === 'atr_buffer' && c.exitModel === 'scale_25_tp1_75_tp2'
    )!;
    expect(pureAtrCell.missingModelCount).toBe(2);
    expect(atrBufCell.missingModelCount).toBe(0);
  });

  it('rejects incompatible required model pairs explicitly', () => {
    const partial = makeOutcomeCells().filter(
      (c) => !(c.slMode === ('fixed_pips' as StopLossMode) && c.exitModel === 'scale_out_be')
    );
    expect(() =>
      buildModelGrid({
        canonicalKey: 'rule:beta',
        outcomes: partial,
        midMs: MID,
      })
    ).toThrow(/36|missing|incompatible/i);
  });
});
