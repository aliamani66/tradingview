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
function resolveAnchorIpsForTimeframe(
  tf: FlagProTimeframe,
  indepPivots: IndependentPivotItem[],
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
    const selfIps = indepPivots
      .filter((ip) => ip.hasIP && ip.sourceTfs.includes(tf))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    return {
      ips: selfIps,
      usingCrossTf: false,
      sourceLabel: FLAGPRO_TF_LABELS[tf],
      anchorTfs: [tf],
    };
  }

  if (mode !== 'auto_htf') {
    const explicitTf = mode as FlagProTimeframe;
    const explicitIps = indepPivots
      .filter((ip) => ip.hasIP && ip.sourceTfs.includes(explicitTf))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    return {
      ips: explicitIps,
      usingCrossTf: explicitTf !== tf,
      sourceLabel: FLAGPRO_TF_LABELS[explicitTf],
      anchorTfs: [explicitTf],
    };
  }

  // 'auto_htf': find checked `useAsIndepPivot` strictly higher timeframes
  const checkedHtfList = resolveAnchorTimeframes(tf, settings);

  if (checkedHtfList.length > 0) {
    const htfIps = indepPivots
      .filter(
        (ip) =>
          ip.fromBoxEdgeLock &&
          ip.sourceTfs.some((sTf) => checkedHtfList.includes(sTf))
      )
      .sort((a, b) => a.timestampMs - b.timestampMs);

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

  // Fallback to same-TF Independent Pivots when no higher TF lock is active
  const fallbackIps = indepPivots
    .filter((ip) => ip.hasIP && ip.sourceTfs.includes(tf))
    .sort((a, b) => a.timestampMs - b.timestampMs);

  return {
    ips: fallbackIps,
    usingCrossTf: false,
    sourceLabel: FLAGPRO_TF_LABELS[tf],
    anchorTfs: [tf],
  };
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

  for (const tf of TF_TOP_DOWN_ORDER) {
    const tfBoxes = boxes.filter((b) => b.tf === tf);
    if (tfBoxes.length === 0) continue;

    const { ips, usingCrossTf, anchorTfs } = resolveAnchorIpsForTimeframe(
      tf,
      indepPivots,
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
        b.rsTags = b.rsTags.filter((t) => t !== 'LS');
      }
    }

    for (let k = 0; k < ips.length; k++) {
      const ip = ips[k];
      const pivotTimeMs = ip.timestampMs;
      const prevPivotTimeMs = k > 0 ? ips[k - 1].timestampMs : 0;
      const nextPivotTimeMs = k < ips.length - 1 ? ips[k + 1].timestampMs : 0;
      const isHigh = ip.isHigh;

      const matchedAnchorLabels = anchorTfs
        .filter((aTf) => ip.sourceTfs.includes(aTf))
        .map((aTf) => FLAGPRO_TF_LABELS[aTf]);
      const ipOriginLabel =
        matchedAnchorLabels.length > 0
          ? matchedAnchorLabels.join(',')
          : FLAGPRO_TF_LABELS[anchorTfs[0] || tf];

      // A) Cross-TF Pre-IP (`LS`) pairing: last matching-direction launch box before `ip`
      if (usingCrossTf && settings.enableLS) {
        let lastPreBox: FlagBoxItem | null = null;
        let maxPreTime = -1;
        for (const cand of tfBoxes) {
          if (cand.isBullish !== isHigh) continue;
          const candStartMs = cand.shapeStartMs ?? cand.t1Ms;
          if (candStartMs >= pivotTimeMs) continue;
          if (prevPivotTimeMs > 0 && candStartMs <= prevPivotTimeMs) continue;
          if (candStartMs > maxPreTime) {
            maxPreTime = candStartMs;
            lastPreBox = cand;
          }
        }
        if (lastPreBox && !lastPreBox.isPreIP) {
          lastPreBox.isPreIP = true;
          lastPreBox.isLSBull = isHigh;
          lastPreBox.lsSourceTfTag = ipOriginLabel;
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
        let firstPostBox: FlagBoxItem | null = null;
        let minPostTime = Number.POSITIVE_INFINITY;

        for (const cand of tfBoxes) {
          // High IP pairs with Bearish box (!isBullish); Low IP pairs with Bullish box (isBullish)
          if (isHigh && cand.isBullish) continue;
          if (!isHigh && !cand.isBullish) continue;
          if (cand.isOInner) continue;
          const candStartMs = cand.shapeStartMs ?? cand.t1Ms;
          if (candStartMs < pivotTimeMs - 60_000) continue;
          if (nextPivotTimeMs > 0 && candStartMs >= nextPivotTimeMs) continue;

          if (candStartMs < minPostTime) {
            minPostTime = candStartMs;
            firstPostBox = cand;
          }
        }

        if (firstPostBox) {
          firstPostBox.isOInner = true;
          firstPostBox.isOInnerBull = !isHigh;
          firstPostBox.isBullish = !isHigh;
          firstPostBox.originSourceTfTag = usingCrossTf ? ipOriginLabel : '';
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

/**
 * 2. Processes RS Breakout Lines from Pre-IP (`LS`) Launch Boxes & tags `RS` boxes.
 */
export function processRSLinesAndTags(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
}): RSOriginLineItem[] {
  const { boxes, chartCandles, mtfCandles, settings } = params;
  const rsLines: RSOriginLineItem[] = [];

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

    let breakIdx = refCandles.length - 1;
    let didBreak = false;
    for (let k = searchStart + 1; k < refCandles.length; k++) {
      if (targetIsHigh) {
        if (refCandles[k].low < linePrice) {
          breakIdx = k;
          didBreak = true;
          break;
        }
      } else {
        if (refCandles[k].high > linePrice) {
          breakIdx = k;
          didBreak = true;
          break;
        }
      }
    }

    let endTimeMs = refCandles[breakIdx].timestamp;
    if (endTimeMs <= startTimeMs) {
      endTimeMs = refCandles[refCandles.length - 1].timestamp;
    }

    if (settings.enableOriginLines) {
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
      let matchedIdx = -1;

      const findOverlapIdx = (sameTfOnly: boolean) => {
        for (let ob = 0; ob < boxes.length; ob++) {
          const cand = boxes[ob];
          if (sameTfOnly && cand.tf !== box.tf) continue;
          if (cand.isBullish !== wantRsBull) continue;
          if (cand.t1Ms >= startTimeMs - 60_000) {
            if (endTimeMs >= cand.t1Ms && endTimeMs <= cand.t2Ms) {
              if (linePrice >= cand.bottom && linePrice <= cand.top) {
                return ob;
              }
            }
          }
        }
        return -1;
      };

      matchedIdx = findOverlapIdx(true);
      if (matchedIdx < 0) matchedIdx = findOverlapIdx(false);

      if (matchedIdx < 0) {
        const findNextIdx = (sameTfOnly: boolean) => {
          let bestIdx = -1;
          let minNextTime = Number.POSITIVE_INFINITY;
          for (let ob = 0; ob < boxes.length; ob++) {
            const cand = boxes[ob];
            if (sameTfOnly && cand.tf !== box.tf) continue;
            if (cand.isBullish !== wantRsBull) continue;
            const candStartMs = cand.shapeStartMs ?? cand.t1Ms;
            if (candStartMs >= endTimeMs && candStartMs < minNextTime) {
              minNextTime = candStartMs;
              bestIdx = ob;
            }
          }
          return bestIdx;
        };
        matchedIdx = findNextIdx(true);
        if (matchedIdx < 0) matchedIdx = findNextIdx(false);
      }

      if (matchedIdx >= 0) {
        const target = boxes[matchedIdx];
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
  for (const box of boxes) {
    let drawColor = box.baseColor;
    let drawWidth = box.baseWidth;
    let drawStyle: FlagLineStyle = box.baseStyle;
    let fullRole = '';
    let shortRole = '';

    const originSrcSuffix =
      settings.showOriginSourceTag && box.originSourceTfTag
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
    const hasDp = settings.enableDP && !!box.dpLinks && box.dpLinks.length > 0;
    const hasMouth = !!box.mouthLinks && box.mouthLinks.length > 0;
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
    box.displayLabel = formatNodeName(identity, {
      showRefTf: settings.showOriginSourceTag,
      separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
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
