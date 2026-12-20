# تسک‌های ثبت زمینهٔ لحظهٔ ورود، مانع روبرو، روند جاری و کشف خودکار ستاپ‌های تریدری (`N-10` / `W-02`: `C-02` تا `C-05`)

> **مخصوص مدل اجرایی (Cheap/Fast Execution Model):** این سند طبق استاندارد `cheap-model-task-handoff` نوشته شده است. تسک‌ها را دقیقاً به ترتیب `C-02` ← `C-03` ← `C-04` ← `C-05` اجرا کن.
> **قانون مخزن (`GEMINI.md`):** بدون دستور مستقیم کاربر `git commit` یا `git push` نزن. هیچ نگاه به آینده‌ای (`Look-Ahead`) مجاز نیست؛ تمامی محاسبات لحظهٔ ورود باید صرفاً از کندل‌های بسته‌شده تا `entryTimeMs` و باکس‌های زنده‌ای که تا `entryTimeMs` تأیید شده‌اند استفاده کنند. تمام مبالغ دلاری نمایشی (`$`) از `formatWholeDollar` رد شوند.

---

## C-02 — موتور علیّتی (بدون نگاه به آینده) محاسبهٔ «زمینهٔ لحظهٔ ورود (`EntryMarketContext`)» + نقشهٔ داده

