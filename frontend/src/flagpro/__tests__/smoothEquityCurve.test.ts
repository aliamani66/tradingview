import { describe, expect, it } from 'vitest';
import { buildMonotoneCubicSegments } from '../dashboard/EquityCurveCanvas';

describe('buildMonotoneCubicSegments (smooth rounded equity spline)', () => {
  it('returns empty array for fewer than 2 points and a linear cubic segment for 2 points', () => {
    expect(buildMonotoneCubicSegments([])).toEqual([]);
    expect(buildMonotoneCubicSegments([{ x: 10, y: 100 }])).toEqual([]);

    const two = buildMonotoneCubicSegments([
      { x: 0, y: 100 },
      { x: 90, y: 40 },
    ]);
    expect(two).toHaveLength(1);
    expect(two[0].end).toEqual({ x: 90, y: 40 });
    expect(two[0].cp1.x).toBeCloseTo(30, 5);
    expect(two[0].cp2.x).toBeCloseTo(60, 5);
  });

  it('produces smooth curved control points without overshooting flat plateaus or monotonic runs', () => {
    // Rising then flat plateau then falling (typical equity curve shape)
    const pts = [
      { x: 0, y: 100 },
      { x: 40, y: 70 },
      { x: 80, y: 40 },
      { x: 120, y: 40 }, // flat plateau
      { x: 160, y: 75 },
    ];
    const segs = buildMonotoneCubicSegments(pts);
    expect(segs).toHaveLength(4);

    // Every segment connects smoothly and lands exactly on the next vertex
    for (let i = 0; i < segs.length; i++) {
      expect(segs[i].end).toEqual(pts[i + 1]);
      expect(segs[i].cp1.x).toBeGreaterThanOrEqual(pts[i].x);
      expect(segs[i].cp2.x).toBeLessThanOrEqual(pts[i + 1].x);
    }

    // Flat plateau [2 -> 3] must stay strictly flat (no overshoot above/below y=40)
    expect(segs[2].cp1.y).toBeCloseTo(40, 6);
    expect(segs[2].cp2.y).toBeCloseTo(40, 6);

    // Peak/plateau transition at index 2 must have zero vertical slope so shoulders round cleanly
    expect(segs[1].cp2.y).toBeCloseTo(40, 6);
  });
});
