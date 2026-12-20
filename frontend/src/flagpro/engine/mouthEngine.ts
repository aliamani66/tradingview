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
 * `showMouth`). Independent of the chart timeframe so chart and backtest name nodes identically (P-07).
 */
export function mouthParentTimeframes(settings: FlagProSettings): FlagProTimeframe[] {
  return TF_TOP_DOWN_ORDER.filter((tf) => {
    const cfg = settings.timeframes[tf];
    return Boolean(cfg?.useAsIndepPivot && cfg.showMouth);
  });
}

/** Timeframes below the highest mouth parent, down to `1m` (excluding `1m` when `entryTimeframe === '5m'`). */
export function getMouthCandidateTimeframes(settings: FlagProSettings): FlagProTimeframe[] {
  const parents = mouthParentTimeframes(settings);
  if (parents.length === 0) return [];
  const maxSec = Math.max(...parents.map((tf) => FLAGPRO_TF_SECONDS[tf]));
  const isFiveMinEntry = settings.entryTimeframe === '5m';
  return TF_TOP_DOWN_ORDER.filter(
    (tf) => FLAGPRO_TF_SECONDS[tf] < maxSec && (!isFiveMinEntry || tf !== '1m')
  );
}

/**
 * Mouth (spec 6.4): for each mouth-edge break event of a mouth parent (top edge for a bullish parent,
 * bottom edge for a bearish parent), the same-direction lower-timeframe node that straddles the broken
 * edge price at the break time — finest timeframe first, then the formation closest to the break, then
 * the smallest box. At most one mouth per event. Returns the boxes that became a mouth.
 */
interface MouthCandidate {
  box: FlagBoxItem;
  minT: number;
  maxT: number;
  height: number;
  origIdx: number;
}

interface MouthBucket {
  sec: number;
  cands: MouthCandidate[];
  blkMaxT: Float64Array;
  blkMinBot: Float64Array;
  blkMaxTop: Float64Array;
}

const MOUTH_BLK_SHIFT = 4;
const MOUTH_BLK_SIZE = 1 << MOUTH_BLK_SHIFT; // 16

function buildMouthBuckets(
  boxes: FlagBoxItem[],
  settings: FlagProSettings,
  isFiveMinEntry: boolean
): { bullBuckets: MouthBucket[]; bearBuckets: MouthBucket[] } {
  const tfOrderFinestFirst = [...TF_TOP_DOWN_ORDER].reverse();
  const tfIndexMap = new Map<FlagProTimeframe, number>();
  for (let i = 0; i < tfOrderFinestFirst.length; i++) {
    tfIndexMap.set(tfOrderFinestFirst[i], i);
  }

  const bullRaw: MouthCandidate[][] = tfOrderFinestFirst.map(() => []);
  const bearRaw: MouthCandidate[][] = tfOrderFinestFirst.map(() => []);

  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (isFiveMinEntry && b.tf === '1m') continue;
    const effBull = resolveTradeDirection(b, settings);
    if (b.isBullish !== effBull) continue;
    const tfIdx = tfIndexMap.get(b.tf);
    if (tfIdx === undefined) continue;

    const sec = FLAGPRO_TF_SECONDS[b.tf];
    const tol = 2 * sec * 1000;
    const startMs = b.shapeStartMs ?? b.t1Ms;
    const cand: MouthCandidate = {
      box: b,
      minT: startMs - tol,
      maxT: b.confirmationTimeMs + tol,
      height: b.top - b.bottom,
      origIdx: i,
    };
    if (b.isBullish) bullRaw[tfIdx].push(cand);
    else bearRaw[tfIdx].push(cand);
  }

  const packBuckets = (raw: MouthCandidate[][]): MouthBucket[] => {
    const out: MouthBucket[] = [];
    for (let t = 0; t < raw.length; t++) {
      const cands = raw[t];
      if (cands.length === 0) continue;
      cands.sort((a, b) => a.minT - b.minT || a.origIdx - b.origIdx);
      const nb = (cands.length + MOUTH_BLK_SIZE - 1) >>> MOUTH_BLK_SHIFT;
      const blkMaxT = new Float64Array(nb);
      const blkMinBot = new Float64Array(nb);
      const blkMaxTop = new Float64Array(nb);
      for (let b = 0; b < nb; b++) {
        const s = b << MOUTH_BLK_SHIFT;
        const e = Math.min(cands.length, s + MOUTH_BLK_SIZE);
        let maxT = Number.NEGATIVE_INFINITY;
        let minBot = Number.POSITIVE_INFINITY;
        let maxTop = Number.NEGATIVE_INFINITY;
        for (let k = s; k < e; k++) {
          const c = cands[k];
          if (c.maxT > maxT) maxT = c.maxT;
          if (c.box.bottom < minBot) minBot = c.box.bottom;
          if (c.box.top > maxTop) maxTop = c.box.top;
        }
        blkMaxT[b] = maxT;
        blkMinBot[b] = minBot;
        blkMaxTop[b] = maxTop;
      }
      out.push({
        sec: FLAGPRO_TF_SECONDS[tfOrderFinestFirst[t]],
        cands,
        blkMaxT,
        blkMinBot,
        blkMaxTop,
      });
    }
    return out;
  };

  return {
    bullBuckets: packBuckets(bullRaw),
    bearBuckets: packBuckets(bearRaw),
  };
}

