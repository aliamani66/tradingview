import {
  EdgeBreakLink,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
} from '../types';

export type NodeRoleKind =
  | 'LS'
  | 'Origin'
  | 'DP'
  | 'RS'
  | 'Swap'
  | 'Mouth'
  | 'MouthRx'
  | 'RTP'
  | 'ENG';

/** Structured identity of a node: the one source of its chart label, passport title and trade name. */
export interface NodeIdentity {
  tf: FlagProTimeframe;
  tfTag: string;
  roles: NodeRoleKind[]; // fixed order: LS, Origin, DP, RS, Swap, Mouth, MouthRx, RTP, ENG
  lsRefTfTag: string; // '' when none or same as tfTag
  originRefTfTag: string;
  dpRefTfTag: string;
  mouthParentTfTag: string;
  mouthRxParentTfTag?: string;
  rtpRefTfTag?: string;
  engRefTfTag?: string;
  engIsPure?: boolean;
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

/** True when a node's only structural role is LS (reference for RS, never traded or reaction-expected). */
export function isLsOnlyRoles(roles: readonly NodeRoleKind[]): boolean {
  return roles.length === 1 && roles[0] === 'LS';
}

/** True when a FlagBoxItem carries only the LS role with no other tradable structural role. */
export function isLsOnlyNonTradableBox(box: FlagBoxItem, settings: FlagProSettings): boolean {
  if (!(box.isPreIP && settings.enableLS)) return false;
  if (box.isOInner && settings.enableOInner) return false;
  if (settings.enableDP && box.dpLinks && box.dpLinks.length > 0) return false;
  if (box.isBOFlag && settings.enableRS) return false;
  if (box.isSwap && settings.enableSwap) return false;
  if (box.mouthLinks && box.mouthLinks.length > 0) return false;
  if (box.reactedToMouthParentTfTag) return false;
  if (settings.enableRTP !== false && box.rtpLink) return false;
  if (settings.enableEngulf !== false && box.createdFromEngulf) return false;
  return true;
}

export function buildNodeIdentity(
  box: FlagBoxItem,
  settings: FlagProSettings,
  swapGeneration = 0
): NodeIdentity {
  const hasDp = settings.enableDP && !!box.dpLinks && box.dpLinks.length > 0;
  const hasMouth = !!box.mouthLinks && box.mouthLinks.length > 0;
  const hasMouthRx = Boolean(box.reactedToMouthParentTfTag);
  const hasRtp = settings.enableRTP !== false && Boolean(box.rtpLink);
  const hasEng = settings.enableEngulf !== false && Boolean(box.createdFromEngulf);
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
  if (hasMouthRx) roles.push('MouthRx');
  if (hasRtp) roles.push('RTP');
  if (hasEng) roles.push('ENG');

  return {
    tf: box.tf,
    tfTag: box.tfTag,
    roles,
    lsRefTfTag: isLS ? refTag(box.lsSourceTfTag, box.tfTag) : '',
    originRefTfTag: isOrigin ? refTag(box.originSourceTfTag, box.tfTag) : '',
    dpRefTfTag: hasDp ? highestParentTag(box.dpLinks, box.tfTag) : '',
    mouthParentTfTag: hasMouth ? highestParentTag(box.mouthLinks, box.tfTag) : '',
    mouthRxParentTfTag: hasMouthRx ? refTag(box.reactedToMouthParentTfTag!, box.tfTag) : '',
    rtpRefTfTag: hasRtp ? refTag(box.rtpLink!.pivotTfTag, box.tfTag) : '',
    engRefTfTag: hasEng ? refTag(box.createdFromEngulf!.engulfedTfTag, box.tfTag) : '',
    engIsPure: hasEng ? box.createdFromEngulf!.isPureEngulf : false,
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
    case 'MouthRx':
      return id.mouthRxParentTfTag ? `MouthRx(${cleanRefTag(id.mouthRxParentTfTag)})` : 'MouthRx';
    case 'RTP':
      return id.rtpRefTfTag ? `RTP(${cleanRefTag(id.rtpRefTfTag)})` : 'RTP';
    case 'ENG': {
      const prefix = id.engIsPure ? 'PureENG' : 'ENG';
      return id.engRefTfTag ? `${prefix}(${cleanRefTag(id.engRefTfTag)})` : prefix;
    }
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

const TF_TAG_RANK: Record<string, number> = {
  W1: 0,
  D1: 1,
  H4: 2,
  H1: 3,
  M15: 4,
  M5: 5,
  M1: 6,
};

const TF_TOKEN_RE = /\b(W1|D1|H4|H1|M15|M5|M1)\b/g;
const LEADING_TF_RE = /^(W1|D1|H4|H1|M15|M5|M1)\s+/;
const PAREN_TF_RE = /\((?:W1|D1|H4|H1|M15|M5|M1)(?:[,+/](?:W1|D1|H4|H1|M15|M5|M1))*\)/g;

function formatRoleTokenWithoutRef(id: NodeIdentity, role: NodeRoleKind): string {
  switch (role) {
    case 'LS':
      return 'LS';
    case 'Origin':
      return 'Origin';
    case 'DP':
      return 'DP';
    case 'RS':
      return 'RS';
    case 'Mouth':
      return 'Mouth';
    case 'MouthRx':
      return 'MouthRx';
    case 'RTP':
      return 'RTP';
    case 'ENG':
      return id.engIsPure ? 'PureENG' : 'ENG';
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

/**
 * Pure genus key: direction + structural roles (including Swap generation & source),
 * completely stripping own TF and all reference TFs inside parentheses.
 * Example: `M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)` -> `▲ Origin/Swap2[Origin]/Mouth`.
 */
export function formatPureGenusKey(id: NodeIdentity): string {
  const dir = id.isBullish ? '▲' : '▼';
  if (id.roles.length === 0) return `${dir} Flag`;
  let joined = formatRoleTokenWithoutRef(id, id.roles[0]);
  for (let i = 1; i < id.roles.length; i++) {
    joined += '/' + formatRoleTokenWithoutRef(id, id.roles[i]);
  }
  return `${dir} ${joined}`;
}

/**
 * Fallback pure-genus formatter for legacy stored records that only carry string `nodeTypeKey`.
 */
export function formatPureGenusFromExactKey(exactKey: string): string {
  return exactKey.trim().replace(LEADING_TF_RE, '').replace(PAREN_TF_RE, '').trim();
}

function collectTfTagsFromRef(ref: string | undefined, into: Set<string>): void {
  if (!ref) return;
  const parts = ref.split(/[,+/]/);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (p in TF_TAG_RANK) into.add(p);
  }
}

function mapRefToScales(ref: string | undefined, scaleMap: Map<string, string>): string {
  if (!ref) return '';
  return cleanRefTag(ref)
    .split(',')
    .map((p) => {
      const trimmed = p.trim();
      return scaleMap.get(trimmed) ?? trimmed;
    })
    .join(',');
}

/**
 * Fractal scale-genus key: replaces every absolute timeframe tag present in `id` with relative
 * `Scale1` (largest TF present), `Scale2` (2nd largest), `Scale3` (3rd largest), ...
 * Example: `M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)` -> `Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)`.
 */
export function formatScaleGenusKey(id: NodeIdentity): string {
  const present = new Set<string>();
  if (id.tfTag in TF_TAG_RANK) present.add(id.tfTag);
  collectTfTagsFromRef(id.lsRefTfTag, present);
  collectTfTagsFromRef(id.originRefTfTag, present);
  collectTfTagsFromRef(id.dpRefTfTag, present);
  collectTfTagsFromRef(id.mouthParentTfTag, present);
  collectTfTagsFromRef(id.mouthRxParentTfTag, present);
  collectTfTagsFromRef(id.rtpRefTfTag, present);
  collectTfTagsFromRef(id.engRefTfTag, present);

  const sorted = Array.from(present).sort((a, b) => TF_TAG_RANK[a] - TF_TAG_RANK[b]);
  const scaleMap = new Map<string, string>();
  for (let i = 0; i < sorted.length; i++) {
    scaleMap.set(sorted[i], `Scale${i + 1}`);
  }

  const scaledId: NodeIdentity = {
    ...id,
    tfTag: scaleMap.get(id.tfTag) ?? id.tfTag,
    lsRefTfTag: mapRefToScales(id.lsRefTfTag, scaleMap),
    originRefTfTag: mapRefToScales(id.originRefTfTag, scaleMap),
    dpRefTfTag: mapRefToScales(id.dpRefTfTag, scaleMap),
    mouthParentTfTag: mapRefToScales(id.mouthParentTfTag, scaleMap),
    mouthRxParentTfTag: mapRefToScales(id.mouthRxParentTfTag, scaleMap),
    rtpRefTfTag: mapRefToScales(id.rtpRefTfTag, scaleMap),
    engRefTfTag: mapRefToScales(id.engRefTfTag, scaleMap),
  };
  return formatNodeName(scaledId, { showRefTf: true });
}

/**
 * Fallback fractal scale-genus formatter for legacy stored records that only carry string `nodeTypeKey`.
 */
export function formatScaleGenusFromExactKey(exactKey: string): string {
  const present = new Set<string>();
  const matches = exactKey.match(TF_TOKEN_RE);
  if (!matches || matches.length === 0) return exactKey.trim();
  for (let i = 0; i < matches.length; i++) {
    present.add(matches[i]);
  }
  const sorted = Array.from(present).sort((a, b) => TF_TAG_RANK[a] - TF_TAG_RANK[b]);
  const scaleMap = new Map<string, string>();
  for (let i = 0; i < sorted.length; i++) {
    scaleMap.set(sorted[i], `Scale${i + 1}`);
  }
  return exactKey.trim().replace(TF_TOKEN_RE, (tok) => scaleMap.get(tok) ?? tok);
}

export interface NodeIdentityTemplate {
  identity: NodeIdentity;
  nodeTypeKey: string;
  displayLabel: string;
  lsRef: string;
  originRef: string;
  dpRef: string;
  mouthRef: string;
  mouthRxRef: string;
  rtpRef: string;
  engRef: string;
  engPure: boolean;
  swapSrc: NodeIdentity['swapSourceRole'];
  gen: number;
  fmtFlags: number;
}

const ID_TF_IDX: Record<FlagProTimeframe, number> = {
  '1W': 0, '1D': 1, '4h': 2, '1h': 3, '15m': 4, '5m': 5, '1m': 6,
};

// Flat table indexed by (tfIdx << 10) | (roleMask << 1) | (isBull ? 1 : 0).
// Zero string concatenation, zero Map hashing; each bucket holds only the few
// distinct ref-tag / swap-gen variants seen for that (tf, roleMask, isBull).
export interface IdentityTemplateCache {
  buckets: Array<NodeIdentityTemplate[] | undefined>;
  clear(): void;
}

export function createIdentityTemplateCache(): IdentityTemplateCache {
  const buckets = new Array<NodeIdentityTemplate[] | undefined>(7 << 10);
  return {
    buckets,
    clear() {
      buckets.fill(undefined);
    },
  };
}

/**
 * Cached identity + formatted names for immutable read-only templates.
 * Exact match to `buildNodeIdentity` + `formatNodeName` without repeated array/string allocation.
 */
export function resolveCachedNodeIdentity(
  box: FlagBoxItem,
  settings: FlagProSettings,
  swapGeneration: number,
  cache: IdentityTemplateCache
): NodeIdentityTemplate {
  const hasDp = settings.enableDP && !!box.dpLinks && box.dpLinks.length > 0;
  const hasMouth = !!box.mouthLinks && box.mouthLinks.length > 0;
  const hasMouthRx = Boolean(box.reactedToMouthParentTfTag);
  const hasRtp = settings.enableRTP !== false && Boolean(box.rtpLink);
  const hasEng = settings.enableEngulf !== false && Boolean(box.createdFromEngulf);
  const isLS = box.isPreIP && settings.enableLS;
  const isOrigin = box.isOInner && settings.enableOInner;
  const isRS = box.isBOFlag && settings.enableRS;
  const isSwap = box.isSwap && settings.enableSwap;
  const isBull = resolveTradeDirection(box, settings);
  const roleMask =
    (isLS ? 1 : 0) |
    (isOrigin ? 2 : 0) |
    (hasDp ? 4 : 0) |
    (isRS ? 8 : 0) |
    (isSwap ? 16 : 0) |
    (hasMouth ? 32 : 0) |
    (hasMouthRx ? 64 : 0) |
    (hasRtp ? 128 : 0) |
    (hasEng ? 256 : 0);
  const showRef = settings.showOriginSourceTag;
  const isFullChain = settings.labelFormat === 'full_chain';
  const fmtFlags = (showRef ? 1 : 0) | (isFullChain ? 2 : 0);

  const slot = (ID_TF_IDX[box.tf] << 10) | (roleMask << 1) | (isBull ? 1 : 0);
  let bucket = cache.buckets[slot];

  let lsRef = '';
  let originRef = '';
  let dpRef = '';
  let mouthRef = '';
  let mouthRxRef = '';
  let rtpRef = '';
  let engRef = '';
  let engPure = false;
  let swapSrc: NodeIdentity['swapSourceRole'] = '';
  let gen = 0;

  if (roleMask === 0) {
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const tpl = bucket[i];
        if (tpl.fmtFlags === fmtFlags && tpl.identity.tfTag === box.tfTag) return tpl;
      }
    }
  } else {
    if (isLS) lsRef = refTag(box.lsSourceTfTag, box.tfTag);
    if (isOrigin) originRef = refTag(box.originSourceTfTag, box.tfTag);
    if (hasDp) dpRef = highestParentTag(box.dpLinks, box.tfTag);
    if (hasMouth) mouthRef = highestParentTag(box.mouthLinks, box.tfTag);
    if (hasMouthRx) mouthRxRef = refTag(box.reactedToMouthParentTfTag!, box.tfTag);
    if (hasRtp) rtpRef = refTag(box.rtpLink!.pivotTfTag, box.tfTag);
    if (hasEng) {
      engRef = refTag(box.createdFromEngulf!.engulfedTfTag, box.tfTag);
      engPure = box.createdFromEngulf!.isPureEngulf;
    }
    if (isSwap) {
      swapSrc = normalizeSwapSource(box.swapSourceRole);
      gen = swapGeneration;
    }
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const tpl = bucket[i];
        if (
          tpl.fmtFlags === fmtFlags &&
          tpl.gen === gen &&
          tpl.swapSrc === swapSrc &&
          tpl.originRef === originRef &&
          tpl.lsRef === lsRef &&
          tpl.dpRef === dpRef &&
          tpl.mouthRef === mouthRef &&
          tpl.mouthRxRef === mouthRxRef &&
          tpl.rtpRef === rtpRef &&
          tpl.engRef === engRef &&
          tpl.engPure === engPure &&
          tpl.identity.tfTag === box.tfTag
        ) {
          return tpl;
        }
      }
    }
  }

