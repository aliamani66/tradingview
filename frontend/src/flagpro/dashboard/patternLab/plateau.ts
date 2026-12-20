import { weekStartMsUtc } from '../analyticsEngine';
import type { ModelGrid, ModelGridCell } from './modelGrid';
import type { CompactOutcomeTrade, ModelOutcomeCell } from './outcomes';

export type PlateauAxisStatus = 'positive' | 'failed' | 'insufficient' | 'not_applicable';
export type PlateauStatus = 'positive' | 'failed' | 'insufficient';
export type PeerCheckStatus = 'positive' | 'failed' | 'unknown';

export interface PeerPlateauEvidence {
  readonly peerExecutionKey: string;
  readonly status: PeerCheckStatus;
  readonly commonN: number;
  readonly excludedN: number;
  readonly h1Count: number;
  readonly h2Count: number;
  readonly activeWeeks: number;
  readonly cellH1NetMoney: number;
  readonly cellH2NetMoney: number;
  readonly peerH1NetMoney: number;
  readonly peerH2NetMoney: number;
  readonly reasonCode:
    | 'ok'
    | 'insufficient_common'
    | 'insufficient_halves'
    | 'insufficient_weeks'
    | 'cell_negative_half'
    | 'peer_negative_half';
}

export interface CellPlateauResult {
  readonly executionKey: string;
  readonly status: PlateauStatus;
  readonly stopAxisStatus: PlateauAxisStatus;
  readonly exitAxisStatus: PlateauAxisStatus;
  readonly requiredStopPeers: number;
  readonly requiredExitPeers: number;
  readonly stopPeerResults: readonly PeerPlateauEvidence[];
  readonly exitPeerResults: readonly PeerPlateauEvidence[];
  readonly reasonCode:
    | 'ok'
    | 'skipped'
    | 'stop_axis_failed'
    | 'exit_axis_failed'
    | 'stop_axis_insufficient'
    | 'exit_axis_insufficient';
}

function buildClosedTradeMap(cell: ModelOutcomeCell | undefined, allowed:ReadonlySet<string>): Map<string, CompactOutcomeTrade> {
  const map = new Map<string, CompactOutcomeTrade>();
  if (!cell) return map;
  for (const t of cell.trades) {
    if (!t.isClosed || !allowed.has(t.opportunityKey)) continue;
    if (map.has(t.opportunityKey)) continue;
    if (t.invalidRisk || t.netR === null || !Number.isFinite(t.netR)) continue;
    map.set(t.opportunityKey, t);
  }
  return map;
}

function checkPair(
  cellTrades: Map<string, CompactOutcomeTrade>,
  peerTrades: Map<string, CompactOutcomeTrade>,
  peerExecutionKey: string,
  midMs: number,
  minCommon: number,
  minHalf: number,
  minWeeks: number
): PeerPlateauEvidence {
  let commonN = 0;
  let h1Count = 0;
  let h2Count = 0;
  const weeks = new Set<number>();
  let cH1M = 0;
  let cH2M = 0;
  let cH1R = 0;
  let cH2R = 0;
  let pH1M = 0;
  let pH2M = 0;
  let pH1R = 0;
  let pH2R = 0;

  for (const [k, ct] of cellTrades) {
    const pt = peerTrades.get(k);
    if (!pt) continue;
    commonN++;
    weeks.add(weekStartMsUtc(ct.entryTimeMs));
    if (ct.entryTimeMs < midMs) {
      h1Count += 1;
      cH1M += ct.netMoney;
      cH1R += ct.netR!;
      pH1M += pt.netMoney;
      pH1R += pt.netR!;
    } else {
      h2Count += 1;
      cH2M += ct.netMoney;
      cH2R += ct.netR!;
      pH2M += pt.netMoney;
      pH2R += pt.netR!;
    }
  }

  const base = {
    peerExecutionKey,
    commonN,
    excludedN: cellTrades.size + peerTrades.size - 2 * commonN,
    h1Count,
    h2Count,
    activeWeeks: weeks.size,
    cellH1NetMoney: cH1M,
    cellH2NetMoney: cH2M,
    peerH1NetMoney: pH1M,
    peerH2NetMoney: pH2M,
  };

  if (commonN < minCommon) {
    return { ...base, status: 'unknown', reasonCode: 'insufficient_common' };
  }
  if (h1Count < minHalf || h2Count < minHalf) {
    return { ...base, status: 'unknown', reasonCode: 'insufficient_halves' };
  }
  if (weeks.size < minWeeks) {
    return { ...base, status: 'unknown', reasonCode: 'insufficient_weeks' };
  }
  if (!(cH1M > 0 && cH2M > 0 && cH1R > 0 && cH2R > 0)) {
    return { ...base, status: 'failed', reasonCode: 'cell_negative_half' };
  }
  if (!(pH1M > 0 && pH2M > 0 && pH1R > 0 && pH2R > 0)) {
    return { ...base, status: 'failed', reasonCode: 'peer_negative_half' };
  }
  return { ...base, status: 'positive', reasonCode: 'ok' };
}

