# برنامه جامع رفع باگ‌های منطقی اندیکاتور FlagPro، بک‌تست و ارتقای داشبورد هوشمند

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ۱) رفع کامل باگ‌های منطقی و محاسباتی موتور اندیکاتور FlagPro، بک‌تست Walk-Forward و داشبورد (از جمله تضمین ثبت معامله `BUY` برای تمام گره‌های صعودی و `SELL` برای تمام گره‌های نزولی)، و ۲) افزودن جدول درصد برخورد `TP1%..TP4%` به ازای هر ناحیه، فیلتر سشن‌های بازار با ساعت ایران، و موتور قطعی استخراج **۲۰ استراتژی برتر** از میان ۴۳,۲۰۰ ترکیب ممکن.

**Architecture:** تغییرات به‌صورت ماژولار و مبتنی بر تست (TDD) در چهار بخش ایزوله انجام می‌شوند: ۱) هسته شبیه‌ساز تک‌گره و پوشش همه گره‌های چارت (`singleNodeSim.ts`, `pipeline.ts`, `tradeSimulator.ts`)، ۲) یکپارچه‌سازی حسابداری معاملات باز/بسته و حذف سقف مصنوعی ریسک (`analyticsEngine.ts`, `nodeTypeTable.ts`, `mouthDpTable.ts`)، ۳) آمار `TP1%..TP4%`، سشن‌های استاندارد بازار با ساعت ایران (`UTC+03:30`) و موتور جستجوی دو-مرحله‌ای پیش‌ایندکس‌شده ۴۳,۲۰۰ حالت (`backtestAnalyzer.ts`, `NodeTypeTableView.tsx`, `BacktestAnalyzerView.tsx`, `FlagProDashboardApp.tsx`)، و ۴) همگام‌سازی بازبینی روی چارت و پاک‌سازی بک‌اند (`inspectTrade.ts`, `flagProSyncBus.ts`, `flagpro_service.py`).

**Tech Stack:** TypeScript 5.6, React 18, Zustand, Vitest 4 (`Pro-Charts/frontend`), Python FastAPI, DuckDB, SQLite, Pytest (`Pro-Charts/backend`).

**Spec:**
- `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md`
- `Pro-Charts/docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md`
- `Pro-Charts/docs/superpowers/specs/2026-12-02-flagpro-smart-optimizer-tp-design.md`

## Global Constraints

- **قانون طلایی جهت معاملات:** روی **همه** گره‌های صعودی (`isBullish === true`) صرفاً معامله **`BUY`** (ورود روی `box.top`، حد ضرر زیر کف) و روی **همه** گره‌های نزولی (`isBullish === false`) صرفاً معامله **`SELL`** (ورود روی `box.bottom`، حد ضرر بالای سقف) ثبت شود؛ هیچ گره صعودی/نزولیِ رسم‌شده روی چارت (از جمله `Mouth`، `IP-Source`، `Reaction` و `Proximity`) نباید بدون ارزیابی معامله رها شود.
- **قطعی بودن و بدون نگاه به آینده (Deterministic & Zero Look-Ahead):** هیچ تصمیم ورود، استاپ‌لاس یا ابطال باکس نباید از کندل‌های آینده استفاده کند؛ و موتور «بررسی هوشمند» باید ۱۰۰٪ مستقل از تیک‌های قبلی UI باشد (هر بار کلیک روی یک بک‌تست ثابت دقیقاً همان ۲۰ استراتژی و همان اعداد را بدهد) و انتخاب نواحی کاندیدا را روی ۷۰٪ اول دوره انجام دهد.
- **بودجه سرعت بهینه‌ساز:** جستجوی کامل ۴۳,۲۰۰ ترکیب روی ۲,۵۰۰ معامله باید با پیش‌ایندکس عددی زیر `150ms` اجرا شود و صفحه مرورگر را قفل نکند.
- **حفظ سازگاری تست‌ها و تایپ‌ها:** در پایان هر تسک باید `npx vitest run` و `npx tsc --noEmit` در `Pro-Charts/frontend` بدون خطا پاس شوند.
- **زبان کد و رابط کاربری:** کد و کامنت‌ها به انگلیسی؛ متن‌های نمایشی UI به فارسی استاندارد و راست‌چین.

## Review Focus

