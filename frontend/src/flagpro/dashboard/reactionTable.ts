import { SimulatedTradeSetup, StopLossMode } from '../types';

/** Buckets with fewer samples than this get a marker, never removed (owner decision). */
export const REACTION_LOW_SAMPLE_MIN = 10;

export interface ReactionRow {
  featureId: string;
  featureLabel: string;
  valueKey: string;
  valueLabel: string;
  /** Closed trades under the chosen stop type (open trades excluded) */
  samples: number;
  /** Trades whose fixed track hit TP1 (+1R) before the stop */
  reactions: number;
  reactionPct: number;
  /** reactionPct - overall baseline pct */
  deltaFromMeanPct: number;
  recentSamples: number;
  recentReactions: number;
  recentPct: number;
  lowSample: boolean;
}

export interface ReactionTableResult {
  slMode: StopLossMode;
  totalSamples: number;
  overallReactions: number;
  overallPct: number;
  minTimeMs: number;
  maxTimeMs: number;
  /** start of the last 30% of the time span */
  splitAtMs: number;
  rows: ReactionRow[];
}

type ValueFn = (t: SimulatedTradeSetup) => { key: string; label: string };

const MTF_LABELS: Record<string, { key: string; label: string }> = {
  aligned: { key: 'aligned', label: '✅ هم‌جهت با گره مادر' },
  counter: { key: 'counter', label: '⚠️ خلاف جهت گره مادر' },
  mixed: { key: 'mixed', label: '🔀 ترکیبی (Mixed)' },
  standalone: { key: 'standalone', label: '▫️ مستقل' },
};

function swapGenValue(t: SimulatedTradeSetup) {
  const gen = t.passport?.swapGeneration ?? t.identity?.swapGeneration ?? 0;
  if (gen === 0) return { key: 'g0', label: 'نسل ۰ (G0)' };
  if (gen === 1) return { key: 'g1', label: 'نسل ۱ (G1)' };
  if (gen === 2) return { key: 'g2', label: 'نسل ۲ (G2)' };
  return { key: 'g3plus', label: 'نسل ۳+ (G3+)' };
}

/** Fixed node-size buckets by risk pips (owner rule: a few fixed buckets). */
function sizeValue(t: SimulatedTradeSetup) {
  const pips = t.riskPips;
  if (pips < 30) return { key: 'xs', label: 'کوچک (<30 پیپ)' };
  if (pips < 80) return { key: 's', label: 'متوسط (۳۰–۸۰)' };
  if (pips < 200) return { key: 'm', label: 'بزرگ (۸۰–۲۰۰)' };
  return { key: 'l', label: 'بسیار بزرگ (≥۲۰۰)' };
}

function sessionValue(t: SimulatedTradeSetup) {
  const h = new Date(t.entryTimeMs).getUTCHours();
  if (h < 7) return { key: 'asia', label: 'آسیا (۰۰–۰۷ UTC)' };
  if (h < 13) return { key: 'london', label: 'لندن (۰۷–۱۳)' };
  if (h < 17) return { key: 'overlap', label: 'هم‌پوشانی لندن/نیویورک (۱۳–۱۷)' };
  if (h < 21) return { key: 'ny', label: 'نیویورک (۱۷–۲۱)' };
  return { key: 'quiet', label: 'آرام (۲۱–۲۴)' };
}

function waitValue(t: SimulatedTradeSetup) {
  const bars = t.waitBarsToEntry;
  if (bars <= 1) return { key: 'w0', label: 'فوری (≤۱ کندل)' };
  if (bars <= 5) return { key: 'w1', label: '۲–۵ کندل' };
  if (bars <= 20) return { key: 'w2', label: '۶–۲۰ کندل' };
  return { key: 'w3', label: 'بیش از ۲۰ کندل' };
}

