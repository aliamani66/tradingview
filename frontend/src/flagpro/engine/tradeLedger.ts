import { Candle } from '../../types/chart';
import { tradeAllowedByZoneLock } from './zoneLock';
import {
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  SimulatedTradeSetup,
} from '../types';
import { stableBoxKey } from './nodeKey';
import { advanceEnteredTrade } from './tradeSimulator';

/**
 * Trade ledger: a trade that has entered is a fact, like a position opened in the live market.
 *
 * The pipeline rebuilds every node and every trade from scratch on each candle, so a node that is later
 * absorbed, re-anchored or dropped takes its trade with it. The ledger records each trade the first time
 * it is seen and keeps it from then on: entry, stop loss, targets and the node's name stay as they were,
 * only the outcome keeps following price. A node that is gone is kept beside its trade as it was last seen.
 */
interface LedgerEntry {
  trade: SimulatedTradeSetup;
  /** Last seen state of the trade's node */
  box: FlagBoxItem | null;
  boxKey: string;
  /** The trade passed the chart's role filter at least once */
  active: boolean;
  /** Market time at which the node was first found missing; 0 while the node exists */
  removedAtMs: number;
}

export interface TradeLedger {
  scopeKey: string;
  lastTimeMs: number;
  entries: Map<string, LedgerEntry>;
}

export function createTradeLedger(): TradeLedger {
  return { scopeKey: '', lastTimeMs: 0, entries: new Map() };
}

// Settings that change how the chart looks but not which trades exist
const DISPLAY_ONLY_SETTINGS: Array<keyof FlagProSettings> = [
  'autoDrawTrades',
  'showTradeShading',
  'uniqueTradeColors',
  'boxesVisible',
  'boxFillOpacity',
  'showMiddleLine',
  'showBoxLabels',
  'labelFormat',
  'showChartZigZag',
  'smartDisplayMode',
  'enableProximityRadar',
];

/** Everything the recorded trades depend on. A different key starts a new ledger. */
export function tradeLedgerScopeKey(
  symbol: string,
  chartTf: string,
  settings: FlagProSettings,
  isReplay: boolean
): string {
  const relevant: Record<string, unknown> = { ...settings };
  for (const k of DISPLAY_ONLY_SETTINGS) delete relevant[k];
  return `${symbol}|${chartTf}|${isReplay ? 'replay' : 'live'}|${JSON.stringify(relevant)}`;
}

const tradeKey = (t: SimulatedTradeSetup) =>
  `${t.tf}|${t.isBuy ? 'B' : 'S'}|${t.entryTimeMs}|${t.entryPrice}`;

const boxKeyOf = (b: FlagBoxItem) => stableBoxKey(b);

/** Fresh outcome from the engine on top of the recorded trade: what was true at entry does not change. */
function withFreshOutcome(recorded: SimulatedTradeSetup, fresh: SimulatedTradeSetup): SimulatedTradeSetup {
  const base: SimulatedTradeSetup = {
    ...recorded,
    id: fresh.id,
    boxId: fresh.boxId,
    passesRoleFilter: fresh.passesRoleFilter,
    rejectedByChartFilter: fresh.rejectedByChartFilter,
  };
  // A closed trade stays closed
  if (recorded.isClosed) return base;
  return {
    ...base,
    slModes: fresh.slModes,
    tp1TimeMs: fresh.tp1TimeMs,
    tp2TimeMs: fresh.tp2TimeMs,
    tp3TimeMs: fresh.tp3TimeMs,
    tp4TimeMs: fresh.tp4TimeMs,
    tp5TimeMs: fresh.tp5TimeMs,
    tp6TimeMs: fresh.tp6TimeMs,
    mfeR: fresh.mfeR,
    mfeTimeMs: fresh.mfeTimeMs,
    hitTP: fresh.hitTP,
    isClosed: fresh.isClosed,
    exitTimeMs: fresh.exitTimeMs,
    realizedR: fresh.realizedR,
    scaleOutAvgR: fresh.scaleOutAvgR,
  };
}

/**
 * Records the snapshot's trades in the ledger and returns the snapshot with every recorded trade in it.
 * `nowMs` is the market time of the snapshot; when it moves backward (replay restarted or cut earlier)
 * or `scopeKey` changes, the ledger starts over.
 */
