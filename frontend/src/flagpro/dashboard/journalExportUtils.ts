import type { BacktestTrade } from '../backtest/tradePass';
import { formatEntryContextSummaryFa, resolveRoomRForSlMode } from '../engine/entryContextEngine';
import { tpLevelToR, type ExitStrategyModel, type StopLossMode } from '../types';
import type { EvaluatedMoneyTrade } from './analyticsEngine';
import { roundWholeDollar } from './dashboardFormat';

export interface JournalCsvRow {
  symbol: string;
  tfTag: string;
  nodeName: string;
  roleTag: string;
  passportDescriptionFa: string;
  causalChain: string;
  fractalChain: string;
  side: 'BUY' | 'SELL';
  entryTimeUtc: string;
  entryPrice: string;
  riskPips: string;
  appliedSlMode: string;
  appliedExitModel: string;
  resolvedSlPrice: string;
  resolvedExitPrice: string;
  resolvedR: string;
  mfeR: string;
  netMoney: string;
  exitReason: string;
  matchedRuleLabel: string;
  matchedRuleId: string;
  h1Trend: string;
  m15Trend: string;
  trendAlignment: string;
  approachSpeed: string;
  launchedFromHtf: string;
  launchedFromRole: string;
  opposingWallTf: string;
  opposingWallRole: string;
  roomPips: string;
  roomR: string;
  roomBucket: string;
  entryContextFa: string;
  appliedLot: string;
  oversizedRisk: string;
}

export interface JournalFilterState {
  search?: string;
  tfFilter?: string;
  ruleFilter?: string;
  outcomeFilter?: string;
}

