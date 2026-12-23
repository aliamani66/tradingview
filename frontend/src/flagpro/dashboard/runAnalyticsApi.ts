import type { BacktestTrade } from '../backtest/tradePass';
import type { ExitStrategyModel, StopLossMode } from '../types';
import type {
  buildFourSlModeBattle,
  buildScaleOutComparison,
  EvaluatedMoneyTrade,
  PeriodBreakdownRow,
  WeeklyStats,
} from './analyticsEngine';
import type { JournalFilterState } from './journalExportUtils';
import type { MouthDpRow } from './mouthDpTable';
import type { NodeGroupingMode, NodeTypeRow, TimeframeSummaryRow } from './nodeTypeTable';
import type { ReactionTableResult } from './reactionTable';
import type { RiskThresholds } from './riskClasses';
import type { TableSortState } from './tableSort';
import type {
  RunAnalyzerOptimizeRequest,
  RunAnalyzerRequest,
  RunAnalyzerResponse,
  RunAnalyzerUnifyRequest,
  RunJournalResponse,
  RunOverviewParams,
  RunOverviewResponse,
  ServerTabId,
} from '../server/runAnalyticsServerCore';
import type { StrategyCategories, UnifiedBasketResult } from './backtestAnalyzer';

export type {
  RunAnalyzerOptimizeRequest,
  RunAnalyzerRequest,
  RunAnalyzerResponse,
  RunAnalyzerUnifyRequest,
  RunJournalResponse,
  RunOverviewParams,
  RunOverviewResponse,
  ServerTabId,
};

import type {
  PatternLabSourceSummaryResponse,
  ResearchJobKind,
  ResearchJobPublicState,
  StartResearchJobPayload,
} from '../server/runResearchJobsServer';
import type { PatternLabConfig } from './patternLab/contracts';
import type { FinalVaultEvaluationResult } from './patternLab/finalEvaluation';
import type { ResearchResult } from './patternLab/research';
import type { MonthlyScreenerRow, MonthlyScreenerVaultReport } from './monthlyConsistentScreener';
import type { ZoneInspectionReport } from './truthAuditEngine';

export type {
  PatternLabSourceSummaryResponse,
  ResearchJobKind,
  ResearchJobPublicState,
  StartResearchJobPayload,
};

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { method: 'GET', signal });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { detail?: string };
      if (err?.detail) detail = err.detail;
    } catch {}
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

const envApiRoot = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.PROCHARTS_API_BASE;
const API_BASE = envApiRoot
  ? `${envApiRoot.replace(/\/$/, '')}/api/backtest`
  : 'http://127.0.0.1:8000/api/backtest';

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { detail?: string };
      if (err?.detail) detail = err.detail;
    } catch {}
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export type RunTabResponse =
  | {
      tab: 'kings';
      rawCount: number;
      activeCount: number;
      tfSummary: TimeframeSummaryRow[];
      nodeTypeRows: NodeTypeRow[];
      mouthDpRows: MouthDpRow[];
    }
  | { tab: 'reaction'; reactionTable: ReactionTableResult }
  | { tab: 'scaleout'; scaleOutRows: ReturnType<typeof buildScaleOutComparison> }
  | { tab: 'sl_battle'; slBattle: ReturnType<typeof buildFourSlModeBattle> }
  | {
      tab: 'timeframes';
      breakdowns: {
        byTimeframe: PeriodBreakdownRow[];
        bySession: PeriodBreakdownRow[];
        byWeek: PeriodBreakdownRow[];
        byHour: PeriodBreakdownRow[];
        byWaitBucket: PeriodBreakdownRow[];
      };
    }
  | { tab: 'weekly'; byWeek: PeriodBreakdownRow[]; weeklyStats: WeeklyStats };

export interface RunTabClientRequest {
  tab: ServerTabId;
  commonParams: RunOverviewParams;
  kingsOpts?: {
    grouping?: NodeGroupingMode;
    tfFilter?: string;
    minSample?: number;
    tablesUseActiveFilter?: boolean;
    riskThresholds?: RiskThresholds;
  };
  reactionSlMode?: StopLossMode;
}

export interface RunJournalClientRequest extends JournalFilterState {
  commonParams: RunOverviewParams;
  sort?: TableSortState;
  page?: number;
  pageSize?: number;
}

export interface RunInspectTradesClientRequest {
  commonParams: RunOverviewParams;
  mode: 'by_ids' | 'journal_filtered';
  tradeIds?: string[];
  journalFilter?: JournalFilterState & { sort?: TableSortState };
  slModeArg?: StopLossMode;
  exitModelArg?: ExitStrategyModel;
  limit?: number;
  includeRevealedVault?: boolean;
}

export interface RunInspectTradesClientResponse {
  symbol: string;
  trades: BacktestTrade[];
  totalMatched: number;
  truncated: boolean;
}