function findBestMouthCandidate(
  buckets: MouthBucket[],
  parentSec: number,
  breakTimeMs: number,
  edgePrice: number
): MouthCandidate | null {
  for (let bi = 0; bi < buckets.length; bi++) {
    const bucket = buckets[bi];
    if (bucket.sec >= parentSec) break;
    const cands = bucket.cands;
    const nb = bucket.blkMaxT.length;

    let best: MouthCandidate | null = null;
    let bestD = Number.POSITIVE_INFINITY;

    for (let blk = 0; blk < nb; blk++) {
      const s = blk << MOUTH_BLK_SHIFT;
      if (cands[s].minT > breakTimeMs) break;
      if (
        bucket.blkMaxT[blk] < breakTimeMs ||
        bucket.blkMinBot[blk] >= edgePrice ||
        bucket.blkMaxTop[blk] <= edgePrice
      ) {
        continue;
      }
      const e = Math.min(cands.length, s + MOUTH_BLK_SIZE);
      for (let k = s; k < e; k++) {
        const cand = cands[k];
        if (cand.minT > breakTimeMs) break;
        if (cand.maxT < breakTimeMs) continue;
        const b = cand.box;
        if (!(b.bottom < edgePrice && edgePrice < b.top)) continue;

        const dB = Math.abs(b.formationTimeMs - breakTimeMs);
        if (
          !best ||
          dB < bestD ||
          (dB === bestD &&
            (cand.height < best.height ||
              (cand.height === best.height && cand.origIdx < best.origIdx)))
        ) {
          best = cand;
          bestD = dB;
        }
      }
    }
    if (best) return best;
  }
  return null;
}

export function assignMouthLinks(params: {
  events: EdgeBreakEvent[];
  boxes: FlagBoxItem[];
  settings: FlagProSettings;
}): FlagBoxItem[] {
  const { events, boxes, settings } = params;

  for (const b of boxes) b.mouthLinks = undefined;

  const parents = new Set(mouthParentTimeframes(settings));
  if (parents.size === 0 || events.length === 0 || boxes.length === 0) return [];

  const mouths: FlagBoxItem[] = [];
  const seen = new Set<string>();

  const isFiveMinEntry = settings.entryTimeframe === '5m';
  const { bullBuckets, bearBuckets } = buildMouthBuckets(
    boxes,
    settings,
    isFiveMinEntry
  );

  for (const ev of events) {
    if (!parents.has(ev.parentTf)) continue;
    const wantBull = ev.edge === 'top';
    if ((ev.breakDir === 'up') !== wantBull) continue;

    const best = findBestMouthCandidate(
      wantBull ? bullBuckets : bearBuckets,
      FLAGPRO_TF_SECONDS[ev.parentTf],
      ev.breakTimeMs,
      ev.edgePrice
    );
    if (!best) continue;
    const bestBox = best.box;

    const link: EdgeBreakLink = {
      parentBoxId: ev.parentBoxId,
      parentTf: ev.parentTf,
      parentTfTag: ev.parentTfTag,
      edge: ev.edge,
      edgePrice: ev.edgePrice,
      breakDir: ev.breakDir,
      breakTimeMs: ev.breakTimeMs,
    };
    const links = bestBox.mouthLinks ?? [];
    links.push(link);
    // Highest parent timeframe first (the name reads `mouthLinks[0]`)
    links.sort((a, c) => FLAGPRO_TF_SECONDS[c.parentTf] - FLAGPRO_TF_SECONDS[a.parentTf]);
    bestBox.mouthLinks = links;
    if (!seen.has(bestBox.id)) {
      seen.add(bestBox.id);
      mouths.push(bestBox);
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
