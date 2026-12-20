import {
  EdgeBreakLink,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
} from '../types';

export type NodeRoleKind = 'LS' | 'Origin' | 'DP' | 'RS' | 'Swap' | 'Mouth';

/** Structured identity of a node: the one source of its chart label, passport title and trade name. */
export interface NodeIdentity {
  tf: FlagProTimeframe;
  tfTag: string;
  roles: NodeRoleKind[]; // fixed order: LS, Origin, DP, RS, Swap, Mouth
  lsRefTfTag: string; // '' when none or same as tfTag
  originRefTfTag: string;
  dpRefTfTag: string;
  mouthParentTfTag: string;
  swapSourceRole: '' | 'LS' | 'Origin' | 'RS' | 'Swap' | 'DP' | 'Mouth' | 'Flag';
  swapGeneration: number; // 0 when unknown
  isBullish: boolean; // traded direction
}

/** Parent tag of the link whose parent has the highest timeframe ('' when there is none). */
function highestParentTag(links: EdgeBreakLink[] | undefined, ownTfTag: string): string {
  if (!links || links.length === 0) return '';
  let best = links[0];
  for (const l of links) {
    if (FLAGPRO_TF_SECONDS[l.parentTf] > FLAGPRO_TF_SECONDS[best.parentTf]) best = l;
  }
  return best.parentTfTag === ownTfTag ? '' : best.parentTfTag;
}

function refTag(tag: string, ownTfTag: string): string {
  return tag && tag !== ownTfTag ? tag : '';
}

function normalizeSwapSource(role: string): NodeIdentity['swapSourceRole'] {
  if (role === 'Origin' || role === 'OInner') return 'Origin';
  if (role === 'LS' || role === 'RS' || role === 'Swap' || role === 'DP' || role === 'Mouth') {
    return role;
  }
  return role === 'Flag' ? 'Flag' : '';
}

/**
 * Direction a node is traded in. Priority: Origin > DP > Swap > RS > LS > own direction;
 * a role counts only while its `enable*` setting is on.
 */
export function resolveTradeDirection(box: FlagBoxItem, settings: FlagProSettings): boolean {
  if (box.isOInner && settings.enableOInner) return box.isOInnerBull;
  if (settings.enableDP && box.dpLinks && box.dpLinks.length > 0) {
    return box.dpLinks[0].breakDir === 'up';
  }
  if (box.isSwap && settings.enableSwap) return box.isSwapBull;
  if (box.isBOFlag && settings.enableRS) return box.isRSBull;
  if (box.isPreIP && settings.enableLS) return box.isLSBull;
  return box.isBullish;
}

export function buildNodeIdentity(
  box: FlagBoxItem,
  settings: FlagProSettings,
  swapGeneration = 0
): NodeIdentity {
  const hasDp = settings.enableDP && !!box.dpLinks && box.dpLinks.length > 0;
  const hasMouth = !!box.mouthLinks && box.mouthLinks.length > 0;
  const isLS = box.isPreIP && settings.enableLS;
  const isOrigin = box.isOInner && settings.enableOInner;
  const isRS = box.isBOFlag && settings.enableRS;
  const isSwap = box.isSwap && settings.enableSwap;

  const roles: NodeRoleKind[] = [];
  if (isLS) roles.push('LS');
  if (isOrigin) roles.push('Origin');
  if (hasDp) roles.push('DP');
  if (isRS) roles.push('RS');
  if (isSwap) roles.push('Swap');
  if (hasMouth) roles.push('Mouth');

  return {
    tf: box.tf,
    tfTag: box.tfTag,
    roles,
    lsRefTfTag: isLS ? refTag(box.lsSourceTfTag, box.tfTag) : '',
    originRefTfTag: isOrigin ? refTag(box.originSourceTfTag, box.tfTag) : '',
    dpRefTfTag: hasDp ? highestParentTag(box.dpLinks, box.tfTag) : '',
    mouthParentTfTag: hasMouth ? highestParentTag(box.mouthLinks, box.tfTag) : '',
    swapSourceRole: isSwap ? normalizeSwapSource(box.swapSourceRole) : '',
    swapGeneration: isSwap ? swapGeneration : 0,
    isBullish: resolveTradeDirection(box, settings),
  };
}

function cleanRefTag(ref: string): string {
  return ref.includes('+') || ref.includes('/') ? ref.replace(/[+/]/g, ',') : ref;
}

function formatRoleToken(id: NodeIdentity, role: NodeRoleKind, showRef: boolean): string {
  switch (role) {
    case 'LS':
      return showRef && id.lsRefTfTag ? `LS(${cleanRefTag(id.lsRefTfTag)})` : 'LS';
    case 'Origin':
      return showRef && id.originRefTfTag ? `Origin(${cleanRefTag(id.originRefTfTag)})` : 'Origin';
    case 'DP':
      return showRef && id.dpRefTfTag ? `DP(${cleanRefTag(id.dpRefTfTag)})` : 'DP';
    case 'RS':
      return 'RS';
    case 'Mouth':
      return id.mouthParentTfTag ? `Mouth(${cleanRefTag(id.mouthParentTfTag)})` : 'Mouth';
    case 'Swap': {
      const genNum = Math.max(1, id.swapGeneration);
      const src = id.swapSourceRole;
      const brokenLabel =
        src === 'Swap'
          ? genNum >= 2
            ? `Swap${genNum - 1}`
            : 'Flag'
          : src || 'Flag';
      return `Swap${genNum}[${brokenLabel}]`;
    }
  }
}

export function formatNodeName(
  id: NodeIdentity,
  opts: { showRefTf?: boolean; separator?: '/' | '+' | ' > ' } = {}
): string {
  const dir = id.isBullish ? '▲' : '▼';
  const roleCount = id.roles.length;
  if (roleCount === 0) {
    return `${id.tfTag} ${dir} Flag`;
  }
  const showRef = opts.showRefTf !== false;
  if (roleCount === 1) {
    return `${id.tfTag} ${dir} ${formatRoleToken(id, id.roles[0], showRef)}`;
  }
  const sep = opts.separator ?? '/';
  let joined = formatRoleToken(id, id.roles[0], showRef);
  for (let i = 1; i < roleCount; i++) {
    joined += sep + formatRoleToken(id, id.roles[i], showRef);
  }
  return `${id.tfTag} ${dir} ${joined}`;
}
