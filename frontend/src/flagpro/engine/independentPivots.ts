import { Candle } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
  ZigZagPivot,
} from '../types';

/**
 * Registry maintaining Independent Pivots across the Top-Down timeframe cascade
 * (`1W -> 1D -> 4h -> 1h -> 15m -> 5m -> 1m`).
 */
export class IndependentPivotRegistry {
  private items: IndependentPivotItem[] = [];
  private pointSize: number;
  private settings: FlagProSettings;

  constructor(settings: FlagProSettings, pointSize: number) {
    this.settings = settings;
    this.pointSize = pointSize > 0 ? pointSize : 0.0001;
  }

  public getAll(): IndependentPivotItem[] {
    return this.items;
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
  }): IndependentPivotItem {
    const { timestampMs, price, isHigh, tf, hasIP, fromBoxEdgeLock, pending } = params;
    const tfTag = FLAGPRO_TF_LABELS[tf];
    const timeTolMs = Math.max(FLAGPRO_TF_SECONDS[tf] * 1000, 2 * 3600 * 1000);
    const priceTol = Math.max(this.pointSize * 12, Math.abs(price) * 0.00012);

    let found: IndependentPivotItem | null = null;
    for (let i = 0; i < this.items.length; i++) {
      const existing = this.items[i];
      if (existing.isHigh !== isHigh) continue;
      if (
        Math.abs(existing.timestampMs - timestampMs) <= timeTolMs &&
        Math.abs(existing.price - price) <= priceTol
      ) {
        found = existing;
        break;
      }
    }

    if (found) {
      if (hasIP) found.hasIP = true;
      if (pending !== undefined) {
        // A lock that only now arrives decides alone; an existing lock is kept non-pending.
        found.pending = found.fromBoxEdgeLock
          ? Boolean(found.pending) && pending
          : pending;
      }
      if (fromBoxEdgeLock) found.fromBoxEdgeLock = true;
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
      }
      return found;
    }

    const created: IndependentPivotItem = {
      id: `ip_${timestampMs}_${isHigh ? 'H' : 'L'}_${this.items.length}`,
      timestampMs,
      price,
      isHigh,
      hasIP,
      fromBoxEdgeLock,
      pending: pending === true ? true : undefined,
      tfTags: [tfTag],
      sourceTfs: [tf],
      color: isHigh ? this.settings.indepHighColor : this.settings.indepLowColor,
    };
    this.items.push(created);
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
    const curSec = FLAGPRO_TF_SECONDS[currentTf];
    const htfLocked = this.items.filter(
      (it) =>
        it.fromBoxEdgeLock &&
        it.sourceTfs.some((srcTf) => FLAGPRO_TF_SECONDS[srcTf] > curSec)
    );

    if (htfLocked.length === 0 || pivots.length === 0) return;

    for (const ip of htfLocked) {
      const higherTfs = ip.sourceTfs.filter(
        (srcTf) => FLAGPRO_TF_SECONDS[srcTf] > curSec
      );
      if (higherTfs.length === 0) continue;

      const maxHtfSec = Math.max(...higherTfs.map((t) => FLAGPRO_TF_SECONDS[t]));
      // Allow matching within the HTF candle span around exact wick timestamp
      const timeWindowMs = maxHtfSec * 1000;
      const priceTol = Math.max(
        this.pointSize * 15,
        Math.abs(ip.price) * 0.0002
      );

      let bestPivotIdx = -1;
      let bestPriceDiff = Number.POSITIVE_INFINITY;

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

      if (bestPivotIdx >= 0) {
        const target = pivots[bestPivotIdx];
        const existingLocks = target.lockedByHTF ? [...target.lockedByHTF] : [];
        for (const htf of higherTfs) {
          if (!existingLocks.includes(htf)) {
            existingLocks.push(htf);
          }
        }
        target.lockedByHTF = existingLocks;

        // Also attach currentTf tag onto the IndependentPivotItem so OInner on currentTf pairs cleanly with it
        const curTag = FLAGPRO_TF_LABELS[currentTf];
        if (!ip.tfTags.includes(curTag)) {
          ip.tfTags.push(curTag);
        }
      }
    }
  }
}
