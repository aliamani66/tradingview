import { Candle } from '../../types/chart';
import {
  BoxRoleVisibility,
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagLineStyle,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
  MtfCandleMap,
  RSOriginLineItem,
  TF_TOP_DOWN_ORDER,
} from '../types';
import {
  buildNodeIdentity,
  createIdentityTemplateCache,
  formatNodeName,
  IdentityTemplateCache,
  resolveCachedNodeIdentity,
  resolveTradeDirection,
} from './nodeIdentity';
import { createDpWorkspace, type DpWorkspace } from './edgeBreakEngine';
import { createMouthWorkspace, type MouthWorkspace } from './mouthEngine';

export class RoleWorkspace {
  identityCache: IdentityTemplateCache = createIdentityTemplateCache();
  mouth: MouthWorkspace = createMouthWorkspace();
  dp: DpWorkspace = createDpWorkspace();
  rsBull: RsPoolIndex = emptyRsPool();
  rsBear: RsPoolIndex = emptyRsPool();
  rsBullBoxes: FlagBoxItem[] = [];
  rsBearBoxes: FlagBoxItem[] = [];
  rsSlots: Array<RsBreakCacheEntry | undefined> = [];
  rsKeys: number[] = [];
  originBoxesByTf: FlagBoxItem[][] = [[], [], [], [], [], [], []];
  originBullIdx: Int32Array = new Int32Array(0);
  originBearIdx: Int32Array = new Int32Array(0);
  originBullStart: Float64Array = new Float64Array(0);
  originBearStart: Float64Array = new Float64Array(0);
  originSortTmp: Int32Array = new Int32Array(0);

  reset(): void {
    this.identityCache.clear();
    this.rsSlots.length = 0;
    this.rsKeys.length = 0;
  }
}

function hasStr(arr: string[], val: string): boolean {
  for (let i = 0; i < arr.length; i++) if (arr[i] === val) return true;
  return false;
}

function emptyRsPool(): RsPoolIndex {
  return {
    boxes: [], nb: 0,
    minStart: new Float64Array(0), maxStart: new Float64Array(0), maxEnd: new Float64Array(0),
    minShape: new Float64Array(0), maxShape: new Float64Array(0),
    minBottom: new Float64Array(0), maxTop: new Float64Array(0),
    t1Base: 0, t1Head: new Int32Array(0), t1Next: new Int32Array(0), t1Touched: [], t1Ready: false,
    shapeOrderAll: [], shapeTimesAll: new Float64Array(0),
    shapeOrderByTf: [[], [], [], [], [], [], []],
    shapeTimesByTf: [
      new Float64Array(0), new Float64Array(0), new Float64Array(0), new Float64Array(0),
      new Float64Array(0), new Float64Array(0), new Float64Array(0),
    ],
    shapeReady: false,
  };
}
import { packTfMinutePairKey } from './boxDetector';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  CandleRangeIndex,
  CandleRangeIndexCache,
  getOrBuildRangeIndex,
} from './candleRangeIndex';

/**
 * Evaluates whether a box passes its timeframe's granular `visibleRoles` checkboxes
 * (`Origin`, `LS`, `RS`, `Swap`, `Flag`).
 */
export function doesBoxPassRoleFilter(
  box: FlagBoxItem,
  roles: BoxRoleVisibility | undefined
): boolean {
  if (!roles) return true;
  const hasOrigin = box.isOInner;
  const hasLS = box.isPreIP;
  const hasRS = box.isBOFlag;
  const hasSwap = box.isSwap;
  const hasDP = Boolean(box.dpLinks?.length);
  const hasMouth = Boolean(box.mouthLinks?.length);
  const isPlainFlag = !hasOrigin && !hasLS && !hasRS && !hasSwap && !hasDP && !hasMouth;

  if (hasOrigin && roles.origin) return true;
  if (hasLS && roles.ls) return true;
  if (hasRS && roles.rs) return true;
  if (hasSwap && roles.swap) return true;
  if (hasDP && roles.dp) return true;
  if (hasMouth) return true;
  if (isPlainFlag && roles.flag) return true;
  return false;
}

/**
 * Higher timeframes whose nodes anchor `Origin` / `LS` / DP on `tf` (from `originIpSource` only):
 * the explicit timeframe, or every checked `useAsIndepPivot` higher timeframe for `'auto_htf'`.
 * `[]` for `'self'` and for `'auto_htf'` with no checked higher timeframe.
 */
export function resolveAnchorTimeframes(
  tf: FlagProTimeframe,
  settings: FlagProSettings
): FlagProTimeframe[] {
  const mode = settings.timeframes[tf]?.originIpSource ?? 'auto_htf';
  if (mode === 'self') return [];
  if (mode !== 'auto_htf') return [mode];
  const curSec = FLAGPRO_TF_SECONDS[tf];
  return TF_TOP_DOWN_ORDER.filter(
    (candTf) =>
      FLAGPRO_TF_SECONDS[candTf] > curSec &&
      settings.timeframes[candTf]?.useAsIndepPivot
  );
}

/**
 * Resolves the Anchor Independent Pivots for a given `tf` based on `tfCfg.originIpSource`:
 * - `'self'`: uses Independent Pivots discovered on `tf` itself
 * - `'auto_htf'`: uses checked `useAsIndepPivot` higher timeframes (`srcTf > tf`), falling back to `'self'` if none active
 * - Explicit `FlagProTimeframe` (e.g. `'1h'` or `'4h'`): uses strictly that timeframe's Independent Pivots!
 */
interface PreBucketedIps {
  byTf: Record<FlagProTimeframe, IndependentPivotItem[]>;
  lockedByTf: Record<FlagProTimeframe, IndependentPivotItem[]>;
  turnByTf: Record<FlagProTimeframe, IndependentPivotItem[]>;
  sortedAll: IndependentPivotItem[];
}

function buildPreBucketedIps(indepPivots: IndependentPivotItem[]): PreBucketedIps {
  let alreadySorted = true;
  for (let i = 1; i < indepPivots.length; i++) {
    if (indepPivots[i].timestampMs < indepPivots[i - 1].timestampMs) {
      alreadySorted = false;
      break;
    }
  }
  const sortedAll = alreadySorted
    ? indepPivots
    : [...indepPivots].sort((a, b) => a.timestampMs - b.timestampMs);
  const byTf: Record<FlagProTimeframe, IndependentPivotItem[]> = {
    '1W': [], '1D': [], '4h': [], '1h': [], '15m': [], '5m': [], '1m': [],
  };
  const lockedByTf: Record<FlagProTimeframe, IndependentPivotItem[]> = {
    '1W': [], '1D': [], '4h': [], '1h': [], '15m': [], '5m': [], '1m': [],
  };
  const turnByTf: Record<FlagProTimeframe, IndependentPivotItem[]> = {
    '1W': [], '1D': [], '4h': [], '1h': [], '15m': [], '5m': [], '1m': [],
  };
  for (let i = 0; i < sortedAll.length; i++) {
    const ip = sortedAll[i];
    const src = ip.sourceTfs;
    if (ip.hasIP) {
      for (let s = 0; s < src.length; s++) byTf[src[s]].push(ip);
    }
    if (ip.fromBoxEdgeLock) {
      for (let s = 0; s < src.length; s++) lockedByTf[src[s]].push(ip);
    }
    if (ip.isStructuralTurn === true) {
      const turnSrc = ip.structuralTurnTfs ?? src;
      for (let s = 0; s < turnSrc.length; s++) turnByTf[turnSrc[s]].push(ip);
    }
  }
  return { byTf, lockedByTf, turnByTf, sortedAll };
}

