// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { DashboardMonthlyScreenerTab } from '../dashboard/DashboardMonthlyScreenerTab';
import type { MonthlyScreenerResult } from '../dashboard/monthlyConsistentScreener';
import { DashboardSidebar } from '../dashboard/DashboardSidebar';
import type { DashboardTabId } from '../dashboard/dashboardTypes';
import {
  PATTERN_LAB_EXPOSURE_STORAGE_KEY,
  type ExposureLedger,
} from '../dashboard/patternLab/exposure';
import type {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  ZoneFilterRule,
} from '../types';
import { STOP_LOSS_MODES_ORDER } from '../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

function makeOutcome(
  mode: StopLossMode,
  hitTP: number,
  exitTimeMs: number
): SingleSlModeOutcome {
  const tpR = hitTP === 0 ? -1 : [1, 2, 3, 4, 6, 10][hitTP - 1] ?? 0;
  return {
    mode,
    slPrice: 1998,
    riskPrice: 2,
    riskPips: 20,
    hitTP,
    isClosed: true,
    exitTimeMs,
    exitPrice: hitTP === 0 ? 1998 : 2000 + tpR * 2,
    standardR: tpR,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: tpR > 0 ? Math.min(tpR, 4.33) : -1,
    scaleOutClosed: true,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: true,
    beOnlyExitTimeMs: exitTimeMs,
    outcomeLabel: hitTP === 0 ? 'Loss_SL' : `Win_1:${tpR}`,
    tpTimes: [1, 2, 3, 4, 5, 6].map((lvl) => (lvl <= hitTP ? exitTimeMs : 0)),
    maeR: hitTP === 0 ? 1 : 0.2,
    mfeR: hitTP === 0 ? 0.3 : tpR,
  };
}

function makeTrade(params: {
  id: string;
  entryTimeMs: number;
  tfTag: string;
  nodeTypeKey: string;
  conciseRole: string;
  hitTP: number;
  parents?: Array<{ tf: '1h' | '4h' | '15m'; tfTag: string; role: string; aligned: boolean }>;
}): SimulatedTradeSetup {
  const exitMs = params.entryTimeMs + 3_600_000;
  const slModes = {} as Record<StopLossMode, SingleSlModeOutcome>;
  for (const m of STOP_LOSS_MODES_ORDER) {
    slModes[m] = makeOutcome(m, params.hitTP, exitMs);
  }
  return {
    id: params.id,
    boxId: `box_${params.id}`,
    tf: params.tfTag === 'M15' ? '15m' : '5m',
    tfTag: params.tfTag,
    isBuy: true,
    direction: 'BUY',
    nodeTypeKey: params.nodeTypeKey,
    conciseRole: params.conciseRole,
    entryTimeMs: params.entryTimeMs,
    entryPrice: 2000,
    slPrice: 1998,
    risk: 2,
    riskPips: 20,
    hitTP: params.hitTP,
    isClosed: true,
    exitTimeMs: exitMs,
    exitPrice: slModes.atr_buffer.exitPrice,
    realizedR: slModes.atr_buffer.standardR,
    scaleOutAvgR: slModes.atr_buffer.scaleOutAvgR,
    tp1TimeMs: slModes.atr_buffer.tpTimes?.[0] ?? 0,
    tp2TimeMs: slModes.atr_buffer.tpTimes?.[1] ?? 0,
    tp3TimeMs: slModes.atr_buffer.tpTimes?.[2] ?? 0,
    tp4TimeMs: slModes.atr_buffer.tpTimes?.[3] ?? 0,
    tp5TimeMs: slModes.atr_buffer.tpTimes?.[4] ?? 0,
    tp6TimeMs: slModes.atr_buffer.tpTimes?.[5] ?? 0,
    slModes,
    passport: {
      fractalParents: params.parents ?? [],
      causalChainNodes: [],
    },
  } as unknown as SimulatedTradeSetup;
}

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    dumpLedger: (): ExposureLedger | null => {
      const raw = store.get(PATTERN_LAB_EXPOSURE_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as ExposureLedger) : null;
    },
  };
}