- **هدف و علت ریشه‌ای:**
  در حال حاضر کنار هر معامله فقط نام خودِ گره و باکس مادرِ دربرگیرنده ثبت می‌شود، اما سه عامل کلیدی چشمی تریدر یعنی **(۱) فاصله و فضای باز تا اولین ناحیهٔ زندهٔ مخالف روبرو (`Room-to-Wall`)**، **(۲) جهت روند و موج زندهٔ `H1` و `M15` و سرعت ریزش/برگشت روی گره** و **(۳) خاستگاه حرکت (برگشت قبلی قیمت از یک باکس هم‌جهت تایم بالاتر)** ثبت نمی‌شوند. باید یک موتور خالص و ۱۰۰٪ علیّتی این اطلاعات را در لحظهٔ `entryTimeMs` محاسبه کند.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/types.ts` — تعریف تایپ `EntryMarketContext` و افزودن فیلد اختیاری `entryContext?: EntryMarketContext` به `SimulatedTradeSetup` (حدود خط ۵۵۵).
  - ایجاد فایل جدید: `frontend/src/flagpro/engine/entryContextEngine.ts`.
  - ایجاد فایل نقشهٔ داده: `docs/data-map/entry-context.md` و ثبت آن در جدول `Data` فایل `docs/data-map/README.md`.

- **تغییر دقیق موردنیاز:**
  ۱. در `frontend/src/flagpro/types.ts` تایپ زیر را تعریف و Export کن و فیلد `entryContext?: EntryMarketContext;` را روی `SimulatedTradeSetup` بگذار:
  ```ts
  export type SwingTrendDir = 'up' | 'down' | 'range';
  export type EntryTrendAlignment = 'aligned' | 'counter' | 'neutral';
  export type ApproachSpeedKind = 'gentle_pullback' | 'normal' | 'sharp_spike';
  export type RoomToWallBucket = 'blocked_lt_1r' | 'tight_1_to_2r' | 'good_2_to_3r' | 'open_3r_plus';

  export interface EntryMarketContext {
    /** جهت موج زنده در تایم H1 و M15 (صرفاً از کندل‌های بسته‌شده تا لحظه ورود) */
    h1Trend: SwingTrendDir;
    m15Trend: SwingTrendDir;
    /** آیا جهت معامله (BUY/SELL) با موج زندهٔ H1 (و در صورت رنج بودن H1، با M15) هم‌جهت است؟ */
    trendAlignment: EntryTrendAlignment;
    /** سرعت نزدیک شدن ۳ کندل آخر قبل از ورود به لبهٔ باکس */
    approachSpeed: ApproachSpeedKind;
    /** خاستگاه حرکت: آیا موج فعلی در ۴۸ ساعت گذشته از برخورد به یک باکس زندهٔ هم‌جهت تایم بالاتر (M15/H1/H4/D1) پرتاب شده است؟ */
    launchedFromHtfTf: string | null;
    launchedFromHtfRole: string | null;
    /** نزدیک‌ترین باکس زندهٔ مخالف در مسیر سود معامله (M5 و بالاتر، و هم‌تایم یا بالاتر از خود گره) */
    opposingWallTf: string | null;
    opposingWallRole: string | null;
    /** فاصلهٔ قیمتی خام تا لبهٔ ورود باکس مخالف روبرو (۰ اگر نقطهٔ ورود داخل باکس مخالف باشد؛ null اگر هیچ مانعی جلو نباشد) */
    wallDistPrice: number | null;
    roomPips: number | null;
    /** نسبت فاصله تا مانع به ریسک پایهٔ معامله (برای ۴ مدل استاپ هم می‌توان wallDistPrice را بر slModes[m].riskPrice تقسیم کرد) */
    roomR: number | null;
    roomBucket: RoomToWallBucket;
    /** خلاصهٔ کوتاه فارسی برای نمایش در ژورنال و اکسل */
    summaryFa: string;
  }
  ```
  ۲. در `frontend/src/flagpro/engine/entryContextEngine.ts` تابع خالص `computeEntryMarketContext(params)` و کمک‌تابع `resolveRoomRForSlMode(setup, slMode)` را پیاده‌سازی کن:
  - ورودی‌های `computeEntryMarketContext`:
    `{ targetBox: FlagBoxItem; isBuy: boolean; entryTimeMs: number; entryPrice: number; defaultRiskPrice: number; pipSize: number; aliveBoxesAtEntry: FlagBoxItem[]; m1Candles: Candle[]; fallbackCandles?: Candle[]; htfAlignment?: HtfAlignment; settings: FlagProSettings }`
  - **قانون طلایی ضد نگاه به آینده (`Zero Look-Ahead`):**
    - از `m1Candles` فقط کندل‌هایی را بردار که تا لحظهٔ ورود کامل بسته شده‌اند (`c.timestamp + 60_000 <= entryTimeMs` با جستجوی دودویی سریع!). اگر `m1Candles` پوشش نداشت و `fallbackCandles` داده شده بود، فقط کندل‌های با `c.timestamp + tfMs <= entryTimeMs` را بردار.
    - از `aliveBoxesAtEntry` فقط باکس‌هایی مجازند که `b.id !== targetBox.id` و تا لحظهٔ ورود تأیید شده باشند (`(b.confirmationTimeMs || b.formationTimeMs || b.t1Ms) <= entryTimeMs`) و هنوز تا `entryTimeMs` نشکسته باشند (`!b.isBroken || (b.brokenTimeMs ?? Infinity) > entryTimeMs`).
  - **الف) محاسبهٔ مانع مخالف روبرو (`opposingWall`):**
    - از بین باکس‌های مجاز در `aliveBoxesAtEntry`، باکس‌هایی را فیلتر کن که:
      ۱) جهت معامله‌شان مخالف `isBuy` است (`resolveTradeDirection(b, settings) !== isBuy`)؛
      ۲) تایم‌فریمشان حداقل `5m` و بزرگ‌تر یا مساوی تایم‌فریم `targetBox` است (`FLAGPRO_TF_SECONDS[b.tf] >= Math.max(300, FLAGPRO_TF_SECONDS[targetBox.tf])`).
    - اگر `isBuy === true` (خرید — به سمت بالا می‌رویم): باکس فروشِ مخالف در مسیر ماست اگر `b.top > entryPrice`. فاصله تا برخورد به لبهٔ پایینی آن: `distPrice = Math.max(0, b.bottom - entryPrice)`.
    - اگر `isBuy === false` (فروش — به سمت پایین می‌رویم): باکس خریدِ مخالف در مسیر ماست اگر `b.bottom < entryPrice`. فاصله تا برخورد به لبهٔ بالایی آن: `distPrice = Math.max(0, entryPrice - b.top)`.
    - نزدیک‌ترین باکس (کمترین `distPrice`؛ در صورت تساوی، تایم‌فریم بزرگ‌تر) را انتخاب کن.
    - اگر هیچ باکسی نبود: `opposingWallTf = null`، `wallDistPrice = null`، `roomPips = null`، `roomR = null`، `roomBucket = 'open_3r_plus'`.
    - اگر پیدا شد: `roomPips = Number((distPrice / safePip).toFixed(1))`، `roomR = defaultRiskPrice > 0 ? Number((distPrice / defaultRiskPrice).toFixed(2)) : 0`، و `roomBucket`:
      - `roomR < 1` ← `'blocked_lt_1r'`
      - `roomR < 2` ← `'tight_1_to_2r'`
      - `roomR < 3` ← `'good_2_to_3r'`
      - `roomR >= 3` ← `'open_3r_plus'`.
  - **ب) محاسبهٔ موج زندهٔ `H1` و `M15` و `approachSpeed`:**
    - از برش کندل‌های بسته‌شدهٔ `1m` در بازهٔ `[entryTimeMs - 16 * 3_600_000, entryTimeMs]` با `buildHtfFromM1` کندل‌های بسته‌شدهٔ `1h` و `15m` را بساز (حداکثر ۱۲ کندل آخر هر کدام؛ این برش حداکثر ۹۶۰ کندل `1m` است و زیر `0.1ms` زمان می‌برد!).
    - برای هر سری (`H1` و `M15`): اگر کمتر از ۴ کندل داشت `'range'`؛ وگرنه میانگین رنج کندل‌ها `avgR = mean(high - low)` و جابه‌جایی خالص `delta = last.close - first.open` را بگیر: اگر `delta > 0.8 * avgR * Math.sqrt(len / 4)` ← `'up'`؛ اگر `delta < -0.8 * avgR * Math.sqrt(len / 4)` ← `'down'`؛ وگرنه `'range'`.
    - `trendAlignment`: مرجع اصلی `refDir = h1Trend !== 'range' ? h1Trend : m15Trend`. اگر `refDir === 'range'` ← `'neutral'`؛ اگر `(isBuy && refDir === 'up') || (!isBuy && refDir === 'down')` ← `'aligned'`؛ وگرنه `'counter'`.
    - `approachSpeed`: روی کندل‌های بسته‌شدهٔ بلافاصله قبل از ورود (در تایم خود گره یا ۵ کندل ۱ دقیقهٔ آخر قبل از ورود)، نسبت میانگین اندازهٔ ۳ کندل آخر به میانگین ۲۰ کندل قبلی را حساب کن: بالای `2.2` ← `'sharp_spike'`، زیر `1.1` ← `'gentle_pullback'`، بینش ← `'normal'`.
  - **ج) محاسبهٔ خاستگاه حرکت (`launchedFromHtf`):**
    - به باکس‌های زندهٔ **هم‌جهت** (`resolveTradeDirection(b, settings) === isBuy`) با تایم‌فریم بزرگ‌تر از `targetBox` و حداقل `15m` (`M15, H1, H4, D1`) نگاه کن که قبل از شکل‌گیری یا ورود گرهٔ ما وجود داشته‌اند.
    - در کندل‌های بسته‌شدهٔ بین `Math.max(entryTimeMs - 48 * 3_600_000, targetBox.t1Ms - 12 * 3_600_000)` تا `entryTimeMs`، ببین آیا کمترین قیمت (`minLow` برای خرید) یا بیشترین قیمت (`maxHigh` برای فروش) وارد محدودهٔ `[b.bottom, b.top]` آن باکس تایم بالا شده (یا خود `targetBox` مستقیماً داخل یا روی لبهٔ آن شکل گرفته) است؟ اگر بله، بزرگ‌ترین تایم‌فریمِ هم‌جهتِ لمس‌شده (ترجیحاً `H1` یا `H4`، یعنی غیر از `W1` قدیمی مگر تنها گزینه باشد: اولویت `H4 > H1 > M15 > D1 > W1`) را در `launchedFromHtfTf` و `launchedFromHtfRole` (`b.nodeTypeKey || b.displayLabel`) ثبت کن!
  - **د) ساخت `summaryFa`:** یک رشتهٔ کوتاه و گویا مثل:
    `روند H1 نزولی (هم‌جهت) · خاستگاه: H1 ▼ Origin · مانع روبرو: M15 ▲ Flag (3.4R)` یا `روند H1 صعودی (خلاف جهت) · مانع روبرو: H1 ▼ Mouth (0.6R — بسته!)`.
  ۳. کمک‌تابع `resolveRoomRForSlMode(setup: SimulatedTradeSetup, slMode: StopLossMode): { roomR: number | null; roomBucket: RoomToWallBucket }`:
  - اگر `setup.entryContext?.wallDistPrice == null` بود، `{ roomR: null, roomBucket: 'open_3r_plus' }` برگردان؛ وگرنه `riskPrice = setup.slModes?.[slMode]?.riskPrice ?? setup.risk` را بگیر و `roomR` و `roomBucket` دقیقِ همان مدل استاپ را برگردان!
  ۴. فایل نقشهٔ داده `docs/data-map/entry-context.md` را با `- Detect: entry_?market_?context|entry_?context|room_?to_?wall|opposing_?wall` بساز و در `docs/data-map/README.md` لینک کن.

- **مراقب باش خراب نشود (دام‌ها):**
  - در نام‌گذاری هیچ متغیری از کلمات حساس نقشهٔ داده مثل `streak` استفاده نکن، و هر شناسه‌ای مثل `riskPrice` یا `slModes` که در `entryContextEngine.ts` به کار می‌رود را با اجرای `node scripts/dataMapCheck.mjs` چک کن و در فایل‌های مربوطهٔ `docs/data-map/*.md` ثبت کن.
  - کندلی که در خود لحظهٔ `entryTimeMs` تازه باز شده (`timestamp === entryTimeMs`) هنوز بسته نشده است (`timestamp + 60_000 > entryTimeMs`) — هرگز `high/low/close` آن کندل یا کندل‌های آینده را نخوان!

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/entryContextEngine.test.ts`.
  - سناریوی ۱ (مانع نزدیک در برابر مسیر باز): معاملهٔ `BUY` در قیمت `2000` با ریسک `10$` (`SL = 1990`)؛ وقتی یک باکس فروش زندهٔ `H1` در `[2006, 2012]` قرار دارد ← `opposingWallTf === 'H1'`، `roomR === 0.6` و `roomBucket === 'blocked_lt_1r'`. اگر همان باکس در `entryTimeMs - 60_000` شکسته شده باشد (`isBroken: true, brokenTimeMs < entryTimeMs`) ← نادیده گرفته می‌شود و `roomBucket === 'open_3r_plus'`!
  - سناریوی ۲ (تست ضد نگاه به آینده — Causality): یک باکس مخالف `H1` که ۵ دقیقه **بعد از** `entryTimeMs` تأیید می‌شود (`confirmationTimeMs = entryTimeMs + 300_000`) و یک اسپایک شدید کندل ۱ دقیقه که ۱ دقیقه بعد از `entryTimeMs` رخ می‌دهد اضافه کن ← خروجی `computeEntryMarketContext` با و بدون دیتای آینده باید **بایت‌به‌بایت یکسان** باشد!
  - سناریوی ۳ (تشخیص خاستگاه `launchedFromHtf` و روند `H1`): ۱۲ ساعت ریزش پیوسته تا برخورد به باکس خرید `H1`، سپس چرخش رو به بالا و ورود روی گرهٔ خرید `M5` ← `launchedFromHtfTf === 'H1'`.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/entryContextEngine.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## C-03 — اتصال هم‌تراز `entryContext` به موتور بک‌تست (`tradePass.ts`)، چارت زنده (`tradeSimulator.ts`)، لودر دیتابیس (`dataSource.ts`) و خروجی اکسل (`CSV`)

- **هدف و علت ریشه‌ای:**
  موتور `C-02` باید هم در بک‌تست عمیق، هم روی چارت زنده/ریپلای، هم هنگام بارگذاری بک‌تست‌های ذخیره‌شده از SQLite و هم در فایل خروجی `CSV` اکسل وصل شود تا هیچ داده‌ای در مسیر ذخیره‌سازی یا خروجی اکسل گم نشود.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/backtest/tradePass.ts` — خطوط ۲۴۵ تا ۲۷۸ (`simulateTimelineTrades` و `buildCausalPassportForTrade`).
  - `frontend/src/flagpro/backtest/chunkedRunner.ts` — خط ۴۱ (`BACKTEST_ENGINE_VERSION`: ارتقا از `1` به `2` چون ساختار خروجی معاملات بک‌تست غنی‌تر شده است).
  - `frontend/src/flagpro/engine/tradeSimulator.ts` — حدود خطوط ۳۶۳ تا ۴۱۸ (`simulateFlagProTrades`) و خطوط ۴۲۱ تا ۵۰۳ (`buildFlagProTradesCsv`).
  - `frontend/src/flagpro/dashboard/dataSource.ts` — خطوط ۳۵ تا ۱۰۰ (`normalizeStoredTrade` — **بسیار مهم:** کپی کردن `entryContext: raw.entryContext`!).
  - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` — خطوط ۴۵۸ تا ۵۷۵ (`JournalCsvRow`, `buildJournalCsvRows`, `buildDashboardJournalCsv`).

- **تغییر دقیق موردنیاز:**
  ۱. در `tradePass.ts`:
  - تابع `buildCausalPassportForTrade` هم‌اکنون در خطوط ۳۱۰ تا ۳۲۶ دقیقاً آرایهٔ باکس‌های علیّتی تا لحظهٔ ورود (`causalPool`) را می‌سازد! خروجی آن را به `{ passport, causalPool }` تغییر بده (یا استخراج `causalPool` را در کمک‌تابع مشترک بگذار) تا دوباره روی `timelineIndex` حلقه نزنی!
  - بلافاصله پس از آن، `entryContext = computeEntryMarketContext({ targetBox: interval.box, isBuy: interval.isBuy, entryTimeMs: sim.entryTimeMs, entryPrice: sim.entryPrice, defaultRiskPrice: sim.risk, pipSize, aliveBoxesAtEntry: causalPool, m1Candles: m1, htfAlignment: spec.htfAlignment, settings: spec.settings })` را حساب کن و روی `trade.entryContext` بگذار.
  ۲. در `chunkedRunner.ts`: ثابت `BACKTEST_ENGINE_VERSION` را از `1` به `2` تغییر بده (و اگر تستی مثل `backtestResumeCheck.test.ts` مقدار ثابت یا رفتار نسخه را چک می‌کند، مطمئن شو سبز است).
  ۳. در `tradeSimulator.ts`:
  - در `simulateFlagProTrades` (بعد از خط ۳۷۴، روی هر `tradeItem` معتبر): آرایهٔ کل باکس‌های موجود (`allBoxesPool = [...boxes, ...promotedBoxes]`) را به `computeEntryMarketContext` بده (با `m1Candles: m1List ?? []` و `fallbackCandles: refCandles`) و `tradeItem.entryContext = ...` را ست کن تا چارت زنده، ریپلای و بک‌تست ۱۰۰٪ هم‌تراز باشند!
  ۴. در `dataSource.ts` داخل `normalizeStoredTrade` (حدود خط ۹۰ کنار `passport: raw.passport`): حتماً `entryContext: raw.entryContext,` را اضافه کن تا هنگام خواندن بک‌تست از دیتابیس حذف نشود!
  ۵. در هر دو خروجی اکسل (`buildDashboardJournalCsv` در `FlagProDashboardApp.tsx` و `buildFlagProTradesCsv` در `tradeSimulator.ts`) ستون‌های زیر را اضافه کن:
  - `H1_Trend`, `M15_Trend`, `TrendAlignment`, `ApproachSpeed`, `LaunchedFromHTF`, `LaunchedFromRole`, `OpposingWallTF`, `OpposingWallRole`, `RoomPips`, `RoomR`, `RoomBucket`, `EntryContextFa`
  *(توجه در `buildJournalCsvRows`: برای `RoomR` و `RoomBucket` از `resolveRoomRForSlMode(t, row.appliedSlMode ?? 'atr_buffer')` استفاده کن تا عدد `RoomR` داخل اکسل دقیقاً با استاپِ فعال همان ردیف سبد هم‌خوان باشد!).*

- **مراقب باش خراب نشود (دام‌ها):**
  - تست‌های پاریتی `backtestChartParity.test.ts` و `backtestCausality.test.ts` را حتماً اجرا کن تا مطمئن شوی افزودن `entryContext` هیچ نگاه به آینده یا اختلافی بین چارت و بک‌تست نساخته است.
  - بک‌تست‌های قدیمی ذخیره‌شده در دیتابیس که `entryContext === undefined` دارند نباید در داشبورد یا هنگام خروجی CSV کرش کنند (مقادیر خالی `''` در CSV چاپ شوند).
  - تمام فایل‌های مصرف‌کنندهٔ `entryContext` را در `docs/data-map/entry-context.md` ثبت کن.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/entryContextIntegration.test.ts`:
    ۱. اجرای یک بک‌تست کوتاه با `runBacktestSync`: بررسی کن معاملات خروجی دارای `entryContext` پرشده هستند.
    ۲. عبور دادن همان معامله از `runToSnapshot` (`dataSource.ts`): بررسی کن `snapshot.allEvaluatedTrades[0].entryContext` حفظ شده و `undefined` نشده است!
    ۳. فراخوانی `buildDashboardJournalCsv`: بررسی کن هدر و ردیف خروجی شامل `OpposingWallTF`, `RoomR`, `LaunchedFromHTF`, `H1_Trend` هستند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/entryContextIntegration.test.ts src/flagpro/__tests__/backtestCausality.test.ts src/flagpro/__tests__/backtestChartParity.test.ts src/flagpro/__tests__/backtestResumeCheck.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## C-04 — افزودن فیلترهای «زمینهٔ ورود و فضای باز تا مانع» به قفل نواحی/سبد (`zoneLock.ts`) و جدول احتمال واکنش (`reactionTable.ts`)

- **هدف و علت ریشه‌ای:**
  صرفاً دیدن زمینهٔ ورود کافی نیست؛ وقتی کشف کردیم مثلاً «معامله روی دهانهٔ `H1` فقط زمانی سودده است که هم‌جهت موج زنده باشد و حداقل `2R` تا باکس مخالف روبرو فضا داشته باشد»، باید بتوانیم این شرط را مستقیم داخل **قانون سبد (`ZoneFilterRule`)** ذخیره کنیم تا هم شبیه‌ساز داشبورد و هم خود اندیکاتور `FlagPro` روی چارت زنده، معاملاتِ جلوی دیوار یا خلاف روند را خودکار رد کنند!

- **محل دقیق در کد:**
  - `frontend/src/flagpro/types.ts` — افزودن فیلدهای اختیاری شرط زمینه به `ZoneFilterFields` (حدود خط ۶۲۰).
  - `frontend/src/flagpro/engine/zoneLock.ts` — `singleRuleMatchesTrade` (خطوط ۴۵ تا ۶۲)، `normalizeZoneLock` و `buildZoneLockFromSelection`.
  - `frontend/src/flagpro/ui/zoneLockSummary.ts` — نمایش خلاصهٔ فارسی شرط زمینه روی کارت قانون سبد.
  - `frontend/src/flagpro/dashboard/reactionTable.ts` — آرایهٔ `FEATURES` (خطوط ۸۰ تا ۱۱۳).

- **تغییر دقیق موردنیاز:**
  ۱. به `ZoneFilterFields` در `types.ts` این فیلدهای اختیاری را اضافه کن (وقتی `undefined` هستند هیچ فیلتری اعمال نمی‌شود و ۱۰۰٪ با قوانین قبلی سازگار می‌ماند):
  ```ts
  /** حداقل فضای باز تا اولین باکس مخالف روبرو بر حسب R (مثلاً 2 یعنی اگر دیوار مخالف زیر 2R بود وارد نشو) */
  minRoomToWallR?: number;
  /** الزام هم‌جهت بودن با موج زندهٔ H1/M15 ('aligned') یا حذف خلاف جهت ('no_counter') */
  trendFilter?: 'any' | 'aligned_only' | 'no_counter';
  /** الزام پرتاب شدن موج از یک باکس هم‌جهت تایم بالاتر (M15/H1/H4/D1) */
  requireLaunchedFromHtf?: boolean;
  /** ممنوعیت ورود وقتی قیمت با کندل اسپایک شدید روی گره کوبیده شده ('sharp_spike') */
  forbidSharpSpike?: boolean;
  ```
  ۲. در `zoneLock.ts`:
  - تایپ `FlatZoneFilter` را گسترش بده تا این ۴ فیلد اختیاری را شامل شود.
  - در `singleRuleMatchesTrade(setup, filter, effectiveSlMode?)`:
    اگر هرکدام از این ۴ شرط روی `filter` ست شده بود و `setup.entryContext` وجود داشت:
    - اگر `filter.minRoomToWallR && filter.minRoomToWallR > 0`: مقدار `roomR` را با `resolveRoomRForSlMode(setup, effectiveSlMode ?? filter.slMode ?? 'atr_buffer').roomR` بگیر؛ اگر `roomR !== null && roomR < filter.minRoomToWallR` بود ← `return false`. *(اگر بک‌تست قدیمی بود و `setup.entryContext === undefined` داشت، فقط وقتی فیلتر زمینه فعال است رد شود یا با مستندسازی شفاف مدیریت شود: اگر `setup.entryContext` نبود، شرط زمینه را رد کن تا کاربر بداند بک‌تست جدید لازم است.)*
    - اگر `filter.trendFilter === 'aligned_only'` و `setup.entryContext?.trendAlignment !== 'aligned'` ← `return false`.
    - اگر `filter.trendFilter === 'no_counter'` و `setup.entryContext?.trendAlignment === 'counter'` ← `return false`.
    - اگر `filter.requireLaunchedFromHtf` و `!setup.entryContext?.launchedFromHtfTf` ← `return false`.
    - اگر `filter.forbidSharpSpike` و `setup.entryContext?.approachSpeed === 'sharp_spike'` ← `return false`.
  - **مهم:** به `singleRuleMatchesBox` دست نزن! چون باکس قبل از لحظهٔ ورود هنوز قیمت و زمان ورود ندارد و باید روی چارت رسم بماند تا لحظه‌ای که قیمت به آن برسد و `simulateFlagProTrades` شرط ورود را با `resolveTradeExecutionSpec` چک کند.
  - در `normalizeZoneLock` نیز این ۴ فیلد را حفظ و sanitize کن تا هنگام ذخیرهٔ سناریو یا ارسال به چارت پاک نشوند!
  ۳. در `reactionTable.ts` به آرایهٔ `FEATURES` این ۴ بُعد جدید را اضافه کن (وقتی `t.entryContext` موجود است؛ اگر نبود `'بدون داده زمینه — نیاز به بک‌تست جدید'`):
  - `فضای باز تا مانع مخالف روبرو` (`< 1R بسته`, `1R..2R تنگ`, `2R..3R خوب`, `≥ 3R مسیر باز`)
  - `روند موج زنده (H1/M15)` (`هم‌جهت موج`, `خلاف جهت موج`, `رنج / خنثی`)
  - `خاستگاه حرکت قبلی` (`برگشتی از H4/D1`, `برگشتی از H1`, `برگشتی از M15`, `بدون خاستگاه تایم بالا`)
  - `سرعت برخورد قیمت به گره` (`اصلاح آرام`, `معمولی`, `اسپایک تند`).

- **مراقب باش خراب نشود (دام‌ها):**
  - قوانین قبلی ذخیره‌شده در `localStorage` یا دیتابیس که این ۴ فیلد را ندارند باید دقیقاً مثل قبل کار کنند (`zoneLock.test.ts` و `zoneLockChart.test.ts` و `dashboardBasketSync.test.ts` سبز بمانند).
  - در `docs/data-map/zone-lock.md`, `docs/data-map/reaction-rate.md` و `docs/data-map/entry-context.md` ردیف‌های جدید را ثبت کن تا `dataMapCheck.mjs` صفر خطا بماند.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/zoneLockEntryContext.test.ts`:
    ۱. قانون سبد با `minRoomToWallR: 2` و `trendFilter: 'aligned_only'` معاملهٔ دارای `roomR = 0.8` یا `trendAlignment = 'counter'` را رد می‌کند و معاملهٔ دارای `roomR = 3.2` و `trendAlignment = 'aligned'` را قبول می‌کند.
    ۲. `normalizeZoneLock` فیلدهای `minRoomToWallR`, `trendFilter`, `requireLaunchedFromHtf`, `forbidSharpSpike` را هم در سطح ریشه و هم داخل `rules[]` سالم نگه می‌دارد.
    ۳. جدول `buildReactionTable` ابعاد جدید فضای مانع و موج زنده را دقیق دسته‌بندی می‌کند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/zoneLockEntryContext.test.ts src/flagpro/__tests__/zoneLock.test.ts src/flagpro/__tests__/zoneLockChart.test.ts src/flagpro/__tests__/reactionTable.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## C-05 — موتور «ستاپ‌یاب هوشمند به زبان تریدری (`setupDiscoveryEngine.ts`)» و اتصال به داشبورد

