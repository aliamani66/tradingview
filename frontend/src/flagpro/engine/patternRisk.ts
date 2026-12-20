import type { ExitStrategyModel, StopLossMode } from '../types';

export interface RiskCapSpec {
  readonly value: number;
  readonly unit: 'USD' | 'PCT';
}

export interface PatternRiskPolicy {
  version: 1;
  order: 'entry_then_opportunity';
  money: import('../dashboard/patternLab/contracts').PatternLabMoneyConfig;
  maxOpenRisk: RiskCapSpec;
  maxEquityDd: RiskCapSpec;
}

export function validPatternRisk(value: unknown): value is PatternRiskPolicy {
  const p=value as PatternRiskPolicy | undefined;
  if (!p || p.version!==1 || p.order!=='entry_then_opportunity' ||
      !isValidCap(p.maxOpenRisk) || !isValidCap(p.maxEquityDd) || !p.money) return false;
  const m=p.money;
  return [m.startingBalance,m.lotSize,m.pipValuePerStdLot,m.riskPerTradeUsd].every(v=>Number.isFinite(v)&&v>0)
    && [m.minStopPips,m.commissionPerLot].every(v=>Number.isFinite(v)&&v>=0)
    && [m.swapBuyPerLotPerNight,m.swapSellPerLotPerNight].every(Number.isFinite)
    && (m.sizingMode==='fixed_lot'||m.sizingMode==='fixed_risk_usd');
}

