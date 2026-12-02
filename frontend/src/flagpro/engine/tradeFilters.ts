import {
  FLAGPRO_TF_LABELS,
  FlagProSettings,
  FlagProTimeframe,
} from '../types';

/**
 * Master switch for the kings-only lock and the anti-SL trade filters. Off for now: the kings will be
 * picked from the dashboard's measured win rates, not from the old hard-coded list, so until then every
 * entered trade counts whatever the saved settings say.
 */
export const TRADE_FILTERS_ACTIVE = false;

/**
 * Normalizes `Origin(...)` aliases to canonical `OInner` for MT5 Golden Kings & Toxic Chain matching,
 * so `Origin(H1)-BU` and `OInner-BU` match identically!
 */
export function canonicalizeRoleForFilter(roleTag: string): string {
  return roleTag
    .replace(/S-Origin(\([^)]*\))?/g, 'S-OInner')
    .replace(/Origin(\([^)]*\))?/g, 'OInner');
}

export function isSingleLSPattern(roleTag: string): boolean {
  const c = canonicalizeRoleForFilter(roleTag);
  return c === 'LS-BE' || c === 'LS-BU';
}

export function isNightSessionHour(entryTimeMs: number): boolean {
  if (entryTimeMs <= 0) return false;
  const h = new Date(entryTimeMs).getUTCHours();
  return h >= 22 || h <= 3;
}

export function isPreLondonHour(entryTimeMs: number): boolean {
  if (entryTimeMs <= 0) return false;
  return new Date(entryTimeMs).getUTCHours() === 7;
}

export function isToxicPattern(roleTag: string): boolean {
  const c = canonicalizeRoleForFilter(roleTag);
  return (
    c.includes('LS-BE > RS-BE') ||
    c.includes('LS-BU > RS-BU') ||
    c.includes('LS-BE > OInner-BE > RS-BE') ||
    c.includes('LS-BE > OInner-BU > RS-BU') ||
    c.includes('LS-BU > OInner-BU > RS-BU')
  );
}

export function isPureNoiseFlag(roleTag: string): boolean {
  const c = canonicalizeRoleForFilter(roleTag);
  return c === 'Flag' || c === 'Flag-BE' || c === 'Flag-BU';
}

export function isRewardLessThanFriction(
  riskPips: number,
  settings: FlagProSettings
): boolean {
  if (!settings.filterLowRewardVsFriction) return false;
  if (riskPips <= 0) return false;
  const commInPips = settings.brokerCommissionPerLot / 10.0;
  const totalFrictionPips = settings.estimatedSpreadPips + commInPips;
  const minRequiredPips = totalFrictionPips * settings.minNetProfitRatioTP1;
  return riskPips <= minRequiredPips;
}

/**
 * Formats picked Golden King keys into CSV tokens for `settings.allowedKingsCsv`.
 * Supports new `nodeTypeKey` format (no `|`, e.g. `"M5 Origin(H4) BU"`) as well as
 * legacy `"TF | Role"` format (`"Role|TF"`).
 */
export function formatPickedKingsCsv(keys: string[]): string {
  return keys
    .map((raw) => {
      const k = raw.trim();
      if (!k) return '';
      if (k.includes('|')) {
        const parts = k.split('|').map((s) => s.trim());
        if (parts.length === 2 && parts[0] && parts[1]) {
          return `${parts[1]}|${parts[0]}`;
        }
      }
      return k;
    })
    .filter(Boolean)
    .join(', ');
}

/** Splits a comma-separated list without breaking commas inside `(...)` or `[...]`. */
function splitTopLevelCsv(csv: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    else if (ch === ',' && depth === 0) {
      const seg = csv.slice(start, i).trim();
      if (seg) tokens.push(seg);
      start = i + 1;
    }
  }
  const tail = csv.slice(start).trim();
  if (tail) tokens.push(tail);
  return tokens;
}