function buildDataset() {
  const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const maxTimeMs = Date.UTC(2026, 7, 16, 0, 0, 0);
  const cutoffMs = minTimeMs + Math.round((maxTimeMs - minTimeMs) * 0.8);
  const trades: SimulatedTradeSetup[] = [];

  // Months 0..5 (inside 80%):
  // 1) M5 ▲ Origin revived by H1 aligned (3 wins TP2, 2 losses SL -> 60% WR; 5 non-H1 losers -> raw fails)
  for (let m = 0; m < 6; m++) {
    for (let i = 0; i < 5; i++) {
      trades.push(
        makeTrade({
          id: `o_h1_${m}_${i}`,
          entryTimeMs: Date.UTC(2026, m, 2 + i * 2, 10, 0, 0),
          tfTag: 'M5',
          nodeTypeKey: i % 2 === 0 ? 'M5 ▲ LS(H1)/Origin(H4)' : 'M5 ▲ Origin(H4)',
          conciseRole: i % 2 === 0 ? 'LS(H1)/Origin(H4)' : 'Origin(H4)',
          hitTP: i < 3 ? 2 : 0,
          parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Flag', aligned: true }],
        })
      );
      trades.push(
        makeTrade({
          id: `o_raw_${m}_${i}`,
          entryTimeMs: Date.UTC(2026, m, 15 + i * 2, 10, 0, 0),
          tfTag: 'M5',
          nodeTypeKey: 'M5 ▲ Origin(H4)',
          conciseRole: 'Origin(H4)',
          hitTP: 0,
          parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▼ Flag', aligned: false }],
        })
      );
    }
    // 2) M15 ▲ DP runner: 40% WR (2 wins TP5 = 6R, 3 losses SL -> +9R/month)
    for (let i = 0; i < 5; i++) {
      trades.push(
        makeTrade({
          id: `dp_run_${m}_${i}`,
          entryTimeMs: Date.UTC(2026, m, 4 + i * 3, 12, 0, 0),
          tfTag: 'M15',
          nodeTypeKey: 'M15 ▲ DP(H1)',
          conciseRole: 'DP(H1)',
          hitTP: i < 2 ? 5 : 0,
        })
      );
    }
  }

  // Vault trades strictly after cutoffMs (unique profit amount +$999? No, 1 win TP5 = +$72, 1 win TP2 = +$24 -> +$96)
  trades.push(
    makeTrade({
      id: 'vault_origin_win',
      entryTimeMs: cutoffMs + 3 * 86_400_000,
      tfTag: 'M5',
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      hitTP: 2,
      parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Flag', aligned: true }],
    })
  );
  trades.push(
    makeTrade({
      id: 'vault_dp_win',
      entryTimeMs: cutoffMs + 6 * 86_400_000,
      tfTag: 'M15',
      nodeTypeKey: 'M15 ▲ DP(H1)',
      conciseRole: 'DP(H1)',
      hitTP: 5,
    })
  );

  return { trades, minTimeMs, maxTimeMs, cutoffMs };
}

function findButton(container: HTMLElement, textSnippet: string): HTMLButtonElement {
  const btns = Array.from(container.querySelectorAll('button'));
  const found = btns.find((b) => b.textContent?.includes(textSnippet));
  if (!found) throw new Error(`Button not found containing: ${textSnippet}`);
  return found;
}

