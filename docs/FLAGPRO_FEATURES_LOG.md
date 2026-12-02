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

## ۱۰. باگ‌های کشف‌شده در شبیه‌ساز خروج از باکس و لحظه ورود (`Entry / Departure Audit`) [ثبت‌شده برای تصمیم / پیاده‌سازی آتی]
در بررسی عمیق مشخص شد که گاهی معامله (`BUY` یا `SELL`) قبل از اینکه خروج واضحی روی چارت دیده شود فعال می‌شد؛ ریشه‌های این باگ به ترتیب زیر ثبت شدند:
1. **میانبرِ `c.close < entryPrice` / `c.close > entryPrice` در `didDepart` ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts#L419-L422)):**
   - با وجود تعریف `minDeparturePrice` (`±15%` ارتفاع باکس بیرون از `entryPrice`)، وجود `c.close < entryPrice` (یا `>`) باعث می‌شود حتی با **۱ پوینت** بسته شدنِ کندل `1m` بیرون از لبه باکس، `departedBar` تایید شود و کندل بعدی بدون فاصله‌گیری واقعی از باکس وارد معامله شود.
2. **تایید شکست روی کندل `1m` بدون بافر ([boxDetector.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/boxDetector.ts#L401) و [runner.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/backtest/runner.ts#L160)):**
   - در بک‌تست واک‌فوروارد (`chartTf = '1m'`)، شدوی ۱ پوینتی زیر/بالای باکس در `1m` باکس‌های تایم‌فریم بالاتر (`5m`/`15m`/`1h`) را تاییدشده فرض می‌کند، و ناهماهنگی با `entrySeries` در چارت زنده ([tradeSimulator.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/tradeSimulator.ts#L183)) وجود دارد.
3. **عدم چک خوردن `SL` در همان کندل ورود و کندل اول اسکن ([singleNodeSim.ts](file:///d:/work/tradingview/Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts#L414-L463)):**
   - وقتی در یک کندل، هم `touchedEntry` و هم `activeSlPrice` زده شود، چون بررسی خروج از کندل بعدی (`+ 1`) شروع می‌شود، استاپ در همان کندل ورود ثبت نمی‌شود؛ و در `k === scanStartIdx` شرط `k > scanStartIdx` خوردن `SL` را چک نمی‌کند.
