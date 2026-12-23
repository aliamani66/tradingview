import { describe, expect, it } from 'vitest';
// @ts-expect-error Test runner uses Node without project-wide Node types.
import { gunzipSync } from 'node:zlib';
// @ts-expect-error Test runner uses Node without project-wide Node types.
import { Buffer } from 'node:buffer';
import { runBacktestSync } from '../backtest/runner';
import { assertExactRows } from './fixtures/backtestExact';
import golden from './fixtures/golden/backtest-v3.json';

describe('F-15 immutable reference', () => {
  const rows = [1, 2].map(n => ({
    nodeKey: 'key-' + n, entryPrice: 1, entryTimeMs: n, optional: undefined,
    slModes: { fixed_pips: { beOnlyClosed: false } },
    passport: { lineage: [{ id: 'parent' }] },
  }));
  type Rows = typeof rows;
  const mutations: [string, (r: Rows) => void][] = [
    ['removed', r => { r.pop(); }],
    ['duplicate', r => { r.push(r[0]); }],
    ['reordered', r => { r.reverse(); }],
    ['entryTimeMs', r => { r[0].entryTimeMs++; }],
    ['entryPrice', r => { r[0].entryPrice += Number.EPSILON; }],
    ['optional', r => { Reflect.deleteProperty(r[0], 'optional'); }],
    ['beOnlyClosed', r => { r[0].slModes.fixed_pips.beOnlyClosed = true; }],
    ['lineage', r => { r[0].passport.lineage[0].id = 'changed'; }],
  ];
  it.each(mutations)('rejects %s', (field, mutate) => {
    const current = structuredClone(rows);
    mutate(current);
    expect(() => assertExactRows(rows, current, 'raw', 7)).toThrow(/raw.*chunk=7.*row=.*key-.*expected=.*actual=/);
    if (!['removed', 'duplicate', 'reordered'].includes(field)) {
      expect(() => assertExactRows(rows, current, 'raw', 7)).toThrow(field);
    }
  });
  it('distinguishes signed zero and array holes', () => {
    expect(() => assertExactRows([0], [-0], 'raw', 0)).toThrow();
    expect(() => assertExactRows([undefined], Array(1), 'raw', 0)).toThrow();
    assertExactRows(rows, structuredClone(rows), 'raw', 0);
  });

  it('replays the frozen input without regenerating the expected values', () => {
    const unpack = (v: any): any => {
      if (!v || typeof v !== 'object') return v;
      if ('$fpNumber' in v) return Number(v.$fpNumber);
      if ('$fpUndefined' in v) return undefined;
      if (Array.isArray(v)) return v.map(unpack);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]));
    };
    const fixtures = unpack(JSON.parse(gunzipSync(Buffer.from(golden.gzipBase64, 'base64')).toString()));
    for (const { input, raw } of fixtures) {
      const result = runBacktestSync(input);
      expect(raw.trades.length).toBeGreaterThan(0);
      assertExactRows(raw.trades, result.trades, 'raw', 0);
      assertExactRows(raw.timelines, result.timelines!, 'timeline', 0);
      assertExactRows(raw.warmupSpentNodeKeys, result.warmupSpentNodeKeys!, 'spent', 0);
    }
  });
});
