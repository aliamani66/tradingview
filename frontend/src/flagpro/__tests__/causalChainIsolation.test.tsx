// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { makeBox, makeFakeCtx, makeCandles, T0, MIN } from './fixtures/flagCanvas';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProComputedSnapshot } from '../types';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import { useFlagProStore } from '../store/useFlagProStore';
import { FlagProChartHud } from '../overlay/useFlagProChartMount';

let capturedIndicator: any = null;
vi.mock('klinecharts', () => ({
  registerIndicator: (def: any) => {
    capturedIndicator = def;
  },
}));

import {
  ensureFlagProIndicatorRegistered,
  getFlagProHitBoxAtPoint,
  setFlagProPaneRenderPayload,
} from '../overlay/flagProCanvasLayer';

describe('N-91: causal chain box IDs, store toggle, HUD button, and canvas isolation', () => {
  beforeEach(() => {
    useFlagProStore.setState({
      focusedBoxId: null,
      isolatedCausalChain: null,
      hoveredBoxByPane: {},
    });
  });

  it('populates causalChainBoxIds strictly from true Swap ancestors (excludes unswapped rsParent, MouthRx, and ENG)', () => {
    const unswappedLsEngBox = makeBox({
      id: 'b_ls_unswapped',
      isBullish: false,
      isPreIP: true,
      isLSBull: false,
      targetIPTimeMs: T0 + 15 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 30 * MIN,
    });
    const mouthBox = makeBox({
      id: 'b_mouth',
      t1Ms: T0 + 5 * MIN,
      t2Ms: T0 + 12 * MIN,
    });
    const engulfedBox = makeBox({
      id: 'b_engulfed',
      t1Ms: T0 + 6 * MIN,
      t2Ms: T0 + 14 * MIN,
    });
    // RS box did NOT swap b_ls_unswapped (isSwap: false) — only has rsParentBoxId
    const rsBox = makeBox({
      id: 'b_rs',
      isBullish: true,
      isBOFlag: true,
      isRSBull: true,
      rsParentBoxId: 'b_ls_unswapped',
      t1Ms: T0 + 20 * MIN,
      t2Ms: T0 + 35 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 50 * MIN,
    });
    const swapBox = makeBox({
      id: 'b_swap',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'RS',
      swapParentBoxId: 'b_rs',
      reactedToMouthBoxId: 'b_mouth',
      createdFromEngulf: {
        id: 'eng_ev',
        engulfedBoxId: 'b_engulfed',
        engulfedTf: '1m',
        engulfedTfTag: 'M1',
        isBullish: false,
        wickTimeMs: T0 + 38 * MIN,
        wickPrice: 2020,
        returnTimeMs: T0 + 39 * MIN,
        isPureEngulf: true,
      },
      t1Ms: T0 + 40 * MIN,
      t2Ms: T0 + 55 * MIN,
    });

    const all = [unswappedLsEngBox, mouthBox, engulfedBox, rsBox, swapBox];
    buildBoxPassportsAndChains({
      activeBoxes: all,
      allComputedBoxes: all,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    // Only b_rs -> b_swap is a Swap relationship!
    expect(swapBox.passport?.causalChainBoxIds).toEqual(['b_rs', 'b_swap']);

    // When RS genuinely swapped LS (swapParentBoxId: 'b_ls_unswapped'), all 3 are in the Swap chain
    // whether inspected from the root (LS), middle (RS), or leaf (Swap2)!
    rsBox.isSwap = true;
    rsBox.isSwapBull = true;
    rsBox.swapSourceRole = 'LS';
    rsBox.swapParentBoxId = 'b_ls_unswapped';
    buildBoxPassportsAndChains({
      activeBoxes: all,
      allComputedBoxes: all,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });
    expect(swapBox.passport?.causalChainBoxIds).toEqual(['b_ls_unswapped', 'b_rs', 'b_swap']);
    // Ancestors + self only (no future descendants pulled into "نمایش زنجیره")
    expect(rsBox.passport?.causalChainBoxIds).toEqual(['b_ls_unswapped', 'b_rs']);
    expect(unswappedLsEngBox.passport?.causalChainBoxIds).toEqual(['b_ls_unswapped']);
  });

  it('always renders "نمایش زنجیره" button in HUD even on root or single-node boxes', () => {
    const soloBox = makeBox({ id: 'solo_box', isBullish: true });
    buildBoxPassportsAndChains({
      activeBoxes: [soloBox],
      allComputedBoxes: [soloBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });
    const clearFocus = (() => {}) as (() => void) & { __paneId?: string };
    clearFocus.__paneId = 'pane-1';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      useFlagProStore.getState().setFocusedBoxId(soloBox.id);
      root.render(
        React.createElement(FlagProChartHud, {
          focusedBoxId: soloBox.id,
          focusedBox: soloBox,
          onClearFocus: clearFocus,
          digits: 2,
          paneId: 'pane-1',
        })
      );
    });
    expect(container.textContent).toContain('نمایش زنجیره');
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('unifies multiple Swap ancestor paths into the single longest (most valid) causal chain with one button', () => {
    const h1Box = makeBox({
      id: 'b_h1',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      t1Ms: T0,
      t2Ms: T0 + 10 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 12 * MIN,
    });
    const m5Box = makeBox({
      id: 'b_m5',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'b_h1',
      swapParentBoxIds: ['b_h1'],
      t1Ms: T0 + 12 * MIN,
      t2Ms: T0 + 18 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 30 * MIN,
    });
    const m15Box = makeBox({
      id: 'b_m15',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      t1Ms: T0 + 5 * MIN,
      t2Ms: T0 + 20 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 30 * MIN,
    });
    const m1Shared = makeBox({
      id: 'b_m1_shared',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'b_m15',
      swapParentBoxIds: ['b_m15', 'b_m5'],
      t1Ms: T0 + 30 * MIN,
      t2Ms: T0 + 34 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 40 * MIN,
    });
    const m5Next = makeBox({
      id: 'b_next',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Swap',
      swapParentBoxId: 'b_m1_shared',
      swapParentBoxIds: ['b_m1_shared'],
      t1Ms: T0 + 40 * MIN,
      t2Ms: T0 + 46 * MIN,
    });

    const all = [h1Box, m5Box, m15Box, m1Shared, m5Next];
    buildBoxPassportsAndChains({
      activeBoxes: all,
      allComputedBoxes: all,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    // Unifies into the single longest path (`b_h1 -> b_m5 -> b_m1_shared -> b_next`, gen 3), no multi-branch clutter
    expect(m5Next.passport?.swapChainBranches).toBeUndefined();
    expect(m5Next.passport?.swapGeneration).toBe(3);
    expect(m5Next.passport?.causalChainBoxIds).toEqual([
      'b_h1',
      'b_m5',
      'b_m1_shared',
      'b_next',
    ]);

    const clearFocus = (() => {}) as (() => void) & { __paneId?: string };
    clearFocus.__paneId = 'pane-1';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      useFlagProStore.getState().setFocusedBoxId(m5Next.id);
      root.render(
        React.createElement(FlagProChartHud, {
          focusedBoxId: m5Next.id,
          focusedBox: m5Next,
          onClearFocus: clearFocus,
          digits: 2,
          paneId: 'pane-1',
        })
      );
    });

    const branchButtons = () =>
      Array.from(container.querySelectorAll('button')).filter(
        (b) =>
          b.textContent?.includes('نمایش زنجیره') ||
          b.textContent?.includes('خروج از زنجیره')
      );
    expect(branchButtons()).toHaveLength(1);

    // Click -> isolates the single unified longest chain
    act(() => {
      branchButtons()[0].click();
    });
    expect(useFlagProStore.getState().isolatedCausalChain?.boxIds).toEqual([
      'b_h1',
      'b_m5',
      'b_m1_shared',
      'b_next',
    ]);

    // Click again -> clears isolation
    act(() => {
      branchButtons()[0].click();
    });
    expect(useFlagProStore.getState().isolatedCausalChain).toBeNull();

    // Now test 2 genuinely DIFFERENT direct parents (big H1 chain vs short local M1 chain):
    // Both distinct tails must be kept, with the larger-TF / wider-timespan H1 branch ranked #1!
    const macroH1 = makeBox({
      id: 'macro_h1',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      t1Ms: T0 - 180 * MIN,
      t2Ms: T0,
      isMitigated: true,
      mitigationTimeMs: T0 + 10 * MIN,
    });
    const localM1Root = makeBox({
      id: 'local_m1_root',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      t1Ms: T0 + 5 * MIN,
      t2Ms: T0 + 7 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 8 * MIN,
    });
    const localM1Parent = makeBox({
      id: 'local_m1_parent',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'local_m1_root',
      swapParentBoxIds: ['local_m1_root'],
      t1Ms: T0 + 8 * MIN,
      t2Ms: T0 + 9 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 10 * MIN,
    });
    const dualSwapLeaf = makeBox({
      id: 'dual_swap_leaf',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Flag',
      swapParentBoxId: 'local_m1_parent',
      swapParentBoxIds: ['local_m1_parent', 'macro_h1'],
      t1Ms: T0 + 10 * MIN,
      t2Ms: T0 + 12 * MIN,
    });
    const dualAll = [macroH1, localM1Root, localM1Parent, dualSwapLeaf];
    buildBoxPassportsAndChains({
      activeBoxes: dualAll,
      allComputedBoxes: dualAll,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });
    // Both distinct tails are preserved, and the larger-TF macro H1 branch is #1!
    expect(dualSwapLeaf.passport?.swapChainBranches).toHaveLength(2);
    expect(dualSwapLeaf.passport?.swapChainBranches?.[0].boxIds).toEqual([
      'macro_h1',
      'dual_swap_leaf',
    ]);
    expect(dualSwapLeaf.passport?.swapChainBranches?.[1].boxIds).toEqual([
      'local_m1_root',
      'local_m1_parent',
      'dual_swap_leaf',
    ]);

    // Same-tail comparison: a higher-TF M15 chain through the same M5 orange box must beat a deeper M1->M1->M5 detour
    const m15Big = makeBox({
      id: 'big_m15',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      t1Ms: T0 - 45 * MIN,
      t2Ms: T0 + 10 * MIN,
      isMitigated: true,
      mitigationTimeMs: T0 + 10 * MIN,
    });
    const m1Detour1 = makeBox({ id: 'det_m1_a', tf: '1m', tfTag: 'M1', isBullish: true, t1Ms: T0, t2Ms: T0 + 2 * MIN });
    const m1Detour2 = makeBox({
      id: 'det_m1_b', tf: '1m', tfTag: 'M1', isBullish: false, isSwap: true, isSwapBull: false,
      swapSourceRole: 'Flag', swapParentBoxId: 'det_m1_a', swapParentBoxIds: ['det_m1_a'],
      t1Ms: T0 + 2 * MIN, t2Ms: T0 + 4 * MIN,
    });
    const m5Blue = makeBox({
      id: 'blue_m5', tf: '5m', tfTag: 'M5', isBullish: true, isSwap: true, isSwapBull: true,
      swapSourceRole: 'Swap', swapParentBoxId: 'det_m1_b', swapParentBoxIds: ['det_m1_b'],
      t1Ms: T0 + 4 * MIN, t2Ms: T0 + 10 * MIN,
    });
    const m5Orange = makeBox({
      id: 'orange_m5', tf: '5m', tfTag: 'M5', isBullish: false, isSwap: true, isSwapBull: false,
      swapSourceRole: 'Swap', swapParentBoxId: 'blue_m5', swapParentBoxIds: ['blue_m5', 'big_m15'],
      t1Ms: T0 + 10 * MIN, t2Ms: T0 + 20 * MIN,
    });
    const m1Green = makeBox({
      id: 'green_m1', tf: '1m', tfTag: 'M1', isBullish: true, isSwap: true, isSwapBull: true,
      swapSourceRole: 'Swap', swapParentBoxId: 'orange_m5', swapParentBoxIds: ['orange_m5'],
      t1Ms: T0 + 20 * MIN, t2Ms: T0 + 25 * MIN,
    });
    const m15All = [m15Big, m1Detour1, m1Detour2, m5Blue, m5Orange, m1Green];
    buildBoxPassportsAndChains({
      activeBoxes: m15All,
      allComputedBoxes: m15All,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });
    expect(m1Green.passport?.causalChainBoxIds).toEqual(['big_m15', 'orange_m5', 'green_m1']);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('shows "نمایش زنجیره" button next to causal chain in HUD and toggles store state', () => {
    const lsBox = makeBox({ id: 'hud_ls', isPreIP: true, isLSBull: false });
    const swapBox = makeBox({
      id: 'hud_swap',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'LS',
      swapParentBoxId: 'hud_ls',
    });
    buildBoxPassportsAndChains({
      activeBoxes: [lsBox, swapBox],
      allComputedBoxes: [lsBox, swapBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    const clearFocus = (() => {}) as (() => void) & { __paneId?: string };
    clearFocus.__paneId = 'pane-1';

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      useFlagProStore.getState().setFocusedBoxId(swapBox.id);
      root.render(
        React.createElement(FlagProChartHud, {
          focusedBoxId: swapBox.id,
          focusedBox: swapBox,
          onClearFocus: clearFocus,
          digits: 2,
          paneId: 'pane-1',
        })
      );
    });
    expect(container.textContent).toContain('علّی:');
    expect(container.textContent).toContain('نمایش زنجیره');

    const isoBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('نمایش زنجیره')
    );
    expect(isoBtn).toBeTruthy();

    act(() => {
      isoBtn!.click();
    });
    expect(useFlagProStore.getState().isolatedCausalChain).toEqual({
      rootBoxId: 'hud_swap',
      boxIds: ['hud_ls', 'hud_swap'],
    });
    expect(container.textContent).toContain('نمایش همه (خروج از زنجیره)');

    // Selecting another member inside the isolated chain keeps isolation active
    act(() => {
      useFlagProStore.getState().setFocusedBoxId('hud_ls');
    });
    expect(useFlagProStore.getState().isolatedCausalChain).toEqual({
      rootBoxId: 'hud_swap',
      boxIds: ['hud_ls', 'hud_swap'],
    });

    // Clicking the exit button turns isolation off
    const exitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('نمایش همه (خروج از زنجیره)')
    );
    expect(exitBtn).toBeTruthy();
    act(() => {
      exitBtn!.click();
    });
    expect(useFlagProStore.getState().isolatedCausalChain).toBeNull();
    expect(container.textContent).toContain('نمایش زنجیره');

    // Re-isolate and confirm clearing focus clears isolation
    act(() => {
      useFlagProStore
        .getState()
        .toggleIsolatedCausalChain(swapBox.id, swapBox.passport!.causalChainBoxIds!);
      useFlagProStore.getState().setFocusedBoxId(null);
    });
    expect(useFlagProStore.getState().isolatedCausalChain).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('canvas renders only isolated chain boxes and hides 1m RTP lines & toggled-off RTP/ENG labels (N-88, N-89, N-91)', () => {
    ensureFlagProIndicatorRegistered();
    expect(capturedIndicator).toBeTruthy();

    const candles = makeCandles();
    const chainBox1 = makeBox({ id: 'c1', top: 2018, bottom: 2016, t1Ms: T0, t2Ms: T0 + 20 * MIN, isMitigated: true });
    const chainBox2 = makeBox({ id: 'c2', top: 2014, bottom: 2012, t1Ms: T0 + 10 * MIN, t2Ms: T0 + 30 * MIN });
    const otherBox = makeBox({ id: 'other', top: 2009, bottom: 2007, t1Ms: T0, t2Ms: T0 + 40 * MIN });

    const snap: FlagProComputedSnapshot = {
      symbol: 'XAUUSD',
      chartTf: '5m',
      digits: 2,
      pointSize: 0.01,
      pipSize: 0.1,
      computedAtMs: T0,
      minTimeMs: T0,
      maxTimeMs: T0 + 200 * MIN,
      chartZigZag: [],
      boxes: [chainBox1, chainBox2, otherBox],
      visibleBoxes: [chainBox2, otherBox], // note chainBox1 is NOT in visibleBoxes!
      independentPivots: [],
      rsLines: [],
      rtpLines: [
        {
          id: 'rtp_1m',
          boxId: 'other',
          boxTf: '1m',
          pivotTf: '1m',
          pivotTfTag: 'M1',
          isBullish: true,
          anchorTimeMs: T0,
          anchorPrice: 2008,
          peakPrice: 2018,
          returnTimeMs: T0 + 15 * MIN,
          returnPrice: 2009,
          retracePct: 90,
        },
        {
          id: 'rtp_5m_c2',
          boxId: 'c2',
          boxTf: '5m',
          pivotTf: '5m',
          pivotTfTag: 'M5',
          isBullish: true,
          anchorTimeMs: T0,
          anchorPrice: 2012,
          peakPrice: 2018,
          returnTimeMs: T0 + 15 * MIN,
          returnPrice: 2013,
          retracePct: 83,
        },
      ],
      engulfEvents: [
        {
          id: 'eng_1',
          engulfedBoxId: 'c2',
          engulfedTf: '5m',
          engulfedTfTag: 'M5',
          isBullish: false,
          wickTimeMs: T0 + 20 * MIN,
          wickPrice: 2019,
          returnTimeMs: T0 + 25 * MIN,
          isPureEngulf: true,
        },
      ],
      trades: [],
      allEvaluatedTrades: [],
      activeSettings: DEFAULT_FLAGPRO_SETTINGS,
      stats: {
        totalBoxes: 3,
        visibleBoxes: 2,
        lockedIndepPivots: 0,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        openTrades: 0,
        winRate: 0,
        netR: 0,
      },
    };

    const xAxis = { convertToPixel: (idx: number) => idx * 20 };
    const yAxis = { convertToPixel: (price: number) => (2025 - price) * 20 };
    const runDraw = (settingsPatch: Partial<typeof DEFAULT_FLAGPRO_SETTINGS>, isolatedChainBoxIds: string[] | null) => {
      setFlagProPaneRenderPayload('pane-test', {
        snapshot: snap,
        settings: { ...DEFAULT_FLAGPRO_SETTINGS, ...settingsPatch },
        focusedBoxId: 'c2',
        digits: 2,
        isolatedChainBoxIds,
      });
      const { ctx, filledTexts } = makeFakeCtx();
      capturedIndicator.draw({
        ctx,
        kLineDataList: candles,
        bounding: { left: 0, top: 0, width: 800, height: 400 },
        indicator: { calcParams: ['pane-test', 1] },
        xAxis,
        yAxis,
        visibleRange: { from: 0, to: 40 },
      });
      return filledTexts;
    };

    // 1. Isolated chain renders c1 (even though not in visibleBoxes) and c2, hides otherBox
    const textsIso = runDraw({ showRtpLines: true, showEngulfLabels: true }, ['c1', 'c2']);
    expect(getFlagProHitBoxAtPoint('pane-test', 10, yAxis.convertToPixel(2018))?.id).toBe('c1');
    expect(getFlagProHitBoxAtPoint('pane-test', 40, yAxis.convertToPixel(2014))?.id).toBe('c2');
    expect(getFlagProHitBoxAtPoint('pane-test', 10, yAxis.convertToPixel(2009))).toBeNull();
    // 1m RTP guard: only 1 "RTP" text drawn (from rtp_5m_c2, never rtp_1m)
    expect(textsIso.filter((t) => t === 'RTP')).toHaveLength(1);
    expect(textsIso.some((t) => t.includes('Pure ENG'))).toBe(true);

    // 2. Display toggles hide RTP and ENG labels cleanly
    const textsHidden = runDraw({ showRtpLines: false, showEngulfLabels: false }, null);
    expect(textsHidden.filter((t) => t === 'RTP')).toHaveLength(0);
    expect(textsHidden.some((t) => t.includes('ENG'))).toBe(false);
  });
});