1. **کندل اسپایک هم‌زمان ورود و استاپ (`Same-Bar Entry + SL`):** کندلی که لیمیت ورود را فعال می‌کند و در همان کندل از `slPrice` عبور می‌کند باید در همان کندل با `-1R` بسته شود، نه اینکه از کندل بعدی اسکن شود و تارگت بگیرد.
2. **معامله‌ای که بعد از لمس `TP1/TP2/TP3` برمی‌گردد و به `SL` می‌خورد:** در ترک بدون ریسک‌فری (`fixed`) مقدار `standardR` / `realizedR` باید `-1` ثبت شود، نه `+hitTP`.
3. **معامله‌ای که در `scale_out_be` یا `fixed_1r` کامل بسته شده ولی قیمت به `TP4`/`SL` نرسیده:** در جداول `NodeTypeTable`، `MouthDpTable` و `BacktestAnalyzer` باید «بسته‌شده» شمرده شود، نه «باز (`isOpen`)».
4. **ثبات ۱۰۰٪ خروجی بررسی هوشمند در کلیک‌های متوالی:** تغییر مدل خروج یا مدل استاپ در نوار بالای داشبورد نباید خروجی ۲۰ استراتژی برتر `extractTopStrategies` را تغییر دهد.
5. **ثابت ماندن درصدهای `TP1%..TP4%` هر ناحیه با تغییر مدل خروج:** تغییر مدل خروج از `scale_out_be` به `fixed_1r` نباید باعث صفر شدن `TP2%..TP4%` در جدول نواحی شود (`rawHitTP` قبل از تریلینگ مبناست).

---

### Task 1: اصلاح محاسبه `standardR`، زمان‌های `tpTimes` هر ۴ مدل استاپ، حذف `maeR` جعلی در `fixed_1r..3r` و Export تابع ارزیابی خروج

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/types.ts:350-383`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts:39-263`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts:322-505`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/pipeline.ts:553-560`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/tradeLedger.ts:187-206`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/dataSource.ts:116-128`
- Modify: `Pro-Charts/frontend/src/flagpro/ui/FlagProSidebarPanel.tsx:1124-1139`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/singleNodeSim.test.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts`

**Interfaces:**
- Produces in `SingleSlModeOutcome` (`types.ts`):
  - `tpTimes?: [number, number, number, number];`
  - `maeBeforeTp?: [number, number, number, number];`
  - `stoppedOut?: boolean;`
- Export from `analyticsEngine.ts` (مورداستفاده در تسک‌های ۶، ۸ و ۱۰):
  - `export function resolveEffectiveRForExitModel(setup: SimulatedTradeSetup, exitModel: ExitStrategyModel, slMode: StopLossMode): { effectiveR: number; hitTP: number; riskPips: number; outcomeLabel: string; maeR: number; effectiveIsClosed: boolean; effectiveExitTimeMs: number }`

- [ ] **Step 1: نوشتن تست‌های قرمز (Failing Tests) در `singleNodeSim.test.ts` و `dashboardAnalytics.test.ts`**
  - تست ۱: معامله `BUY` که `TP2` را لمس می‌کند ولی به `TP4` نمی‌رسد و سپس به `slPrice` می‌خورد -> باید `outcome.isClosed === true`، `outcome.stoppedOut === true` و `outcome.standardR === -1` باشد (نه `+2`).
  - تست ۲: معامله `BUY` که بدون افت به `TP1` می‌رسد و ۲ کندل بعد به زیر `slPrice` سقوط می‌کند -> در `computePortfolioSimulation` با `exitModel: 'fixed_1r'` باید `effectiveR === 1`، `tradeMaeR === 0`، `maxEquityDdMoney === 0` و زمان خروج برابر `tpTimes[0]` باشد (حتی وقتی `slModeOverride` متفاوت از `settings.slMode` باشد).

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/singleNodeSim.test.ts src/flagpro/__tests__/dashboardAnalytics.test.ts`

- [ ] **Step 3: پیاده‌سازی اصلاح**
  - در `simulateSlTrack`: هنگام ثبت `hitTP = t + 1`، مقدار فعلی `maxAdverseR` را در `maeBeforeTp[t]` ذخیره کنید؛ و بولین `stoppedOut` را برگردانید که فقط در `if (hitStop)` برابر `true` شود.
  - در `simulateSingleModeLifecycle`:
    - `standardR = fixed.stoppedOut ? -1 : fixed.hitTP === 4 ? 4 : 0;`
    - قرار دادن `tpTimes: fixed.tpTimes`, `maeBeforeTp: fixed.maeBeforeTp`, `stoppedOut: fixed.stoppedOut` روی `SingleSlModeOutcome`.
  - در `analyticsEngine.ts`: تابع `resolveEffectiveRForExitModel` را `export` کنید و برای `fixed_1r..fixed_4r` وقتی `hitTP >= targetLevel` است، زمان خروج را از `modeRes?.tpTimes?.[targetLevel - 1] || tpTimes[targetLevel - 1]` و `maeR` را از `modeRes?.maeBeforeTp?.[targetLevel - 1] ?? 0` بخوانید.
  - در `pipeline.ts`، `tradeLedger.ts`، `dataSource.ts` و `FlagProSidebarPanel.tsx`: برد/باخت خلاصه را با `scaleOutAvgR > 0` هم‌تراز کنید تا معامله استاپ‌خورده هرگز برد شمرده نشود.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(flagpro): fix standardR on post-TP stop-out and per-TP MAE/exit times`

---

### Task 2: اصلاح منطق خروج واقعی از باکس (`didDepart`)، چک استاپ در همان کندل ورود، و ابطال کازال باکس

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts:382-506`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/singleNodeSim.test.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestTrades.test.ts`

- [ ] **Step 1: نوشتن تست‌های قرمز در `singleNodeSim.test.ts` و `backtestTrades.test.ts`**
  - تست ۱ (`didDepart`): کندل ۱ دقیقه که فقط `0.02` بالای `box.top` بسته شده ولی `high < minDeparturePrice` است نباید `departedBar` را فعال کند؛ فقط وقتی `high >= minDeparturePrice` (در `BUY`) یا `low <= minDeparturePrice` (در `SELL`) رخ داد خروج تایید شود.
  - تست ۲ (`Same-Bar Entry + SL`): پس از خروج از باکس، یک کندل شارپ هم `entryPrice` را لمس می‌کند و هم از `activeSlPrice` رد می‌شود و کندل‌های بعدی به `TP4` می‌روند -> معامله باید در همان کندل ورود با `hitTP === 0`، `isClosed === true`، `exitTimeMs === entryTimeMs` و `scaleOutAvgR === -1` بسته شود.
  - تست ۳ (`Causal Mitigation Before Entry`): اگر قبل از پر شدن لیمیت ورود (مثلاً روی باکس کوچک با اسپرد بیشتر از ارتفاع باکس: `low < box.bottom` در حالی که `low + barSpread > box.top`)، لبه مخالف باکس شکسته شود، حلقه ورود متوقف شود حتی اگر `box.mitigationTimeMs === 0` باشد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/singleNodeSim.test.ts src/flagpro/__tests__/backtestTrades.test.ts`

