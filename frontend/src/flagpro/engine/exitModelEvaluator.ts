import {
  ExitStrategyModel,
  SCALE_OUT_WEIGHTS,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  TP_COUNT,
  TP_R_MULTIPLIERS,
  ZoneFilterRule,
} from '../types';

export type { ExitStrategyModel };

export interface PartialExitConfig {
  tp1Frac: number;
  runnerLevel: 2 | 3 | 5 | 6;
  runnerR: number;
}

export const PARTIAL_EXIT_CONFIGS: Partial<Record<ExitStrategyModel, PartialExitConfig>> = {
  scale_25_tp1_75_tp2: { tp1Frac: 0.25, runnerLevel: 2, runnerR: 2 },
  scale_50_tp1_50_tp2: { tp1Frac: 0.5, runnerLevel: 2, runnerR: 2 },
  scale_25_tp1_75_tp3: { tp1Frac: 0.25, runnerLevel: 3, runnerR: 3 },
  scale_50_tp1_50_tp3: { tp1Frac: 0.5, runnerLevel: 3, runnerR: 3 },
  scale_25_tp1_75_tp5: { tp1Frac: 0.25, runnerLevel: 5, runnerR: 6 },
  scale_50_tp1_50_tp5: { tp1Frac: 0.5, runnerLevel: 5, runnerR: 6 },
  scale_25_tp1_75_tp6: { tp1Frac: 0.25, runnerLevel: 6, runnerR: 10 },
  scale_50_tp1_50_tp6: { tp1Frac: 0.5, runnerLevel: 6, runnerR: 10 },
  be_tp1_full_tp2: { tp1Frac: 0, runnerLevel: 2, runnerR: 2 },
  be_tp1_full_tp5: { tp1Frac: 0, runnerLevel: 5, runnerR: 6 },
  be_tp1_full_tp6: { tp1Frac: 0, runnerLevel: 6, runnerR: 10 },
};

export interface FixedExitConfig {
  targetLevel: 1 | 2 | 3 | 4 | 5 | 6;
  targetR: number;
}

export const FIXED_EXIT_CONFIGS: Partial<Record<ExitStrategyModel, FixedExitConfig>> = {
  fixed_1r: { targetLevel: 1, targetR: 1 },
  fixed_2r: { targetLevel: 2, targetR: 2 },
  fixed_3r: { targetLevel: 3, targetR: 3 },
  fixed_4r: { targetLevel: 4, targetR: 4 },
  fixed_6r: { targetLevel: 5, targetR: 6 },
  fixed_10r: { targetLevel: 6, targetR: 10 },
};

export interface ExitStrategyMeta {
  model: ExitStrategyModel;
  title: string;
  shortDesc: string;
}

