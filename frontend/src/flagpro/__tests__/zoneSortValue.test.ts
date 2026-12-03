import { describe, expect, it } from 'vitest';
import { NodeTypeRow } from '../dashboard/nodeTypeTable';
import { zoneSortValue } from '../dashboard/NodeTypeTableView';

const row = (over: Partial<NodeTypeRow>) => ({ activeWeeks: 0, profitableWeeksPct: null, worstWeekMoney: 0, ...over }) as NodeTypeRow;

describe('zoneSortValue', () => {
  it('a zone without active weeks sorts last in both weekly columns', () => {
    const empty = row({ activeWeeks: 0, worstWeekMoney: 0 });
    expect(zoneSortValue(empty, 'worstWeekMoney')).toBeNull();
    expect(zoneSortValue(empty, 'profitableWeeksPct')).toBeNull();
  });
  it('a zone with active weeks keeps its numbers', () => {
    const r = row({ activeWeeks: 3, worstWeekMoney: -5, profitableWeeksPct: 66.7 });
    expect(zoneSortValue(r, 'worstWeekMoney')).toBe(-5);
    expect(zoneSortValue(r, 'profitableWeeksPct')).toBe(66.7);
  });
});
