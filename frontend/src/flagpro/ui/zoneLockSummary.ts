import {
  DEFAULT_FLAGPRO_SETTINGS,
  ExitStrategyModel,
  FlagBoxItem,
  SimulatedTradeSetup,
  StopLossMode,
  ZoneFilterRule,
  ZoneLockApplyMode,
  ZoneLockSettings,
} from '../types';
import { utcHourToIranLabel } from '../dashboard/backtestAnalyzer';
import {
  EXIT_MODEL_SHORT_LABELS,
  NodeGroupingMode,
  nodeGroupKeyOf,
  nodeTypeKeyOf,
  roleFamilyFromParts,
} from '../dashboard/nodeTypeTable';
import {
  formatPureGenusFromExactKey,
  formatPureGenusKey,
  formatScaleGenusFromExactKey,
  formatScaleGenusKey,
} from '../engine/nodeIdentity';
import { buildZoneLockFromSelection } from '../engine/zoneLock';

export const SL_MODE_SHORT_LABELS_FA: Record<StopLossMode, string> = {
  fixed_pips: 'ثابت (پیپ)',
  atr_buffer: 'باکس + ATR',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};

export interface ZoneLockRuleSummaryModel {
  id: string;
  label: string;
  summary: string;
  slLabel: string | null;
  exitLabel: string;
}

export interface ZoneLockSummaryModel {
  lines: string[];
  rules: ZoneLockRuleSummaryModel[];
}

const SIDE_LABEL_FA: Record<ZoneLockSettings['side'], string> = {
  BUY: 'فقط خرید',
  SELL: 'فقط فروش',
  ALL: 'خرید و فروش',
};

/** Groups sorted UTC hours into labels; runs of three or more become "first تا last". */
export function describeHoursFa(hoursUtc: number[]): string {
  const hours = [...new Set(hoursUtc)].sort((a, b) => a - b);
  if (hours.length === 0) return 'همه ساعت‌ها';

  const parts: string[] = [];
  let runStart = hours[0];
  let runEnd = hours[0];
  const flushRun = () => {
    if (runEnd - runStart >= 2) {
      parts.push(`${utcHourToIranLabel(runStart)} تا ${utcHourToIranLabel(runEnd)}`);
    } else {
      for (let h = runStart; h <= runEnd; h++) parts.push(utcHourToIranLabel(h));
    }
  };
  for (let i = 1; i < hours.length; i++) {
    if (hours[i] === runEnd + 1) {
      runEnd = hours[i];
    } else {
      flushRun();
      runStart = hours[i];
      runEnd = hours[i];
    }
  }
  flushRun();
  return parts.join('، ');
}

/** Labels of the two zone-lock apply modes, as shown in the FlagPro panel (M-06). */
export const ZONE_LOCK_APPLY_MODE_LABELS_FA: Record<ZoneLockApplyMode, string> = {
  reset: 'پاک کردن قبلی‌ها',
  keep: 'نگه داشتن قبلی‌ها',
};

export function describeContextFiltersFa(
  f: Pick<ZoneFilterRule, 'minRoomToWallR' | 'trendFilter' | 'requireLaunchedFromHtf' | 'forbidSharpSpike' | 'requiredMotif' | 'patternRule'>
): string {
  const parts: string[] = [];
  if (f.patternRule) {
    const r=f.patternRule;
    parts.push('شرط ساختاری '+(r.exactNodeTypeKey || r.nodeRoles?.join(' + ') || 'مشترک'));
    if (r.ancestors?.length) parts.push(r.ancestors.length+' گام نسب');
    if (r.nestedParents?.length) parts.push('والد '+r.nestedParents.map(p=>p.tfTag).join('، '));
    if (r.context) parts.push('زمینه '+Object.keys(r.context).join('، '));
  }
  if (f.requiredMotif?.labelFa) parts.push(`زنجیره: ${f.requiredMotif.labelFa}`);
  if (typeof f.minRoomToWallR === 'number' && f.minRoomToWallR > 0) {
    parts.push(`فضا≥${f.minRoomToWallR}R`);
  }
  if (f.trendFilter === 'aligned_only') parts.push('هم‌جهت موج');
  else if (f.trendFilter === 'no_counter') parts.push('بدون خلاف‌موج');
  if (f.requireLaunchedFromHtf) parts.push('خاستگاه HTF');
  if (f.forbidSharpSpike) parts.push('بدون اسپایک');
  return parts.join(' · ');
}

