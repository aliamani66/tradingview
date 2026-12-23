// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_FLAGPRO_SETTINGS as settings } from '../types';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import { explanationBoxesForSnapshot, resolveExplanationNodes } from '../engine/nodeExplanation';
import { emptyFlagProSnapshot, runFlagProPipeline } from '../engine/pipeline';
import { chartInput, sampleBars } from './fixtures/chartReference';
import { useFlagProStore } from '../store/useFlagProStore';
import { FlagProChartHud } from '../overlay/useFlagProChartMount';
import { ensureFlagProIndicatorRegistered, setFlagProPaneRenderPayload } from '../overlay/flagProCanvasLayer';
import { makeBox, makeCandles, makeFakeCtx, T0, MIN } from './fixtures/flagCanvas';

let indicator: any;
vi.mock('klinecharts', () => ({ registerIndicator: (def: any) => { indicator = def; } }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function example() {
  const outer = makeBox({ id: 'outer', tf: '4h', tfTag: 'H4', top: 2020, bottom: 2005 });
  const dp = makeBox({ id: 'dp', conciseRoleTag: 'DP', t1Ms: T0 + 5 * MIN,
    dpLinks: [{ parentBoxId: outer.id, parentTf: '4h', parentTfTag: 'H4',
      edge: 'bottom', breakDir: 'down', edgePrice: 2005, breakTimeMs: T0 + 14 * MIN }] });
  const ls = makeBox({ id: 'ls', tf: '1h', tfTag: 'H1', t1Ms: T0 + 20 * MIN,
    t2Ms: T0 + 40 * MIN, confirmationTimeMs: T0 + 45 * MIN,
    isBullish: false, isPreIP: true, isLSBull: false, conciseRoleTag: 'LS',
    lsSourceTfTag: 'H4', lsAnchorIpPrice: 2007, targetIPTimeMs: T0 + 50 * MIN,
    isSwap: true, swapParentBoxId: dp.id, swapSourceRole: 'DP', swapBreakTimeMs: T0 + 18 * MIN });
  const child = makeBox({ id: 'later', isSwap: true, swapParentBoxId: ls.id, swapSourceRole: 'LS' });
  const all = [outer, dp, ls, child];
  buildBoxPassportsAndChains({ activeBoxes: all, allComputedBoxes: all, settings, digits: 2 });
  const boxes = [ls, dp, child];
  return { ...emptyFlagProSnapshot('EX', '5m'), boxes, visibleBoxes: [ls],
    maxTimeMs: T0 + 120 * MIN, explanationBoxes: explanationBoxesForSnapshot(boxes, all) };
}

it('resolves actual LS, independent pivot, Swap ancestor and hidden DP parent once, without future descendants', () => {
  const snap = structuredClone(example());
  const ls = snap.boxes[0];
  expect(ls.passport?.descriptionFa).toContain('نقش LS ماقبل کف مستقل');
  expect(snap.explanationBoxes?.map(b => b.id)).toEqual(['outer']);
  const rows = resolveExplanationNodes(ls, snap);
  expect(rows.filter(r => r.kind === 'box').map(r => r.box.id).sort()).toEqual(['dp', 'ls', 'outer']);
  expect(rows[0]).toMatchObject({ tfTag: 'H1', isBullish: false, generation: 1 });
  expect(rows.find(r => r.box.id === 'outer')?.reason).toContain('DP');
  expect(rows.find(r => r.kind === 'pivot')).toMatchObject({
    tfTag: 'H4', timeMs: T0 + 50 * MIN, price: 2007, box: { id: 'ls' },
  });
  expect(resolveExplanationNodes(ls, { ...snap, maxTimeMs: T0 + 46 * MIN })
    .some(r => r.kind === 'pivot')).toBe(false);
});

it.each([false, true])('preserves actual pipeline targets across worker transfer (replay %s)', replay => {
  const snap = runFlagProPipeline(chartInput(sampleBars(), '1m', replay));
  const readRows = (s: typeof snap) => s.boxes.flatMap(box =>
    resolveExplanationNodes(box, s).map(r => [r.kind, r.box.id, r.timeMs, r.reason]));
  const direct = readRows(snap);
  expect(direct.length).toBeGreaterThan(0);
  expect(readRows(structuredClone(snap))).toEqual(direct);
});

it('merges repeated pivot reasons and includes RS and Origin', () => {
  const origin = makeBox({ id: 'o', isOInner: true, originAnchorIpTimeMs: T0,
    originAnchorIpPrice: 2011, originSourceTfTag: 'H1', isBOFlag: true, rsParentBoxId: 'parent',
    reactedByIps: [{ ipId: 'ip', tfTags: ['H1'], sourceTfs: ['1h'], isHigh: false,
      price: 2011, timestampMs: T0, matchType: 'direct', moveAfterPips: 42 }] });
  const boxes = [origin, makeBox({ id: 'parent', isPreIP: true })];
  buildBoxPassportsAndChains({ activeBoxes: boxes, allComputedBoxes: boxes, settings, digits: 2 });
  const snap = { ...emptyFlagProSnapshot('EX', '5m'), boxes, maxTimeMs: T0 + 120 * MIN };
  const rows = resolveExplanationNodes(origin, snap);
  expect(rows.find(r => r.box.id === 'parent')?.reason).toContain('RS');
  const pivots = rows.filter(r => r.kind === 'pivot');
  expect(pivots).toHaveLength(1);
  expect(pivots[0].reason).toContain('Origin');
  expect(pivots[0].reason).toContain('42');
});

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root?.unmount());
  useFlagProStore.setState({ snapshotsByPane: {}, focusedBoxId: null, isolatedCausalChain: null });
});