- [ ] **Step 3: پیاده‌سازی در `singleNodeSim.ts`**
  - در فاز `departedBar < 0`: چک استاپ را برای `k >= scanStartIdx` (وقتی `k > bEndIdx`) فعال کنید؛ اگر لبه مخالف باکس (`isBuy ? c.low < box.bottom : c.high > box.top`) بعد از `confirmTimeMs` شکسته شد `break` کنید؛ و میانبر `c.close > entryPrice` / `c.close < entryPrice` را از `didDepart` بردارید تا حتماً به `minDeparturePrice` برسد.
  - در فاز `departedBar >= 0`: اگر `!touchedEntry` ولی لبه مخالف باکس شکسته شد `break` کنید. وقتی `touchedEntry` رخ داد، در حلقه ۴ مدل استاپ اگر همان کندل ورود (`entrySeries[entryBarIdx]`) سطح `mSl` را هم شکسته بود (`isBuy ? entryBar.low <= mSl : entryBar.high + entryBarSpread >= mSl`)، خروجی آن مدل استاپ را در همان `entryTimeMs` با استاپ کامل (`-1R`, `maeR: 1`, `stoppedOut: true`, `isClosed: true`) ثبت کنید.

- [ ] **Step 4: اجرای کل تست‌ها و بازبینی فیکسچرهای طلایی در صورت تغییر**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(flagpro): enforce real box departure, causal mitigation stop, and same-bar SL check`

---

### Task 3: تضمین ثبت معامله `BUY` برای تمام گره‌های صعودی و `SELL` برای تمام گره‌های نزولی (شامل `Mouth` و گره‌های ترفیع‌یافته روی چارت)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/engine/pipeline.ts:414-530`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/tradeSimulator.ts:87-214`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/reactionEngine.ts:449-596`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/directionConsistency.test.ts`

**Interfaces:**
- Modify `simulateFlagProTrades` params in `tradeSimulator.ts`:
  - افزودن `promotedBoxes?: FlagBoxItem[]` (گره‌های ترفیع‌یافته شامل `Mouth`، `IP-Source`، `Reaction` و `Proximity` که حتی در صورت خاموش بودن `tfCfg.showBoxes` باید با رعایت دقیق قانون `isBullish => BUY` و `!isBullish => SELL` شبیه‌سازی شوند).

- [ ] **Step 1: نوشتن تست‌های قرمز در `directionConsistency.test.ts`**
  - تست ۱: وقتی `4h` دارای `useAsIndepPivot = true, showMouth = true` و `1m` دارای `showBoxes = false` است، گره صعودی `M1 Mouth(H4) BU` که در `visibleBoxes` چارت زنده قرار می‌گیرد باید معامله **`BUY`** و گره نزولی `M1 Mouth(H4) BE` باید معامله **`SELL`** در `snapshot.trades` و `snapshot.allEvaluatedTrades` داشته باشد.
  - تست ۲ (Invariant سراسری): روی خروجی کامل `runFlagProPipeline` و `runBacktestSync` با تمام نقش‌ها، به ازای هر معامله: `trade.isBuy === box.isBullish`، `trade.identity?.isBullish === trade.isBuy`، در `BUY` همیشه `entryPrice === box.top && slPrice < box.bottom` و در `SELL` همیشه `entryPrice === box.bottom && slPrice > box.top`.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/directionConsistency.test.ts`