function resolveAnchorIpsForTimeframe(
  tf: FlagProTimeframe,
  bucketed: PreBucketedIps,
  settings: FlagProSettings
): {
  ips: IndependentPivotItem[];
  usingCrossTf: boolean;
  sourceLabel: string;
  anchorTfs: FlagProTimeframe[];
} {
  const tfCfg = settings.timeframes[tf];
  const mode = tfCfg?.originIpSource ?? 'auto_htf';

  if (mode === 'self') {
    return {
      ips: bucketed.byTf[tf],
      usingCrossTf: false,
      sourceLabel: FLAGPRO_TF_LABELS[tf],
      anchorTfs: [tf],
    };
  }

  if (mode !== 'auto_htf') {
    const explicitTf = mode as FlagProTimeframe;
    return {
      ips: bucketed.byTf[explicitTf],
      usingCrossTf: explicitTf !== tf,
      sourceLabel: FLAGPRO_TF_LABELS[explicitTf],
      anchorTfs: [explicitTf],
    };
  }

  // 'auto_htf': find checked `useAsIndepPivot` strictly higher timeframes
  const checkedHtfList = resolveAnchorTimeframes(tf, settings);

  if (checkedHtfList.length === 1) {
    const single = bucketed.turnByTf[checkedHtfList[0]];
    return {
      ips: single,
      usingCrossTf: true,
      sourceLabel: FLAGPRO_TF_LABELS[checkedHtfList[0]],
      anchorTfs: checkedHtfList,
    };
  } else if (checkedHtfList.length > 1) {
    let m0 = false, m1 = false, m2 = false, m3 = false, m4 = false, m5 = false, m6 = false;
    for (let i = 0; i < checkedHtfList.length; i++) {
      const t = checkedHtfList[i];
      if (t === '1W') m0 = true;
      else if (t === '1D') m1 = true;
      else if (t === '4h') m2 = true;
      else if (t === '1h') m3 = true;
      else if (t === '15m') m4 = true;
      else if (t === '5m') m5 = true;
      else if (t === '1m') m6 = true;
    }
    const htfIps: IndependentPivotItem[] = [];
    const all = bucketed.sortedAll;
    for (let i = 0; i < all.length; i++) {
      const ip = all[i];
      if (ip.isStructuralTurn !== true) continue;
      const src = ip.structuralTurnTfs ?? ip.sourceTfs;
      let hit = false;
      for (let s = 0; s < src.length; s++) {
        const t = src[s];
        if (
          (t === '1W' && m0) || (t === '1D' && m1) || (t === '4h' && m2) ||
          (t === '1h' && m3) || (t === '15m' && m4) || (t === '5m' && m5) || (t === '1m' && m6)
        ) {
          hit = true;
          break;
        }
      }
      if (hit) htfIps.push(ip);
    }
    const label = checkedHtfList.map((t) => FLAGPRO_TF_LABELS[t]).join(',');
    return {
      ips: htfIps,
      usingCrossTf: true,
      sourceLabel: label,
      anchorTfs: checkedHtfList,
    };
  }

  return {
    ips: bucketed.byTf[tf],
    usingCrossTf: false,
    sourceLabel: FLAGPRO_TF_LABELS[tf],
    anchorTfs: [tf],
  };
}

interface IndexedBoxCand {
  box: FlagBoxItem;
  startMs: number;
  origIdx: number;
}

