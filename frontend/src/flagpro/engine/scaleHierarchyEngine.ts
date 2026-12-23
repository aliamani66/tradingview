import {
  BoxScaleHierarchy,
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  ScaleLevelGroup,
  TF_TOP_DOWN_ORDER,
} from '../types';
import { isLsOnlyNonTradableBox, resolveTradeDirection } from './nodeIdentity';

export const TARGET_PARENT_TFS: readonly FlagProTimeframe[] = [
  '1W',
  '1D',
  '4h',
  '1h',
  '15m',
];

function isChildContainedInParent(
  child: FlagBoxItem,
  parent: FlagBoxItem,
  asOfTimeMs?: number
): boolean {
  if (child.id === parent.id) return false;
  if (!(FLAGPRO_TF_SECONDS[child.tf] < FLAGPRO_TF_SECONDS[parent.tf])) return false;

  // Causal check (No Look-Ahead)
  if (!(child.confirmationTimeMs > 0)) return false;
  if (asOfTimeMs !== undefined && child.confirmationTimeMs > asOfTimeMs) return false;

  const parentStart = parent.shapeStartMs ?? parent.t1Ms;
  if (child.t1Ms > parent.confirmationTimeMs) return false;
  if (child.confirmationTimeMs < parentStart) return false;

  // Midpoint price containment inside parent box
  const childMid = (child.top + child.bottom) * 0.5;
  return childMid >= parent.bottom && childMid <= parent.top;
}

/**
 * Builds the nested Scale hierarchy (`Scale 1 / Scale 2 / Scale 3 / ...`) for a confirmed root box,
 * automatically skipping empty intermediate timeframes while strictly enforcing No Look-Ahead.
 */
export function buildBoxScaleHierarchy(
  rootBox: FlagBoxItem,
  candidatePool: readonly FlagBoxItem[],
  asOfTimeMs?: number
): BoxScaleHierarchy {
  const isConfirmed =
    rootBox.confirmationTimeMs > 0 &&
    (asOfTimeMs === undefined || rootBox.confirmationTimeMs <= asOfTimeMs);
  if (!isConfirmed) {
    return {
      rootBoxId: rootBox.id,
      rootTf: rootBox.tf,
      levels: [],
    };
  }

  const levels: ScaleLevelGroup[] = [
    {
      scale: 1,
      tf: rootBox.tf,
      tfTag: rootBox.tfTag,
      boxIds: [rootBox.id],
    },
  ];

  // Bucket candidates by TF once for fast scan
  const byTf = new Map<FlagProTimeframe, FlagBoxItem[]>();
  for (let i = 0; i < candidatePool.length; i++) {
    const c = candidatePool[i];
    if (FLAGPRO_TF_SECONDS[c.tf] >= FLAGPRO_TF_SECONDS[rootBox.tf]) continue;
    let list = byTf.get(c.tf);
    if (!list) {
      list = [];
      byTf.set(c.tf, list);
    }
    list.push(c);
  }

  let prevBoxes: FlagBoxItem[] = [rootBox];
  const rootOrderIdx = TF_TOP_DOWN_ORDER.indexOf(rootBox.tf);

  for (let idx = rootOrderIdx + 1; idx < TF_TOP_DOWN_ORDER.length; idx++) {
    const candTf = TF_TOP_DOWN_ORDER[idx];
    const tfCands = byTf.get(candTf);
    if (!tfCands || tfCands.length === 0) continue;

    const matched: FlagBoxItem[] = [];
    for (let i = 0; i < tfCands.length; i++) {
      const cand = tfCands[i];
      for (let p = 0; p < prevBoxes.length; p++) {
        if (isChildContainedInParent(cand, prevBoxes[p], asOfTimeMs)) {
          matched.push(cand);
          break;
        }
      }
    }

    if (matched.length > 0) {
      levels.push({
        scale: levels.length + 1,
        tf: candTf,
        tfTag: FLAGPRO_TF_LABELS[candTf],
        boxIds: matched.map((b) => b.id),
      });
      prevBoxes = matched;
    }
  }

  return {
    rootBoxId: rootBox.id,
    rootTf: rootBox.tf,
    levels,
  };
}

function scoreInnerReactionCandidate(
  box: FlagBoxItem,
  scale: number,
  settings: FlagProSettings
): number {
  let score = scale >= 3 ? 2 : scale === 2 ? 1 : 0;
  if (box.isOInner && settings.enableOInner) score += 4;
  if (box.isBOFlag && settings.enableRS) score += 4;
  if (box.isSwap && settings.enableSwap) score += 3;
  if (settings.enableRTP !== false && box.rtpLink) score += 3;
  if (settings.enableDP && box.dpLinks && box.dpLinks.length > 0) score += 2;
  if ((box.mouthLinks && box.mouthLinks.length > 0) || box.reactedToMouthParentTfTag) score += 2;
  return score;
}