- [ ] **Step 3: پیاده‌سازی در `pipeline.ts`، `tradeSimulator.ts` و `reactionEngine.ts`**
  - در `reactionEngine.ts`: روی باکس‌های `FTR` فیلد `identity` و `nodeTypeKey: "${tfTag} FTR ${isBull ? 'BU' : 'BE'}"` را هم‌جهت با `isBullish` مقداردهی کنید.
  - در `pipeline.ts` و `tradeSimulator.ts`: لیست یکتای گره‌های ترفیع‌یافته (`allPromotedBoxes` و کاندیداهای رادار مجاورت) را به `promotedBoxes` در `simulateFlagProTrades` بدهید تا شرط `!tfCfg.showBoxes` مانع شبیه‌سازی آن‌ها نشود، و گره‌های `Mouth` بدون فیلتر شدن توسط `passesRoleFilter` وارد `activeTrades` شوند.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(flagpro): simulate BUY/SELL trades for all promoted and mouth nodes matching box polarity`

---

### Task 4: یکپارچه‌سازی وضعیت «باز / بسته بودن معامله» بین `computePortfolioSimulation` و تمام جداول داشبورد

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts:216-228, 506-759`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/nodeTypeTable.ts:146-166, 211-258`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/mouthDpTable.ts:156-188`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts:142-155, 244-276, 326-345`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardNodeTypes.test.ts`

**Interfaces:**
- افزودن روی `EvaluatedMoneyTrade` (`analyticsEngine.ts`):
  - `isClosed?: boolean;` (مقداردهی با `resolved.effectiveIsClosed` در `computePortfolioSimulation`)
  - `exitTimeMs?: number;` (مقداردهی با `resolved.effectiveExitTimeMs`)
- تابع کمکی مشترک `export function isTradeStillOpen(t: EvaluatedMoneyTrade): boolean` در `nodeTypeTable.ts`:
  - اگر `typeof t.isClosed === 'boolean'` بود برگرداند `!t.isClosed`؛ در غیر این صورت برگرداند `(t.setup as { isOpen?: boolean }).isOpen === true || t.setup.isClosed === false`.

- [ ] **Step 1: نوشتن تست‌های قرمز در `dashboardAnalytics.test.ts` و `dashboardNodeTypes.test.ts`**
  - تست ۱: معامله‌ای با `isOpen: true` (چون `TP4` نخورده) ولی `scaleOutClosed: true, scaleOutHitTP: 1, scaleOutAvgR: 0.25` تحت `exitModel: 'scale_out_be'` -> در `computePortfolioSimulation`، `buildNodeTypeTable` و `analyzeBacktestRun` باید **بسته‌شده** شمرده شود.
  - تست ۲: معامله واقعاً باز در چارت زنده (`isClosed: false` بدون فیلد `isOpen`) -> باید `isTradeStillOpen(t) === true` باشد، در ستون `open` قرار گیرد، و در `computePortfolioSimulation` از `balance` بسته‌شده و `grossLoss` کمیسیون کم نکند.
  - تست ۳: در `openExitHeap` زمان خروج `resolved.effectiveExitTimeMs` ملاک شمارش معاملات هم‌زمان باشد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts src/flagpro/__tests__/dashboardNodeTypes.test.ts`

- [ ] **Step 3: پیاده‌سازی در فایل‌های داشبورد**
  - ست کردن `isClosed` و `exitTimeMs` روی `EvaluatedMoneyTrade`، عدم اعمال `netMoney` معاملات باز روی `balance`/`grossLoss`، و استفاده از `isTradeStillOpen(t)` در `nodeTypeTable.ts`، `mouthDpTable.ts` و `backtestAnalyzer.ts`.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(dashboard): unify closed/open trade state across portfolio simulation and analyzer tables`

---

### Task 5: حذف سقف مخفی ۶۰ پیپ روی ریسک دلاری و افزودن ارزش پیپ هوشمند نماد (`pipValuePerStdLot`)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/analyticsEngine.ts:207-215, 608-614`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:200-204, 326-336, 940-1002`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts`

**Interfaces:**
- Export در `analyticsEngine.ts`: `export function defaultPipValuePerStdLot(symbol: string): number` (`10` برای `*USD` و `XAUUSD`، `6.7` برای `*JPY`، `1` برای `BTC*`/`ETH*`/`US30`/`NAS*`/`SPX*`).

- [ ] **Step 1: نوشتن تست قرمز در `dashboardAnalytics.test.ts`**
  - تست: معامله استاپ‌خورده با `riskPips: 120`، `lotSize: 0.04`، `pipValuePerStdLot: 10`، `commissionPerLot: 0` -> باید `riskMoney === 48` و `netMoney === -48` باشد (نه `-24`).

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts`

- [ ] **Step 3: پیاده‌سازی در `analyticsEngine.ts` و `FlagProDashboardApp.tsx`**
  - حذف سقف هاردکد `Math.min(60, ...)` از `safeRiskPips` و افزودن فیلد عددی «ارزش پیپ هر لات ($):» در نوار تنظیمات سرمایه بالای داشبورد با مقدار اولیه خودکار از `defaultPipValuePerStdLot`.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(dashboard): remove silent 60-pip risk cap and support symbol-aware pip value`

