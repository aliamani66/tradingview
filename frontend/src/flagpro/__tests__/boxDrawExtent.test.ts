import { describe, expect, it } from 'vitest';
import { resolveBoxDrawExtent } from '../overlay/boxDrawExtent';
import { FLAGPRO_TF_LABELS, FlagBoxItem, FlagProTimeframe } from '../types';

const T = 1_700_006_400_000;
const MIN = 60_000;

function makeBox(p: Partial<FlagBoxItem> & { id: string; tf: FlagProTimeframe }): FlagBoxItem {
  return {
    boxName: p.id,
    tfTag: FLAGPRO_TF_LABELS[p.tf],
    swingIdx: 0,
    t1Ms: 0,
    t2Ms: 0,
    formationTimeMs: 0,
    confirmationTimeMs: 0,
    topPivotTimeMs: 0,
    bottomPivotTimeMs: 0,
    top: 0,
    bottom: 0,
    isMitigated: false,
    baseColor: '#fff',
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
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    drawColor: '#fff',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...p,
  };
}

describe('resolveBoxDrawExtent', () => {
  // Replay: the chart already shows candles the engine has not checked yet (the snapshot is one or more steps old)
  const snapshotMaxTimeMs = T + 10 * MIN;
  const liveCandleTs = T + 13 * MIN;
  const unmitigated = makeBox({ id: 'b', tf: '1m', t1Ms: T, t2Ms: snapshotMaxTimeMs });

  it('does not draw an unmitigated box over candles the engine has not checked yet', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs,
    });
    expect(extent.effectiveT2Ms).toBe(snapshotMaxTimeMs);
    expect(extent.reachesLiveCandle).toBe(false);
  });

  it('does not run a live_infinite box to the viewport edge while the snapshot is behind the chart', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'live_infinite',
      liveCandleTs,
      snapshotMaxTimeMs,
    });
    expect(extent.extendInfinite).toBe(false);
    expect(extent.effectiveT2Ms).toBe(snapshotMaxTimeMs);
  });

  it('extends an unmitigated box to the live candle once the snapshot has caught up', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.effectiveT2Ms).toBe(liveCandleTs);
    expect(extent.reachesLiveCandle).toBe(true);
  });

  it('keeps live_infinite when the snapshot is current', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'live_infinite',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.extendInfinite).toBe(true);
  });

  it('ends a mitigated box at its break candle', () => {
    const mitigated = makeBox({
      id: 'm',
      tf: '1m',
      t1Ms: T,
      t2Ms: T + 6 * MIN,
      isMitigated: true,
      mitigationTimeMs: T + 6 * MIN,
    });
    const extent = resolveBoxDrawExtent({
      box: mitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.effectiveT2Ms).toBe(T + 6 * MIN);
    expect(extent.reachesLiveCandle).toBe(false);
  });
});
