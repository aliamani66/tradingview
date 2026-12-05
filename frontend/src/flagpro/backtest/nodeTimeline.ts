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

function cloneBoxWithoutPassport(box: FlagBoxItem): FlagBoxItem {
  const { passport: _passport, ...rest } = box;
  return structuredClone(rest);
}

export class TimelineRecorder {
  private readonly settings: FlagProSettings;
  private readonly timelines = new Map<string, NodeTimeline>();
  private readonly openByKey = new Map<string, NodeInterval>();

  private readonly alignment: HtfAlignment;

  constructor(settings: FlagProSettings, alignment: HtfAlignment = 'ny_close') {
    this.settings = settings;
    this.alignment = alignment;
  }

  observe(tMs: number, boxes: FlagBoxItem[], indepPivots: IndependentPivotItem[]): void {
    const seenKeys = new Set<string>();

    for (const box of boxes) {
      const key = nodeKeyOf(box, this.alignment);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const identitySrc = box.identity ?? buildNodeIdentity(box, this.settings);
      const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identitySrc, { showRefTf: true });
      const isBuy = resolveTradeDirection(box, this.settings);
      const sig = `${nodeTypeKey}|${isBuy ? 'B' : 'S'}`;

      const curOpen = this.openByKey.get(key);
      if (curOpen) {
        if (curOpen.signature === sig) continue;
        curOpen.toMs = tMs;
        this.openByKey.delete(key);
      }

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
      this.openByKey.set(key, interval);
    }

    // Close intervals of keys that disappeared at `tMs`
    for (const [key, openInterval] of this.openByKey.entries()) {
      if (!seenKeys.has(key)) {
        openInterval.toMs = tMs;
        this.openByKey.delete(key);
      }
    }
  }

  finish(): NodeTimeline[] {
    return Array.from(this.timelines.values()).sort((a, b) => a.key.localeCompare(b.key));
  }
}

/**
 * Merges timelines produced by contiguous time-ordered segments.
 * We also accept an optional `segmentStartsMs` array (when known by the runner) so an open interval
 * in segment `n` whose key is absent at the start of segment `n+1` closes at exact `segmentStartsMs[n+1]`;
 * when omitted, the boundary is inferred as the earliest `fromMs` of segment `n+1`.
 */
export function mergeSegmentTimelines(
  segments: NodeTimeline[][],
  segmentStartsMs?: number[],
): NodeTimeline[] {
  if (segments.length === 0) return [];

  const mergedByKey = new Map<string, NodeTimeline>();

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    let inferredSegStart = Infinity;
    for (const tl of seg) {
      for (const iv of tl.intervals) {
        if (iv.fromMs < inferredSegStart) inferredSegStart = iv.fromMs;
      }
    }
    const hasObservedStep = Number.isFinite(inferredSegStart);
    const explicitStart =
      segmentStartsMs && segmentStartsMs[sIdx] !== undefined
        ? segmentStartsMs[sIdx]
        : null;
    // When a segment begins inside a weekend/gap, no step was observed until `inferredSegStart`,
    // so open intervals from the prior segment span cleanly up to the first actually observed step.
    const effectiveBoundaryMs = hasObservedStep
      ? inferredSegStart
      : explicitStart;

    if (!hasObservedStep && seg.length === 0) {
      // Completely empty segment (e.g. entire segment falls inside a weekend): carry open intervals forward unchanged
      continue;
    }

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
