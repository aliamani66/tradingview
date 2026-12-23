import {
  EdgeBreakLink,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
} from '../types';
import {
  buildNodeIdentity,
  formatNodeName,
  NodeIdentity,
  resolveTradeDirection,
} from '../engine/nodeIdentity';
import { stableBoxKey } from '../engine/nodeKey';
import type { HtfAlignment } from './htfBuilder';
import type { HtfSeedMap, HtfSeedTimeframe } from './asOfSlicer';

export function nodeKeyOf(box: FlagBoxItem, alignment: HtfAlignment = 'ny_close'): string {
  return stableBoxKey(box, alignment);
}

export function signatureOf(box: FlagBoxItem, settings: FlagProSettings): string {
  const identity = box.identity ?? buildNodeIdentity(box, settings);
  const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identity, { showRefTf: true });
  const isBuy = resolveTradeDirection(box, settings);
  return `${nodeTypeKey}|${isBuy ? 'B' : 'S'}`;
}

export interface NodeInterval {
  fromMs: number;
  toMs: number | null; // null = still current when recording stopped
  signature: string;
  nodeTypeKey: string;
  nodeName: string;
  isBuy: boolean;
  identity: NodeIdentity;
  originAnchorPrice: number; // 0 when none
  box: FlagBoxItem; // structuredClone taken at fromMs, passport removed
  dpBreakDir: 'up' | 'down' | null;
  mouthBreakDir: 'up' | 'down' | null;
  mouthParentTfTag: string;
}

export interface NodeTimeline {
  key: string;
  tf: FlagProTimeframe;
  intervals: NodeInterval[];
}

function highestLink(links: EdgeBreakLink[] | undefined): EdgeBreakLink | null {
  if (!links || links.length === 0) return null;
  let best = links[0];
  for (let i = 1; i < links.length; i++) {
    if (FLAGPRO_TF_SECONDS[links[i].parentTf] > FLAGPRO_TF_SECONDS[best.parentTf]) {
      best = links[i];
    }
  }
  return best;
}

function computeOriginAnchorPrice(
  box: FlagBoxItem,
  isBuy: boolean,
  indepPivots: IndependentPivotItem[],
  settings: FlagProSettings,
): number {
  if (!box.isOInner || !settings.enableOInner) return 0;
  let closestPivotTime = 0;
  let price = 0;
  for (const ip of indepPivots) {
    if (!ip.hasIP) continue;
    if (ip.timestampMs <= box.t1Ms) {
      const valid = isBuy ? !ip.isHigh : ip.isHigh;
      if (valid && ip.timestampMs > closestPivotTime) {
        closestPivotTime = ip.timestampMs;
        price = ip.price;
      }
    }
  }
  return price;
}

export function cloneIdentityFast(id: NodeIdentity): NodeIdentity {
  return { ...id, roles: [...id.roles] };
}

function cloneEdgeLinksFast(links: EdgeBreakLink[] | undefined): EdgeBreakLink[] | undefined {
  if (!links) return undefined;
  const n = links.length;
  const out = new Array<EdgeBreakLink>(n);
  for (let i = 0; i < n; i++) out[i] = { ...links[i] };
  return out;
}

function cloneBoxWithoutPassport(box: FlagBoxItem): FlagBoxItem {
  const cloned: FlagBoxItem = {
    ...box,
    rsTags: box.rsTags.length > 0 ? [...box.rsTags] : [],
    swapParentBoxIds: box.swapParentBoxIds ? [...box.swapParentBoxIds] : undefined,
    identity: box.identity ? cloneIdentityFast(box.identity) : undefined,
    dpLinks: cloneEdgeLinksFast(box.dpLinks),
    mouthLinks: cloneEdgeLinksFast(box.mouthLinks),
    rtpLink: box.rtpLink ? { ...box.rtpLink } : undefined,
    engulfedByEvent: box.engulfedByEvent ? { ...box.engulfedByEvent } : undefined,
    createdFromEngulf: box.createdFromEngulf ? { ...box.createdFromEngulf } : undefined,
    reactions: box.reactions ? box.reactions.map((r) => ({ ...r })) : undefined,
    reactedByIps: box.reactedByIps
      ? box.reactedByIps.map((ip) => ({
          ...ip,
          tfTags: [...ip.tfTags],
          sourceTfs: [...ip.sourceTfs],
        }))
      : undefined,
  };
  delete cloned.passport;
  delete cloned._swapParentRef;
  delete cloned._keyNy;
  delete cloned._keyEpoch;
  delete cloned._numKey;
  return cloned;
}

