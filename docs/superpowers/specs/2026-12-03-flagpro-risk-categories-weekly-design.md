# سند طراحی: دسته‌های ریسک و آمار هفتگی در «بررسی هوشمند» و جدول نواحی

**تاریخ:** ۲۰۲۶-۱۲-۰۳
**دامنه:** `frontend/src/flagpro/dashboard/` (بهینه‌ساز، تنظیمات آن، نمای «بررسی هوشمند»، جدول نواحی)
**وضعیت:** تصمیم‌ها با مالک گرفته شده؛ آمادهٔ برنامه‌ریزی و اجرا

---

## ۱. هدف و چرایی

مالک (معامله‌گر) می‌خواهد «بهترین نواحی» را خودش با مقایسه انتخاب کند، نه اینکه یک فرمول واحد به‌جای او تصمیم بگیرد.

وضع فعلی دو ضعف دارد:

1. **یک امتیاز جامع برای همه.** `extractTopStrategies` همهٔ استراتژی‌ها را با یک `compositeScore` مرتب می‌کند. استراتژی کم‌ریسکِ کم‌سود و استراتژی پرسودِ پرریسک در یک فهرست با هم رقابت می‌کنند و کم‌ریسک‌ها در غربال مرحلهٔ اول حذف می‌شوند.
2. **هفته‌ها فقط نمایش داده می‌شوند.** «کارنامهٔ هفته به هفته» فقط کل سبد را نشان می‌دهد. معلوم نیست یک ناحیه یا یک استراتژی در چند هفته سودده بوده، و سودی که کلاً از یک هفتهٔ خوب آمده از سود یکنواخت قابل تشخیص نیست.

## ۲. اهداف، غیراهداف، ضدمعیارها

### اهداف
- چهار دسته در «بررسی هوشمند»، هر کدام با قاعدهٔ عضویت و ترتیب خودش: **کم‌ریسک**، **ریسک متوسط**، **پرریسک**، **پرسودترین**.
- ریسک با دو چیز سنجیده می‌شود (تصمیم مالک): **وین‌ریت** و **بیشترین افت شناور حساب نسبت به موجودی** (`maxEquityDdPct`).
- مرز دسته‌ها در تنظیمات «بررسی هوشمند» قابل تغییر و ذخیره‌شونده است.
- روی هر استراتژی و هر ناحیه آمار هفتگی دیده می‌شود: هفته‌های سودده از هفته‌های فعال، کل هفته‌های بازه، بدترین هفته به دلار.
- هفتهٔ بدون معامله «هفتهٔ بد» نیست (تصمیم مالک). هر دو عدد کنار هم نشان داده می‌شوند: «۳ از ۳ هفتهٔ فعال (کل بازه ۸ هفته)».
- جستجو برای هر دسته سهمیهٔ جدا نگه می‌دارد تا زبانهٔ کم‌ریسک واقعاً بهترین کم‌ریسک‌ها را داشته باشد.
- دکمه‌های مرتب‌سازی فعلی می‌مانند و داخل هر زبانه کار می‌کنند؛ دو دکمهٔ جدید اضافه می‌شود.

### غیراهداف
- تغییر در تشخیص باکس/زیگزاگ، شبیه‌ساز معامله (`singleNodeSim.ts`) یا فرمول پول (`computePortfolioSimulation`). تنها استثنا: یک گزینهٔ جدید `collectTrades` که فقط خروجی را کامل‌تر می‌کند و هیچ عددی را عوض نمی‌کند (بخش ۵.۳).
- نمایش استراتژی ضررده: مثل الان، استراتژی با سود خالص ≤ ۰ یا کمتر از `max(3, minSample)` معاملهٔ بسته در هیچ زبانه‌ای نمی‌آید. «پرریسک» یعنی سوددهِ پرریسک.
- تغییر در فضای جستجو (همان ۴ استاپ × مدل‌های خروج × زیرمجموعهٔ تایم × ۶ سشن × ۳ جهت × ۴ سطح ناحیه).
- تغییر رفتار «اجرای خودکار» در `FlagProDashboardApp.tsx` و `optimizeAnalyzerStrategies` (همان `extractTopStrategies` با همان خروجی).
- جریمه یا حذف استراتژی‌های کم‌نمونه در زبانه‌های «پرریسک» و «پرسودترین» (بالا آمدن نمونهٔ کوچک خواستهٔ مالک است).

