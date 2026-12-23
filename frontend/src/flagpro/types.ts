import { Candle } from '../types/chart';
import type { NodeIdentity } from './engine/nodeIdentity';
import type { PatternRuleV1 } from './engine/patternRule';
import type { NodeGroupingMode } from './dashboard/nodeTypeTable';

export type ExitStrategyModel =
  | 'scale_out_be'
  | 'scale_25_tp1_75_tp2'
  | 'scale_50_tp1_50_tp2'
  | 'scale_25_tp1_75_tp3'
  | 'scale_50_tp1_50_tp3'
  | 'scale_25_tp1_75_tp5'
  | 'scale_50_tp1_50_tp5'
  | 'scale_25_tp1_75_tp6'
  | 'scale_50_tp1_50_tp6'
  | 'be_tp1_full_tp2'
  | 'be_tp1_full_tp5'
  | 'be_tp1_full_tp6'
  | 'fixed_1r'
  | 'fixed_2r'
  | 'fixed_3r'
  | 'fixed_4r'
  | 'fixed_6r'
  | 'fixed_10r';

export interface SubChainParentConstraint {
  tfTag: string; // e.g. 'H1', 'M15', 'M5', 'H4'
  aligned?: boolean; // true = aligned with entry node, false = counter
  roleContains?: string; // e.g. 'Origin', 'LS', 'RS', 'DP', 'Swap'
}

export type CoreNodeRole = 'Origin' | 'DP' | 'Swap' | 'RS' | 'LS' | 'Mouth' | 'Flag';

export interface SubChainMotifSpec {
  id: string;
  labelFa: string;
  selfCoreRole?: CoreNodeRole;
  ancestorRoleContains?: 'Origin' | 'LS' | 'DP' | 'Swap' | 'RS' | 'Mouth';
  parentConstraints?: SubChainParentConstraint[];
  anchorIpTfTag?: string;
  exactSwapGen?: number;
  swapSourceRole?: string;
  mouthParentTfTag?: string;
  dpParentTfTag?: string;
}

export interface ZoneFilterRule {
  /** Simulation only. All rules in a frozen basket carry the same policy. */
  patternRisk?: import('./engine/patternRisk').PatternRiskPolicy;
  id: string;
  label?: string;
  allowedTfs: string[]; // tfTag values, e.g. 'M5'
  allowedHours: number[]; // 0..23, UTC hour of entry
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[]; // empty = every zone matching TF/hour/side
  grouping: NodeGroupingMode;
  slMode?: StopLossMode;
  exitModel?: ExitStrategyModel;
  profileKeys?: string[];
  /** حداقل فضای باز تا اولین باکس مخالف روبرو بر حسب R (مثلاً 2 یعنی اگر دیوار مخالف زیر 2R بود وارد نشو) */
  minRoomToWallR?: number;
  /** الزام هم‌جهت بودن با موج زندهٔ H1/M15 ('aligned_only') یا حذف خلاف جهت ('no_counter') */
  trendFilter?: 'any' | 'aligned_only' | 'no_counter';
  /** الزام پرتاب شدن موج از یک باکس هم‌جهت تایم بالاتر (M15/H1/H4/D1) */
  requireLaunchedFromHtf?: boolean;
  /** ممنوعیت ورود وقتی قیمت با کندل اسپایک شدید روی گره کوبیده شده ('sharp_spike') */
  forbidSharpSpike?: boolean;
  /** قید زیرزنجیرهٔ علّی/تودرتوی موردنیاز این قانون سبد */
  requiredMotif?: SubChainMotifSpec;
  /** قید ساختاری نسخه‌دار کشف‌شده در Pattern Lab (PL-40). */
  patternRule?: PatternRuleV1;
}

export interface ZoneFilterFields {
  allowedTfs: string[]; // tfTag values, e.g. 'M5'
  allowedHours: number[]; // 0..23, UTC hour of entry
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[]; // empty = every zone matching TF/hour/side
  grouping: NodeGroupingMode;
  /** Optional independent rules (OR'd); each keeps its own hours, TFs, side, and zones without cross-leaking. */
  rules?: ZoneFilterRule[];
  /** حداقل فضای باز تا اولین باکس مخالف روبرو بر حسب R */
  minRoomToWallR?: number;
  /** الزام هم‌جهت بودن با موج زندهٔ H1/M15 ('aligned_only') یا حذف خلاف جهت ('no_counter') */
  trendFilter?: 'any' | 'aligned_only' | 'no_counter';
  /** الزام پرتاب شدن موج از یک باکس هم‌جهت تایم بالاتر (M15/H1/H4/D1) */
  requireLaunchedFromHtf?: boolean;
  /** ممنوعیت ورود وقتی قیمت با کندل اسپایک شدید روی گره کوبیده شده */
  forbidSharpSpike?: boolean;
  /** قید زیرزنجیرهٔ علّی/تودرتوی اختیاری */
  requiredMotif?: SubChainMotifSpec;
  /** قید ساختاری نسخه‌دار کشف‌شده در Pattern Lab (PL-40). */
  patternRule?: PatternRuleV1;
}

export interface ZoneLockSettings extends ZoneFilterFields {
  exitModel: ExitStrategyModel; // stored and shown only
  appliedAtMs: number;
  sourceLabel?: string;
}

export type FlagProTimeframe = '1W' | '1D' | '4h' | '1h' | '15m' | '5m' | '1m';

/**
 * Strict Top-Down hierarchy: Higher Timeframes are ALWAYS evaluated first
 * so their confirmed Flag Box edges can lock Independent Pivots for lower timeframes.
 */
export const TF_TOP_DOWN_ORDER: FlagProTimeframe[] = [
  '1W',
  '1D',
  '4h',
  '1h',
  '15m',
  '5m',
  '1m',
];