interface TrackedOpenInterval {
  interval: NodeInterval;
  seenEpoch: number;
  open: boolean;
}

export class TimelineRecorder {
  private readonly settings: FlagProSettings;
  private readonly timelines = new Map<string, NodeTimeline>();
  private readonly openByKey = new Map<string, TrackedOpenInterval>();
  private epoch = 0;

  private readonly alignment: HtfAlignment;
  private readonly incremental: boolean;
  private readonly lastKeys: string[] = [];
  private readonly lastTracked: Array<TrackedOpenInterval | undefined> = [];

  constructor(settings: FlagProSettings, alignment: HtfAlignment = 'ny_close', incremental?: boolean) {
    this.settings = settings;
    this.alignment = alignment;
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    this.incremental = incremental ?? env?.FLAGPRO_ROLES === '1';
  }

  observe(tMs: number, boxes: FlagBoxItem[], indepPivots: IndependentPivotItem[]): void {
    const curEpoch = ++this.epoch;
    let seenExistingCount = 0;
    let newlyOpenedCount = 0;
    let duplicateGuard: Set<string> | null = null;

    const fast = this.incremental;
    const lastKeys = this.lastKeys;
    const lastTracked = this.lastTracked;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const key = nodeKeyOf(box, this.alignment);

      let tracked: TrackedOpenInterval | undefined;
      if (fast && lastKeys[i] === key) {
        const cand = lastTracked[i];
        if (cand && cand.open) tracked = cand;
      }
      if (!tracked) {
        tracked = this.openByKey.get(key);
        if (fast && tracked) {
          lastKeys[i] = key;
          lastTracked[i] = tracked;
        }
      }
      if (tracked) {
        if (tracked.seenEpoch === curEpoch) continue;
        tracked.seenEpoch = curEpoch;
        seenExistingCount++;

        const identitySrc = box.identity ?? buildNodeIdentity(box, this.settings);
        const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identitySrc, { showRefTf: true });
        const isBuy = identitySrc.isBullish;

        if (tracked.interval.isBuy === isBuy && tracked.interval.nodeTypeKey === nodeTypeKey) {
          continue;
        }
        const sig = `${nodeTypeKey}|${isBuy ? 'B' : 'S'}`;

        tracked.interval.toMs = tMs;
        const identity = cloneIdentityFast(identitySrc);
        const nodeName =
          box.displayLabel ||
          formatNodeName(identity, {
            showRefTf: this.settings.showOriginSourceTag,
            separator: this.settings.labelFormat === 'full_chain' ? ' > ' : '/',
          });
        const dpBest = this.settings.enableDP ? highestLink(box.dpLinks) : null;
        const mouthBest = highestLink(box.mouthLinks);
        const nextInterval: NodeInterval = {
          fromMs: tMs,
          toMs: null,
          signature: sig,
          nodeTypeKey,
          nodeName,
          isBuy,
          identity,
          originAnchorPrice: computeOriginAnchorPrice(box, isBuy, indepPivots, this.settings),
          box: cloneBoxWithoutPassport(box),
          dpBreakDir: dpBest ? dpBest.breakDir : null,
          mouthBreakDir: mouthBest ? mouthBest.breakDir : null,
          mouthParentTfTag: mouthBest ? mouthBest.parentTfTag : identity.mouthParentTfTag,
        };
        this.timelines.get(key)!.intervals.push(nextInterval);
        tracked.interval = nextInterval;
        continue;
      }

      if (duplicateGuard?.has(key)) continue;
      duplicateGuard ??= new Set<string>();
      duplicateGuard.add(key);

