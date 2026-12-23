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
import {
  buildNodeIdentity,
  formatNodeName,
  IdentityTemplateCache,
  resolveCachedNodeIdentity,
  resolveTradeDirection,
} from './nodeIdentity';

const TF_ORDER_FINEST_FIRST: FlagProTimeframe[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'];
const TF_FINEST_IDX: Record<FlagProTimeframe, number> = {
  '1m': 0, '5m': 1, '15m': 2, '1h': 3, '4h': 4, '1D': 5, '1W': 6,
};
const TF_FINEST_SEC = TF_ORDER_FINEST_FIRST.map((tf) => FLAGPRO_TF_SECONDS[tf]);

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

interface FastMouthBucket {
  sec: number;
  len: number;
  boxes: FlagBoxItem[];
  minT: Float64Array;
  maxT: Float64Array;
  height: Float64Array;
  origIdx: Int32Array;
  order: Int32Array;
  blkMaxT: Float64Array;
  blkMinBot: Float64Array;
  blkMaxTop: Float64Array;
  lastMinT: number;
  needSort: boolean;
}

export interface MouthWorkspace {
  bull: FastMouthBucket[];
  bear: FastMouthBucket[];
}

export function createMouthWorkspace(): MouthWorkspace {
  const mk = (): FastMouthBucket[] =>
    TF_FINEST_SEC.map((sec) => ({
      sec, len: 0, boxes: [],
      minT: new Float64Array(0), maxT: new Float64Array(0),
      height: new Float64Array(0), origIdx: new Int32Array(0), order: new Int32Array(0),
      blkMaxT: new Float64Array(0), blkMinBot: new Float64Array(0), blkMaxTop: new Float64Array(0),
      lastMinT: -Infinity, needSort: false,
    }));
  return { bull: mk(), bear: mk() };
}

const MOUTH_BLK_SHIFT = 4;
const MOUTH_BLK_SIZE = 1 << MOUTH_BLK_SHIFT; // 16

function ensureFastMouthCapacity(bucket: FastMouthBucket, need: number): void {
  if (bucket.minT.length >= need) return;
  const cap = Math.max(need, bucket.minT.length * 2, 16);
  const nextMinT = new Float64Array(cap); nextMinT.set(bucket.minT.subarray(0, bucket.len)); bucket.minT = nextMinT;
  const nextMaxT = new Float64Array(cap); nextMaxT.set(bucket.maxT.subarray(0, bucket.len)); bucket.maxT = nextMaxT;
  const nextH = new Float64Array(cap); nextH.set(bucket.height.subarray(0, bucket.len)); bucket.height = nextH;
  const nextOrig = new Int32Array(cap); nextOrig.set(bucket.origIdx.subarray(0, bucket.len)); bucket.origIdx = nextOrig;
  const nextOrder = new Int32Array(cap); nextOrder.set(bucket.order.subarray(0, bucket.len)); bucket.order = nextOrder;
  const nb = (cap + MOUTH_BLK_SIZE - 1) >>> MOUTH_BLK_SHIFT;
  if (bucket.blkMaxT.length < nb) {
    bucket.blkMaxT = new Float64Array(nb);
    bucket.blkMinBot = new Float64Array(nb);
    bucket.blkMaxTop = new Float64Array(nb);
  }
}

function sortMouthOrder(
  order: Int32Array, minT: Float64Array, origIdx: Int32Array, lo: number, hi: number
): void {
  if (lo >= hi) return;
  if (hi - lo < 16) {
    for (let i = lo + 1; i <= hi; i++) {
      const x = order[i];
      const xm = minT[x];
      const xo = origIdx[x];
      let j = i - 1;
      while (j >= lo && (minT[order[j]] > xm || (minT[order[j]] === xm && origIdx[order[j]] > xo))) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = x;
    }
    return;
  }
  const piv = order[(lo + hi) >>> 1];
  const pm = minT[piv];
  const po = origIdx[piv];
  let i = lo;
  let j = hi;
  while (i <= j) {
    while (minT[order[i]] < pm || (minT[order[i]] === pm && origIdx[order[i]] < po)) i++;
    while (minT[order[j]] > pm || (minT[order[j]] === pm && origIdx[order[j]] > po)) j--;
    if (i <= j) {
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      i++; j--;
    }
  }
  if (lo < j) sortMouthOrder(order, minT, origIdx, lo, j);
  if (i < hi) sortMouthOrder(order, minT, origIdx, i, hi);
}

function buildFastMouthBuckets(
  boxes: FlagBoxItem[],
  settings: FlagProSettings,
  isFiveMinEntry: boolean,
  maxParentSec: number,
  ws: MouthWorkspace
): { bull: FastMouthBucket[]; bear: FastMouthBucket[] } {
  for (let t = 0; t < 7; t++) {
    const b = ws.bull[t]; b.len = 0; b.lastMinT = -Infinity; b.needSort = false;
    const e = ws.bear[t]; e.len = 0; e.lastMinT = -Infinity; e.needSort = false;
  }
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    if (isFiveMinEntry && box.tf === '1m') continue;
    const sec = FLAGPRO_TF_SECONDS[box.tf];
    if (sec >= maxParentSec) continue;
    const effBull = resolveTradeDirection(box, settings);
    if (box.isBullish !== effBull) continue;
    const tfIdx = TF_FINEST_IDX[box.tf];
    const bucket = box.isBullish ? ws.bull[tfIdx] : ws.bear[tfIdx];
    const w = bucket.len;
    if (bucket.minT.length <= w) ensureFastMouthCapacity(bucket, w + 1);
    const tol = 2 * sec * 1000;
    const startMs = box.shapeStartMs ?? box.t1Ms;
    const mT = startMs - tol;
    if (w > 0 && mT < bucket.lastMinT) bucket.needSort = true;
    bucket.lastMinT = mT;
    bucket.boxes[w] = box;
    bucket.minT[w] = mT;
    bucket.maxT[w] = box.confirmationTimeMs + tol;
    bucket.height[w] = box.top - box.bottom;
    bucket.origIdx[w] = i;
    bucket.order[w] = w;
    bucket.len = w + 1;
  }
  const finalize = (arr: FastMouthBucket[]) => {
    for (let t = 0; t < 7; t++) {
      const bucket = arr[t];
      const len = bucket.len;
      if (len === 0) continue;
      if (bucket.needSort) sortMouthOrder(bucket.order, bucket.minT, bucket.origIdx, 0, len - 1);
      const nb = (len + MOUTH_BLK_SIZE - 1) >>> MOUTH_BLK_SHIFT;
      const { order, boxes: bArr, maxT, blkMaxT, blkMinBot, blkMaxTop } = bucket;
      for (let blk = 0; blk < nb; blk++) {
        const s = blk << MOUTH_BLK_SHIFT;
        const e = Math.min(len, s + MOUTH_BLK_SIZE);
        let mxT = -Infinity;
        let mnB = Infinity;
        let mxTop = -Infinity;
        for (let k = s; k < e; k++) {
          const idx = order[k];
          const mt = maxT[idx];
          const bx = bArr[idx];
          if (mt > mxT) mxT = mt;
          if (bx.bottom < mnB) mnB = bx.bottom;
          if (bx.top > mxTop) mxTop = bx.top;
        }
        blkMaxT[blk] = mxT;
        blkMinBot[blk] = mnB;
        blkMaxTop[blk] = mxTop;
      }
    }
  };
  finalize(ws.bull);
  finalize(ws.bear);
  return ws;
}

