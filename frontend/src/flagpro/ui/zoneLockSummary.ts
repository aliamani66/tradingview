import { ZoneLockApplyMode, ZoneLockSettings } from '../types';
import { utcHourToIranLabel } from '../dashboard/backtestAnalyzer';
import { EXIT_MODEL_SHORT_LABELS } from '../dashboard/nodeTypeTable';

const SIDE_LABEL_FA: Record<ZoneLockSettings['side'], string> = {
  BUY: 'فقط خرید',
  SELL: 'فقط فروش',
  ALL: 'خرید و فروش',
};

/** Groups sorted UTC hours into labels; runs of three or more become "first تا last". */
function describeHoursFa(hoursUtc: number[]): string {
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

/**
 * Lines for the lock card, in order: zones, timeframes, hours (Iran time), side, exit model, source,
 * and the apply mode when given.
 */
export function describeZoneLockFa(lock: ZoneLockSettings, applyMode?: ZoneLockApplyMode): string[] {
  const zoneLine =
    lock.selectedZoneKeys.length === 0
      ? 'همه نواحی'
      : `${lock.selectedZoneKeys.length} ناحیه`;
  const tfLine = `تایم‌فریم: ${lock.allowedTfs.length === 0 ? 'همه' : lock.allowedTfs.join('، ')}`;
  const hoursLine = `ساعت (ایران): ${describeHoursFa(lock.allowedHours)}`;
  const sideLine = `جهت: ${SIDE_LABEL_FA[lock.side]}`;
  const exitLine = `خروج: ${EXIT_MODEL_SHORT_LABELS[lock.exitModel] ?? lock.exitModel}`;
  const lines = [zoneLine, tfLine, hoursLine, sideLine, exitLine];
  if (lock.sourceLabel !== undefined) lines.push(`منبع: ${lock.sourceLabel}`);
  if (applyMode) lines.push(`معامله‌های قبلی: ${ZONE_LOCK_APPLY_MODE_LABELS_FA[applyMode]}`);
  return lines;
}