export const FLAGPRO_TF_SECONDS: Record<FlagProTimeframe, number> = {
  '1W': 604800,
  '1D': 86400,
  '4h': 14400,
  '1h': 3600,
  '15m': 900,
  '5m': 300,
  '1m': 60,
};

export const FLAGPRO_TF_LABELS: Record<FlagProTimeframe, string> = {
  '1W': 'W1',
  '1D': 'D1',
  '4h': 'H4',
  '1h': 'H1',
  '15m': 'M15',
  '5m': 'M5',
  '1m': 'M1',
};

export type ZigZagCalcMode = 'tv_standard' | 'flagpro_swing';
export type StructureTag = 'HH' | 'HL' | 'LH' | 'LL' | 'H' | 'L';
export type FlagLineStyle =
  | 'solid'
  | 'long_dash'
  | 'dashed'
  | 'dash_dot'
  | 'dash_dot_dot'
  | 'dotted';

export const FLAG_LINE_STYLES_ORDER: FlagLineStyle[] = [
  'solid',
  'long_dash',
  'dashed',
  'dash_dot',
  'dash_dot_dot',
  'dotted',
];

export type BoxDisplayFilter = 'all' | 'setups_only' | 'traded_only' | 'none';
export type EntryExecutionTimeframe = '1m' | '5m';
export type BoxExtensionMode = 'until_mitigated' | 'confirm_only' | 'live_infinite';
export type LabelFormatMode = 'concise' | 'full_chain';
export type IndepMarkerStyle = 'triangle' | 'stemmed' | 'chevron' | 'badge';
export type IndepMarkerColorMode = 'side' | 'tf';
export type StopLossMode = 'fixed_pips' | 'atr_buffer' | 'pure_atr' | 'box_percent';
export type BoxSelectionReason =
  | 'recent'
  | 'proximity_radar'
  | 'reacted_node'
  | 'ip_reaction_source'
  | 'mouth'
  | 'both'
  | 'classic';

export const STOP_LOSS_MODES_ORDER: StopLossMode[] = [
  'fixed_pips',
  'atr_buffer',
  'pure_atr',
  'box_percent',
];

/**
 * Per-timeframe granular visibility checkboxes for named box categories.
 * Allows e.g. showing ONLY `origin` on 15m while showing ALL categories on 5m,
 * or showing `origin` of 5m and 1m for 1h Independent Pivots.
 */
export interface BoxRoleVisibility {
  origin: boolean; // Origin (OInner): first box after an Independent Pivot
  ls: boolean;     // LS (Pre-IP): last box before an Independent Pivot
  rs: boolean;     // RS: breakout / confluence box
  swap: boolean;   // Swap: S-Flag / S-LS / S-Origin / S-RS
  dp: boolean;     // DP: last node before the first break of a higher-timeframe node edge
  flag: boolean;   // Plain corrective Flag (without Origin/LS/RS/Swap/DP tags)
}

/**
 * Specifies which Independent Pivots generate `Origin` (and `LS`) boxes on this timeframe:
 * - `'auto_htf'`: uses checked `useAsIndepPivot` higher timeframes (falls back to same-TF if none checked above)
 * - `'self'`: uses only same-timeframe unboxed pivots
 * - Explicit `FlagProTimeframe` (e.g. `'1h'` or `'4h'`): pairs strictly against that timeframe's Independent Pivots!
 */
export type OriginIpSourceMode = 'auto_htf' | 'self' | FlagProTimeframe;

export interface ZigZagEngineConfig {
  mode: ZigZagCalcMode;
  depth: number; // TV Standard default: 12
  swingBars: number; // FlagPro Swing default: 6
  deviationPct: number; // Minimum % move (0 = pure structure)
  deviationPoints: number; // Minimum points move (0 = disabled)
  backstep: number; // Minimum bars between pivots (TV default: 2)
  includeDevelopingLeg: boolean;
}

export interface ZigZagPivot {
  barIndex: number;
  timestampMs: number;
  price: number;
  isHigh: boolean;
  label: StructureTag;
  confirmed: boolean;
  lockedByHTF?: FlagProTimeframe[];
}

export interface TimeframeBoxSetting {
  tf: FlagProTimeframe;
  /** Controls whether Flag Boxes of this timeframe are drawn on the chart */
  showBoxes: boolean;
  /**
   * Separate checkbox: when true, the Top & Bottom edges of confirmed boxes on this TF
   * are registered as Independent Pivots (`IP-H` / `IP-L`), preventing lower timeframes
   * from drawing corrective boxes on those major peaks/troughs and serving as Origin anchors.
   */
  useAsIndepPivot: boolean;
  /**
   * Mouth: when `useAsIndepPivot` is also on, the finest lower-timeframe node that straddles a
   * broken edge of this timeframe's nodes at the break is marked as `Mouth(<tf>)`.
   */
  showMouth: boolean;
  /** Granular per-timeframe selection of which named boxes are displayed & traded */
  visibleRoles: BoxRoleVisibility;
  /** Which Independent Pivot timeframe anchors `Origin` & `LS` on this timeframe */
  originIpSource: OriginIpSourceMode;
  color: string;
  lineStyle: FlagLineStyle;
  lineWidth: number;
}

export const ALL_ROLES_VISIBLE: BoxRoleVisibility = {
  origin: true,
  ls: true,
  rs: true,
  swap: true,
  dp: true,
  flag: true,
};

export const ONLY_ORIGIN_VISIBLE: BoxRoleVisibility = {
  origin: true,
  ls: false,
  rs: false,
  swap: false,
  dp: false,
  flag: false,
};

