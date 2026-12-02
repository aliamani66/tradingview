export interface EquityDateTick {
  index: number;
  x: number;
  label: string;
  align: 'left' | 'center' | 'right';
}

const THREE_DAYS_MS = 3 * 86_400_000;

/** Formats a UTC epoch timestamp as `YYYY-MM-DD HH:mm` (returns empty string if invalid). */
export function formatEquityDateTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  return new Date(timestampMs).toISOString().slice(0, 16).replace('T', ' ');
}

/** Formats an X-axis tick date label concisely based on the total curve time span. */
export function formatEquityAxisLabel(timestampMs: number, spanMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const iso = new Date(timestampMs).toISOString();
  if (spanMs <= THREE_DAYS_MS) {
    return iso.slice(5, 16).replace('T', ' ');
  }
  return iso.slice(0, 10);
}

/** Computes the `[minTs, maxTs, spanMs]` extent across points with valid positive timestamps. */
export function getEquityTimeSpan(points: ReadonlyArray<{ timestampMs: number }>): {
  minTs: number;
  maxTs: number;
  spanMs: number;
} {
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    const ts = p.timestampMs;
    if (Number.isFinite(ts) && ts > 0) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }
  }
  if (!Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return { minTs: 0, maxTs: 0, spanMs: 0 };
  }
  return { minTs, maxTs, spanMs: Math.max(0, maxTs - minTs) };
}

/** Builds non-overlapping X-axis date ticks anchored to point indices across the plot width. */
export function buildEquityDateTicks(params: {
  points: ReadonlyArray<{ timestampMs: number }>;
  padL: number;
  plotW: number;
  minGapPx?: number;
}): EquityDateTick[] {
  const { points, padL, plotW, minGapPx = 105 } = params;
  const n = points.length;
  if (n < 2 || plotW < 60) return [];

  const { spanMs } = getEquityTimeSpan(points);
  const toX = (idx: number) => padL + (idx / (n - 1)) * plotW;
  const endX = padL + plotW;
  const safeGap = Math.max(85, minGapPx);
  const desiredSlots = Math.max(2, Math.min(8, Math.floor(plotW / safeGap) + 1));

  const candidateIndices = new Set<number>([0, n - 1]);
  for (let s = 1; s < desiredSlots - 1; s++) {
    candidateIndices.add(Math.round((s * (n - 1)) / (desiredSlots - 1)));
  }

  const sorted = [...candidateIndices].sort((a, b) => a - b);
  const ticks: EquityDateTick[] = [];
  let prevX = Number.NEGATIVE_INFINITY;

  for (const idx of sorted) {
    const ts = points[idx]?.timestampMs ?? 0;
    const label = formatEquityAxisLabel(ts, spanMs);
    if (!label) continue;

    const x = toX(idx);
    const isFirst = idx === 0;
    const isLast = idx === n - 1;

    if (!isFirst && !isLast) {
      if (x - prevX < safeGap || endX - x < safeGap) continue;
    } else if (isLast && x - prevX < (ticks.length === 1 ? 145 : safeGap)) {
      continue;
    }

    ticks.push({
      index: idx,
      x,
      label,
      align: isFirst ? 'left' : isLast ? 'right' : 'center',
    });
    prevX = x;
  }

  return ticks;
}