  const roles: NodeRoleKind[] = [];
  if (isLS) roles.push('LS');
  if (isOrigin) roles.push('Origin');
  if (hasDp) roles.push('DP');
  if (isRS) roles.push('RS');
  if (isSwap) roles.push('Swap');
  if (hasMouth) roles.push('Mouth');
  if (hasMouthRx) roles.push('MouthRx');
  if (hasRtp) roles.push('RTP');
  if (hasEng) roles.push('ENG');
  const identity: NodeIdentity = {
    tf: box.tf,
    tfTag: box.tfTag,
    roles,
    lsRefTfTag: lsRef,
    originRefTfTag: originRef,
    dpRefTfTag: dpRef,
    mouthParentTfTag: mouthRef,
    mouthRxParentTfTag: mouthRxRef,
    rtpRefTfTag: rtpRef,
    engRefTfTag: engRef,
    engIsPure: engPure,
    swapSourceRole: swapSrc,
    swapGeneration: gen,
    isBullish: isBull,
  };
  const nodeTypeKey = formatNodeName(identity, { showRefTf: true });
  const displayLabel =
    showRef && !isFullChain
      ? nodeTypeKey
      : formatNodeName(identity, {
          showRefTf: showRef,
          separator: isFullChain ? ' > ' : '/',
        });
  const tpl: NodeIdentityTemplate = {
    identity,
    nodeTypeKey,
    displayLabel,
    lsRef,
    originRef,
    dpRef,
    mouthRef,
    mouthRxRef,
    rtpRef,
    engRef,
    engPure,
    swapSrc,
    gen,
    fmtFlags,
  };
  if (!bucket) {
    bucket = [tpl];
    cache.buckets[slot] = bucket;
  } else {
    bucket.push(tpl);
  }
  return tpl;
}