function priceOverlapRatio(a: FlagBoxItem, b: FlagBoxItem): number {
  const overlap = Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom);
  if (overlap <= 0) return 0;
  const minH = Math.min(a.top - a.bottom, b.top - b.bottom);
  if (minH <= 0) return 1;
  return overlap / minH;
}

/**
 * Discovers 1 or 2 top live, same-direction, non-LS reaction nodes inside a confirmed parent box
 * from its inner Scale levels (`Scale 2`, `Scale 3`, ...), preventing >50% price overlap between the 2 picks.
 */
export function discoverInnerReactionNodesForParent(params: {
  rootBox: FlagBoxItem;
  hierarchy: BoxScaleHierarchy;
  candidatePool: readonly FlagBoxItem[];
  settings: FlagProSettings;
  asOfTimeMs?: number;
}): FlagBoxItem[] {
  const { rootBox, hierarchy, candidatePool, settings, asOfTimeMs } = params;
  if (hierarchy.levels.length < 2) return [];
  if (rootBox.isMitigated || rootBox.engulfedByEvent) return [];

  const rootBull = resolveTradeDirection(rootBox, settings);
  const byId = new Map<string, FlagBoxItem>();
  for (let i = 0; i < candidatePool.length; i++) {
    byId.set(candidatePool[i].id, candidatePool[i]);
  }

  const scored: Array<{ box: FlagBoxItem; score: number; scale: number }> = [];
  const seen = new Set<string>();

  for (let l = 1; l < hierarchy.levels.length; l++) {
    const level = hierarchy.levels[l];
    for (let i = 0; i < level.boxIds.length; i++) {
      const id = level.boxIds[i];
      if (seen.has(id)) continue;
      seen.add(id);
      const cand = byId.get(id);
      if (!cand) continue;
      if (resolveTradeDirection(cand, settings) !== rootBull) continue;
      const mitigatedByNow =
        cand.isMitigated && (asOfTimeMs === undefined || (cand.mitigationTimeMs ?? 0) <= asOfTimeMs);
      if (mitigatedByNow || cand.engulfedByEvent) continue;
      if (isLsOnlyNonTradableBox(cand, settings)) continue;

      scored.push({
        box: cand,
        score: scoreInnerReactionCandidate(cand, level.scale, settings),
        scale: level.scale,
      });
    }
  }

  if (scored.length === 0) return [];
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.scale - a.scale ||
      b.box.formationTimeMs - a.box.formationTimeMs ||
      a.box.id.localeCompare(b.box.id)
  );

  const picked: FlagBoxItem[] = [scored[0].box];
  for (let i = 1; i < scored.length && picked.length < 2; i++) {
    const cand = scored[i].box;
    if (priceOverlapRatio(picked[0], cand) <= 0.5) {
      picked.push(cand);
    }
  }
  return picked;
}

const TARGET_PARENT_SET = new Set<FlagProTimeframe>(TARGET_PARENT_TFS);

/**
 * Attaches `scaleLevelsSummary` and `innerReactionBoxIds` to every confirmed `W1..M15` parent box.
 */
export function attachScaleHierarchiesAndInnerReactions(params: {
  allBoxes: FlagBoxItem[];
  settings: FlagProSettings;
  asOfTimeMs?: number;
}): void {
  const { allBoxes, settings, asOfTimeMs } = params;
  for (let i = 0; i < allBoxes.length; i++) {
    allBoxes[i].innerReactionBoxIds = undefined;
    allBoxes[i].scaleLevelsSummary = undefined;
  }
  for (let i = 0; i < allBoxes.length; i++) {
    const root = allBoxes[i];
    if (!TARGET_PARENT_SET.has(root.tf)) continue;
    const hier = buildBoxScaleHierarchy(root, allBoxes, asOfTimeMs);
    if (hier.levels.length < 2) continue;
    root.scaleLevelsSummary = hier.levels
      .map((lv) => `Scale${lv.scale}:${lv.tfTag}`)
      .join(' ⊃ ');
    const inner = discoverInnerReactionNodesForParent({
      rootBox: root,
      hierarchy: hier,
      candidatePool: allBoxes,
      settings,
      asOfTimeMs,
    });
    if (inner.length > 0) {
      root.innerReactionBoxIds = inner.map((b) => b.id);
    }
  }
}