export interface IndependentPivotItem {
  id: string;
  timestampMs: number;
  price: number;
  isHigh: boolean;
  hasIP: boolean;
  fromBoxEdgeLock: boolean;
  /** True only when this pivot is a genuine structural turning pivot (unabsorbed by a continuation box). */
  isStructuralTurn?: boolean;
  /** Timeframes on which this pivot was registered as a genuine structural turning pivot. */
  structuralTurnTfs?: FlagProTimeframe[];
  /** True while the lock comes only from pending nodes (valid leg, both ends registered, no edge broken yet). */
  pending?: boolean;
  tfTags: string[]; // e.g. ['H4', 'H1']
  sourceTfs: FlagProTimeframe[];
  color: string;
}

export interface EvolutionChainStep {
  role: string;
  timestampMs: number;
  noteFa: string;
}

export interface FractalParentNode {
  boxId: string;
  tf: FlagProTimeframe;
  tfTag: string;
  role: string;
  isBullish: boolean;
  aligned: boolean;
}

export interface BoxReactionEvent {
  timestampMs: number;
  price: number;
  pivotLabel: string; // e.g. 'IP-H(H1)' or 'HL'
  movePips: number;
  isIp: boolean;
  isFlip?: boolean;
}

export interface IpReactionLink {
  ipId: string;
  tfTags: string[];
  sourceTfs: FlagProTimeframe[];
  isHigh: boolean;
  price: number;
  timestampMs: number;
  matchType: 'direct' | 'fine_m1' | 'flip_swap' | 'ftr_base';
  moveAfterPips: number;
}

export type MtfAlignmentStatus = 'aligned' | 'counter' | 'mixed' | 'standalone';

/**
 * Complete Two-Layer Structural Identity & 3-Dimensional Chain Passport for every Flag Box.
 */
export type LineageEdgeKind =
  | 'swap_parent'
  | 'ls_before_ip'
  | 'origin_after_ip'
  | 'rs_break'
  | 'dp_link'
  | 'mouth_link'
  | 'unknown';

export interface LineageNodeRefV1 {
  nodeId: string;
  tfTag: string;
  roles: string[];
  refTfs: string[];
  direction: 'bull' | 'bear' | 'unknown';
  swapGeneration: number;
  edgeFromChild: LineageEdgeKind | 'self';
  knownAtMs: number | null;
  edgeKnownAtMs?: number | null;
  parentNodeId: string | null;
  truncated?: boolean;
  cycleDetected?: boolean;
}

export interface PatternLineageV1 {
  version: 1;
  decisionTimeMs: number | null;
  self: LineageNodeRefV1;
  ancestors: LineageNodeRefV1[];
  evolution: Array<{ role: string; knownAtMs: number | null }>;
  complete: boolean;
  cycleDetected: boolean;
  truncated: boolean;
}

export interface BoxNodePassport {
  boxTfTag: string;
  primaryRole: string;
  shortChartTitle: string;
  descriptionFa: string;
  anchorIp: {
    tfLabel: string; // e.g. 'H4' or 'H4+H1'
    isHigh: boolean;
    price: number;
    timestampMs: number;
    relation: 'LS_BEFORE_IP' | 'ORIGIN_AFTER_IP';
  } | null;
  /** Which checked Independent Pivots (`IP-H` / `IP-L`) reacted to THIS node (all the way down to 1m!) */
  reactedByIps?: IpReactionLink[];
  /** Deduplicated reaction count and chronological bounce events */
  reactionCount: number;
  reactions: BoxReactionEvent[];
  /** Higher-timeframe edge breaks this node is the DP of */
  dpLinks?: EdgeBreakLink[];
  /** Higher-timeframe edge breaks this node is the mouth of */
  mouthLinks?: EdgeBreakLink[];

  // 1. Single-Node Chronological Evolution Chain
  evolutionChain: EvolutionChainStep[];
  evolutionChainText: string;

  // 2. Multi-Node Causal & Swap Generation Lineage Chain
  swapGeneration: number; // 0 = direct node, 1 = Gen-1 Swap, 2 = Gen-2 Swap, ...
  parentBoxId: string | null;
  causalChainNodes: string[];
  causalChainBoxIds?: string[];
  causalChainText: string;
  /** Distinct Swap branches when a Swap node (or an ancestor) has multiple co-broken parents. */
  swapChainBranches?: Array<{
    text: string;
    boxIds: string[];
  }>;

  // 3. Multi-Timeframe Matryoshka Nesting Chain (HTF ⊃ LTF)
  fractalParents: FractalParentNode[];
  fractalChainText: string;
  mtfAlignment: MtfAlignmentStatus;
  /** Optional versioned decision-time structural lineage for Pattern Lab (PL-07). */
  lineage?: PatternLineageV1;
}

/** A break of one edge of a higher-timeframe box that a lower-timeframe node is linked to. */
export interface EdgeBreakLink {
  parentBoxId: string;
  parentTf: FlagProTimeframe;
  parentTfTag: string;
  edge: 'top' | 'bottom';
  edgePrice: number;
  breakDir: 'up' | 'down';
  breakTimeMs: number;
}

/** Return to Pivot (RTP): 80%..<100% retrace back to an unbroken anchor pivot. */
export interface RtpLinkItem {
  id: string;
  boxId: string;
  boxTf: FlagProTimeframe;
  pivotTf: FlagProTimeframe;
  pivotTfTag: string;
  isBullish: boolean;
  anchorTimeMs: number;
  anchorPrice: number;
  peakPrice: number;
  returnTimeMs: number;
  returnPrice: number;
  retracePct: number;
}

/** Engulf (`ENG` / `Pure ENG`): wick sweeps past a box edge and returns, consuming all orders in the box. */
export interface EngulfEventItem {
  id: string;
  engulfedBoxId: string;
  engulfedTf: FlagProTimeframe;
  engulfedTfTag: string;
  isBullish: boolean;
  wickTimeMs: number;
  wickPrice: number;
  returnTimeMs: number;
  isPureEngulf: boolean;
  landedInBoxId?: string;
  createdBoxId?: string;
}

