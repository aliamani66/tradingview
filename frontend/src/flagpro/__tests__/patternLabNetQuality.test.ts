import { describe, expect, it } from 'vitest';

const nqModules = import.meta.glob('../dashboard/patternLab/netQuality.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-17A: exact cent integer PF cross-multiplication and net R expectancy', () => {
  it('fails 1096/1000 (PF 1.096), passes exactly 1100/1000 (PF 1.10), distinguishes no_loss/flat/no_trades, and rejects zero-net positive-R trap', () => {
    const mod = nqModules['../dashboard/patternLab/netQuality.ts'];
    expect(mod?.summarizeNet).toBeTypeOf('function');

    const failPf = mod!.summarizeNet(
      [
        { netMoney: 1096, riskMoney: 100, isClosed: true, entryTimeMs: 1000 },
        { netMoney: -1000, riskMoney: 100, isClosed: true, entryTimeMs: 2000 },
      ],
      { midMs: 1500, minPfRatio: [11, 10] }
    );
    expect(failPf.pfKind).toBe('finite');
    expect(failPf.passesPf).toBe(false);

    const exactPass = mod!.summarizeNet(
      [
        { netMoney: 1100, riskMoney: 100, isClosed: true, entryTimeMs: 1000 },
        { netMoney: -1000, riskMoney: 100, isClosed: true, entryTimeMs: 2000 },
      ],
      { midMs: 1500, minPfRatio: [11, 10] }
    );
    expect(exactPass.pfKind).toBe('finite');
    expect(exactPass.passesPf).toBe(true);

    // [10, 0] -> no_loss (passesPf true, pfValue null)
    const noLoss = mod!.summarizeNet(
      [
        { netMoney: 10, riskMoney: 5, isClosed: true, entryTimeMs: 1000 },
        { netMoney: 0, riskMoney: 5, isClosed: true, entryTimeMs: 2000 },
      ],
      { midMs: 1500, minPfRatio: [11, 10] }
    );
    expect(noLoss.pfKind).toBe('no_loss');
    expect(noLoss.pfValue).toBeNull();
    expect(noLoss.passesPf).toBe(true);

    // [0, 0] -> flat
    const flat = mod!.summarizeNet(
      [
        { netMoney: 0, riskMoney: 5, isClosed: true, entryTimeMs: 1000 },
        { netMoney: 0, riskMoney: 5, isClosed: true, entryTimeMs: 2000 },
      ],
      { midMs: 1500, minPfRatio: [11, 10] }
    );
    expect(flat.pfKind).toBe('flat');
    expect(flat.passesPf).toBe(false);

    // [] -> no_trades
    const empty = mod!.summarizeNet([], { midMs: 1500, minPfRatio: [11, 10] });
    expect(empty.pfKind).toBe('no_trades');
    expect(empty.passesPf).toBe(false);

    // Profit 10 risk 5 (+2R) and Loss -10 risk 10 (-1R) -> meanNetR = +0.5R, netMoney = 0 -> NOT positive!
    const trap = mod!.summarizeNet(
      [
        { netMoney: 10, riskMoney: 5, isClosed: true, entryTimeMs: 1000 },
        { netMoney: -10, riskMoney: 10, isClosed: true, entryTimeMs: 2000 },
      ],
      { midMs: 1500, minPfRatio: [11, 10] }
    );
    expect(trap.meanNetR).toBeCloseTo(0.5, 10);
    expect(trap.netMoney).toBe(0);
    expect(trap.passesNetPositive).toBe(false);
    expect(trap.passesPf).toBe(false);
  });
});
