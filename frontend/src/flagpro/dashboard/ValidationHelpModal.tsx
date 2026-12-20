import React, { useEffect, useState } from 'react';
import { Info } from 'lucide-react';

export type ValidationHelpTopicId =
  | 'rolling_oos'
  | 'anchored_oos'
  | 'rolling_vs_anchored'
  | 'baseline'
  | 'purged_kfold'
  | 'purge_embargo'
  | 'truth_verdict'
  | 'truth_forensics'
  | 'truth_survivors'
  | 'truth_subchains'
  | 'truth_setup_discovery'
  | 'cpcv_pbo'
  | 'monte_carlo_safe_lot'
  | 'market_regimes'
  | 'health_score_hero'
  | 'monthly_trend';

export const VALIDATION_HELP_TOPICS: { id: ValidationHelpTopicId; title: string; body: string }[] = [
  {
    id: 'rolling_oos',
    title: 'Rolling OOS — پنجرهٔ متحرک',
    body: 'مثل تریدری عمل می‌کند که فقط گذشتهٔ نزدیک را ملاک قرار می‌دهد؛ مثلاً ۳۰ روز اخیر را بررسی می‌کند، نواحی قوی را برای هفتهٔ بعد انتخاب و ترید می‌کند، و در گام بعدی پنجره را جلو می‌کشد و داده‌های خیلی قدیمی را کنار می‌گذارد. فایده: اگر رفتار بازار در ماه‌های اخیر عوض شده باشد، سریع خودش را با شرایط جدید وفق می‌دهد.',
  },
  {
    id: 'anchored_oos',
    title: 'Anchored OOS — پنجرهٔ لنگرخورده',
    body: 'نقطهٔ شروع یادگیری را در روز اول بک‌تست میخکوب می‌کند و هر گام که جلو می‌رود، دیتای جدید را به کل تجربهٔ قبلی اضافه می‌کند (هیچ گذشته‌ای را فراموش نمی‌کند). فایده: نشان می‌دهد کدام نواحی در بلندمدت و با بزرگ شدن تاریخچه، ذاتاً قوی و چهارفصل هستند.',
  },
  {
    id: 'rolling_vs_anchored',
    title: 'مقایسهٔ Rolling و Anchored چطور کمکم می‌کند؟',
    body: 'اگر هر دو خط با هم صعودی باشند، بهترین حالت است (نواحی هم در کل سال و هم در بازار اخیر قوی‌اند). اگر Rolling سودده است ولی Anchored ضعیف، یعنی رژیم بازار عوض شده و فقط الگوهای ماه‌های اخیر کار می‌کنند. اگر هیچ‌کدام در یک بازهٔ طولانی رشد نکرده‌اند، استراتژی در آن فصل درجا زده است.',
  },
  {
    id: 'baseline',
    title: 'همهٔ نواحی — خط مبنا',
    body: 'نتیجهٔ ترید کردن تمام نواحی بدون جدا کردن نواحی قوی (فقط با همان ساعت، جهت، استاپ و خروج انتخابی). اگر خط Rolling یا Anchored بالاتر از خط مبنا نباشد، یعنی فیلتر کردن نواحی ارزش اضافه‌ای نساخته است.',
  },
  {
    id: 'purged_kfold',
    title: 'Purged K-Fold — آزمون تکه‌های پراکنده',
    body: 'کل بک‌تست را به چند تکه (مثلاً ۵ فصل مختلف سال) تقسیم می‌کند؛ هر بار یک فصل را کنار می‌گذارد، از بقیهٔ سال یاد می‌گیرد و روی آن فصلِ دیده‌نشده تست می‌کند تا مطمئن شوی سود استراتژی اتفاقی و مخصوص یک ماه خاص نبوده است.',
  },
  {
    id: 'purge_embargo',
    title: 'Purge و Embargo — حذف نشت معاملات مرزی',
    body: 'اگر معامله‌ای در دورهٔ آموزش باز شده ولی بسته شدنش افتاده داخل دورهٔ تست، موتور آن را از آموزش حذف (Purge) می‌کند تا تقلب و نگاه به آینده رخ ندهد. Embargo هم یک فاصلهٔ اضافهٔ امن بعد از آن است.',
  },
  {
    id: 'truth_verdict',
    title: 'حکم آماری کل بک‌تست روی ۳۶ ترکیب استاپ و خروج',
    body: 'به جای دل‌بستن به یک استاپ و خروج تصادفی، همهٔ ۳۶ حالت استاپ و خروج بررسی می‌شوند تا معلوم شود آیا استراتژی در کل سال و در هر دو نیمهٔ اول و دوم حقیقتاً برتری آماری دارد یا خیر.',
  },
  {
    id: 'truth_forensics',
    title: '۴ گلوگاه کالبدشکافی (چرا سود از دست می‌رود؟)',
    body: 'نشان می‌دهد چند درصد از معاملاتِ رسیده به سود خوب در ریسک‌فری خفه شده‌اند، ورودهای مجدد بعد از استاپ چقدر ضرر زده‌اند و معاملات هم‌جهت با موج اصلی چه فرقی با خلاف‌جهت دارند.',
  },
  {
    id: 'truth_survivors',
    title: 'بازماندگان هر دو نیمهٔ سال و بازهٔ اطمینان',
    body: 'فقط ناحیه‌هایی که هم در نیمهٔ اول و هم در نیمهٔ دوم سال مثبت بوده‌اند و کف بازهٔ اطمینان هفتگی‌شان بالای صفر بوده وارد جدول بازماندگان می‌شوند.',
  },
  {
    id: 'truth_subchains',
    title: 'کاوشگر زیرزنجیره‌های مشترک علّی و تودرتو',
    body: 'به جای گم شدن در ردیف‌های یک‌معامله‌ای زنجیره‌های کامل، شرط‌های مشترک ۲ و ۳ تکه‌ای (مثل حضور درون باکس مادر تایم بالاتر) را پیدا می‌کند و با سپر ضدشانس مطمئن می‌شود واقعاً از تک‌گرهٔ خام بهتر است.',
  },
  {
    id: 'truth_setup_discovery',
    title: 'ستاپ‌یاب ترکیبی زمینهٔ ورود',
    body: 'ترکیب دقیق گره، روند زنده، خاستگاه تایم بالا و فضای باز تا مانع روبرو را می‌سنجد و دستورهای خوانایی می‌سازد که هم روی سبد و هم روی چارت زنده قابل اجرا هستند.',
  },
  {
    id: 'cpcv_pbo',
    title: 'آزمون ترکیبی CPCV و احتمال شانسی بودن (PBO)',
    body: 'این آزمون تاریخچه را به قطعه‌های زمانی مساوی می‌شکند و در تمام ترکیب‌های ممکن، استراتژی را بارها روی داده‌های دیده‌نشده می‌سنجد و چند مسیر مستقل کامل از کل سال بازسازی می‌کند. شاخص ریسک شانسی بودن نشان می‌دهد چند درصد مواقع نتیجه‌ای که در آموزش عالی بوده در آینده افت کرده است؛ زیر ۲۵ درصد یعنی ریسک کم و قابل اتکا.',
  },
  {
    id: 'monte_carlo_safe_lot',
    title: 'استرس مونت‌کارلو و حجم لات امن پیشنهادی',
    body: 'به‌جای امید بستن به یک ترتیب خوش‌شانس معاملات، هزار سناریوی تصادفی با هفته‌های به‌هم‌ریخته، لغزش اضافه و احتمال جاافتادن چند معامله ساخته می‌شود. سپس بیشینه حجم معاملهٔ امن با مضرب یک‌صدم به‌گونه‌ای پیشنهاد می‌شود که حتی در بدترین پنج درصد سناریوها، افت حساب از سقف مجاز شما بیشتر نشود.',
  },
  {
    id: 'market_regimes',
    title: 'تفکیک رژیم‌های روند، رنج و شدت نوسان',
    body: 'عملکرد معاملات بسته‌شده را به‌صورت جداگانه در روند صعودی، روند نزولی، بازار رنج، شدت نوسانِ اندازه‌گیری‌شده پیش از ورود، و هم‌جهتی با موج بررسی می‌کند تا معلوم شود استراتژی در همهٔ فصل‌ها دوام می‌آورد یا در بازار رنج آسیب‌پذیر است.',
  },
  {
    id: 'health_score_hero',
    title: 'امتیاز سلامت چکاپ ۴گانه (۰ تا ۱۰۰)',
    body: 'با زدن «اجرای چکاپ ۴گانه»، هر ۴ چکاپ هم‌زمان اجرا می‌شوند و کلیک روی کارت‌های ۱ تا ۴ فقط جزئیات همان چکاپ را در پایین صفحه باز می‌کند. امتیاز سلامت از صفر تا صد برآیند همین ۴ ستون است:\n۱) پیشروی زمانی در آینده (Walk-Forward Rolling & Anchored)\n۲) آزمون ترکیبی CPCV و ریسک شانسی بودن (PBO)\n۳) استرس هزارمسیرهٔ مونت‌کارلو و حجم لات امن\n۴) تفکیک رژیم‌های روند، رنج و شدت نوسان.',
  },
  {
    id: 'monthly_trend',
    title: 'روند ماه‌به‌ماه در جدول نواحی پایدار',
    body: 'هر میله نشان‌دهندهٔ یک ماه تقویمی از معاملات دیده‌نشده (OOS) برای همان ردیف است (سبز = سود خالص مثبت یا صفر در آن ماه، قرمز = زیان خالص در آن ماه، خاکستری = بدون معامله) و با نگه داشتن ماوس روی هر میله، سود دقیق و تعداد معاملات همان ماه نمایش داده می‌شود؛ این نوار فقط برآیند سود ماهانه است، نه اجرای ۴ چکاپ روی تک‌تک ماه‌ها.',
  },
];