/** One level in a nested Scale hierarchy (`Scale 1` = root, `Scale 2` = next populated lower TF, ...). */
export interface ScaleLevelGroup {
  scale: number;
  tf: FlagProTimeframe;
  tfTag: string;
  boxIds: string[];
}

export interface BoxScaleHierarchy {
  rootBoxId: string;
  rootTf: FlagProTimeframe;
  levels: ScaleLevelGroup[];
}

export interface FlagBoxItem {
  id: string;
  boxName: string;
  tf: FlagProTimeframe;
  tfTag: string; // 'M1', 'M5', 'M15', 'H1', 'H4', 'D1', 'W1'
  swingIdx: number;
  t1Ms: number;
  /** The node's own left edge; `t1Ms` can reach further back when it absorbed an earlier overlapping node */
  shapeStartMs?: number;
  t2Ms: number;
  formationTimeMs: number;
  confirmationTimeMs: number;
  topPivotTimeMs: number;
  bottomPivotTimeMs: number;
  top: number;
  bottom: number;
  isMitigated: boolean;
  /** Exact timestamp when box was mitigated (`0` if unmitigated), independent of `extensionMode` */
  mitigationTimeMs?: number;
  baseColor: string;
  baseWidth: number;
  baseStyle: FlagLineStyle;

  // Directional & Structural Roles
  isBullish: boolean;
  isPreIP: boolean;
  isLSBull: boolean;
  lsSourceTfTag: string;
  lsAnchorIpPrice?: number;
  targetIPTimeMs: number;
  targetIPIsHigh: boolean;

  isBOFlag: boolean;
  isRSBull: boolean;
  rsParentBoxId?: string;
  rsBreakTimeMs?: number;

  isOInner: boolean; // Origin / OInner
  isOInnerBull: boolean;
  originSourceTfTag: string; // e.g. 'H1' when 5m/1m Origin is anchored to H1 Independent Pivot!
  originAnchorIpPrice?: number;
  originAnchorIpTimeMs?: number;
  originAnchorIpIsHigh?: boolean;

  isSwap: boolean;
  isSwapBull: boolean;
  swapSourceRole: string;
  swapParentBoxId?: string;
  /** All broken parent box IDs whose mitigation produced this Swap (primary + secondary co-broken parents). */
  swapParentBoxIds?: string[];
  swapBreakTimeMs?: number;

  rsTags: string[]; // e.g. ['LS', 'Origin', 'RS', 'S-LS']
  conciseRoleTag: string; // e.g. 'Origin-BE ⬅ H1', 'LS-BU ➔ H4'
  fullChainRoleTag: string; // e.g. 'LS-BU > RS-BU > S-LS-BE'
  displayLabel: string; // e.g. 'M5 LS(H4) BU' (formatted from `identity`)
  /** Structured role identity; the single source of the label, passport title and trade name */
  identity?: NodeIdentity;
  /** Name with every reference timeframe, independent of `showOriginSourceTag` (e.g. 'M5 Origin(H4) BU') */
  nodeTypeKey?: string;
  /** Higher-timeframe edge breaks this node is a DP / mouth of (filled by the DP / mouth detection) */
  dpLinks?: EdgeBreakLink[];
  mouthLinks?: EdgeBreakLink[];
  /** Higher-timeframe parent TF tag & box ID of the Mouth node whose reaction created this node (`MouthRx`). */
  reactedToMouthParentTfTag?: string;
  reactedToMouthBoxId?: string;
  /** Return to Pivot (RTP) structural link when this box forms on an 80%..<100% retrace to an unbroken pivot. */
  rtpLink?: RtpLinkItem;
  /** Engulf event that swept and fully consumed this box's orders (not a Swap). */
  engulfedByEvent?: EngulfEventItem;
  /** Engulf event from whose returning wick tip this box was created. */
  createdFromEngulf?: EngulfEventItem;
  /** Up to 2 live inner reaction box IDs discovered inside confirmed W1..M15 parent boxes. */
  innerReactionBoxIds?: string[];
  /** Human-readable nested scale chain summary (e.g. `Scale1:H1 ⊃ Scale2:M15 ⊃ Scale3:M5`). */
  scaleLevelsSummary?: string;
  drawColor: string;
  drawWidth: number;
  drawStyle: FlagLineStyle;
  isMacro: boolean;
  hasTradeEntered: boolean;
  passesRoleFilter: boolean;
  /** The engine no longer builds this node; it is kept as it was last seen because a trade entered on it */
  isFrozenTradeBox?: boolean;
  /** Market time at which the engine stopped building this node (set with `isFrozenTradeBox`) */
  removedAtMs?: number;
  /** Index into `historicalSegments[tf]` when discovered on a deep historical swing leg */
  segmentIdx?: number;
  /** Why this box was selected for chart rendering (`recent`, `proximity_radar`, `both`, `classic`) */
  selectionReason?: BoxSelectionReason;
  /** Edge-to-live-price distance in pips (`0` when live price is currently INSIDE the box!) */
  distanceToLivePips?: number;
  /** Relative position of live price vs this box */
  pricePositionVsBox?: 'inside' | 'above_box' | 'below_box';
  /** Age of the box in hours relative to latest chart candle */
  ageHours?: number;
  /** Structural Pivot Reaction Telemetry (`HH / LH / HL / LL` bounce off this box) */
  hasReaction?: boolean;
  reactionCount?: number;
  reactions?: BoxReactionEvent[];
  lastReactionTimeMs?: number;
  lastReactionPrice?: number;
  lastReactionPivotLabel?: string;
  lastReactionMovePips?: number;
  isFlipReaction?: boolean;
  /** Independent Pivots (`IP-H` / `IP-L`) that directly bounced off THIS node */
  reactedByIps?: IpReactionLink[];
  passport?: BoxNodePassport;
  /** Memoized `stableBoxKey` strings & numeric cache key (since `tf`, `topPivotTimeMs`, `bottomPivotTimeMs` are immutable). */
  _keyNy?: string;
  _keyEpoch?: string;
  _numKey?: number;
  _swapParentRef?: FlagBoxItem;
}