- **هدف و علت ریشه‌ای:**
  این تسک دقیقاً خروجیِ نهاییِ موردنظر مالک را می‌سازد: به‌جای اینکه فقط بگوید «فلان اسم گره سودده نیست»، ترکیب‌های **(گره / خانوادهٔ گره + جهت موج زندهٔ `H1/M15` + خاستگاه برگشت تایم بالا + حداقل فضای باز تا مانع روبرو + مدل استاپ/خروج)** را در کل سال بررسی می‌کند، ترکیب‌هایی که **در هر دو نیمهٔ سال مثبت‌اند و رکود طولانی ندارند** را پیدا می‌کند، و آن‌ها را به شکل **قانون ترید فارسیِ خوانا** به کاربر تحویل می‌دهد تا با یک کلیک وارد سبد و چارت کند!

- **محل دقیق در کد:**
  - ایجاد فایل جدید: `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts`.
  - اتصال نمایشی در زیرتب «🔬 حکم آماری و اسکنر جامع» در `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` (بخش «🧭 ستاپ‌های ترکیبی کشف‌شده از زمینهٔ بازار» با دکمهٔ افزودن یک‌کلیکی به سبد!).

- **تغییر دقیق موردنیاز:**
  ۱. در `setupDiscoveryEngine.ts` تابع خالص `discoverContextualSetups(params)` را بنویس:
  - ورودی: `{ pool: SimulatedTradeSetup[]; moneyCfg: DashboardMoneyConfig; minTimeMs: number; maxTimeMs: number; minHalfTrades?: number; maxStagnationDaysCap?: number }`
  - اگر هیچ معامله‌ای در `pool` فیلد `entryContext` نداشت (یعنی کاربر روی یک بک‌تست قدیمیِ قبل از `C-03` کلیک کرده)، فوراً وضعیت `'missing_entry_context'` برگردان تا در UI پیام شفاف نشان داده شود: *«این بک‌تست مربوط به نسخهٔ قبلی موتور است و اطلاعات مانع روبرو و روند لحظهٔ ورود را ندارد؛ یک بار بک‌تست جدید بگیرید تا ستاپ‌یاب زمینهٔ بازار فعال شود.»*
  - در غیر این صورت، روی تایم‌های مجاز (`M5, M15, H1` — و اختیاری `M1`)، ترکیب‌های زیر را با الگوریتم سریع آرایه‌ای اسکن کن:
    - گروه گره: هم کلید دقیق (`exact`) و هم خانوادهٔ نقش در تایم‌فریم (`tf_role_family` مثل `M5 · Mouth`, `M5 · S-DP`, `M15 · Origin`)
    - شرط روند (`trendFilter`): `'any'` | `'no_counter'` | `'aligned_only'`
    - شرط خاستگاه (`requireLaunchedFromHtf`): `false` | `true`
    - شرط فضای مانع روبرو (`minRoomToWallR`): `0` | `1.5` | `2.0` | `3.0`
    - شرط سرعت برخورد (`forbidSharpSpike`): `false` | `true`
    - مدل استاپ و مدل خروج برتر (از بین مدل‌های استاندارد، از جمله `fixed_2r`, `fixed_3r`, `be_at_1r_tp3`, `scale_out_be`).
  - **فیلتر سخت‌گیرانهٔ ضدتقلب (برای جلوگیری از Overfit):**
    هر کاندید فقط زمانی پذیرفته شود که:
    ۱) در نیمهٔ اول بازه حداقل `minHalfTrades` (مثلاً `12` معامله در بک‌تست ۱ ساله، مقیاس‌پذیر برای بازه‌های کوتاه) و در نیمهٔ دوم هم حداقل `minHalfTrades` معامله داشته باشد؛
    ۲) هم در نیمهٔ اول سودده باشد (`h1MeanR > 0 && h1Pf >= 1.1`) و هم در نیمهٔ دوم سودده باشد (`h2MeanR > 0 && h2Pf >= 1.1`)؛
    ۳) کران پایین بازهٔ اطمینان بوت‌استرپ هفتگی (`weeklyBlockBootstrapCi95` از `truthAuditEngine.ts` یا تابع مشترک) مثبت یا بالای `-0.02` باشد و از سقف رکود (`maxStagnationDaysCap`) رد نشده باشد؛
    ۴) اگر قانون ساده‌تر (با شروط کمتر) همان سود و پایداری یا بهتر را دارد، قانون ساده‌تر ترجیح داده شود (`Occam's Razor`)!
  - **تولید شرح فارسی تریدری (`recipeFa`):**
    برای هر ستاپ کشف‌شده، یک جملهٔ کاملاً روان و عملیاتی بساز؛ مثال واقعی:
    `وقتی روند زندهٔ H1/M15 هم‌جهت است + موج از باکس تایم بالاتر (H1/H4) برگشته + تا اولین مانع مخالف روبرو حداقل 2R فضای باز وجود دارد ⬅️ معامله روی «M5 · Mouth» با استاپ ATR+بافر و خروج Fixed 2R`
    به‌همراه مقایسهٔ مستقیم با حالت خامِ همان گره:
    `بدون این شروط: ۴۸۰ معامله، ضریب سود ۰.۸۶ (ضررده) ⬅️ با این شروط: ۱۱۲ معامله، ضریب سود ۱.۵۸، سود خالص +$840، مثبت در ۱۰ از ۱۲ ماه!`
  - خروجی هر ردیف یک آبجکت آمادهٔ `ZoneFilterRule` هم همراهش دارد (شامل `selectedZoneKeys`, `grouping`, `slMode`, `exitModel`, `minRoomToWallR`, `trendFilter`, `requireLaunchedFromHtf`, `forbidSharpSpike`) تا با زدن دکمهٔ **«➕ افزودن این ستاپ به سبد و چارت»** مستقیماً روی داشبورد و اندیکاتور اعمال شود!