const TOPIC_GROUPS: { label: string; ids: ValidationHelpTopicId[] }[] = [
  {
    label: 'چکاپ ۴گانه (کارت ۱ تا ۴)',
    ids: ['health_score_hero', 'rolling_oos', 'cpcv_pbo', 'monte_carlo_safe_lot', 'market_regimes'],
  },
  {
    label: 'آزمون‌های زمانی و مبنا',
    ids: ['anchored_oos', 'rolling_vs_anchored', 'baseline', 'purged_kfold', 'purge_embargo', 'monthly_trend'],
  },
  {
    label: 'اسکن حقیقت‌سنج',
    ids: ['truth_verdict', 'truth_forensics', 'truth_survivors', 'truth_subchains', 'truth_setup_discovery'],
  },
];

export function ValidationInfoTrigger(props: {
  topicId: ValidationHelpTopicId;
  onOpen: (id: ValidationHelpTopicId) => void;
}) {
  return (
    <button
      type="button"
      title="راهنما"
      aria-label={`راهنمای ${props.topicId}`}
      className="text-teal-400/80 hover:text-teal-300 cursor-pointer shrink-0"
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen(props.topicId);
      }}
    >
      <Info className="w-3.5 h-3.5" />
    </button>
  );
}

export function ValidationHelpModal(props: {
  openTopic: ValidationHelpTopicId | null;
  onClose: () => void;
}) {
  const [topicId, setTopicId] = useState<ValidationHelpTopicId | null>(props.openTopic);

  useEffect(() => {
    setTopicId(props.openTopic);
  }, [props.openTopic]);

  useEffect(() => {
    if (!topicId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [topicId, props.onClose]);

  if (!props.openTopic) return null;
  const active = VALIDATION_HELP_TOPICS.find((t) => t.id === topicId) ?? VALIDATION_HELP_TOPICS[0];

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={props.onClose}
    >
      <div
        className="fp-card w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between px-4 py-3 border-b border-slate-700/60 bg-slate-900/95 backdrop-blur">
          <div className="text-[13px] font-bold text-teal-300">راهنمای اعتبارسنجی و حقیقت‌سنج</div>
          <button
            type="button"
            aria-label="بستن"
            className="fp-muted hover:fp-text cursor-pointer text-sm px-2 py-0.5 rounded hover:bg-slate-800/70"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div className="p-4 overflow-y-auto md:grid md:grid-cols-[230px_1fr] gap-4 space-y-4 md:space-y-0">
          <div className="space-y-3 md:max-h-[65vh] md:overflow-y-auto md:pl-1">
            {TOPIC_GROUPS.map((group) => (
              <div key={group.label} className="space-y-1">
                <div className="text-[10.5px] font-bold fp-muted px-1">{group.label}</div>
                <div className="space-y-1">
                  {group.ids.map((id) => {
                    const t = VALIDATION_HELP_TOPICS.find((item) => item.id === id);
                    if (!t) return null;
                    const isActive = t.id === active.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-active={isActive ? 'true' : 'false'}
                        className={`w-full text-right px-2.5 py-1.5 rounded-lg text-[11px] cursor-pointer border transition-colors ${
                          isActive
                            ? 'border-teal-500/60 bg-teal-500/15 text-teal-200 font-bold'
                            : 'fp-btn-secondary'
                        }`}
                        onClick={() => setTopicId(t.id)}
                      >
                        {t.title}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="border border-teal-500/40 rounded-lg p-4 space-y-2.5 bg-slate-900/40 self-start">
            <div className="text-[13px] font-bold text-teal-300">{active.title}</div>
            <div className="text-[12.5px] fp-text leading-7 whitespace-pre-line">{active.body}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