      const identitySrc = box.identity ?? buildNodeIdentity(box, this.settings);
      const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identitySrc, { showRefTf: true });
      const isBuy = resolveTradeDirection(box, this.settings);
      const sig = `${nodeTypeKey}|${isBuy ? 'B' : 'S'}`;
      const identity = cloneIdentityFast(identitySrc);
      const nodeName =
        box.displayLabel ||
        formatNodeName(identity, {
          showRefTf: this.settings.showOriginSourceTag,
          separator: this.settings.labelFormat === 'full_chain' ? ' > ' : '/',
        });

      const dpBest = this.settings.enableDP ? highestLink(box.dpLinks) : null;
      const mouthBest = highestLink(box.mouthLinks);

      const interval: NodeInterval = {
        fromMs: tMs,
        toMs: null,
        signature: sig,
        nodeTypeKey,
        nodeName,
        isBuy,
        identity,
        originAnchorPrice: computeOriginAnchorPrice(box, isBuy, indepPivots, this.settings),
        box: cloneBoxWithoutPassport(box),
        dpBreakDir: dpBest ? dpBest.breakDir : null,
        mouthBreakDir: mouthBest ? mouthBest.breakDir : null,
        mouthParentTfTag: mouthBest ? mouthBest.parentTfTag : identity.mouthParentTfTag,
      };

      let tl = this.timelines.get(key);
      if (!tl) {
        tl = { key, tf: box.tf, intervals: [] };
        this.timelines.set(key, tl);
      }
      tl.intervals.push(interval);
      const opened: TrackedOpenInterval = { interval, seenEpoch: curEpoch, open: true };
      this.openByKey.set(key, opened);
      if (fast) {
        lastKeys[i] = key;
        lastTracked[i] = opened;
      }
      newlyOpenedCount++;
    }
    if (fast && lastKeys.length > boxes.length) {
      lastKeys.length = boxes.length;
      lastTracked.length = boxes.length;
    }

    // Close intervals of keys that disappeared at `tMs` (skip sweep when every prior open key was seen!)
    if (seenExistingCount + newlyOpenedCount < this.openByKey.size) {
      for (const [key, tracked] of this.openByKey.entries()) {
        if (tracked.seenEpoch !== curEpoch) {
          tracked.interval.toMs = tMs;
          tracked.open = false;
          this.openByKey.delete(key);
        }
      }
    }
  }

  finish(): NodeTimeline[] {
    return Array.from(this.timelines.values()).sort((a, b) => a.key.localeCompare(b.key));
  }
}

/**
 * Merges timelines produced by contiguous time-ordered segments.
 * Starts are the first steps actually observed (after any gap), even when there were
 * no boxes then. Omit segments with no observations. Without starts, infer from intervals.
 */
export function mergeSegmentTimelines(
  segments: NodeTimeline[][],
  segmentStartsMs?: number[],
): NodeTimeline[] {
  if (segments.length === 0) return [];

  const mergedByKey = new Map<string, NodeTimeline>();

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const effectiveBoundaryMs = segmentStartsMs?.[sIdx] ??
      seg.reduce((min, tl) => Math.min(min, tl.intervals[0]?.fromMs ?? Infinity), Infinity);
    if (!Number.isFinite(effectiveBoundaryMs)) continue;

    const segMap = new Map<string, NodeTimeline>();
    for (const tl of seg) segMap.set(tl.key, tl);

    // First, handle keys already tracked from earlier segments
    for (const [key, existing] of mergedByKey.entries()) {
      const lastPrev = existing.intervals[existing.intervals.length - 1];
      const nextTl = segMap.get(key);

      if (!nextTl || nextTl.intervals.length === 0) {
        if (lastPrev && lastPrev.toMs === null && effectiveBoundaryMs !== null) {
          lastPrev.toMs = effectiveBoundaryMs;
        }
        continue;
      }

      const clonedNext = nextTl.intervals.map((iv) => ({
        ...iv,
        identity: cloneIdentityFast(iv.identity),
        box: cloneBoxWithoutPassport(iv.box),
      }));

      if (lastPrev && lastPrev.toMs === null) {
        const firstNext = clonedNext[0];
        const joinBoundary = effectiveBoundaryMs ?? firstNext.fromMs;
        if (
          firstNext.signature === lastPrev.signature &&
          firstNext.fromMs === joinBoundary
        ) {
          // Join across segment boundary: keep earlier `fromMs` and `box`, adopt `firstNext.toMs`
          lastPrev.toMs = firstNext.toMs;
          for (let i = 1; i < clonedNext.length; i++) {
            existing.intervals.push(clonedNext[i]);
          }
        } else {
          lastPrev.toMs = joinBoundary;
          for (const iv of clonedNext) existing.intervals.push(iv);
        }
      } else {
        for (const iv of clonedNext) existing.intervals.push(iv);
      }
    }

    // Add brand-new keys appearing for the first time in this segment
    for (const tl of seg) {
      if (mergedByKey.has(tl.key)) continue;
      mergedByKey.set(tl.key, {
        key: tl.key,
        tf: tl.tf,
        intervals: tl.intervals.map((iv) => ({
          ...iv,
          identity: cloneIdentityFast(iv.identity),
          box: cloneBoxWithoutPassport(iv.box),
        })),
      });
    }
  }

  return Array.from(mergedByKey.values()).sort((a, b) => a.key.localeCompare(b.key));
}

