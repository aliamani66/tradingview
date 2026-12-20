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
import { buildNodeIdentity, formatNodeName, resolveTradeDirection } from './nodeIdentity';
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
  sortedAll: IndependentPivotItem[];
}

function buildPreBucketedIps(indepPivots: IndependentPivotItem[]): PreBucketedIps {
  const sortedAll = [...indepPivots].sort((a, b) => a.timestampMs - b.timestampMs);
  const byTf: Record<FlagProTimeframe, IndependentPivotItem[]> = {
    '1W': [], '1D': [], '4h': [], '1h': [], '15m': [], '5m': [], '1m': [],
  };
  const lockedByTf: Record<FlagProTimeframe, IndependentPivotItem[]> = {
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
  }
  return { byTf, lockedByTf, sortedAll };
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
    const single = bucketed.lockedByTf[checkedHtfList[0]];
    if (single.length > 0) {
      return {
        ips: single,
        usingCrossTf: true,
        sourceLabel: FLAGPRO_TF_LABELS[checkedHtfList[0]],
        anchorTfs: checkedHtfList,
      };
    }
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
      if (!ip.fromBoxEdgeLock) continue;
      const src = ip.sourceTfs;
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
    if (htfIps.length > 0) {
      const label = checkedHtfList.map((t) => FLAGPRO_TF_LABELS[t]).join(',');
      return {
        ips: htfIps,
        usingCrossTf: true,
        sourceLabel: label,
        anchorTfs: checkedHtfList,
      };
    }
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
export function processOriginAndLSBoxes(params: {
  boxes: FlagBoxItem[];
  indepPivots: IndependentPivotItem[];
  settings: FlagProSettings;
}): void {
  const { boxes, indepPivots, settings } = params;
  if (boxes.length === 0 || indepPivots.length === 0) return;

  const bucketedIps = buildPreBucketedIps(indepPivots);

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

    const { ips, usingCrossTf, anchorTfs } = resolveAnchorIpsForTimeframe(
      tf,
      bucketedIps,
      settings
    );
    if (ips.length === 0) continue;

    // When anchored to a cross-TF Independent Pivot (e.g. 5m/1m anchored to H1),
    // recompute LS & Origin strictly relative to those HTF Independent Pivots!
    if (usingCrossTf) {
      for (const b of tfBoxes) {
        b.isPreIP = false;
        b.isLSBull = false;
        b.lsSourceTfTag = '';
        b.lsAnchorIpPrice = undefined;
        b.targetIPTimeMs = 0;
        b.targetIPIsHigh = false;
        if (b.rsTags.length > 0) {
          const lsIdx = b.rsTags.indexOf('LS');
          if (lsIdx >= 0) b.rsTags.splice(lsIdx, 1);
        }
      }
    }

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
        if (lastPreBox && !lastPreBox.isPreIP) {
          cachedIpOriginLabel ??= computeIpOriginLabel(ip);
          lastPreBox.isPreIP = true;
          lastPreBox.isLSBull = isHigh;
          lastPreBox.lsSourceTfTag = cachedIpOriginLabel;
          lastPreBox.lsAnchorIpPrice = ip.price;
          lastPreBox.targetIPTimeMs = pivotTimeMs;
          lastPreBox.targetIPIsHigh = isHigh;
          if (!lastPreBox.rsTags.includes('LS')) {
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

          if (!firstPostBox.rsTags.includes('Origin')) {
            firstPostBox.rsTags.push('Origin');
          }
        }
      }
    }
  }
}

// Preserve detector order for ties. A block can be skipped only when none
// of its boxes can cover the break or be the first subsequent shape.
const RS_BLOCK = 16;
function indexRsPool(boxes: FlagBoxItem[]) {
  const blocks = [];
  for (let i = 0; i < boxes.length; i += RS_BLOCK) {
    let minStart = Infinity, maxStart = -Infinity, maxEnd = -Infinity;
    let minShape = Infinity, maxShape = -Infinity;
    const end = Math.min(i + RS_BLOCK, boxes.length);
    for (let j = i; j < end; j++) {
      const b = boxes[j];
      minStart = Math.min(minStart, b.t1Ms);
      maxStart = Math.max(maxStart, b.t1Ms);
      maxEnd = Math.max(maxEnd, b.t2Ms);
      const shape = b.shapeStartMs ?? b.t1Ms;
      minShape = Math.min(minShape, shape);
      maxShape = Math.max(maxShape, shape);
    }
    blocks.push({ i, end, minStart, maxStart, maxEnd, minShape, maxShape });
  }
  return { boxes, blocks };
}