- **مراقب باش خراب نشود (دام‌ها):**
  - مثل بقیهٔ بخش‌های تب اعتبارسنجی، اجرای ستاپ‌یاب فقط با کلیک روی دکمه انجام شود (بدون اجرای خودکار هنگام باز کردن تب).
  - تمام مبالغ دلاری از `formatWholeDollar` رد شوند و تمام فایل‌ها در `docs/data-map/*.md` ثبت شوند تا `node scripts/dataMapCheck.mjs` صفر خطا برگرداند.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/setupDiscoveryEngine.test.ts`:
    ۱. وقتی معاملات فاقد `entryContext` هستند، خروجی `status === 'missing_entry_context'` برمی‌گرداند.
    ۲. دیتاستی بساز که در آن گرهٔ `M5 ▼ Mouth(H1)` در کل ۲۰۰ معامله ضررده است (`PF < 0.9`)، چون ۱۲۰ معاملهٔ آن جلوی دیوار مخالف (`roomR = 0.4`) یا خلاف روند `H1` استاپ خورده‌اند، ولی ۸۰ معامله‌اش که `trendAlignment === 'aligned'` و `roomR >= 2.5` دارند در هر دو نیمهٔ سال سودده‌اند (`PF > 1.6`) ← `discoverContextualSetups` باید دقیقاً همین شرط ترکیبی (`aligned_only` + `minRoomToWallR >= 2`) را کشف کند، جملهٔ فارسی تولید کند و `rule` خروجی‌اش روی `tradeMatchesZoneFilter` فقط همان ۸۰ معاملهٔ سالم را عبور دهد!

- **دستورات راستی‌آزمایی نهایی (گیت پایانی کل بستهٔ `N-10`: `C-02` تا `C-05`):**
  1. `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/entryContextEngine.test.ts src/flagpro/__tests__/entryContextIntegration.test.ts src/flagpro/__tests__/zoneLockEntryContext.test.ts src/flagpro/__tests__/setupDiscoveryEngine.test.ts src/flagpro/__tests__/backtestCausality.test.ts src/flagpro/__tests__/backtestChartParity.test.ts src/flagpro/__tests__/dataMap.test.js`
  2. `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs && npm run build`
  3. ثبت کامل فیچرهای `N-10` / `W-02` (`C-02` تا `C-05`) در `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md` و انتقال `N-10` و `W-02` به بخش «انجام‌شده» در `Pro-Charts/docs/NEXT_TASKS.md`.
