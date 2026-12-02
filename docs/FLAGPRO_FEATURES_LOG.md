# دفترچه ثبت فیچرها و قوانین ثابت FlagPro Dashboard & Analyzer

این سند مرجع دائمی تمام قوانین معاملاتی، فیچرهای درخواستی و پیاده‌سازی‌های انجام‌شده روی داشبورد و تحلیلگر هوشمند است.

---

## ۱. قوانین ثابت استراتژی (ذخیره‌شده در `localStorage` با کلید `flagpro_analyzer_rules_v1`)
- **عدم معامله روی تایم‌فریم `4h` (`H4`) و بالاتر (`D1`, `W1`) — `excludeH4Plus: true`:**
  - باکس‌های `H4`، `D1` و `W1` در محاسبات ساختار (مانند `useAsIndepPivot`) باقی می‌مانند، اما در تحلیل، بهینه‌سازی و شبیه‌سازی معاملات وارد نمی‌شوند.
- **نگهداری تمام نواحی سودده (بدون سقف ۱۲تایی):**
  - در `recommendedZones` ([backtestAnalyzer.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts)) تمام نواحی با `netMoney > 0`، `(profitFactor ?? 0) >= 1.0` و حداقل نمونه (`Math.max(2, minSample)`) نمایش داده می‌شوند (از جمله ستاپ‌های سودده تایم‌فریم `M1`).
- **حداقل تعداد نمونه برای پذیرش ناحیه (`minSample`):**
  - پیش‌فرض `3` (حداقل `2`)، قابل تغییر و ذخیره در نوار تنظیمات.
- **اجرای خودکار و همیشگی بررسی هوشمند (`autoRunSmart: true`):**
  - به محض باز شدن داشبورد، تغییر بک‌تست، تغییر مدل خروج یا تغییر فیلترهای ضد استاپ، بررسی هوشمند به‌صورت خودکار اجرا و روی کل منوها اعمال می‌شود و هدف انتخابی کاربر (`preferredGoal`) را حفظ می‌کند.

---

## ۲. بهینه‌ساز چندهدفه استراتژی (`optimizeAnalyzerStrategies`)
در [backtestAnalyzer.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts) تمام ترکیب‌های زیرمجموعه‌های تایم‌فریم، ساعت‌های معامله (همه ۲۴ ساعت در برابر ساعت‌های با برآیند مثبت)، آستانه‌های پرافیت فاکتور، جهت معامله (`ALL` / `BUY` / `SELL`) **و تمام مدل‌های مدیریت خروج (`EXIT_STRATEGY_MODELS`)** با `computePortfolioSimulation` شبیه‌سازی و ۴ پروفایل برتر به همراه بهترین مدل خروج برای هر هدف استخراج و هنگام انتخاب اعمال می‌شوند:
1. **`min_dd` — کمترین افت حساب (`Min DD`)**
2. **`max_pf` — بیشترین پرافیت فاکتور (`Max PF`)**
3. **`max_wr` — بیشترین وین‌ریت (`Max WR`)**
4. **`max_profit` — بیشترین سود مالی (`Max Profit`)**

---

## ۳. مدل‌های مدیریت خروج و سیو سود (`EXIT_STRATEGY_MODELS`)
در [analyticsEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts) مدل‌های خروج زیر پیاده‌سازی و هم در نوار بالای داشبورد، هم در تب مقایسه مدل‌های خروج و هم داخل تحلیلگر هوشمند قابل انتخاب هستند:
1. **`scale_out_be`**: پلکانی ۴ پله (`25%` در `TP1..TP4` + تریلینگ `SL` به `BE` / `TP1` / `TP2`)
2. **`scale_25_tp1_75_tp2`**: `25%` روی `TP1` (`+0.25R`) + ریسک‌فری به `BE` / `75%` روی `TP2` (حداکثر `+1.75R`)
3. **`scale_50_tp1_50_tp2`**: پلکانی کلاسیک `50%` روی `TP1` (`+0.50R`) + ریسک‌فری به `BE` / `50%` روی `TP2` (حداکثر `+1.50R`)
4. **`scale_25_tp1_75_tp3`**: `25%` روی `TP1` (`+0.25R`) + ریسک‌فری به `BE` / `75%` رانر تا `TP3` (حداکثر `+2.50R`)
5. **`scale_50_tp1_50_tp3`**: `50%` روی `TP1` (`+0.50R`) + ریسک‌فری به `BE` / `50%` رانر تا `TP3` (حداکثر `+2.00R`)
6. **`be_tp1_full_tp2`**: فقط ریسک‌فری روی `TP1` (`0%` خروج) / `100%` روی `TP2` (`+2.00R` یا `0R` در `BE`)
7. **`fixed_1r` .. `fixed_4r`**: خروج یکجا بدون ریسک‌فری روی `TP1` تا `TP4`