---

### Task 6: افزودن ستون‌های درصد برخورد واقعی `TP1% / TP2% / TP3% / TP4%` و «بهترین مدل خروج» به ازای هر ناحیه

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/nodeTypeTable.ts:14-51, 196-294`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/NodeTypeTableView.tsx:21-33, 290-455`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:827-970`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardNodeTypes.test.ts`

**مشخصات دقیق (از سند طراحی بخش ۴.۱):**
- برای هر معامله بسته‌شده در `buildNodeTypeTable(trades, opts)` (با پارامتر اختیاری جدید `slMode?: StopLossMode`، پیش‌فرض `'atr_buffer'`):
  - تارگت ساختاری لمس‌شده قبل از استاپ اصلی: `rawHitTP = setup.slModes?.[slMode]?.hitTP ?? setup.hitTP ?? 0`.
  - درصدهای `tp1Pct`، `tp2Pct`، `tp3Pct` و `tp4Pct` برابر `Number(((tpHits / acc.total) * 100).toFixed(1))` وقتی `acc.total > 0` است (در غیر این صورت `null`).
  - برای ردیف‌های با `acc.total >= 2`، مجموع `effectiveR` هر ۱۰ مدل `EXIT_STRATEGY_MODELS` با `resolveEffectiveRForExitModel(setup, em.model, slMode)` محاسبه و مدل با بیشترین مجموع `R` در `bestExitModel` و برچسب کوتاه آن در `bestExitShortLabel` ذخیره شود.

**Interfaces:**
- افزودن به `NodeTypeRow` (`nodeTypeTable.ts`):
  - `tp1Pct: number | null; tp2Pct: number | null; tp3Pct: number | null; tp4Pct: number | null;`
  - `bestExitModel: ExitStrategyModel | null; bestExitShortLabel: string;`

- [ ] **Step 1: نوشتن تست قرمز در `dashboardNodeTypes.test.ts`**
  - تست ۱: برای ۴ معامله بسته‌شده از یک ناحیه که `slModes.atr_buffer.hitTP` آن‌ها به ترتیب `4, 2, 1, 0` است -> حتی اگر `trades` با `exitModel = 'fixed_1r'` ارزیابی شده باشند، باید `tp1Pct === 75`, `tp2Pct === 50`, `tp3Pct === 25`, `tp4Pct === 25` باشد!
  - تست ۲: ناحیه‌ای که تمام معاملاتش فقط به `TP1` رسیده‌اند و به `TP2` نرسیده‌اند (`hitTP = 1` سپس استاپ خورده‌اند) -> باید `bestExitModel === 'fixed_1r'` را پیشنهاد دهد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardNodeTypes.test.ts`

- [ ] **Step 3: پیاده‌سازی در `nodeTypeTable.ts`، `NodeTypeTableView.tsx` و `BacktestAnalyzerView.tsx`**
  - محاسبه `tp1Pct..tp4Pct` و `bestExitModel` در `buildNodeTypeTable`.
  - نمایش ستون قابل مرتب‌سازی `TP1% / TP2% / TP3% / TP4%` و نشان `بهترین خروج` در `NodeTypeTableView.tsx` و همچنین زیر هر کارت ناحیه در بخش‌های «نواحی پیشنهادی» و «ستاپ‌های کمیاب» در `BacktestAnalyzerView.tsx`.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `feat(dashboard): add per-zone TP1..TP4 hit percentages and best exit model badge`

---

### Task 7: افزودن ۶ سشن استاندارد بازار (`MARKET_SESSION_PRESETS`) و نمایش ساعت رسمی ایران (`UTC+03:30`) در تحلیلگر

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:660-716`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardNodeTypes.test.ts`

**Interfaces:**
- Export در `backtestAnalyzer.ts`:
  - `export type MarketSessionId = 'all_24h' | 'no_rollover' | 'london_ny' | 'london_overlap' | 'overlap_ny' | 'peak_overlap';`
  - `export interface MarketSessionPreset { id: MarketSessionId; titleFa: string; iranRangeFa: string; hoursUtc: number[]; }`
  - `export const MARKET_SESSION_PRESETS: MarketSessionPreset[];` (دقیقاً مطابق جدول بخش ۴.۲ سند طراحی `2026-12-02-flagpro-smart-optimizer-tp-design.md`)
  - `export function utcHourToIranLabel(hourUtc: number): string;` (`0 -> "03:30"`, `7 -> "10:30"`, `20 -> "23:30"`, `21 -> "00:30"`)

- [ ] **Step 1: نوشتن تست قرمز**
  - تست تبدیل ساعت `utcHourToIranLabel(0) === '03:30'`، `utcHourToIranLabel(7) === '10:30'`، `utcHourToIranLabel(21) === '00:30'` و صحت ساعت‌های هر ۶ سشن در `MARKET_SESSION_PRESETS`.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardNodeTypes.test.ts`