/**
 * Lines for the lock card, in order: zones, timeframes, hours (Iran time), side, exit model, source,
 * and the apply mode when given.
 */
export function describeZoneLockFa(
  lock: ZoneLockSettings,
  applyMode?: ZoneLockApplyMode,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel
): string[] {
  const effectiveExit = lock.exitModel ?? fallbackExitModel;
  if (lock.rules && lock.rules.length > 0) {
    const ruleLines = lock.rules.map((r, i) => {
      const zCnt = r.selectedZoneKeys.length === 0 ? 'همه نواحی' : `${r.selectedZoneKeys.length} ناحیه`;
      const tag = r.label ? `${r.label}` : `قانون ${i + 1}`;
      const slPart = r.slMode ? ` · SL:${SL_MODE_SHORT_LABELS_FA[r.slMode]}` : '';
      const exitPart = r.exitModel
        ? ` · ${EXIT_MODEL_SHORT_LABELS[r.exitModel] ?? r.exitModel}`
        : '';
      const ctxPart = describeContextFiltersFa(r);
      const ctxStr = ctxPart ? ` · ${ctxPart}` : '';
      return `${tag}: ${zCnt} · ${r.allowedTfs.join('، ')} · ${describeHoursFa(r.allowedHours)} · ${SIDE_LABEL_FA[r.side]}${slPart}${exitPart}${ctxStr}`;
    });
    const exitLine = `خروج: ${EXIT_MODEL_SHORT_LABELS[effectiveExit] ?? effectiveExit}`;
    const lines = [...ruleLines, exitLine];
    if (lock.sourceLabel !== undefined) lines.push(`منبع: ${lock.sourceLabel}`);
    if (applyMode) lines.push(`معامله‌های قبلی: ${ZONE_LOCK_APPLY_MODE_LABELS_FA[applyMode]}`);
    return lines;
  }
  const zoneLine =
    lock.selectedZoneKeys.length === 0
      ? 'همه نواحی'
      : `${lock.selectedZoneKeys.length} ناحیه`;
  const tfLine = `تایم‌فریم: ${lock.allowedTfs.length === 0 ? 'همه' : lock.allowedTfs.join('، ')}`;
  const hoursLine = `ساعت (ایران): ${describeHoursFa(lock.allowedHours)}`;
  const sideLine = `جهت: ${SIDE_LABEL_FA[lock.side]}`;
  const exitLine = `خروج: ${EXIT_MODEL_SHORT_LABELS[effectiveExit] ?? effectiveExit}`;
  const ctxSummary = describeContextFiltersFa(lock);
  const lines = [zoneLine, tfLine, hoursLine, sideLine, ...(ctxSummary ? [`زمینه: ${ctxSummary}`] : []), exitLine];
  if (lock.sourceLabel !== undefined) lines.push(`منبع: ${lock.sourceLabel}`);
  if (applyMode) lines.push(`معامله‌های قبلی: ${ZONE_LOCK_APPLY_MODE_LABELS_FA[applyMode]}`);
  return lines;
}

export function buildZoneLockSummaryModel(
  lock: ZoneLockSettings,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel,
  applyMode?: ZoneLockApplyMode
): ZoneLockSummaryModel {
  const extracted = extractZoneLockRules(lock);
  const rules: ZoneLockRuleSummaryModel[] = extracted.map((r, i) => {
    const zCnt = r.selectedZoneKeys.length === 0 ? 'همه نواحی' : `${r.selectedZoneKeys.length} ناحیه`;
    const label = r.label || `قانون ${i + 1}`;
    const effExit = r.exitModel ?? lock.exitModel ?? fallbackExitModel;
    const ctxSummary = describeContextFiltersFa(r);
    return {
      id: r.id,
      label,
      summary: `${zCnt} · ${r.allowedTfs.join('، ')} · ${describeHoursFa(r.allowedHours)} · ${SIDE_LABEL_FA[r.side]}${ctxSummary ? ` · ${ctxSummary}` : ''}`,
      slLabel: r.slMode ? `SL: ${SL_MODE_SHORT_LABELS_FA[r.slMode]}` : null,
      exitLabel: EXIT_MODEL_SHORT_LABELS[effExit] ?? effExit,
    };
  });
  return {
    lines: describeZoneLockFa(lock, applyMode, fallbackExitModel),
    rules,
  };
}

