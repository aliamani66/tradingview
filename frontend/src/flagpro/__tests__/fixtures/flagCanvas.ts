import { vi } from 'vitest';
import type { Candle } from '../../../types/chart';
import type { FlagBoxItem } from '../../types';

export const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);
export const MIN = 60_000;

export function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b1',
    boxName: partial.boxName ?? 'b1',
    tf: partial.tf ?? '5m',
    tfTag: partial.tfTag ?? 'M5',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? T0,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? T0,
    t2Ms: partial.t2Ms ?? T0 + 10 * MIN,
    formationTimeMs: partial.formationTimeMs ?? T0 + 10 * MIN,
    confirmationTimeMs: partial.confirmationTimeMs ?? T0 + 12 * MIN,
    topPivotTimeMs: partial.topPivotTimeMs ?? partial.t1Ms ?? T0,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? partial.t2Ms ?? T0 + 10 * MIN,
    top: partial.top ?? 2015,
    bottom: partial.bottom ?? 2010,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#22c55e',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? true,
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
    displayLabel: partial.displayLabel ?? partial.id ?? 'b1',
    nodeTypeKey: partial.nodeTypeKey ?? partial.id ?? 'b1',
    drawColor: '#22c55e',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

export function makeFakeCtx() {
  const filledTexts: string[] = [];
  const ctx: any = {
    canvas: { width: 800, height: 400 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'top',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    setLineDash: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    fillText: (txt: string) => {
      filledTexts.push(txt);
    },
  };
  return { ctx, filledTexts };
}

export function makeCandles(): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < 60; i++) {
    out.push({
      timestamp: T0 + i * 5 * MIN,
      open: 2010,
      high: 2020,
      low: 2005,
      close: 2012,
      volume: 100,
    });
  }
  return out;
}
