import { Candle } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
  ZigZagPivot,
} from '../types';

const IP_BUCKET_MS = 2 * 3600 * 1000;
const MACRO_IP_BUCKET_MS = 7 * 86_400_000;

interface IndexedIpEntry {
  item: IndependentPivotItem;
  origIdx: number;
  bucket: number;
  macroBucket: number;
  inMacro: boolean;
}

export interface IpRegistrySnapshot {
  items: IndependentPivotItem[];
}

/** Search positions only. Never cache a winning pivot or a lock across steps. */
export type HtfLockHints = Map<FlagProTimeframe, Uint32Array>;

/**
 * Registry maintaining Independent Pivots across the Top-Down timeframe cascade
 * (`1W -> 1D -> 4h -> 1h -> 15m -> 5m -> 1m`).
 */
export class IndependentPivotRegistry {
  private items: IndependentPivotItem[] = [];
  private lockedItems: IndependentPivotItem[] = [];
  private highByBucket = new Map<number, IndexedIpEntry[]>();
  private lowByBucket = new Map<number, IndexedIpEntry[]>();
  private macroHighByBucket = new Map<number, IndexedIpEntry[]>();
  private macroLowByBucket = new Map<number, IndexedIpEntry[]>();
  private pointSize: number;
  private settings: FlagProSettings;
  private skipIds: boolean;

  constructor(
    settings: FlagProSettings, pointSize: number, skipIds = false,
    private readonly lockHints?: HtfLockHints,
    private readonly fastSaturated = false,
  ) {
    this.settings = settings;
    this.pointSize = pointSize > 0 ? pointSize : 0.0001;
    this.skipIds = skipIds;
  }

  public getAll(): IndependentPivotItem[] {
    return this.items;
  }

  public exportSnapshot(): IpRegistrySnapshot {
    const n = this.items.length;
    const items = new Array<IndependentPivotItem>(n);
    for (let i = 0; i < n; i++) {
      const it = this.items[i];
      items[i] = {
        ...it,
        tfTags: [...it.tfTags],
        sourceTfs: [...it.sourceTfs],
        ...(it.structuralTurnTfs ? { structuralTurnTfs: [...it.structuralTurnTfs] } : {}),
      };
    }
    return { items };
  }

