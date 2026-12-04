/**
 * Normalizes a monetary value to the nearest whole dollar integer (never returns `-0`).
 */
export function roundWholeDollar(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

/**
 * Formats a dollar / monetary amount without decimal places (whole dollars only),
 * e.g. `+$2031`, `-$877`, `$2131`, `$0`.
 */
export function formatWholeDollar(
  value: number | null | undefined,
  opts?: { signed?: boolean; symbol?: string; fallback?: string }
): string {
  const symbol = opts?.symbol ?? '$';
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return opts?.fallback ?? `${symbol}0`;
  }
  const intVal = roundWholeDollar(value);
  const absInt = Math.abs(intVal);
  if (intVal < 0) return `-${symbol}${absInt}`;
  if (opts?.signed) return `+${symbol}${absInt}`;
  return `${symbol}${absInt}`;
}