function lowerBoundCandStart(cands: IndexedBoxCand[], minStartMs: number): number {
  let lo = 0;
  let hi = cands.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cands[mid].startMs < minStartMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundCandStart(cands: IndexedBoxCand[], ltTimeMs: number): number {
  let lo = 0;
  let hi = cands.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cands[mid].startMs < ltTimeMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 1. Cross-Timeframe & Same-Timeframe `Origin` (`OInner`) and `LS` (`Pre-IP`) Pairing Engine.
 * Supports e.g. finding `5m Origin` and `1m Origin` directly from `1h` Independent Pivots!
 */
const RS_TF_IDX: Record<FlagProTimeframe, number> = {
  '1W': 0, '1D': 1, '4h': 2, '1h': 3, '15m': 4, '5m': 5, '1m': 6,
};

function sortIntIndicesByStart(order: number[], boxes: FlagBoxItem[]): void {
  order.sort((a, b) => {
    const sa = boxes[a].shapeStartMs ?? boxes[a].t1Ms;
    const sb = boxes[b].shapeStartMs ?? boxes[b].t1Ms;
    return sa - sb || a - b;
  });
}

function buildOriginFastBuffers(
  tfBoxes: FlagBoxItem[],
  ws: RoleWorkspace,
): {
  bullCount: number;
  bearCount: number;
  bullIdx: Int32Array;
  bearIdx: Int32Array;
  bullStart: Float64Array;
  bearStart: Float64Array;
} {
  const n = tfBoxes.length;
  if (ws.originBullIdx.length < n) {
    const cap = Math.max(n, ws.originBullIdx.length * 2, 128);
    ws.originBullIdx = new Int32Array(cap);
    ws.originBearIdx = new Int32Array(cap);
    ws.originBullStart = new Float64Array(cap);
    ws.originBearStart = new Float64Array(cap);
    ws.originSortTmp = new Int32Array(cap);
  }
  const bullIdx = ws.originBullIdx;
  const bearIdx = ws.originBearIdx;
  const bullStart = ws.originBullStart;
  const bearStart = ws.originBearStart;
  let bullCount = 0;
  let bearCount = 0;
  let bullSorted = true;
  let bearSorted = true;
  let prevBull = -Infinity;
  let prevBear = -Infinity;
  for (let i = 0; i < n; i++) {
    const c = tfBoxes[i];
    const s = c.shapeStartMs ?? c.t1Ms;
    if (c.isBullish) {
      if (s < prevBull) bullSorted = false;
      prevBull = s;
      bullIdx[bullCount] = i;
      bullStart[bullCount] = s;
      bullCount++;
    } else {
      if (s < prevBear) bearSorted = false;
      prevBear = s;
      bearIdx[bearCount] = i;
      bearStart[bearCount] = s;
      bearCount++;
    }
  }
  const sortPair = (idxArr: Int32Array, stArr: Float64Array, len: number) => {
    const tmp: number[] = new Array(len);
    for (let i = 0; i < len; i++) tmp[i] = idxArr[i];
    tmp.sort((a, b) => ((tfBoxes[a].shapeStartMs ?? tfBoxes[a].t1Ms) - (tfBoxes[b].shapeStartMs ?? tfBoxes[b].t1Ms)) || (a - b));
    for (let i = 0; i < len; i++) {
      const oi = tmp[i];
      idxArr[i] = oi;
      stArr[i] = tfBoxes[oi].shapeStartMs ?? tfBoxes[oi].t1Ms;
    }
  };
  if (!bullSorted) sortPair(bullIdx, bullStart, bullCount);
  if (!bearSorted) sortPair(bearIdx, bearStart, bearCount);
  return { bullCount, bearCount, bullIdx, bearIdx, bullStart, bearStart };
}

export function processOriginAndLSBoxes(params: {
  boxes: FlagBoxItem[];
  indepPivots: IndependentPivotItem[];
  settings: FlagProSettings;
  roleWorkspace?: RoleWorkspace;
  fastSaturated?: boolean;
}): void {
  const { boxes, indepPivots, settings, roleWorkspace, fastSaturated = false } = params;
  if (boxes.length === 0 || indepPivots.length === 0) return;

  const bucketedIps = buildPreBucketedIps(indepPivots);

  if (fastSaturated && roleWorkspace) {
    const byTf = roleWorkspace.originBoxesByTf;
    for (let t = 0; t < 7; t++) byTf[t].length = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      byTf[RS_TF_IDX[b.tf]].push(b);
    }

    for (const tf of TF_TOP_DOWN_ORDER) {
      const tfBoxes = byTf[RS_TF_IDX[tf]];
      if (tfBoxes.length === 0) continue;

      if (settings.enableLS) {
        for (let i = 0; i < tfBoxes.length; i++) {
          const b = tfBoxes[i];
          if (b.isPreIP) {
            b.isLSBull = b.targetIPIsHigh;
            if (!hasStr(b.rsTags, 'LS')) b.rsTags.push('LS');
          }
        }
      }

      const { ips, usingCrossTf, anchorTfs } = resolveAnchorIpsForTimeframe(
        tf,
        bucketedIps,
        settings
      );
      if (ips.length === 0) continue;

      const { bullCount, bearCount, bullIdx, bearIdx, bullStart, bearStart } =
        buildOriginFastBuffers(tfBoxes, roleWorkspace);
      let bullPreHi = 0;
      let bearPreHi = 0;
      let bullPostLo = 0;
      let bearPostLo = 0;
      const defaultOriginFallback = FLAGPRO_TF_LABELS[anchorTfs[0] || tf];
      const singleAnchor = anchorTfs.length === 1;
      const singleAnchorTf = anchorTfs[0];
      const singleAnchorLabel = FLAGPRO_TF_LABELS[singleAnchorTf];
      const computeIpOriginLabel = (ip: IndependentPivotItem): string => {
        if (singleAnchor) {
          return ip.sourceTfs.includes(singleAnchorTf)
            ? singleAnchorLabel
            : defaultOriginFallback;
        }
        let out = '';
        for (let a = 0; a < anchorTfs.length; a++) {
          const aTf = anchorTfs[a];
          if (ip.sourceTfs.includes(aTf)) {
            out = out ? `${out},${FLAGPRO_TF_LABELS[aTf]}` : FLAGPRO_TF_LABELS[aTf];
          }
        }
        return out || defaultOriginFallback;
      };

      const wantLs = usingCrossTf && settings.enableLS;
      const wantOi = settings.enableOInner;
      for (let k = 0; k < ips.length; k++) {
        const ip = ips[k];
        const pivotTimeMs = ip.timestampMs;
        const prevPivotTimeMs = k > 0 ? ips[k - 1].timestampMs : 0;
        const nextPivotTimeMs = k < ips.length - 1 ? ips[k + 1].timestampMs : 0;
        const isHigh = ip.isHigh;
        let cachedIpOriginLabel: string | null = null;

        if (wantLs) {
          const matchLen = isHigh ? bullCount : bearCount;
          const matchStart = isHigh ? bullStart : bearStart;
          const matchIdx = isHigh ? bullIdx : bearIdx;
          let hi = isHigh ? bullPreHi : bearPreHi;
          while (hi < matchLen && matchStart[hi] < pivotTimeMs) hi++;
          if (isHigh) bullPreHi = hi;
          else bearPreHi = hi;

          if (hi > 0) {
            let idx = hi - 1;
            const bestStart = matchStart[idx];
            if (bestStart > -1 && !(prevPivotTimeMs > 0 && bestStart <= prevPivotTimeMs)) {
              while (idx > 0 && matchStart[idx - 1] === bestStart) idx--;
              const lastPreBox = tfBoxes[matchIdx[idx]];
              if (!lastPreBox.lsSourceTfTag) {
                cachedIpOriginLabel ??= computeIpOriginLabel(ip);
                lastPreBox.isPreIP = true;
                lastPreBox.isLSBull = isHigh;
                lastPreBox.lsSourceTfTag = cachedIpOriginLabel;
                lastPreBox.lsAnchorIpPrice = ip.price;
                lastPreBox.targetIPTimeMs = pivotTimeMs;
                lastPreBox.targetIPIsHigh = isHigh;
                if (!hasStr(lastPreBox.rsTags, 'LS')) {
                  lastPreBox.rsTags.push('LS');
                }
              }
            }
          }
        }

        if (wantOi) {
          const oppLen = isHigh ? bearCount : bullCount;
          const oppStart = isHigh ? bearStart : bullStart;
          const oppIdx = isHigh ? bearIdx : bullIdx;
          const minStart = pivotTimeMs - 60_000;
          let lo = isHigh ? bearPostLo : bullPostLo;
          while (lo < oppLen && oppStart[lo] < minStart) lo++;
          if (isHigh) bearPostLo = lo;
          else bullPostLo = lo;

          for (let j = lo; j < oppLen; j++) {
            if (nextPivotTimeMs > 0 && oppStart[j] >= nextPivotTimeMs) break;
            const box = tfBoxes[oppIdx[j]];
            if (box.isOInner) continue;
            box.isOInner = true;
            box.isOInnerBull = !isHigh;
            box.isBullish = !isHigh;
            box.originSourceTfTag = usingCrossTf
              ? (cachedIpOriginLabel ?? computeIpOriginLabel(ip))
              : '';
            box.originAnchorIpPrice = ip.price;
            box.originAnchorIpTimeMs = pivotTimeMs;
            box.originAnchorIpIsHigh = isHigh;
            if (!hasStr(box.rsTags, 'Origin')) {
              box.rsTags.push('Origin');
            }
            break;
          }
        }
      }
    }
    return;
  }

  const boxesByTf = new Map<FlagProTimeframe, FlagBoxItem[]>();
  for (const b of boxes) {
    let arr = boxesByTf.get(b.tf);
    if (!arr) {
      arr = [];
      boxesByTf.set(b.tf, arr);
    }
    arr.push(b);
  }

  for (const tf of TF_TOP_DOWN_ORDER) {
    const tfBoxes = boxesByTf.get(tf);
    if (!tfBoxes || tfBoxes.length === 0) continue;

    if (settings.enableLS) {
      for (let i = 0; i < tfBoxes.length; i++) {
        const b = tfBoxes[i];
        if (b.isPreIP) {
          b.isLSBull = b.targetIPIsHigh;
          if (!hasStr(b.rsTags, 'LS')) b.rsTags.push('LS');
        }
      }
    }

    const { ips, usingCrossTf, anchorTfs } = resolveAnchorIpsForTimeframe(
      tf,
      bucketedIps,
      settings
    );
    if (ips.length === 0) continue;

    const bullCands: IndexedBoxCand[] = [];
    const bearCands: IndexedBoxCand[] = [];
    let bullSorted = true;
    let bearSorted = true;
    for (let i = 0; i < tfBoxes.length; i++) {
      const cand = tfBoxes[i];
      const item: IndexedBoxCand = {
        box: cand,
        startMs: cand.shapeStartMs ?? cand.t1Ms,
        origIdx: i,
      };
      if (cand.isBullish) {
        if (bullCands.length > 0 && item.startMs < bullCands[bullCands.length - 1].startMs) {
          bullSorted = false;
        }
        bullCands.push(item);
      } else {
        if (bearCands.length > 0 && item.startMs < bearCands[bearCands.length - 1].startMs) {
          bearSorted = false;
        }
        bearCands.push(item);
      }
    }
    const cmpCand = (a: IndexedBoxCand, b: IndexedBoxCand) =>
      a.startMs - b.startMs || a.origIdx - b.origIdx;
    if (!bullSorted) bullCands.sort(cmpCand);
    if (!bearSorted) bearCands.sort(cmpCand);

    let bullPreHi = 0;
    let bearPreHi = 0;
    let bullPostLo = 0;
    let bearPostLo = 0;
    const defaultOriginFallback = FLAGPRO_TF_LABELS[anchorTfs[0] || tf];
    const computeIpOriginLabel = (ip: IndependentPivotItem): string => {
      if (anchorTfs.length === 1) {
        return ip.sourceTfs.includes(anchorTfs[0])
          ? FLAGPRO_TF_LABELS[anchorTfs[0]]
          : defaultOriginFallback;
      }
      let out = '';
      for (let a = 0; a < anchorTfs.length; a++) {
        const aTf = anchorTfs[a];
        if (ip.sourceTfs.includes(aTf)) {
          out = out ? `${out},${FLAGPRO_TF_LABELS[aTf]}` : FLAGPRO_TF_LABELS[aTf];
        }
      }
      return out || defaultOriginFallback;
    };

    for (let k = 0; k < ips.length; k++) {
      const ip = ips[k];
      const pivotTimeMs = ip.timestampMs;
      const prevPivotTimeMs = k > 0 ? ips[k - 1].timestampMs : 0;
      const nextPivotTimeMs = k < ips.length - 1 ? ips[k + 1].timestampMs : 0;
      const isHigh = ip.isHigh;
      let cachedIpOriginLabel: string | null = null;

      // A) Cross-TF Pre-IP (`LS`) pairing: last matching-direction launch box before `ip`
      if (usingCrossTf && settings.enableLS) {
        const matchCands = isHigh ? bullCands : bearCands;
        let hi = isHigh ? bullPreHi : bearPreHi;
        while (hi < matchCands.length && matchCands[hi].startMs < pivotTimeMs) hi++;
        if (isHigh) bullPreHi = hi;
        else bearPreHi = hi;

        let lastPreBox: FlagBoxItem | null = null;
        if (hi > 0) {
          let idx = hi - 1;
          const bestStart = matchCands[idx].startMs;
          if (bestStart > -1 && !(prevPivotTimeMs > 0 && bestStart <= prevPivotTimeMs)) {
            while (idx > 0 && matchCands[idx - 1].startMs === bestStart) {
              idx--;
            }
            lastPreBox = matchCands[idx].box;
          }
        }
        if (lastPreBox && !lastPreBox.lsSourceTfTag) {
          cachedIpOriginLabel ??= computeIpOriginLabel(ip);
          lastPreBox.isPreIP = true;
          lastPreBox.isLSBull = isHigh;
          lastPreBox.lsSourceTfTag = cachedIpOriginLabel;
          lastPreBox.lsAnchorIpPrice = ip.price;
          lastPreBox.targetIPTimeMs = pivotTimeMs;
          lastPreBox.targetIPIsHigh = isHigh;
          if (!hasStr(lastPreBox.rsTags, 'LS')) {
            lastPreBox.rsTags.push('LS');
          }
        }
      }

      // B) Post-IP (`Origin` / `OInner`) pairing: first opposite-break box after `ip`
      if (settings.enableOInner) {
        const oppCands = isHigh ? bearCands : bullCands;
        const minStart = pivotTimeMs - 60_000;
        let lo = isHigh ? bearPostLo : bullPostLo;
        while (lo < oppCands.length && oppCands[lo].startMs < minStart) lo++;
        if (isHigh) bearPostLo = lo;
        else bullPostLo = lo;

        let firstPostBox: FlagBoxItem | null = null;
        for (let j = lo; j < oppCands.length; j++) {
          const item = oppCands[j];
          if (nextPivotTimeMs > 0 && item.startMs >= nextPivotTimeMs) break;
          if (item.box.isOInner) continue;
          firstPostBox = item.box;
          break;
        }

        if (firstPostBox) {
          firstPostBox.isOInner = true;
          firstPostBox.isOInnerBull = !isHigh;
          firstPostBox.isBullish = !isHigh;
          firstPostBox.originSourceTfTag = usingCrossTf
            ? (cachedIpOriginLabel ?? computeIpOriginLabel(ip))
            : '';
          firstPostBox.originAnchorIpPrice = ip.price;
          firstPostBox.originAnchorIpTimeMs = pivotTimeMs;
          firstPostBox.originAnchorIpIsHigh = isHigh;

          if (!hasStr(firstPostBox.rsTags, 'Origin')) {
            firstPostBox.rsTags.push('Origin');
          }
        }
      }
    }
  }
}

// Preserve detector order for ties. A block can be skipped only when none
// of its boxes can cover the break or be the first subsequent shape.
const RS_BLOCK_SHIFT = 4;
const RS_BLOCK = 1 << RS_BLOCK_SHIFT; // 16
const RS_TIME_BUCKET_MS = 4 * 3_600_000;
const RS_TIME_MAX_SPAN = 4096;
const RS_TIME_QUERY_CAP = 16;

interface RsPoolIndex {
  boxes: FlagBoxItem[];
  nb: number;
  minStart: Float64Array;
  maxStart: Float64Array;
  maxEnd: Float64Array;
  minShape: Float64Array;
  maxShape: Float64Array;
  minBottom: Float64Array;
  maxTop: Float64Array;
  t1Base: number;
  t1Head: Int32Array;
  t1Next: Int32Array;
  t1Touched: number[];
  t1Ready: boolean;
  shapeOrderAll: number[];
  shapeTimesAll: Float64Array;
  shapeOrderByTf: number[][];
  shapeTimesByTf: Float64Array[];
  shapeReady: boolean;
}

function indexRsPoolInto(boxes: FlagBoxItem[], pool: RsPoolIndex, fastSaturated = false): RsPoolIndex {
  const n = boxes.length;
  const nb = (n + RS_BLOCK - 1) >>> RS_BLOCK_SHIFT;
  if (pool.minStart.length < nb) {
    const cap = Math.max(nb, pool.minStart.length * 2, 16);
    pool.minStart = new Float64Array(cap);
    pool.maxStart = new Float64Array(cap);
    pool.maxEnd = new Float64Array(cap);
    pool.minShape = new Float64Array(cap);
    pool.maxShape = new Float64Array(cap);
    pool.minBottom = new Float64Array(cap);
    pool.maxTop = new Float64Array(cap);
  }
  pool.boxes = boxes;
  pool.nb = nb;
  pool.t1Ready = false;
  pool.shapeReady = false;
  const { minStart, maxStart, maxEnd, minShape, maxShape, minBottom, maxTop } = pool;
  let globalMinT1 = Infinity;
  let globalMaxT1 = -Infinity;
  for (let blk = 0; blk < nb; blk++) {
    const start = blk << RS_BLOCK_SHIFT;
    const end = Math.min(start + RS_BLOCK, n);
    let mnS = Infinity, mxS = -Infinity, mxE = -Infinity;
    let mnSh = Infinity, mxSh = -Infinity;
    let mnB = Infinity, mxT = -Infinity;
    for (let j = start; j < end; j++) {
      const b = boxes[j];
      if (b.t1Ms < mnS) mnS = b.t1Ms;
      if (b.t1Ms > mxS) mxS = b.t1Ms;
      if (b.t2Ms > mxE) mxE = b.t2Ms;
      const shape = b.shapeStartMs ?? b.t1Ms;
      if (shape < mnSh) mnSh = shape;
      if (shape > mxSh) mxSh = shape;
      if (b.bottom < mnB) mnB = b.bottom;
      if (b.top > mxT) mxT = b.top;
    }
    minStart[blk] = mnS;
    maxStart[blk] = mxS;
    maxEnd[blk] = mxE;
    minShape[blk] = mnSh;
    maxShape[blk] = mxSh;
    minBottom[blk] = mnB;
    maxTop[blk] = mxT;
    if (mnS < globalMinT1) globalMinT1 = mnS;
    if (mxS > globalMaxT1) globalMaxT1 = mxS;
  }

  if (fastSaturated && n > 0) {
    const baseBucket = Math.floor(globalMinT1 / RS_TIME_BUCKET_MS);
    const span = Math.floor(globalMaxT1 / RS_TIME_BUCKET_MS) - baseBucket + 1;
    if (Number.isFinite(span) && span > 0 && span <= RS_TIME_MAX_SPAN) {
      const oldHead = pool.t1Head;
      const touched = pool.t1Touched;
      for (let i = 0; i < touched.length; i++) oldHead[touched[i]] = -1;
      touched.length = 0;
      if (oldHead.length < span) {
        pool.t1Head = new Int32Array(Math.max(span, oldHead.length * 2, 256)).fill(-1);
      }
      if (pool.t1Next.length < n) {
        pool.t1Next = new Int32Array(Math.max(n, pool.t1Next.length * 2, 256));
      }
      pool.t1Base = baseBucket;
      const head = pool.t1Head;
      const next = pool.t1Next;
      for (let i = 0; i < n; i++) {
        const bi = Math.floor(boxes[i].t1Ms / RS_TIME_BUCKET_MS) - baseBucket;
        const prev = head[bi];
        if (prev === -1) touched.push(bi);
        next[i] = prev;
        head[bi] = i;
      }
      pool.t1Ready = true;
    }
  }
  return pool;
}

function ensureRsShapeIndex(pool: RsPoolIndex): void {
  if (pool.shapeReady) return;
  pool.shapeReady = true;
  const boxes = pool.boxes;
  const n = boxes.length;
  const all = pool.shapeOrderAll;
  all.length = n;
  const byTf = pool.shapeOrderByTf;
  for (let t = 0; t < 7; t++) byTf[t].length = 0;
  for (let i = 0; i < n; i++) {
    all[i] = i;
    byTf[RS_TF_IDX[boxes[i].tf]].push(i);
  }
  sortIntIndicesByStart(all, boxes);
  if (pool.shapeTimesAll.length < n) {
    pool.shapeTimesAll = new Float64Array(Math.max(n, pool.shapeTimesAll.length * 2, 128));
  }
  const stAll = pool.shapeTimesAll;
  for (let i = 0; i < n; i++) {
    const b = boxes[all[i]];
    stAll[i] = b.shapeStartMs ?? b.t1Ms;
  }
  for (let t = 0; t < 7; t++) {
    const arr = byTf[t];
    const len = arr.length;
    if (len > 1) sortIntIndicesByStart(arr, boxes);
    if (pool.shapeTimesByTf[t].length < len) {
      pool.shapeTimesByTf[t] = new Float64Array(Math.max(len, pool.shapeTimesByTf[t].length * 2, 64));
    }
    const stTf = pool.shapeTimesByTf[t];
    for (let i = 0; i < len; i++) {
      const b = boxes[arr[i]];
      stTf[i] = b.shapeStartMs ?? b.t1Ms;
    }
  }
}

function lowerBoundFloat(arr: Float64Array, len: number, target: number): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function indexRsPool(boxes: FlagBoxItem[]): RsPoolIndex {
  return indexRsPoolInto(boxes, emptyRsPool(), false);
}

function findRsTarget(
  pool: RsPoolIndex, tf: FlagProTimeframe,
  minStart: number, time: number, price: number,
  fastSaturated = false,
): FlagBoxItem | null {
  const { boxes, nb, minStart: bMinS, maxStart: bMaxS, maxEnd: bMaxE, minShape: bMinSh, maxShape: bMaxSh, minBottom: bMinB, maxTop: bMaxT } = pool;
  const n = boxes.length;
  if (fastSaturated && pool.t1Ready) {
    const headLen = pool.t1Head.length;
    const b1 = Math.max(0, Math.floor(minStart / RS_TIME_BUCKET_MS) - pool.t1Base);
    const b2 = Math.min(headLen - 1, Math.floor(time / RS_TIME_BUCKET_MS) - pool.t1Base);
    if (b2 >= b1 && b2 - b1 <= RS_TIME_QUERY_CAP) {
      const head = pool.t1Head;
      const next = pool.t1Next;
      let bestSame = Number.POSITIVE_INFINITY;
      let bestAny = Number.POSITIVE_INFINITY;
      for (let bi = b1; bi <= b2; bi++) {
        let i = head[bi];
        while (i !== -1) {
          const b = boxes[i];
          const isSame = b.tf === tf;
          if ((isSame && i < bestSame) || (bestSame === Number.POSITIVE_INFINITY && i < bestAny)) {
            if (b.t1Ms >= minStart && b.t1Ms <= time && time <= b.t2Ms && price >= b.bottom && price <= b.top) {
              if (isSame) bestSame = i;
              else if (i < bestAny) bestAny = i;
            }
          }
          i = next[i];
        }
      }
      if (bestSame !== Number.POSITIVE_INFINITY) return boxes[bestSame];
      if (bestAny !== Number.POSITIVE_INFINITY) return boxes[bestAny];
    } else if (b2 >= b1) {
      let overlap: FlagBoxItem | null = null;
      for (let blk = 0; blk < nb; blk++) {
        if (
          bMaxS[blk] < minStart || bMinS[blk] > time || bMaxE[blk] < time ||
          price < bMinB[blk] || price > bMaxT[blk]
        ) continue;
        const start = blk << RS_BLOCK_SHIFT;
        const end = Math.min(start + RS_BLOCK, n);
        for (let i = start; i < end; i++) {
          const b = boxes[i];
          if (overlap && b.tf !== tf) continue;
          if (b.t1Ms >= minStart && b.t1Ms <= time && time <= b.t2Ms && price >= b.bottom && price <= b.top) {
            if (b.tf === tf) return b;
            overlap ??= b;
          }
        }
      }
      if (overlap) return overlap;
    }

    ensureRsShapeIndex(pool);
    const tIdx = RS_TF_IDX[tf];
    const tfOrder = pool.shapeOrderByTf[tIdx];
    const tfPos = lowerBoundFloat(pool.shapeTimesByTf[tIdx], tfOrder.length, time);
    if (tfPos < tfOrder.length) {
      return boxes[tfOrder[tfPos]];
    }
    const allPos = lowerBoundFloat(pool.shapeTimesAll, n, time);
    return allPos < n ? boxes[pool.shapeOrderAll[allPos]] : null;
  }

  let overlap: FlagBoxItem | null = null;
  for (let blk = 0; blk < nb; blk++) {
    if (
      bMaxS[blk] < minStart ||
      bMinS[blk] > time ||
      bMaxE[blk] < time ||
      price < bMinB[blk] ||
      price > bMaxT[blk]
    ) continue;
    const start = blk << RS_BLOCK_SHIFT;
    const end = Math.min(start + RS_BLOCK, n);
    for (let i = start; i < end; i++) {
      const b = boxes[i];
      if (overlap && b.tf !== tf) continue;
      if (b.t1Ms >= minStart && b.t1Ms <= time && time <= b.t2Ms && price >= b.bottom && price <= b.top) {
        if (b.tf === tf) return b;
        overlap ??= b;
      }
    }
  }
  if (overlap) return overlap;

  let best: FlagBoxItem | null = null;
  let sameTime = Infinity, anyTime = Infinity;
  for (let blk = 0; blk < nb; blk++) {
    if (bMaxSh[blk] < time || bMinSh[blk] >= sameTime) continue;
    const start = blk << RS_BLOCK_SHIFT;
    const end = Math.min(start + RS_BLOCK, n);
    for (let i = start; i < end; i++) {
      const b = boxes[i];
      const shape = b.shapeStartMs ?? b.t1Ms;
      if (shape < time) continue;
      if (b.tf === tf && shape < sameTime) {
        best = b;
        sameTime = shape;
      } else if (sameTime === Infinity && shape < anyTime) {
        best = b;
        anyTime = shape;
      }
    }
  }
  return best;
}

export interface RsBreakCacheEntry {
  mode: 'chart' | 'mtf';
  startTimeMs: number;
  linePrice: number;
  targetIsHigh: boolean;
  endTimeMs: number;
}

/**
 * 2. Processes RS Breakout Lines from Pre-IP (`LS`) Launch Boxes & tags `RS` boxes.
 */
export function processRSLinesAndTags(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  rangeCache?: CandleRangeIndexCache;
  skipOriginLines?: boolean;
  rsBreakCache?: Map<number, RsBreakCacheEntry>;
  roleWorkspace?: RoleWorkspace;
  fastSaturated?: boolean;
}): RSOriginLineItem[] {
  const {
    boxes,
    chartCandles,
    mtfCandles,
    settings,
    rangeCache,
    skipOriginLines = false,
    rsBreakCache,
    roleWorkspace,
    fastSaturated = false,
  } = params;
  const rsLines: RSOriginLineItem[] = [];
  if (!settings.enableRS && (!settings.enableOriginLines || skipOriginLines)) {
    return rsLines;
  }
  const localCache: CandleRangeIndexCache =
    rangeCache ?? new Map<Candle[], CandleRangeIndex>();

  const bullBoxes = roleWorkspace ? roleWorkspace.rsBullBoxes : [];
  const bearBoxes = roleWorkspace ? roleWorkspace.rsBearBoxes : [];
  bullBoxes.length = 0;
  bearBoxes.length = 0;
  if (settings.enableRS) {
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].isBullish) bullBoxes.push(boxes[i]);
      else bearBoxes.push(boxes[i]);
    }
  }

  const bulls = roleWorkspace
    ? indexRsPoolInto(bullBoxes, roleWorkspace.rsBull, fastSaturated)
    : indexRsPool(bullBoxes);
  const bears = roleWorkspace
    ? indexRsPoolInto(bearBoxes, roleWorkspace.rsBear, fastSaturated)
    : indexRsPool(bearBoxes);
  const rsSlots = roleWorkspace?.rsSlots;
  const rsKeys = roleWorkspace?.rsKeys;
  const chartStartTs = chartCandles.length > 0 ? chartCandles[0].timestamp : Number.POSITIVE_INFINITY;

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    if (!box.isPreIP || box.targetIPTimeMs <= 0) continue;

    const startTimeMs = box.targetIPTimeMs;
    const useChart =
      chartCandles.length > 0 &&
      startTimeMs >= chartStartTs - FLAGPRO_TF_SECONDS[box.tf] * 1000;
    const refCandles = useChart
      ? chartCandles
      : mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
      ? mtfCandles[box.tf]!
      : chartCandles;

    if (refCandles.length === 0) continue;

    const targetIsHigh = box.targetIPIsHigh;
    const linePrice = targetIsHigh ? box.bottom : box.top;
    const lineColor = targetIsHigh
      ? settings.originLowColor
      : settings.originHighColor;

    const refMode: 'chart' | 'mtf' = refCandles === chartCandles ? 'chart' : 'mtf';
    const cacheKey =
      rsBreakCache !== undefined && box.segmentIdx === undefined
        ? (box._numKey ?? (box._numKey = packTfMinutePairKey(box.tf, box.topPivotTimeMs, box.bottomPivotTimeMs)))
        : 0;
    let didBreak = false;
    let breakIdx = refCandles.length - 1;
    let endTimeMs = 0;
    let hitCache = false;

    if (rsBreakCache !== undefined && box.segmentIdx === undefined && refCandles[0].timestamp <= startTimeMs) {
      let cached = rsSlots && rsKeys && rsKeys[b] === cacheKey ? rsSlots[b] : undefined;
      if (
        !cached ||
        cached.mode !== refMode ||
        cached.startTimeMs !== startTimeMs ||
        cached.linePrice !== linePrice ||
        cached.targetIsHigh !== targetIsHigh
      ) {
        cached = rsBreakCache.get(cacheKey);
        if (rsSlots && rsKeys && cached) {
          rsKeys[b] = cacheKey;
          rsSlots[b] = cached;
        }
      }
      if (
        cached &&
        cached.mode === refMode &&
        cached.startTimeMs === startTimeMs &&
        cached.linePrice === linePrice &&
        cached.targetIsHigh === targetIsHigh
      ) {
        didBreak = true;
        endTimeMs = cached.endTimeMs;
        hitCache = true;
      }
    }

    if (!hitCache) {
      let searchStart = findBarIndexMs(refCandles, startTimeMs);
      if (searchStart < 0) searchStart = 0;

      const rIdx = getOrBuildRangeIndex(refCandles, localCache);
      const hitK = targetIsHigh
        ? rIdx.findFirstBelowLow(searchStart + 1, refCandles.length, linePrice)
        : rIdx.findFirstAboveHigh(searchStart + 1, refCandles.length, linePrice);
      didBreak = hitK >= 0;
      breakIdx = didBreak ? hitK : refCandles.length - 1;

      endTimeMs = refCandles[breakIdx].timestamp;
      if (endTimeMs <= startTimeMs) {
        endTimeMs = refCandles[refCandles.length - 1].timestamp;
      } else if (
        rsBreakCache !== undefined &&
        box.segmentIdx === undefined &&
        didBreak &&
        breakIdx < refCandles.length - 1 &&
        refCandles[0].timestamp <= startTimeMs
      ) {
        const entry: RsBreakCacheEntry = {
          mode: refMode,
          startTimeMs,
          linePrice,
          targetIsHigh,
          endTimeMs,
        };
        rsBreakCache.set(cacheKey, entry);
        if (rsSlots && rsKeys) {
          rsKeys[b] = cacheKey;
          rsSlots[b] = entry;
        }
      }
    }

    if (!skipOriginLines && settings.enableOriginLines) {
      rsLines.push({
        id: `rs_${box.tfTag}_${startTimeMs}_${b}`,
        tf: box.tf,
        tfTag: box.tfTag,
        startTimeMs,
        endTimeMs,
        price: linePrice,
        isFromHighTarget: targetIsHigh,
        color: lineColor,
        style: box.baseStyle,
        width: 1,
        label: `RS ${box.tfTag}`,
      });
    }

    if (settings.enableRS && didBreak && breakIdx <= refCandles.length - 1) {
      const wantRsBull = !targetIsHigh;
      const target = findRsTarget(wantRsBull ? bulls : bears, box.tf, startTimeMs - 60_000, endTimeMs, linePrice, fastSaturated);

      if (target) {
        target.isBOFlag = true;
        target.isRSBull = wantRsBull;
        target.rsParentBoxId = box.id;
        target.rsBreakTimeMs = endTimeMs;
        if (!hasStr(target.rsTags, 'RS')) {
          target.rsTags.push('RS');
        }
      }
    }
  }

  return rsLines;
}