  public matchesSnapshot(snap: IpRegistrySnapshot): boolean {
    const a = this.items;
    const b = snap.items;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      const y = b[i];
      if (
        x.timestampMs !== y.timestampMs ||
        x.price !== y.price ||
        x.isHigh !== y.isHigh ||
        x.hasIP !== y.hasIP ||
        x.fromBoxEdgeLock !== y.fromBoxEdgeLock ||
        x.isStructuralTurn !== y.isStructuralTurn ||
        x.pending !== y.pending ||
        x.tfTags.length !== y.tfTags.length ||
        x.sourceTfs.length !== y.sourceTfs.length ||
        (x.structuralTurnTfs?.length ?? 0) !== (y.structuralTurnTfs?.length ?? 0)
      ) {
        return false;
      }
      for (let k = 0; k < x.tfTags.length; k++) {
        if (x.tfTags[k] !== y.tfTags[k]) return false;
      }
      for (let k = 0; k < x.sourceTfs.length; k++) {
        if (x.sourceTfs[k] !== y.sourceTfs[k]) return false;
      }
      if (x.structuralTurnTfs && y.structuralTurnTfs) {
        for (let k = 0; k < x.structuralTurnTfs.length; k++) {
          if (x.structuralTurnTfs[k] !== y.structuralTurnTfs[k]) return false;
        }
      }
    }
    return true;
  }

  public restoreSnapshot(snap: IpRegistrySnapshot): void {
    this.items = [];
    this.lockedItems = [];
    this.highByBucket.clear();
    this.lowByBucket.clear();
    this.macroHighByBucket.clear();
    this.macroLowByBucket.clear();

    const src = snap.items;
    for (let i = 0; i < src.length; i++) {
      const it = src[i];
      const cloned: IndependentPivotItem = {
        ...it,
        tfTags: [...it.tfTags],
        sourceTfs: [...it.sourceTfs],
        ...(it.structuralTurnTfs ? { structuralTurnTfs: [...it.structuralTurnTfs] } : {}),
      };
      this.items.push(cloned);
      if (cloned.fromBoxEdgeLock) this.lockedItems.push(cloned);
      const bucket = Math.floor(cloned.timestampMs / IP_BUCKET_MS);
      const bucketMap = cloned.isHigh ? this.highByBucket : this.lowByBucket;
      const needsMacro = cloned.sourceTfs.some((t) => t === '1W' || t === '1D');
      const macroBucket = needsMacro ? Math.floor(cloned.timestampMs / MACRO_IP_BUCKET_MS) : 0;
      const entryObj: IndexedIpEntry = {
        item: cloned,
        origIdx: i,
        bucket,
        macroBucket,
        inMacro: needsMacro,
      };
      let list = bucketMap.get(bucket);
      if (!list) {
        list = [];
        bucketMap.set(bucket, list);
      }
      list.push(entryObj);
      if (needsMacro) {
        const macroMap = cloned.isHigh ? this.macroHighByBucket : this.macroLowByBucket;
        let mList = macroMap.get(macroBucket);
        if (!mList) {
          mList = [];
          macroMap.set(macroBucket, mList);
        }
        mList.push(entryObj);
      }
    }
  }

  public getFilteredForDisplay(): IndependentPivotItem[] {
    if (this.settings.onlyBoxLockedIndepPivots) {
      return this.items.filter((it) => it.fromBoxEdgeLock);
    }
    return this.items.filter((it) => it.hasIP);
  }

  /**
   * Registers or merges an Independent Pivot (deduplicating nearby cross-TF peaks/troughs).
   * `pending` is given only by node-edge registrations: once any non-pending node edge hits
   * a locked item it stays non-pending. Registrations without `pending` leave it untouched.
   */
  public upsertPivot(params: {
    timestampMs: number;
    price: number;
    isHigh: boolean;
    tf: FlagProTimeframe;
    hasIP: boolean;
    fromBoxEdgeLock: boolean;
    pending?: boolean;
    isStructuralTurn?: boolean;
  }): IndependentPivotItem {
    const {
      timestampMs,
      price,
      isHigh,
      tf,
      hasIP,
      fromBoxEdgeLock,
      pending,
      isStructuralTurn,
    } = params;
    const tfTag = FLAGPRO_TF_LABELS[tf];
    const timeTolMs = Math.max(FLAGPRO_TF_SECONDS[tf] * 1000, IP_BUCKET_MS);
    const priceTol = Math.max(this.pointSize * 12, Math.abs(price) * 0.00012);
    const bucketMap = isHigh ? this.highByBucket : this.lowByBucket;
    const macroBucketMap = isHigh ? this.macroHighByBucket : this.macroLowByBucket;

    let foundEntry: IndexedIpEntry | null = null;
    const span = Math.ceil(timeTolMs / IP_BUCKET_MS);

    if (span <= 8) {
      const centerBucket = Math.floor(timestampMs / IP_BUCKET_MS);
      let bestOrigIdx = Number.POSITIVE_INFINITY;
      for (let b = centerBucket - span; b <= centerBucket + span; b++) {
        const list = bucketMap.get(b);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const entry = list[k];
          if (entry.origIdx >= bestOrigIdx) continue;
          const existing = entry.item;
          if (
            Math.abs(existing.timestampMs - timestampMs) <= timeTolMs &&
            Math.abs(existing.price - price) <= priceTol
          ) {
            bestOrigIdx = entry.origIdx;
            foundEntry = entry;
          }
        }
      }
    } else {
      const macroSpan = Math.ceil(timeTolMs / MACRO_IP_BUCKET_MS);
      const centerMacro = Math.floor(timestampMs / MACRO_IP_BUCKET_MS);
      let bestOrigIdx = Number.POSITIVE_INFINITY;
      for (let b = centerMacro - macroSpan; b <= centerMacro + macroSpan; b++) {
        const list = macroBucketMap.get(b);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const entry = list[k];
          if (entry.origIdx >= bestOrigIdx) continue;
          const existing = entry.item;
          if (
            Math.abs(existing.timestampMs - timestampMs) <= timeTolMs &&
            Math.abs(existing.price - price) <= priceTol
          ) {
            bestOrigIdx = entry.origIdx;
            foundEntry = entry;
          }
        }
      }
    }

    if (foundEntry) {
      const found = foundEntry.item;
      const wasLocked = found.fromBoxEdgeLock;
      if (hasIP) found.hasIP = true;
      if (isStructuralTurn) {
        found.isStructuralTurn = true;
        if (!found.structuralTurnTfs) found.structuralTurnTfs = [tf];
        else if (!found.structuralTurnTfs.includes(tf)) found.structuralTurnTfs.push(tf);
      }
      if (pending !== undefined) {
        // A lock that only now arrives decides alone; an existing lock is kept non-pending.
        found.pending = found.fromBoxEdgeLock
          ? Boolean(found.pending) && pending
          : pending;
      }
      if (fromBoxEdgeLock) {
        found.fromBoxEdgeLock = true;
        if (!wasLocked) this.lockedItems.push(found);
      }
      if (!found.tfTags.includes(tfTag)) {
        found.tfTags.push(tfTag);
      }
      if (!found.sourceTfs.includes(tf)) {
        found.sourceTfs.push(tf);
      }
      // Prefer the more extreme wick price & finer timestamp
      if ((isHigh && price > found.price) || (!isHigh && price < found.price)) {
        found.price = price;
        found.timestampMs = timestampMs;
        const newBucket = Math.floor(timestampMs / IP_BUCKET_MS);
        if (newBucket !== foundEntry.bucket) {
          const oldList = bucketMap.get(foundEntry.bucket);
          if (oldList) {
            const idx = oldList.indexOf(foundEntry);
            if (idx >= 0) oldList.splice(idx, 1);
          }
          foundEntry.bucket = newBucket;
          let targetList = bucketMap.get(newBucket);
          if (!targetList) {
            targetList = [];
            bucketMap.set(newBucket, targetList);
          }
          targetList.push(foundEntry);
        }
        if (foundEntry.inMacro) {
          const newMacro = Math.floor(timestampMs / MACRO_IP_BUCKET_MS);
          if (newMacro !== foundEntry.macroBucket) {
            const oldMacroList = macroBucketMap.get(foundEntry.macroBucket);
            if (oldMacroList) {
              const idx = oldMacroList.indexOf(foundEntry);
              if (idx >= 0) oldMacroList.splice(idx, 1);
            }
            foundEntry.macroBucket = newMacro;
            let targetMacroList = macroBucketMap.get(newMacro);
            if (!targetMacroList) {
              targetMacroList = [];
              macroBucketMap.set(newMacro, targetMacroList);
            }
            targetMacroList.push(foundEntry);
          }
        }
      }
      return found;
    }

    const origIdx = this.items.length;
    const created: IndependentPivotItem = {
      id: this.skipIds ? '' : `ip_${timestampMs}_${isHigh ? 'H' : 'L'}_${origIdx}`,
      timestampMs,
      price,
      isHigh,
      hasIP,
      fromBoxEdgeLock,
      ...(isStructuralTurn === true
        ? { isStructuralTurn: true, structuralTurnTfs: [tf] }
        : {}),
      pending: pending === true ? true : undefined,
      tfTags: [tfTag],
      sourceTfs: [tf],
      color: isHigh ? this.settings.indepHighColor : this.settings.indepLowColor,
    };
    this.items.push(created);
    if (fromBoxEdgeLock) this.lockedItems.push(created);
    const bucket = Math.floor(timestampMs / IP_BUCKET_MS);
    const inMacro = span > 8;
    const macroBucket = inMacro ? Math.floor(timestampMs / MACRO_IP_BUCKET_MS) : 0;
    const entryObj: IndexedIpEntry = { item: created, origIdx, bucket, macroBucket, inMacro };
    let list = bucketMap.get(bucket);
    if (!list) {
      list = [];
      bucketMap.set(bucket, list);
    }
    list.push(entryObj);
    if (inMacro) {
      let macroList = macroBucketMap.get(macroBucket);
      if (!macroList) {
        macroList = [];
        macroBucketMap.set(macroBucket, macroList);
      }
      macroList.push(entryObj);
    }
    return created;
  }

  /**
   * Registers BOTH the Top Edge Pivot (`IP-H`) and Bottom Edge Pivot (`IP-L`)
   * of a confirmed Flag Box when `useAsIndepPivot` is enabled on `tf` (e.g. `4h`).
   * `pending: true` marks the edges of a pending node (no edge broken yet).
   */
  public registerBoxEdgesAsIndependentPivots(params: {
    tf: FlagProTimeframe;
    topPivotTimeMs: number;
    topPrice: number;
    bottomPivotTimeMs: number;
    bottomPrice: number;
    pending?: boolean;
  }): void {
    const { tf, topPivotTimeMs, topPrice, bottomPivotTimeMs, bottomPrice } = params;
    const pending = Boolean(params.pending);
    this.upsertPivot({
      timestampMs: topPivotTimeMs,
      price: topPrice,
      isHigh: true,
      tf,
      hasIP: true,
      fromBoxEdgeLock: true,
      pending,
    });
    this.upsertPivot({
      timestampMs: bottomPivotTimeMs,
      price: bottomPrice,
      isHigh: false,
      tf,
      hasIP: true,
      fromBoxEdgeLock: true,
      pending,
    });
  }

  /**
   * Tags lower-timeframe ZigZag pivots that coincide with any Higher-Timeframe
   * `fromBoxEdgeLock` Independent Pivot (`srcTf > currentTf`).
   *
   * Any lower-timeframe leg touching a `lockedByHTF` pivot will NOT be turned into
   * a redundant lower-timeframe corrective box!
   */
  public applyHtfLocksToLowerTimeframePivots(
    pivots: ZigZagPivot[],
    currentTf: FlagProTimeframe,
    _tfCandles: Candle[]
  ): void {
    if (pivots.length === 0 || this.lockedItems.length === 0) return;

    const curSec = FLAGPRO_TF_SECONDS[currentTf];
    const curTag = FLAGPRO_TF_LABELS[currentTf];

    let isSorted = true;
    let hasNaN = false;
    let hints = this.lockHints;
    const firstTs = pivots[0].timestampMs;
    const lastTs = pivots[pivots.length - 1].timestampMs;
    let previousTs = firstTs;
    if (!(firstTs >= firstTs)) hasNaN = true;
    for (let i = 1; i < pivots.length; i++) {
      const ts = pivots[i].timestampMs;
      if (!(ts >= previousTs)) {
        if (ts < previousTs) {
          isSorted = false;
          break;
        }
        hasNaN = true;
        hints = undefined; // NaN: retain the original search without hinting.
      }
      previousTs = ts;
    }

    let starts: Uint32Array | undefined;
    // A one-pivot recovery probe must not overwrite the main series' hints.
    if (hints && isSorted && pivots.length > 1) {
      starts = hints.get(currentTf);
      if (!starts || starts.length < this.lockedItems.length) {
        starts = new Uint32Array(Math.max(this.lockedItems.length, (starts?.length ?? 0) * 2));
        hints.set(currentTf, starts);
      }
    }
    const canBoundSkip = Boolean(starts || (this.fastSaturated && isSorted && !hasNaN));

    for (let ipIdx = 0; ipIdx < this.lockedItems.length; ipIdx++) {
      const ip = this.lockedItems[ipIdx];

      let maxHtfSec = 0;
      const srcTfs = ip.sourceTfs;
      if (srcTfs.length === 1) {
        const sec = FLAGPRO_TF_SECONDS[srcTfs[0]];
        if (sec > curSec) maxHtfSec = sec;
      } else {
        for (let s = 0; s < srcTfs.length; s++) {
          const sec = FLAGPRO_TF_SECONDS[srcTfs[s]];
          if (sec > curSec && sec > maxHtfSec) {
            maxHtfSec = sec;
          }
        }
      }
      if (maxHtfSec === 0) continue;

      // Allow matching within the HTF candle span around exact wick timestamp
      const timeWindowMs = maxHtfSec * 1000;
      const minTs = ip.timestampMs - timeWindowMs;
      const maxTs = ip.timestampMs + timeWindowMs;
      if (canBoundSkip && (maxTs < firstTs || minTs > lastTs)) continue;
      const priceTol = Math.max(
        this.pointSize * 15,
        Math.abs(ip.price) * 0.0002
      );

      let bestPivotIdx = -1;
      let bestPriceDiff = Number.POSITIVE_INFINITY;

      if (isSorted) {
        // Even if the window slid or registry order changed, these two inequalities
        // prove the exact lower bound, including the first of equal timestamps.
        let lo = starts ? starts[ipIdx] : 0;
        // A capped M1 series often loses exactly one pivot at its left edge.
        if (lo > 0 && lo <= pivots.length && pivots[lo - 1].timestampMs >= minTs) lo--;
        if (!starts || lo >= pivots.length || !(pivots[lo].timestampMs >= minTs) ||
            (lo > 0 && pivots[lo - 1].timestampMs >= minTs)) {
          lo = 0;
          let hi = pivots.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (pivots[mid].timestampMs < minTs) lo = mid + 1;
            else hi = mid;
          }
        }
        if (starts) starts[ipIdx] = lo;
        for (let i = lo; i < pivots.length; i++) {
          const p = pivots[i];
          if (p.timestampMs > maxTs) break;
          if (p.isHigh !== ip.isHigh) continue;
          const dp = Math.abs(p.price - ip.price);
          if (dp <= priceTol && dp < bestPriceDiff) {
            bestPriceDiff = dp;
            bestPivotIdx = i;
            if (starts && dp === 0) break; // The first exact match wins ties.
          }
        }
      } else {
        for (let i = 0; i < pivots.length; i++) {
          const p = pivots[i];
          if (p.isHigh !== ip.isHigh) continue;
          const dt = Math.abs(p.timestampMs - ip.timestampMs);
          if (dt > timeWindowMs) continue;
          const dp = Math.abs(p.price - ip.price);
          if (dp <= priceTol && dp < bestPriceDiff) {
            bestPriceDiff = dp;
            bestPivotIdx = i;
          }
        }
      }

      if (bestPivotIdx >= 0) {
        const target = pivots[bestPivotIdx];
        if (starts && srcTfs.length === 1 && !target.lockedByHTF) {
          // maxHtfSec already proved the sole source is higher. Never alias sourceTfs.
          target.lockedByHTF = [srcTfs[0]];
        } else {
          const existingLocks = target.lockedByHTF ? [...target.lockedByHTF] : [];
          for (let s = 0; s < srcTfs.length; s++) {
            const htf = srcTfs[s];
            if (FLAGPRO_TF_SECONDS[htf] > curSec && !existingLocks.includes(htf)) {
              existingLocks.push(htf);
            }
          }
          target.lockedByHTF = existingLocks;
        }

        // Also attach currentTf tag onto the IndependentPivotItem so OInner on currentTf pairs cleanly with it
        if (!ip.tfTags.includes(curTag)) {
          ip.tfTags.push(curTag);
        }
      }
    }
  }
}
