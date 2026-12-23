import { admitPatternTrades } from './tradeSimulator';
import { summarizeTradeStats } from './tradeStatsSummary';
import { Candle } from '../../types/chart';
import { evaluateTradeWithExitModel } from './exitModelEvaluator';
import { resolveTradeExecutionSpec, tradeAllowedByZoneLock } from './zoneLock';
import {
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
} from '../types';
import { stableBoxKey } from './nodeKey';
import { advanceEnteredTrade, cloneTradeWithExecution } from './tradeSimulator';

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
  /** The zone lock in force when the trade was first recorded did not allow it (used in 'keep' mode) */
  lockBlocked: boolean;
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
  'showStructureLabels',
  'showIndepPivotMarkers',
  'showIndepPivotLabels',
  'indepMarkerStyle',
  'indepMarkerColorMode',
  'zigZagBullColor',
  'zigZagBearColor',
  'indepHighColor',
  'indepLowColor',
  'lsBullColor',
  'lsBearColor',
  'oInnerBullColor',
  'oInnerBearColor',
  'rsBullColor',
  'rsBearColor',
  'comboBullColor',
  'comboBearColor',
  'dpBullColor',
  'dpBearColor',
  'swapBullColor',
  'swapBearColor',
  'enableOriginLines',
  'originLowColor',
  'originHighColor',
  'showRtpLines',
  'showEngulfLabels',
  'smartDisplayMode',
];

/**
 * Separates the trade scope from the lock part of a scope key. JSON never writes this character
 * unescaped, so it cannot occur inside either part.
 */
export const LEDGER_LOCK_PART_SEPARATOR = '\u0001';

/**
 * Settings a zone-lock apply from the dashboard changes (it sends `slMode` / `exitModel` with the lock).
 * They form the lock part of the key: in 'reset' mode a change starts a new ledger, in 'keep' mode it does not.
 */
const LOCK_PART_SETTINGS = ['zoneLock', 'slMode', 'exitModel'] as const;

const scopePartOf = (key: string) => key.split(LEDGER_LOCK_PART_SEPARATOR)[0];

/**
 * Everything the recorded trades depend on. A different key starts a new ledger, except that in
 * 'keep' mode a change of the lock part only (`zoneLock`, `slMode`) keeps it (see `applyTradeLedger`).
 * `zoneLockApplyMode` itself is not part of the key, so switching the mode never clears the ledger.
 */
export function tradeLedgerScopeKey(
  symbol: string,
  chartTf: string,
  settings: FlagProSettings,
  isReplay: boolean
): string {
  const relevant: Record<string, unknown> = { ...settings };
  for (const k of DISPLAY_ONLY_SETTINGS) delete relevant[k];
  delete relevant.zoneLockApplyMode;
  const lockPart: Record<string, unknown> = {};
  for (const k of LOCK_PART_SETTINGS) {
    lockPart[k] = settings[k] ?? null;
    delete relevant[k];
  }
  return `${symbol}|${chartTf}|${isReplay ? 'replay' : 'live'}|${JSON.stringify(relevant)}${LEDGER_LOCK_PART_SEPARATOR}${JSON.stringify(lockPart)}`;
}

const tradeKey = (t: SimulatedTradeSetup) =>
  `${t.tf}|${t.isBuy ? 'B' : 'S'}|${t.entryTimeMs}|${t.entryPrice}`;

const boxKeyOf = (b: FlagBoxItem) => stableBoxKey(b);

/**
 * The fresh outcome of the stop the trade entered with, when the engine now uses another stop for it.
 * In 'keep' mode the SL mode can change (it comes with a zone-lock apply) without a new ledger; the
 * recorded trade keeps its own stop, so its outcome is read from the same SL track of the fresh trade.
 */
function ownStopOutcome(recorded: SimulatedTradeSetup, fresh: SimulatedTradeSetup): SingleSlModeOutcome | null {
  if (fresh.slPrice === recorded.slPrice) return null;
  for (const mode of STOP_LOSS_MODES_ORDER) {
    const was = recorded.slModes?.[mode];
    const now = fresh.slModes?.[mode];
    if (was && now && was.slPrice === recorded.slPrice && now.slPrice === recorded.slPrice) return now;
  }
  return null;
}

function resolveLedgerEntryTrade(
  rawTrade: SimulatedTradeSetup,
  settings: FlagProSettings,
  keepOnLockChange: boolean
): SimulatedTradeSetup {
  const recordedSlMode =
    rawTrade.appliedSlMode ??
    STOP_LOSS_MODES_ORDER.find((m) => rawTrade.slModes?.[m]?.slPrice === rawTrade.slPrice) ??
    settings.slMode;
  const spec = resolveTradeExecutionSpec(
    rawTrade,
    settings.zoneLock,
    recordedSlMode,
    settings.exitModel
  );
  const targetSlMode =
    spec === null || keepOnLockChange
      ? recordedSlMode
      : spec.slMode;
  const targetExitModel = spec ? spec.exitModel : settings.exitModel;
  const matchedRule = spec?.rule ?? null;

  const modeRes = rawTrade.slModes?.[targetSlMode];
  const syntheticStaleSlMode =
    Boolean(modeRes) &&
    modeRes!.slPrice === rawTrade.slPrice &&
    (modeRes!.isClosed !== rawTrade.isClosed ||
      modeRes!.scaleOutAvgR !== rawTrade.scaleOutAvgR ||
      modeRes!.hitTP !== rawTrade.hitTP);
  const evalSource = syntheticStaleSlMode
    ? ({ ...rawTrade, slModes: undefined } as unknown as SimulatedTradeSetup)
    : rawTrade;

  const ev = evaluateTradeWithExitModel(
    evalSource,
    targetSlMode,
    targetExitModel,
    matchedRule
  );
  return cloneTradeWithExecution(rawTrade, ev);
}

