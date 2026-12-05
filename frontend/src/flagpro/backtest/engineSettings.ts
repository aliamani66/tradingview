export interface BacktestEngineSettings {
  workerMode: 'auto' | 'manual';
  manualWorkers: number;
  chunkDays: number;
  interChunkCooldownMs: number;
  warnBeforeUnload: boolean;
  autoOpenOnComplete: boolean;
}

const STORAGE_KEY = 'flagpro_backtest_engine_settings_v1';

export const DEFAULT_ENGINE_SETTINGS: BacktestEngineSettings = {
  workerMode: 'auto',
  manualWorkers: 4,
  chunkDays: 14,
  interChunkCooldownMs: 150,
  warnBeforeUnload: true,
  autoOpenOnComplete: false,
};

export interface CpuAdvisorInfo {
  detectedCores: number;
  recommendedWorkers: number;
  maxAllowedWorkers: number;
  reasonFa: string;
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Detects device logical CPU cores and computes a Firefox-safe worker recommendation. */
export function detectCpuAdvisor(coresOverride?: number): CpuAdvisorInfo {
  const rawNav =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const detectedCores = clampInt(
    coresOverride !== undefined ? coresOverride : rawNav,
    1,
    128,
    4,
  );
  let recommendedWorkers = 1;
  if (detectedCores <= 2) {
    recommendedWorkers = 1;
  } else if (detectedCores <= 4) {
    recommendedWorkers = detectedCores - 1;
  } else if (detectedCores <= 8) {
    recommendedWorkers = Math.max(2, detectedCores - 2);
  } else if (detectedCores <= 16) {
    recommendedWorkers = Math.min(8, Math.floor(detectedCores * 0.6));
  } else {
    recommendedWorkers = 8;
  }

  const reasonFa =
    detectedCores > 16
      ? `از ${detectedCores} هسته شناسایی‌شده، حداکثر ۸ کارگر برای جلوگیری از پرشدن رم مرورگر پیشنهاد می‌شود.`
      : `بر اساس ${detectedCores} هستهٔ پردازنده، ${recommendedWorkers} کارگر هم‌زمان تعادل سرعت و مصرف رم را حفظ می‌کند.`;

  return {
    detectedCores,
    recommendedWorkers,
    maxAllowedWorkers: detectedCores,
    reasonFa,
  };
}

/** Resolves effective worker count from Auto/Manual settings, clamped to device CPU cores. */
export function resolveEffectiveWorkers(
  settings: BacktestEngineSettings,
  coresOverride?: number,
): number {
  const advisor = detectCpuAdvisor(coresOverride);
  if (settings.workerMode === 'manual') {
    return clampInt(
      settings.manualWorkers,
      1,
      advisor.maxAllowedWorkers,
      advisor.recommendedWorkers,
    );
  }
  return advisor.recommendedWorkers;
}

export interface ChunkLoadEstimate {
  chunksTotal: number;
  approxBarsPerChunk: number;
  riskLevel: 'light' | 'balanced' | 'heavy';
  labelFa: string;
}

/** Estimates chunk count, bar volume per chunk, and memory pressure risk for pre-flight display. */
export function estimateChunkLoad(p: {
  workers: number;
  chunkDays: number;
  stepSec: 60 | 300;
  totalSpanDays: number;
}): ChunkLoadEstimate {
  const chunkDays = clampInt(p.chunkDays, 1, 180, DEFAULT_ENGINE_SETTINGS.chunkDays);
  const workers = Math.max(1, Math.round(p.workers || 1));
  const spanDays = Math.max(1, p.totalSpanDays || 1);
  const chunksTotal = Math.max(1, Math.ceil(spanDays / chunkDays));
  const barsPerDay = p.stepSec === 300 ? 288 : 1440;
  const approxBarsPerChunk = chunkDays * barsPerDay;

  let riskLevel: 'light' | 'balanced' | 'heavy' = 'light';
  if (chunkDays > 90 || (chunkDays > 45 && workers > 8) || (chunkDays > 60 && p.stepSec === 60)) {
    riskLevel = 'heavy';
  } else if (chunkDays > 21 || workers > 8) {
    riskLevel = 'balanced';
  }

  const labelFa =
    riskLevel === 'heavy'
      ? 'فشار رم بالا — کوچک‌تر کردن دوره ذخیره (۷ تا ۱۴ روز) یا کاهش کارگرها پیشنهاد می‌شود'
      : riskLevel === 'balanced'
      ? 'متعادل — سرعت بالا با مصرف کنترل‌شده رم'
      : 'سبک و ایمن — مناسب برای اجراهای طولانی بدون هنگ مرورگر';

  return {
    chunksTotal,
    approxBarsPerChunk,
    riskLevel,
    labelFa,
  };
}

export function normalizeEngineSettings(raw: Partial<BacktestEngineSettings> | null | undefined): BacktestEngineSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const maxCores = detectCpuAdvisor().maxAllowedWorkers;
  return {
    workerMode: src.workerMode === 'manual' ? 'manual' : 'auto',
    manualWorkers: clampInt(
      src.manualWorkers,
      1,
      Math.max(1, maxCores),
      DEFAULT_ENGINE_SETTINGS.manualWorkers,
    ),
    chunkDays: clampInt(src.chunkDays, 1, 180, DEFAULT_ENGINE_SETTINGS.chunkDays),
    interChunkCooldownMs: clampInt(
      src.interChunkCooldownMs,
      0,
      2000,
      DEFAULT_ENGINE_SETTINGS.interChunkCooldownMs,
    ),
    warnBeforeUnload:
      typeof src.warnBeforeUnload === 'boolean'
        ? src.warnBeforeUnload
        : DEFAULT_ENGINE_SETTINGS.warnBeforeUnload,
    autoOpenOnComplete:
      typeof src.autoOpenOnComplete === 'boolean'
        ? src.autoOpenOnComplete
        : DEFAULT_ENGINE_SETTINGS.autoOpenOnComplete,
  };
}

export function loadEngineSettings(): BacktestEngineSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_ENGINE_SETTINGS };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ENGINE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<BacktestEngineSettings>;
    return normalizeEngineSettings(parsed);
  } catch {
    return { ...DEFAULT_ENGINE_SETTINGS };
  }
}

export function saveEngineSettings(s: BacktestEngineSettings): void {
  const clean = normalizeEngineSettings(s);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore quota / restricted storage
  }
}