---

## ۴. یکپارچگی فیلترهای تحلیلگر هوشمند و فیلترهای ضد استاپ
- **همگام‌سازی زنده (`onSyncFilter`)**: هر تغییر در [BacktestAnalyzerView.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx) بلافاصله روی `activeSetups` در [FlagProDashboardApp.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx) و تمام تب‌های داشبورد اعمال می‌شود.
- **فیلترهای ضد استاپ قابل فعال‌سازی (`ANTI_SL_FILTER_DEFS` / `setupMatchesAnyAntiSlFilter`)**: ۶ فیلتر ضد استاپ (`night`, `pre_london`, `toxic`, `single_ls`, `pure_flag`, `friction`) در تب فیلترها قابل روشن/خاموش کردن (با ذخیره در `flagpro_antisl_filters_v1`) و اعمال هم‌زمان روی کل داشبورد و ورودی تحلیلگر هوشمند هستند.
- **نوار وضعیت زنده بالای داشبورد**: نمایش تعداد معاملات فعال فعلی، فیلتر تحلیلگر فعال، و فیلترهای ضد استاپ روشن با دکمه‌های پاک‌سازی سریع.

---

## ۵. نمایش معامله و بازبینی روی چارت
- نمایش باکس معامله، خطوط `Entry` / `SL` / `TP1..TP4` تا زمان خروج و دلیل خروج در [inspectTrade.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/overlay/inspectTrade.ts) و [flagProCanvasLayer.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/overlay/flagProCanvasLayer.ts).

---

## ۶. محاسبه افت لحظه‌ای حساب / ضرر شناور معاملات باز (`Max Equity Drawdown` — سبک MT5) [پیاده‌سازی شده ✓]
- **شرح ویژگی:** مشابه متاتریدر (MT5)، اگر معامله‌ای پس از باز شدن به سمت حد ضرر برود (حتی اگر در نهایت با سود یا `BE` بسته شود)، بیشترین افت شناور آن (`MAE` / Maximum Adverse Excursion) و هم‌زمانی ضرر شناور چند معامله باز در محاسبه **`Equity Max Drawdown`** لحاظ شود.
- **نحوه پیاده‌سازی پیشنهادی:**
  1. ثبت `maeR` (حداکثر افت شناور بر حسب `R` بین `entryTimeMs` تا `exitTimeMs`) و `maeTimeMs` در `simulateSingleModeLifecycle` ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts)) و `SlModeOutcome` ([types.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/types.ts)).
  2. افزودن محاسبه `maxEquityDdMoney` و `maxEquityDdPct` (در کنار `maxDdMoney` فعلی برای Balance) داخل `computePortfolioSimulation` ([analyticsEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts)) با در نظر گرفتن معاملات هم‌زمان باز.
  3. نمایش **Equity Max DD (شناور MT5)** روی کارت‌های KPI، نمودار اکوئیتی و معیار رتبه‌بندی `min_dd` در بهینه‌ساز هوشمند.

---

