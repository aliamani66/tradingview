import {
  BoxNodePassport,
  EvolutionChainStep,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FractalParentNode,
  MtfAlignmentStatus,
} from '../types';
import { buildNodeIdentity, formatNodeName, resolveTradeDirection } from './nodeIdentity';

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

function resolveSwapAncestors(
  box: FlagBoxItem,
  boxById: Map<string, FlagBoxItem>
): FlagBoxItem[] {
  const visited = new Set<string>([box.id]);
  const ancestors: FlagBoxItem[] = [];
  let curParentId = box.swapParentBoxId;

  while (curParentId && !visited.has(curParentId) && ancestors.length < 8) {
    visited.add(curParentId);
    const parent = boxById.get(curParentId);
    if (!parent) break;
    ancestors.unshift(parent);
    curParentId = parent.swapParentBoxId;
  }
  return ancestors;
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
}): void {
  const { activeBoxes, allComputedBoxes, settings } = params;
  if (activeBoxes.length === 0) return;

  const boxById = new Map<string, FlagBoxItem>();
  for (const b of allComputedBoxes) boxById.set(b.id, b);
  for (const b of activeBoxes) boxById.set(b.id, b);

  for (const box of activeBoxes) {
    if (box.rsTags.includes('FTR')) continue;
    const ancestors = box.swapParentBoxId ? resolveSwapAncestors(box, boxById) : [];
    const rootBonus = ancestors.length > 0 && ancestors[0].isSwap ? 1 : 0;
    const gen = ancestors.length + rootBonus;
    const identity = buildNodeIdentity(box, settings, gen);
    box.identity = identity;
    box.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
    box.displayLabel = formatNodeName(identity, {
      showRefTf: settings.showOriginSourceTag,
      separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
    });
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
}): void {
  const { activeBoxes, allComputedBoxes, settings, digits } = params;
  if (activeBoxes.length === 0) return;

  const boxById = new Map<string, FlagBoxItem>();
  for (const b of allComputedBoxes) {
    boxById.set(b.id, b);
  }
  for (const b of activeBoxes) {
    boxById.set(b.id, b);
  }

  // Helper to resolve Swap Generation recursively (`Swap1[...]`, `Swap2[...]`, `Swap3[...]`...)
  const resolveSwapLineage = (
    box: FlagBoxItem
  ): { gen: number; chainNodes: string[] } => {
    const ancestors = resolveSwapAncestors(box, boxById);
    if (ancestors.length === 0) {
      return { gen: 0, chainNodes: [] };
    }

    const rootBonus = ancestors[0].isSwap ? 1 : 0;
    const formatAtGen = (item: FlagBoxItem, g: number) =>
      formatNodeName(buildNodeIdentity(item, settings, g), { showRefTf: true });

    const nodes = ancestors.map((a, idx) =>
      formatAtGen(a, a.isSwap ? Math.max(1, idx + rootBonus) : 0)
    );
    const myGen = ancestors.length + rootBonus;
    nodes.push(formatAtGen(box, myGen));
    return { gen: myGen, chainNodes: nodes };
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

    // =========================================================================
    // 4. FRACTAL MULTI-TIMEFRAME NESTING CHAIN (`H4[...] ⊃ M5 ...`)
    // =========================================================================
    const fractalParents: FractalParentNode[] = [];
    const seenParentTfs = new Set<string>();

    // Inspect strictly higher-timeframe boxes that were alive at `box.t1Ms` and overlap vertically
    const sortedHtfCandidates = allComputedBoxes
      .filter((cand) => FLAGPRO_TF_SECONDS[cand.tf] > boxSec)
      .sort(
        (a, b) => FLAGPRO_TF_SECONDS[b.tf] - FLAGPRO_TF_SECONDS[a.tf]
      );

    for (const htfBox of sortedHtfCandidates) {
      if (seenParentTfs.has(htfBox.tf)) continue;
      // Must already exist before/around child formation and not be mitigated prior to child formation
      if (htfBox.t1Ms > box.t1Ms + FLAGPRO_TF_SECONDS[htfBox.tf] * 1000) continue;
      if (htfBox.isMitigated && htfBox.t2Ms < box.t1Ms) continue;

      const overlapTop = Math.min(htfBox.top, box.top);
      const overlapBot = Math.max(htfBox.bottom, box.bottom);
      if (overlapTop <= overlapBot) continue;

      const htfBull = resolveTradeDirection(htfBox, settings);
      const htfName = formatNodeName(
        buildNodeIdentity(htfBox, settings, htfBox.identity?.swapGeneration ?? 0),
        { showRefTf: true }
      );
      const htfRole = htfName.startsWith(`${htfBox.tfTag} `)
        ? htfName.slice(htfBox.tfTag.length + 1)
        : htfName;

      seenParentTfs.add(htfBox.tf);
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
    } else if (!anchorIp && dpLinks.length === 0) {
      descParts.push('فلگ اصلاحی میانی روند');
    }
    for (const link of dpLinks) {
      descParts.push(dpDescriptionFa(link.edge, link.parentTfTag));
    }
    for (const link of mouthLinks) {
      descParts.push(mouthDescriptionFa(link.edge, link.parentTfTag));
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
      causalChainText,
      fractalParents,
      fractalChainText,
      mtfAlignment,
    };
  }
}