describe('N-39: DashboardMonthlyScreenerTab UI & sidebar integration', () => {
  let mountedContainer: HTMLDivElement | null = null;
  let mountedRoot: ReturnType<typeof createRoot> | null = null;

  afterEach(async () => {
    if (mountedRoot) {
      await act(async () => {
        mountedRoot?.unmount();
      });
      mountedRoot = null;
    }
    if (mountedContainer) {
      mountedContainer.remove();
      mountedContainer = null;
    }
  });

  it('places monthly_screener in Group 1 of DashboardSidebar right after pattern_lab', () => {
    const activeTab: DashboardTabId = 'monthly_screener' as DashboardTabId;
    const html = renderToStaticMarkup(
      React.createElement(DashboardSidebar, {
        activeTab,
        onSelectTab: () => {},
        sidebarOpen: true,
        onToggleSidebar: () => {},
        syncPulseAt: 1700000000000,
      })
    );
    expect(html).toContain('کشف الگو و ساخت سبد');
    expect(html).toContain('غربالگر ماهانه');
    expect(html).toContain('عملکرد و الگوها');
    expect(html.indexOf('کشف الگو و ساخت سبد')).toBeLessThan(
      html.indexOf('غربالگر ماهانه')
    );
    expect(html.indexOf('غربالگر ماهانه')).toBeLessThan(
      html.indexOf('عملکرد و الگوها')
    );
  });

  it('stays idle on mount, reveals separated 1:2 & 1:6 reports after scan, unlocks 20% with anti-bias warning, and sends rules with fixed_2r & fixed_6r', async () => {
    const { trades, minTimeMs, maxTimeMs } = buildDataset();
    const storage = makeMemoryStorage();
    const onAddRules = vi.fn<(rules: ZoneFilterRule[]) => void>();
    const onPreview = vi.fn();

    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);

    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={trades}
          minTimeMs={minTimeMs}
          maxTimeMs={maxTimeMs}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_test_1"
          sourceMarket="mt5"
          storage={storage}
          onAddRulesToBasket={onAddRules}
          onPreviewTradesOnChart={onPreview}
        />
      );
    });

    // 1. Idle on mount: summary shown, no exposure logged, no vault result shown
    expect(mountedContainer.textContent).toContain('۸۰٪ اول');
    expect(mountedContainer.textContent).toContain('۲۰٪ پایانی');
    expect(storage.dumpLedger()).toBeNull();
    expect(mountedContainer.textContent).not.toContain('کارنامهٔ نهایی در ۲۰٪ پایانی');
    expect(mountedContainer.textContent).not.toContain('+$96');

    // 2. Click scan button -> loading overlay appears immediately & button disables before completion
    let scanClickDone = false;
    await act(async () => {
      findButton(mountedContainer!, 'اسکن ماه‌به‌ماه').click();
    });
    expect(mountedContainer.querySelector('[role="status"]')).not.toBeNull();
    expect(findButton(mountedContainer!, 'در حال اسکن').disabled).toBe(true);

    // Wait for async yield + fallback scan to finish
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
      scanClickDone = true;
    });
    expect(scanClickDone).toBe(true);
    expect(mountedContainer.querySelector('[role="status"]')).toBeNull();
    expect(mountedContainer.textContent).toContain('۱:۲');
    expect(mountedContainer.textContent).toContain('۱:۶');
    expect(mountedContainer.textContent).toContain('زنجیره / والد تودرتو');
    expect(mountedContainer.textContent).toContain('WR از');
    expect(mountedContainer.textContent).toContain('Fixed 1:2');
    expect(mountedContainer.textContent).toContain('Fixed 1:6');
    // No decimal dollar strings or -$0
    expect(mountedContainer.textContent).not.toMatch(/[+-]\$\d+\.\d+/);
    expect(mountedContainer.textContent).not.toContain('-$0');
    // Vault still hidden before unlock!
    expect(mountedContainer.textContent).not.toContain('کارنامهٔ نهایی در ۲۰٪ پایانی');
    expect(storage.dumpLedger()).toBeNull();

    // 3. Select one row from 1:2 (H1 aligned Origin) and one row from 1:6 (M15 ▲ DP)
    const wrCard = mountedContainer.querySelector('[data-testid="ms-high-wr-card"]')!;
    const rrCard = mountedContainer.querySelector('[data-testid="ms-high-rr-card"]')!;
    const wrRowCb = Array.from(wrCard.querySelectorAll('tbody tr'))
      .find((tr) => tr.textContent?.includes('درون H1 هم‌جهت'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const rrRowCb = Array.from(rrCard.querySelectorAll('tbody tr'))
      .find((tr) => tr.textContent?.includes('M15 ▲ DP'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(wrRowCb).toBeTruthy();
    expect(rrRowCb).toBeTruthy();

    await act(async () => {
      wrRowCb.click();
      rrRowCb.click();
    });

    // 4. Unlock 20% vault -> shows loading immediately, then logs exposure and shows +$96 whole-dollar vault result
    await act(async () => {
      findButton(mountedContainer!, 'قفل‌گشایی').click();
    });
    expect(mountedContainer.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(mountedContainer.querySelector('[role="status"]')).toBeNull();
    const ledger = storage.dumpLedger();
    expect(ledger?.entries).toHaveLength(1);
    expect(ledger?.entries[0].reason).toBe('final_evaluation');
    expect(mountedContainer.textContent).toContain('کارنامهٔ نهایی در ۲۰٪ پایانی');
    expect(mountedContainer.textContent).toContain('+$96');

    // 5. Modifying selection after reveal triggers anti-bias warning banner
    expect(mountedContainer.textContent).not.toContain('سوگیری انتخاب');
    await act(async () => {
      wrRowCb.click();
    });
    expect(mountedContainer.textContent).toContain('سوگیری انتخاب');
    // Re-check wrRowCb so both rules are sent
    await act(async () => {
      wrRowCb.click();
    });

    // 6. Send selected rules to basket -> contains fixed_2r + requiredMotif and fixed_6r
    await act(async () => {
      findButton(mountedContainer!, 'افزودن انتخابی‌ها به سبد').click();
    });
    expect(onAddRules).toHaveBeenCalledTimes(1);
    const sentRules = onAddRules.mock.calls[0][0];
    expect(sentRules).toHaveLength(2);
    expect(sentRules.some((r) => r.exitModel === 'fixed_2r' && r.requiredMotif?.selfCoreRole === 'Origin')).toBe(true);
    expect(sentRules.some((r) => r.exitModel === 'fixed_6r' && r.requiredMotif?.selfCoreRole === 'DP')).toBe(true);
  });

  it('renders clear Persian funnel card when no candidates pass strict filter', async () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const maxTimeMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const losingTrades = Array.from({ length: 12 }, (_, i) =>
      makeTrade({
        id: `lose_${i}`,
        entryTimeMs: Date.UTC(2026, i % 5, 10, 10, 0, 0),
        tfTag: 'M5',
        nodeTypeKey: 'M5 ▲ Origin(H4)',
        conciseRole: 'Origin(H4)',
        hitTP: 0,
      })
    );

    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);

    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={losingTrades}
          minTimeMs={minTimeMs}
          maxTimeMs={maxTimeMs}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_empty"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });

    await act(async () => {
      findButton(mountedContainer!, 'اسکن ماه‌به‌ماه').click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(mountedContainer.textContent).toContain('قیف حذف');
  });

  it('syncs config to autoConfig when rawPool arrives asynchronously after mount', async () => {
    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);

    // Mount initially with empty pool (1 month / 6 trades default)
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={[]}
          minTimeMs={0}
          maxTimeMs={0}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_late"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });

    const getMinActiveInput = () => {
      const label = Array.from(mountedContainer!.querySelectorAll('label')).find((l) =>
        l.textContent?.includes('حداقل ماه فعال')
      );
      return label?.querySelector('input') as HTMLInputElement;
    };
    const getMinTradesInput = () => {
      const label = Array.from(mountedContainer!.querySelectorAll('label')).find((l) =>
        l.textContent?.includes('حداقل معامله در ۸۰٪')
      );
      return label?.querySelector('input') as HTMLInputElement;
    };
    expect(getMinActiveInput().value).toBe('1');
    expect(getMinTradesInput().value).toBe('6');

    // Now simulate async data arrival spanning 24 months (80% ~ 20 months -> minActiveMonths=10, minTrainTrades=12)
    const { trades } = buildDataset();
    const minTimeMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    const maxTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={trades}
          minTimeMs={minTimeMs}
          maxTimeMs={maxTimeMs}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_late"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });

    expect(getMinActiveInput().value).toBe('12');
    expect(getMinTradesInput().value).toBe('12');
  });

  it('N-40: renders 5-target filter buttons with counts, combines 1:3 + 1:6 selection into 20% vault & basket', async () => {
    const { trades, minTimeMs, maxTimeMs, cutoffMs } = buildDataset();
    // Add an M15 ▲ Flag node hitting TP3 (3R) consistently in dev & vault
    const extraTrades: SimulatedTradeSetup[] = [...trades];
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 5; i++) {
        extraTrades.push(
          makeTrade({
            id: `flag_3r_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 3 + i * 3, 14, 0, 0),
            tfTag: 'M15',
            nodeTypeKey: 'M15 ▲ Flag',
            conciseRole: 'Flag',
            hitTP: i < 2 ? 3 : 0, // 40% WR, 2*3R - 3*1R = +3R/month
          })
        );
      }
    }
    extraTrades.push(
      makeTrade({
        id: 'vault_flag_3r',
        entryTimeMs: cutoffMs + 4 * 86_400_000,
        tfTag: 'M15',
        nodeTypeKey: 'M15 ▲ Flag',
        conciseRole: 'Flag',
        hitTP: 3,
      })
    );

    const onAddRules = vi.fn<(rules: ZoneFilterRule[]) => void>();
    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);

    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={extraTrades}
          minTimeMs={minTimeMs}
          maxTimeMs={maxTimeMs}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_n40"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          onAddRulesToBasket={onAddRules}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });

    await act(async () => {
      findButton(mountedContainer!, 'اسکن ماه‌به‌ماه').click();
    });
    expect(mountedContainer.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // All 6 filter buttons with counts
    expect(findButton(mountedContainer!, 'همه (۵ گزارش)')).toBeTruthy();
    expect(findButton(mountedContainer!, '۱:۲ (WR ≥')).toBeTruthy();
    expect(findButton(mountedContainer!, '۱:۳ (')).toBeTruthy();
    expect(findButton(mountedContainer!, '۱:۴ (')).toBeTruthy();
    expect(findButton(mountedContainer!, '۱:۶ (')).toBeTruthy();
    expect(findButton(mountedContainer!, '۱:۱۰ (')).toBeTruthy();

    // Select M15 ▲ Flag row from 1:3 card and M15 ▲ DP row from 1:6 card
    const card1to3 = mountedContainer.querySelector('[data-testid="ms-track-rr_1to3"]')!;
    const card1to6 = mountedContainer.querySelector('[data-testid="ms-high-rr-card"]')!;
    const flagRow = Array.from(card1to3.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('M15 ▲ Flag')
    )!;
    const cb1to3 = flagRow.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const cb1to6 = card1to6.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    expect(cb1to3).toBeTruthy();
    expect(cb1to6).toBeTruthy();

    await act(async () => {
      cb1to3.click();
      cb1to6.click();
    });

    await act(async () => {
      findButton(mountedContainer!, 'قفل‌گشایی و تست سبد انتخابی').click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    expect(mountedContainer.textContent).toContain('سهم ردیف‌های ۱:۳');
    expect(mountedContainer.textContent).toContain('سهم ردیف‌های ۱:۶');

    await act(async () => {
      findButton(mountedContainer!, 'افزودن انتخابی‌ها به سبد').click();
    });
    expect(onAddRules).toHaveBeenCalledTimes(1);
    const sentModels = onAddRules.mock.calls[0][0].map((r) => r.exitModel);
    expect(sentModels).toContain('fixed_3r');
    expect(sentModels).toContain('fixed_6r');
  });

  it('N-41: renders colored weekly counts when totalWeeks > 0 and omits aria-label when totalWeeks is 0', async () => {
    const baseRow = {
      id: 'rr_1to2:row1',
      track: 'rr_1to2' as const,
      kind: 'base_zone' as const,
      baseZoneKey: 'M5 ▲ Origin',
      titleFa: 'M5 ▲ Origin',
      chainBadgeFa: 'تک‌ناحیه',
      upliftSummaryFa: '',
      grouping: 'core_role' as const,
      slMode: 'atr_buffer' as const,
      exitModel: 'fixed_2r' as const,
      trades: 40,
      wins: 25,
      losses: 15,
      winRate: 62.5,
      profitFactor: 2.1,
      netMoney: 500,
      avgR: 0.7,
      maxEquityDdPct: 3,
      activeMonths: 11,
      profitableMonths: 9,
      totalMonths: 11,
      profitableMonthsPct: 81.8,
      activeWeeks: 40,
      profitableWeeks: 30,
      totalWeeks: 48,
      maxStagnationDays: 10,
      monthlyCells: [],
      matchedDevTradeIds: [],
      score: 100,
      rule: {
        id: 'r1',
        label: 'M5 ▲ Origin',
        allowedTfs: ['M5'],
        allowedHours: [0],
        side: 'BUY' as const,
        selectedZoneKeys: [],
        grouping: 'tf_role_family' as const,
      },
    };
    const emptyFunnel = {
      totalCandidates: 1,
      baseCandidates: 1,
      chainCandidates: 0,
      passedCount: 1,
      failedMinTrades: 0,
      failedActiveMonths: 0,
      failedMonthlyPct: 0,
      failedWinRate: 0,
      failedAntiLuck: 0,
    };
    const makeCachedResult = (totalWeeks: number) => ({
      config: {
        grouping: 'core_role' as const,
        includeChains: true,
        exitSearchScope: 'pure_rr' as const,
        minHighWrPct: 50,
        minProfitableMonthsPct: 80,
        minActiveMonths: 2,
        minTrainTrades: 6,
        allowedTfs: ['M5'],
        side: 'ALL' as const,
      },
      rangeFromMs: Date.UTC(2026, 0, 1),
      rangeToMs: Date.UTC(2026, 11, 1),
      totalCalendarMonths: 11,
      tracks: {
        rr_1to2: { rows: [{ ...baseRow, totalWeeks }], funnel: emptyFunnel },
        rr_1to3: { rows: [], funnel: emptyFunnel },
        rr_1to4: { rows: [], funnel: emptyFunnel },
        rr_1to6: { rows: [], funnel: emptyFunnel },
        rr_1to10: { rows: [], funnel: emptyFunnel },
      },
      highWrRows: [{ ...baseRow, totalWeeks }],
      highRrRows: [],
      highWrFunnel: emptyFunnel,
      highRrFunnel: emptyFunnel,
    });

    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);

    // 1) With totalWeeks = 48 -> shows 30, 10, 8 and از 48 هفته
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={[]}
          minTimeMs={Date.UTC(2026, 0, 1)}
          maxTimeMs={Date.UTC(2026, 11, 1)}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_n41"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          cachedResult={makeCachedResult(48)}
          onSaveResult={() => {}}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });
    const weeklyEl = mountedContainer.querySelector('[aria-label="آمار هفتگی"]');
    expect(weeklyEl).not.toBeNull();
    expect(weeklyEl!.textContent).toContain('30');
    expect(weeklyEl!.textContent).toContain('10');
    expect(weeklyEl!.textContent).toContain('8');
    expect(weeklyEl!.textContent).toContain('از 48 هفته');

    // 2) With totalWeeks = 0 -> no aria-label="آمار هفتگی"
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={[]}
          minTimeMs={Date.UTC(2026, 0, 1)}
          maxTimeMs={Date.UTC(2026, 11, 1)}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_n41"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          cachedResult={makeCachedResult(0)}
          onSaveResult={() => {}}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });
    expect(mountedContainer.querySelector('[aria-label="آمار هفتگی"]')).toBeNull();
  });

  it('N-80: renders 3-level monthly heatmap cells with trade counts, hover popups, and minTradesPerMonth filter input', async () => {
    const emptyFunnel = {
      totalCandidates: 0, baseCandidates: 0, chainCandidates: 0, passedCount: 0,
      failedMinTrades: 0, failedActiveMonths: 0, failedMonthlyPct: 0, failedWinRate: 0, failedAntiLuck: 0,
    };
    const row = {
      id: 'n80_row',
      track: 'rr_1to2' as const,
      kind: 'base_zone' as const,
      baseZoneKey: 'M5 ▲ Origin',
      titleFa: 'M5 ▲ Origin',
      chainBadgeFa: 'تک‌ناحیه',
      upliftSummaryFa: '',
      grouping: 'core_role' as const,
      slMode: 'fixed_pips' as const,
      exitModel: 'fixed_2r' as const,
      trades: 14,
      wins: 10,
      losses: 4,
      winRate: 71.4,
      profitFactor: 2.1,
      netMoney: 240,
      avgR: 0.7,
      maxEquityDdPct: 2,
      activeMonths: 4,
      profitableMonths: 3,
      totalMonths: 5,
      profitableMonthsPct: 75,
      activeWeeks: 4,
      profitableWeeks: 3,
      totalWeeks: 8,
      maxStagnationDays: 5,
      monthlyCells: [
        { monthKey: '2026-01', labelShort: 'Jan', netMoney: 0, trades: 0, state: 'no_trade' as const },
        { monthKey: '2026-02', labelShort: 'Feb', netMoney: 24.4, trades: 2, state: 'profit' as const },
        { monthKey: '2026-03', labelShort: 'Mar', netMoney: 72, trades: 4, state: 'profit' as const },
        { monthKey: '2026-04', labelShort: 'Apr', netMoney: 168, trades: 6, state: 'profit' as const },
        { monthKey: '2026-05', labelShort: 'May', netMoney: -24, trades: 3, state: 'loss_or_flat' as const },
      ],
      matchedDevTradeIds: [],
      score: 10,
      rule: {
        id: 'n80_rule',
        label: 'M5 ▲ Origin',
        allowedTfs: ['M5'],
        allowedHours: Array.from({ length: 24 }, (_, i) => i),
        side: 'ALL' as const,
        selectedZoneKeys: ['M5 ▲ Origin'],
        grouping: 'tf_role_family' as const,
        slMode: 'fixed_pips' as const,
        exitModel: 'fixed_2r' as const,
      },
    };
    const cached: MonthlyScreenerResult = {
      config: {
        grouping: 'core_role',
        includeChains: true,
        exitSearchScope: 'pure_rr',
        minHighWrPct: 50,
        minProfitableMonthsPct: 80,
        minActiveMonths: 3,
        minTradesPerMonth: 1,
        minTrainTrades: 10,
        allowedTfs: ['M5'],
        side: 'ALL',
      },
      rangeFromMs: Date.UTC(2026, 0, 1),
      rangeToMs: Date.UTC(2026, 5, 1),
      totalCalendarMonths: 5,
      tracks: {
        rr_1to2: { rows: [row], funnel: emptyFunnel },
        rr_1to3: { rows: [], funnel: emptyFunnel },
        rr_1to4: { rows: [], funnel: emptyFunnel },
        rr_1to6: { rows: [], funnel: emptyFunnel },
        rr_1to10: { rows: [], funnel: emptyFunnel },
      },
      highWrRows: [row],
      highRrRows: [],
      highWrFunnel: emptyFunnel,
      highRrFunnel: emptyFunnel,
    };

    mountedContainer = document.createElement('div');
    document.body.appendChild(mountedContainer);
    mountedRoot = createRoot(mountedContainer);
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={[]}
          minTimeMs={Date.UTC(2026, 0, 1)}
          maxTimeMs={Date.UTC(2026, 6, 1)}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_n80"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          cachedResult={cached}
          onSaveResult={() => {}}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });

    const cells = Array.from(mountedContainer.querySelectorAll('[data-testid="ms-month-cell"]'));
    expect(cells).toHaveLength(5);
    expect(cells.map((el) => el.getAttribute('data-intensity'))).toEqual([
      'empty', 'profit-low', 'profit-mid', 'profit-high', 'loss-mid',
    ]);
    expect(cells[0].textContent).toContain('·');
    expect(cells[1].textContent).toContain('2');
    expect(cells[1].textContent).toContain('+$24');
    expect(cells[2].textContent).toContain('4');
    expect(cells[3].textContent).toContain('6');
    expect(cells[4].textContent).toContain('-$24');
    expect(mountedContainer.textContent).toContain('حداقل معامله در ماه');
    expect(mountedContainer.textContent).toContain('۱-۲ کم‌رنگ');

    // Verify editing "حداقل معامله در ماه" to 3 sends minTradesPerMonth: 3 when scanning.
    const labels = Array.from(mountedContainer.querySelectorAll('label'));
    const minTradesLabel = labels.find((l) => l.textContent?.includes('حداقل معامله در ماه'));
    const input = minTradesLabel?.querySelector('input') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const onSaveResult = vi.fn<(r: MonthlyScreenerResult | null) => void>();
    await act(async () => {
      mountedRoot!.render(
        <DashboardMonthlyScreenerTab
          rawPool={buildDataset().trades}
          minTimeMs={Date.UTC(2026, 0, 1)}
          maxTimeMs={Date.UTC(2026, 8, 1)}
          moneyCfg={MONEY_CFG}
          excludeH4Plus={true}
          symbol="XAUUSD"
          runId="run_n80_scan"
          sourceMarket="mt5"
          storage={makeMemoryStorage()}
          onSaveResult={onSaveResult}
          onAddRulesToBasket={() => {}}
          onPreviewTradesOnChart={() => {}}
        />
      );
    });
    const scanInput = Array.from(mountedContainer.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('حداقل معامله در ماه'))
      ?.querySelector('input') as HTMLInputElement;
    await act(async () => {
      nativeSetter.call(scanInput, '3');
      scanInput.dispatchEvent(new Event('change', { bubbles: true }));
      scanInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(scanInput.value).toBe('3');
    await act(async () => {
      findButton(mountedContainer!, 'اسکن ماه‌به‌ماه').click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    const saved = onSaveResult.mock.calls.find(([r]) => r !== null)?.[0];
    expect(saved?.config.minTradesPerMonth).toBe(3);
  });
});
