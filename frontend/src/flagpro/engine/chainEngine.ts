import {
  BoxNodePassport,
  EvolutionChainStep,
  FLAGPRO_TF_SECONDS,
  TF_TOP_DOWN_ORDER,
  FlagBoxItem,
  FlagProSettings,
  FractalParentNode,
  LineageEdgeKind,
  LineageNodeRefV1,
  MtfAlignmentStatus,
  PatternLineageV1,
} from '../types';
import {
  buildNodeIdentity,
  formatNodeName,
  IdentityTemplateCache,
  resolveCachedNodeIdentity,
  resolveTradeDirection,
} from './nodeIdentity';

function fmtTimeShort(tsMs: number): string {
  if (!tsMs || tsMs <= 0) return '--:--';
  const iso = new Date(tsMs).toISOString();
  return `${iso.slice(5, 10)} ${iso.slice(11, 16)}`;
}

function dpDescriptionFa(edge: 'top' | 'bottom', parentTfTag: string): string {
  return `گره شکست (DP) برای شکست ${edge === 'top' ? 'سقف' : 'کف'} گره ${parentTfTag}`;
}

function mouthDescriptionFa(edge: 'top' | 'bottom', parentTfTag: string): string {
  return `دهانه‌ی شکست ${edge === 'top' ? 'سقف' : 'کف'} گره ${parentTfTag}`;
}

interface ScoredAncestorPath {
  ancestors: FlagBoxItem[];
  directParentId: string;
  tfSum: number;
  timeSpanMs: number;
  matchesPrimary: boolean;
}

/**
 * Resolves distinct Swap ancestor branches for `box`, collapsing paths that share the same
 * immediate tail (`directParentId`) into their single longest/strongest representative,
 * and sorting genuinely distinct branches by timeframe weight & time span (macro/longer first).
 */
function resolveDistinctSwapBranches(
  box: FlagBoxItem,
  lookupBox: (id: string, child: FlagBoxItem) => FlagBoxItem | undefined
): FlagBoxItem[][] {
  const MAX_DEPTH = 8;
  const MAX_PATHS = 12;
  const MAX_DISTINCT_BRANCHES = 3;
  const bestByTail = new Map<string, ScoredAncestorPath>();
  let pathsExplored = 0;

  const pathRev: FlagBoxItem[] = [];
  const visited = new Set<string>([box.id]);

  const walk = (curr: FlagBoxItem, depth: number) => {
    if (pathsExplored >= MAX_PATHS) return;
    const parentIds: string[] = [];
    if (curr.swapParentBoxId) parentIds.push(curr.swapParentBoxId);
    if (curr.swapParentBoxIds && curr.swapParentBoxIds.length > 0) {
      for (let i = 0; i < curr.swapParentBoxIds.length; i++) {
        const pid = curr.swapParentBoxIds[i];
        if (pid && !parentIds.includes(pid)) parentIds.push(pid);
      }
    }

    let advanced = false;
    if (depth < MAX_DEPTH) {
      for (let i = 0; i < parentIds.length; i++) {
        const pid = parentIds[i];
        if (visited.has(pid)) continue;
        const pBox = lookupBox(pid, curr);
        if (!pBox) continue;
        advanced = true;
        visited.add(pid);
        pathRev.push(pBox);
        walk(pBox, depth + 1);
        pathRev.pop();
        visited.delete(pid);
        if (pathsExplored >= MAX_PATHS) break;
      }
    }

    if (!advanced) {
      pathsExplored++;
      if (pathRev.length === 0) return;
      const directParentId = pathRev[0].id;
      const rootBox = pathRev[pathRev.length - 1];
      let tfSum = 0;
      for (let i = 0; i < pathRev.length; i++) {
        tfSum += FLAGPRO_TF_SECONDS[pathRev[i].tf] ?? 0;
      }
      const timeSpanMs = Math.max(0, (box.formationTimeMs || box.t1Ms) - (rootBox.t1Ms || 0));
      const matchesPrimary = directParentId === box.swapParentBoxId;
      const prev = bestByTail.get(directParentId);
      // Within the same tail: prefer larger TF scale & wider historical time span first, then more hops
      const isBetterWithinTail =
        !prev ||
        tfSum > prev.tfSum ||
        (tfSum === prev.tfSum &&
          (timeSpanMs > prev.timeSpanMs ||
            (timeSpanMs === prev.timeSpanMs && pathRev.length > prev.ancestors.length)));
      if (isBetterWithinTail) {
        bestByTail.set(directParentId, {
          ancestors: [...pathRev].reverse(),
          directParentId,
          tfSum,
          timeSpanMs,
          matchesPrimary,
        });
      }
    }
  };

  walk(box, 0);
  if (bestByTail.size === 0) return [];
  const ranked = Array.from(bestByTail.values());
  // Across genuinely distinct tails: prefer larger TF scale & wider historical time span first
  ranked.sort(
    (a, b) =>
      b.tfSum - a.tfSum ||
      b.timeSpanMs - a.timeSpanMs ||
      b.ancestors.length - a.ancestors.length ||
      Number(b.matchesPrimary) - Number(a.matchesPrimary)
  );
  return ranked.slice(0, MAX_DISTINCT_BRANCHES).map((r) => r.ancestors);
}