### ضدمعیارها (شکست حساب می‌شود)
- دو بار اجرای جستجو روی دادهٔ ثابت نتیجهٔ متفاوت بدهد.
- زبانهٔ «کم‌ریسک» استراتژی‌ای نشان دهد که شرط‌های کم‌ریسک را ندارد.
- هفتهٔ بدون معامله در «هفته‌های سودده از فعال» به ضرر استراتژی شمرده شود.
- سقف‌های زمانی تست‌های سرعت موجود شل شوند (بدون اجازهٔ مالک ممنوع است).
- تست‌های موجود `smartOptimizer.test.ts` برای `extractTopStrategies` با همان ورودی نتیجهٔ دیگری بدهند.

## ۳. قیدها

- همه‌چیز در فرانت‌اند، TypeScript، تست با Vitest؛ تست اول، بعد کد.
- جستجو روی ترد اصلی اجرا می‌شود؛ تست موجود «۲٬۰۰۰ معامله زیر ۲۵۰ میلی‌ثانیه» زیر بار کامل همین حالا قرمز است (مستقل از این کار). این کار نباید مرحلهٔ دوم (شبیه‌سازی دقیق) را سنگین‌تر کند: امروز حداکثر ۱۰۵ کاندیدا (۳۵+۲۵+۱۵+۱۵+۱۵) به مرحلهٔ دوم می‌رسد و در مسیر جدید هم مجموع جای فهرست‌ها همان ۱۰۵ می‌ماند (بخش ۵.۳).
- متن‌های UI فارسی، ساده و بدون اصطلاح فنی.
- از روی دادهٔ ذخیره‌شدهٔ محلی دربارهٔ منطق قضاوت نشود؛ تست با نمونه‌های دست‌ساز.

## ۴. رویکردها

1. **فقط برچسب روی ۲۰ نتیجهٔ فعلی.** ارزان، ولی زبانهٔ کم‌ریسک اغلب خالی می‌ماند چون غربال مرحلهٔ اول دنبال سود است. رد شد.
2. **یک جستجو با سهمیهٔ جدا برای هر دسته (انتخاب مالک).** همان جستجوی فعلی یک بار اجرا می‌شود؛ در مرحلهٔ اول دو فهرست برتر جدید (کم‌ریسک، ریسک متوسط) کنار پنج فهرست موجود نگه داشته می‌شود؛ مرحلهٔ دوم همان شبیه‌سازی دقیق است و بعد از آن دسته‌بندی و آمار هفتگی حساب می‌شود. سرعت تقریباً مثل الان.
3. **چهار جستجوی جدا.** ساده‌تر برای فهم، ولی حدود چهار برابر کندتر با همان نتیجه. رد شد.

## ۵. طراحی

### ۵.۱ هفته (تعریف مشترک)

- هفته = هفتهٔ تقویمی UTC که از **دوشنبه** شروع می‌شود؛ همان تعریفی که `buildPeriodBreakdowns` برای `byWeek` دارد. معامله با **زمان ورود** (`entryTimeMs`) به هفته نسبت داده می‌شود.
- این محاسبه به یک تابع مشترک در `analyticsEngine.ts` منتقل می‌شود: `weekStartMsUtc(ms): number` (لحظهٔ ۰۰:۰۰ UTC دوشنبهٔ همان هفته). `byWeek` هم از همین استفاده می‌کند و خروجی‌اش عوض نمی‌شود.
- تابع مشترک آمار هفتگی (در `analyticsEngine.ts`):

