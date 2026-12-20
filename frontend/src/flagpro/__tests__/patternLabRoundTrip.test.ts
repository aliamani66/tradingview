import { describe, expect, it } from 'vitest';
import type { StoredRun } from '../backtest/backtestApi';
import { runToSnapshot } from '../dashboard/dataSource';
import type { BacktestTrade } from '../backtest/tradePass';

const dataSourceModules = import.meta.glob('../dashboard/dataSource.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

const chunkedModules = import.meta.glob('../backtest/chunkedRunner.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function makeBaseTrade(id: string, extra: Record<string, unknown> = {}): BacktestTrade {
  return {
    id,
    boxId: `box_${id}`,
    nodeKey: `nk_${id}`,
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    entryTimeMs: 1700000000000,
    confirmTimeMs: 1699999000000,
    isClosed: true,
    exitTimeMs: 1700003600000,
    nodeTypeKey: 'M5 ▲ Swap1[Origin]',
    conciseRole: 'Swap1[Origin]',
    ...extra,
  } as unknown as BacktestTrade;
}

describe('PL-08: lineage round-trip, atrInsufficient preservation, and mixed-resume per-row check', () => {
  it('preserves lineage v1 independently of the v3 backtest checkpoint', () => {
    const ch = chunkedModules['../backtest/chunkedRunner.ts'];
    expect(ch?.LINEAGE_DATA_VERSION).toBe(1);
    expect(ch?.BACKTEST_ENGINE_VERSION).toBe(3);
  });

  it('preserves lineage, atrInsufficient, and confirmation times across JSON round-trip and never fabricates missing parents', () => {
    const lineage = {
      version: 1,
      decisionTimeMs: 1700000000000,
      self: {
        nodeId: 'box_new',
        tfTag: 'M5',
        roles: ['Swap'],
        refTfs: ['H4'],
        direction: 'bull',
        swapGeneration: 1,
        edgeFromChild: 'self',
        knownAtMs: 1699999000000,
        parentNodeId: 'parent_1',
      },
      ancestors: [
        {
          nodeId: 'parent_1',
          tfTag: 'M5',
          roles: ['Origin'],
          refTfs: ['H4'],
          direction: 'bear',
          swapGeneration: 0,
          edgeFromChild: 'swap_parent',
          knownAtMs: 1699998000000,
          edgeKnownAtMs: 1699999000000,
          parentNodeId: null,
        },
      ],
      evolution: [{ role: '▲ Swap1[Origin]', knownAtMs: 1699999000000 }],
      complete: true,
      cycleDetected: false,
      truncated: false,
    };

    const run: StoredRun = {
      id: 'run_mixed',
      symbol: 'XAUUSD',
      fromMs: 1699900000000,
      toMs: 1701000000000,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 2,
      createdAtMs: 1701000001000,
      status: 'completed',
      rawStatus: 'completed',
      meta: { engineVersion: 2, lineageVersion: 1, digits: 2, pointSize: 0.01 },
      trades: JSON.parse(
        JSON.stringify([
          makeBaseTrade('legacy', { atrInsufficient: true }),
          makeBaseTrade('new', {
            atrInsufficient: false,
            passport: {
              boxTfTag: 'M5',
              primaryRole: 'Swap1[Origin]',
              shortChartTitle: 'M5 ▲ Swap1[Origin]',
              descriptionFa: '',
              anchorIp: null,
              reactionCount: 0,
              reactions: [],
              evolutionChain: [],
              evolutionChainText: '',
              swapGeneration: 1,
              parentBoxId: 'parent_1',
              causalChainNodes: [],
              causalChainText: '',
              fractalParents: [],
              fractalChainText: '',
              mtfAlignment: 'standalone',
              lineage,
            },
          }),
        ])
      ),
    };

    const snap = runToSnapshot(run);
    const legacyRow = snap.allEvaluatedTrades!.find((t) => t.id === 'legacy')!;
    const newRow = snap.allEvaluatedTrades!.find((t) => t.id === 'new')!;

    expect((legacyRow as any).atrInsufficient).toBe(true);
    expect(legacyRow.passport?.lineage).toBeUndefined();
    expect(legacyRow.confirmTimeMs).toBe(1699999000000);

    expect((newRow as any).atrInsufficient).toBe(false);
    expect(newRow.passport?.lineage).toEqual(lineage);

    const ds = dataSourceModules['../dashboard/dataSource.ts'];
    expect(ds?.assessLineageAvailability).toBeTypeOf('function');
    const report = ds!.assessLineageAvailability(snap.allEvaluatedTrades!);
    expect(report.totalCount).toBe(2);
    expect(report.withLineageCount).toBe(1);
    expect(report.missingLineageCount).toBe(1);
    expect(report.allComplete).toBe(false);
    expect(report.messageFa).toContain('برای این رابطه بک‌تست تازه بگیرید');
  });
});