/**
 * Resolves the single strongest Swap ancestor chain for `box` (root -> ... -> direct parent).
 */
function resolveBestSwapAncestors(
  box: FlagBoxItem,
  lookupBox: (id: string, child: FlagBoxItem) => FlagBoxItem | undefined
): FlagBoxItem[] {
  return resolveDistinctSwapBranches(box, lookupBox)[0] ?? [];
}

/**
 * Lightweight path for `labels_only` backtest walks: computes only swap generation
 * and rebuilds `identity`, `nodeTypeKey`, and `displayLabel` identically to
 * `buildBoxPassportsAndChains`, skipping O(N^2) fractal parent scans and passport strings.
 */
export function refreshBoxIdentitiesWithSwapGen(params: {
  activeBoxes: FlagBoxItem[];
  allComputedBoxes: FlagBoxItem[];
  settings: FlagProSettings;
  primaryPool?: FlagBoxItem[];
  identityCache?: IdentityTemplateCache;
}): void {
  const { activeBoxes, allComputedBoxes, settings, primaryPool, identityCache } = params;
  if (activeBoxes.length === 0) return;

  let boxById: Map<string, FlagBoxItem> | null = null;
  let fullIndexed = false;

  const lookupBox = (id: string): FlagBoxItem | undefined => {
    if (!boxById) {
      boxById = new Map<string, FlagBoxItem>();
      const seedPool = primaryPool ?? allComputedBoxes;
      for (let i = 0; i < seedPool.length; i++) {
        const b = seedPool[i];
        boxById.set(b.id, b);
      }
      for (let i = 0; i < activeBoxes.length; i++) {
        const b = activeBoxes[i];
        boxById.set(b.id, b);
      }
      if (!primaryPool) fullIndexed = true;
    }
    const hit = boxById.get(id);
    if (hit || fullIndexed) return hit;
    fullIndexed = true;
    for (let i = 0; i < allComputedBoxes.length; i++) {
      const b = allComputedBoxes[i];
      if (!boxById.has(b.id)) boxById.set(b.id, b);
    }
    return boxById.get(id);
  };

  const lookupParent = (pid: string, child: FlagBoxItem): FlagBoxItem | undefined => {
    const direct = child._swapParentRef;
    return direct && direct.id === pid ? direct : lookupBox(pid);
  };

  for (let i = 0; i < activeBoxes.length; i++) {
    const box = activeBoxes[i];
    if (box.rsTags.length > 0 && box.rsTags.includes('FTR')) continue;
    let gen = 0;
    const hasMultiSelf = Boolean(box.swapParentBoxIds && box.swapParentBoxIds.length > 1);
    if (!hasMultiSelf && box.swapParentBoxId) {
      // Zero-allocation linear fast path for single-parent chains (99% of backtest steps)
      let count = 0;
      let rootIsSwap = false;
      let hitMulti = false;
      let curBox: FlagBoxItem = box;
      let curParentId: string | undefined = box.swapParentBoxId;
      let v0 = box.id, v1 = '', v2 = '', v3 = '', v4 = '', v5 = '', v6 = '', v7 = '';
      while (curParentId && count < 8) {
        if (
          curParentId === v0 || curParentId === v1 || curParentId === v2 || curParentId === v3 ||
          curParentId === v4 || curParentId === v5 || curParentId === v6 || curParentId === v7
        ) {
          break;
        }
        const directParent = curBox._swapParentRef;
        const parent: FlagBoxItem | undefined =
          directParent && directParent.id === curParentId
            ? directParent
            : lookupBox(curParentId);
        if (!parent) break;
        if (parent.swapParentBoxIds && parent.swapParentBoxIds.length > 1) {
          hitMulti = true;
          break;
        }
        rootIsSwap = parent.isSwap;
        count++;
        if (count === 1) v1 = curParentId;
        else if (count === 2) v2 = curParentId;
        else if (count === 3) v3 = curParentId;
        else if (count === 4) v4 = curParentId;
        else if (count === 5) v5 = curParentId;
        else if (count === 6) v6 = curParentId;
        else if (count === 7) v7 = curParentId;
        curBox = parent;
        curParentId = parent.swapParentBoxId;
      }
      void v0;
      if (hitMulti) {
        const ancestors = resolveBestSwapAncestors(box, lookupParent);
        if (ancestors.length > 0) gen = ancestors.length + (ancestors[0].isSwap ? 1 : 0);
      } else {
        gen = count + (count > 0 && rootIsSwap ? 1 : 0);
      }
    } else if (hasMultiSelf) {
      const ancestors = resolveBestSwapAncestors(box, lookupParent);
      if (ancestors.length > 0) {
        gen = ancestors.length + (ancestors[0].isSwap ? 1 : 0);
      }
    }
    if (identityCache) {
      const tpl = resolveCachedNodeIdentity(box, settings, gen, identityCache);
      box.identity = tpl.identity;
      box.nodeTypeKey = tpl.nodeTypeKey;
      box.displayLabel = tpl.displayLabel;
    } else {
      const identity = buildNodeIdentity(box, settings, gen);
      box.identity = identity;
      box.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
      box.displayLabel =
        settings.showOriginSourceTag && settings.labelFormat !== 'full_chain'
          ? box.nodeTypeKey
          : formatNodeName(identity, {
              showRefTf: settings.showOriginSourceTag,
              separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
            });
    }
  }
}