```ts
export interface WeeklyStats {
  activeWeeks: number;        // هفته‌هایی که دست‌کم یک معاملهٔ بسته داشته‌اند
  profitableWeeks: number;    // هفته‌های فعال با جمع سود خالص > 0
  totalWeeks: number;         // تعداد هفته‌های تقویمی از rangeFromMs تا rangeToMs (هر دو سر شامل)
  worstWeekMoney: number;     // کمترین جمع سود خالص یک هفتهٔ فعال (می‌تواند مثبت باشد)؛ 0 وقتی activeWeeks = 0
  profitableWeeksPct: number | null; // profitableWeeks / activeWeeks * 100 با یک رقم اعشار؛ null وقتی activeWeeks = 0
}
export function computeWeeklyStats(
  trades: EvaluatedMoneyTrade[],
  rangeFromMs: number,
  rangeToMs: number
): WeeklyStats;
```

- فقط معامله‌های **بسته** شمرده می‌شوند (همان قاعدهٔ `closedTrades` در KPIها؛ معاملهٔ باز نمونه نیست).
- `rangeFromMs/rangeToMs` = اولین و آخرین زمان ورود در **کل استخر** همان محاسبه (نه فقط معامله‌های همان استراتژی/ناحیه)، تا «کل بازه ۸ هفته» برای همهٔ ردیف‌ها یک عدد باشد.
- `totalWeeks = (weekStartMsUtc(rangeToMs) - weekStartMsUtc(rangeFromMs)) / (7 روز) + 1`؛ وقتی `rangeToMs < rangeFromMs` یا ورودی نامعتبر → ۰.
- در هر مرتب‌سازی روی `profitableWeeksPct`، مقدار `null` آخر می‌آید.

### ۵.۲ مرزهای ریسک و تنظیمات

به `AnalyzerRulesConfig` یک بخش اضافه می‌شود (کلید ذخیره همان `flagpro_analyzer_rules_v1`؛ فیلدهای نبوده با پیش‌فرض پر می‌شوند):

```ts
export interface RiskThresholds {
  lowMinWinRate: number;      // پیش‌فرض 60
  lowMaxEquityDdPct: number;  // پیش‌فرض 5
  lowMinActiveWeeks: number;  // پیش‌فرض 3
  medMinWinRate: number;      // پیش‌فرض 50
  medMaxEquityDdPct: number;  // پیش‌فرض 12
  medMinActiveWeeks: number;  // پیش‌فرض 2
}
export const DEFAULT_RISK_THRESHOLDS: RiskThresholds;
export function sanitizeRiskThresholds(raw: Partial<RiskThresholds> | undefined): RiskThresholds;
```

`sanitizeRiskThresholds`: وین‌ریت‌ها در ۰..۱۰۰، افت‌ها در ۰٫۱..۱۰۰، هفته‌ها عدد صحیح ۱..۵۲؛ مقدار نامعتبر → پیش‌فرض. سپس سازگاری: `medMinWinRate ≤ lowMinWinRate`، `medMaxEquityDdPct ≥ lowMaxEquityDdPct`، `medMinActiveWeeks ≤ lowMinActiveWeeks` (در صورت تناقض، مقدار «متوسط» به مقدار «کم‌ریسک» چسبانده می‌شود).

**دسته‌بندی** (تابع خالص، قابل تست جدا):

```ts
export type RiskClass = 'low' | 'medium' | 'high';
export function classifyRisk(
  m: { winRate: number; maxDdPct: number; activeWeeks: number },
  t: RiskThresholds
): RiskClass;
```

- `low`: `winRate ≥ lowMinWinRate` و `maxDdPct ≤ lowMaxEquityDdPct` و `activeWeeks ≥ lowMinActiveWeeks`
- `medium`: `low` نیست و `winRate ≥ medMinWinRate` و `maxDdPct ≤ medMaxEquityDdPct` و `activeWeeks ≥ medMinActiveWeeks`
- `high`: بقیه. استراتژی `accountWiped` همیشه `high`.

شرط «حداقل هفتهٔ فعال» تصمیم طراح است (مالک فقط وین‌ریت و افت را گفت): بدون آن، استراتژی‌ای با ۳ معامله در یک هفته «کم‌ریسک» می‌شد، در حالی که با مالک توافق شد چنین موردی در دستهٔ پرریسک بنشیند. در تنظیمات قابل تغییر است.