## ۷. مقایسه ۴ مدل استاپ‌لاس (`Stop-Loss Battle`) [پیاده‌سازی شده ✓]
- در هر اجرای بک‌تست ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts)) هر ۴ مدل استاپ‌لاس (`fixed_pips`, `atr_buffer`, `pure_atr`, `box_percent`) به‌طور پیش‌فرض و هم‌زمان محاسبه و در `slModes` ذخیره می‌شوند و در تب «⚔️ نبرد ۴ مدل استاپ‌لاس» مقایسه می‌شوند. نیازی به تکرار تنظیمات استاپ در فرم «بک‌تست عمیق» نیست.

---

## ۸. تدقیق شبیه‌ساز ۳-ترک و کنترل Overfitting (۷۰٪/۳۰٪) [پیاده‌سازی شده ✓]
- **شبیه‌سازی ۳ ترک مجزا در `simulateSlTrack` ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts)):**
  - علاوه بر ترک استاپ ثابت (`fixed`) و پلکانی ۴ پله (`scale_out` با `scaleOutClosed`, `scaleOutExitTimeMs`, `scaleOutMaeR`)، ترک اختصاصی `be_only` (`beOnlyHitTP`, `beOnlyClosed`, `beOnlyExitTimeMs`, `beOnlyMaeR`) نیز اضافه شد تا تمام مدل‌های ۲۵٪/۷۵٪ و ۵۰٪/۵۰٪ با ریسک‌فری خالص بدون هیچ تقریبی محاسبه شوند.
- **موتور رویدادمحور `MinCloseEventHeap` بدون Double-Counting ([analyticsEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts)):**
  - محاسبه `maxDdMoney` (در زمان واقعی `exitTimeMs`) و `maxEquityDdMoney` (با خروج `maeMoney` در لحظه بسته شدن معامله) با حفظ پیچیدگی سریع `O(n log k)`.
- **بررسی پایداری Out-of-Sample (`۳۰٪ اخیر`) در بهینه‌ساز هوشمند ([backtestAnalyzer.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts)):**
  - اولویت انتخاب پروفایل‌ها به استراتژی‌هایی داده می‌شود که در ۳۰٪ پایانی دوره نیز سودده (`oosConsistent`) باقی مانده‌اند، به همراه نمایش وضعیت پایداری (`last30Pf`, `last30NetMoney`) روی هر کارت در [BacktestAnalyzerView.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx).
- **توقف موقت خودکار پس از پاک‌کردن دستی فیلتر (`autoSmartPaused`):**
  - در صورت زدن «پاک‌کردن فیلتر تحلیلگر» در [FlagProDashboardApp.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx)، اجرای خودکار هنگام بازگشت به تب تحلیلگر فیلتر را به‌زور اعمال نمی‌کند تا زمانی که خود کاربر مجدداً انتخاب یا اسکن کند.

---

## ۹. باگ کشف‌شده و اصلاح‌شده: صدور معامله خلاف جهت روی گره‌ها (`BUY` فقط روی صعودی، `SELL` فقط روی نزولی) [بررسی و اصلاح شد ✓]
- **باگ کشف‌شده در بررسی عمیق:**
  - در نقش‌های **`RS`** ([flagNamingEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/flagNamingEngine.ts))، **`Swap`** ([boxExtension.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/boxExtension.ts)) و **`LS` هم‌تایم‌فریم** ([boxDetector.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/boxDetector.ts))، جهت شکست خودِ گره هدف (`cand.isBullish`) چک نمی‌شد و اولویت قطبیت بین `getEffectiveBoxBullish` و `resolveTradeDirection` ([nodeIdentity.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts)) متفاوت بود؛ در نتیجه ممکن بود روی یک باکس صعودی دستور `SELL` و روی باکس نزولی دستور `BUY` صادر شود.
- **اصلاح انجام‌شده:**
  - تگ‌گذاری `RS`، `Swap` و `LS` هم‌تایم‌فریم فقط روی باکس هم‌جهت (`cand.isBullish === wantBull`) انجام می‌شود و `getEffectiveBoxBullish` با `resolveTradeDirection` هم‌تراز شد تا همیشه روی گره صعودی فقط `BUY` و روی نزولی فقط `SELL` صادر شود.