export function isQualifiedGoldenKing(
  tf: FlagProTimeframe,
  rawRole: string,
  settings: FlagProSettings,
  nodeTypeKey?: string
): boolean {
  const role = canonicalizeRoleForFilter(rawRole);
  const tfLabel = FLAGPRO_TF_LABELS[tf];
  const customCsv = (settings.allowedKingsCsv || '').trim();
  if (customCsv.length > 0) {
    const rawTokens = splitTopLevelCsv(customCsv);
    const exactKey = (nodeTypeKey || '').trim();
    if (exactKey && rawTokens.includes(exactKey)) return true;
    const rawTrimmed = rawRole.trim();
    if (rawTrimmed && rawTokens.includes(rawTrimmed)) return true;
    const tokens = rawTokens.map((s) => canonicalizeRoleForFilter(s));
    const k1 = `${role}|${tfLabel}`;
    const k2 = `${role} [${tfLabel}]`;
    return tokens.includes(k1) || tokens.includes(k2) || tokens.includes(role);
  }

  if (tf === '15m') {
    if (!settings.enableKingsM15) return false;
    return role === 'S-OInner' || role.startsWith('S-OInner-');
  }
  if (tf === '5m') {
    if (!settings.enableKingsM5) return false;
    return (
      role === 'Flag-BE' ||
      role === 'Flag-BU' ||
      role === 'LS-BE > OInner-BE > RS-BE' ||
      role === 'OInner-BE' ||
      role === 'OInner-BE > RS-BU' ||
      role === 'OInner-BU' ||
      role === 'OInner-BU > RS-BE' ||
      role === 'OInner-BU > RS-BU'
    );
  }
  if (tf === '1m') {
    if (!settings.enableKingsM1) return false;
    return (
      role === 'Flag-BE' ||
      role === 'Flag-BU' ||
      role === 'OInner-BE' ||
      role === 'OInner-BE > RS-BE' ||
      role === 'OInner-BE > RS-BU' ||
      role === 'OInner-BU' ||
      role === 'OInner-BU > RS-BE' ||
      role === 'OInner-BU > RS-BU' ||
      role === 'RS-BE' ||
      role === 'RS-BU' ||
      role === 'S-RS' ||
      role.startsWith('S-RS-')
    );
  }
  return false;
}

export function calculateSmartSetupScore(
  rawRoleTag: string,
  entryTimeMs: number,
  riskPips: number
): number {
  const roleTag = canonicalizeRoleForFilter(rawRoleTag);
  let baseScore = 60;
  if (roleTag === 'RS-BU') baseScore = 95;
  else if (roleTag === 'OInner-BE > RS-BU') baseScore = 92;
  else if (roleTag === 'OInner-BU > RS-BU') baseScore = 90;
  else if (roleTag === 'RS-BE') baseScore = 88;
  else if (roleTag === 'OInner-BU') baseScore = 85;
  else if (roleTag === 'OInner-BE') baseScore = 82;
  else if (roleTag === 'OInner-BU > RS-BE') baseScore = 82;
  else if (roleTag.startsWith('S-')) baseScore = 55;
  else baseScore = 50;

  let sessionMod = 0;
  if (entryTimeMs > 0) {
    const h = new Date(entryTimeMs).getUTCHours();
    if (h >= 10 && h <= 19) sessionMod = 5;
    else if (h >= 22 || h <= 3) sessionMod = -20;
  }

  const frictionMod = riskPips < 2.0 ? -15 : riskPips >= 4.0 ? 5 : 0;
  return Math.max(0, Math.min(100, baseScore + sessionMod + frictionMod));
}

export function evaluateSetupFilterRejection(
  roleTag: string,
  entryTimeMs: number,
  riskPips: number,
  settings: FlagProSettings
): string | null {
  if (!TRADE_FILTERS_ACTIVE) return null;
  if (isRewardLessThanFriction(riskPips, settings)) {
    return 'فیلتر اصطکاک (سود TP1 کمتر از کمیسیون و اسپرد)';
  }
  if (settings.filterSingleLS && isSingleLSPattern(roleTag)) {
    return 'فیلتر باکس منفرد LS بدون تلاقی';
  }
  if (settings.filterToxicPatterns && isToxicPattern(roleTag)) {
    return 'فیلتر زنجیره سمی و فرسایشی';
  }
  if (
    entryTimeMs > 0 &&
    settings.filterNightHours &&
    isNightSessionHour(entryTimeMs)
  ) {
    return 'فیلتر ساعات شبانه (۲۲ تا ۰۴)';
  }
  if (
    entryTimeMs > 0 &&
    settings.filterPreLondonHunt &&
    isPreLondonHour(entryTimeMs)
  ) {
    return 'فیلتر ساعت ۰۷:۰۰ قبل از لندن';
  }
  if (settings.filterPureFlags && isPureNoiseFlag(roleTag)) {
    return 'فیلتر فلگ ساده بدون تاییدیه';
  }
  return null;
}