function findBestFastMouthCandidate(
  buckets: FastMouthBucket[],
  parentSec: number,
  breakTimeMs: number,
  edgePrice: number
): FlagBoxItem | null {
  for (let bi = 0; bi < 7; bi++) {
    const bucket = buckets[bi];
    if (bucket.sec >= parentSec) break;
    const len = bucket.len;
    if (len === 0) continue;
    const { order, boxes, minT, maxT, height, origIdx, blkMaxT, blkMinBot, blkMaxTop } = bucket;
    const nb = (len + MOUTH_BLK_SIZE - 1) >>> MOUTH_BLK_SHIFT;

    let bestBox: FlagBoxItem | null = null;
    let bestD = Infinity;
    let bestH = Infinity;
    let bestOrig = Infinity;

    for (let blk = 0; blk < nb; blk++) {
      const s = blk << MOUTH_BLK_SHIFT;
      if (minT[order[s]] > breakTimeMs) break;
      if (blkMaxT[blk] < breakTimeMs || blkMinBot[blk] >= edgePrice || blkMaxTop[blk] <= edgePrice) continue;
      const e = Math.min(len, s + MOUTH_BLK_SIZE);
      for (let k = s; k < e; k++) {
        const idx = order[k];
        if (minT[idx] > breakTimeMs) break;
        if (maxT[idx] < breakTimeMs) continue;
        const b = boxes[idx];
        if (!(b.bottom < edgePrice && edgePrice < b.top)) continue;
        const dB = Math.abs(b.formationTimeMs - breakTimeMs);
        const h = height[idx];
        const oi = origIdx[idx];
        if (!bestBox || dB < bestD || (dB === bestD && (h < bestH || (h === bestH && oi < bestOrig)))) {
          bestBox = b;
          bestD = dB;
          bestH = h;
          bestOrig = oi;
        }
      }
    }
    if (bestBox) return bestBox;
  }
  return null;
}