const PLAIN_FLAG_TEMPLATE_CACHE = new Map<
  string,
  { label: string; identity: NonNullable<FlagBoxItem['identity']> }
>();

function getPlainFlagTemplate(tf: FlagProTimeframe, tfTag: string, isBull: boolean) {
  const key = `${tf}|${tfTag}|${isBull ? 1 : 0}`;
  let tpl = PLAIN_FLAG_TEMPLATE_CACHE.get(key);
  if (!tpl) {
    tpl = {
      label: `${tfTag} ${isBull ? '▲' : '▼'} Flag`,
      identity: {
        tf,
        tfTag,
        roles: [],
        lsRefTfTag: '',
        originRefTfTag: '',
        dpRefTfTag: '',
        mouthParentTfTag: '',
        mouthRxParentTfTag: '',
        rtpRefTfTag: '',
        engRefTfTag: '',
        engIsPure: false,
        swapSourceRole: '',
        swapGeneration: 0,
        isBullish: isBull,
      },
    };
    PLAIN_FLAG_TEMPLATE_CACHE.set(key, tpl);
  }
  return tpl;
}

/**
 * 3. Computes final display labels (`Origin`, `LS`, `RS`, `Swap`, `Flag`), colors, styles,
 * and evaluates per-timeframe `visibleRoles` filter!
 */
