import { describe, it, expect } from 'vitest';
import {
  buildAutoValidationConfig,
  buildZoneStabilityRows,
  sanitizeValidationConfig,
  DEFAULT_VALIDATION_LAB_CONFIG,
  ValidationLabConfig,
  ValidationSliceRow,
  DAY_MS,
} from '../dashboard/validationLab';
import { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { ZoneStabilityRow } from '../dashboard/validationLab';
import { stabilitySortValue } from '../dashboard/DashboardValidationTab';
import { sortByKey } from '../dashboard/tableSort';

const T0 = Date.UTC(2024, 0, 1);
const ZONE_GOOD = 'Zone_YearRound';
const ZONE_DEAD = 'Zone_6MonthDead';

describe('config fields', () => {
  it('defaults: maxStagnationDays=90, stableMinProfitableMonthsPct=60', () => {
    expect(DEFAULT_VALIDATION_LAB_CONFIG.maxStagnationDays).toBe(90);
    expect(DEFAULT_VALIDATION_LAB_CONFIG.stableMinProfitableMonthsPct).toBe(60);
  });

  it('sanitize clamps both new fields and migrates old localStorage payloads', () => {
    const migrated = sanitizeValidationConfig({ testKind: 'walk_forward' });
    expect(migrated.maxStagnationDays).toBe(90);
    expect(migrated.stableMinProfitableMonthsPct).toBe(60);
    const clamped = sanitizeValidationConfig({
      maxStagnationDays: -5,
      stableMinProfitableMonthsPct: 250,
    });
    expect(clamped.maxStagnationDays).toBe(0);
    expect(clamped.stableMinProfitableMonthsPct).toBe(100);
  });

  it('auto config: span < 60 days disables both filters', () => {
    const c = buildAutoValidationConfig({
      minTimeMs: T0,
      maxTimeMs: T0 + 30 * DAY_MS,
      poolCount: 50,
    });
    expect(c.maxStagnationDays).toBe(0);
    expect(c.stableMinProfitableMonthsPct).toBe(0);
  });

  it('auto config: 365-day spans scale thresholds by level', () => {
    const p = { minTimeMs: T0, maxTimeMs: T0 + 365 * DAY_MS, poolCount: 500 };
    const s = buildAutoValidationConfig({ ...p, level: 'strict' });
    const b = buildAutoValidationConfig({ ...p, level: 'balanced' });
    const r = buildAutoValidationConfig({ ...p, level: 'relaxed' });
    expect(s.maxStagnationDays).toBe(80);
    expect(s.stableMinProfitableMonthsPct).toBe(70);
    expect(b.maxStagnationDays).toBe(110);
    expect(b.stableMinProfitableMonthsPct).toBe(60);
    expect(r.maxStagnationDays).toBe(164);
    expect(r.stableMinProfitableMonthsPct).toBe(50);
  });
});

function mkTrade(
  id: string,
  zoneKey: string,
  entryTimeMs: number,
  netMoney: number
): EvaluatedMoneyTrade {
  return {
    setup: {
      id,
      entryTimeMs,
      nodeTypeKey: zoneKey,
    },
    effectiveR: netMoney > 0 ? 2 : -1,
    riskPips: 50,
    riskMoney: 10,
    grossMoney: netMoney,
    commissionMoney: 0,
    netMoney,
    isWin: netMoney > 0,
    hitTP: netMoney > 0 ? 2 : 0,
    outcomeLabel: netMoney > 0 ? 'Win' : 'Loss',
    exitTimeMs: entryTimeMs + DAY_MS / 2,
    isClosed: true,
  } as EvaluatedMoneyTrade;
}

/**
 * 4 slices x ~90 days over a 360-day 2024 backtest.
 * Zone_YearRound: one winner per month (12/12 profitable months, ~30d stagnation gaps).
 * Zone_6MonthDead: 9 wins in months 1-3, one loss in each of months 4-10 (7 losses),
 * 6 wins in months 11-12 → win rate 15/22 ≈ 68%, but a ~200d drawdown gap and only
 * 5 profitable of 12 active months.
 */
function makeSlices(): ValidationSliceRow[] {
  const mk = (idx: number, range: [number, number], trades: EvaluatedMoneyTrade[]) => ({
    index: idx,
    label: `${idx + 1}`,
    trainStartMs: 0,
    trainEndMs: 0,
    testStartMs: T0 + range[0] * DAY_MS,
    testEndMs: T0 + range[1] * DAY_MS,
    trainTrades: 0,
    purgedCount: 0,
    selectedZoneKeys: [ZONE_GOOD, ZONE_DEAD],
    strategy: {
      trades: trades.length,
      wins: 0,
      losses: 0,
      winRate: 0,
      profitFactor: 0,
      netMoney: 0,
      maxDdPct: 0,
      evaluatedTrades: trades,
      setupToZoneKey: new Map(trades.map((t) => [t.setup.id, t.setup.nodeTypeKey!])),
    },
    baseline: {
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      profitFactor: 0,
      netMoney: 0,
      maxDdPct: 0,
      evaluatedTrades: [],
      setupToZoneKey: new Map(),
    },
    lowSample: false,
  });

  const monthStart = (m: number) => Date.UTC(2024, m, 5);
  const good: EvaluatedMoneyTrade[] = [];
  for (let m = 0; m < 12; m++) {
    good.push(mkTrade(`g${m}`, ZONE_GOOD, monthStart(m), 10));
  }
  const dead: EvaluatedMoneyTrade[] = [];
  for (let m = 0; m < 3; m++) {
    for (let w = 0; w < 3; w++) dead.push(mkTrade(`dw${m}_${w}`, ZONE_DEAD, monthStart(m) + w * DAY_MS, 10));
  }
  for (let m = 3; m < 10; m++) {
    dead.push(mkTrade(`dl${m}`, ZONE_DEAD, monthStart(m), -6));
  }
  for (let m = 10; m < 12; m++) {
    for (let w = 0; w < 3; w++) dead.push(mkTrade(`dw${m}_${w}`, ZONE_DEAD, monthStart(m) + w * DAY_MS, 10));
  }
  const all = [...good, ...dead];
  const day = (ms: number) => Math.round((ms - T0) / DAY_MS);
  const byQuarter = (trades: EvaluatedMoneyTrade[], q: number) =>
    trades.filter((t) => day(t.setup.entryTimeMs) >= q * 90 && day(t.setup.entryTimeMs) < (q + 1) * 90);
  return [0, 1, 2, 3].map((q) => mk(q, [q * 90, (q + 1) * 90], byQuarter(all, q)));
}

describe('buildZoneStabilityRows stagnation gate', () => {
  const cfg: ValidationLabConfig = {
    ...DEFAULT_VALIDATION_LAB_CONFIG,
    stableMinOosTrades: 0,
  };
  const rows = buildZoneStabilityRows(makeSlices(), cfg, T0, T0 + 360 * DAY_MS);
  const byKey = new Map(rows.map((r) => [r.zoneKey, r]));

  it('Zone_YearRound stays stable and carries monthly stats', () => {
    const r = byKey.get(ZONE_GOOD)!;
    expect(r.maxStagnationDays).toBeLessThanOrEqual(90);
    expect(r.activeMonths).toBe(12);
    expect(r.profitableMonths).toBe(12);
    expect(r.totalMonths).toBe(12);
    expect(r.monthlyCells).toHaveLength(12);
    expect(r.status).toBe('stable');
  });

  it('Zone_6MonthDead gets mixed (long drawdown + losing months) despite good win rate', () => {
    const r = byKey.get(ZONE_DEAD)!;
    expect(r.oosWinRate).toBeGreaterThan(55);
    expect(r.maxStagnationDays).toBeGreaterThan(90);
    expect(r.profitableMonthsPct ?? 0).toBeLessThan(60);
    expect(r.status).toBe('mixed');
  });

  it('zero thresholds disable both gates', () => {
    const off: ValidationLabConfig = { ...cfg, maxStagnationDays: 0, stableMinProfitableMonthsPct: 0 };
    const rowsOff = buildZoneStabilityRows(makeSlices(), off, T0, T0 + 360 * DAY_MS);
    expect(rowsOff.find((r) => r.zoneKey === ZONE_DEAD)?.status).toBe('stable');
  });

  it('few active months (H1-style sparse zone) are exempt from the months gate', () => {
    // 2 slices x 1 winning month each (2 active months < 3): even a 100% required
    // profitable-months pct must not reject the zone
    const strictPct: ValidationLabConfig = { ...cfg, stableMinProfitableMonthsPct: 100 };
    const slices = [0, 1].map((i) => ({
      index: i,
      label: `${i + 1}`,
      trainStartMs: 0,
      trainEndMs: 0,
      testStartMs: T0 + (270 + i * 30) * DAY_MS,
      testEndMs: T0 + (300 + i * 30) * DAY_MS,
      trainTrades: 0,
      purgedCount: 0,
      selectedZoneKeys: [ZONE_GOOD],
      strategy: {
        trades: 1,
        wins: 1,
        losses: 0,
        winRate: 100,
        profitFactor: Infinity,
        netMoney: 10,
        maxDdPct: 0,
        evaluatedTrades: [mkTrade(`x${i}`, ZONE_GOOD, Date.UTC(2024, 10 + i, 5), 10)],
        setupToZoneKey: new Map([[`x${i}`, ZONE_GOOD]]),
      },
      baseline: {
        trades: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        profitFactor: 0,
        netMoney: 0,
        maxDdPct: 0,
        evaluatedTrades: [],
        setupToZoneKey: new Map(),
      },
      lowSample: false,
    }));
    const r = buildZoneStabilityRows(slices, strictPct, T0 + 270 * DAY_MS, T0 + 360 * DAY_MS)[0];
    expect(r.activeMonths).toBe(2);
    expect(r.profitableMonthsPct).toBe(100);
    expect(r.status).toBe('stable');
  });
});

describe('stabilitySortValue', () => {
  const mkRow = (over: Partial<ZoneStabilityRow> = {}): ZoneStabilityRow => ({
    zoneKey: 'Z',
    selectedCount: 4,
    totalSlices: 4,
    activeSelectedOosCount: 4,
    profitableOosCount: 3,
    oosWinSlicesPct: 75,
    selectedPct: 50,
    oosTrades: 10,
    oosWinRate: 60,
    oosProfitFactor: 1.5,
    oosNetMoney: 100,
    status: 'mixed',
    maxStagnationDays: 45,
    activeMonths: 6,
    profitableMonths: 4,
    totalMonths: 6,
    profitableMonthsPct: 66,
    monthlyCells: [],
    ...over,
  });
  const rank = (r: ZoneStabilityRow) => stabilitySortValue(r, 'status') as number;

  it('default status desc puts stable above mixed above unstable, profit-ordered within group', () => {
    const unstable = mkRow({ status: 'unstable', oosNetMoney: 999 });
    const mixed = mkRow({ status: 'mixed', oosNetMoney: 999 });
    const stableLow = mkRow({ status: 'stable', oosNetMoney: 10 });
    const stableHigh = mkRow({ status: 'stable', oosNetMoney: 500 });
    expect(rank(stableHigh)).toBeGreaterThan(rank(stableLow));
    expect(rank(stableLow)).toBeGreaterThan(rank(mixed));
    expect(rank(mixed)).toBeGreaterThan(rank(unstable));
    const sorted = sortByKey([stableLow, unstable, stableHigh, mixed], { key: 'status', desc: true }, stabilitySortValue);
    expect(sorted.map((r) => r.status)).toEqual(['stable', 'stable', 'mixed', 'unstable']);
    expect(sorted[0].oosNetMoney).toBe(500);
  });

  it('numeric columns sort exactly; Infinity PF does not crash', () => {
    const a = mkRow({ oosWinRate: 40, oosNetMoney: -100, maxStagnationDays: 30, profitableMonthsPct: 20 });
    const b = mkRow({ oosWinRate: 70, oosNetMoney: 300, maxStagnationDays: 120, profitableMonthsPct: 90 });
    for (const key of ['oosWinRate', 'oosNetMoney', 'maxStagnationDays', 'profitableMonthsPct'] as const) {
      expect(stabilitySortValue(a, key) as number).toBeLessThan(stabilitySortValue(b, key) as number);
    }
    const infPf = mkRow({ oosProfitFactor: Infinity });
    expect(stabilitySortValue(infPf, 'oosProfitFactor')).toBe(999999);
    expect(stabilitySortValue(mkRow({ profitableMonthsPct: null }), 'profitableMonthsPct')).toBe(-1);
    expect(stabilitySortValue(mkRow({ zoneKey: 'M5 Z' }), 'zoneKey')).toBe('M5 Z');
    expect(stabilitySortValue(mkRow(), 'selectedPct')).toBe(50);
    expect(stabilitySortValue(mkRow(), 'oosTrades')).toBe(10);
  });
});
