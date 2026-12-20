import { buildDashboardJournalCsv, buildScenarioSettingsPatch, extractDashboardBasketFromScenario } from '../dashboard/FlagProDashboardApp';
import { applyTradeLedger, createTradeLedger } from '../engine/tradeLedger';
import { runToSnapshot } from '../dashboard/dataSource';
import { packResearchAsync, packResearch, unpackResearch } from '../dashboard/patternLab/researchTransport';
import { compareSpread } from '../dashboard/patternLab/spreadExperiment';
import { DEFAULT_FLAGPRO_SETTINGS, type ZoneFilterRule } from '../types';
import { buildZoneLockFromRules } from '../ui/zoneLockSummary';
import { normalizeZoneLock } from '../engine/zoneLock';
import { admitPatternTrades } from '../engine/tradeSimulator';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { it, expect, vi } from 'vitest';
import { research, replayRules } from '../dashboard/patternLab/research';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildFullSpanPatternLabFixture } from './fixtures/patternLab';
const f = buildFullSpanPatternLabFixture();
const input = {
  runId: 'probe', symbol: 'EURUSD', originMs: f.originMs, cutoffMs: f.researchEndMs,
  profile: buildResearchProfile(createDefaultPatternLabConfig()), rows: f.setups.filter(t => t.entryTimeMs < f.researchEndMs)
};
it('never selects a model for one opportunity, including with a complete calendar', async () => {
  const result = await research({ ...input, rows: input.rows.slice(0, 1) });
  expect(result.selectedKeys).toEqual([]);
  expect(result.counts?.finalHypotheses).toBe(0);
});
it('rejects vault input before training', async () => {
  await expect(research({ ...input, rows: [{ ...input.rows[0], entryTimeMs: input.cutoffMs }] })).rejects.toThrow();
});
it('replays only matching opportunities with the frozen stop and exit', () => {
  const t = input.rows[0];
  const rule = { executionKey: 'one', rule: { version: 1 as const, exactNodeTypeKey: t.nodeTypeKey }, slMode: 'fixed_pips' as const, exitModel: 'scale_out_be' as const };
  const out = replayRules({ ...input, rows: [t, { ...t, id: 'other', boxId: 'other', nodeTypeKey: 'OTHER' }] }, [rule]);
  expect(out.trades.map(t => t.setupId)).toEqual([t.id]);
  expect(out.trades[0].slMode).toBe('fixed_pips');
});
it('executes full history and transfer deterministically', async () => {
  const result = await research(input);
  const progress: number[] = [];
  const parallel = await research(input, { concurrency: 3, progress: pct => progress.push(pct) });
  expect(progress.length).toBeGreaterThan(result.history.completeStepsCount);
  expect(progress.every((p, i) => p > (progress[i - 1] ?? 0) && p <= 100)).toBe(true);
  expect(progress[progress.length - 1]).toBe(100);
  expect(parallel.today).toEqual(result.today);
  expect(parallel.selectedKeys).toEqual(result.selectedKeys);
  expect(parallel.history).toEqual(result.history);
  expect(parallel.transfer).toEqual(result.transfer);
  expect(result.selectedKeys.length).toBeGreaterThan(0);
  expect(result.today?.maxDdMoney).toBeGreaterThan(0);
  expect(result.history.completeStepsCount).toBeGreaterThan(0);
  expect(result.transfer.familyRows.length).toBeGreaterThan(0);
  expect(result.counts!.extracted).toBeGreaterThan(0);
  expect(result.today?.details.length).toBeGreaterThan(0);
}, 120000);

