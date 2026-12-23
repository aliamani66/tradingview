import type { FlagBoxItem, FlagProComputedSnapshot } from '../types';
import { buildNodeIdentity, formatNodeName } from './nodeIdentity';

/** UI references are resolved locally, never serialized back into a passport or trade. */
export interface ExplanationNode {
  kind: 'box' | 'pivot';
  box: FlagBoxItem;
  tfTag: string;
  isBullish: boolean;
  role: string;
  generation: number;
  title: string;
  reason: string;
  timeMs: number;
  price?: number;
}

export interface ExplanationOverlay {
  nodes: ExplanationNode[];
  selectedIndex: number;
}

type LinkVisitor = (id: string | undefined, reason: string, knownAt?: number) => void;

function visitLinks(box: FlagBoxItem, visit: LinkVisitor, enableEngulf = true) {
  const p = box.passport;
  if (!p) return;
  if (box.isBOFlag && !box.isSwap) visit(box.rsParentBoxId || p.parentBoxId || undefined, 'منشأ شکست RS', box.rsBreakTimeMs);
  for (const link of p.dpLinks ?? []) {
    visit(link.parentBoxId, `والد DP · شکست ${link.edge === 'top' ? 'سقف' : 'کف'} توسط ${box.tfTag}`, link.breakTimeMs);
  }
  for (const link of p.mouthLinks ?? []) {
    visit(link.parentBoxId, `والد دهانه · شکست ${link.edge === 'top' ? 'سقف' : 'کف'}`, link.breakTimeMs);
  }
  visit(box.reactedToMouthBoxId, 'واکنش به دهانهٔ این گره');
  if (enableEngulf) {
    visit(box.createdFromEngulf?.engulfedBoxId, 'گره مصرف‌شده با انگالف', box.createdFromEngulf?.returnTimeMs);
    visit(box.engulfedByEvent?.createdBoxId, 'گره حاصل از انگالف', box.engulfedByEvent?.returnTimeMs);
  }
  if (box.scaleLevelsSummary) {
    for (const id of box.innerReactionBoxIds ?? []) visit(id, 'گره واکنش درونی');
  }
  const outer = p.fractalParents?.[0];
  if (outer) visit(outer.boxId, `گره مادر تایم بالاتر · ${outer.aligned ? 'هم‌جهت' : 'خلاف جهت'}`);
}

// The pipeline already retains Swap branches. Include only missing referenced background
// boxes here, separately from snapshot.boxes so stats, filters and the ledger are unaffected.
export function explanationBoxesForSnapshot(retained: FlagBoxItem[], all: FlagBoxItem[]) {
  const missing = new Set<string>();
  const collect: LinkVisitor = id => { if (id) missing.add(id); };
  for (const box of retained) visitLinks(box, collect);
  for (const box of retained) missing.delete(box.id);
  return missing.size ? all.filter(b => missing.delete(b.id)) : undefined;
}

const indexes = new WeakMap<FlagProComputedSnapshot, Map<string, FlagBoxItem>>();