export const runAnalyticsApi = {
  fetchRunOverview(
    runId: string,
    params: RunOverviewParams,
    signal?: AbortSignal
  ): Promise<RunOverviewResponse> {
    return postJson<RunOverviewResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/overview`,
      params,
      signal
    );
  },

  fetchRunTab(
    runId: string,
    req: RunTabClientRequest,
    signal?: AbortSignal
  ): Promise<RunTabResponse> {
    return postJson<RunTabResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/tab`,
      req,
      signal
    );
  },

  fetchRunJournal(
    runId: string,
    req: RunJournalClientRequest,
    signal?: AbortSignal
  ): Promise<RunJournalResponse> {
    return postJson<RunJournalResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/journal`,
      req,
      signal
    );
  },

  async downloadRunCsv(
    runId: string,
    commonParams: RunOverviewParams,
    signal?: AbortSignal
  ): Promise<string> {
    const res = await fetch(`${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commonParams }),
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  },

  fetchInspectTrades(
    runId: string,
    req: RunInspectTradesClientRequest,
    signal?: AbortSignal
  ): Promise<RunInspectTradesClientResponse> {
    return postJson<RunInspectTradesClientResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/inspect-trades`,
      req,
      signal
    );
  },

  fetchRunAnalyzer(
    runId: string,
    req: RunAnalyzerRequest,
    signal?: AbortSignal
  ): Promise<RunAnalyzerResponse> {
    return postJson<RunAnalyzerResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/analyzer`,
      req,
      signal
    );
  },

  fetchRunAnalyzerOptimize(
    runId: string,
    req: RunAnalyzerOptimizeRequest,
    signal?: AbortSignal
  ): Promise<StrategyCategories> {
    return postJson<StrategyCategories>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/analyzer/optimize`,
      req,
      signal
    );
  },

  async fetchRunAnalyzerUnify(
    runId: string,
    req: RunAnalyzerUnifyRequest,
    signal?: AbortSignal
  ): Promise<UnifiedBasketResult | null> {
    const body = await postJson<{ result: UnifiedBasketResult | null }>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/analyzer/unify`,
      req,
      signal
    );
    return body.result ?? null;
  },

  startResearchJob(
    runId: string,
    payload: StartResearchJobPayload,
    signal?: AbortSignal
  ): Promise<ResearchJobPublicState> {
    return postJson<ResearchJobPublicState>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/jobs/start`,
      payload,
      signal
    );
  },

  getResearchJob(jobId: string, signal?: AbortSignal): Promise<ResearchJobPublicState> {
    return getJson<ResearchJobPublicState>(
      `${API_BASE}/jobs/${encodeURIComponent(jobId)}`,
      signal
    );
  },

  cancelResearchJob(jobId: string): Promise<{ cancelled: boolean; status: string }> {
    return postJson<{ cancelled: boolean; status: string }>(
      `${API_BASE}/jobs/${encodeURIComponent(jobId)}/cancel`,
      {}
    );
  },

  async runAndPollResearchJob<T>(
    runId: string,
    payload: StartResearchJobPayload,
    opts?: {
      onProgress?: (pct: number, detailFa: string) => void;
      registerCancel?: (cancelFn: () => void) => void;
      pollMs?: number;
    }
  ): Promise<T> {
    const started = await this.startResearchJob(runId, payload);
    let cancelled = false;
    opts?.registerCancel?.(() => {
      cancelled = true;
      void this.cancelResearchJob(started.jobId).catch(() => {});
    });
    const pollMs = Math.max(25, opts?.pollMs ?? 350);
    let current: ResearchJobPublicState = started;
    while (current.status === 'running') {
      if (cancelled) throw new Error('JOB_CANCELLED');
      if (current.progress) {
        opts?.onProgress?.(current.progress.pct, current.progress.detailFa);
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (cancelled) throw new Error('JOB_CANCELLED');
      current = await this.getResearchJob(started.jobId);
    }
    if (current.status === 'cancelled' || cancelled) {
      throw new Error('JOB_CANCELLED');
    }
    if (current.status === 'failed') {
      throw new Error(current.error || 'خطای اجرای جاب در بک‌اند');
    }
    return current.result as T;
  },

  evaluateMonthlyScreenerVaultRemote(
    runId: string,
    req: { commonParams: RunOverviewParams; selectedRows: MonthlyScreenerRow[]; vaultMonths?: number },
    signal?: AbortSignal
  ): Promise<MonthlyScreenerVaultReport> {
    return postJson<MonthlyScreenerVaultReport>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/monthly-screener-vault`,
      req,
      signal
    );
  },

  inspectNodeRemote(
    runId: string,
    req: {
      commonParams: RunOverviewParams;
      zoneKey: string;
      grouping: NodeGroupingMode;
      slMode: StopLossMode;
      exitModel: ExitStrategyModel;
    },
    signal?: AbortSignal
  ): Promise<ZoneInspectionReport> {
    return postJson<ZoneInspectionReport>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/node-inspect`,
      req,
      signal
    );
  },

  fetchPatternLabSource(
    runId: string,
    signal?: AbortSignal
  ): Promise<PatternLabSourceSummaryResponse> {
    return getJson<PatternLabSourceSummaryResponse>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/pattern-lab-source`,
      signal
    );
  },

  evaluatePatternLabVaultRemote(
    runId: string,
    req: {
      sourceMarket: string;
      versionId: string;
      frozenAtMs: number;
      selectedKeys: string[];
      previewOnly: boolean;
      trainNetMoney: number;
      config: PatternLabConfig;
      rules: NonNullable<ResearchResult['today']>['rules'];
    },
    signal?: AbortSignal
  ): Promise<FinalVaultEvaluationResult> {
    return postJson<FinalVaultEvaluationResult>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/analytics/pattern-lab-vault`,
      req,
      signal
    );
  },
};

export type { EvaluatedMoneyTrade };