- [ ] **Step 3: پیاده‌سازی در `backtestAnalyzer.ts` و `BacktestAnalyzerView.tsx`**
  - قرار دادن دکمه‌های انتخاب سریع ۶ سشن استاندارد بالای نوار ساعت‌های ورود در `BacktestAnalyzerView.tsx` (با نمایش بازه ایران روی tooltip یا متن دکمه).
  - نمایش ساعت ایران (`10:30 IR`) زیر ساعت `07:00` روی تک‌تک ۲۴ دکمه ساعتی نوار دستی.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `feat(analyzer): add 6 market session presets and Iran time labels on hourly filter`

---

### Task 8: موتور جستجوی شبکه‌ای کامل و قطعی ۴۳,۲۰۰ حالت (`extractTopStrategies`) و جدول تعاملی ۲۰ استراتژی برتر

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts:395-658`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:44-90, 167-356, 452-557`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:200-205, 326-337, 424-453, 987-1002, 1129-1151`
- Create Test: `Pro-Charts/frontend/src/flagpro/__tests__/smartOptimizer.test.ts`

**مشخصات الگوریتم سریع (`< 100ms` — بخش ۴.۳ سند طراحی):**
1. ورودی مستقیم `rawSetups: SimulatedTradeSetup[]` است (مستقل از `evaluatedTrades` تا تغییر مدل خروج یا استاپ در UI هرگز خروجی بهینه‌ساز را عوض نکند!).
2. پیش‌ایندکس یک‌باره (`O(N)`): مرتب‌سازی `pool` بر اساس `entryTimeMs`، ساخت بیت‌مسک تایم‌فریم (`1, 2, 4, 8`)، بیت‌مسک ۶ سشن (`sessionMask`)، شناسه عددی ناحیه `zoneId` و فلگ `isTrain = entryTimeMs < splitAtMs`.
3. به ازای هر ۴۰ زوج `(slMode, exitModel)`:
   - یک‌بار محاسبه آرایه‌های `Float64Array` برای `netMoney`، `effectiveR` و `closed` روی `N` معامله.
   - محاسبه آمار هر ناحیه **فقط روی بخش ۷۰٪ اول (`isTrain`)** (در صورت وجود حداقل ۱۵ معامله آموزش) با همان `(slMode, exitModel)` و ساخت ۴ بیت‌ست سطح کیفیت ناحیه (`PF >= 1.0`, `1.25`, `1.50`, `1.80`).
   - پیمایش سریع عددی تمام ترکیب‌های `۱۵ زیرمجموعه تایم‌فریم × ۶ سشن × ۳ جهت × ۴ سطح ناحیه` بدون تخصیص حافظه آبجکت؛ نگه‌داری برترین ۱۵۰ کاندیدای یکتا (در سود، PF، WR، کمترین ضرر و امتیاز اولیه).
4. اجرای `computePortfolioSimulation` دقیق فقط روی آن ~۱۵۰ کاندیدای برتر برای استخراج `maxEquityDdPct` و `maxDdPct` دقیق، اعمال فیلتر اختیاری سقف افت شناور (`maxEquityDdCapPct`)، محاسبه `compositeScore` (`0..100` طبق فرمول بخش ۴.۳ سند طراحی)، حذف استراتژی‌های با مجموعه معاملات تکراری، و برگرداندن **۲۰ استراتژی برتر**!
5. افزودن استیت `slMode` در `FlagProDashboardApp.tsx` (در کنار `exitModel`) تا با کلیک روی هر ردیف از ۲۰ استراتژی برتر، **هم مدل استاپ (`slMode`)، هم مدل خروج (`exitModel`)، هم تایم‌فریم‌ها، هم سشن و هم نواحی منتخب** یکجا روی کل داشبورد و نمودار اکوئیتی اعمال شوند!

**Interfaces:**
- در `backtestAnalyzer.ts`:
  - `export type StrategyRankSortBy = 'composite' | 'net_profit' | 'return_to_dd' | 'win_rate' | 'min_eq_dd' | 'profit_factor';`
  - توسعه `OptimizerProfile` با فیلدهای: `rank: number; compositeScore: number; returnToDdRatio: number; slMode: StopLossMode; slModeTitleFa: string; sessionId: MarketSessionId; sessionTitleFa: string;`
  - `export function extractTopStrategies(params: { rawSetups: SimulatedTradeSetup[]; moneyCfg: DashboardMoneyConfig; excludeH4AndAbove: boolean; minSample: number; maxEquityDdCapPct?: number; topN?: number; }): OptimizerProfile[];`

- [ ] **Step 1: نوشتن تست‌های قرمز در `smartOptimizer.test.ts`**
  - تست ۱ (**قطعی بودن ۱۰۰٪ — رفع باگ اصلی کاربر**): فراخوانی `extractTopStrategies` روی یک دیتاست ثابت با `moneyCfg.exitModel = 'scale_out_be'` و سپس با `moneyCfg.exitModel = 'fixed_4r'` و `slModeOverride = 'pure_atr'` باید **دقیقاً آرایه ۲۰ استراتژی یکسان (Deep-Equal)** برگرداند!
  - تست ۲ (**جستجوی واقعی مدل خروج و استاپ**): ساخت دیتاستی که فقط با `slMode = 'fixed_pips'` و `exitModel = 'fixed_1r'` در سشن `london_ny` به سود بالا می‌رسد -> رتبه ۱ خروجی باید دقیقاً همان ترکیب را کشف کند.
  - تست ۳ (**رعایت سقف افت شناور `maxEquityDdCapPct` و بودجه سرعت**): روی ۲,۰۰۰ معامله مصنوعی، زمان اجرا زیر `250ms` باشد و وقتی `maxEquityDdCapPct: 15` داده می‌شود هیچ ردیفی `maxEquityDdPct > 15` نداشته باشد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/smartOptimizer.test.ts`