### ۵.۳ موتور جستجو (`backtestAnalyzer.ts`)

تابع جدید؛ بدنهٔ فعلی `extractTopStrategies` به یک هستهٔ مشترک داخلی منتقل می‌شود:

```ts
export interface StrategyCategories {
  low: OptimizerProfile[];
  medium: OptimizerProfile[];
  high: OptimizerProfile[];
  topProfit: OptimizerProfile[];
  totalWeeks: number;
}
export function extractStrategyCategories(params: {
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4AndAbove: boolean;
  minSample: number;
  maxEquityDdCapPct?: number;
  riskThresholds: RiskThresholds;
  topNPerCategory?: number; // پیش‌فرض 20
  debug?: OptimizerDebug;
}): StrategyCategories;
```

- `extractTopStrategies` با همان امضا و **همان خروجی فعلی** می‌ماند (فقط پنج فهرست قدیمی مرحلهٔ اول، همان امتیاز جامع، همان مرتب‌سازی O-02). فیلدهای جدید پروفایل (پایین) را هم پر می‌کند، با `DEFAULT_RISK_THRESHOLDS`.
- **مرحلهٔ اول (فقط در مسیر `extractStrategyCategories`)** — دو فهرست برتر جدید کنار پنج فهرست موجود:
  - `byLowRisk`: فقط کاندیداهایی با `wr ≥ lowMinWinRate`؛ مرتب بر اساس `retRatio` نزولی (همان `net / max(startBal*0.05, gl*0.25 + startBal*0.05)` موجود)، بعد `netProfit` نزولی.
  - `byMedRisk`: فقط `medMinWinRate ≤ wr < lowMinWinRate` (تصمیم مالک، ۲۰۲۶-۱۲-۰۳)؛ همان ترتیب.
  - **اندازهٔ فهرست‌ها در مسیر جدید (تصمیم طراح، برای ثابت ماندن هزینهٔ مرحلهٔ دوم):** `byScore` ۲۵، `byProfit` ۲۰، `byPf` ۱۰، `byWr` ۱۰، `byLowGl` ۱۰، `byLowRisk` ۱۵، `byMedRisk` ۱۵ = ۱۰۵. در مسیر `extractTopStrategies` اندازه‌ها همان قبلی (۳۵/۲۵/۱۵/۱۵/۱۵) و دو فهرست جدید خاموش.
  - ادغام چرخشی (round-robin) روی هفت فهرست؛ `stage2Cap = 150` بدون تغییر.
  - در مرحلهٔ اول افت دقیق و هفته‌ها معلوم نیست؛ این دو فهرست فقط «نامزد» می‌آورند و دسته‌بندی قطعی بعد از مرحلهٔ دوم است.
  - `OptimizerDebug.stage1Lists` دو کلید اختیاری `byLowRisk` و `byMedRisk` می‌گیرد.
- **مرحلهٔ دوم** بدون تغییر در اعداد شبیه‌سازی. امروز با `kpisOnly: true` آرایهٔ `evaluatedTrades` خالی برمی‌گردد؛ `computePortfolioSimulation` یک گزینهٔ جدید `collectTrades?: boolean` می‌گیرد که با `kpisOnly` هم `evaluatedTrades` را پر می‌کند ولی منحنی (`curve`) همچنان ساخته نمی‌شود. KPIها با و بدون این گزینه باید دقیقاً یکی باشند. مرحلهٔ دوم با `{ kpisOnly: true, alreadySorted: true, collectTrades: true }` صدا زده می‌شود، سپس `computeWeeklyStats` روی همان `evaluatedTrades` و بعد `classifyRisk` با `kpis.winRate` و `kpis.maxEquityDdPct` (اعداد دقیق مرحلهٔ دوم، نه تقریب مرحلهٔ اول).
- **فیلدهای جدید `OptimizerProfile`:** `riskClass: RiskClass`، `activeWeeks`، `profitableWeeks`، `totalWeeks`، `worstWeekMoney`، `profitableWeeksPct: number | null`.
- **خروجی هر دسته** (حذف تکراری همان منطق موجودِ «مجموعهٔ معاملهٔ یکسان» قبل از دسته‌بندی؛ یک پروفایل می‌تواند هم در دستهٔ ریسک خودش و هم در `topProfit` بیاید؛ `rank` از ۱ در هر فهرست؛ ردیف‌های `accountWiped` مثل الان فقط وقتی می‌آیند که هیچ چیز دیگری نمانده باشد):