/**
 * Builds the complete Two-Layer Identity (`shortChartTitle` + `descriptionFa`)
 * and all 3 Structural Chains (`Evolution`, `Causal/Swap Lineage`, `Fractal MTF Nesting`)
 * for every Flag Box!
 */
export function buildBoxPassportsAndChains(params: {
  activeBoxes: FlagBoxItem[];
  allComputedBoxes: FlagBoxItem[]; // Includes background HTF boxes (e.g. H4, H1 even when `showBoxes` is off!)
  settings: FlagProSettings;
  digits: number;
  /** Optional decision timestamp (ms); lineage omits edges/evolution steps known only after this time. */
  decisionTimeMs?: number;
}): void {
  const { activeBoxes, allComputedBoxes, settings, digits, decisionTimeMs } = params;
  if (activeBoxes.length === 0) return;

  const boxById = new Map<string, FlagBoxItem>();
  const parentsByTf = new Map<FlagBoxItem['tf'], FlagBoxItem[]>();
  for (const b of allComputedBoxes) {
    boxById.set(b.id, b);
    const bucket = parentsByTf.get(b.tf);
    if (bucket) bucket.push(b);
    else parentsByTf.set(b.tf, [b]);
  }
  for (const b of activeBoxes) {
    boxById.set(b.id, b);
  }

  // Helper to resolve the single longest/strongest Swap ancestor lineage (`Swap1[...]`, `Swap2[...]`, ...)
  const resolveSwapLineage = (
    box: FlagBoxItem
  ): { gen: number; chainNodes: string[]; ancestorIds: string[]; rootAncestor?: FlagBoxItem } => {
    const ancestors = resolveBestSwapAncestors(box, (id) => boxById.get(id));
    if (ancestors.length === 0) {
      return { gen: 0, chainNodes: [], ancestorIds: [] };
    }

    const rootBonus = ancestors[0].isSwap ? 1 : 0;
    const formatAtGen = (item: FlagBoxItem, g: number) =>
      formatNodeName(buildNodeIdentity(item, settings, g), { showRefTf: true });

    const nodes = ancestors.map((a, idx) =>
      formatAtGen(a, a.isSwap ? Math.max(1, idx + rootBonus) : 0)
    );
    const myGen = ancestors.length + rootBonus;
    nodes.push(formatAtGen(box, myGen));
    return {
      gen: myGen,
      chainNodes: nodes,
      ancestorIds: ancestors.map((a) => a.id),
      rootAncestor: ancestors[0],
    };
  };

  for (const box of activeBoxes) {
    const isBull = resolveTradeDirection(box, settings);
    const boxSec = FLAGPRO_TF_SECONDS[box.tf];

    // =========================================================================
    // 1. ANCHOR INDEPENDENT PIVOT METADATA (`Origin <- HTF` or `LS -> HTF`)
    // =========================================================================
    let anchorIp: BoxNodePassport['anchorIp'] = null;
    if (box.isOInner) {
      const tfLbl = box.originSourceTfTag || box.tfTag;
      anchorIp = {
        tfLabel: tfLbl,
        isHigh: Boolean(box.originAnchorIpIsHigh),
        price: box.originAnchorIpPrice ?? (isBull ? box.bottom : box.top),
        timestampMs: box.originAnchorIpTimeMs ?? box.t1Ms,
        relation: 'ORIGIN_AFTER_IP',
      };
    } else if (box.isPreIP && box.targetIPTimeMs > 0) {
      const tfLbl = box.lsSourceTfTag || box.tfTag;
      anchorIp = {
        tfLabel: tfLbl,
        isHigh: box.targetIPIsHigh,
        price: box.lsAnchorIpPrice ?? (box.targetIPIsHigh ? box.top : box.bottom),
        timestampMs: box.targetIPTimeMs,
        relation: 'LS_BEFORE_IP',
      };
    }

    // =========================================================================
    // 2. SINGLE-NODE CHRONOLOGICAL EVOLUTION CHAIN (`evolutionChain`)
    // =========================================================================
    const evoSteps: EvolutionChainStep[] = [
      {
        role: `${box.isBullish ? '▲' : '▼'} Flag`,
        timestampMs: box.confirmationTimeMs || box.formationTimeMs,
        noteFa: `تایید شکست اولیه فلگ ${box.isBullish ? 'صعودی' : 'نزولی'} در ${box.tfTag}`,
      },
    ];

    if (box.isOInner) {
      const srcTf = (box.originSourceTfTag || box.tfTag).replace(/[+/]/g, ',');
      const ipTypeFa = box.originAnchorIpIsHigh ? 'سقف مستقل' : 'کف مستقل';
      evoSteps.push({
        role: `${box.isOInnerBull ? '▲' : '▼'} Origin ⬅ ${srcTf}`,
        timestampMs: Math.max(
          box.formationTimeMs,
          box.originAnchorIpTimeMs || box.formationTimeMs
        ),
        noteFa: `ثبت به عنوان اولین گره برگشتی (Origin) پس از ${ipTypeFa} ${srcTf}`,
      });
    }

    if (box.isPreIP) {
      const srcTf = (box.lsSourceTfTag || box.tfTag).replace(/[+/]/g, ',');
      const ipTypeFa = box.targetIPIsHigh ? 'سقف مستقل' : 'کف مستقل';
      evoSteps.push({
        role: `${box.isLSBull ? '▲' : '▼'} LS ➔ ${srcTf}`,
        timestampMs: box.targetIPTimeMs || box.confirmationTimeMs,
        noteFa: `تثبیت به عنوان گره پرتاب ماقبل ${ipTypeFa} ${srcTf}`,
      });
    }

    const dpLinks = settings.enableDP && box.dpLinks && box.dpLinks.length > 0 ? box.dpLinks : [];
    for (const link of dpLinks) {
      evoSteps.push({
        role: 'DP',
        timestampMs: link.breakTimeMs,
        noteFa: dpDescriptionFa(link.edge, link.parentTfTag),
      });
    }

    const mouthLinks = box.mouthLinks && box.mouthLinks.length > 0 ? box.mouthLinks : [];
    for (const link of mouthLinks) {
      evoSteps.push({
        role: 'Mouth',
        timestampMs: link.breakTimeMs,
        noteFa: mouthDescriptionFa(link.edge, link.parentTfTag),
      });
    }

    if (box.reactedToMouthParentTfTag) {
      evoSteps.push({
        role: 'MouthRx',
        timestampMs: box.formationTimeMs,
        noteFa: `حاصل از واکنش به دهانهٔ گره ${box.reactedToMouthParentTfTag}`,
      });
    }

    if (settings.enableRTP !== false && box.rtpLink) {
      evoSteps.push({
        role: box.rtpLink.pivotTf === box.tf ? 'RTP' : `RTP(${box.rtpLink.pivotTfTag})`,
        timestampMs: box.rtpLink.returnTimeMs,
        noteFa: `بازگشت ${Math.round(box.rtpLink.retracePct)}% به پیوت مرجع ${box.rtpLink.pivotTfTag} (RTP)`,
      });
    }

    if (settings.enableEngulf !== false && box.createdFromEngulf) {
      const ev = box.createdFromEngulf;
      evoSteps.push({
        role: `${ev.isPureEngulf ? 'PureENG' : 'ENG'}(${ev.engulfedTfTag})`,
        timestampMs: ev.wickTimeMs,
        noteFa: `${ev.isPureEngulf ? 'انگالف خالص روی فضا (Pure ENG)' : 'انگالف (ENG)'} روی گره ${ev.engulfedTfTag}`,
      });
    }

    if (settings.enableEngulf !== false && box.engulfedByEvent) {
      evoSteps.push({
        role: 'ENG (مصرف کامل سفارش‌ها)',
        timestampMs: box.engulfedByEvent.wickTimeMs,
        noteFa: 'سفارش‌های این گره با شدو انگالف و کاملاً مصرف شد (Consumed)',
      });
    }

    if (box.isBOFlag) {
      evoSteps.push({
        role: `${box.isRSBull ? '▲' : '▼'} RS`,
        timestampMs: box.rsBreakTimeMs || box.confirmationTimeMs,
        noteFa: 'تلاقی با شکست خط منشأ ساختار (RS Breakout)',
      });
    }

    const swapInfo = resolveSwapLineage(box);
    if (box.isSwap) {
      const genNum = Math.max(1, swapInfo.gen);
      const src = box.swapSourceRole === 'Swap' && genNum >= 2
        ? `Swap${genNum - 1}`
        : box.swapSourceRole || 'Flag';
      evoSteps.push({
        role: `${box.isSwapBull ? '▲' : '▼'} Swap${genNum}[${src}]`,
        timestampMs: box.swapBreakTimeMs || box.confirmationTimeMs,
        noteFa: `بلعیدن و سواپ گره قبلی (${src}) — نسل ${genNum}`,
      });
    }

    if (box.isMitigated && box.t2Ms > box.confirmationTimeMs) {
      evoSteps.push({
        role: 'Mitigated (مصرف کامل)',
        timestampMs: box.t2Ms,
        noteFa: 'شکست سطح مخالف و پایان اعتبار گره',
      });
    }

    if (box.reactedByIps && box.reactedByIps.length > 0) {
      for (const rIp of box.reactedByIps) {
        const ipCode = `IP-${rIp.isHigh ? 'H' : 'L'}(${rIp.tfTags.join(',')})`;
        evoSteps.push({
          role: `🎯 واکنش ${ipCode}`,
          timestampMs: rIp.timestampMs,
          noteFa: `متوقف کردن قیمت و ثبت پیوت مستقل ${rIp.isHigh ? 'سقف' : 'کف'} ${rIp.tfTags.join(',')} (@ ${rIp.price.toFixed(digits)}، حرکت ${rIp.moveAfterPips}p)`,
        });
      }
    }

    if (box.reactions && box.reactions.length > 0) {
      for (const r of box.reactions) {
        if (r.isIp) continue;
        evoSteps.push({
          role: `⚡ واکنش ${r.pivotLabel}`,
          timestampMs: r.timestampMs,
          noteFa: `واکنش ساختاری ${r.pivotLabel} (@ ${r.price.toFixed(digits)}، برگشت ${r.movePips}p)`,
        });
      }
    }

    evoSteps.sort((a, b) => a.timestampMs - b.timestampMs);
    const evolutionChainText = evoSteps
      .map((s) => `${s.role} (${fmtTimeShort(s.timestampMs)})`)
      .join(' ➔ ');

    // =========================================================================
    // 3. MULTI-NODE CAUSAL & SWAP LINEAGE CHAIN (`causalChain`)
    // =========================================================================
    let causalNodes: string[] = [];
    let parentBoxId: string | null = null;

    const selfFormatted = formatNodeName(buildNodeIdentity(box, settings, swapInfo.gen), {
      showRefTf: true,
    });
    if (swapInfo.gen > 0) {
      causalNodes = swapInfo.chainNodes;
      parentBoxId = box.swapParentBoxId || null;
    } else if (box.isBOFlag && box.rsParentBoxId) {
      parentBoxId = box.rsParentBoxId;
      const lsParent = boxById.get(box.rsParentBoxId);
      if (lsParent) {
        const ipTf = (lsParent.lsSourceTfTag || lsParent.tfTag).replace(/[+/]/g, ',');
        const ipDir = lsParent.targetIPIsHigh ? 'IP-H' : 'IP-L';
        const lsFormatted = formatNodeName(buildNodeIdentity(lsParent, settings, 0), {
          showRefTf: true,
        });
        causalNodes = [lsFormatted, `${ipDir}(${ipTf})`, selfFormatted];
      } else {
        causalNodes = [selfFormatted];
      }
    } else if (anchorIp) {
      const ipCode = `${anchorIp.isHigh ? 'IP-H' : 'IP-L'}(${anchorIp.tfLabel.replace(/[+/]/g, ',')})`;
      causalNodes =
        anchorIp.relation === 'LS_BEFORE_IP'
          ? [selfFormatted, ipCode]
          : [ipCode, selfFormatted];
    } else {
      causalNodes = [selfFormatted];
    }

    if (box.reactedByIps && box.reactedByIps.length > 0) {
      const reactedTagList = box.reactedByIps
        .map((r) => `🎯 IP-${r.isHigh ? 'H' : 'L'}(${r.tfTags.join(',')})`)
        .join(' + ');
      causalNodes.push(reactedTagList);
    }

    const causalChainText = causalNodes.join(' ➔ ');
    // Isolated chart chain ("نمایش زنجیره") strictly shows ancestors leading to this node + this node itself
    // (no future descendants that formed later).
    const causalChainBoxIds: string[] = [];
    const pushChainBoxId = (id: string | undefined) => {
      if (id && !causalChainBoxIds.includes(id)) causalChainBoxIds.push(id);
    };
    for (const ancId of swapInfo.ancestorIds) pushChainBoxId(ancId);
    pushChainBoxId(box.id);

    let swapChainBranches: BoxNodePassport['swapChainBranches'];
    if (box.isSwap) {
      const distinctAncBranches = resolveDistinctSwapBranches(box, (id) => boxById.get(id));
      if (distinctAncBranches.length > 1) {
        const fmtBranchNode = (item: FlagBoxItem, g: number) =>
          formatNodeName(buildNodeIdentity(item, settings, g), { showRefTf: true });
        swapChainBranches = distinctAncBranches.map((ancestors) => {
          const path = [...ancestors, box];
          const rootBonus = path[0].isSwap ? 1 : 0;
          const labelParts = path.map((item, idx) =>
            fmtBranchNode(item, idx === 0 && !item.isSwap ? 0 : Math.max(1, idx + rootBonus))
          );
          return {
            text: labelParts.join(' ➔ '),
            boxIds: path.map((item) => item.id),
          };
        });
      }
    }

    // =========================================================================
    // 4. FRACTAL MULTI-TIMEFRAME NESTING CHAIN (`H4[...] ⊃ M5 ...`)
    // =========================================================================
    const fractalParents: FractalParentNode[] = [];
    // Same order as the stable descending sort. Pick the first live overlap in each group.
    for (const tf of TF_TOP_DOWN_ORDER) {
      const seconds = FLAGPRO_TF_SECONDS[tf];
      if (seconds <= boxSec) break;
      const htfBox = parentsByTf.get(tf)?.find(parent => {
        if (parent.t1Ms > box.t1Ms + seconds * 1000) return false;
        if (parent.isMitigated && parent.t2Ms < box.t1Ms) return false;
        return Math.min(parent.top, box.top) > Math.max(parent.bottom, box.bottom);
      });
      if (!htfBox) continue;

      const htfBull = resolveTradeDirection(htfBox, settings);
      const htfName = formatNodeName(
        buildNodeIdentity(htfBox, settings, htfBox.identity?.swapGeneration ?? 0),
        { showRefTf: true }
      );
      const htfRole = htfName.startsWith(`${htfBox.tfTag} `)
        ? htfName.slice(htfBox.tfTag.length + 1)
        : htfName;

      fractalParents.push({
        boxId: htfBox.id,
        tf: htfBox.tf,
        tfTag: htfBox.tfTag,
        role: htfRole,
        isBullish: htfBull,
        aligned: htfBull === isBull,
      });
    }

    let mtfAlignment: MtfAlignmentStatus = 'standalone';
    if (fractalParents.length > 0) {
      const allAligned = fractalParents.every((p) => p.aligned);
      const allCounter = fractalParents.every((p) => !p.aligned);
      mtfAlignment = allAligned
        ? 'aligned'
        : allCounter
        ? 'counter'
        : 'mixed';
    }

    // =========================================================================
    // 5. CLEAN TWO-LAYER CHART TITLE & PERSIAN NODE DESCRIPTION
    // =========================================================================
    // One name for chart label and passport title, built from the identity with the real swap generation.
    // FTR base nodes carry no role identity: they keep the label made by the reaction engine.
    if (!box.rsTags.includes('FTR')) {
      const identity = buildNodeIdentity(box, settings, swapInfo.gen);
      box.identity = identity;
      box.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
      box.displayLabel = formatNodeName(identity, {
        showRefTf: settings.showOriginSourceTag,
        separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
      });
    }
    const shortChartTitle = box.displayLabel;

    const fractalChainText =
      fractalParents.length > 0
        ? [
            ...fractalParents.map((p) => `${p.tfTag}[${p.role}]`),
            shortChartTitle,
          ].join(' ⊃ ')
        : `${shortChartTitle} (بدون باکس مادر تایم بالاتر)`;

    // Build human-readable Persian Node Description
    const dirFa = isBull ? 'صعودی (تقاضا)' : 'نزولی (عرضه)';
    let descParts: string[] = [`گره ${box.tfTag} ${dirFa}`];

    if (anchorIp) {
      const ipNameFa = anchorIp.isHigh ? 'سقف مستقل' : 'کف مستقل';
      const priceStr = anchorIp.price.toFixed(digits);
      if (anchorIp.relation === 'LS_BEFORE_IP') {
        descParts.push(
          `نقش LS ماقبل ${ipNameFa} تایم ${anchorIp.tfLabel} (@ ${priceStr})`
        );
      } else {
        descParts.push(
          `نقش Origin برگشتی از ${ipNameFa} تایم ${anchorIp.tfLabel} (@ ${priceStr})`
        );
      }
    }
    if (box.isSwap) {
      descParts.push(
        `گره سواپ نسل ${Math.max(1, swapInfo.gen)} (حاصل شکست ${box.swapSourceRole})`
      );
    } else if (box.isBOFlag) {
      descParts.push('گره شکست خط منشأ ساختار (RS)');
    } else if (box.rsTags.includes('FTR')) {
      descParts.push('گره بیس/مکث دست‌نخورده (FTR Base)');
    } else if (!anchorIp && dpLinks.length === 0 && !box.reactedToMouthParentTfTag && !box.rtpLink && !box.createdFromEngulf) {
      descParts.push('فلگ اصلاحی میانی روند');
    }
    for (const link of dpLinks) {
      descParts.push(dpDescriptionFa(link.edge, link.parentTfTag));
    }
    for (const link of mouthLinks) {
      descParts.push(mouthDescriptionFa(link.edge, link.parentTfTag));
    }
    if (box.reactedToMouthParentTfTag) {
      descParts.push(`حاصل از واکنش به دهانهٔ گره ${box.reactedToMouthParentTfTag}`);
    }
    if (settings.enableRTP !== false && box.rtpLink) {
      descParts.push(`بازگشت به پیوت ${box.rtpLink.pivotTfTag} (RTP ${Math.round(box.rtpLink.retracePct)}%)`);
    }
    if (settings.enableEngulf !== false && box.createdFromEngulf) {
      const ev = box.createdFromEngulf;
      descParts.push(
        `${ev.isPureEngulf ? 'حاصل از انگالف خالص (Pure ENG)' : 'حاصل از انگالف (ENG)'} گره ${ev.engulfedTfTag}`
      );
    }
    if (settings.enableEngulf !== false && box.engulfedByEvent) {
      descParts.push('سفارش‌ها با انگالف (ENG) کاملاً مصرف شده‌اند');
    }
    if (box.scaleLevelsSummary) {
      const rxLabels = (box.innerReactionBoxIds ?? [])
        .map((id) => boxById.get(id)?.displayLabel || id)
        .join(' و ');
      descParts.push(
        rxLabels
          ? `اسکیل‌های درونی: ${box.scaleLevelsSummary} · گره واکنش: ${rxLabels}`
          : `اسکیل‌های درونی: ${box.scaleLevelsSummary}`
      );
    }

    if (box.reactedByIps && box.reactedByIps.length > 0) {
      const ipDesc = box.reactedByIps
        .map(
          (r) =>
            `${r.isHigh ? 'سقف مستقل' : 'کف مستقل'} ${r.tfTags.join('/')} (@ ${r.price.toFixed(digits)}، واکنش ${r.moveAfterPips} پیپ)`
        )
        .join(' و ');
      descParts.push(`🎯 گره منشأ و علت تشکیل ${ipDesc}`);
    }

    if (fractalParents.length > 0) {
      const outer = fractalParents[0];
      descParts.push(
        `واقع در دل گره ${outer.tfTag} [${outer.role}] (${
          outer.aligned ? 'هم‌جهت ✅' : 'خلاف جهت ⚠️'
        })`
      );
    }

    const buildNodeRolesAndRefs = (
      item: FlagBoxItem
    ): { roles: string[]; refTfs: string[]; direction: 'bull' | 'bear' | 'unknown' } => {
      const roles = new Set<string>();
      const refTfs = new Set<string>();
      if (item.isOInner) roles.add('Origin');
      if (item.isPreIP) roles.add('LS');
      if (item.isBOFlag) roles.add('RS');
      if (item.isSwap) roles.add('Swap');
      if (item.dpLinks && item.dpLinks.length > 0) {
        roles.add('DP');
        for (const l of item.dpLinks) refTfs.add(l.parentTfTag);
      }
      if (item.mouthLinks && item.mouthLinks.length > 0) {
        roles.add('Mouth');
        for (const l of item.mouthLinks) refTfs.add(l.parentTfTag);
      }
      if (item.reactedToMouthParentTfTag) {
        roles.add('MouthRx');
        refTfs.add(item.reactedToMouthParentTfTag);
      }
      if (item.rtpLink) {
        roles.add('RTP');
        if (item.rtpLink.pivotTfTag !== item.tfTag) refTfs.add(item.rtpLink.pivotTfTag);
      }
      if (item.createdFromEngulf) {
        roles.add('ENG');
        if (item.createdFromEngulf.engulfedTfTag !== item.tfTag) {
          refTfs.add(item.createdFromEngulf.engulfedTfTag);
        }
      }
      for (const rawTf of [item.originSourceTfTag, item.lsSourceTfTag]) {
        if (!rawTf) continue;
        for (const part of String(rawTf).split(/[+/,\s]+/)) {
          if (part) refTfs.add(part);
        }
      }
      if (roles.size === 0) roles.add('Flag');
      const dirBool = item.isSwap
        ? item.isSwapBull
        : item.isBOFlag
          ? item.isRSBull
          : item.isBullish;
      const direction: 'bull' | 'bear' | 'unknown' =
        dirBool === true ? 'bull' : dirBool === false ? 'bear' : 'unknown';
      return {
        roles: Array.from(roles).sort(),
        refTfs: Array.from(refTfs).sort(),
        direction,
      };
    };

    const resolveKnownAtMs = (item: FlagBoxItem): number | null => {
      const ts = item.isSwap
        ? item.swapBreakTimeMs || item.confirmationTimeMs
        : item.isBOFlag
          ? item.rsBreakTimeMs || item.confirmationTimeMs
          : item.confirmationTimeMs || item.formationTimeMs;
      return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : null;
    };

    const resolveParentEdge = (
      item: FlagBoxItem
    ): { parentId: string | null; edge: LineageEdgeKind; edgeKnownAtMs: number | null } => {
      if (item.isSwap && item.swapParentBoxId) {
        return {
          parentId: item.swapParentBoxId,
          edge: 'swap_parent',
          edgeKnownAtMs:
            typeof item.swapBreakTimeMs === 'number' && item.swapBreakTimeMs > 0
              ? item.swapBreakTimeMs
              : resolveKnownAtMs(item),
        };
      }
      if (item.isBOFlag && item.rsParentBoxId) {
        return {
          parentId: item.rsParentBoxId,
          edge: 'rs_break',
          edgeKnownAtMs:
            typeof item.rsBreakTimeMs === 'number' && item.rsBreakTimeMs > 0
              ? item.rsBreakTimeMs
              : resolveKnownAtMs(item),
        };
      }
      return { parentId: null, edge: 'unknown', edgeKnownAtMs: null };
    };

    const selfMeta = buildNodeRolesAndRefs(box);
    const selfKnownAt = resolveKnownAtMs(box);
    const selfEdge = resolveParentEdge(box);
    const selfRef: LineageNodeRefV1 = {
      nodeId: box.id,
      tfTag: box.tfTag,
      roles: selfMeta.roles,
      refTfs: selfMeta.refTfs,
      direction: selfMeta.direction,
      swapGeneration: box.isSwap ? Math.max(1, swapInfo.gen) : 0,
      edgeFromChild: 'self',
      knownAtMs: selfKnownAt,
      parentNodeId: selfEdge.parentId,
    };

    const lineageAncestors: LineageNodeRefV1[] = [];
    const visitedIds = new Set<string>([box.id]);
    let complete = true;
    let cycleDetected = false;
    let truncated = false;
    const maxLineageDepth = 8;
    let curr: FlagBoxItem = box;

    for (let depth = 0; depth < maxLineageDepth; depth += 1) {
      const { parentId, edge, edgeKnownAtMs } = resolveParentEdge(curr);
      if (!parentId) break;
      if (
        decisionTimeMs !== undefined &&
        (edgeKnownAtMs === null || edgeKnownAtMs > decisionTimeMs)
      ) {
        complete = false;
        break;
      }
      if (visitedIds.has(parentId)) {
        cycleDetected = true;
        complete = false;
        break;
      }
      const parentBox = boxById.get(parentId);
      if (!parentBox) {
        complete = false;
        break;
      }
      const parentKnownAt = resolveKnownAtMs(parentBox);
      if (
        decisionTimeMs !== undefined &&
        parentKnownAt !== null &&
        parentKnownAt > decisionTimeMs
      ) {
        complete = false;
        break;
      }
      visitedIds.add(parentId);
      const pMeta = buildNodeRolesAndRefs(parentBox);
      const pNext = resolveParentEdge(parentBox);
      const pSwapGen = parentBox.isSwap ? Math.max(1, resolveSwapLineage(parentBox).gen) : 0;
      lineageAncestors.push({
        nodeId: parentBox.id,
        tfTag: parentBox.tfTag,
        roles: pMeta.roles,
        refTfs: pMeta.refTfs,
        direction: pMeta.direction,
        swapGeneration: pSwapGen,
        edgeFromChild: edge,
        knownAtMs: parentKnownAt,
        edgeKnownAtMs,
        parentNodeId: pNext.parentId,
      });
      curr = parentBox;
      if (depth === maxLineageDepth - 1 && pNext.parentId) {
        truncated = true;
        complete = false;
      }
    }

    const evolutionLineage = evoSteps
      .filter((s) => decisionTimeMs === undefined || s.timestampMs <= decisionTimeMs)
      .map((s) => ({
        role: s.role,
        knownAtMs: Number.isFinite(s.timestampMs) && s.timestampMs > 0 ? s.timestampMs : null,
      }));

    const lineage: PatternLineageV1 = {
      version: 1,
      decisionTimeMs: decisionTimeMs ?? null,
      self: selfRef,
      ancestors: lineageAncestors,
      evolution: evolutionLineage,
      complete,
      cycleDetected,
      truncated,
    };

    box.passport = {
      boxTfTag: box.tfTag,
      primaryRole: box.conciseRoleTag,
      shortChartTitle,
      descriptionFa: descParts.join(' — '),
      anchorIp,
      reactedByIps: box.reactedByIps ? [...box.reactedByIps] : undefined,
      reactionCount: box.reactions?.length ?? (box.reactionCount ?? 0),
      reactions: box.reactions ? box.reactions.map((r) => ({ ...r })) : [],
      dpLinks: dpLinks.length > 0 ? dpLinks.map((l) => ({ ...l })) : undefined,
      mouthLinks: mouthLinks.length > 0 ? mouthLinks.map((l) => ({ ...l })) : undefined,
      evolutionChain: evoSteps,
      evolutionChainText,
      swapGeneration: box.isSwap ? Math.max(1, swapInfo.gen) : 0,
      parentBoxId,
      causalChainNodes: causalNodes,
      causalChainBoxIds,
      causalChainText,
      ...(swapChainBranches ? { swapChainBranches } : {}),
      fractalParents,
      fractalChainText,
      mtfAlignment,
      lineage,
    };
  }
}