it('opens from focus and hover, navigates each row and clears only the temporary overlay', () => {
  const snap = example();
  const [ls, dp] = snap.boxes;
  const chain = { rootBoxId: ls.id, boxIds: [ls.id, dp.id] };
  useFlagProStore.setState({ snapshotsByPane: { test: snap }, isolatedCausalChain: chain });
  const overlay = vi.fn(), navigate = vi.fn();
  root = createRoot(container);
  const render = (box = ls, hover = false) => act(() => root.render(
    <FlagProChartHud paneId="test" digits={2} onClearFocus={() => {}}
      focusedBoxId={hover ? null : box.id} focusedBox={hover ? null : box}
      hoveredBox={hover ? { box, x: 10, y: 10, trade: null } : null}
      onExplanationChange={overlay} onNavigate={navigate} />
  ));
  const toggle = () => container.querySelector<HTMLButtonElement>('[aria-label="اجزای توضیح"]');
  const panel = () => container.querySelector('[role="dialog"]');
  const click = (b: HTMLButtonElement | null) => act(() => b!.click());
  render();
  expect(container.textContent).toContain(ls.passport!.descriptionFa);
  click(toggle());
  expect(panel()?.textContent).toContain('H4');
  expect(panel()?.textContent).toContain('DP');
  expect(panel()?.textContent).toContain('LS');
  const buttons = panel()!.querySelectorAll<HTMLButtonElement>('button[data-box-id]');
  expect(buttons).toHaveLength(4);
  const nodes = resolveExplanationNodes(ls, snap);
  buttons.forEach((b, i) => {
    click(b);
    expect(navigate).toHaveBeenLastCalledWith(nodes[i].timeMs);
    expect(overlay.mock.lastCall?.[0].selectedIndex).toBe(i);
  });
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(panel()).toBeNull();
  expect(overlay).toHaveBeenLastCalledWith(null);
  expect(useFlagProStore.getState().isolatedCausalChain).toBe(chain);
  click(toggle());
  click(toggle());
  expect(panel()).toBeNull();
  click(toggle());
  render(dp);
  expect(panel()).toBeNull();
  render(ls, true);
  click(toggle());
  click(panel()!.querySelector('button[aria-label="بستن اجزای توضیح"]'));
  expect(panel()).toBeNull();
  const solo = makeBox({ id: 'solo', isSwap: true, swapParentBoxId: 'missing' });
  buildBoxPassportsAndChains({ activeBoxes: [solo], allComputedBoxes: [solo], settings, digits: 2 });
  render(solo);
  expect(container.textContent).toContain(solo.passport!.descriptionFa);
  expect(toggle()).toBeNull();
});

it('isolates explanation boxes and draws readable numbered labels for boxes and pivots on canvas', () => {
  const snapshot = example();
  const unrelated = makeBox({ id: 'unrelated', tf: '5m', tfTag: 'M5', top: 2018, bottom: 2015,
    t1Ms: T0 + 10 * MIN, t2Ms: T0 + 30 * MIN, confirmationTimeMs: T0 + 12 * MIN,
    displayLabel: 'M5 ▲ UnrelatedNoise' });
  snapshot.boxes = [...snapshot.boxes, unrelated];
  snapshot.visibleBoxes = [...snapshot.visibleBoxes, unrelated];
  const nodes = resolveExplanationNodes(snapshot.boxes[0], snapshot);
  ensureFlagProIndicatorRegistered();
  function draw(open: boolean) {
    setFlagProPaneRenderPayload('test', { snapshot, digits: 2, focusedBoxId: null,
      settings: { ...settings, showRtpLines: false, showEngulfLabels: false }, isolatedChainBoxIds: null,
      explanation: open ? { nodes, selectedIndex: 1 } : null });
    const { ctx, filledTexts } = makeFakeCtx();
    indicator.draw({ ctx, kLineDataList: makeCandles(), indicator: { calcParams: ['test', 1] },
      bounding: { left: 0, top: 0, width: 800, height: 400 },
      xAxis: { convertToPixel: (i: number) => i * 20 },
      yAxis: { convertToPixel: (p: number) => (2025 - p) * 20 }, visibleRange: { from: 0, to: 40 } });
    return filledTexts;
  }
  const openTexts = draw(true);
  expect(openTexts).toEqual(expect.arrayContaining(['1', '2', '3', '4']));
  // Each explanation box and pivot must have a readable label on the canvas (not just bare numbers)
  expect(openTexts.some(t => t.includes('H4'))).toBe(true);
  expect(openTexts.some(t => t.includes('کف مستقل'))).toBe(true);
  // Unrelated boxes must be hidden while explanation view is open
  expect(openTexts.some(t => t.includes('UnrelatedNoise'))).toBe(false);

  const closedTexts = draw(false);
  expect(closedTexts).not.toContain('4');
  expect(closedTexts.some(t => t.includes('UnrelatedNoise'))).toBe(true);
});
