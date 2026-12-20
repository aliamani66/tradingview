import { assertValidPatternRule } from '../../engine/patternRule';
import type { ZoneFilterRule } from '../../types';

export interface ManualScenarioExportResult {
  readonly status: 'ready' | 'blocked';
  readonly reason: string | null;
  readonly scenarioId: string | null;
  readonly label: string;
  readonly sourceVersionId: string;
  readonly rules: readonly ZoneFilterRule[];
  readonly activeScenarioMutated: false;
}

/**
 * Build a NEW standalone manual scenario export from a frozen Pattern Lab version (PL-43).
 * - Blocks `previewOnly` versions (missing valid risk caps).
 * - Blocks when `global_override` is active (would alter per-rule SL/TP models).
 * - Blocks if any rule carries a corrupted/unsupported `patternRule`.
 * - Never mutates the active scenario, active chart, or auto-places orders.
 */
export function buildManualScenarioExport(params: {
  sourceVersionId: string;
  label: string;
  previewOnly: boolean;
  hasGlobalOverride: boolean;
  rules: readonly ZoneFilterRule[];
  activeScenarioId?: string | null;
}): ManualScenarioExportResult {
  const { sourceVersionId, label, previewOnly, hasGlobalOverride, rules, activeScenarioId } = params;

  if (previewOnly) {
    return {
      status: 'blocked',
      reason: 'نسخهٔ پیش‌نمایش فاقد سقف ریسک معتبر قابل انتقال عیناً نیست.',
      scenarioId: null,
      label,
      sourceVersionId,
      rules: [],
      activeScenarioMutated: false,
    };
  }
  if (hasGlobalOverride) {
    return {
      status: 'blocked',
      reason: 'مدل سراسری (global_override) فعال است و اولویت مدل اختصاصی قوانین را تغییر می‌دهد.',
      scenarioId: null,
      label,
      sourceVersionId,
      rules: [],
      activeScenarioMutated: false,
    };
  }
  if (rules.length === 0) {
    return {
      status: 'blocked',
      reason: 'سبد خالی است و قانونی برای انتقال ندارد.',
      scenarioId: null,
      label,
      sourceVersionId,
      rules: [],
      activeScenarioMutated: false,
    };
  }

  const cloned: ZoneFilterRule[] = [];
  for (const r of rules) {
    if (r.patternRule !== undefined) {
      try {
        assertValidPatternRule(r.patternRule);
      } catch {
        return {
          status: 'blocked',
          reason: `شرط ساختاری قانون «${r.id}» خراب یا پشتیبانی‌نشده است.`,
          scenarioId: null,
          label,
          sourceVersionId,
          rules: [],
          activeScenarioMutated: false,
        };
      }
    }
    cloned.push({
      ...r,
      allowedTfs: [...r.allowedTfs],
      allowedHours: [...r.allowedHours],
      selectedZoneKeys: [...r.selectedZoneKeys],
      ...(r.patternRule ? { patternRule: { ...r.patternRule } } : {}),
    });
  }

  const baseId = `pl_scenario_${sourceVersionId}`;
  const scenarioId = baseId === activeScenarioId ? `${baseId}_copy` : baseId;

  return {
    status: 'ready',
    reason: null,
    scenarioId,
    label,
    sourceVersionId,
    rules: cloned,
    activeScenarioMutated: false,
  };
}