- [ ] **Step 3: پیاده‌سازی موتور `extractTopStrategies` و جدول ۲۰ استراتژی برتر در UI**
  - پیاده‌سازی موتور دو-مرحله‌ای در `backtestAnalyzer.ts`.
  - در `FlagProDashboardApp.tsx`: افزودن استیت انتخابگر مدل استاپ‌لاس در نوار سرمایه بالا (`slModeState`) و پاس دادن `rawSetups` و `onChangeSlMode` به `BacktestAnalyzerView`.
  - در `BacktestAnalyzerView.tsx`: جایگزینی ۴ کارت محدود قبلی با **جدول تعاملی ۲۰ استراتژی برتر** شامل دکمه‌های مرتب‌سازی یک‌کلیکی (`🏆 امتیاز جامع`، `💰 بیشترین سود`، `📈 سود به افت`، `🎯 وین‌ریت`، `🛡️ کمترین افت شناور`، `⚖️ PF`) + انتخابگر «حداکثر افت شناور مجاز (%)» (`بدون سقف` / `۳۰٪` / `۲۰٪` / `۱۵٪` / `۱۰٪`) و دکمه «اعمال» روی هر ردیف.

- [ ] **Step 4: اجرای کل تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `feat(analyzer): implement deterministic full-grid top-20 strategy extractor with session and SL/exit search`

---

### Task 9: اصلاح وضعیت `autoSmartPaused`، رفرش خودکار هنگام تعویض بک‌تست، و اصلاح کلیدهای جدول سلاطین

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:425-453, 514-565, 1577-1583`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:332-341`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/tradeFilters.ts:68-85`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/singleNodeSim.ts:322-324`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts`

- [ ] **Step 1: نوشتن تست قرمز برای تطابق کلید سلاطین در `isQualifiedGoldenKing`**
  - تست: وقتی `allowedKingsCsv = "M5 Origin(H4) BU, M15 S-Origin BE"` ارسال شود، `isQualifiedGoldenKing` باید دقیقاً با `nodeTypeKey` جدید مچ شود و هرگز `"undefined|..."` نسازد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts`

- [ ] **Step 3: پیاده‌سازی اصلاحات**
  - اضافه کردن `if (autoSmartPaused) return;` در `FlagProDashboardApp.tsx:426` و ریست کردن آن فقط هنگام تغییر واقعی منبع بک‌تست توسط کاربر.
  - نگهداری `lastDatasetSigRef` در `BacktestAnalyzerView.tsx` تا با تعویض بک‌تست یا نماد، جدول ۲۰ استراتژی برتر فوراً برای دیتاست جدید محاسبه شود.
  - اصلاح `handlePushPickedKingsToChart` و `handleSaveCurrentScenario` برای کلیدهای بدون `|`، پاس دادن `box.nodeTypeKey || box.displayLabel` به `isQualifiedGoldenKing`، و نمایش `r.key` کامل در جدول سلاطین.

- [ ] **Step 4: اجرای تست‌ها و تایپ‌چک**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(dashboard): respect autoSmartPaused, refresh analyzer on run switch, and fix kings key format`

---

### Task 10: همگام‌سازی مدل خروج و استاپ فعال داشبورد با لایه «نمایش روی چارت» (`inspectTrade`) و حذف صف دستورات مرده بک‌اند

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/overlay/inspectTrade.ts:65-132`
- Modify: `Pro-Charts/frontend/src/flagpro/sync/flagProSyncBus.ts:29-34, 127-145`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:2345-2350`
- Modify: `Pro-Charts/backend/flagpro_service.py:51-56, 339-386`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/inspectTrade.test.ts`

- [ ] **Step 1: نوشتن تست قرمز در `inspectTrade.test.ts`**
  - تست: وقتی `BacktestTrade` همراه با `exitModel = 'fixed_2r'` و `slMode = 'fixed_pips'` به `buildInspectOverlay` داده شود، خط `sl`، سطوح `tp1..tp4`، زمان خروج و متن دلیل خروج دقیقاً مطابق همان مدل باشد.