function buildMouthBuckets(
  boxes: FlagBoxItem[],
  settings: FlagProSettings,
  isFiveMinEntry: boolean
): { bullBuckets: MouthBucket[]; bearBuckets: MouthBucket[] } {
  const bullRaw: MouthCandidate[][] = TF_ORDER_FINEST_FIRST.map(() => []);
  const bearRaw: MouthCandidate[][] = TF_ORDER_FINEST_FIRST.map(() => []);

  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (isFiveMinEntry && b.tf === '1m') continue;
    const effBull = resolveTradeDirection(b, settings);
    if (b.isBullish !== effBull) continue;
    const tfIdx = TF_FINEST_IDX[b.tf];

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
        let maxTop = Number.POSITIVE_INFINITY;
        maxTop = Number.NEGATIVE_INFINITY;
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
        sec: TF_FINEST_SEC[t],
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
  mouthWorkspace?: MouthWorkspace;
  identityCache?: IdentityTemplateCache;
}): FlagBoxItem[] {
  const { events, boxes, settings, mouthWorkspace, identityCache } = params;

  for (let i = 0; i < boxes.length; i++) boxes[i].mouthLinks = undefined;

  const parentList = mouthParentTimeframes(settings);
  if (parentList.length === 0 || events.length === 0 || boxes.length === 0) return [];

  let parentMask = 0;
  let maxParentSec = 0;
  for (let i = 0; i < parentList.length; i++) {
    const pTf = parentList[i];
    parentMask |= 1 << TF_FINEST_IDX[pTf];
    const s = FLAGPRO_TF_SECONDS[pTf];
    if (s > maxParentSec) maxParentSec = s;
  }

  const mouths: FlagBoxItem[] = [];
  let seen: Set<string> | null = null;
  const isFiveMinEntry = settings.entryTimeframe === '5m';

  const fastBuckets = mouthWorkspace
    ? buildFastMouthBuckets(boxes, settings, isFiveMinEntry, maxParentSec, mouthWorkspace)
    : null;
  const slowBuckets = fastBuckets
    ? null
    : buildMouthBuckets(boxes, settings, isFiveMinEntry);

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if ((parentMask & (1 << TF_FINEST_IDX[ev.parentTf])) === 0) continue;
    const wantBull = ev.edge === 'top';
    if ((ev.breakDir === 'up') !== wantBull) continue;

    const bestBox = fastBuckets
      ? findBestFastMouthCandidate(
          wantBull ? fastBuckets.bull : fastBuckets.bear,
          FLAGPRO_TF_SECONDS[ev.parentTf],
          ev.breakTimeMs,
          ev.edgePrice
        )
      : findBestMouthCandidate(
          wantBull ? slowBuckets!.bullBuckets : slowBuckets!.bearBuckets,
          FLAGPRO_TF_SECONDS[ev.parentTf],
          ev.breakTimeMs,
          ev.edgePrice
        )?.box ?? null;
    if (!bestBox) continue;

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
    if (links.length > 1) {
      links.sort((a, c) => FLAGPRO_TF_SECONDS[c.parentTf] - FLAGPRO_TF_SECONDS[a.parentTf]);
    }
    bestBox.mouthLinks = links;
    if (mouths.length === 0) {
      mouths.push(bestBox);
    } else if (mouths.length === 1) {
      if (mouths[0].id !== bestBox.id) mouths.push(bestBox);
    } else {
      if (!seen) {
        seen = new Set<string>();
        for (let m = 0; m < mouths.length; m++) seen.add(mouths[m].id);
      }
      if (!seen.has(bestBox.id)) {
        seen.add(bestBox.id);
        mouths.push(bestBox);
      }
    }
  }

  // Rebuild the name with the mouth role; FTR base nodes keep the label made by the reaction engine
  for (let i = 0; i < mouths.length; i++) {
    const b = mouths[i];
    if (b.rsTags.length > 0 && b.rsTags.includes('FTR')) continue;
    if (identityCache) {
      const tpl = resolveCachedNodeIdentity(b, settings, b.identity?.swapGeneration ?? 0, identityCache);
      b.identity = tpl.identity;
      b.nodeTypeKey = tpl.nodeTypeKey;
      b.displayLabel = tpl.displayLabel;
    } else {
      const identity = buildNodeIdentity(b, settings, b.identity?.swapGeneration ?? 0);
      b.identity = identity;
      b.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
      b.displayLabel = formatNodeName(identity, {
        showRefTf: settings.showOriginSourceTag,
        separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
      });
    }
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

/**
 * Tags subsequent boxes formed by reacting to an active Mouth node (`MouthRx`),
 * strictly preserving causal order (no look-ahead) and leaving `assignMouthLinks` untouched.
 */
export function assignMouthReactionBoxes(params: {
  mouthBoxes: FlagBoxItem[];
  allBoxes: FlagBoxItem[];
  settings: FlagProSettings;
}): FlagBoxItem[] {
  const { mouthBoxes, allBoxes, settings } = params;
  for (let i = 0; i < allBoxes.length; i++) {
    allBoxes[i].reactedToMouthParentTfTag = undefined;
    allBoxes[i].reactedToMouthBoxId = undefined;
  }
  if (mouthBoxes.length === 0 || allBoxes.length === 0) return [];

  const validMouths = mouthBoxes
    .filter((m) => Boolean(m.mouthLinks && m.mouthLinks.length > 0))
    .map((m) => ({
      box: m,
      link: m.mouthLinks![0],
      parentSec: FLAGPRO_TF_SECONDS[m.mouthLinks![0].parentTf],
      isBull: resolveTradeDirection(m, settings),
    }))
    .sort((a, b) => b.parentSec - a.parentSec);

  if (validMouths.length === 0) return [];

  const matched: FlagBoxItem[] = [];
  for (let i = 0; i < allBoxes.length; i++) {
    const b = allBoxes[i];
    const bSec = FLAGPRO_TF_SECONDS[b.tf];
    const bBull = resolveTradeDirection(b, settings);
    const bStartMs = b.shapeStartMs ?? b.t1Ms;

    for (let m = 0; m < validMouths.length; m++) {
      const entry = validMouths[m];
      const mouth = entry.box;
      if (mouth.id === b.id) continue;
      if (entry.isBull !== bBull) continue;
      if (entry.parentSec <= bSec) continue;

      // Causal check: mouth confirmed before b formed, and alive when b started
      if (mouth.confirmationTimeMs > b.formationTimeMs) continue;
      if (mouth.isMitigated && (mouth.mitigationTimeMs ?? 0) < bStartMs) continue;

      // Price contact between b's origin edge and the mouth box
      const overlaps = bBull
        ? b.bottom <= mouth.top && b.top >= mouth.bottom
        : b.top >= mouth.bottom && b.bottom <= mouth.top;
      if (!overlaps) continue;

      b.reactedToMouthParentTfTag = entry.link.parentTfTag;
      b.reactedToMouthBoxId = mouth.id;
      matched.push(b);
      break;
    }
  }
  return matched;
}