export function applyTradeLedger(params: {
  ledger: TradeLedger;
  snapshot: FlagProComputedSnapshot;
  nowMs: number;
  scopeKey: string;
  /** Finest candles available up to `nowMs`, used to carry on trades whose node is gone */
  exitCandles: Candle[];
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): FlagProComputedSnapshot {
  const { ledger, snapshot, nowMs, scopeKey, exitCandles, settings, pointSize, pipSize } = params;

  if (ledger.scopeKey !== scopeKey || nowMs < ledger.lastTimeMs) {
    ledger.entries.clear();
    ledger.scopeKey = scopeKey;
  }
  ledger.lastTimeMs = nowMs;

  const boxById = new Map(snapshot.boxes.map((b) => [b.id, b]));
  const boxByKey = new Map(snapshot.boxes.map((b) => [boxKeyOf(b), b]));
  const activeIds = new Set(snapshot.trades.map((t) => t.id));
  const seen = new Set<string>();

  for (const fresh of snapshot.allEvaluatedTrades) {
    const key = tradeKey(fresh);
    seen.add(key);
    const box = boxById.get(fresh.boxId) ?? null;
    const entry = ledger.entries.get(key);
    if (!entry) {
      ledger.entries.set(key, {
        trade: fresh,
        box: box ? { ...box } : null,
        boxKey: box ? boxKeyOf(box) : '',
        active: activeIds.has(fresh.id),
        removedAtMs: 0,
      });
      continue;
    }
    entry.removedAtMs = 0;
    entry.trade = { ...withFreshOutcome(entry.trade, fresh), nodeRemovedAtMs: undefined };
    if (box) {
      entry.box = { ...box };
      entry.boxKey = boxKeyOf(box);
    }
    if (activeIds.has(fresh.id)) entry.active = true;
  }

  const frozenBoxes: FlagBoxItem[] = [];
  for (const [key, entry] of ledger.entries) {
    if (seen.has(key)) continue;

    // The engine no longer reports this trade: carry it on from what was recorded
    entry.trade = advanceEnteredTrade({ trade: entry.trade, exitSeries: exitCandles, settings, pointSize, pipSize });

    const liveBox = entry.boxKey ? boxByKey.get(entry.boxKey) : undefined;
    if (liveBox) {
      entry.removedAtMs = 0;
      entry.trade = { ...entry.trade, boxId: liveBox.id, nodeRemovedAtMs: undefined };
      continue;
    }
    if (!entry.box) continue;

    // Only an unbroken node still inside the pipeline window was really removed; a broken node or one
    // the window left behind just ended normally and gets no "removed" mark.
    if (entry.box.isMitigated || entry.box.t1Ms < snapshot.minTimeMs) continue;

    if (entry.removedAtMs === 0) entry.removedAtMs = nowMs;
    const endMs = Math.max(entry.box.t2Ms, entry.trade.entryTimeMs);
    const frozen: FlagBoxItem = {
      ...entry.box,
      id: `frozen_${key}`,
      isFrozenTradeBox: true,
      removedAtMs: entry.removedAtMs,
      isMitigated: true,
      mitigationTimeMs: endMs,
      t2Ms: endMs,
      hasTradeEntered: entry.active,
    };
    entry.trade = { ...entry.trade, boxId: frozen.id, nodeRemovedAtMs: entry.removedAtMs };
    // Once the trade has closed the frozen node is no longer drawn; the trade stays in the stats
    if (entry.active && !entry.trade.isClosed) frozenBoxes.push(frozen);
  }

  const all = Array.from(ledger.entries.values()).sort(
    (a, b) => a.trade.entryTimeMs - b.trade.entryTimeMs
  );
  const allEvaluatedTrades = all.map((e) => e.trade);
  // A recorded trade keeps the node name it had at entry, so re-check the lock on what is shown
  const trades = all
    .filter((e) => e.active && tradeAllowedByZoneLock(e.trade, settings.zoneLock))
    .map((e) => e.trade);

  // Same rule as the dashboard: only closed trades count, open ones are outside win rate and net R
  const wins = trades.filter((t) => t.isClosed && (t.scaleOutAvgR > 0 || t.realizedR > 0)).length;
  const losses = trades.filter(
    (t) => t.isClosed && t.scaleOutAvgR <= 0 && t.realizedR <= 0
  ).length;
  const closedCount = wins + losses;

  return {
    ...snapshot,
    boxes: frozenBoxes.length > 0 ? [...snapshot.boxes, ...frozenBoxes] : snapshot.boxes,
    visibleBoxes:
      frozenBoxes.length > 0 ? [...snapshot.visibleBoxes, ...frozenBoxes] : snapshot.visibleBoxes,
    trades,
    allEvaluatedTrades,
    stats: {
      ...snapshot.stats,
      totalTrades: trades.length,
      wins,
      losses,
      openTrades: trades.filter((t) => !t.isClosed).length,
      winRate: closedCount > 0 ? Number(((wins / closedCount) * 100).toFixed(1)) : 0,
      netR: trades.reduce((acc, t) => acc + (t.isClosed ? t.realizedR : 0), 0),
    },
  };
}