- [ ] **Step 2: اجرای تست برای اطمینان از FAIL شدن**
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/inspectTrade.test.ts`

- [ ] **Step 3: پیاده‌سازی در `inspectTrade.ts`، `flagProSyncBus.ts`، `FlagProDashboardApp.tsx` و `flagpro_service.py`**
  - ارسال `exitModel` و `slMode` فعال داشبورد همراه با `inspect_backtest_trade` و استفاده از `resolveEffectiveRForExitModel` در `buildInspectOverlay`.
  - حذف فراخوانی بی‌استفاده `fetch(${API_FLAGPRO}/command)` از `flagProSyncBus.ts` و حذف جدول/اندپوینت مرده `flagpro_sync_commands` از `flagpro_service.py`.

- [ ] **Step 4: اجرای کامل تست‌های بک‌اند و فرانت‌اند**
  - Run: `cd d:\work\tradingview\Pro-Charts\backend && .\.venv\Scripts\pytest.exe -q`
  - Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run && npx tsc --noEmit && npm run build`

- [ ] **Step 5: کامیت (در صورت درخواست کاربر)**
  - `fix(flagpro): sync active exit/SL model into chart trade inspect and drop dead command queue`

---

## جدول تقسیم تسک‌ها بر اساس مدل هوش مصنوعی (Model Split برای کمترین هزینه)

| شماره تسک | موضوع | مدل پیشنهادی | ترتیب / وابستگی | دلیل انتخاب مدل |
|---|---|---|---|---|
| **Task 1** | اصلاح `standardR`، زمان `TP`ها، حذف `maeR` جعلی و Export تابع خروج | ارزان / سریع (`Flash` / `Mini` / `Sonnet`) | اول اجرا شود (پایه بقیه) | توابع ریاضی خالص با تست کاملاً مشخص |
| **Task 2** | اصلاح خروج واقعی از باکس (`didDepart`) و استاپ هم‌کندل ورود | میانی (`Sonnet` / `Flash Thinking`) | بعد از Task 1 | حساسیت کندلی و بازبینی احتمالی فیکسچرهای طلایی |
| **Task 3** | تضمین معامله `BUY`/`SELL` برای همه گره‌های صعودی/نزولی (`Mouth` و ترفیع‌یافته) | میانی (`Sonnet` / `Flash Thinking`) | بعد از Task 2 | هماهنگی ترتیب `pipeline.ts` و `tradeSimulator.ts` |
| **Task 4** | یکپارچه‌سازی وضعیت باز/بسته بین اکوئیتی و جداول تحلیلگر | ارزان / سریع (`Flash` / `Mini`) | بعد از Task 1 | منطق فیلتر شفاف با تابع کمکی مشخص |
| **Task 5** | حذف سقف مخفی ۶۰ پیپ و افزودن ارزش پیپ نماد | بسیار ارزان (`Flash-Lite` / `Flash` / `Haiku`) | مستقل | تغییر ۱۰ خطی سرراست |
| **Task 6** | ستون‌های درصد برخورد `TP1%..TP4%` و بهترین خروج هر ناحیه | ارزان / سریع (`Flash` / `Mini`) | بعد از Task 1 و Task 4 | فرمول و ستون‌های UI کاملاً مشخص |
| **Task 7** | ۶ سشن استاندارد بازار + نمایش ساعت ایران (`UTC+03:30`) | بسیار ارزان (`Flash-Lite` / `Flash` / `Haiku`) | مستقل | جدول ثابت سشن‌ها + تبدیل ساعت ساده |
| **Task 8** | موتور جستجوی ۴۳,۲۰۰ حالت و جدول تعاملی ۲۰ استراتژی برتر | میانی (`Sonnet` / `Flash Thinking`) | بعد از Task 4 و Task 7 | الگوریتم پیش‌ایندکس عددی + جدول تعاملی در ۲ کامپوننت |
| **Task 9** | اصلاح `autoSmartPaused`، رفرش تعویض بک‌تست و کلیدهای سلاطین | بسیار ارزان (`Flash` / `Haiku` / `Mini`) | بعد از Task 8 | اصلاح استیت React و رشته کلیدها |
| **Task 10** | همگام‌سازی مدل خروج/استاپ با «نمایش روی چارت» و حذف `/command` | بسیار ارزان (`Flash-Lite` / `Flash` / `Haiku`) | بعد از Task 1 | تغییر کوچک در `inspectTrade.ts` و پاک‌سازی بک‌اند |

### ترتیب پیشنهادی اجرا برای مدل‌های ارزان:
1. **فاز ۱ (زیرساخت محاسباتی):** `Task 1` ← `Task 4` ← `Task 5`
2. **فاز ۲ (موتور چارت و قانون همه گره‌های صعودی/نزولی):** `Task 2` ← `Task 3`
3. **فاز ۳ (جدول `TP1..TP4`، سشن ایران و بهینه‌ساز ۲۰ استراتژی برتر):** `Task 6` ← `Task 7` ← `Task 8` ← `Task 9` ← `Task 10`