export interface RSOriginLineItem {
  id: string;
  tf: FlagProTimeframe;
  tfTag: string;
  startTimeMs: number;
  endTimeMs: number;
  price: number;
  isFromHighTarget: boolean;
  color: string;
  style: FlagLineStyle;
  width: number;
  label: string;
}

/** Target R-multiples from entry: TP1..TP4 (+1R each), TP5 (+2R -> 6R), TP6 (+4R -> 10R). */
export const TP_R_MULTIPLIERS = [1, 2, 3, 4, 6, 10] as const;
export const TP_COUNT = 6;

/**
 * 6-tranche equal scale-out weights (1/6 at each of TP1..TP6; 0.01 lot each at 0.06 standard lot).
 * Sum = 1.00.
 */
export const SCALE_OUT_WEIGHTS = [1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6] as const;

export function tpLevelToR(level: number): number {
  if (level <= 0) return 0;
  return TP_R_MULTIPLIERS[Math.min(level, TP_COUNT) - 1] ?? 0;
}

/**
 * Computes realized R for the 6-tranche weighted scale-out with trailing SL:
 * TP1 -> SL=Entry (+0.25R), TP2 -> SL=TP1 (+1.25R), TP3 -> SL=TP2 (+1.90R),
 * TP4 -> SL=TP3 (+2.40R), TP5 -> SL=TP4 (+2.80R), TP6 -> full exit (+3.40R).
 */
export function computeScaleOutAvgR(hitTP: number, isClosed: boolean): number {
  if (hitTP <= 0) return isClosed ? -1.0 : 0;
  const clamped = Math.min(hitTP, TP_COUNT);
  let closedSum = 0;
  let closedWeight = 0;
  for (let i = 0; i < clamped; i++) {
    closedSum += SCALE_OUT_WEIGHTS[i] * TP_R_MULTIPLIERS[i];
    closedWeight += SCALE_OUT_WEIGHTS[i];
  }
  const remainingWeight = Math.max(0, 1 - closedWeight);
  const trailR = clamped >= 2 ? TP_R_MULTIPLIERS[clamped - 2] : 0;
  return Number((closedSum + remainingWeight * trailR).toFixed(2));
}

/**
 * Outcome of a single Stop-Loss mode (for the 4-Mode SL Battle & Scale-Out Simulator).
 */
export interface SingleSlModeOutcome {
  mode: StopLossMode;
  slPrice: number;
  riskPrice: number;
  riskPips: number;
  /** Standard fixed-SL highest TP hit (0..6) */
  hitTP: number;
  isClosed: boolean;
  exitTimeMs: number;
  exitPrice: number;
  /** Realized R when holding for max reached TP (TP6 = 10R) without trailing BE */
  standardR: number;
  /**
   * 6-Tranche Scale-Out R (25% TP1, 25% TP2, 15% TP3, 15% TP4, 10% TP5, 10% TP6) WITH Break-Even trailing
   * (`TP1 -> SL=Entry`, `TP2 -> SL=TP1`, `TP3 -> SL=TP2`, `TP4 -> SL=TP3`, `TP5 -> SL=TP4`)
   */
  scaleOutHitTP: number;
  scaleOutAvgR: number; // -1.0 on SL, +0.25, +1.25, +1.90, +2.40, +2.80, +3.40 on all 6 TPs
  outcomeLabel: string; // 'Win_1:10' | 'Win_1:6' | 'Win_1:4' | 'Win_1:3' | 'Win_1:2' | 'Win_1:1' | 'Loss_SL' | 'Open_Trade'
  /** Maximum Adverse Excursion in R (0..1) while the trade was open (Track 1 fixed SL) */
  maeR?: number;
  /** Timestamp (ms) when MAE occurred (Track 1 fixed SL) */
  maeTimeMs?: number;
  /** Maximum Favorable Excursion in R reached while trade was open (Track 1 fixed SL) */
  mfeR?: number;
  /** Timestamp (ms) when MFE occurred (Track 1 fixed SL) */
  mfeTimeMs?: number;
  /** Track 2 (6-tranche trailing SL) closed state, exit time & MAE */
  scaleOutClosed?: boolean;
  scaleOutExitTimeMs?: number;
  scaleOutMaeR?: number;
  /** Track 3 (BE-only after TP1 without trailing further) outcome, exit time & MAE */
  beOnlyHitTP?: number;
  beOnlyClosed?: boolean;
  beOnlyExitTimeMs?: number;
  beOnlyMaeR?: number;
  /** Per-TP touch timestamps (ms) and MAE prior to each TP touch (Track 1 fixed SL, up to 6 TPs) */
  tpTimes?: number[];
  maeBeforeTp?: number[];
  /** True only when the track actually hit its stop-loss */
  stoppedOut?: boolean;
}

export type SwingTrendDir = 'up' | 'down' | 'range';
export type EntryTrendAlignment = 'aligned' | 'counter' | 'neutral';
export type ApproachSpeedKind = 'gentle_pullback' | 'normal' | 'sharp_spike';
export type RoomToWallBucket = 'blocked_lt_1r' | 'tight_1_to_2r' | 'good_2_to_3r' | 'open_3r_plus';

