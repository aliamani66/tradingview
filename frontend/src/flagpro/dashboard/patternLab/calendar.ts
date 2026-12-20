import type { ResearchProfile } from './profile';

export type ScheduleStatus =
  | 'insufficient_history'
  | 'inner_only'
  | 'single_oos_step'
  | 'sufficient_for_method';

export interface WalkForwardStepWindow {
  readonly stepIndex: number;
  readonly discoveryStartMs: number;
  readonly discoveryEndMs: number;
  readonly innerStartMs: number;
  readonly innerEndMs: number;
  readonly oosStartMs: number;
  readonly oosEndMs: number;
}

export interface TodayBasketWindow {
  readonly discoveryStartMs: number;
  readonly discoveryEndMs: number;
  readonly innerStartMs: number;
  readonly innerEndMs: number;
}

export interface ScheduleRemainder {
  readonly startMs: number;
  readonly endMs: number;
}

export interface PatternLabSchedule {
  readonly originMs: number;
  readonly researchEndMs: number;
  readonly status: ScheduleStatus;
  readonly steps: readonly WalkForwardStepWindow[];
  readonly remainder: ScheduleRemainder | null;
  readonly todayWindow: TodayBasketWindow | null;
}

/**
 * Add (or subtract) calendar months in UTC from originMs with end-of-month clamping.
 * Always compute boundaries directly from originMs to prevent cumulative day drift (e.g. Jan 31 -> Feb 28/29 -> Mar 31).
 */
export function addUtcMonthsClamped(originMs: number, deltaMonths: number): number {
  const base = new Date(originMs);
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();
  const hour = base.getUTCHours();
  const minute = base.getUTCMinutes();
  const second = base.getUTCSeconds();
  const ms = base.getUTCMilliseconds();

  const totalMonths = year * 12 + month + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTarget);

  return Date.UTC(targetYear, targetMonth, clampedDay, hour, minute, second, ms);
}

/**
 * Build deterministic raw anchored UTC walk-forward boundaries per spec §3.
 * Purge margin `h` is NOT applied here; PL-04 applies it exactly once when slicing.
 */
export function buildSchedule(params: {
  originMs: number;
  researchEndMs: number;
  profile: Pick<ResearchProfile, 'anchorMonths' | 'confirmMonths' | 'stepMonths'>;
}): PatternLabSchedule {
  const { originMs, researchEndMs, profile } = params;
  const { anchorMonths, confirmMonths, stepMonths } = profile;

  const firstOosStartMs = addUtcMonthsClamped(originMs, anchorMonths);
  if (!(researchEndMs > originMs) || researchEndMs < firstOosStartMs) {
    return {
      originMs,
      researchEndMs,
      status: 'insufficient_history',
      steps: [],
      remainder: null,
      todayWindow: null,
    };
  }

  const steps: WalkForwardStepWindow[] = [];
  let k = 0;
  let remainder: ScheduleRemainder | null = null;

  while (true) {
    const trainEndMonths = anchorMonths + k * stepMonths;
    const discoveryEndMonths = trainEndMonths - confirmMonths;
    const oosEndMonths = trainEndMonths + stepMonths;

    const innerStartMs = addUtcMonthsClamped(originMs, discoveryEndMonths);
    const oosStartMs = addUtcMonthsClamped(originMs, trainEndMonths);
    const oosEndMs = addUtcMonthsClamped(originMs, oosEndMonths);

    if (oosEndMs <= researchEndMs) {
      steps.push({
        stepIndex: k,
        discoveryStartMs: originMs,
        discoveryEndMs: innerStartMs,
        innerStartMs,
        innerEndMs: oosStartMs,
        oosStartMs,
        oosEndMs,
      });
      k += 1;
      continue;
    }

    if (oosStartMs < researchEndMs) {
      remainder = { startMs: oosStartMs, endMs: researchEndMs };
    }
    break;
  }

  const todayInnerStartMs = addUtcMonthsClamped(researchEndMs, -confirmMonths);
  const todayWindow: TodayBasketWindow = {
    discoveryStartMs: originMs,
    discoveryEndMs: todayInnerStartMs,
    innerStartMs: todayInnerStartMs,
    innerEndMs: researchEndMs,
  };

  const status: ScheduleStatus =
    steps.length >= 2
      ? 'sufficient_for_method'
      : steps.length === 1
        ? 'single_oos_step'
        : 'inner_only';

  return {
    originMs,
    researchEndMs,
    status,
    steps,
    remainder,
    todayWindow,
  };
}
