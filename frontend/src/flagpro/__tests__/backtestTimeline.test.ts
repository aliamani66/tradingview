import { describe, expect, it } from 'vitest';
import {
  cloneIdentityFast,
  mergeSegmentTimelines,
  nodeKeyOf,
  signatureOf,
  TimelineRecorder,
} from '../backtest/nodeTimeline';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  IndependentPivotItem,
} from '../types';

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const base: FlagBoxItem = {
    id: 'b_1',
    boxName: 'M5_1',
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 1,
    t1Ms: 1000,
    t2Ms: 5000,
    formationTimeMs: 2000,
    confirmationTimeMs: 3000,
    topPivotTimeMs: 1500,
    bottomPivotTimeMs: 2000,
    top: 2010,
    bottom: 2005,
    isMitigated: false,
    baseColor: '#00e676',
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
    rsTags: [],
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    conciseRoleTag: 'Flag-BU',
    fullChainRoleTag: 'Flag-BU',
    displayLabel: 'M5 BU',
    drawColor: '#00e676',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...overrides,
  };
  const id = buildNodeIdentity(base, DEFAULT_FLAGPRO_SETTINGS);
  base.identity = overrides.identity ?? id;
  base.nodeTypeKey = overrides.nodeTypeKey ?? formatNodeName(base.identity, { showRefTf: true });
  base.displayLabel = overrides.displayLabel ?? base.nodeTypeKey;
  return base;
}