/** Feature dimensions, reusing the bucket keys of the chains tab where they exist. */
const FEATURES: Array<{ id: string; label: string; fn: ValueFn }> = [
  {
    id: 'nodeType',
    label: 'نوع گره',
    fn: (t) => {
      const key = t.nodeTypeKey || `${t.tfTag} ${t.conciseRole}`;
      return { key, label: t.nodeName || key };
    },
  },
  { id: 'tf', label: 'تایم‌فریم گره', fn: (t) => ({ key: t.tfTag, label: t.tfTag }) },
  { id: 'role', label: 'نقش', fn: (t) => ({ key: t.conciseRole, label: t.conciseRole }) },
  {
    id: 'dir',
    label: 'جهت',
    fn: (t) => ({ key: t.isBuy ? 'buy' : 'sell', label: t.isBuy ? 'صعودی (BUY)' : 'نزولی (SELL)' }),
  },
  {
    id: 'mtf',
    label: 'هم‌جهتی با گره مادر',
    fn: (t) => MTF_LABELS[t.passport?.mtfAlignment ?? 'standalone'],
  },
  { id: 'swapGen', label: 'نسل سواپ', fn: swapGenValue },
  {
    id: 'anchorTf',
    label: 'پیوت لنگر (Anchor IP)',
    fn: (t) => {
      const tf = t.passport?.anchorIp?.tfLabel || t.identity?.originRefTfTag || t.originSourceTfTag || '—';
      return { key: tf, label: tf === '—' ? 'بدون پیوت لنگر' : tf };
    },
  },
  { id: 'session', label: 'سشن / ساعت', fn: sessionValue },
  { id: 'size', label: 'اندازهٔ گره', fn: sizeValue },
  { id: 'wait', label: 'زمان انتظار تا ورود', fn: waitValue },
];

function pct(n: number, d: number): number {
  return d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0;
}

/**
 * Pure reaction-probability table (W-01): per feature value, how often price reached
 * +1R (TP1 of the fixed track) before the chosen stop, overall and within the last
 * 30% of the time span. Engine untouched; open trades excluded from the denominator.
 */
export function buildReactionTable(
  trades: SimulatedTradeSetup[],
  slMode: StopLossMode
): ReactionTableResult {
  const closed: SimulatedTradeSetup[] = [];
  let minTimeMs = Infinity;
  let maxTimeMs = -Infinity;
  for (const t of trades) {
    const oc = t.slModes?.[slMode];
    if (!oc || !oc.isClosed) continue; // open trades never enter the denominator
    const time = Number.isFinite(t.entryTimeMs) ? t.entryTimeMs : t.exitTimeMs;
    closed.push(t);
    if (time < minTimeMs) minTimeMs = time;
    if (time > maxTimeMs) maxTimeMs = time;
  }

  const totalSamples = closed.length;
  const overallReactions = closed.filter((t) => (t.slModes[slMode]?.hitTP ?? 0) >= 1).length;
  const overallPct = pct(overallReactions, totalSamples);
  const splitAtMs =
    maxTimeMs > minTimeMs ? minTimeMs + 0.7 * (maxTimeMs - minTimeMs) : minTimeMs;

  const rows: ReactionRow[] = [];
  for (const f of FEATURES) {
    const groups = new Map<string, { label: string; list: SimulatedTradeSetup[] }>();
    for (const t of closed) {
      const { key, label } = f.fn(t);
      const g = groups.get(key);
      if (g) g.list.push(t);
      else groups.set(key, { label, list: [t] });
    }
    const featureRows: ReactionRow[] = [];
    for (const [valueKey, g] of groups) {
      const samples = g.list.length;
      let reactions = 0;
      let recentSamples = 0;
      let recentReactions = 0;
      for (const t of g.list) {
        const reacted = (t.slModes[slMode]?.hitTP ?? 0) >= 1;
        if (reacted) reactions++;
        const time = Number.isFinite(t.entryTimeMs) ? t.entryTimeMs : t.exitTimeMs;
        if (time >= splitAtMs) {
          recentSamples++;
          if (reacted) recentReactions++;
        }
      }
      const reactionPct = pct(reactions, samples);
      featureRows.push({
        featureId: f.id,
        featureLabel: f.label,
        valueKey,
        valueLabel: g.label,
        samples,
        reactions,
        reactionPct,
        deltaFromMeanPct: Number((reactionPct - overallPct).toFixed(1)),
        recentSamples,
        recentReactions,
        recentPct: pct(recentReactions, recentSamples),
        lowSample: samples < REACTION_LOW_SAMPLE_MIN,
      });
    }
    // default sort: distance from the overall mean
    featureRows.sort(
      (a, b) =>
        Math.abs(b.deltaFromMeanPct) - Math.abs(a.deltaFromMeanPct) ||
        b.samples - a.samples
    );
    rows.push(...featureRows);
  }

  return {
    slMode,
    totalSamples,
    overallReactions,
    overallPct,
    minTimeMs: Number.isFinite(minTimeMs) ? minTimeMs : 0,
    maxTimeMs: Number.isFinite(maxTimeMs) ? maxTimeMs : 0,
    splitAtMs,
    rows,
  };
}