/** Extracts editable independent rules from a ZoneLockSettings (migrating legacy flat locks). */
export function extractZoneLockRules(
  lock: ZoneLockSettings | null | undefined
): ZoneFilterRule[] {
  if (!lock) return [];
  if (lock.rules && lock.rules.length > 0) {
    return lock.rules.map((r) => ({
      ...r,
      allowedTfs: [...r.allowedTfs],
      allowedHours: [...r.allowedHours].sort((a, b) => a - b),
      selectedZoneKeys: [...r.selectedZoneKeys],
      ...(r.profileKeys ? { profileKeys: [...r.profileKeys] } : {}),
    }));
  }
  return [
    {
      id: 'lock-rule-1',
      ...(lock.patternRule ? {patternRule:lock.patternRule} : {}),
      label: lock.sourceLabel || 'قانون ۱',
      allowedTfs: [...lock.allowedTfs],
      allowedHours: [...lock.allowedHours].sort((a, b) => a - b),
      side: lock.side,
      selectedZoneKeys: [...lock.selectedZoneKeys],
      grouping: lock.grouping,
      ...(lock.exitModel ? { exitModel: lock.exitModel } : {}),
    },
  ];
}

/** Rebuilds a normalized ZoneLockSettings from an ordered list of independent rules (null if empty). */
export function buildZoneLockFromRules(
  rules: ZoneFilterRule[],
  prevLock: ZoneLockSettings | null | undefined,
  nowMs: number,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel
): ZoneLockSettings | null {
  const valid = rules.filter((r) => r.allowedTfs.length > 0 && r.allowedHours.length > 0);
  if (valid.length === 0) return null;

  const tfSet = new Set<string>();
  const hrSet = new Set<number>();
  const zoneSet = new Set<string>();
  const hasAllZonesRule = valid.some((r) => r.selectedZoneKeys.length === 0);
  let side: ZoneLockSettings['side'] = valid[0].side;
  for (let i = 0; i < valid.length; i++) {
    const r = valid[i];
    for (const tf of r.allowedTfs) tfSet.add(tf);
    for (const h of r.allowedHours) hrSet.add(h);
    if (!hasAllZonesRule) {
      for (const z of r.selectedZoneKeys) zoneSet.add(z);
    }
    if (i > 0 && r.side !== side) side = 'ALL';
  }
  const sourceLabel =
    valid.length === 1
      ? valid[0].label || 'تنظیم اندیکاتور'
      : `${valid.length} قانون (${valid.map((r, i) => r.label || `قانون ${i + 1}`).join(' + ')})`;

  return buildZoneLockFromSelection({
    filter: {
      allowedTfs: Array.from(tfSet),
      allowedHours: Array.from(hrSet).sort((a, b) => a - b),
      side,
      selectedZoneKeys: Array.from(zoneSet),
      grouping: valid[0].grouping,
      rules: valid,
    },
    exitModel: prevLock?.exitModel ?? fallbackExitModel,
    nowMs,
    sourceLabel,
  });
}

/** Inserts or updates a single independent rule inside ZoneLockSettings. */
export function upsertZoneLockRule(
  lock: ZoneLockSettings | null | undefined,
  rule: ZoneFilterRule,
  nowMs: number,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel
): ZoneLockSettings | null {
  const current = extractZoneLockRules(lock);
  const idx = current.findIndex((r) => r.id === rule.id);
  const normalized: ZoneFilterRule = {
    ...rule,
    allowedTfs: [...rule.allowedTfs],
    allowedHours: Array.from(new Set(rule.allowedHours)).sort((a, b) => a - b),
    selectedZoneKeys: [...rule.selectedZoneKeys],
    ...(rule.profileKeys ? { profileKeys: [...rule.profileKeys] } : {}),
  };
  const next = idx >= 0 ? current.map((r, i) => (i === idx ? normalized : r)) : [...current, normalized];
  return buildZoneLockFromRules(next, lock, nowMs, fallbackExitModel);
}