export interface EntryMarketContext {
  /** جهت موج زنده در تایم H1 و M15 (صرفاً از کندل‌های بسته‌شده تا لحظه ورود) */
  h1Trend: SwingTrendDir;
  m15Trend: SwingTrendDir;
  /** آیا جهت معامله (BUY/SELL) با موج زندهٔ H1 (و در صورت رنج بودن H1، با M15) هم‌جهت است؟ */
  trendAlignment: EntryTrendAlignment;
  /** سرعت نزدیک شدن ۳ کندل آخر قبل از ورود به لبهٔ باکس */
  approachSpeed: ApproachSpeedKind;
  /** خاستگاه حرکت: آیا موج فعلی در ۴۸ ساعت گذشته از برخورد به یک باکس زندهٔ هم‌جهت تایم بالاتر (M15/H1/H4/D1) پرتاب شده است؟ */
  launchedFromHtfTf: string | null;
  launchedFromHtfRole: string | null;
  /** نزدیک‌ترین باکس زندهٔ مخالف در مسیر سود معامله (M5 و بالاتر، و هم‌تایم یا بالاتر از خود گره) */
  opposingWallTf: string | null;
  opposingWallRole: string | null;
  /** فاصلهٔ قیمتی خام تا لبهٔ ورود باکس مخالف روبرو (۰ اگر نقطهٔ ورود داخل باکس مخالف باشد؛ null اگر هیچ مانعی جلو نباشد) */
  wallDistPrice: number | null;
  roomPips: number | null;
  /** نسبت فاصله تا مانع به ریسک پایهٔ معامله (برای ۴ مدل استاپ هم می‌توان wallDistPrice را بر slModes[m].riskPrice تقسیم کرد) */
  roomR: number | null;
  roomBucket: RoomToWallBucket;
  /** خلاصهٔ کوتاه فارسی برای نمایش در ژورنال و اکسل */
  summaryFa: string;
}

export interface SimulatedTradeSetup {
  id: string;
  boxId: string;
  boxName: string;
  roleTag: string;
  conciseRole: string;
  originSourceTfTag: string;
  tf: FlagProTimeframe;
  tfTag: string;
  isBuy: boolean;
  boxStartTimeMs: number;
  confirmTimeMs: number;
  entryTimeMs: number;
  waitBarsToEntry: number;
  entryPrice: number;
  slPrice: number;
  risk: number;
  riskPips: number;
  spreadPips: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  tp5?: number;
  tp6?: number;
  tp1TimeMs: number;
  tp2TimeMs: number;
  tp3TimeMs: number;
  tp4TimeMs: number;
  tp5TimeMs?: number;
  tp6TimeMs?: number;
  /** Maximum Favorable Excursion in R reached while the trade was open */
  mfeR?: number;
  /** Timestamp (ms) when MFE occurred */
  mfeTimeMs?: number;
  hitTP: number;
  isClosed: boolean;
  exitTimeMs: number;
  realizedR: number;
  scaleOutAvgR: number;
  smartScore: number;
  isGoldenKing: boolean;
  /** Null if trade passed all active chart filters; otherwise the rejection reason */
  rejectedByChartFilter: string | null;
  /** True if this box's role is ticked in `timeframes[tf].visibleRoles` */
  passesRoleFilter: boolean;
  /** Same name the chart label shows for this node (`M5 Origin(H4) BU`) */
  nodeName?: string;
  nodeTypeKey?: string;
  identity?: NodeIdentity;
  /** Parallel simulation across all 4 Stop-Loss modes for Dashboard SL Battle Lab */
  slModes: Record<StopLossMode, SingleSlModeOutcome>;
  /** Complete Node Passport & 3-Dimensional Chains attached to this setup */
  passport?: BoxNodePassport;
  /** Causal entry-time market context (room-to-wall, live H1/M15 trend, approach speed, HTF launch origin) */
  entryContext?: EntryMarketContext;
  color: string;
  /** Set when the trade's node was removed by the engine after the trade had entered (market time of the removal) */
  nodeRemovedAtMs?: number;
  /** Optional per-rule execution metadata populated ONLY on cloned active/ledger chart trades */
  matchedRuleId?: string;
  matchedRuleLabel?: string;
  appliedSlMode?: StopLossMode;
  appliedExitModel?: ExitStrategyModel;
  rResult?: number;
  outcome?: 'win' | 'loss' | 'be' | 'open';
  exitReason?: string;
  exitPrice?: number;
}

export interface FlagProSettings {
  enabled: boolean;
  boxesVisible: boolean;
  historyDaysBack: number;

  // 1. ZigZag Settings
  zigzag: ZigZagEngineConfig;
  showChartZigZag: boolean;
  showStructureLabels: boolean;
  zigZagBullColor: string;
  zigZagBearColor: string;
  zigZagLineWidth: number;

  // 2. Per-Timeframe Box, Role Visibility & Independent Pivot Lock Matrix
  timeframes: Record<FlagProTimeframe, TimeframeBoxSetting>;

  // 3. Independent Pivots Visuals
  showIndepPivotMarkers: boolean;
  showIndepPivotLabels: boolean;
  onlyBoxLockedIndepPivots: boolean;
  indepHighColor: string;
  indepLowColor: string;
  indepMarkerRadius: number;
  indepMarkerStyle: IndepMarkerStyle;
  indepMarkerColorMode: IndepMarkerColorMode;