| فهرست | عضویت | ترتیب پیش‌فرض |
|---|---|---|
| `low` | `riskClass = 'low'` | `oosConsistent` اول، بعد `profitableWeeksPct` نزولی، `returnToDdRatio` نزولی، `netProfit` نزولی |
| `medium` | `riskClass = 'medium'` | `oosConsistent` اول، بعد `returnToDdRatio` نزولی، `netProfit` نزولی |
| `high` | `riskClass = 'high'` | `netProfit` نزولی، بعد `profitFactor` نزولی |
| `topProfit` | همه (هر سه دسته) | `netProfit` نزولی، بعد `profitFactor` نزولی |

  در همهٔ فهرست‌ها گره‌گشای نهایی همان ترتیب قطعی موجود است (`slMode`، `exitModel`، `sessionId`).
  تصمیم طراح: اولویت «پایدار در ۳۰٪ آخر» (O-02) فقط در دو دستهٔ کم‌ریسک و متوسط می‌ماند؛ در «پرریسک» و «پرسودترین» فقط سود ملاک است و وضعیت ۳۰٪ آخر به‌صورت نشان روی ردیف دیده می‌شود.
- فیلتر `maxEquityDdCapPct` و قاعدهٔ `accountWiped` مثل الان روی همه اعمال می‌شود.

### ۵.۴ نمای «بررسی هوشمند» (`BacktestAnalyzerView.tsx`)

- فراخوانی `extractTopStrategies` در این نما (دو جا) با `extractStrategyCategories` جایگزین می‌شود.
- **چهار زبانه** بالای جدول استراتژی‌های برتر: «کم‌ریسک»، «ریسک متوسط»، «پرریسک»، «پرسودترین»، هر کدام با تعداد ردیف‌هایش. زبانهٔ پیش‌فرض: «کم‌ریسک» اگر خالی نیست، وگرنه اولین زبانهٔ غیرخالی به همین ترتیب.
- زبانهٔ خالی: «با مرزهای فعلی استراتژی‌ای در این دسته پیدا نشد؛ مرزها را در تنظیمات تغییر دهید.»
- **مرتب‌سازی:** `StrategyRankSortBy` سه مقدار جدید می‌گیرد: `'category_default'` (پیش‌فرض جدید، برچسب «ترتیب پیشنهادی»)، `'weekly_consistency'` («پایدارترین هفتگی»: `profitableWeeksPct` نزولی، بعد `activeWeeks` نزولی)، `'worst_week'` («کمترین ضرر در بدترین هفته»: `worstWeekMoney` نزولی). شش دکمهٔ فعلی می‌مانند و روی ردیف‌های زبانهٔ فعال کار می‌کنند.
- **هر ردیف** علاوه بر اطلاعات فعلی: «هفته‌های سودده: ۳ از ۳ فعال (کل ۸)»، «بدترین هفته: ‎−$12.40»، و در زبانهٔ «پرسودترین» نشان دستهٔ ریسک همان ردیف.
- کلیک روی ردیف مثل الان همان پروفایل را روی داشبورد اعمال می‌کند.
- **تنظیمات:** کنار «حداقل تعداد معامله» یک بخش «مرزهای ریسک» با شش عدد (دو ردیف کم‌ریسک/متوسط × وین‌ریت، سقف افت حساب ٪، حداقل هفتهٔ فعال) و دکمهٔ «برگشت به پیش‌فرض». تغییر هر عدد ذخیره می‌شود و جستجو دوباره اجرا می‌شود.