export function resolveExplanationNodes(
  root: FlagBoxItem | null | undefined,
  snapshot?: FlagProComputedSnapshot | null
): ExplanationNode[] {
  if (!root?.passport) return [];
  const p = root.passport;
  const limit = snapshot?.maxTimeMs || Infinity;
  const settings = snapshot?.activeSettings;
  if (root.confirmationTimeMs > limit) return [];
  let index = snapshot && indexes.get(snapshot);
  if (snapshot && !index) {
    index = new Map(snapshot.boxes.map(b => [b.id, b]));
    for (const box of snapshot.explanationBoxes ?? []) index.set(box.id, box);
    indexes.set(snapshot, index);
  }
  const rows = new Map<string, ExplanationNode>();
  function add(key: string, row: ExplanationNode) {
    const prev = rows.get(key);
    if (!prev) rows.set(key, row);
    else if (!prev.reason.includes(row.reason)) prev.reason += ' · ' + row.reason;
  }
  function boxRow(box: FlagBoxItem, reason: string) {
    const generation = box.passport?.swapGeneration ?? box.identity?.swapGeneration ?? (box.isSwap ? 1 : 0);
    const identity = settings ? buildNodeIdentity(box, settings, generation) : box.identity;
    add(box.id, {
      kind: 'box', box, tfTag: box.tfTag, timeMs: box.t1Ms, reason,
      isBullish: identity?.isBullish ?? box.isBullish, generation,
      role: identity?.roles.join(' / ') || box.passport?.primaryRole || box.conciseRoleTag || 'Flag',
      title: box.passport?.shortChartTitle || box.displayLabel || (identity ? formatNodeName(identity) : box.boxName),
    });
  }
  boxRow(root, root.isSwap ? `حاصل شکست ${root.swapSourceRole || 'گره مادر'}` : 'گره اصلی');
  const link: LinkVisitor = (id, reason, knownAt) => {
    if (!id || id === root.id || (knownAt && knownAt > limit)) return;
    const box = index?.get(id);
    if (box && box.confirmationTimeMs <= limit) boxRow(box, reason);
  };
  if (root.isSwap && (root.swapBreakTimeMs ?? 0) <= limit) {
    // Both chain formats also contain descendants. Only the prefix caused this node.
    const ancestors = new Set<string>();
    for (const path of [p.causalChainBoxIds, ...(p.swapChainBranches ?? []).map(b => b.boxIds)]) {
      if (!path) continue;
      const end = path.indexOf(root.id);
      for (let i = end - 1; i >= 0; i--) ancestors.add(path[i]);
    }
    if (p.parentBoxId) ancestors.add(p.parentBoxId);
    for (const id of ancestors) {
      link(id, id === p.parentBoxId ? 'والد مستقیم سواپ' : 'از اجداد سواپ');
      const ancestor = index?.get(id);
      if (!ancestor || ancestor.confirmationTimeMs > limit) continue;
      for (const dp of ancestor.passport?.dpLinks ?? ancestor.dpLinks ?? []) {
        link(dp.parentBoxId, `والد DP گره ${ancestor.tfTag}`, dp.breakTimeMs);
      }
    }
  }
  visitLinks(root, link, settings?.enableEngulf);
  function pivot(tfTag: string, timeMs: number, price: number, isHigh: boolean, reason: string, role = 'IP') {
    if (!(timeMs > 0 && timeMs <= limit && Number.isFinite(price))) return;
    const title = role === 'RTP' ? 'پیوت بازگشت' : isHigh ? 'سقف مستقل' : 'کف مستقل';
    add(`pivot:${timeMs}:${price}:${isHigh}`, {
      kind: 'pivot', box: root!, tfTag, timeMs, price, reason, title, role,
      generation: 0, isBullish: !isHigh,
    });
  }
  const anchor = p.anchorIp;
  if (anchor) pivot(anchor.tfLabel, anchor.timestampMs, anchor.price, anchor.isHigh,
    anchor.relation === 'LS_BEFORE_IP' ? 'نقش LS پیش از این پیوت' : 'بازگشت Origin از این پیوت');
  for (const rx of p.reactedByIps ?? []) {
    pivot(rx.tfTags.join('/'), rx.timestampMs, rx.price, rx.isHigh, `واکنش ${rx.moveAfterPips} پیپ به گره اصلی`);
  }
  const rtp = root.rtpLink;
  if (settings?.enableRTP !== false && rtp && rtp.returnTimeMs <= limit) {
    pivot(rtp.pivotTfTag, rtp.anchorTimeMs, rtp.anchorPrice, !rtp.isBullish, `بازگشت ${Math.round(rtp.retracePct)}٪`, 'RTP');
  }
  return rows.size > 1 ? Array.from(rows.values()) : [];
}
