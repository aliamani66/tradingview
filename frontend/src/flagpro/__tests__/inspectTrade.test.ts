import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { BacktestTrade } from '../backtest/tradePass';
import { AntiSlFilterId, PortfolioKpis } from '../dashboard/analyticsEngine';
import { DashboardMonitoringTabs } from '../dashboard/DashboardMonitoringTabs';
import {
  buildInspectOverlay,
  inspectWindowFor,
  journalInspectSpanFor,
  replayStartMs,
} from '../overlay/inspectTrade';
import { useFlagProStore } from '../store/useFlagProStore';
import {
  FlagProBroadcastMessage,
  isChartTabOpen,
  sendChartPong,
  sendDashboardCommandToChart,
  subscribeFlagProSync,
} from '../sync/flagProSyncBus';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const origBroadcastChannel = (globalThis as Record<string, unknown>).BroadcastChannel;
const origFetch = globalThis.fetch;

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  readonly name: string;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  private listeners = new Set<(ev: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    let set = FakeBroadcastChannel.channels.get(name);
    if (!set) {
      set = new Set();
      FakeBroadcastChannel.channels.set(name, set);
    }
    set.add(this);
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }

  postMessage(data: unknown) {
    const peers = FakeBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === this) continue;
      const ev = { data } as MessageEvent;
      peer.onmessage?.(ev);
      for (const fn of peer.listeners) fn(ev);
    }
  }

  close() {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
    this.listeners.clear();
    this.onmessage = null;
  }

  static reset() {
    FakeBroadcastChannel.channels.clear();
  }
}

afterEach(() => {
  FakeBroadcastChannel.reset();
  if (origBroadcastChannel === undefined) {
    delete (globalThis as Record<string, unknown>).BroadcastChannel;
  } else {
    (globalThis as Record<string, unknown>).BroadcastChannel = origBroadcastChannel;
  }
  globalThis.fetch = origFetch;
});

function makeTrade(overrides: Partial<BacktestTrade> = {}): BacktestTrade {
  const t1Ms = Date.UTC(2026, 5, 10, 8, 0, 0);
  const entryTimeMs = Date.UTC(2026, 5, 10, 10, 0, 0);
  const exitTimeMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  return {
    id: 'bt_5m_1',
    boxId: 'box_1',
    boxName: 'M5_1',
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: t1Ms,
    confirmTimeMs: t1Ms + 900_000,
    entryTimeMs,
    waitBarsToEntry: 3,
    entryPrice: 2010,
    slPrice: 2005,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2015,
    tp2: 2020,
    tp3: 2025,
    tp4: 2030,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: exitTimeMs,
    hitTP: 4,
    isClosed: true,
    exitTimeMs,
    realizedR: 4,
    scaleOutAvgR: 2.5,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeName: 'M5 Origin(H4) BU',
    nodeTypeKey: 'M5 Origin(H4) BU',
    slModes: {} as BacktestTrade['slModes'],
    color: '#00e676',
    nodeKey: '5m|1|2',
    labelFirstSeenMs: t1Ms + 900_000,
    isOpen: false,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    boxGeometry: {
      t1Ms,
      t2Ms: entryTimeMs,
      top: 2010,
      bottom: 2005,
      confirmationTimeMs: t1Ms + 900_000,
    },
    ...overrides,
  };
}