function summarizeAxis(
  evidences: readonly PeerPlateauEvidence[],
  requiredPositives: number
): PlateauAxisStatus {
  let pos = 0;
  let unk = 0;
  for (const e of evidences) {
    if (e.status === 'positive') pos += 1;
    else if (e.status === 'unknown') unk += 1;
  }
  if (pos >= requiredPositives) return 'positive';
  if (pos + unk < requiredPositives) return 'failed';
  return 'insufficient';
}

/**
 * Evaluate 1-parameter neighborhood plateau sensitivity across all cells of a ModelGrid (PL-19A).
 * - Two-stage exits require >= 1 positive stop peer AND >= 1 positive exit peer.
 * - Six-stage `scale_out_be` requires >= 2 positive stop peers (`exitAxisStatus: 'not_applicable'`).
 * - Failure on either axis overrides unknown on the other.
 */
interface PlateauParams {
  grid: ModelGrid;
  outcomes: readonly ModelOutcomeCell[];
  midMs: number;
  minCommonTrades?: number;
  minHalfTrades?: number;
  minWeeks?: number;
}

export function evaluatePlateau(params:PlateauParams) {
  const evaluate=createPlateauEvaluator(params);
  return new Map(params.grid.cells.map(c=>[c.executionKey,evaluate(c)]));
}

export function createPlateauEvaluator(params:PlateauParams) {
  const { grid, outcomes, midMs } = params;
  const minCommon = params.minCommonTrades ?? 24;
  const minHalf = params.minHalfTrades ?? 8;
  const minWeeks = params.minWeeks ?? 8;

  // Filter directly into one map per model. The same discovery outcomes are
  // shared by all candidates and must not be copied into an unfiltered grid.
  const byModelKey = new Map(outcomes.map(c=>[c.slMode+'::'+c.exitModel,c]));
  const tradeMaps = new Map<string, Map<string, CompactOutcomeTrade>>();
  function trades(key:string) {
    const cell=grid.byExecutionKey.get(key);
    if (!cell) return new Map<string,CompactOutcomeTrade>();
    let map=tradeMaps.get(key);
    if(!map) {
      map=buildClosedTradeMap(byModelKey.get(cell.slMode+'::'+cell.exitModel),new Set(cell.memberOpportunityKeys));
      tradeMaps.set(key,map);
    }
    return map;
  }
  // Registry signatures count positive neighborhoods even for rejected cells.
  // Stop as soon as the count is decided, without building the full report.
  function positive(c:ModelGridCell) {
    if(c.closedCount<minCommon) return false;
    const map=trades(c.executionKey);
    function enough(peers:readonly string[],need:number) {
      for(const key of peers) {
        if(checkPair(map,trades(key),key,midMs,minCommon,minHalf,minWeeks).status==='positive' && --need===0)
          return true;
      }
      return false;
    }
    return c.exitPeerStatus==='not_applicable' ? enough(c.stopPeers,2) :
      enough(c.stopPeers,1) && enough(c.exitPeers,1);
  }
  function evaluate(c:ModelGridCell):CellPlateauResult {
    const cMap=trades(c.executionKey);
    const isSixStage = c.exitPeerStatus === 'not_applicable';
    const requiredStopPeers = isSixStage ? 2 : 1;
    const requiredExitPeers = isSixStage ? 0 : 1;

    const stopPeerResults = c.stopPeers.map((peerKey) =>
      checkPair(
        cMap,
        trades(peerKey),
        peerKey,
        midMs,
        minCommon,
        minHalf,
        minWeeks
      )
    );
    const stopAxisStatus = summarizeAxis(stopPeerResults, requiredStopPeers);

    const exitPeerResults = isSixStage
      ? []
      : c.exitPeers.map((peerKey) =>
          checkPair(
            cMap,
            trades(peerKey),
            peerKey,
            midMs,
            minCommon,
            minHalf,
            minWeeks
          )
        );
    const exitAxisStatus: PlateauAxisStatus = isSixStage
      ? 'not_applicable'
      : summarizeAxis(exitPeerResults, requiredExitPeers);

    let status: PlateauStatus;
    let reasonCode: CellPlateauResult['reasonCode'];
    if (stopAxisStatus === 'failed') {
      status = 'failed';
      reasonCode = 'stop_axis_failed';
    } else if (exitAxisStatus === 'failed') {
      status = 'failed';
      reasonCode = 'exit_axis_failed';
    } else if (stopAxisStatus === 'insufficient') {
      status = 'insufficient';
      reasonCode = 'stop_axis_insufficient';
    } else if (exitAxisStatus === 'insufficient') {
      status = 'insufficient';
      reasonCode = 'exit_axis_insufficient';
    } else {
      status = 'positive';
      reasonCode = 'ok';
    }

    return {
      executionKey: c.executionKey,
      status,
      stopAxisStatus,
      exitAxisStatus,
      requiredStopPeers,
      requiredExitPeers,
      stopPeerResults,
      exitPeerResults,
      reasonCode,
    };
  }
  return Object.assign(evaluate,{positive});
}