  // 4. Boxes, Extension, Smart Proximity Radar & Naming Settings
  extensionMode: BoxExtensionMode;
  backwardExtension: boolean;
  removeOverlapping: boolean;
  overlapThreshold: number;
  boxDisplayFilter: BoxDisplayFilter;
  /** Smart Dual-Window Display: Recent Tail Boxes + Historical Price-Proximity Radar (anti-clutter) */
  smartDisplayMode: boolean;
  /** Number of most recent allowed boxes per timeframe always shown on chart */
  recentBoxesPerTf: number;
  /** Automatically surface unmitigated historical boxes from prior swing legs when live price is near them */
  enableProximityRadar: boolean;
  /** Volatility-normalized search corridor around live price (in multiples of Chart ATR-14) */
  proximityAtrMultiplier: number;
  /** Max historical proximity boxes shown above & below live price per timeframe (prevents clutter) */
  maxProximityBoxesPerSide: number;
  /** Automatically detect & keep visible boxes that caused a real `HH/LH/HL/LL` pivot reaction */
  enableReactionRadar: boolean;
  /** Auto-reveal reacted `1m` / `5m` nodes on intraday charts even when full `1m` box drawing is off */
  autoRevealM1Reactions: boolean;
  /** Automatically find & draw the exact source node (down to 1m) that each checked Independent Pivot reacted to */
  showIndepPivotSourceNodes: boolean;
  /** Maximum number of checked Independent Pivots whose source reaction nodes are resolved & drawn */
  maxIpSourceNodes: number;
  /** Maximum number of historical reacted nodes kept visible on chart */
  maxReactedBoxes: number;
  boxFillOpacity: number;
  showMiddleLine: boolean;
  showBoxLabels: boolean;
  labelFormat: LabelFormatMode;
  showOriginSourceTag: boolean; // e.g. M5 Origin(H1) BE

  // Role calculation toggles & palette
  enableLS: boolean;
  lsBullColor: string;
  lsBearColor: string;
  enableOInner: boolean;
  oInnerBullColor: string;
  oInnerBearColor: string;
  enableRS: boolean;
  rsBullColor: string;
  rsBearColor: string;
  comboBullColor: string;
  comboBearColor: string;
  enableSwap: boolean;
  enableDP: boolean;
  dpBullColor: string;
  dpBearColor: string;
  swapBullColor: string;
  swapBearColor: string;
  enableOriginLines: boolean;
  originLowColor: string;
  originHighColor: string;
  /** Return to Pivot (RTP) detection & chart lines (Phase 2). */
  enableRTP?: boolean;
  /** Toggle only the canvas drawing of RTP dashed lines without disabling detection. */
  showRtpLines?: boolean;
  rtpMinRetracePct?: number;
  /** Engulf (`ENG` / `Pure ENG`) detection & chart labels (Phase 2). */
  enableEngulf?: boolean;
  /** Toggle only the canvas drawing of ENG / Pure ENG labels without disabling detection. */
  showEngulfLabels?: boolean;

  // 5. Phase 6: Trade Simulation, Stop Loss & Golden Kings
  enableTradeSimulation: boolean;
  /** Execution / entry resolution timeframe ('1m' or '5m'); when '5m', excludes 1m completely matching 5m+ backtest. */
  entryTimeframe?: EntryExecutionTimeframe;
  autoDrawTrades: boolean;
  showTradeShading: boolean;
  uniqueTradeColors: boolean;
  tradeMacroTFs: boolean;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  slFixedPips: number;
  slAtrPeriod: number;
  slAtrMultiplier: number;
  slBoxPercent: number;
  slMinPips: number;
  slMaxPips: number;
  minStopPips: number;
  limitExpirationBars: number;

  // Smart Filters & Kings
  onlyTradeKings: boolean;
  enableKingsM15: boolean;
  enableKingsM5: boolean;
  enableKingsM1: boolean;
  allowedKingsCsv: string;
  filterNightHours: boolean;
  filterPreLondonHunt: boolean;
  filterToxicPatterns: boolean;
  filterSingleLS: boolean;
  filterPureFlags: boolean;
  filterLowRewardVsFriction: boolean;
  brokerCommissionPerLot: number;
  estimatedSpreadPips: number;
  minNetProfitRatioTP1: number;
  zoneLock: ZoneLockSettings | null;
  /**
   * What applying, changing or removing the zone lock does to trades that already entered (M-06):
   * 'reset' clears them and rebuilds the list under the new lock; 'keep' keeps them and applies the lock
   * to new trades only. Set in the FlagPro panel; a settings patch from the dashboard never changes it.
   */
  zoneLockApplyMode: ZoneLockApplyMode;
}

export type ZoneLockApplyMode = 'reset' | 'keep';

