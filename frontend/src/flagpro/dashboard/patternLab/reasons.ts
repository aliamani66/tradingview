import type { EvidenceStatus } from './contracts';

export interface ReasonEntry {
  readonly code: string;
  readonly priority: number;
  readonly metric: string;
  readonly actual: number | null;
  readonly threshold: number | null;
  readonly unit: 'USD' | 'R' | 'PF' | 'count' | 'weeks' | 'none';
  readonly windowId?: string;
  readonly family?: string;
  readonly textFa: string;
}

export const EVIDENCE_STATUS_LABELS_FA: Readonly<Record<EvidenceStatus, string>> = {
  insufficient_data: '⚪ دادهٔ ناکافی',
  rejected: '🔴 ردشده',
  fragile: '🟠 شکننده',
  promising: '🟡 امیدوارکننده',
  verified_in_test: '🟢 تأییدشده در این آزمون',
};

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortReasonEntries(entries: readonly ReasonEntry[]): ReasonEntry[] {
  return [...entries].sort(
    (a, b) => a.priority - b.priority || codePointCompare(a.code, b.code)
  );
}

/**
 * Unified concise Persian reason formatter (PL-31A).
 * - Never hides a tiny negative loss behind rounded `$0` ("زیان کمتر از یک دلار").
 * - Clearly labels near-threshold PF as "کمتر از حد".
 * - Distinguishes "بدون سیگنال" from "قابل سنجش نبود" under `insufficient_data`.
 */
export function formatReasonPersian(params: {
  code: string;
  actual: number | null;
  threshold: number | null;
  unit: ReasonEntry['unit'];
  windowId?: string;
  family?: string;
}): string {
  const { code, actual, threshold, family } = params;
  const famSuffix = family ? ` (${family})` : '';

  switch (code) {
    case 'no_opportunities':
      return `بدون سیگنال در این بازه${famSuffix}.`;
    case 'unmeasurable':
      return `قابل سنجش نبود (داده یا ریسک نامعتبر)${famSuffix}.`;
    case 'insufficient_trades':
      return `نمونه کافی نیست: ${actual ?? 0} معامله از ${threshold ?? 0} معاملهٔ لازم${famSuffix}.`;
    case 'insufficient_weeks':
      return `تعداد هفته‌های فعال کافی نیست: ${actual ?? 0} از ${threshold ?? 0} هفته${famSuffix}.`;
    case 'insufficient_transfer_families':
      return `حداقل دو خانوادهٔ کافی برای آزمون انتقال وجود ندارد (${actual ?? 0}).`;
    case 'insufficient_walk_forward_steps':
      return `حداقل دو گام کامل آزمون روش لازم است (${actual ?? 0}).`;
    case 'missing_complementary_evidence':
      return 'شواهد تکمیلی الزامی (مقایسهٔ همسایه‌ها یا بازپخش اسپرد) موجود نیست.';
    case 'non_positive_net':
      if (actual !== null && actual < 0 && Math.abs(actual) < 1) {
        return 'زیان کمتر از یک دلار ثبت شده است.';
      }
      return actual === 0
        ? 'سود خالص برابر صفر بوده و مزیتی ثبت نشده است.'
        : `سود خالص منفی است (${actual ?? 0} دلار).`;
    case 'non_positive_mean_r':
      return 'میانگین R خالص مثبت نیست.';
    case 'negative_half':
      return 'یکی از دو نیمهٔ زمانی آموزش خالص مثبت نداشت.';
    case 'plateau_failed':
      return 'آزمون فلات ناموفق بود (سود وابسته به یک تنظیم خاص است).';
    case 'stress_failed':
      return 'پس از حذف بردهای بزرگ یا افزایش هزینه، خالص مثبت باقی نماند.';
    case 'risk_cap_breached':
      return 'سقف افت اکوییتی یا ریسک باز نقض شد.';
    case 'transfer_mixed_conflict':
      return 'عملکرد ناهمگون بین خانواده‌های حذف‌شده (یکی مثبت و یکی منفی).';
    case 'transfer_all_negative':
      return 'میانگین R همهٔ خانواده‌های کافی منفی بود.';
    case 'pf_below_min':
      return `ضریب سود کمتر از حد مجاز است (${actual !== null ? actual.toFixed(3) : '—'} < ${threshold ?? 1.1}).`;
    case 'ci95_low_not_positive':
      return 'سود مثبت است ولی کف بازهٔ اطمینان ۹۵٪ از صفر بالاتر نیست.';
    case 'holm_rejected':
      return 'پس از تصحیح تعدد آزمون (Holm)، از سطح ۰٫۰۵ عبور نکرد.';
    case 'historical_review_cap':
      return 'بازبینی تاریخی (این بازه قبلاً دیده شده یا سابقه‌اش نامعلوم است).';
    case 'verified':
      return `در این آزمون تأیید شد (${actual ?? 0} معامله).`;
    default:
      return code;
  }
}

const reasonLabels: Record<string,string> = {
  ok:'عبور', only_survivor:'تنها مدل واجد شرایط', ci95_low:'کران پایین اطمینان بالاتر',
  weak_half_mean_r:'میانگین بهتر در نیمهٔ ضعیف', worst_stress_mean_r:'عملکرد بهتر در بدترین فشار',
  exact_max_dd_pct:'افت کمتر', active_weeks:'هفته‌های فعال بیشتر', execution_key:'ترتیب ثابت شناسه‌ها',
  insufficient_trades:'تعداد معاملات ناکافی', insufficient_half_trades:'نمونهٔ ناکافی در یکی از دو نیمه',
  insufficient_weeks:'هفته‌های فعال ناکافی', insufficient_families:'خانواده‌های ناکافی', no_opportunities:'بدون فرصت',
  non_positive_net:'خالص غیرمثبت', non_positive_mean_r:'میانگین بازده غیرمثبت', negative_half:'زیان در یک نیمه',
  pf_below_min:'ضریب سود کمتر از حد', invalid_risk:'ریسک نامعتبر', ci95_low_not_positive:'کران پایین اطمینان غیرمثبت',
  cost_stress_failed:'رد در فشار هزینه', stop_axis_failed:'ناپایداری در حد ضررهای مجاور',
  exit_axis_failed:'ناپایداری در خروج‌های مجاور', stop_axis_insufficient:'نمونهٔ مشترک ناکافی برای حد ضرر',
  exit_axis_insufficient:'نمونهٔ مشترک ناکافی برای خروج', zero_variance:'واریانس صفر',
  non_finite:'عدد نامعتبر', holm_rejected:'رد پس از تصحیح هولم', conc_top1:'وابستگی به بزرگ‌ترین برد',
  conc_top3:'وابستگی به سه برد برتر', conc_month:'وابستگی به بهترین ماه'
};
export function labReasonFa(code: string): string {
  const keys = code.split(':');
  return reasonLabels[keys[0]] ?? reasonLabels[keys[keys.length-1]] ?? ('علت ثبت‌شده در گزارش (' + code + ')');
}