### ۵.۵ جدول نواحی (`nodeTypeTable.ts`، `NodeTypeTableView.tsx`)

- `buildNodeTypeTable` دو گزینهٔ اختیاری می‌گیرد: `startingBalance?: number` و `riskThresholds?: RiskThresholds`.
- فیلدهای جدید `NodeTypeRow`: `activeWeeks`، `profitableWeeks`، `totalWeeks`، `worstWeekMoney`، `zoneDdPct: number | null`، `riskClass: RiskClass | null`.
- آمار هفتگی ناحیه با `computeWeeklyStats` روی معامله‌های همان ناحیه؛ بازه = اولین تا آخرین ورود کل معامله‌های ورودی جدول، **قبل از** اعمال `tfFilter`، تا «کل هفته‌ها» با عوض شدن فیلتر تایم ثابت بماند.
- `startingBalance` با همان کف موتور پول استفاده می‌شود: `Math.max(10, startingBalance || 100)`.
- صدازننده‌ها: `FlagProDashboardApp.tsx` (`moneyCfg` دارد) و `NodeTypeTableView.tsx` (ندارد؛ دو prop جدید `startingBalance` و `riskThresholds` می‌گیرد که از `FlagProDashboardApp` پاس داده می‌شود؛ `riskThresholds` از `loadAnalyzerRules()`).
- **افت ناحیه (تصمیم طراح):** بیشترین افت «قله تا دره» در جمع تجمعی سود خالص معامله‌های **بسته‌شدهٔ همان ناحیه** به ترتیب زمان ورود، تقسیم بر `startingBalance`، به درصد. این افتِ بسته‌شده است نه شناور، چون جدول نواحی شبیه‌سازی شناور ندارد؛ در راهنمای ستون نوشته می‌شود «افت این ناحیه به‌تنهایی، روی معامله‌های بسته».
- `riskClass` ناحیه با همان `classifyRisk` (وین‌ریت ناحیه، `zoneDdPct`، `activeWeeks`)؛ وقتی `startingBalance` داده نشده یا ناحیه معاملهٔ بسته ندارد → `null`.
- در `NodeTypeTableView` دو ستون جدید («هفته‌های سودده»، «بدترین هفته») و یک نشان ریسک کنار نام ناحیه (کم / متوسط / پر) با قابلیت مرتب‌سازی روی هر دو ستون.

## ۶. تست‌ها (حداقل)

- `weekStartMsUtc` و `computeWeeklyStats`: مرز دوشنبه/یکشنبه، هفتهٔ بدون معامله شمرده نشود، معاملهٔ باز شمرده نشود، `totalWeeks` از بازه، بدترین هفتهٔ مثبت.
- `classifyRisk` و `sanitizeRiskThresholds`: هر مرز، تناقض بین مرزها، `accountWiped`.
- `extractStrategyCategories`: قطعی بودن؛ هر ردیف `low` شرط‌ها را دارد؛ `topProfit` به ترتیب سود؛ استراتژی کم‌ریسکِ کم‌سود که در `extractTopStrategies` بالا نمی‌آید در `low` دیده شود (اثبات سهمیه)؛ استراتژی «۱ از ۱ هفته» در `high`.
- `extractTopStrategies`: تست‌های موجود بدون تغییر سبز بمانند.
- `buildNodeTypeTable`: فیلدهای هفتگی، افت ناحیه، برچسب ریسک.
- ذخیره/بازیابی تنظیمات با فیلدهای جدید و با دادهٔ قدیمی بدون این فیلدها.

## ۷. آنچه به سازنده واگذار شده

- شکل دقیق زبانه‌ها و چیدمان ستون‌ها مطابق سبک موجود همان نما (`fp-badge` و ...).
- نحوهٔ دسترسی به معامله‌های ارزیابی‌شده در مرحلهٔ دوم بدون ساخت منحنی.
- نام‌گذاری داخلی و تقسیم تابع هستهٔ مشترک، به شرط حفظ امضاها و رفتارهای این سند.
- ثبت در `docs/FLAGPRO_FEATURES_LOG.md` (بخش جدید).