---

## ۱۰. باگ‌های شبیه‌ساز خروج از باکس، شکست `1m` و لحظه ورود (`Entry / Departure Audit`) [پیاده‌سازی شد ✓]
در بررسی عمیق مشخص شد که گاهی معامله (`BUY` یا `SELL`) قبل از اینکه خروج واضحی روی چارت دیده شود فعال می‌شد؛ موارد زیر اصلاح و با تست تثبیت شدند:
1. **حذف میانبرِ `c.close < entryPrice` / `c.close > entryPrice` در `didDepart` ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts)):**
   - اکنون عبور واقعی از `minDeparturePrice` شرط لازم خروج از باکس است تا بسته شدن‌های جزئی ۱ پوینتی باعث ورود زودهنگام نشوند.
2. **هماهنگی تایید شکست بین چارت زنده و بک‌تست واک‌فوروارد ([boxDetector.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/boxDetector.ts), [runner.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/backtest/runner.ts), [tradeSimulator.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/tradeSimulator.ts)):**
   - هم‌ترازی سری‌های ورود و قوانین تایید شکست بین حالت لایو و بک‌تست.
3. **چک کردن `SL` در همان کندل ورود و کندل اول اسکن ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts)):**
   - برخورد هم‌زمان به حد ضرر در همان کندل ورود و در اولین کندل اسکن به‌درستی ثبت می‌شود.

---

## ۱۱. بهینه‌ساز هوشمند مدیریت خروج (TP) و بازطراحی رابط داشبورد FlagPro [پیاده‌سازی شد ✓]
- بهینه‌سازی مشترک قوانین تحلیلگر هوشمند همراه با انتخاب خودکار بهترین مدل مدیریت خروج (`EXIT_STRATEGY_MODELS`) در [backtestAnalyzer.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts) و [analyticsEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts) با استقلال کامل از فیلتر ظاهری داشبورد (`uiFilter`).
- بازطراحی و یکپارچه‌سازی نمای کلی داشبورد، تب‌های بهینه‌سازی، پایش، جدول گره‌ها و نوار وضعیت در [FlagProDashboardApp.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx) و کامپوننت‌های داشبورد.

---