export const DEFAULT_FLAGPRO_SETTINGS: FlagProSettings = {
  enabled: true,
  boxesVisible: true,
  historyDaysBack: 15,

  zigzag: {
    mode: 'tv_standard',
    depth: 2, // Temporary F-01 most-sensitive TV Standard default (2 bars)
    swingBars: 3, // Default Swing Bars = 3 when switching to FlagPro Swing
    deviationPct: 0,
    deviationPoints: 0,
    backstep: 1,
    includeDevelopingLeg: true,
  },
  showChartZigZag: true,
  showStructureLabels: false,
  zigZagBullColor: '#2962ff',
  zigZagBearColor: '#f23645',
  zigZagLineWidth: 1.5,

  timeframes: {
    '1W': {
      tf: '1W',
      showBoxes: false,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#2962ff',
      lineStyle: 'solid',
      lineWidth: 2,
    },
    '1D': {
      tf: '1D',
      showBoxes: false,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#e040fb',
      lineStyle: 'long_dash',
      lineWidth: 2,
    },
    '4h': {
      tf: '4h',
      showBoxes: false,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#ffffff',
      lineStyle: 'dash_dot',
      lineWidth: 2,
    },
    '1h': {
      tf: '1h',
      showBoxes: false,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#f59e0b',
      lineStyle: 'long_dash',
      lineWidth: 1.5,
    },
    '15m': {
      tf: '15m',
      showBoxes: true,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#00e676',
      lineStyle: 'dashed',
      lineWidth: 1.5,
    },
    '5m': {
      tf: '5m',
      showBoxes: true,
      useAsIndepPivot: true,
      showMouth: true,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#00e5ff',
      lineStyle: 'dash_dot',
      lineWidth: 1.2,
    },
    '1m': {
      tf: '1m',
      showBoxes: false,
      useAsIndepPivot: false,
      showMouth: false,
      visibleRoles: { ...ALL_ROLES_VISIBLE },
      originIpSource: 'auto_htf',
      color: '#ffeb3b',
      lineStyle: 'dotted',
      lineWidth: 1,
    },
  },

  showIndepPivotMarkers: true,
  showIndepPivotLabels: true,
  onlyBoxLockedIndepPivots: true,
  indepHighColor: '#ff6d00',
  indepLowColor: '#00e676',
  indepMarkerRadius: 4.5,
  indepMarkerStyle: 'triangle',
  indepMarkerColorMode: 'side',

  extensionMode: 'until_mitigated',
  backwardExtension: true,
  removeOverlapping: true,
  overlapThreshold: 0.8,
  boxDisplayFilter: 'all',
  smartDisplayMode: true,
  recentBoxesPerTf: 3,
  enableProximityRadar: true,
  proximityAtrMultiplier: 3.5,
  maxProximityBoxesPerSide: 2,
  enableReactionRadar: true,
  autoRevealM1Reactions: true,
  showIndepPivotSourceNodes: true,
  maxIpSourceNodes: 15,
  maxReactedBoxes: 2,
  boxFillOpacity: 0.08,
  showMiddleLine: false,
  showBoxLabels: true,
  labelFormat: 'concise',
  showOriginSourceTag: true,

  enableLS: true,
  lsBullColor: '#32cd32',
  lsBearColor: '#dc143c',
  enableOInner: true,
  oInnerBullColor: '#00ff7f',
  oInnerBearColor: '#ff69b4',
  enableRS: true,
  rsBullColor: '#1e90ff',
  rsBearColor: '#ff4500',
  comboBullColor: '#ffd700',
  comboBearColor: '#ff00ff',
  enableSwap: true,
  enableDP: true,
  dpBullColor: '#b388ff',
  dpBearColor: '#ff8a65',
  swapBullColor: '#00ffff',
  swapBearColor: '#ffa500',
  enableOriginLines: false,
  originLowColor: '#00e5ff',
  originHighColor: '#ff00ff',
  enableRTP: true,
  showRtpLines: true,
  rtpMinRetracePct: 80,
  enableEngulf: true,
  showEngulfLabels: true,

  enableTradeSimulation: true,
  entryTimeframe: '1m',
  autoDrawTrades: false,
  showTradeShading: true,
  uniqueTradeColors: true,
  tradeMacroTFs: true,
  slMode: 'atr_buffer',
  exitModel: 'scale_out_be',
  slFixedPips: 3.0,
  slAtrPeriod: 14,
  slAtrMultiplier: 0.5,
  slBoxPercent: 0.3,
  slMinPips: 2.0,
  slMaxPips: 0,
  minStopPips: 2.2,
  limitExpirationBars: 60,

  onlyTradeKings: false,
  enableKingsM15: true,
  enableKingsM5: true,
  enableKingsM1: true,
  allowedKingsCsv: '',
  filterNightHours: false,
  filterPreLondonHunt: false,
  filterToxicPatterns: false,
  filterSingleLS: false,
  filterPureFlags: false,
  filterLowRewardVsFriction: false,
  brokerCommissionPerLot: 6.0,
  estimatedSpreadPips: 0.8,
  minNetProfitRatioTP1: 1.0,
  zoneLock: null,
  zoneLockApplyMode: 'reset',
};

export interface FlagProComputedSnapshot {
  symbol: string;
  chartTf: string;
  digits: number;
  pointSize: number;
  pipSize: number;
  computedAtMs: number;
  minTimeMs: number;
  maxTimeMs: number;
  chartZigZag: ZigZagPivot[];
  boxes: FlagBoxItem[];
  /** Background nodes referenced by the HUD only. Never candidates for trading or hit testing. */
  explanationBoxes?: FlagBoxItem[];
  visibleBoxes: FlagBoxItem[];
  independentPivots: IndependentPivotItem[];
  /** Set only in `labels_only` pipeline mode: the unfiltered registry (`ipRegistry.getAll()`). */
  allIndepPivots?: IndependentPivotItem[];
  rsLines: RSOriginLineItem[];
  rtpLines?: RtpLinkItem[];
  engulfEvents?: EngulfEventItem[];
  /** Active trades passing both per-TF `visibleRoles` AND active chart filters */
  trades: SimulatedTradeSetup[];
  /**
   * Unfiltered candidate trades (across active `showBoxes` timeframes & roles)
   * with all 4 SL modes simulated, powering the Dashboard's Filter Audit, SL Battle & Kings Lab!
   */
  allEvaluatedTrades: SimulatedTradeSetup[];
  activeSettings: FlagProSettings;
  stats: {
    totalBoxes: number;
    visibleBoxes: number;
    proximityRadarBoxes?: number;
    reactedRadarBoxes?: number;
    ipSourceBoxes?: number;
    lockedIndepPivots: number;
    totalTrades: number;
    wins: number;
    losses: number;
    openTrades: number;
    winRate: number;
    netR: number;
  };
}

export interface SavedDashboardScenario {
  id: string;
  name: string;
  description: string;
  settingsPatch: Partial<FlagProSettings>;
  metricsSummary: {
    trades: number;
    winRate: number;
    profitFactor: number;
    netMoney: number;
    maxDdPct: number;
  };
  createdAtMs: number;
}

export type MtfCandleMap = Partial<Record<FlagProTimeframe, Candle[]>>;
export type MtfHistoricalSegmentsMap = Partial<Record<FlagProTimeframe, Candle[][]>>;