describe('nodeTimeline recorder and merge', () => {
  it('key does not depend on array order or box.id', () => {
    const a = makeBox({ id: 'first', topPivotTimeMs: 900_000, bottomPivotTimeMs: 600_000 });
    const b = makeBox({ id: 'second', topPivotTimeMs: 600_000, bottomPivotTimeMs: 900_000 });
    expect(nodeKeyOf(a)).toBe(nodeKeyOf(b));
    expect(nodeKeyOf(a)).toBe('5m|600000|900000');
  });

  it('key is the same for exact 1m pivot times and the same times rounded to the box bar open', () => {
    const exact = makeBox({ id: 'exact', topPivotTimeMs: 900_000 + 137_000, bottomPivotTimeMs: 600_000 + 61_000 });
    const rounded = makeBox({ id: 'rounded', topPivotTimeMs: 900_000, bottomPivotTimeMs: 600_000 });
    expect(nodeKeyOf(exact)).toBe(nodeKeyOf(rounded));

    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    rec.observe(1, [exact], []);
    rec.observe(2, [rounded], []);
    const tls = rec.finish();
    expect(tls).toHaveLength(1);
    expect(tls[0].intervals).toHaveLength(1);
  });

  it('opens one interval per signature and closes it on change', () => {
    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const plain = makeBox();
    const origin = makeBox({
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });

    rec.observe(1, [plain], []);
    rec.observe(2, [plain], []);
    rec.observe(3, [origin], []);

    const tls = rec.finish();
    expect(tls).toHaveLength(1);
    expect(tls[0].intervals.map((iv) => ({
      fromMs: iv.fromMs,
      toMs: iv.toMs,
      nodeTypeKey: iv.nodeTypeKey,
    }))).toEqual([
      { fromMs: 1, toMs: 3, nodeTypeKey: 'M5 ▲ Flag' },
      { fromMs: 3, toMs: null, nodeTypeKey: 'M5 ▲ Origin(H4)' },
    ]);
  });

  it('closes the interval when the node disappears and reopens if it returns', () => {
    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const b = makeBox();
    rec.observe(10, [b], []);
    rec.observe(20, [], []);
    rec.observe(30, [b], []);
    const [tl] = rec.finish();
    expect(tl.intervals.map((iv) => ({ fromMs: iv.fromMs, toMs: iv.toMs }))).toEqual([
      { fromMs: 10, toMs: 20 },
      { fromMs: 30, toMs: null },
    ]);
  });

  it('a direction change alone is a new signature', () => {
    const bull = makeBox({ isBullish: true });
    const bear = makeBox({ isBullish: false });
    expect(signatureOf(bull, DEFAULT_FLAGPRO_SETTINGS)).not.toBe(
      signatureOf(bear, DEFAULT_FLAGPRO_SETTINGS),
    );
    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    rec.observe(1, [bull], []);
    rec.observe(2, [bear], []);
    const [tl] = rec.finish();
    expect(tl.intervals).toHaveLength(2);
    expect(tl.intervals[0].isBuy).toBe(true);
    expect(tl.intervals[1].isBuy).toBe(false);
  });

  it('originAnchorPrice is taken as of the interval start', () => {
    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const originBox = makeBox({
      t1Ms: 5000,
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });
    const ip1: IndependentPivotItem = {
      id: 'ip1',
      timestampMs: 4000,
      price: 1995.5,
      isHigh: false,
      hasIP: true,
      fromBoxEdgeLock: true,
      tfTags: ['H4'],
      sourceTfs: ['4h'],
      color: '#f59e0b',
    };
    rec.observe(6000, [originBox], [ip1]);

    // Later step has a newer IP before box.t1Ms, but signature didn't change so interval stays as recorded at 6000
    const ip2: IndependentPivotItem = { ...ip1, id: 'ip2', timestampMs: 4500, price: 1998.0 };
    rec.observe(7000, [originBox], [ip1, ip2]);

    const [tl] = rec.finish();
    expect(tl.intervals[0].originAnchorPrice).toBe(1995.5);
  });

  it('distinguishes an observed empty snapshot from a segment without any steps', () => {
    const first = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    first.observe(1, [makeBox()], []);
    const after = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    after.observe(5, [], []);
    after.observe(7, [makeBox()], []);
    const split = mergeSegmentTimelines([first.finish(), after.finish()], [1, 5]);
    expect(split[0].intervals.map(i => [i.fromMs, i.toMs])).toEqual([[1, 5], [7, null]]);
    expect(mergeSegmentTimelines([first.finish(), []], [1, 5])[0].intervals[0].toMs).toBe(5);
    expect(mergeSegmentTimelines([first.finish(), []])[0].intervals[0].toMs).toBeNull();
  });

  it('merge joins an interval that spans a segment boundary', () => {
    const b = makeBox({ top: 2012 });
    const rec1 = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    rec1.observe(1, [b], []);
    rec1.observe(4, [b], []);

    const rec2 = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const bLater = makeBox({ top: 2099 }); // different mutated geometry, same key & signature
    rec2.observe(5, [bLater], []);
    rec2.observe(8, [bLater], []);

    const merged = mergeSegmentTimelines([rec1.finish(), rec2.finish()], [1, 5]);
    expect(merged).toHaveLength(1);
    expect(merged[0].intervals).toHaveLength(1);
    expect(merged[0].intervals[0].fromMs).toBe(1);
    expect(merged[0].intervals[0].toMs).toBeNull();
    expect(merged[0].intervals[0].box.top).toBe(2012); // earlier box kept
  });

  it('merge keeps a change that happens exactly at the boundary', () => {
    const plain = makeBox();
    const origin = makeBox({
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });

    const rec1 = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    rec1.observe(1, [plain], []);

    const rec2 = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    rec2.observe(5, [origin], []);

    const merged = mergeSegmentTimelines([rec1.finish(), rec2.finish()], [1, 5]);
    expect(merged[0].intervals.map((iv) => ({
      fromMs: iv.fromMs,
      toMs: iv.toMs,
      nodeTypeKey: iv.nodeTypeKey,
    }))).toEqual([
      { fromMs: 1, toMs: 5, nodeTypeKey: 'M5 ▲ Flag' },
      { fromMs: 5, toMs: null, nodeTypeKey: 'M5 ▲ Origin(H4)' },
    ]);
  });

  it('stored box is a copy with passport removed', () => {
    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const b = makeBox({ top: 2010, passport: {} as FlagBoxItem['passport'] });
    rec.observe(1, [b], []);
    b.top = 9999;

    const [tl] = rec.finish();
    expect(tl.intervals[0].box.top).toBe(2010);
    expect(tl.intervals[0].box.passport).toBeUndefined();
  });

  it('cloneIdentityFast isolates roles array and fast observe preserves immutability across unchanged steps', () => {
    const id = buildNodeIdentity(makeBox(), DEFAULT_FLAGPRO_SETTINGS);
    const copy = cloneIdentityFast(id);
    copy.roles.push('Origin');
    expect(id.roles).not.toContain('Origin');

    const rec = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS);
    const b = makeBox({ top: 2015 });
    rec.observe(100, [b], []);
    // Mutating source box on subsequent unchanged steps does not mutate recorded interval
    b.top = 2099;
    rec.observe(200, [b], []);
    rec.observe(300, [b], []);

    const [tl] = rec.finish();
    expect(tl.intervals).toHaveLength(1);
    expect(tl.intervals[0].box.top).toBe(2015);
    expect(tl.intervals[0].signature).toBe(signatureOf(b, DEFAULT_FLAGPRO_SETTINGS));
  });
});