/** Fresh outcome from the engine on top of the recorded trade: what was true at entry does not change. */
function withFreshOutcome(recorded: SimulatedTradeSetup, fresh: SimulatedTradeSetup): SimulatedTradeSetup {
  const base: SimulatedTradeSetup = {
    ...recorded,
    id: fresh.id,
    boxId: fresh.boxId,
    passesRoleFilter: fresh.passesRoleFilter,
    rejectedByChartFilter: fresh.rejectedByChartFilter,
  };
  // A closed trade stays closed, while fresh slModes still allow re-evaluating other exit/SL tracks
  if (recorded.isClosed) {
    return fresh.slModes ? { ...base, slModes: fresh.slModes } : base;
  }
  const own = ownStopOutcome(recorded, fresh);
  if (own) {
    const tpTimes = own.tpTimes ?? [];
    return {
      ...base,
      slModes: fresh.slModes,
      tp1TimeMs: tpTimes[0] ?? 0,
      tp2TimeMs: tpTimes[1] ?? 0,
      tp3TimeMs: tpTimes[2] ?? 0,
      tp4TimeMs: tpTimes[3] ?? 0,
      tp5TimeMs: tpTimes[4] ?? 0,
      tp6TimeMs: tpTimes[5] ?? 0,
      mfeR: own.mfeR ?? recorded.mfeR ?? 0,
      mfeTimeMs: own.mfeTimeMs ?? recorded.mfeTimeMs ?? 0,
      hitTP: own.hitTP,
      isClosed: own.isClosed,
      exitTimeMs: own.exitTimeMs,
      realizedR: own.standardR,
      scaleOutAvgR: own.scaleOutAvgR,
    };
  }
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

  // 'keep': applying, changing or removing a zone lock (and the SL mode sent with it) keeps earlier trades
  const keepOnLockChange = settings.zoneLockApplyMode === 'keep';
  const sameScope =
    ledger.scopeKey === scopeKey ||
    (keepOnLockChange && scopePartOf(ledger.scopeKey) === scopePartOf(scopeKey));
  if (!sameScope || nowMs < ledger.lastTimeMs) ledger.entries.clear();
  ledger.scopeKey = scopeKey;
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
      const initSpec = resolveTradeExecutionSpec(
        fresh,
        settings.zoneLock,
        settings.slMode,
        settings.exitModel
      );
      const recordedTrade =
        initSpec && !fresh.appliedSlMode
          ? { ...fresh, appliedSlMode: initSpec.slMode }
          : fresh;
      ledger.entries.set(key, {
        trade: recordedTrade,
        box: box ? { ...box } : null,
        boxKey: box ? boxKeyOf(box) : '',
        active: activeIds.has(fresh.id),
        removedAtMs: 0,
        lockBlocked: !tradeAllowedByZoneLock(fresh, settings.zoneLock),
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
    const resolvedForFrozen = resolveLedgerEntryTrade(entry.trade, settings, keepOnLockChange);
    if (entry.active && !(keepOnLockChange && entry.lockBlocked) && !resolvedForFrozen.isClosed) {
      frozenBoxes.push(frozen);
    }
  }

  const all = Array.from(ledger.entries.values()).sort(
    (a, b) => a.trade.entryTimeMs - b.trade.entryTimeMs
  );
  const allEvaluatedTrades = all.map((e) => e.trade);
  // 'reset': the current lock decides (a recorded trade keeps the node name it had at entry, so re-check it).
  // 'keep': the lock in force when the trade was first recorded decided, so earlier trades stay.
  const candidates = all
    .filter(
      (e) =>
        e.active &&
        (keepOnLockChange ? !e.lockBlocked : tradeAllowedByZoneLock(e.trade, settings.zoneLock))
    )
    .map((e) => resolveLedgerEntryTrade(e.trade, settings, keepOnLockChange));

  // One shared rule (M-01 / M-02): only closed trades are a win or a loss, open ones are outside win rate and net R
  const trades=admitPatternTrades(candidates,settings);
  const tradeStats = summarizeTradeStats(trades);

  return {
    ...snapshot,
    boxes: frozenBoxes.length > 0 ? [...snapshot.boxes, ...frozenBoxes] : snapshot.boxes,
    visibleBoxes:
      frozenBoxes.length > 0 ? [...snapshot.visibleBoxes, ...frozenBoxes] : snapshot.visibleBoxes,
    trades,
    allEvaluatedTrades,
    stats: {
      ...snapshot.stats,
      ...tradeStats,
    },
  };
}