const DAY_MS = 86_400_000;

function closedCarryGraceMs(tf: FlagProTimeframe): number {
  if (tf === '1D' || tf === '1W') return Number.POSITIVE_INFINITY;
  if (tf === '4h') return 14 * DAY_MS;
  if (tf === '1h') return 3 * DAY_MS;
  return DAY_MS;
}

function compactIntervalsForCarry(intervals: NodeInterval[]): NodeInterval[] {
  const n = intervals.length;
  if (n <= 2) return intervals;
  const lastIdx = n - 1;
  const lastIv = intervals[lastIdx];
  let chainStartIdx = lastIdx;
  for (let i = lastIdx - 1; i >= 0; i--) {
    const prev = intervals[i];
    const next = intervals[i + 1];
    if (prev.isBuy === lastIv.isBuy && prev.toMs === next.fromMs) {
      chainStartIdx = i;
    } else {
      break;
    }
  }
  const head = intervals[0];
  if (chainStartIdx === 0) {
    return [{ ...head, toMs: lastIv.fromMs, isBuy: lastIv.isBuy }, lastIv];
  }
  if (chainStartIdx === lastIdx) {
    return [head, lastIv];
  }
  const chainIv = intervals[chainStartIdx];
  return [head, { ...chainIv, toMs: lastIv.fromMs, isBuy: lastIv.isBuy }, lastIv];
}

/**
 * Keeps only timelines needed after `asOfMs` (still-open nodes, their swap/RS ancestors,
 * and recently closed nodes within TF grace) and collapses superseded middle intervals so
 * multi-month chunked `nodeCarry` stays a few MB instead of growing unboundedly.
 */
export function pruneNodeCarryTimelines(
  timelines: NodeTimeline[],
  asOfMs: number,
): NodeTimeline[] {
  if (timelines.length === 0) return timelines;

  const byBoxId = new Map<string, NodeTimeline>();
  const openSeedIds: string[] = [];

  for (let i = 0; i < timelines.length; i++) {
    const tl = timelines[i];
    if (tl.intervals.length === 0) continue;
    const lastIv = tl.intervals[tl.intervals.length - 1];
    if (lastIv.box?.id) byBoxId.set(lastIv.box.id, tl);
    if (lastIv.toMs === null) {
      if (lastIv.box?.swapParentBoxId) openSeedIds.push(lastIv.box.swapParentBoxId);
      if (lastIv.box?.rsParentBoxId) openSeedIds.push(lastIv.box.rsParentBoxId);
    }
  }

  const ancestorBoxIds = new Set<string>();
  let frontier = openSeedIds;
  for (let hop = 0; hop < 8 && frontier.length > 0; hop++) {
    const nextFrontier: string[] = [];
    for (let i = 0; i < frontier.length; i++) {
      const id = frontier[i];
      if (!id || ancestorBoxIds.has(id)) continue;
      ancestorBoxIds.add(id);
      const ancTl = byBoxId.get(id);
      if (!ancTl || ancTl.intervals.length === 0) continue;
      const ancBox = ancTl.intervals[ancTl.intervals.length - 1].box;
      if (ancBox?.swapParentBoxId) nextFrontier.push(ancBox.swapParentBoxId);
      if (ancBox?.rsParentBoxId) nextFrontier.push(ancBox.rsParentBoxId);
    }
    frontier = nextFrontier;
  }

  const out: NodeTimeline[] = [];
  for (let i = 0; i < timelines.length; i++) {
    const tl = timelines[i];
    if (tl.intervals.length === 0) continue;
    const lastIv = tl.intervals[tl.intervals.length - 1];
    const isOpen = lastIv.toMs === null;
    const isAncestor = Boolean(lastIv.box?.id && ancestorBoxIds.has(lastIv.box.id));
    const graceMs = closedCarryGraceMs(tl.tf);
    const isRecentClosed =
      lastIv.toMs !== null &&
      (!Number.isFinite(graceMs) || lastIv.toMs >= asOfMs - graceMs);
    if (!isOpen && !isAncestor && !isRecentClosed) continue;
    const compacted = compactIntervalsForCarry(tl.intervals);
    out.push(compacted === tl.intervals ? tl : { ...tl, intervals: compacted });
  }
  return out;
}