describe('inspectTrade window, overlay and sync bus', () => {
  it('inspectWindowFor surrounds box start and exit by 12 hours', () => {
    const tr = makeTrade();
    const w = inspectWindowFor(tr);
    expect(w.fromMs).toBe(tr.boxGeometry.t1Ms - 12 * HOUR_MS);
    expect(w.toMs).toBe(tr.exitTimeMs + 12 * HOUR_MS);
  });

  it('inspectWindowFor caps the span at 14 days and keeps the entry inside', () => {
    const t1Ms = Date.UTC(2026, 4, 1, 0, 0, 0);
    const entryTimeMs = Date.UTC(2026, 4, 15, 12, 0, 0);
    const exitTimeMs = Date.UTC(2026, 5, 5, 12, 0, 0); // > 30 days span
    const tr = makeTrade({
      entryTimeMs,
      exitTimeMs,
      boxGeometry: {
        t1Ms,
        t2Ms: entryTimeMs,
        top: 2010,
        bottom: 2005,
        confirmationTimeMs: t1Ms + 600_000,
      },
    });
    const w = inspectWindowFor(tr);
    expect(w.toMs - w.fromMs).toBeLessThanOrEqual(14 * DAY_MS);
    expect(tr.entryTimeMs).toBeGreaterThanOrEqual(w.fromMs);
    expect(tr.entryTimeMs).toBeLessThan(w.toMs);
  });

  it('inspectWindowFor handles an open trade (exitTimeMs 0)', () => {
    const tr = makeTrade({ isOpen: true, isClosed: false, exitTimeMs: 0 });
    const w = inspectWindowFor(tr);
    expect(w.fromMs).toBe(tr.boxGeometry.t1Ms - 12 * HOUR_MS);
    expect(w.toMs).toBe(tr.entryTimeMs + 12 * HOUR_MS);
  });

  it('replayStartMs is one minute before the entry', () => {
    const tr = makeTrade();
    expect(replayStartMs(tr)).toBe(tr.entryTimeMs - 60_000);
  });

  it('buildInspectOverlay maps box geometry, name, entry, SL and all six TPs', () => {
    const base = makeTrade();
    const tr = makeTrade({
      tp5: 2040,
      tp6: 2060,
      tp6TimeMs: base.exitTimeMs,
      hitTP: 6,
      scaleOutAvgR: 3.4,
      realizedR: 10,
    });
    const ov = buildInspectOverlay(tr);
    expect(ov.box.label).toBe('M5 Origin(H4) BU');
    expect(ov.box.isBuy).toBe(true);
    expect(ov.box.top).toBe(2010);
    expect(ov.box.bottom).toBe(2005);
    expect(ov.lines).toHaveLength(8);
    expect(ov.lines.map((l) => l.kind)).toEqual(['entry', 'sl', 'tp1', 'tp2', 'tp3', 'tp4', 'tp5', 'tp6']);
    expect(ov.lines.find((l) => l.kind === 'tp5')?.price).toBe(2040);
    expect(ov.lines.find((l) => l.kind === 'tp6')?.price).toBe(2060);
    expect(ov.entry).toEqual({ timeMs: tr.entryTimeMs, price: 2010 });
    expect(ov.exit).toEqual({
      timeMs: tr.exitTimeMs,
      price: 2060,
      reason: 'TP6 ✓ (+3.4R)',
      isWin: true,
    });
  });

  it('buildInspectOverlay has no exit for an open trade', () => {
    const tr = makeTrade({ isOpen: true, isClosed: false, exitTimeMs: 0 });
    expect(buildInspectOverlay(tr).exit).toBeNull();
  });

  it('isChartTabOpen resolves false when nobody answers', async () => {
    (globalThis as Record<string, unknown>).BroadcastChannel = FakeBroadcastChannel;
    const open = await isChartTabOpen(40);
    expect(open).toBe(false);
  });

  it('isChartTabOpen resolves true on chart_pong', async () => {
    (globalThis as Record<string, unknown>).BroadcastChannel = FakeBroadcastChannel;
    const unsub = subscribeFlagProSync((msg) => {
      if (msg.type === 'chart_ping') {
        sendChartPong('XAUUSD');
      }
    });
    const open = await isChartTabOpen(500);
    unsub();
    expect(open).toBe(true);
  });

  it('the new message types pass through subscribeFlagProSync', () => {
    (globalThis as Record<string, unknown>).BroadcastChannel = FakeBroadcastChannel;
    const received: FlagProBroadcastMessage[] = [];
    const unsub = subscribeFlagProSync((msg) => received.push(msg));

    // Send from a peer channel simulating the dashboard tab
    const dashPeer = new FakeBroadcastChannel('flagpro_live_sync_v1');
    const tr = makeTrade();
    dashPeer.postMessage({
      type: 'inspect_backtest_trade',
      symbol: 'XAUUSD',
      trade: tr,
      sentAtMs: 123,
    });
    dashPeer.close();
    unsub();

    expect(received).toHaveLength(1);
    expect(received[0].type).toBe('inspect_backtest_trade');
    void sendDashboardCommandToChart;
  });

  it('uses explicit exitModel=fixed_2r and slMode=fixed_pips for SL, TP1..TP4, exit time, and reason', () => {
    const t0 = Date.UTC(2026, 5, 10, 10, 0, 0);
    const tp1Ts = t0 + 15 * 60_000;
    const tp2Ts = t0 + 45 * 60_000;
    const tr = makeTrade({
      entryTimeMs: t0,
      entryPrice: 2010,
      slPrice: 2005, // atr_buffer SL (5 risk)
      risk: 5,
      tp1: 2015,
      tp2: 2020,
      tp3: 2025,
      tp4: 2030,
      hitTP: 1,
      exitTimeMs: t0 + 180 * 60_000,
      slModes: {
        atr_buffer: {
          slPrice: 2005,
          riskPrice: 5,
          riskPips: 50,
          hitTP: 1,
          isClosed: true,
          exitTimeMs: t0 + 180 * 60_000,
          exitPrice: 2005,
          standardR: -1,
          scaleOutHitTP: 1,
          scaleOutAvgR: 0.25,
          outcomeLabel: 'Win_Partial_BE',
          tpTimes: [tp1Ts, 0, 0, 0],
        },
        fixed_pips: {
          slPrice: 2000, // 10 risk under fixed_pips
          riskPrice: 10,
          riskPips: 100,
          hitTP: 2,
          isClosed: true,
          exitTimeMs: t0 + 120 * 60_000,
          exitPrice: 2000,
          standardR: -1,
          scaleOutHitTP: 2,
          scaleOutAvgR: 0.75,
          outcomeLabel: 'Win_Partial_BE',
          tpTimes: [tp1Ts, tp2Ts, 0, 0],
        },
      } as BacktestTrade['slModes'],
    });

    const ov = buildInspectOverlay(tr, {
      exitModel: 'fixed_2r',
      slMode: 'fixed_pips',
    });

    expect(ov.lines.find((l) => l.kind === 'sl')?.price).toBe(2000);
    expect(ov.lines.find((l) => l.kind === 'tp1')?.price).toBe(2020);
    expect(ov.lines.find((l) => l.kind === 'tp2')?.price).toBe(2030);
    expect(ov.lines.find((l) => l.kind === 'tp3')?.price).toBe(2040);
    expect(ov.lines.find((l) => l.kind === 'tp4')?.price).toBe(2050);
    expect(ov.lines.find((l) => l.kind === 'tp5')?.price).toBe(2070);
    expect(ov.lines.find((l) => l.kind === 'tp6')?.price).toBe(2110);
    expect(ov.lines.find((l) => l.kind === 'tp2')?.hitTimeMs).toBe(tp2Ts);
    expect(ov.exit).toEqual({
      timeMs: tp2Ts,
      price: 2030,
      reason: 'TP2 ✓ (+2R)',
      isWin: true,
    });
  });

  it('supports fixed_6r (TP5) and fixed_10r (TP6) in buildInspectOverlay', () => {
    const t0 = Date.UTC(2026, 5, 10, 10, 0, 0);
    const tp5Ts = t0 + 90 * 60_000;
    const tp6Ts = t0 + 180 * 60_000;
    const tr = makeTrade({
      entryTimeMs: t0,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      tp5: 2040,
      tp6: 2060,
      tp5TimeMs: tp5Ts,
      tp6TimeMs: tp6Ts,
      hitTP: 6,
      exitTimeMs: tp6Ts,
      slModes: {
        atr_buffer: {
          slPrice: 2005,
          riskPrice: 5,
          riskPips: 50,
          hitTP: 6,
          isClosed: true,
          exitTimeMs: tp6Ts,
          exitPrice: 2060,
          standardR: 10,
          scaleOutHitTP: 6,
          scaleOutAvgR: 3.4,
          outcomeLabel: 'Win_1:10',
          tpTimes: [t0 + 10_000, t0 + 20_000, t0 + 30_000, t0 + 40_000, tp5Ts, tp6Ts],
        },
      } as BacktestTrade['slModes'],
    });

    const ov5 = buildInspectOverlay(tr, { exitModel: 'fixed_6r', slMode: 'atr_buffer' });
    expect(ov5.exit).toEqual({
      timeMs: tp5Ts,
      price: 2040,
      reason: 'TP5 ✓ (+6R)',
      isWin: true,
    });

    const ov6 = buildInspectOverlay(tr, { exitModel: 'fixed_10r', slMode: 'atr_buffer' });
    expect(ov6.exit).toEqual({
      timeMs: tp6Ts,
      price: 2060,
      reason: 'TP6 ✓ (+10R)',
      isWin: true,
    });
  });

  it('preserves all 8 ov.lines, exposes activeTpLevels/maxTargetR/per-rule metadata, and draws same-bar SL exits', () => {
    const t0 = Date.UTC(2026, 5, 11, 14, 0, 0);
    const sameBarSlTrade = makeTrade({
      entryTimeMs: t0,
      entryPrice: 2010,
      slPrice: 2000,
      risk: 10,
      hitTP: 0,
      isClosed: true,
      isOpen: false,
      exitTimeMs: t0, // entryBarHitSl!
      slModes: {
        fixed_pips: {
          slPrice: 2000,
          riskPrice: 10,
          riskPips: 100,
          hitTP: 0,
          isClosed: true,
          exitTimeMs: t0,
          exitPrice: 2000,
          standardR: -1,
          scaleOutHitTP: 0,
          scaleOutAvgR: -1,
          outcomeLabel: 'Loss_SL',
          maeR: 1,
          tpTimes: [0, 0, 0, 0, 0, 0],
        },
      } as BacktestTrade['slModes'],
      matchedRuleLabel: 'Rule M5',
      appliedSlMode: 'fixed_pips',
      appliedExitModel: 'be_tp1_full_tp5',
    } as Partial<BacktestTrade>);

    const win = inspectWindowFor(sameBarSlTrade);
    expect(win.fromMs).toBeLessThan(t0);
    expect(win.toMs).toBeGreaterThan(t0);

    const ov = buildInspectOverlay(sameBarSlTrade);
    // All 8 lines MUST remain intact!
    expect(ov.lines.map((l) => l.kind)).toEqual([
      'entry',
      'sl',
      'tp1',
      'tp2',
      'tp3',
      'tp4',
      'tp5',
      'tp6',
    ]);
    expect(ov.activeTpLevels).toEqual([1, 5]);
    expect(ov.maxTargetR).toBe(6);
    expect(ov.matchedRuleLabel).toBe('Rule M5');
    expect(ov.appliedSlMode).toBe('fixed_pips');
    expect(ov.appliedExitModel).toBe('be_tp1_full_tp5');
    expect(ov.exit).toEqual({
      timeMs: t0,
      price: 2000,
      reason: 'SL (-1R)',
      isWin: false,
    });
  });

  it('shows exit marker when explicit exitModel closed even if default track trade.isOpen is true', () => {
    const t0 = Date.UTC(2026, 5, 11, 14, 0, 0);
    const tp2Ts = t0 + 30 * 60_000;
    const tr = makeTrade({
      entryTimeMs: t0,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      hitTP: 2,
      isClosed: false,
      isOpen: true, // open on scale_out_be (waiting for TP6), YET closed under fixed_2r!
      exitTimeMs: 0,
      appliedSlMode: 'fixed_pips',
      appliedExitModel: 'fixed_2r',
      slModes: {
        fixed_pips: {
          mode: 'fixed_pips',
          slPrice: 2005,
          riskPrice: 5,
          riskPips: 50,
          hitTP: 2,
          isClosed: false,
          exitTimeMs: 0,
          exitPrice: 2020,
          standardR: 2,
          scaleOutHitTP: 2,
          scaleOutAvgR: 1.25,
          outcomeLabel: 'Win_1:2',
          tpTimes: [t0 + 10_000, tp2Ts, 0, 0, 0, 0],
        },
      } as BacktestTrade['slModes'],
    } as Partial<BacktestTrade>);

    const ov = buildInspectOverlay(tr);
    expect(ov.exit).toEqual({
      timeMs: tp2Ts,
      price: 2020,
      reason: 'TP2 ✓ (+2R)',
      isWin: true,
    });
  });

  it('journalInspectSpanFor computes bounded window covering trades with latest focus timestamp', () => {
    expect(journalInspectSpanFor([])).toBeNull();

    const tEarly = makeTrade({
      id: 'early',
      entryTimeMs: Date.UTC(2026, 4, 1, 10, 0),
      exitTimeMs: Date.UTC(2026, 4, 1, 12, 0),
      boxGeometry: {
        t1Ms: Date.UTC(2026, 4, 1, 8, 0),
        t2Ms: Date.UTC(2026, 4, 1, 10, 0),
        top: 2010,
        bottom: 2005,
        confirmationTimeMs: Date.UTC(2026, 4, 1, 8, 30),
      },
    });
    const tLate = makeTrade({
      id: 'late',
      entryTimeMs: Date.UTC(2026, 4, 25, 14, 0),
      exitTimeMs: Date.UTC(2026, 4, 25, 16, 0),
      boxGeometry: {
        t1Ms: Date.UTC(2026, 4, 25, 12, 0),
        t2Ms: Date.UTC(2026, 4, 25, 14, 0),
        top: 2020,
        bottom: 2015,
        confirmationTimeMs: Date.UTC(2026, 4, 25, 12, 30),
      },
    });

    const span = journalInspectSpanFor([tLate, tEarly])!;
    expect(span).not.toBeNull();
    expect(span.toMs - span.fromMs).toBeLessThanOrEqual(14 * DAY_MS);
    expect(span.toMs).toBeGreaterThanOrEqual(tLate.exitTimeMs);
    expect(span.focusEntryTimeMs).toBe(tLate.entryTimeMs);
  });

  it('supports normal mode inspect_backtest_trade and show_journal_trades_on_chart sync + multi-trade store state', () => {
    (globalThis as Record<string, unknown>).BroadcastChannel = FakeBroadcastChannel;
    const received: FlagProBroadcastMessage[] = [];
    const unsub = subscribeFlagProSync((msg) => received.push(msg));

    const tr1 = makeTrade({ id: 'tr_1' });
    const tr2 = makeTrade({ id: 'tr_2', entryTimeMs: tr1.entryTimeMs + 3_600_000 });

    sendDashboardCommandToChart({
      type: 'inspect_backtest_trade',
      symbol: 'XAUUSD',
      trade: tr1,
      mode: 'normal',
    });
    sendDashboardCommandToChart({
      type: 'show_journal_trades_on_chart',
      symbol: 'XAUUSD',
      trades: [tr1, tr2],
    });
    unsub();

    expect(received).toHaveLength(2);
    expect(received[0].type).toBe('inspect_backtest_trade');
    expect((received[0] as { mode?: string }).mode).toBe('normal');
    expect(received[1].type).toBe('show_journal_trades_on_chart');
    expect((received[1] as { trades: BacktestTrade[] }).trades).toHaveLength(2);

    const store = useFlagProStore.getState();
    store.setInspectedTrades([tr1, tr2], 'normal', 1);
    expect(useFlagProStore.getState().inspectedTrades).toHaveLength(2);
    expect(useFlagProStore.getState().inspectedMode).toBe('normal');
    expect(useFlagProStore.getState().inspectedFocusIndex).toBe(1);
    store.clearInspectedTrades();
    expect(useFlagProStore.getState().inspectedTrades).toHaveLength(0);
    expect(useFlagProStore.getState().inspectedMode).toBeNull();
  });

  it('DashboardMonitoringTabs journal renders Show All on Chart button plus normal and replay row buttons', () => {
    const tr = makeTrade({ id: 'j_1' });
    const kpis: PortfolioKpis = {
      startingBalance: 200,
      finalBalance: 220,
      peakBalance: 220,
      netProfit: 20,
      netProfitPct: 10,
      grossProfit: 20,
      grossLoss: 0,
      profitFactor: 99.9,
      maxDdMoney: 0,
      maxDdPct: 0,
      maxEquityDdMoney: 0,
      maxEquityDdPct: 0,
      totalTrades: 1,
      wins: 1,
      losses: 0,
      breakevenTrades: 0,
      closedTrades: 1,
      openTrades: 0,
      winRate: 100,
      avgTradeMoney: 20,
      avgTradeR: 2,
      totalNetR: 2,
      maxConcurrent: 1,
      avgConcurrent: 1,
      maxConsecLosses: 0,
      maxConsecWins: 1,
    };

    const html = renderToStaticMarkup(
      React.createElement(DashboardMonitoringTabs, {
        activeTab: 'journal',
        byWeek: [],
        weeklyTrades: [],
        onToggleSort: () => {},
        sortArrow: () => '',
        filterAudit: [],
        enabledAntiSlFilters: new Set<AntiSlFilterId>(),
        onUpdateAntiSlFilters: () => {},
        onToggleAntiSlFilter: () => {},
        onEnableProfitableFilters: () => {},
        kpis,
        kingsRows: [],
        filteredJournal: [
          {
            setup: tr,
            effectiveR: 1.5,
            riskPips: 50,
            riskMoney: 5,
            grossMoney: 7.5,
            commissionMoney: 0.06,
            netMoney: 7.44,
            isWin: true,
            hitTP: 2,
            rawHitTP: 2,
            mfeR: 2.5,
            outcomeLabel: 'Win_TP2',
            isClosed: true,
            exitTimeMs: tr.exitTimeMs,
            appliedSlMode: 'atr_buffer',
            appliedExitModel: 'scale_50_tp1_50_tp2',
            resolvedR: 1.5,
          },
        ],
        journalSearch: '',
        onChangeJournalSearch: () => {},
        journalTfFilter: 'ALL',
        onChangeJournalTfFilter: () => {},
        journalOutcomeFilter: 'ALL',
        onChangeJournalOutcomeFilter: () => {},
        digits: 2,
        isRunSource: true,
        onFocusTrade: () => {},
        onInspectTrade: () => {},
        onShowAllJournalTrades: () => {},
      })
    );

    expect(html).toContain('نمایش همه روی چارت');
    expect(html).toContain('چارت عادی');
    expect(html).toContain('ریپلی');
  });
});