const csvCell = (v: string): string => `"${v.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;

export function buildJournalCsvRows(
  symbol: string,
  evaluatedTrades: EvaluatedMoneyTrade[],
  digits: number
): JournalCsvRow[] {
  return evaluatedTrades.map((row) => {
    const t = row.setup;
    const slPrice = row.resolvedSlPrice ?? t.slPrice;
    const exitPrice = row.resolvedExitPrice ?? 0;
    const rVal = row.resolvedR ?? row.effectiveR;
    const slModeMfe = row.appliedSlMode ? t.slModes?.[row.appliedSlMode]?.mfeR : undefined;
    const mfeVal = row.mfeR ?? slModeMfe ?? t.mfeR;
    const ec = t.entryContext;
    const resolvedRoom = ec ? resolveRoomRForSlMode(t, row.appliedSlMode ?? 'atr_buffer') : null;
    const roomRVal = resolvedRoom ? resolvedRoom.roomR : ec?.roomR ?? null;
    return {
      symbol,
      tfTag: t.tfTag,
      nodeName: t.nodeName || t.conciseRole,
      roleTag: t.roleTag || t.conciseRole || '',
      passportDescriptionFa: t.passport?.descriptionFa ?? '',
      causalChain: t.passport?.causalChainText ?? '',
      fractalChain: t.passport?.fractalChainText ?? '',
      side: t.isBuy ? 'BUY' : 'SELL',
      entryTimeUtc: new Date(t.entryTimeMs).toISOString(),
      entryPrice: t.entryPrice.toFixed(digits),
      riskPips: Number.isFinite(row.riskPips) ? row.riskPips.toFixed(1) : '',
      appliedSlMode: row.appliedSlMode ?? 'atr_buffer',
      appliedExitModel: row.appliedExitModel ?? 'scale_out_be',
      resolvedSlPrice: slPrice.toFixed(digits),
      resolvedExitPrice: exitPrice > 0 ? exitPrice.toFixed(digits) : '',
      resolvedR: String(rVal),
      mfeR: typeof mfeVal === 'number' && Number.isFinite(mfeVal) ? mfeVal.toFixed(2) : '',
      netMoney: String(roundWholeDollar(row.netMoney)),
      exitReason: row.resolvedExitReason ?? row.outcomeLabel,
      matchedRuleLabel: row.matchedRuleLabel ?? '',
      matchedRuleId: row.matchedRuleId ?? row.setup.matchedRuleId ?? '',
      h1Trend: ec?.h1Trend ?? '',
      m15Trend: ec?.m15Trend ?? '',
      trendAlignment: ec?.trendAlignment ?? '',
      approachSpeed: ec?.approachSpeed ?? '',
      launchedFromHtf: ec?.launchedFromHtfTf ?? '',
      launchedFromRole: ec?.launchedFromHtfRole ?? '',
      opposingWallTf: ec?.opposingWallTf ?? '',
      opposingWallRole: ec?.opposingWallRole ?? '',
      roomPips: ec?.roomPips != null ? ec.roomPips.toFixed(1) : '',
      roomR: roomRVal != null ? roomRVal.toFixed(2) : '',
      roomBucket: resolvedRoom ? resolvedRoom.roomBucket : ec?.roomBucket ?? '',
      entryContextFa: formatEntryContextSummaryFa(t, row.appliedSlMode ?? 'atr_buffer') ?? '',
      appliedLot: row.appliedLot != null ? row.appliedLot.toFixed(2) : '',
      oversizedRisk: row.isOversizedForRisk ? 'OVERSIZED_MIN_LOT' : '',
    };
  });
}

export function buildDashboardJournalCsv(
  symbol: string,
  evaluatedTrades: EvaluatedMoneyTrade[],
  digits: number
): string {
  const header = [
    'Symbol',
    'Timeframe',
    'NodeName',
    'Side',
    'EntryTimeUTC',
    'EntryPrice',
    'AppliedSlMode',
    'AppliedExitModel',
    'ResolvedSlPrice',
    'ResolvedExitPrice',
    'ResolvedR',
    'NetMoney',
    'MatchedRule',
    'ExitReason',
    'RoleTag',
    'PassportDescriptionFa',
    'CausalChain',
    'FractalChain',
    'RiskPips',
    'MfeR',
    'H1_Trend',
    'M15_Trend',
    'TrendAlignment',
    'ApproachSpeed',
    'LaunchedFromHTF',
    'LaunchedFromRole',
    'OpposingWallTF',
    'OpposingWallRole',
    'RoomPips',
    'RoomR',
    'RoomBucket',
    'EntryContextFa',
    'AppliedLot',
    'OversizedRisk',
    'MatchedRuleId',
  ].join(',');
  const rows = buildJournalCsvRows(symbol, evaluatedTrades, digits).map((r) =>
    [
      r.symbol,
      r.tfTag,
      csvCell(r.nodeName),
      r.side,
      r.entryTimeUtc,
      r.entryPrice,
      r.appliedSlMode,
      r.appliedExitModel,
      r.resolvedSlPrice,
      r.resolvedExitPrice,
      r.resolvedR,
      r.netMoney,
      csvCell(r.matchedRuleLabel),
      csvCell(r.exitReason),
      csvCell(r.roleTag),
      csvCell(r.passportDescriptionFa),
      csvCell(r.causalChain),
      csvCell(r.fractalChain),
      r.riskPips,
      r.mfeR,
      r.h1Trend,
      r.m15Trend,
      r.trendAlignment,
      r.approachSpeed,
      r.launchedFromHtf,
      csvCell(r.launchedFromRole),
      r.opposingWallTf,
      csvCell(r.opposingWallRole),
      r.roomPips,
      r.roomR,
      r.roomBucket,
      csvCell(r.entryContextFa),
      r.appliedLot,
      r.oversizedRisk,
      csvCell(r.matchedRuleId),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

export function toInspectableBacktestTrade(
  row: EvaluatedMoneyTrade,
  matchedBox:
    | {
        t1Ms: number;
        t2Ms: number;
        top: number;
        bottom: number;
        confirmationTimeMs: number;
      }
    | undefined,
  slFallback: StopLossMode,
  exitFallback: ExitStrategyModel
): BacktestTrade {
  const existingGeom = (row.setup as BacktestTrade).boxGeometry;
  return {
    ...(row.setup as BacktestTrade),
    appliedSlMode: row.appliedSlMode ?? row.setup.appliedSlMode ?? slFallback,
    appliedExitModel: row.appliedExitModel ?? row.setup.appliedExitModel ?? exitFallback,
    matchedRuleLabel: row.matchedRuleLabel ?? row.setup.matchedRuleLabel,
    ...(!existingGeom && matchedBox
      ? {
          boxGeometry: {
            t1Ms: matchedBox.t1Ms,
            t2Ms: matchedBox.t2Ms,
            top: matchedBox.top,
            bottom: matchedBox.bottom,
            confirmationTimeMs: matchedBox.confirmationTimeMs,
          },
        }
      : {}),
  };
}

export function filterJournalRows(
  evaluatedTrades: EvaluatedMoneyTrade[],
  filter: JournalFilterState
): EvaluatedMoneyTrade[] {
  const q = (filter.search ?? '').trim().toLowerCase();
  const tfFilter = filter.tfFilter ?? 'ALL';
  const ruleFilter = filter.ruleFilter ?? 'ALL';
  const outcomeFilter = filter.outcomeFilter ?? 'ALL';
  return evaluatedTrades.filter((item) => {
    if (tfFilter !== 'ALL' && item.setup.tfTag !== tfFilter) return false;
    if (ruleFilter !== 'ALL' && item.matchedRuleLabel !== ruleFilter) return false;
    if (outcomeFilter === 'WIN' && (item.resolvedR ?? item.effectiveR) <= 0) return false;
    if (outcomeFilter === 'LOSS' && (item.resolvedR ?? item.effectiveR) >= 0) return false;
    const rawTp = item.rawHitTP ?? item.hitTP;
    if (outcomeFilter === 'BIG_TP4' && rawTp < 4) return false;
    if (outcomeFilter === 'BIG_TP5' && rawTp < 5) return false;
    if (outcomeFilter === 'BIG_TP6' && rawTp < 6) return false;
    if (q) {
      const hay = [
        item.setup.conciseRole,
        item.setup.roleTag,
        item.setup.tfTag,
        item.matchedRuleLabel || '',
        item.appliedSlMode || '',
        item.appliedExitModel || '',
        item.setup.passport?.shortChartTitle || '',
        item.setup.passport?.descriptionFa || '',
        item.setup.passport?.causalChainText || '',
        item.setup.passport?.fractalChainText || '',
        item.setup.entryContext?.summaryFa || '',
        item.setup.entryContext?.launchedFromHtfRole || '',
        item.setup.entryContext?.opposingWallRole || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function journalSortValue(
  row: EvaluatedMoneyTrade,
  k: string
): string | number | null | undefined {
  switch (k) {
    case 'entryTimeMs':
      return row.setup.entryTimeMs;
    case 'tfTag':
      return row.setup.tfTag;
    case 'nodeName':
      return row.setup.nodeTypeKey || row.setup.nodeName || row.setup.conciseRole;
    case 'isBuy':
      return row.setup.isBuy ? 1 : 0;
    case 'entryPrice':
      return row.setup.entryPrice;
    case 'riskPips':
      return row.riskPips;
    case 'effectiveR':
      return row.effectiveR;
    case 'mfeR':
      return row.mfeR ?? row.setup.mfeR ?? tpLevelToR(row.rawHitTP ?? row.hitTP);
    case 'netMoney':
      return row.netMoney;
    default:
      return null;
  }
}