function findRsTarget(
  pool: ReturnType<typeof indexRsPool>, tf: FlagProTimeframe,
  minStart: number, time: number, price: number,
): FlagBoxItem | null {
  let overlap: FlagBoxItem | null = null;
  for (const block of pool.blocks) {
    if (block.maxStart < minStart || block.minStart > time || block.maxEnd < time) continue;
    for (let i = block.i; i < block.end; i++) {
      const b = pool.boxes[i];
      if (b.t1Ms >= minStart && b.t1Ms <= time && time <= b.t2Ms && price >= b.bottom && price <= b.top) {
        if (b.tf === tf) return b;
        overlap ??= b;
      }
    }
  }
  if (overlap) return overlap;

  let best: FlagBoxItem | null = null;
  let sameTime = Infinity, anyTime = Infinity;
  for (const block of pool.blocks) {
    if (block.maxShape < time || block.minShape >= sameTime) continue;
    for (let i = block.i; i < block.end; i++) {
      const b = pool.boxes[i];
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
}): RSOriginLineItem[] {
  const { boxes, chartCandles, mtfCandles, settings, rangeCache, skipOriginLines = false } = params;
  const rsLines: RSOriginLineItem[] = [];
  if (!settings.enableRS && (!settings.enableOriginLines || skipOriginLines)) {
    return rsLines;
  }
  const localCache: CandleRangeIndexCache =
    rangeCache ?? new Map<Candle[], CandleRangeIndex>();

  const bullBoxes: FlagBoxItem[] = [];
  const bearBoxes: FlagBoxItem[] = [];
  if (settings.enableRS) {
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].isBullish) bullBoxes.push(boxes[i]);
      else bearBoxes.push(boxes[i]);
    }
  }

  const bulls = indexRsPool(bullBoxes);
  const bears = indexRsPool(bearBoxes);
  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    if (!box.isPreIP || box.targetIPTimeMs <= 0) continue;

    const refCandles =
      chartCandles.length > 0 &&
      box.targetIPTimeMs >=
        chartCandles[0].timestamp - FLAGPRO_TF_SECONDS[box.tf] * 1000
        ? chartCandles
        : mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
        ? mtfCandles[box.tf]!
        : chartCandles;

    if (refCandles.length === 0) continue;

    const targetIsHigh = box.targetIPIsHigh;
    const startTimeMs = box.targetIPTimeMs;
    const linePrice = targetIsHigh ? box.bottom : box.top;
    const lineColor = targetIsHigh
      ? settings.originLowColor
      : settings.originHighColor;

    let searchStart = findBarIndexMs(refCandles, startTimeMs);
    if (searchStart < 0) searchStart = 0;

    const rIdx = getOrBuildRangeIndex(refCandles, localCache);
    const hitK = targetIsHigh
      ? rIdx.findFirstBelowLow(searchStart + 1, refCandles.length, linePrice)
      : rIdx.findFirstAboveHigh(searchStart + 1, refCandles.length, linePrice);
    const didBreak = hitK >= 0;
    const breakIdx = didBreak ? hitK : refCandles.length - 1;

    let endTimeMs = refCandles[breakIdx].timestamp;
    if (endTimeMs <= startTimeMs) {
      endTimeMs = refCandles[refCandles.length - 1].timestamp;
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
      const target = findRsTarget(wantRsBull ? bulls : bears, box.tf, startTimeMs - 60_000, endTimeMs, linePrice);

      if (target) {
        target.isBOFlag = true;
        target.isRSBull = wantRsBull;
        target.rsParentBoxId = box.id;
        target.rsBreakTimeMs = endTimeMs;
        if (!target.rsTags.includes('RS')) {
          target.rsTags.push('RS');
        }
      }
    }
  }

  return rsLines;
}

/**
 * 3. Computes final display labels (`Origin`, `LS`, `RS`, `Swap`, `Flag`), colors, styles,
 * and evaluates per-timeframe `visibleRoles` filter!
 */
export function finalizeBoxLabelsAndStyles(
  boxes: FlagBoxItem[],
  settings: FlagProSettings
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
      !box.isPreIP &&
      !box.isOInner &&
      !box.isBOFlag &&
      !box.isSwap
    ) {
      const isBull = box.isBullish;
      const baseRole = isBull ? 'Flag-BU' : 'Flag-BE';
      const label = `${box.tfTag} ${isBull ? '▲' : '▼'} Flag`;
      box.conciseRoleTag = baseRole;
      box.fullChainRoleTag = baseRole;
      box.identity = {
        tf: box.tf,
        tfTag: box.tfTag,
        roles: [],
        lsRefTfTag: '',
        originRefTfTag: '',
        dpRefTfTag: '',
        mouthParentTfTag: '',
        swapSourceRole: '',
        swapGeneration: 0,
        isBullish: isBull,
      };
      box.nodeTypeKey = label;
      box.displayLabel = label;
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
    const identity = buildNodeIdentity(box, settings, 0);
    box.identity = identity;
    box.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
    box.displayLabel = showRefTag && !isFullChain
      ? box.nodeTypeKey
      : formatNodeName(identity, {
          showRefTf: showRefTag,
          separator: isFullChain ? ' > ' : '/',
        });
    box.drawColor = drawColor;
    box.drawWidth = drawWidth;
    box.drawStyle = drawStyle;
    box.passesRoleFilter = doesBoxPassRoleFilter(
      box,
      settings.timeframes[box.tf]?.visibleRoles
    );
  }
}