it('round trips the account policy, admits one simultaneous trade and keeps old baskets unchanged', () => {
  const t = input.rows[0];
  const rows = [{ ...t, id: 'z', boxId: 'z' }, { ...t, id: 'a', boxId: 'a' }];
  const money = input.profile.money;
  const r: ZoneFilterRule = {
    id: 'test', grouping: 'exact', side: 'ALL', selectedZoneKeys: [], allowedTfs: [t.tfTag],
    allowedHours: [new Date(t.entryTimeMs).getUTCHours()], patternRule: { version: 1, exactNodeTypeKey: t.nodeTypeKey },
    slMode: 'fixed_pips', exitModel: 'scale_out_be',
    patternRisk: {
      version: 1, order: 'entry_then_opportunity', money,
      maxOpenRisk: { unit: 'USD', value: t.slModes!.fixed_pips.riskPips * money.lotSize * money.pipValuePerStdLot + 0.01 },
      maxEquityDd: { unit: 'PCT', value: 20 }
    }
  };
  const lock = normalizeZoneLock(JSON.parse(JSON.stringify(buildZoneLockFromRules([r], null, 1))));
  expect(lock?.rules?.[0].patternRisk).toEqual(r.patternRisk);
  const cfg = { ...money, exitModel: r.exitModel!, zoneFilter: lock };
  const dashboard = computePortfolioSimulation(rows, cfg);
  const chart = admitPatternTrades(rows, { ...DEFAULT_FLAGPRO_SETTINGS, zoneLock: lock });
  expect(chart.map(t => t.id)).toEqual(['a']);
  expect(dashboard.evaluatedTrades.map(t => t.setup.id)).toEqual(['a']);
  const replay = replayRules({
    ...input, rows, profile: {
      ...input.profile, risk: {
        maxOpenRisk: { unit: 'usd', value: r.patternRisk!.maxOpenRisk.value }, maxEquityDrawdown: { unit: 'pct', value: 20 }
      }
    }
  },
    [{ executionKey: r.id, rule: r.patternRule!, slMode: r.slMode!, exitModel: r.exitModel! }]);
  expect(replay.accepted.map(t => t.setupId)).toEqual(['a']);
  expect(replay.accepted[0].netMoney).toEqual(dashboard.evaluatedTrades[0].netMoney);
  expect(admitPatternTrades(rows, DEFAULT_FLAGPRO_SETTINGS)).toEqual(rows);
  const patch = buildScenarioSettingsPatch({
    activeSettings: DEFAULT_FLAGPRO_SETTINGS, analyzerFilter: lock,
    exitModel: r.exitModel!, slModeOverride: r.slMode!, basketOverrideMode: 'per_rule'
  });
  const restored = extractDashboardBasketFromScenario(JSON.parse(JSON.stringify({ id: 's', name: 's', settingsPatch: patch })));
  expect(restored.basketRules[0].patternRisk).toEqual(r.patternRisk);
  expect(restored.basketRules[0].patternRule).toEqual(r.patternRule);
  const journal = buildDashboardJournalCsv(input.symbol, dashboard.evaluatedTrades, 5);
  expect(journal).toContain('MatchedRuleId');
  expect(journal).toContain('test');
  const snapshot = runToSnapshot({
    id: 'test', symbol: input.symbol, fromMs: input.originMs, toMs: input.cutoffMs,
    meta: {}, createdAtMs: 1, trades: [], tradesCount: 0, stepSec: 60, spreadPips: 1, htfAlignment: 'epoch'
  });
  const replaySnapshot = applyTradeLedger({
    ledger: createTradeLedger(), snapshot: { ...snapshot, trades: rows, allEvaluatedTrades: rows },
    nowMs: input.cutoffMs, scopeKey: 'risk', settings: { ...DEFAULT_FLAGPRO_SETTINGS, zoneLock: lock },
    exitCandles: [], pointSize: 0.00001, pipSize: 0.0001
  });
  expect(replaySnapshot.trades.map(t => t.id)).toEqual(['a']);
  expect(replaySnapshot.trades[0].matchedRuleId).toBe(r.id);
  expect(replaySnapshot.trades[0].appliedSlMode).toBe(r.slMode);
  expect(replaySnapshot.trades[0].appliedExitModel).toBe(r.exitModel);
});

it('transfers numeric fields without rounding or detaching the original inputs', () => {
  const packet = packResearch(input);
  const copy = structuredClone(packet, { transfer: [packet.values.buffer] });
  expect(packet.values.byteLength).toBe(0);
  expect(unpackResearch(copy)).toEqual(input);
});
it('reruns both spread cases only on a matched baseline', () => {
  const t = input.rows[0];
  const rule = { executionKey: 'one', rule: { version: 1 as const, exactNodeTypeKey: t.nodeTypeKey }, slMode: 'fixed_pips' as const, exitModel: 'scale_out_be' as const };
  const calls: number[] = [];
  const result = compareSpread(input, [rule], factor => { calls.push(factor); return input.rows });
  expect(result.status).toBe('ok');
  expect(calls).toEqual([1, 1.25, 1.5]);
  const mismatch = compareSpread(input, [rule], factor => { expect(factor).toBe(1); return [] });
  expect(mismatch.status).toBe('invalid_baseline');
});

it('runs the actual research worker handler after transferring the packed input', async () => {
  const postMessage = vi.fn();
  const scope = { postMessage, onmessage: null as null | ((event: { data: unknown }) => void) };
  vi.stubGlobal('self', scope);
  try {
    await import('../dashboard/patternLab/patternLab.worker');
    const packet = await packResearchAsync(input, new AbortController().signal);
    const payload = { ...packet, kind: 'research', task: 'today', allowedMaxTimeMs: input.cutoffMs, hasVaultData: false };
    const data = structuredClone({ type: 'start', jobId: 'worker', signature: input.profile.signature, payload }, { transfer: [packet.values.buffer] });
    scope.onmessage!({ data });
    const response = postMessage.mock.calls[postMessage.mock.calls.length - 1][0];
    expect(response.type).toBe('result');
    const reuse = {kind:'reuse',task:'today',allowedMaxTimeMs:input.cutoffMs};
    scope.onmessage!({data:{...data,jobId:'cached',payload:reuse}});
    for (const id of ['worker', 'cached']) {
      const messages = postMessage.mock.calls.map(([m]) => m).filter(m => m.jobId === id);
      expect(messages.some(m => m.type === 'progress' && m.pct > 0 && m.pct < 100)).toBe(true);
      expect(messages[messages.length - 1]).toMatchObject({ type: 'result', data: response.data });
    }
    scope.onmessage!({data:{...data,signature:'stale',payload:reuse}});
    expect(postMessage.mock.calls[postMessage.mock.calls.length - 1][0].type).toBe('error');
    expect(response.data.today.rules.length).toBeGreaterThan(0);
    expect(response.data.today.rules.every((r: { executionKey: string }) => response.data.today.registry.frozenExecutionKeys.includes(r.executionKey))).toBe(true);
    scope.onmessage!({ data: { ...data, payload: { ...data.payload, allowedMaxTimeMs: 0 } } });
    expect(postMessage.mock.calls[postMessage.mock.calls.length - 1][0].type).toBe('error');
  } finally { vi.unstubAllGlobals(); }
});
it('cancels while creating the transfer buffers', async () => {
  const abort = new AbortController();
  const pending = packResearchAsync({ ...input, rows: Array(5).fill(input.rows).flat() }, abort.signal);
  abort.abort();
  await expect(pending).rejects.toThrow();
});