/** Moves a rule up or down by one slot in priority order. */
export function moveZoneLockRule(
  lock: ZoneLockSettings | null | undefined,
  ruleId: string,
  delta: -1 | 1,
  nowMs: number,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel
): ZoneLockSettings | null {
  const current = extractZoneLockRules(lock);
  const idx = current.findIndex((r) => r.id === ruleId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= current.length) return lock ?? null;
  const next = [...current];
  const tmp = next[idx];
  next[idx] = next[target];
  next[target] = tmp;
  return buildZoneLockFromRules(next, lock, nowMs, fallbackExitModel);
}

/** Removes a rule by id from ZoneLockSettings (returns null if no rule remains). */
export function removeZoneLockRule(
  lock: ZoneLockSettings | null | undefined,
  ruleId: string,
  nowMs: number,
  fallbackExitModel: ExitStrategyModel = DEFAULT_FLAGPRO_SETTINGS.exitModel
): ZoneLockSettings | null {
  const next = extractZoneLockRules(lock).filter((r) => r.id !== ruleId);
  return buildZoneLockFromRules(next, lock, nowMs, fallbackExitModel);
}

export interface AvailableBoxChoice {
  key: string;
  count: number;
  tradeCount: number;
}

const STANDARD_ROLE_FAMILIES = [
  'Origin',
  'LS',
  'DP',
  'Swap',
  'RS',
  'Mouth',
  'فلگ ساده (Plain)',
];

/** Collects real chart box keys and role-family keys filtered by allowedTfs and side. */
export function collectAvailableBoxChoices(params: {
  boxes?: FlagBoxItem[];
  evaluatedTrades?: SimulatedTradeSetup[];
  allowedTfs: string[];
  side: ZoneLockSettings['side'];
  grouping: NodeGroupingMode;
}): AvailableBoxChoice[] {
  const { boxes = [], evaluatedTrades = [], allowedTfs, side, grouping } = params;
  const tfSet = new Set(allowedTfs);
  const map = new Map<string, { count: number; tradeCount: number }>();

  const bump = (key: string, field: 'count' | 'tradeCount') => {
    if (!key) return;
    const prev = map.get(key) ?? { count: 0, tradeCount: 0 };
    prev[field] += 1;
    map.set(key, prev);
  };

  for (const b of boxes) {
    if (tfSet.size > 0 && !tfSet.has(b.tfTag)) continue;
    const isBull = b.identity?.isBullish ?? b.isBullish;
    if (side === 'BUY' && !isBull) continue;
    if (side === 'SELL' && isBull) continue;
    const exactKey = b.nodeTypeKey || `${b.tfTag} | ${b.conciseRoleTag}`;
    const fam = roleFamilyFromParts(b.identity?.roles, exactKey);
    const key =
      grouping === 'exact'
        ? exactKey
        : grouping === 'pure_genus'
        ? b.identity
          ? formatPureGenusKey(b.identity)
          : formatPureGenusFromExactKey(exactKey)
        : grouping === 'scale_genus'
        ? b.identity
          ? formatScaleGenusKey(b.identity)
          : formatScaleGenusFromExactKey(exactKey)
        : grouping === 'role_family'
        ? fam
        : `${b.tfTag} · ${fam}`;
    bump(key, 'count');
  }

  for (const t of evaluatedTrades) {
    const tf = t.tfTag || 'M5';
    if (tfSet.size > 0 && !tfSet.has(tf)) continue;
    if (side === 'BUY' && !t.isBuy) continue;
    if (side === 'SELL' && t.isBuy) continue;
    const key = grouping === 'exact' ? nodeTypeKeyOf(t) : nodeGroupKeyOf(t, grouping);
    bump(key, 'tradeCount');
  }

  if (grouping === 'role_family') {
    for (const std of STANDARD_ROLE_FAMILIES) {
      if (!map.has(std)) map.set(std, { count: 0, tradeCount: 0 });
    }
  } else if (grouping === 'tf_role_family') {
    for (const tf of allowedTfs) {
      for (const std of STANDARD_ROLE_FAMILIES) {
        const key = `${tf} · ${std}`;
        if (!map.has(key)) map.set(key, { count: 0, tradeCount: 0 });
      }
    }
  }

  return Array.from(map.entries())
    .map(([key, v]) => ({ key, count: v.count, tradeCount: v.tradeCount }))
    .sort((a, b) => b.tradeCount - a.tradeCount || b.count - a.count || a.key.localeCompare(b.key));
}