/**
 * Non-matching sentinel preserved when all real spent keys expire so `tradePass.ts:286`
 * (`if (skipNodeKeys && searchEndTimeMs <= spec.fromMs) continue`) still sees a truthy `Set`.
 */
export const SPENT_CARRY_SENTINEL = '__spent_carry_sentinel__';

const VALID_TF_KEYS = new Set<string>(['1m', '5m', '15m', '1h', '4h', '1D', '1W']);

/**
 * Drops spent node keys whose both pivots have permanently left both `windowFromMs` and
 * `nextHtfCarry[tf]` AND which are no longer in `keptTimelines`. Such keys can mathematically
 * never be re-emitted by `AsOfMtfSlicer` or `merged` in subsequent chunks.
 */
export function pruneSpentNodeKeys(
  spentKeys: Iterable<string>,
  keptTimelines: NodeTimeline[],
  windowFromMs: number,
  nextHtfCarry?: HtfSeedMap,
): string[] {
  const keptSet = new Set<string>();
  for (let i = 0; i < keptTimelines.length; i++) keptSet.add(keptTimelines[i].key);

  const floorByTf: Record<FlagProTimeframe, number> = {
    '1m': windowFromMs - 4 * FLAGPRO_TF_SECONDS['1m'] * 1000,
    '5m': Math.min(windowFromMs, nextHtfCarry?.['5m']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['5m'] * 1000,
    '15m': Math.min(windowFromMs, nextHtfCarry?.['15m']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['15m'] * 1000,
    '1h': Math.min(windowFromMs, nextHtfCarry?.['1h']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['1h'] * 1000,
    '4h': Math.min(windowFromMs, nextHtfCarry?.['4h']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['4h'] * 1000,
    '1D': Math.min(windowFromMs, nextHtfCarry?.['1D']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['1D'] * 1000,
    '1W': Math.min(windowFromMs, nextHtfCarry?.['1W']?.[0]?.timestamp ?? windowFromMs) - 4 * FLAGPRO_TF_SECONDS['1W'] * 1000,
  };
  void (nextHtfCarry as Partial<Record<HtfSeedTimeframe, unknown>> | undefined);

  const seen = new Set<string>();
  const out: string[] = [];
  let hadAny = false;
  for (const key of spentKeys) {
    if (!key) continue;
    hadAny = true;
    if (key === SPENT_CARRY_SENTINEL || seen.has(key)) continue;
    seen.add(key);
    if (keptSet.has(key)) {
      out.push(key);
      continue;
    }
    const p1 = key.indexOf('|');
    const p2 = p1 > 0 ? key.indexOf('|', p1 + 1) : -1;
    if (p1 <= 0 || p2 <= p1 + 1 || key.indexOf('|', p2 + 1) !== -1) {
      out.push(key);
      continue;
    }
    const tfStr = key.slice(0, p1);
    if (!VALID_TF_KEYS.has(tfStr)) {
      out.push(key);
      continue;
    }
    const maxBucketMs = Number(key.slice(p2 + 1));
    if (!Number.isFinite(maxBucketMs)) {
      out.push(key);
      continue;
    }
    if (maxBucketMs >= floorByTf[tfStr as FlagProTimeframe]) {
      out.push(key);
    }
  }
  if (hadAny && out.length === 0) return [SPENT_CARRY_SENTINEL];
  return out;
}
