import type { Candle } from '../../types/chart';
import type { FlagProSettings } from '../types';
import type { HtfSeedMap } from './asOfSlicer';
import type { HtfAlignment } from './htfBuilder';

/**
 * Denylist of settings proven NOT to affect structural `labels_only` pipeline output
 * (verified via codebase search across pipeline/boxDetector/flagNaming/chain/mouth/edgeBreak/boxExtension/reaction/independentPivots).
 * ALL other settings (including enableRS, enableDP, enableSwap, backwardExtension, zigzag, timeframes, zoneLock, etc.)
 * stay inside the warm-up cache key so no structural setting change can ever hit a stale cache.
 */
export const TRADE_ONLY_WARMUP_DENYLIST = new Set<string>([
  'slFixedPips',
  'slAtrPeriod',
  'slAtrMultiplier',
  'slBoxPercent',
  'slMinPips',
  'slMaxPips',
  'limitExpirationBars',
  'brokerCommissionPerLot',
  'estimatedSpreadPips',
  'slMode',
  'exitModel',
  'showRtpLines',
  'showEngulfLabels',
]);

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** FNV-1a 64-bit hash over UTF-16 code units, returned as 16-char lowercase hex. */
function fnv1a64UpdateStr(h: bigint, s: string): bigint {
  let hash = h;
  for (let i = 0; i < s.length; i++) {
    hash ^= BigInt(s.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash;
}

const FNV_OFFSET = 0xcbf29ce484222325n;

function fnv1a64UpdateNum(h: bigint, n: number): bigint {
  return fnv1a64UpdateStr(h, `${n},`);
}

function toHex64(h: bigint): string {
  return BigInt.asUintN(64, h).toString(16).padStart(16, '0');
}

/**
 * Returns a copy of `settings` with ONLY proven trade-only fields removed.
 * Every structural toggle (enableRS, enableDP, enableSwap, backwardExtension, etc.) is kept.
 */
export function extractStructuralSettingsForWarmup(
  settings: FlagProSettings,
): Partial<FlagProSettings> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings as unknown as Record<string, unknown>)) {
    if (!TRADE_ONLY_WARMUP_DENYLIST.has(k)) {
      out[k] = v;
    }
  }
  return out as Partial<FlagProSettings>;
}

/** Deterministic FNV-1a 64-bit digest over warm-up 1m OHLC bars plus optional HTF seed bars. */
export function computeM1WindowDigest(
  m1WarmupSlice: Candle[],
  seedHtf?: HtfSeedMap,
): string {
  let h = FNV_OFFSET;
  h = fnv1a64UpdateNum(h, m1WarmupSlice.length);
  for (let i = 0; i < m1WarmupSlice.length; i++) {
    const c = m1WarmupSlice[i];
    h = fnv1a64UpdateNum(h, c.timestamp);
    h = fnv1a64UpdateNum(h, c.open);
    h = fnv1a64UpdateNum(h, c.high);
    h = fnv1a64UpdateNum(h, c.low);
    h = fnv1a64UpdateNum(h, c.close);
  }
  if (seedHtf) {
    const tfs = Object.keys(seedHtf).sort();
    h = fnv1a64UpdateStr(h, `|S:${tfs.length}|`);
    for (const tf of tfs) {
      const bars = seedHtf[tf as keyof HtfSeedMap] ?? [];
      h = fnv1a64UpdateStr(h, `${tf}:${bars.length};`);
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        h = fnv1a64UpdateNum(h, b.timestamp);
        h = fnv1a64UpdateNum(h, b.open);
        h = fnv1a64UpdateNum(h, b.high);
        h = fnv1a64UpdateNum(h, b.low);
        h = fnv1a64UpdateNum(h, b.close);
      }
    }
  }
  return toHex64(h);
}

export function buildWarmupCacheKey(params: {
  engineVersion: number;
  symbol: string;
  fromMs: number;
  warmupMs: number;
  stepSec: number;
  htfAlignment: HtfAlignment;
  pointSize: number;
  digits: number;
  settings: FlagProSettings;
  m1WarmupSlice: Candle[];
  seedHtf?: HtfSeedMap;
}): string {
  const m1Digest = computeM1WindowDigest(params.m1WarmupSlice, params.seedHtf);
  const structuralJson = stableStringify(extractStructuralSettingsForWarmup(params.settings));
  const structuralHash = toHex64(fnv1a64UpdateStr(FNV_OFFSET, structuralJson));
  const sym = params.symbol.toUpperCase().replace(/[^A-Z0-9._-]/g, '');
  return `warmup_${params.engineVersion}_${sym}_${params.fromMs}_${params.warmupMs}_${params.stepSec}_${params.htfAlignment}_${params.pointSize}_${params.digits}_${m1Digest}_${structuralHash}`;
}