export function finalizeBoxLabelsAndStyles(
  boxes: FlagBoxItem[],
  settings: FlagProSettings,
  identityCache?: IdentityTemplateCache
): void {
  const showRefTag = settings.showOriginSourceTag;
  const isFullChain = settings.labelFormat === 'full_chain';

  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    const hasDp = settings.enableDP && !!box.dpLinks && box.dpLinks.length > 0;
    const hasMouth = !!box.mouthLinks && box.mouthLinks.length > 0;

    // Fast path for plain Flag boxes (~65% of all boxes across timeframes)
    if (
      box.rsTags.length === 0 &&
      !hasDp &&
      !hasMouth &&
      !box.reactedToMouthParentTfTag &&
      !box.rtpLink &&
      !box.createdFromEngulf &&
      !box.isPreIP &&
      !box.isOInner &&
      !box.isBOFlag &&
      !box.isSwap
    ) {
      const isBull = box.isBullish;
      const baseRole = isBull ? 'Flag-BU' : 'Flag-BE';
      const tpl = getPlainFlagTemplate(box.tf, box.tfTag, isBull);
      box.conciseRoleTag = baseRole;
      box.fullChainRoleTag = baseRole;
      box.identity = tpl.identity;
      box.nodeTypeKey = tpl.label;
      box.displayLabel = tpl.label;
      box.drawColor = box.baseColor;
      box.drawWidth = box.baseWidth;
      box.drawStyle = box.baseStyle;
      const roles = settings.timeframes[box.tf]?.visibleRoles;
      box.passesRoleFilter = roles ? Boolean(roles.flag) : true;
      continue;
    }

    let drawColor = box.baseColor;
    let drawWidth = box.baseWidth;
    let drawStyle: FlagLineStyle = box.baseStyle;
    let fullRole = '';
    let shortRole = '';

    const originSrcSuffix =
      showRefTag && box.originSourceTfTag
        ? `(${box.originSourceTfTag})`
        : '';

    let isOI = false;
    let isSwap = false;
    if (box.rsTags.length > 0) {
      let isLS = false;
      let isRS = false;
      let swapTag = '';

      for (const tg of box.rsTags) {
        if (tg === 'LS' && settings.enableLS) isLS = true;
        else if (tg === 'RS' && settings.enableRS) isRS = true;
        else if ((tg === 'Origin' || tg === 'OInner') && settings.enableOInner)
          isOI = true;
        else if (tg.startsWith('S-') && settings.enableSwap) {
          isSwap = true;
          swapTag += (swapTag === '' ? '' : '+') + tg;
        }
      }

      if (isLS) {
        const dir = box.isLSBull ? '-BU' : '-BE';
        fullRole += fullRole === '' ? `LS${dir}` : ` > LS${dir}`;
      }
      if (isOI) {
        const dir = box.isOInnerBull ? '-BU' : '-BE';
        const oiName = `Origin${originSrcSuffix}${dir}`;
        fullRole += fullRole === '' ? oiName : ` > ${oiName}`;
      }
      if (isRS) {
        const dir = box.isRSBull ? '-BU' : '-BE';
        fullRole += fullRole === '' ? `RS${dir}` : ` > RS${dir}`;
      }
      if (isSwap) {
        const dir = box.isSwapBull ? '-BU' : '-BE';
        const fullSw = `${swapTag}${dir}`;
        fullRole += fullRole === '' ? fullSw : ` > ${fullSw}`;
      }

      const isBull = resolveTradeDirection(box, settings);

      if (isSwap) shortRole = `${swapTag}${box.isSwapBull ? '-BU' : '-BE'}`;
      else if (isLS && isRS)
        shortRole = `LS+RS${box.isRSBull ? '-BU' : '-BE'}`;
      else if (isOI && isRS)
        shortRole = `Origin${originSrcSuffix}+RS${box.isRSBull ? '-BU' : '-BE'}`;
      else if (isLS && isOI)
        shortRole = `LS+Origin${originSrcSuffix}${box.isOInnerBull ? '-BU' : '-BE'}`;
      else if (isOI)
        shortRole = `Origin${originSrcSuffix}${box.isOInnerBull ? '-BU' : '-BE'}`;
      else if (isLS) shortRole = `LS${box.isLSBull ? '-BU' : '-BE'}`;
      else if (isRS) shortRole = `RS${box.isRSBull ? '-BU' : '-BE'}`;

      if (isSwap) {
        if (swapTag.includes('S-Origin') || swapTag.includes('S-OInner')) {
          drawColor = isBull ? '#00fa9a' : '#ff6347';
        } else if (swapTag.includes('S-RS')) {
          drawColor = isBull ? '#00ffff' : '#ff7f50';
        } else if (swapTag.includes('S-LS')) {
          drawColor = isBull ? '#00ff7f' : '#ff69b4';
        } else {
          drawColor = isBull ? settings.swapBullColor : settings.swapBearColor;
        }
        drawWidth = 2;
        drawStyle = 'dash_dot_dot';
      } else if (isLS && isRS) {
        drawColor = isBull ? settings.comboBullColor : settings.comboBearColor;
        drawWidth = 2.5;
        drawStyle = 'dash_dot_dot';
      } else if (isOI && isRS) {
        drawColor = isBull ? settings.rsBullColor : settings.rsBearColor;
        drawWidth = 2.5;
        drawStyle = 'dash_dot_dot';
      } else if (isLS) {
        drawColor = isBull ? settings.lsBullColor : settings.lsBearColor;
        drawWidth = 2;
        drawStyle = 'dashed';
      } else if (isOI) {
        drawColor = isBull
          ? settings.oInnerBullColor
          : settings.oInnerBearColor;
        drawWidth = 2.5;
        drawStyle = 'long_dash';
      } else if (isRS) {
        drawColor = isBull ? settings.rsBullColor : settings.rsBearColor;
        drawWidth = 2.5;
        drawStyle = 'dotted';
      }
    }

    // DP and Mouth role tags + DP own colour unless Origin or Swap already styles the node
    if (hasDp) {
      const dpDir = box.dpLinks![0].breakDir === 'up' ? '-BU' : '-BE';
      const dpRole = `DP${dpDir}`;
      if (!fullRole) fullRole = dpRole;
      if (!shortRole) shortRole = dpRole;
    }
    if (hasMouth) {
      const mDir = box.mouthLinks![0].breakDir === 'up' ? '-BU' : '-BE';
      const mRole = `Mouth${mDir}`;
      if (!fullRole) fullRole = mRole;
      if (!shortRole) shortRole = mRole;
    }
    if (hasDp && !isOI && !isSwap) {
      drawColor = resolveTradeDirection(box, settings) ? settings.dpBullColor : settings.dpBearColor;
      drawWidth = 2;
      drawStyle = 'dash_dot';
    }

    const baseRole = box.isBullish ? 'Flag-BU' : 'Flag-BE';
    box.conciseRoleTag = shortRole || baseRole;
    box.fullChainRoleTag = fullRole || baseRole;

    // The chain engine rebuilds this identity with the real swap generation
    if (identityCache) {
      const tpl = resolveCachedNodeIdentity(box, settings, 0, identityCache);
      box.identity = tpl.identity;
      box.nodeTypeKey = tpl.nodeTypeKey;
      box.displayLabel = tpl.displayLabel;
    } else {
      const identity = buildNodeIdentity(box, settings, 0);
      box.identity = identity;
      box.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
      box.displayLabel = showRefTag && !isFullChain
        ? box.nodeTypeKey
        : formatNodeName(identity, {
            showRefTf: showRefTag,
            separator: isFullChain ? ' > ' : '/',
          });
    }
    box.drawColor = drawColor;
    box.drawWidth = drawWidth;
    box.drawStyle = drawStyle;
    box.passesRoleFilter = doesBoxPassRoleFilter(
      box,
      settings.timeframes[box.tf]?.visibleRoles
    );
  }
}
