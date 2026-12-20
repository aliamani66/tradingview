import { it, expect } from 'vitest';
import { buildFullSpanPatternLabFixture } from '../src/flagpro/__tests__/fixtures/patternLab';
import { createDefaultPatternLabConfig } from '../src/flagpro/dashboard/patternLab/config';
import { buildResearchProfile } from '../src/flagpro/dashboard/patternLab/profile';
import { runToday } from '../src/flagpro/dashboard/patternLab/research';
import { packResearch, unpackResearch } from '../src/flagpro/dashboard/patternLab/researchTransport';

// Opt-in capacity check for the discovery/confirmation path. Does not benchmark browser rendering.
it.runIf(process.env.PL_CAPACITY === '1')('trains a basket over 87k synthetic opportunities', () => {
  const f = buildFullSpanPatternLabFixture();
  const start = performance.now();
  const sources = f.setups.filter(t => t.id.startsWith('full_stable_') && t.conciseRole.includes('Origin'));
  const rows = Array.from({ length: 87000 }, (_, i) => {
    const s = sources[i % sources.length];
    const offset = Math.floor(i / sources.length) * 60000;
    const slModes = Object.fromEntries(Object.entries(s.slModes!).map(([mode, track]) => [mode, {
      ...track, exitTimeMs: track.exitTimeMs + offset, scaleOutExitTimeMs: track.scaleOutExitTimeMs! + offset,
      beOnlyExitTimeMs: track.beOnlyExitTimeMs! + offset, tpTimes: track.tpTimes?.map(n => n > 0 ? n + offset : 0),
    }])) as typeof s.slModes;
    return { ...s, slModes, id: 's' + i, boxId: 'b' + i, entryTimeMs: s.entryTimeMs + offset };
  });
  const packet = packResearch({
    rows, profile: buildResearchProfile(createDefaultPatternLabConfig()),
    symbol: 'XAUUSD', originMs: f.originMs, cutoffMs: f.researchEndMs, runId: 'capacity'
  });
  const packedMs = performance.now() - start;
  const result = runToday(unpackResearch(packet));
  console.log({
    rows: rows.length, packedMs, elapsedMs: performance.now() - start,
    maxRssKiB: process.resourceUsage().maxRSS, bytes: packet.values.byteLength,
    counts: result?.registry.stageCounts, selected: result?.rules.length
  });
  expect(result?.registry.stageCounts.pairsTested).toBeGreaterThan(0);
}, 600000);