export const EXIT_STRATEGY_MODELS: ExitStrategyMeta[] = [
  {
    model: 'scale_out_be',
    title: '💎 پلکانی ۶ پله مساوی (۱/۶ در TP1..TP6 + تریلینگ SL)',
    shortDesc: 'حداقل حجم استاندارد ۰٫۰۶ لات (هر پله ۰٫۰۱ لات): خروج ۱/۶ در هر تارگت TP1..TP6 با تریلینگ استاپ (TP1→BE، سپس پله‌ای؛ حداکثر +4.33R).',
  },
  {
    model: 'scale_25_tp1_75_tp2',
    title: '📊 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ TP2',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و استاپ به نقطه ورود می‌آید؛ ۷۵٪ باقی‌مانده روی TP2 بسته می‌شود (حداکثر +1.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp2',
    title: '⚖️ پلکانی کلاسیک ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ TP2',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و استاپ به نقطه ورود می‌آید؛ ۵۰٪ باقی‌مانده روی TP2 بسته می‌شود (حداکثر +1.50R).',
  },
  {
    model: 'scale_25_tp1_75_tp3',
    title: '🚀 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP3',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP3 نگه داشته می‌شود (حداکثر +2.50R).',
  },
  {
    model: 'scale_50_tp1_50_tp3',
    title: '🔥 پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP3',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP3 نگه داشته می‌شود (حداکثر +2.00R).',
  },
  {
    model: 'scale_25_tp1_75_tp5',
    title: '⚡ پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP5 (1:6)',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP5 (نسبت 6R) نگه داشته می‌شود (حداکثر +4.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp5',
    title: '⚡ پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP5 (1:6)',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP5 (نسبت 6R) نگه داشته می‌شود (حداکثر +3.50R).',
  },
  {
    model: 'scale_25_tp1_75_tp6',
    title: '🛸 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP6 (1:10)',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP6 (نسبت 10R) نگه داشته می‌شود (حداکثر +7.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp6',
    title: '🛸 پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP6 (1:10)',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP6 (نسبت 10R) نگه داشته می‌شود (حداکثر +5.50R).',
  },
];

/** Broker volume step (MT5 minimum lot increment). */
export const DEFAULT_VOLUME_STEP = 0.01;

/** Floor a volume to the broker lot step, in integer hundredths (no float drift). */
export function floorToVolumeStep(vol: number, step: number = DEFAULT_VOLUME_STEP): number {
  const stepH = Math.max(1, Math.round(step * 100));
  const volH = Math.floor(vol * 100 + 1e-6);
  return Math.max(0, Math.floor(volH / stepH) * stepH) / 100;
}

export interface SteppedVolumeSplit {
  tp1Vol: number;
  runnerVol: number;
  remainderVol: number;
  flagged: boolean;
}

/**
 * Split the lot into stepped volumes for a partial scale-out model. `flagged` means a fraction
 * with volume > 0 rounds to 0 steps, i.e. MT5 cannot actually close that fraction at this lot.
 * shortcut: the un-closable remainder is treated as closed together with the final fraction's
 * exit price; upgrade to a per-level remainder model if the owner wants exact partial fills.
 */
export function resolveSteppedVolumes(
  cfg: PartialExitConfig,
  lot: number,
  step: number = DEFAULT_VOLUME_STEP
): SteppedVolumeSplit {
  const tp1Vol = floorToVolumeStep(cfg.tp1Frac * lot, step);
  const runnerVol = floorToVolumeStep((1 - cfg.tp1Frac) * lot, step);
  const remainderVol = Math.max(0, Math.round((lot - tp1Vol - runnerVol) * 100) / 100);
  return {
    tp1Vol,
    runnerVol,
    remainderVol,
    flagged: (cfg.tp1Frac > 0 && tp1Vol === 0) || (1 - cfg.tp1Frac > 0 && runnerVol === 0),
  };
}

export interface SixStageVolumeSplit {
  tranches: number[];
  remainderVol: number;
  flagged: boolean;
}

/**
 * Split the lot across 6 equal scale-out tranches (`SCALE_OUT_WEIGHTS`, 1/6 each) floored to `step`.
 * At default 0.06 lot and 0.01 step, each TP closes cleanly at 0.01 lot (`remainderVol = 0`, `flagged = false`).
 */
export function resolveSixStageSteppedVolumes(
  lot: number,
  step: number = DEFAULT_VOLUME_STEP
): SixStageVolumeSplit {
  const tranches = SCALE_OUT_WEIGHTS.map((w) => floorToVolumeStep(w * lot, step));
  const allocatedH = tranches.reduce((acc, v) => acc + Math.round(v * 100), 0);
  const lotH = Math.max(0, Math.round(lot * 100));
  const remainderVol = Math.max(0, (lotH - allocatedH) / 100);
  return {
    tranches,
    remainderVol,
    flagged: tranches.some((v) => v === 0),
  };
}

const ADAPTIVE_SIX_STAGE_TARGETS: Record<number, readonly number[]> = {
  1: [6],
  2: [1, 6],
  3: [1, 3, 6],
  4: [1, 2, 4, 6],
  5: [1, 2, 3, 5, 6],
};

/**
 * Computes realistic `scale_out_be` realized R when trade lot is under 0.06 and MT5 cannot
 * split into 6 equal 0.01 tranches. Spreads `k = round(tradeLot * 100)` equal 0.01 tranches
 * across key TP levels while trailing the remainder; returns standard `scaleOutAvgR` when >= 0.06.
 */
export function resolveAdaptiveSixStageR(
  modeRes: SingleSlModeOutcome | undefined,
  setup: SimulatedTradeSetup,
  tradeLot: number
): number {
  const scaleAvgR = modeRes
    ? modeRes.scaleOutAvgR
    : setup.scaleOutAvgR ?? setup.realizedR ?? 0;
  const k = Math.min(TP_COUNT, Math.max(1, Math.round(tradeLot * 100)));
  if (k >= TP_COUNT) return scaleAvgR;

  const hitTP = modeRes ? modeRes.hitTP : setup.hitTP ?? 0;
  const scaleHit = modeRes ? modeRes.scaleOutHitTP : hitTP;
  const isClosed = modeRes ? modeRes.isClosed : Boolean(setup.isClosed);
  const scaleClosed =
    modeRes?.scaleOutClosed ?? (isClosed || scaleHit >= TP_COUNT || scaleAvgR < 0);

  if (scaleHit <= 0) return scaleClosed ? -1.0 : 0;

  const clamped = Math.min(scaleHit, TP_COUNT);
  const targets = ADAPTIVE_SIX_STAGE_TARGETS[k] ?? [6];
  let closedSum = 0;
  let closedCount = 0;
  for (const lvl of targets) {
    if (lvl <= clamped) {
      closedSum += TP_R_MULTIPLIERS[lvl - 1] ?? 0;
      closedCount++;
    }
  }
  const remainingCount = Math.max(0, targets.length - closedCount);
  const trailR = clamped >= 2 ? TP_R_MULTIPLIERS[clamped - 2] ?? 0 : 0;
  return Number(((closedSum + remainingCount * trailR) / targets.length).toFixed(2));
}

export type TradeOutcome = 'win' | 'loss' | 'breakeven';

/**
 * Single win/loss rule for the dashboard. A trade that ended at 0R (stopped at entry) is break-even
 * even though commission makes its net money slightly negative; any other trade is decided by net
 * money after commission. Open trades carry 0R and so fall in 'breakeven' (outside win-rate).
 */
export function classifyOutcome(netMoney: number, effectiveR?: number): TradeOutcome {
  if (effectiveR === 0) return 'breakeven';
  if (netMoney > 0) return 'win';
  if (netMoney < 0) return 'loss';
  return 'breakeven';
}

export function isTradeStillOpen(t: {
  isClosed?: boolean;
  setup?: SimulatedTradeSetup & { isOpen?: boolean };
}): boolean {
  if (typeof t.isClosed === 'boolean') return !t.isClosed;
  const setup = t.setup;
  if (!setup) return false;
  return setup.isOpen === true || setup.isClosed === false;
}

function setupTpTimeAt(setup: SimulatedTradeSetup, idx: number): number {
  switch (idx) {
    case 0:
      return setup.tp1TimeMs;
    case 1:
      return setup.tp2TimeMs;
    case 2:
      return setup.tp3TimeMs;
    case 3:
      return setup.tp4TimeMs;
    case 4:
      return setup.tp5TimeMs ?? 0;
    case 5:
      return setup.tp6TimeMs ?? 0;
    default:
      return 0;
  }
}

type ResolvedEffectiveExitR = {
  effectiveR: number;
  hitTP: number;
  riskPips: number;
  outcomeLabel: string;
  maeR: number;
  effectiveIsClosed: boolean;
  effectiveExitTimeMs: number;
};

const exitModelSlotMap = new Map<ExitStrategyModel, number>();
function getExitModelSlot(exitModel: ExitStrategyModel): number {
  let slot = exitModelSlotMap.get(exitModel);
  if (slot === undefined) {
    slot = exitModelSlotMap.size;
    exitModelSlotMap.set(exitModel, slot);
  }
  return slot;
}
const modeOutcomeExitRCache = new WeakMap<SingleSlModeOutcome, Array<ResolvedEffectiveExitR | undefined>>();

export function resolveEffectiveRForExitModel(
  setup: SimulatedTradeSetup,
  exitModel: ExitStrategyModel,
  slMode: StopLossMode
): ResolvedEffectiveExitR {
  const modeRes = setup.slModes?.[slMode];
  if (modeRes) {
    const slot = getExitModelSlot(exitModel);
    let slotArr = modeOutcomeExitRCache.get(modeRes);
    const hit = slotArr?.[slot];
    if (hit !== undefined) return hit;
    const computed = computeEffectiveRForExitModelUncached(setup, exitModel, modeRes);
    if (!slotArr) {
      slotArr = [];
      modeOutcomeExitRCache.set(modeRes, slotArr);
    }
    slotArr[slot] = computed;
    return computed;
  }
  return computeEffectiveRForExitModelUncached(setup, exitModel, modeRes);
}

function computeEffectiveRForExitModelUncached(
  setup: SimulatedTradeSetup,
  exitModel: ExitStrategyModel,
  modeRes: SingleSlModeOutcome | undefined
): ResolvedEffectiveExitR {
  const hitTP = modeRes ? modeRes.hitTP : setup.hitTP ?? 0;
  const isClosed = modeRes ? modeRes.isClosed : Boolean(setup.isClosed);
  const baseExitMs = modeRes ? modeRes.exitTimeMs : setup.exitTimeMs ?? 0;
  const scaleAvgR = modeRes
    ? modeRes.scaleOutAvgR
    : setup.scaleOutAvgR ?? setup.realizedR ?? 0;
  const scaleHit = modeRes ? modeRes.scaleOutHitTP : hitTP;
  const riskPips = modeRes ? modeRes.riskPips : setup.riskPips ?? 5;
  const outcomeLabel = modeRes
    ? modeRes.outcomeLabel
    : hitTP > 0
    ? `Win_1:${hitTP}`
    : isClosed
    ? 'Loss_SL'
    : 'Open_Trade';

  if (exitModel === 'scale_out_be') {
    const rawMae = modeRes?.scaleOutMaeR ?? modeRes?.maeR;
    const maeR =
      rawMae !== undefined
        ? scaleAvgR < 0
          ? Math.max(rawMae, 1)
          : rawMae
        : scaleAvgR < 0
        ? 1
        : 0;
    return {
      effectiveR: scaleAvgR,
      hitTP: scaleHit,
      riskPips,
      outcomeLabel,
      maeR,
      effectiveIsClosed: modeRes?.scaleOutClosed ?? (isClosed || scaleHit >= TP_COUNT || scaleAvgR < 0),
      effectiveExitTimeMs: modeRes?.scaleOutExitTimeMs || baseExitMs,
    };
  }

  const partial = PARTIAL_EXIT_CONFIGS[exitModel];
  if (partial) {
    const hasBeOnlyTrack = modeRes?.beOnlyHitTP !== undefined;
    const trackHit = hasBeOnlyTrack ? modeRes!.beOnlyHitTP! : scaleHit;
    const trackClosed = hasBeOnlyTrack
      ? Boolean(modeRes!.beOnlyClosed)
      : modeRes?.scaleOutClosed ?? isClosed;
    const trackExitMs = hasBeOnlyTrack
      ? modeRes!.beOnlyExitTimeMs || baseExitMs
      : modeRes?.scaleOutExitTimeMs || baseExitMs;
    const rawMae = hasBeOnlyTrack
      ? modeRes!.beOnlyMaeR
      : modeRes?.scaleOutMaeR ?? modeRes?.maeR;

    const reachedRunner = hasBeOnlyTrack
      ? trackHit >= partial.runnerLevel
      : scaleHit >= partial.runnerLevel || (scaleHit === 0 && hitTP >= partial.runnerLevel);

    if (reachedRunner) {
      const r = Number(
        (partial.tp1Frac * 1 + (1 - partial.tp1Frac) * partial.runnerR).toFixed(2)
      );
      const runnerTpTs =
        modeRes?.tpTimes?.[partial.runnerLevel - 1] || setupTpTimeAt(setup, partial.runnerLevel - 1) || 0;
      return {
        effectiveR: r,
        hitTP: partial.runnerLevel,
        riskPips,
        outcomeLabel: `Win_1:${partial.runnerR}`,
        maeR: modeRes?.maeBeforeTp?.[0] ?? rawMae ?? 0,
        effectiveIsClosed: true,
        effectiveExitTimeMs:
          runnerTpTs > 0 && runnerTpTs >= setup.entryTimeMs ? runnerTpTs : trackExitMs,
      };
    }

    if (trackHit >= 1 || (!hasBeOnlyTrack && hitTP >= 1)) {
      return {
        effectiveR: partial.tp1Frac,
        hitTP: 1,
        riskPips,
        outcomeLabel: partial.tp1Frac > 0 ? 'Win_Partial_BE' : 'BreakEven_TP1',
        maeR: rawMae ?? 0,
        effectiveIsClosed: trackClosed,
        effectiveExitTimeMs: trackClosed ? trackExitMs : 0,
      };
    }

    if (trackClosed || isClosed) {
      return {
        effectiveR: -1,
        hitTP: 0,
        riskPips,
        outcomeLabel: 'Loss_SL',
        maeR: rawMae !== undefined ? Math.max(rawMae, 1) : 1,
        effectiveIsClosed: true,
        effectiveExitTimeMs: trackExitMs || baseExitMs,
      };
    }

    return {
      effectiveR: 0,
      hitTP: 0,
      riskPips,
      outcomeLabel: 'Open_Trade',
      maeR: rawMae ?? 0,
      effectiveIsClosed: false,
      effectiveExitTimeMs: 0,
    };
  }

  const fixedCfg = FIXED_EXIT_CONFIGS[exitModel] ?? { targetLevel: 4, targetR: 4 };
  const targetLevel = fixedCfg.targetLevel;
  const targetR = fixedCfg.targetR;

  const fixedMaeRaw = modeRes?.maeR;
  if (hitTP >= targetLevel) {
    const tpTs = modeRes?.tpTimes?.[targetLevel - 1] || setupTpTimeAt(setup, targetLevel - 1) || 0;
    return {
      effectiveR: targetR,
      hitTP,
      riskPips,
      outcomeLabel: `Win_1:${targetR}`,
      maeR: modeRes?.maeBeforeTp?.[targetLevel - 1] ?? 0,
      effectiveIsClosed: true,
      effectiveExitTimeMs: tpTs > 0 && tpTs >= setup.entryTimeMs ? tpTs : baseExitMs,
    };
  }
  if (isClosed) {
    return {
      effectiveR: -1,
      hitTP,
      riskPips,
      outcomeLabel: 'Loss_SL',
      maeR: fixedMaeRaw !== undefined ? Math.max(fixedMaeRaw, 1) : 1,
      effectiveIsClosed: true,
      effectiveExitTimeMs: baseExitMs,
    };
  }
  return {
    effectiveR: 0,
    hitTP,
    riskPips,
    outcomeLabel: 'Open_Trade',
    maeR: fixedMaeRaw ?? 0,
    effectiveIsClosed: false,
    effectiveExitTimeMs: 0,
  };
}

export interface EvaluatedTradeExecution {
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  rResult: number;
  outcome: 'win' | 'loss' | 'be' | 'open';
  isClosed: boolean;
  exitReason: string;
  exitPrice: number;
  exitTimeMs: number;
  effectiveSlPrice: number;
  effectiveSlPips: number;
  maeR: number;
  hitTP: number;
  outcomeLabel: string;
  activeTpLevels: number[];
  maxTargetR: number;
  matchedRuleId?: string;
  matchedRuleLabel?: string;
}

const ALL_TP_LEVELS = [1, 2, 3, 4, 5, 6];
const ACTIVE_TP_CONFIG_CACHE: Partial<
  Record<ExitStrategyModel, { activeTpLevels: number[]; maxTargetR: number }>
> = {};

export function getActiveTpConfigForExitModel(exitModel: ExitStrategyModel): {
  activeTpLevels: number[];
  maxTargetR: number;
} {
  const cached = ACTIVE_TP_CONFIG_CACHE[exitModel];
  if (cached) return cached;

  let res: { activeTpLevels: number[]; maxTargetR: number };
  if (exitModel === 'scale_out_be') {
    res = {
      activeTpLevels: ALL_TP_LEVELS,
      maxTargetR: TP_R_MULTIPLIERS[TP_COUNT - 1],
    };
  } else {
    const partial = PARTIAL_EXIT_CONFIGS[exitModel];
    if (partial) {
      res = {
        activeTpLevels: [1, partial.runnerLevel],
        maxTargetR: partial.runnerR,
      };
    } else {
      const fixedCfg = FIXED_EXIT_CONFIGS[exitModel];
      if (fixedCfg) {
        res = {
          activeTpLevels: [fixedCfg.targetLevel],
          maxTargetR: fixedCfg.targetR,
        };
      } else {
        res = {
          activeTpLevels: ALL_TP_LEVELS,
          maxTargetR: TP_R_MULTIPLIERS[TP_COUNT - 1],
        };
      }
    }
  }
  ACTIVE_TP_CONFIG_CACHE[exitModel] = res;
  return res;
}

function resolveTpPriceForSetup(
  setup: SimulatedTradeSetup,
  slMode: StopLossMode,
  effectiveSlPrice: number,
  level: number
): number {
  const clamped = Math.max(1, Math.min(TP_COUNT, level));
  const modeRes = setup.slModes?.[slMode];
  const sign = setup.isBuy ? 1 : -1;
  if (modeRes && modeRes.riskPrice > 0) {
    return setup.entryPrice + sign * modeRes.riskPrice * TP_R_MULTIPLIERS[clamped - 1];
  }
  const explicit = [
    setup.tp1,
    setup.tp2,
    setup.tp3,
    setup.tp4,
    setup.tp5,
    setup.tp6,
  ][clamped - 1];
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const fallbackRisk =
    setup.risk > 0 ? setup.risk : Math.abs(setup.entryPrice - effectiveSlPrice);
  return setup.entryPrice + sign * fallbackRisk * TP_R_MULTIPLIERS[clamped - 1];
}

export function resolveExitPriceAndReason(params: {
  setup: SimulatedTradeSetup;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  effectiveSlPrice: number;
  isClosed: boolean;
  rResult: number;
  hitTP: number;
  outcomeLabel: string;
}): { exitPrice: number; exitReason: string } {
  const {
    setup,
    slMode,
    exitModel,
    effectiveSlPrice,
    isClosed,
    rResult,
    hitTP,
    outcomeLabel,
  } = params;
  if (!isClosed) {
    return { exitPrice: 0, exitReason: 'Open_Trade' };
  }
  if (rResult < -1e-6) {
    return { exitPrice: effectiveSlPrice, exitReason: 'SL (-1R)' };
  }
  const fixedCfg = FIXED_EXIT_CONFIGS[exitModel];
  if (fixedCfg) {
    return {
      exitPrice: resolveTpPriceForSetup(
        setup,
        slMode,
        effectiveSlPrice,
        fixedCfg.targetLevel
      ),
      exitReason: `TP${fixedCfg.targetLevel} ✓ (+${rResult}R)`,
    };
  }
  const partial = PARTIAL_EXIT_CONFIGS[exitModel];
  if (partial) {
    if (outcomeLabel === 'BreakEven_TP1') {
      return {
        exitPrice: setup.entryPrice,
        exitReason: 'TP1 ✓ → برگشت به BE (+0R)',
      };
    }
    if (outcomeLabel.startsWith('Win_1:')) {
      const lvl = Math.max(1, Math.min(TP_COUNT, hitTP || partial.runnerLevel));
      return {
        exitPrice: resolveTpPriceForSetup(setup, slMode, effectiveSlPrice, lvl),
        exitReason: `TP${lvl} ✓ (+${rResult}R)`,
      };
    }
    return {
      exitPrice: setup.entryPrice,
      exitReason: `TP1 ✓ → برگشت به SL/BE (+${rResult}R)`,
    };
  }
  // scale_out_be
  if (hitTP >= TP_COUNT) {
    return {
      exitPrice: resolveTpPriceForSetup(setup, slMode, effectiveSlPrice, TP_COUNT),
      exitReason: `TP${TP_COUNT} ✓ (+${rResult}R)`,
    };
  }
  if (hitTP >= 2) {
    return {
      exitPrice: resolveTpPriceForSetup(setup, slMode, effectiveSlPrice, hitTP - 1),
      exitReason: `TP${hitTP} ✓ → برگشت به SL/BE (+${rResult}R)`,
    };
  }
  if (hitTP === 1) {
    return {
      exitPrice: setup.entryPrice,
      exitReason: `TP1 ✓ → برگشت به SL/BE (+${rResult}R)`,
    };
  }
  return { exitPrice: effectiveSlPrice, exitReason: 'SL (-1R)' };
}

export function evaluateTradeWithExitModel(
  setup: SimulatedTradeSetup,
  slMode: StopLossMode,
  exitModel: ExitStrategyModel,
  matchedRule?: ZoneFilterRule | null
): EvaluatedTradeExecution {
  const modeRes = setup.slModes?.[slMode];
  const effectiveSlPrice = modeRes ? modeRes.slPrice : setup.slPrice;
  const resolved = resolveEffectiveRForExitModel(setup, exitModel, slMode);
  const effectiveSlPips = modeRes
    ? modeRes.riskPips
    : resolved.riskPips || setup.riskPips || 5;
  const isClosed = resolved.effectiveIsClosed;
  const rResult = resolved.effectiveR;
  const rawExitTimeMs = resolved.effectiveExitTimeMs || (isClosed ? setup.exitTimeMs ?? 0 : 0);
  const exitTimeMs =
    isClosed && rawExitTimeMs > 0 && rawExitTimeMs >= setup.entryTimeMs
      ? rawExitTimeMs
      : 0;

  let outcome: EvaluatedTradeExecution['outcome'];
  if (!isClosed) {
    outcome = 'open';
  } else if (Math.abs(rResult) <= 1e-6) {
    outcome = 'be';
  } else if (rResult > 1e-6) {
    outcome = 'win';
  } else {
    outcome = 'loss';
  }

  const { exitPrice, exitReason } = resolveExitPriceAndReason({
    setup,
    slMode,
    exitModel,
    effectiveSlPrice,
    isClosed,
    rResult,
    hitTP: resolved.hitTP,
    outcomeLabel: resolved.outcomeLabel,
  });

  const { activeTpLevels, maxTargetR } = getActiveTpConfigForExitModel(exitModel);

  return {
    slMode,
    exitModel,
    rResult,
    outcome,
    isClosed,
    exitReason,
    exitPrice,
    exitTimeMs,
    effectiveSlPrice,
    effectiveSlPips,
    maeR: resolved.maeR,
    hitTP: resolved.hitTP,
    outcomeLabel: resolved.outcomeLabel,
    activeTpLevels,
    maxTargetR,
    matchedRuleId: matchedRule?.id,
    matchedRuleLabel: matchedRule?.label,
  };
}