## ۱۲. هم‌ترازی دیتای چندتایم‌فریمی، ریپلای و رسم‌ها هنگام سوییچ تایم‌فریم (`15m <-> 1m`) [پیاده‌سازی شد ✓]
- **ترمیم حفره‌های کش در بک‌اند ([cache_service.py](file:///d:/work/tradingview/Pro-Charts/backend/cache_service.py)):**
  - افزودن `_heal_interior_gaps`، `_is_expected_weekend_gap` و `_resample_window_from_finer` در `get_candles` و `get_candles_window` برای پرکردن حفره‌های میانی غیرتعطیلات (مثلاً شکاف‌های بین دیتای Dukascopy و MT5 روی `15m`/`5m`/`1m`) از MT5 یا ریسمپل صعودی از تایم ریزتر (`1m` با `INSERT OR IGNORE`).
- **حفظ تاریخچه و اسکرول چارت در سوییچ تایم‌فریم ([replayChartView.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/services/replayChartView.ts), [useChartStore.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/store/useChartStore.ts), [ChartContainer.tsx](file:///d:/work/tradingview/Pro-Charts/frontend/src/components/ChartContainer.tsx)):**
  - هنگام پایین رفتن از تایم بالاتر به `1m` در حالت زنده یا Replay، تاریخچهٔ تایم پایین تا محدودهٔ دید قبلی لود و اسکرول تاریخی کاربر حفظ می‌شود.
- **جلوگیری از چسبیدن رسم‌های خارج از بازه ([index.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/overlays/index.ts)):**
  - تابع `resolveOverlayCoordinates` نقاط خارج از محدودهٔ کندل‌های لودشده را خطی به چپ/راست برون‌یابی می‌کند تا روی اولین یا آخرین کندل چارت جمع نشوند.

---

## ۱۳. قانون قطعی: نمایش انحصاری باکس‌های واقعی بدون ساخت گرهٔ مصنوعی (`reactionEngine.ts`) [پیاده‌سازی شد ✓]
- **تصمیم ثابت کاربر:** در رادار واکنش (`detectBoxStructuralReactions`) و کشف منشأ پیوت مستقل (`resolveIndepPivotSourceNodes`) در [reactionEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/reactionEngine.ts)، ساخت باکس‌های مصنوعی `FTR-BU` / `FTR-BE` (`findSurgicalFtrBaseBoxForPivot`) و ZigZag موقت با `swingBars: 2, depth: 4` (`buildLazyMicroPoolSlice`) به‌طور کامل حذف شد.
- از این پس فقط باکس‌های واقعیِ محاسبه‌شده در پیپ‌لاین اصلی (منطبق با تنظیمات خود کاربر در هر تایم‌فریم) برای واکنش و منشأ استفاده می‌شوند و اگر در تایم پایین‌تر باکسی تشکیل نشده باشد، گرهٔ مصنوعی روی چارت ساخته نمی‌شود و واکنش مربوط به همان باکس‌های واقعی تایم بالاتر باقی می‌ماند.

---

## ۱۴. استاندارد تاییدشدهٔ نام‌گذاری گره‌ها و زنجیرهٔ سواپ [ثبت‌شده به‌عنوان طرح مصوب — در انتظار دستور پیاده‌سازی]
برای خوانایی کامل نام گره‌ها و زنجیره‌ها در [nodeIdentity.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts)، [chainEngine.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/chainEngine.ts) و جداول داشبورد، ساختار زیر توسط کاربر تایید شد:
1. **جهت معامله با `▲ / ▼` (به‌جای `BU / BE`):**
   - `M15 ▲ Flag` (صعودی/خرید) و `M15 ▼ Flag` (نزولی/فروش).
2. **جداسازی نقش‌ها با `/` و تایم‌فریم‌های داخل پرانتز با `,`:**
   - نقش‌های خودِ باکس با `/` جدا می‌شوند و چند تایم‌فریم درون پرانتز با `,` می‌آیند تا با `/` نقش‌ها تداخل نکند: مثل `M5 ▲ Origin(H4,H1)/Swap1[Flag]` یا `M1 ▲ DP(H4)/Mouth(H4)`.
3. **شماره‌گذاری سواپ همراه با مبدأ داخل `[...]` (`Swap1[...]` / `Swap2[...]`):**
   - به‌جای `S-Flag`, `S-LS`, `S-Swap-G2` و غیره، پلهٔ سواپ با شماره (`Swap1`, `Swap2`, `Swap3`) و مبدأِ گرهٔ شکسته‌شدهٔ قبلی داخل `[...]` ذکر می‌شود:
     - یک سواپ ساده: `M5 ▲ Swap1[Flag]`، `M15 ▼ Swap1[LS]`
     - زنجیرهٔ چندسواپ متوالی:
       `[H4 ▼] ⊃ M5 ▼ Flag ➔ M5 ▲ Origin(H4)/Swap1[Flag] ➔ M5 ▼ Swap2[Origin] ➔ M5 ▲ LS(H4)/Swap3[Swap2]`

---

## ۱۵. بازبینی منطقی ۱۲-۰۳: اصلاح شبیه‌ساز، چارت و عددهای داشبورد [پیاده‌سازی شد ✓]
هر مورد با تست ثبت شده است. شناسه‌ها از فهرست `docs/superpowers/plans/2026-12-03-flagpro-logic-review-fix-tasks.md` هستند.

**شبیه‌ساز معاملات**
- **S-01 — یک باکس دو بار معامله نمی‌شود:** در بک‌تست، گره‌ای از تایم بالا (مثلاً H1) بعد از حدود ۳٫۵ روز کلید جدید می‌گرفت و دوباره معامله باز می‌کرد. حالا زمان پیوت‌ها به ابتدای کندل همان تایم‌فریم گرد می‌شود و کلید ثابت می‌ماند. (هم‌ترازی اجرا هم به ثبت‌کنندهٔ تایم‌لاین داده می‌شود.)
- **S-02 — استاپ ATR در بک‌تست:** پنجرهٔ ATR حالا دقیقاً روی لحظهٔ شکل‌گیری گره می‌ایستد؛ پس استاپ و R به اینکه برچسب کِی برای اولین بار دیده شد بستگی ندارد و با چارت زنده یکی است.
- **S-03 — استاپِ جابه‌جاشده در همان کندل:** اگر کندلی TP را بزند و همان کندل از استاپ جدید (سربه‌سر) هم رد شود، معامله همان‌جا بسته می‌شود (بدبینانه). وقتی کندل به آخرین TP می‌رسد این چک انجام نمی‌شود.
- **S-04 — لحظهٔ واقعی ورود:** روی چارت زنده، دقیقه‌های قبل از لمس واقعی دیگر برای استاپ و TP حساب نمی‌شوند؛ زمان ورود از اولین کندل ریز می‌آید که ورود را واقعاً لمس کرده.
- **S-05 — کندل ورود در MAE:** حرکت مخالفِ ناقصِ کندل ورود هم در بیشترین افت شناور (MAE) می‌آید؛ افت شناور دیگر کمتر از واقع نیست.
- **S-06 — MAE ترک fixed:** وقتی معامله بعد از یک TP با استاپ بسته می‌شود، `maeR` ترک ثابت حالا ۱ است.

**چارت**
- **C-01 — برچسب «گره بعداً حذف شد»:** فقط وقتی نوشته می‌شود که گره شکسته نشده و هنوز داخل پنجره بوده باشد؛ گره‌ای که فقط تمام شده یا از پنجره بیرون رفته دیگر علامت نمی‌خورد. باکس فریزشده بعد از بسته شدن معامله رسم نمی‌شود. روی چارت فقط علامت کوتاه ✂ می‌آید و متن کامل در تولتیپ هاور می‌ماند. کلید گره دفتر معاملات هم با بک‌تست یکی شد. معامله همیشه در آمار می‌ماند.

**عددهای داشبورد**
- **D-01:** زمان بُردِ رانر حالا لحظهٔ لمس تارگت رانر است، نه آخر ترک سربه‌سر؛ افت حساب و تعداد معاملات هم‌زمان درست‌تر شد.
- **D-02:** نمودار رشد و سقف بالانس حالا با کارت افت حساب هم‌خوان است: سود هر معامله در لحظهٔ خروجش اعمال می‌شود (نگاه به آینده حذف شد). منحنی برای هر معامله یک نقطهٔ ورود و (اگر بسته شده) یک نقطهٔ خروج دارد.
- **D-03:** در جدول Mouth وقتی جهت شکست معلوم نیست، معامله فقط در ردیف کل می‌آید و در «هم‌جهت/خلاف‌جهت» شمرده نمی‌شود.
- **D-04:** بالای جدول گره‌ها و Mouth/DP نوشته می‌شود که جدول روی همهٔ معاملات خام است؛ یک کلید هم برای نمایش با فیلتر فعال اضافه شد.
- **D-05:** میانگین سود و میانگین R روی معاملات بسته حساب می‌شود (نه باز). تعداد بسته، باز و سربه‌سر هم حساب و زیر وین‌ریت نشان داده می‌شود. تعریف وین‌ریت عوض نشد.
- **D-06:** یک قاعدهٔ مشترک برای برد/باخت: برد = سود خالص بعد از کمیسیون مثبت، باخت = منفی. معامله‌ای که با R صفر بسته شده سربه‌سر می‌ماند.
- **D-07:** آمار خلاصهٔ اسنپ‌شات و دفتر معاملات هم با همین تعریف‌ها حساب می‌شود (برد و جمع R فقط روی معاملات بسته).

---

## ۱۶. بازبینی منطقی ۱۲-۰۳: اصلاح بررسی هوشمند (بهینه‌ساز) [پیاده‌سازی شد ✓]
- **O-01 — قیف مرحلهٔ دوم:** هر پنج فهرست (امتیاز، سود، PF، وین‌ریت، کمترین ضرر) مرتب می‌شوند و به نوبت وارد مرحلهٔ دوم می‌شوند؛ پس مرتب‌سازی جدول بر اساس PF یا وین‌ریت دیگر فقط روی چند ردیف امتیاز ترکیبی نیست. سقف کاندیداها ۱۵۰ است.
- **O-06 — ردیف تکراری:** ترکیب‌هایی که دقیقاً همان مجموعهٔ معامله را می‌دهند (مثلاً سشن‌های مختلف با ساعت‌های مشترک) دیگر چند جا در فهرست‌ها نمی‌نشینند و جای ردیف‌های متفاوت را نمی‌گیرند.
- **O-05 — حساب صفرشده:** استراتژی‌ای که افت شناورش به ۱۰۰٪ می‌رسد حذف می‌شود. اگر هیچ چیز دیگری نماند، همان‌ها با هشدار قرمز «حساب صفر می‌شود» نشان داده می‌شوند و هیچ‌وقت خودکار اعمال نمی‌شوند.
- **O-02 — اولویت ۳۰٪ آخر:** استراتژی‌ای که در ۳۰٪ آخر هم سودده مانده همیشه بالاتر از استراتژی‌ای قرار می‌گیرد که در آن بخش ضرر داده. این فقط در مرتب‌سازی پیش‌فرض (امتیاز ترکیبی) است؛ مرتب‌سازی‌های دستی شما همان‌طور می‌مانند.
- **O-03 — «پایدار» بدون معامله:** استراتژی‌ای که در ۳۰٪ آخر کمتر از ۳ معامله دارد دیگر «پایدار» نیست و امتیاز پایداری ندارد؛ در جدول تعداد معاملهٔ ۳۰٪ آخر و عبارت «آزمون‌نشده (معاملهٔ کافی در ۳۰٪ آخر نیست)» نشان داده می‌شود. اگر همهٔ معاملات یک زمان دارند (بازهٔ زمانی ندارد) همان ۱۰ امتیاز کامل می‌ماند.
- **O-04 — نشت داده:** اگر ۷۰٪ اول کمتر از ۱۵ معامله داشته باشد، نواحی با کل دیتا انتخاب می‌شوند؛ در این حالت آمار ۳۰٪ آخر اصلاً حساب نمی‌شود و ردیف‌ها «آزمون‌نشده» با امتیاز پایداری صفر هستند. در جدول نوشته می‌شود «دیتای کافی برای آزمون ۷۰/۳۰ نیست».
- **O-07 — متن «ناحیه حذف شد»:** متن حالا از خودِ پروفایل اعمال‌شده ساخته می‌شود: چند ناحیه از چند ناحیه نگه داشته شد، مدل استاپ، خروج، سشن، جهت، و «سود خالص قبل ← بعد». عدد «جلوگیری از X دلار ضرر» حذف شد. اگر پروفایلی اعمال نشد یا همه حساب را صفر می‌کنند، متن همین را می‌گوید.
- **O-08 — What-If:** تعداد معاملات «اگر فقط نواحی پیشنهادی معامله می‌شد» برای گره‌های چندنقشی (مثل Origin و DP هم‌زمان) درست شمرده می‌شود؛ قبلاً صفر می‌شد.
- **کنار آن (از گروه D):** حداقل نمونه و ستون تعداد معاملات پروفایل‌ها از معاملات بستهٔ واقعی می‌آید و برد/باخت همان قاعدهٔ D-06 را دارد.
- **بدون تغییر (تصمیم شما):** استراتژی با نمونهٔ خیلی کم هنوز می‌تواند بالا بیاید؛ حداقل نمونه و فرمول امتیاز برای نمونهٔ کم عوض نشد.