export interface RiskCapTrade {
  readonly opportunityKey: string;
  readonly ownerExecutionKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly riskMoney: number;
  readonly netMoney: number;
  readonly appliedLot: number;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

export type RiskRejectReason =
  | 'max_open_risk'
  | 'insufficient_balance'
  | 'invalid_risk';

export interface RejectedRiskTrade {
  readonly opportunityKey: string;
  readonly ownerExecutionKey: string;
  readonly entryTimeMs: number;
  readonly reason: RiskRejectReason;
}

export interface RiskCapReplayResult {
  readonly accepted: readonly RiskCapTrade[];
  readonly rejected: readonly RejectedRiskTrade[];
  readonly openAtEnd: readonly RiskCapTrade[];
  readonly finalBalance: number;
  readonly peakBalance: number;
  readonly maxRealizedDdMoney: number;
  readonly maxRealizedDdPct: number;
  readonly maxObservedOpenRisk: number;
  readonly maxSingleTradeRiskMoney: number;
  readonly measuredEquityDdMoney?: number;
  readonly measuredEquityDdPct?: number;
  readonly equityDdCapBreached: boolean;
  readonly previewOnly: boolean;
  readonly missingCaps: readonly ('maxOpenRisk' | 'maxEquityDd')[];
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidCap(cap: RiskCapSpec | null | undefined): cap is RiskCapSpec {
  if (!cap) return false;
  if (!Number.isFinite(cap.value) || cap.value <= 0) return false;
  if (cap.unit === 'PCT' && cap.value > 100) return false;
  return cap.unit === 'USD' || cap.unit === 'PCT';
}

/**
 * Single-source-of-truth portfolio risk enforcement shared between Pattern Lab and chart/replay engines (PL-24 / PL-41).
 * - Settles older open trades strictly before `entryTimeMs`.
 * - Processes simultaneous entries sorted by `opportunityKey` codepoint order.
 * - Settles same-bar exits (`exitTimeMs === entryTimeMs`) strictly AFTER the entire entry group.
 * - Never reads future `maeR` for admission decisions.
 */
export function applySharedPortfolioRiskCaps(params: {
  trades: readonly RiskCapTrade[];
  startingBalance: number;
  maxOpenRisk?: RiskCapSpec | null;
  maxEquityDd?: RiskCapSpec | null;
  cutoffExclusiveMs?: number;
  exactMaxEquityDdMoney?: number;
  exactMaxEquityDdPct?: number;
  initialOpenTrades?: readonly RiskCapTrade[];
}): RiskCapReplayResult {
  const {
    trades,
    startingBalance,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs = Number.POSITIVE_INFINITY,
    initialOpenTrades = [],
  } = params;

  const missingCaps: ('maxOpenRisk' | 'maxEquityDd')[] = [];
  const validOpenRiskCap = isValidCap(maxOpenRisk);
  const validDdCap = isValidCap(maxEquityDd);
  if (!validOpenRiskCap) missingCaps.push('maxOpenRisk');
  if (!validDdCap) missingCaps.push('maxEquityDd');

  const sorted = [...trades].sort(
    (a, b) => a.entryTimeMs - b.entryTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
  );

  let balance = startingBalance;
  let peakBalance = startingBalance;
  let maxRealizedDdMoney = 0;
  let maxRealizedDdPct = 0;
  let openRisk = 0;
  let maxObservedOpenRisk = 0;
  let maxSingleTradeRiskMoney = 0;

  const activeOpen: RiskCapTrade[] = [];
  for (const carried of initialOpenTrades) {
    activeOpen.push(carried);
    openRisk += carried.riskMoney;
  }
  if (openRisk > maxObservedOpenRisk) maxObservedOpenRisk = openRisk;

  const accepted: RiskCapTrade[] = [];
  const rejected: RejectedRiskTrade[] = [];

  const settleUpTo = (ts: number, inclusive: boolean): void => {
    const due: RiskCapTrade[] = [];
    let write = 0;
    for (let i = 0; i < activeOpen.length; i += 1) {
      const pos = activeOpen[i];
      const closedKnown =
        pos.isClosed && pos.exitTimeMs > 0 && pos.exitTimeMs < cutoffExclusiveMs;
      const shouldSettle =
        closedKnown && (inclusive ? pos.exitTimeMs <= ts : pos.exitTimeMs < ts);
      if (shouldSettle) due.push(pos);
      else activeOpen[write++] = pos;
    }
    activeOpen.length = write;

    due.sort(
      (a, b) => a.exitTimeMs - b.exitTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
    );
    for (const pos of due) {
      openRisk -= pos.riskMoney;
      balance += pos.netMoney;
      if (balance > peakBalance) peakBalance = balance;
      const dd = peakBalance - balance;
      if (dd > maxRealizedDdMoney) maxRealizedDdMoney = dd;
      const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
      if (ddPct > maxRealizedDdPct) maxRealizedDdPct = ddPct;
    }
    if (openRisk < 1e-12) openRisk = 0;
  };

  let idx = 0;
  while (idx < sorted.length) {
    const groupTime = sorted[idx].entryTimeMs;
    settleUpTo(groupTime, false);

    const groupBalanceBase = balance;
    const groupOpenRiskLimit = validOpenRiskCap
      ? maxOpenRisk!.unit === 'USD'
        ? maxOpenRisk!.value
        : (groupBalanceBase * maxOpenRisk!.value) / 100
      : Number.POSITIVE_INFINITY;

    let end = idx;
    while (end < sorted.length && sorted[end].entryTimeMs === groupTime) end += 1;

    for (let j = idx; j < end; j += 1) {
      const tr = sorted[j];
      if (!Number.isFinite(tr.riskMoney) || tr.riskMoney <= 0) {
        rejected.push({
          opportunityKey: tr.opportunityKey,
          ownerExecutionKey: tr.ownerExecutionKey,
          entryTimeMs: tr.entryTimeMs,
          reason: 'invalid_risk',
        });
        continue;
      }
      if (balance <= 0) {
        rejected.push({
          opportunityKey: tr.opportunityKey,
          ownerExecutionKey: tr.ownerExecutionKey,
          entryTimeMs: tr.entryTimeMs,
          reason: 'insufficient_balance',
        });
        continue;
      }
      if (openRisk + tr.riskMoney > groupOpenRiskLimit + 1e-12) {
        rejected.push({
          opportunityKey: tr.opportunityKey,
          ownerExecutionKey: tr.ownerExecutionKey,
          entryTimeMs: tr.entryTimeMs,
          reason: 'max_open_risk',
        });
        continue;
      }

      accepted.push(tr);
      activeOpen.push(tr);
      openRisk += tr.riskMoney;
      if (openRisk > maxObservedOpenRisk) maxObservedOpenRisk = openRisk;
      if (tr.riskMoney > maxSingleTradeRiskMoney) maxSingleTradeRiskMoney = tr.riskMoney;
    }

    settleUpTo(groupTime, true);
    idx = end;
  }

  settleUpTo(cutoffExclusiveMs - 1, true);

  const ddMoneyForCheck = params.exactMaxEquityDdMoney ?? maxRealizedDdMoney;
  const ddPctForCheck = params.exactMaxEquityDdPct ?? maxRealizedDdPct;
  let equityDdCapBreached = false;
  if (validDdCap) {
    equityDdCapBreached =
      maxEquityDd!.unit === 'USD'
        ? ddMoneyForCheck > maxEquityDd!.value + 1e-12
        : ddPctForCheck > maxEquityDd!.value + 1e-12;
  }

  return {
    accepted,
    rejected,
    openAtEnd: [...activeOpen],
    finalBalance: balance,
    peakBalance,
    maxRealizedDdMoney,
    maxRealizedDdPct,
    maxObservedOpenRisk,
    maxSingleTradeRiskMoney,
    equityDdCapBreached,
    previewOnly: missingCaps.length > 0,
    missingCaps,
  };
}
