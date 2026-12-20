import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { FlagProDashboardApp } from '../dashboard/FlagProDashboardApp';
import { type SimulatedTradeSetup, type SingleSlModeOutcome, STOP_LOSS_MODES_ORDER, type StopLossMode } from '../types';

function oneWinSetup(): SimulatedTradeSetup {
  const t0 = Date.UTC(2026, 0, 5, 10, 0);
  const mk = (mode: StopLossMode): SingleSlModeOutcome => ({
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: t0 + 120_000,
    exitPrice: 2010,
    standardR: 2,
    scaleOutHitTP: 2,
    scaleOutAvgR: 1.25,
    outcomeLabel: 'Win_1:2',
    maeR: 0,
    scaleOutClosed: true,
    scaleOutExitTimeMs: t0 + 120_000,
    scaleOutMaeR: 0,
    beOnlyHitTP: 2,
    beOnlyClosed: true,
    beOnlyExitTimeMs: t0 + 120_000,
    beOnlyMaeR: 0,
    tpTimes: [t0 + 60_000, t0 + 120_000, 0, 0],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: false,
  });
  const slModes = Object.fromEntries(
    STOP_LOSS_MODES_ORDER.map((m) => [m, mk(m)])
  ) as Record<StopLossMode, SingleSlModeOutcome>;
  return {
    id: 'def_1',
    boxId: 'b_1',
    boxName: 'Box 1',
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: t0 - 600_000,
    confirmTimeMs: t0 - 300_000,
    entryTimeMs: t0,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 5,
    spreadPips: 1,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: t0 + 60_000,
    tp2TimeMs: t0 + 120_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: t0 + 120_000,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M5 Origin(H4) BU',
    slModes,
    color: '#38bdf8',
  };
}

describe('FlagPro dashboard defaults ($200 balance, 0.06 lot, analyzer tab)', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = { location: { search: '' } };
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
  });

  afterEach(() => {
    (globalThis as { window?: unknown }).window = prevWindow;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  });

  it('uses $200 starting balance and 0.06 lot as simulation fallbacks', () => {
    const sim = computePortfolioSimulation([oneWinSetup()], {
      startingBalance: 0,
      lotSize: 0,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'fixed_2r',
    });
    expect(sim.kpis.startingBalance).toBe(200);
    // 5 pips * $10 * 0.06 lot = $3.00 risk per R -> 2R win = $6.00
    expect(sim.kpis.netProfit).toBe(6);
  });

  it('opens on analyzer with $200 starting balance and $10 fixed risk per trade', () => {
    const html = renderToStaticMarkup(React.createElement(FlagProDashboardApp));
    expect(html).toContain('title="سبد استراتژی و فیلتر دستی" data-active="true"');
    expect(html).toContain('title="نمودار رشد و اکوئیتی" data-active="false"');
    expect(html).toContain('$200');
    expect(html).toContain('ریسک $10');

    globalThis.localStorage.setItem('flagpro_dash_capital_open_v1', 'true');
    const expandedHtml = renderToStaticMarkup(React.createElement(FlagProDashboardApp));
    expect(expandedHtml).toMatch(/aria-label="بالانس شروع"[^>]*value="200"/);
    expect(expandedHtml).toMatch(/aria-label="ریسک هر معامله"[^>]*value="10"/);
  });
});
