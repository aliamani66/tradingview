import { getTimeframeSeconds } from '../../types/chart';
import {
  EdgeBreakLink,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  TF_TOP_DOWN_ORDER,
} from '../types';
import type { EdgeBreakEvent } from './edgeBreakEngine';
import { doesBoxPassRoleFilter } from './flagNamingEngine';
import { buildNodeIdentity, formatNodeName, resolveTradeDirection } from './nodeIdentity';

/**
 * Timeframes whose node-edge breaks can have a mouth (spec 6.4): both ticks on (`useAsIndepPivot` and
 * `showMouth`) and the chart timeframe not above them.
 */
export function mouthParentTimeframes(settings: FlagProSettings, chartTf: string): FlagProTimeframe[] {
  const chartSec = getTimeframeSeconds(chartTf);
  return TF_TOP_DOWN_ORDER.filter((tf) => {
    const cfg = settings.timeframes[tf];
    return Boolean(cfg?.useAsIndepPivot && cfg.showMouth) && chartSec <= FLAGPRO_TF_SECONDS[tf];
  });
}

/** Timeframes below the highest mouth parent, down to `1m` (empty when no timeframe has both mouth ticks). */
export function getMouthCandidateTimeframes(settings: FlagProSettings, chartTf: string): FlagProTimeframe[] {
  const parents = mouthParentTimeframes(settings, chartTf);
  if (parents.length === 0) return [];
  const maxSec = Math.max(...parents.map((tf) => FLAGPRO_TF_SECONDS[tf]));
  return TF_TOP_DOWN_ORDER.filter((tf) => FLAGPRO_TF_SECONDS[tf] < maxSec);
}

/**
 * Mouth (spec 6.4): for each mouth-edge break event of a mouth parent (top edge for a bullish parent,
 * bottom edge for a bearish parent), the same-direction lower-timeframe node that straddles the broken
 * edge price at the break time — finest timeframe first, then the formation closest to the break, then
 * the smallest box. At most one mouth per event. Returns the boxes that became a mouth.
 */
export function assignMouthLinks(params: {
  events: EdgeBreakEvent[];
  boxes: FlagBoxItem[];
  settings: FlagProSettings;
  chartTf: string;
}): FlagBoxItem[] {
  const { events, boxes, settings, chartTf } = params;

  for (const b of boxes) b.mouthLinks = undefined;

  const parents = new Set(mouthParentTimeframes(settings, chartTf));
  if (parents.size === 0 || events.length === 0) return [];

  const mouths: FlagBoxItem[] = [];
  const seen = new Set<string>();

  for (const ev of events) {
    if (!parents.has(ev.parentTf)) continue;
    const wantBull = ev.edge === 'top';
    if ((ev.breakDir === 'up') !== wantBull) continue;
    const parentSec = FLAGPRO_TF_SECONDS[ev.parentTf];

    let best: FlagBoxItem | null = null;
    for (const b of boxes) {
      const sec = FLAGPRO_TF_SECONDS[b.tf];
      if (sec >= parentSec) continue;
      if (b.isBullish !== wantBull || resolveTradeDirection(b, settings) !== wantBull) continue;
      if (!(b.bottom < ev.edgePrice && ev.edgePrice < b.top)) continue;
      // Two candles of the node's own timeframe: the break time is the bar-open time of the finest series
      const tol = 2 * sec * 1000;
      // `shapeStartMs`, not `t1Ms`: a left edge inherited from an absorbed earlier node does not make this
      // node exist at the break
      const startMs = b.shapeStartMs ?? b.t1Ms;
      if (!(startMs - tol <= ev.breakTimeMs && ev.breakTimeMs <= b.confirmationTimeMs + tol)) continue;

      if (!best) {
        best = b;
        continue;
      }
      const bestSec = FLAGPRO_TF_SECONDS[best.tf];
      if (sec !== bestSec) {
        if (sec < bestSec) best = b;
        continue;
      }
      const dB = Math.abs(b.formationTimeMs - ev.breakTimeMs);
      const dBest = Math.abs(best.formationTimeMs - ev.breakTimeMs);
      if (dB !== dBest) {
        if (dB < dBest) best = b;
        continue;
      }
      if (b.top - b.bottom < best.top - best.bottom) best = b;
    }
    if (!best) continue;

    const link: EdgeBreakLink = {
      parentBoxId: ev.parentBoxId,
      parentTf: ev.parentTf,
      parentTfTag: ev.parentTfTag,
      edge: ev.edge,
      edgePrice: ev.edgePrice,
      breakDir: ev.breakDir,
      breakTimeMs: ev.breakTimeMs,
    };
    const links = best.mouthLinks ?? [];
    links.push(link);
    // Highest parent timeframe first (the name reads `mouthLinks[0]`)
    links.sort((a, c) => FLAGPRO_TF_SECONDS[c.parentTf] - FLAGPRO_TF_SECONDS[a.parentTf]);
    best.mouthLinks = links;
    if (!seen.has(best.id)) {
      seen.add(best.id);
      mouths.push(best);
    }
  }

  // Rebuild the name with the mouth role; FTR base nodes keep the label made by the reaction engine
  for (const b of mouths) {
    if (b.rsTags.includes('FTR')) continue;
    const identity = buildNodeIdentity(b, settings, b.identity?.swapGeneration ?? 0);
    b.identity = identity;
    b.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
    b.displayLabel = formatNodeName(identity, {
      showRefTf: settings.showOriginSourceTag,
      separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
    });
    const mDir = b.mouthLinks?.[0]?.breakDir === 'up' ? '-BU' : '-BE';
    const mRole = `Mouth${mDir}`;
    if (!b.conciseRoleTag || b.conciseRoleTag === 'Flag-BU' || b.conciseRoleTag === 'Flag-BE') {
      b.conciseRoleTag = mRole;
    }
    if (!b.fullChainRoleTag || b.fullChainRoleTag === 'Flag-BU' || b.fullChainRoleTag === 'Flag-BE') {
      b.fullChainRoleTag = mRole;
    }
    b.passesRoleFilter = doesBoxPassRoleFilter(b, settings.timeframes[b.tf]?.visibleRoles);
  }
  return mouths;
}
