# مجموعه تسک‌های بازطراحی یک‌کلیکی «چکاپ ۴گانهٔ اعتبارسنجی»، کاوشگر زیرزنجیره‌های علّی/تودرتو و تب مستقل حقیقت‌سنج (`F-09`: `A-01` تا `A-04`)

این سند طبق استاندارد `cheap-model-task-handoff` نوشته شده تا مدل اجرایی ارزان بتواند هر ۴ تسک را به ترتیب (`A-01` ← `A-02` ← `A-03` ← `A-04`) بدون هیچ حدس یا ابهامی، با رعایت کامل `TDD` (اول تست قرمز، بعد پیاده‌سازی سبز)، دلار رند (`formatWholeDollar`) و خطای صفر در `dataMapCheck.mjs` اجرا کند.

> **قوانین مشترک و تخطی‌ناپذیر برای تمام ۴ تسک:**
> 1. در ویندوز دستورات `vitest` را **فقط** از مسیر با حرف درایو بزرگ (`D:\work\tradingview\Pro-Charts\frontend`) اجرا کنید (اجرا از `d:\...` باعث دو بار لود شدن ماژول `vitest` و خطای `config` می‌شود).
> 2. تمامی مقادیر دلاری در UI فقط با `formatWholeDollar` از `./dashboardFormat` (بدون اعشار و بدون `-$0`) نمایش داده شوند.
> 3. در متن‌های فارسی راهنمای `ValidationHelpModal.tsx` **هرگز** از شناسه‌های انگلیسی نقشهٔ داده (`win_rate`, `profit_factor`, `drawdown`, `streak`, `equity`, `profitable_months`, `max_stagnation`) استفاده نکنید (تست `validationHelpModal.test.ts` خط ۳۲ روی این مورد حساس است؛ معادل فارسی مثل «درصد برد»، «ضریب سود»، «افت سرمایه»، «رشد حساب» بنویسید).
> 4. در پایان هر تسک، حتماً `node scripts/dataMapCheck.mjs` را اجرا کنید و هر فایل جدید/تغییریافته‌ای را که با الگوی `Detect` یکی از فایل‌های `docs/data-map/*.md` مطابقت داشت در جدول `## Files` همان فایل نقشهٔ داده هم‌تراز کنید تا خروجی `dataMapCheck.mjs` صفر بماند.
> 5. بدون درخواست مستقیم کاربر `git commit` یا `git push` نزنید.

---

## تسک `A-01` — موتور «کاوشگر زیرزنجیره‌های علّی و تودرتو» (`subChainMotifEngine.ts`) + اتصال به قوانین سبد و چارت زنده (`zoneLock.ts`) با اولویت خودکار

1. **هدف و علت ریشه‌ای:**
   - جدول‌های فعلی زنجیره بر اساس رشتهٔ کامل زنجیره (`W1[...] ⊃ D1[...] ⊃ H1[...] ⊃ M1...`) گروه‌بندی می‌شوند و یک زیرزنجیرهٔ طلایی مشترک (مثلاً `درون H1 هم‌جهت ⊃ M1 ▲ Mouth(M5)` یا `Swap1[Flag] ➔ M5 ▼ Swap2`) به ده‌ها ردیف ۱ معامله‌ای تکهتکه و گم می‌شود. باید موتور استخراج زیرزنجیره‌های ۲ و ۳ تکه‌ای با سپر سخت‌گیرانهٔ ضدشانس ساخته شود و شرط زیرزنجیره مستقیم در قوانین سبد (`ZoneLock`) هم روی معاملات و هم روی رسم باکس‌های چارت زنده اجرا گردد.

2. **محل دقیق در کد:**
   - `frontend/src/flagpro/types.ts` (تعریف `SubChainMotifSpec` و افزودن `requiredMotif?: SubChainMotifSpec` به `ZoneFilterRule` در خط ۲۵ و `ZoneFilterFields` در خط ۴۶).
   - فایل جدید: `frontend/src/flagpro/engine/subChainMotifEngine.ts`.
   - `frontend/src/flagpro/engine/zoneLock.ts`:
     - `singleRuleMatchesTrade` (خطوط ۵۴–۸۹) و `singleRuleMatchesBox` (خطوط ۹۱–۱۱۵).
     - `collectZoneLockRequiredTfs` و `sanitizeContextFilters` / `normalizeZoneLock` (خطوط ۱۱۷–۴۱۳).
   - `frontend/src/flagpro/ui/zoneLockSummary.ts` (نمایش برچسب فارسی `requiredMotif.labelFa` روی کارت قوانین سبد در سایدبار).
   - `docs/data-map/zone-lock.md` (ثبت `subChainMotifEngine.ts` و فیلد `requiredMotif`).

3. **تغییر دقیق موردنیاز:**
   - **گام الف (`types.ts`):** تایپ زیر را تعریف و به `ZoneFilterRule` و `ZoneFilterFields` به صورت فیلد اختیاری `requiredMotif?: SubChainMotifSpec` اضافه کن:
     ```ts
     export interface SubChainParentConstraint {
       tfTag: string; // e.g. 'H1', 'M15', 'M5', 'H4'
       aligned?: boolean; // true = هم‌جهت با گره ورود، false = خلاف جهت
       roleContains?: string; // e.g. 'Origin', 'LS', 'RS', 'DP', 'Swap'
     }
     export interface SubChainMotifSpec {
       id: string;
       labelFa: string;
       parentConstraints?: SubChainParentConstraint[]; // حداکثر ۲ مادر تودرتو
       anchorIpTfTag?: string; // e.g. 'H1', 'M15', 'H4'
       exactSwapGen?: number; // e.g. 1, 2
       swapSourceRole?: string; // e.g. 'Flag', 'Origin', 'LS'
       mouthParentTfTag?: string; // e.g. 'M5', 'M15', 'H1'
       dpParentTfTag?: string; // e.g. 'M15', 'H1', 'H4'
     }
     ```
   - **گام ب (`subChainMotifEngine.ts`):**
     1. `matchesSubChainMotif(target: SimulatedTradeSetup | FlagBoxItem, motif: SubChainMotifSpec | undefined): boolean`:
        - اگر `!motif` باشد `true` برگرداند.
        - اطلاعات مشترک را هم از `SimulatedTradeSetup` و هم از `FlagBoxItem` استخراج کند (`passport?.fractalParents`, `passport?.anchorIp`, `identity`, و برای باکس زنده همچنین `mouthLinks` / `dpLinks` و برای معامله `mouthParentTfTag` / `identity?.mouthRefTfTags` / `identity?.dpRefTfTags`).
        - اگر `parentConstraints` دارد: برای هر قید چک کند در `fractalParents` مادری با `p.tfTag === c.tfTag` وجود داشته باشد که در صورت تعریف `c.aligned` با `p.aligned === c.aligned` و در صورت تعریف `c.roleContains` با `p.role.includes(c.roleContains)` صدق کند.
        - سایر قیدها (`anchorIpTfTag`, `exactSwapGen`, `swapSourceRole`, `mouthParentTfTag`, `dpParentTfTag`) را در صورت وجود دقیق تطبیق دهد.
     2. `ruleSpecificityScore(rule: ZoneFilterRule): number` و `upsertRuleSortedBySpecificity(existing: ZoneFilterRule[], newRule: ZoneFilterRule): ZoneFilterRule[]`:
        - امتیاز دقت هر قانون = `(rule.requiredMotif ? 10 + (rule.requiredMotif.parentConstraints?.length ?? 0) * 3 : 0) + (rule.minRoomToWallR ? 2 : 0) + (rule.trendFilter && rule.trendFilter !== 'any' ? 2 : 0) + (rule.requireLaunchedFromHtf ? 2 : 0) + (rule.forbidSharpSpike ? 1 : 0) + (rule.selectedZoneKeys.length === 1 ? 2 : rule.selectedZoneKeys.length > 0 ? 1 : 0)`.
        - هنگام افزودن خودکار یک قانون جدید به سبد (از کاوشگر یا چکاپ اعتبارسنجی)، آن را قبل از اولین قانونی که امتیاز دقت کمتری دارد درج کند تا در منطق `First-Match-Wins`، زیرزنجیرهٔ دقیق همیشه بالاتر از قانون کلیِ تک‌گره قرار گیرد و بلعیده نشود! (ترتیب نسبی قوانین هم‌امتیاز حفظ شود.)
     3. `mineRecurringSubChains(params)`:
        - ورودی: `pool: SimulatedTradeSetup[]`, `moneyCfg: DashboardMoneyConfig`, `minTimeMs?: number`, `maxTimeMs?: number`, `lockedSlMode?: StopLossMode`, `lockedExitModel?: ExitStrategyModel`, `minTotalTrades?: number` (پیش‌فرض مقیاس‌شده با طول بازه: حداقل ۱۶ کل و حداقل ۶ در هر نیمهٔ سال `H1` و `H2`).
        - از هر معامله، کلید پایهٔ گرهٔ ورود (`nodeTypeKeyOf` و خانوادهٔ `tf_role_family`) + کاندیداهای زیرزنجیرهٔ ۲ و ۳ تکه‌ای (حداکثر ۲ قید اضافه روی گرهٔ ورود: یک یا دو مادر از `fractalParents` با `aligned: true/false` و با/بدون نقش اصلی مادر، یا تبار `exactSwapGen + swapSourceRole`، یا `anchorIpTfTag`) را استخراج کند.
        - **یافتن خودکار بهترین مدل استاپ و خروج از بین ۳۶ حالت (`۴ استاپ × ۹ خروج`):** اگر `lockedSlMode`/`lockedExitModel` قفل نشده باشد، برای هر زیرزنجیره هر ۳۶ ترکیب `(slMode, exitModel)` را (با آرایه‌های پیش‌محاسبه‌شدهٔ سریع مشابه `setupDiscoveryEngine.ts` خطوط ۲۳۱–۲۵۵) بسنجد و بهترین جفت `(bestSlMode, bestExitModel)` را که بیشترین پایداری و امید ریاضی در هر دو نیمهٔ سال (`min(h1MeanR, h2MeanR)`) دارد انتخاب کند.
        - **سپر سخت‌گیرانهٔ ضدشانس (جریمهٔ شکار داده — الزامی):** یک زیرزنجیره فقط وقتی به لیست برندگان راه یابد که:
          1. در هر دو نیمهٔ زمانی (`H1` و `H2`) حداقل نمونهٔ لازم را داشته باشد و در هر دو نیمه `meanR > 0` و `PF >= 1.05` باشد.
          2. کفِ فاصلهٔ اطمینان ۹۵٪ بوت‌استرپ هفتگی (`weeklyBlockBootstrapCi95` از `truthAuditEngine.ts`) اکیداً مثبت باشد (`ci95[0] > 0`).
          3. **تیغ اوکام و جهش معنادار نسبت به تک‌گرهٔ خام:** میانگین `R` زیرزنجیره (با همان `slMode`/`exitModel`) حداقل **`+0.15R` بیشتر** از تک‌گرهٔ بدون شرط زنجیره باشد (یا نرخ واکنش `+1R` آن حداقل **`+10` واحد درصد** بالاتر باشد)؛ و اگر یک زیرزنجیرهٔ ۳ تکه‌ای نسبت به زیرزنجیرهٔ ۲ تکه‌ایِ والدش حداقل `+0.10R` بهبود نداده، همان ۲ تکه‌ایِ ساده‌تر نگه داشته شود!
        - برای هر زیرزنجیرهٔ کشف‌شده، یک `ZoneFilterRule` آماده (شامل `requiredMotif`, `slMode: bestSlMode`, `exitModel: bestExitModel`, `label`), آمار مقایسه با حالت خام (`upliftMeanR`, `upliftReactionPct`) و لیست شناسه‌های معاملات منطبق (`matchedTradeIds: string[]`) برگرداند.
   - **گام ج (`zoneLock.ts` و `zoneLockSummary.ts`):**
     - در `singleRuleMatchesTrade` و `singleRuleMatchesBox` هر دو `if (filter.requiredMotif && !matchesSubChainMotif(target, filter.requiredMotif)) return false;` را اضافه کن (به این ترتیب روی چارت زنده هم فقط باکس‌هایی که واقعاً آن زیرزنجیره را از لحظهٔ تولد دارند رسم می‌شوند و چارت خلوت می‌ماند!).
     - در `collectZoneLockRequiredTfs`: تایم‌فریم‌های داخل `rule.requiredMotif?.parentConstraints`، `mouthParentTfTag` و `dpParentTfTag` را هم به مجموعهٔ تایم‌فریم‌های لازم اضافه کن تا چارت زنده کندل‌های تایم مادر را حتماً بارگذاری و محاسبه کند.
     - در `normalizeZoneLock` فیلد `requiredMotif` را اعتبارسنجی و حفظ کن و در `zoneLockSummary.ts` عنوان `requiredMotif.labelFa` را نمایش بده.

4. **مراقب باش خراب نشود (دام‌ها):**
   - روی چارت زنده، `box.passport` در مرحلهٔ ۵.۸ `pipeline.ts` و قبل از `selectSmartVisibleBoxes` ساخته می‌شود؛ اگر باکسی در لحظهٔ فراخوانی اولیه هنوز `passport` نداشت، در `matchesSubChainMotif` برای قیدهای مربوط به خود گره (`identity`, `mouthLinks`, `dpLinks`, `originSourceTfTag`) از فیلدهای مستقیم `FlagBoxItem` بخوان و فقط برای `parentConstraints` به `box.passport?.fractalParents` نگاه کن (و در `pipeline.ts` مطمئن شو قبل از فیلتر نهایی `selectSmartVisibleBoxes` شناسنامهٔ باکس‌های کاندیدا ساخته شده است — که الان در خط ۴۸۰ ساخته می‌شود!).
   - فایل `docs/data-map/zone-lock.md` را با ردیف `subChainMotifEngine.ts` به‌روز کن تا `dataMapCheck.mjs` صفر بماند.

5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل تست جدید: `frontend/src/flagpro/__tests__/subChainMotifEngine.test.ts`
   - پیش از پیاده‌سازی این ۴ تست را بنویس و قرمز شدنشان را ببین:
     1. ۴۰ معاملهٔ دست‌ساز روی `M1 ▲ Mouth(M5)` بساز که ۲۰ تایشان درون `H1[▲ Origin]` هم‌جهت با میانگین `+1.4R` هستند (در حالی که تایم‌های `W1` و `D1` بالای سرشان در هر معامله متفاوت و تصادفی‌اند!) و ۲۰ تای دیگر بدون `H1` هم‌جهت با میانگین `-0.5R` هستند؛ `mineRecurringSubChains` باید دقیقاً زیرزنجیرهٔ مشترک `درون H1 هم‌جهت ⊃ M1 ▲ Mouth(M5)` را کشف کند و `W1/D1` تصادفی را نادیده بگیرد!
     2. تست سپر ضدشانس (تیغ اوکام): اگر اضافه کردن شرط `درون H4` فقط `+0.03R` تفاوت با تک‌گره داشت، نباید به عنوان زیرزنجیرهٔ مرکب گزارش شود.
     3. تست `boxAllowedByZoneLock` و `tradeAllowedByZoneLock`: قانونی با `requiredMotif` فقط باکس‌ها و معاملات دارای همان مادر `H1` هم‌جهت را عبور دهد و `collectZoneLockRequiredTfs` تایم `'1h'` را هم برگرداند.
     4. تست `upsertRuleSortedBySpecificity`: وقتی ابتدا قانون کلی `M1 ▲ Mouth(M5)` در سبد است و بعد زیرزنجیرهٔ `درون H1 هم‌جهت ⊃ M1 ▲ Mouth(M5)` اضافه می‌شود، زیرزنجیره خودکار در ایندکس `0` (بالاتر از قانون کلی) بنشیند.

6. **دستورات راستی‌آزمایی نهایی `A-01`:**
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx vitest run src/flagpro/__tests__/subChainMotifEngine.test.ts src/flagpro/__tests__/zoneLockEntryContext.test.ts src/flagpro/__tests__/dashboardBasketSync.test.ts src/flagpro/__tests__/dataMap.test.js`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; node scripts/dataMapCheck.mjs`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx tsc --noEmit`

---

## تسک `A-02` — تب مستقل «🔬 اسکن حقیقت‌سنج و ستاپ‌یاب» (شامل کاوشگر زیرزنجیره و دکمهٔ `👁️ ورق‌زدن روی چارت`) + حذف تب قدیمی «زنجیره‌ها» + راهنمای `ⓘ`

1. **هدف و علت ریشه‌ای:**
   - بخش `truth_scan` زیر نوار `Walk-Forward` گمراه‌کننده است و تب قدیمی `زنجیره‌ها و شناسنامه گره‌ها` (`DashboardChainsTab.tsx`) هم به خاطر تکهتکه کردن زنجیره‌های کامل عملاً بلااستفاده است. باید تب قدیمی `زنجیره‌ها` از سایدبار حذف شود و یک تب مستقل و تمیز به نام **`🔬 اسکن حقیقت‌سنج و ستاپ‌یاب`** در گروه اول سایدبار ساخته شود که شامل حکم آماری ۳۶ مدل، ستاپ‌یاب زمینه، **کاوشگر زیرزنجیره‌های مشترک (`A-01`)**، دکمهٔ **`👁️ ورق‌زدن معاملات روی چارت`** و راهنمای `ⓘ` باشد.

2. **محل دقیق در کد:**
   - `frontend/src/flagpro/dashboard/dashboardTypes.ts` (حذف `'chains'` و افزودن `'truth_scan'` به `DashboardTabId`).
   - `frontend/src/flagpro/dashboard/DashboardSidebar.tsx` (حذف ردیف `id: 'chains'` در خط ۴۴ و افزودن `id: 'truth_scan'` در گروه `'اجرا و داده'` خط ۳۸).
   - حذف فایل قدیمی: `frontend/src/flagpro/dashboard/DashboardChainsTab.tsx`.
   - فایل جدید: `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx`.
   - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` (حذف زیرتب `'truth_scan'` و کدهای داخلی آن).
   - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (حذف رندر `activeTab === 'chains'` در خط ۱۸۳۰، افزودن رندر `activeTab === 'truth_scan'`، اتصال `upsertRuleSortedBySpecificity` هنگام افزودن به سبد، و پاس دادن کال‌بک مشترک `onPreviewTradesOnChart(tradeIds: string[])` که از همان مسیر `show_journal_trades_on_chart` خطوط ۲۰۸۱–۲۱۰۹ استفاده می‌کند!).
   - `frontend/src/flagpro/dashboard/ValidationHelpModal.tsx` (افزودن ۵ موضوع راهنمای فارسی: `'truth_verdict'`, `'truth_forensics'`, `'truth_survivors'`, `'truth_subchains'`, `'truth_setup_discovery'`).

3. **تغییر دقیق موردنیاز:**
   - در `DashboardTruthScanTab.tsx`:
     - ۳ کارت/بخش شفاف با اجرای دستی (بدون `useEffect` خودکار) و دکمه‌های راهنمای `ⓘ` (`ValidationInfoTrigger`):
       1. **بخش ۱ — حکم آماری کل بک‌تست و بازماندگان ۳۶ مدل استاپ/خروج** (`runFullTruthAudit`).
       2. **بخش ۲ — 🔗 کاوشگر زیرزنجیره‌های مشترک علّی و تودرتو** (`mineRecurringSubChains` از `A-01`): جدول مرتب‌شده بر اساس سود/جهش `R`، نمایش زیرزنجیره به زبان ساده، میزان بهبود نسبت به تک‌گرهٔ ساده (`+0.32R بهتر از تک‌گره`)، دکمهٔ **`👁️ دیدن روی چارت (N)`** برای ورق‌زدن تک‌تک معاملات آن زیرزنجیره روی کندل‌های چارت با دکمه‌های `◀ / ▶`، و دکمهٔ یک‌کلیکی **`+ افزودن به سبد و چارت`**.
       3. **بخش ۳ — ستاپ‌یاب ترکیبی زمینهٔ ورود** (`discoverContextualSetups` با دکمهٔ `👁️ دیدن روی چارت` و `+ افزودن به سبد و چارت`).
   - در ۴ فایل نقشهٔ داده (`docs/data-map/dashboard-breakdowns.md`، `net-profit.md`، `profit-factor.md`، `win-rate.md`) ارجاع به `DashboardChainsTab.tsx` حذف شود و `DashboardTruthScanTab.tsx` به فایل‌های منطبق اضافه گردد تا `node scripts/dataMapCheck.mjs` صفر بماند.

4. **مراقب باش خراب نشود (دام‌ها):**
   - در `FlagProDashboardApp.tsx` اگر `localStorage` کاربر از قبل تب `'chains'` را نگه داشته یا پیش‌فرض تب بود، به `'equity'` یا `'truth_scan'` فال‌بک کند تا صفحه سفید نشود.
   - در `validationLabUiSource.test.ts` (خطوط ۵۷–۷۵) و `validationHelpModal.test.ts` (خطوط ۶–۲۱) تست‌ها را هم‌تراز با انتقال به `DashboardTruthScanTab.tsx` و موضوعات جدید راهنما به‌روز کن.

5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل تست جدید: `frontend/src/flagpro/__tests__/truthScanStandaloneTab.test.ts`
   - پیش از پیاده‌سازی بنویس و قرمز شدنش را ببین:
     1. در `DashboardSidebar.tsx` دیگر `id: 'chains'` وجود ندارد و `id: 'truth_scan'` با عنوان `'اسکن حقیقت‌سنج و ستاپ‌یاب'` در گروه اول وجود دارد.
     2. `DashboardTruthScanTab.tsx` هر سه موتور (`runFullTruthAudit`، `mineRecurringSubChains`، `discoverContextualSetups`)، کال‌بک `onPreviewTradesOnChart` (`👁️`)، `formatWholeDollar` و ۵ شناسهٔ راهنمای `ⓘ` را متصل کرده و هیچ `useEffect` اجرای خودکاری ندارد.

6. **دستورات راستی‌آزمایی نهایی `A-02`:**
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx vitest run src/flagpro/__tests__/truthScanStandaloneTab.test.ts src/flagpro/__tests__/validationLabUiSource.test.ts src/flagpro/__tests__/validationHelpModal.test.ts src/flagpro/__tests__/inspectTrade.test.ts src/flagpro/__tests__/dataMap.test.js`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; node scripts/dataMapCheck.mjs`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx tsc --noEmit`

---

## تسک `A-03` — موتورهای ۳ آزمون جدید (`CPCV + PBO`، `استرس مونت‌کارلو + لات امن`، `رژیم‌های بازار`) و پشتیبانی زیرزنجیره در برش‌های آموزشی

1. **هدف و علت ریشه‌ای:**
   - تکمیل پشت‌صحنهٔ محاسباتی برای چکاپ ۴گانهٔ اعتبارسنجی: ۱) افزودن آزمون چندمسیرهٔ `CPCV + PBO` و ارتقای انتخابگر برش‌های آموزشی تا هم تک‌گره‌های پایدار و هم زیرزنجیره‌های علّی/تودرتوی پایدار را بدون نگاه به آینده پیدا کند (و همچنین حالت ارزیابی مستقیم «تست سبد فعلی من»)، ۲) موتور ۱۰۰۰ مسیرهٔ مونت‌کارلو برای افت بدبینانهٔ ۹۵٪ و حجم لات امن، و ۳) موتور علیّتی عملکرد در رژیم‌های روند/رنج/نوسان.

2. **محل دقیق در کد:**
   - `frontend/src/flagpro/dashboard/validationLab.ts`
   - فایل جدید: `frontend/src/flagpro/dashboard/monteCarloEngine.ts`
   - فایل جدید: `frontend/src/flagpro/dashboard/regimeValidationEngine.ts`

3. **تغییر دقیق موردنیاز:**
   - **گام الف (`validationLab.ts`):**
     1. افزودن حالت `evalTarget: 'active_basket' | 'discover_stable'` به ورودی چکاپ:
        - در `'active_basket'`: قوانین سبد فعلی کاربر (`basketRules` شامل `requiredMotif`، شروط `entryContext` و مدل `slMode`/`exitModel` اختصاصی هر قانون) بدون تغییر در تمام پنجره‌های آیندهٔ `Walk-Forward` و تمام مسیرهای `CPCV` ارزیابی شود.
        - در `'discover_stable'`: در هر برش آموزش (`trainPool`)، علاوه بر تک‌گره‌ها، زیرزنجیره‌های ۲ تکه‌ای پرتکرار (از `subChainMotifEngine.ts`) نیز فقط درون همان `trainPool` بررسی شوند و برای هر کاندیدای دارای حداقل `minTrainTrades` معامله، **بهترین جفت `(slMode, exitModel)` از بین ۳۶ حالت (`۴ استاپ × ۹ مدل خروج`)** صرفاً روی همان `trainPool` انتخاب شود (مگر اینکه کاربر در کشوی تنظیمات فنی تیک «قفل استاپ/خروج روی مدل ثابت» را زده باشد). سپس در `testPool` هر معاملهٔ منطبق دقیقاً با همان `(slMode, exitModel)` منتخبِ آموزش از طریق `perTradeSpecs` ارزیابی گردد! همچنین در جدول نهایی `stabilityRows`، جلوی هر ناحیه/زیرزنجیرهٔ پایدار **بهترین استاپ و بهترین خروجِ غالبش در برش‌های آموزش (`recommendedSlMode`, `recommendedExitModel`)** ثبت شود تا هنگام زدن دکمهٔ «اعمال روی سبد و چارت»، هر ردیف با بهترین `SL/TP` اختصاصی خودش وارد سبد شود!
     2. افزودن `runCpcvValidation`:
        - تقسیم `[minTimeMs, maxTimeMs + 1)` به $N = \text{clamp}(\lfloor \text{kFolds} \rfloor, 4, 8)$ قطعه (پیش‌فرض $N=6$) و انتخاب $k = 2$ قطعه برای تست ($\binom{6}{2} = 15$ اسپلیت و بازسازی $\varphi = \binom{5}{1} = 5$ مسیر کامل و مستقل از کل سال!).
        - پاک‌سازی ضدنشت چندبلوکی (`Multi-Block Purge + Embargo`): حذف هر معاملهٔ آموزشی که بازهٔ `[entryTimeMs, resolvedExitTimeMs]` آن با هر بلوک تست `[bStartMs, bEndMs + embargoMs)` تلاقی دارد.
        - محاسبهٔ `pboPct` (درصد اسپلیت‌هایی که خروجی تستِ انتخابِ آموزش در نیمهٔ پایین کاندیداها یا زیان‌ده افتاده) + `pboVerdict: 'low_risk' | 'moderate_risk' | 'high_risk'` (`< 25%` کم‌خطر، `25..45%` مرزی، `> 45%` پرخطر) + لیست ۵ مسیر بازسازی‌شده (`paths`).
   - **گام ب (`monteCarloEngine.ts`):**
     - تابع خالص و قطعی `runMonteCarloStressTest` با `mulberry32(seed = 42)`، پیش‌فرض `1000` سناریوی نمونه‌برداری بلوکی هفتگی (`block_weekly`)، کسر اسلیپیج بدبینانهٔ اضافه (پیش‌فرض `0.5` پیپ در هر معامله)، احتمال جا افتادن تصادفی معاملات (پیش‌فرض `5%`)، و سقف افت مجاز حساب/پراپ (`maxAllowedDdPct`، پیش‌فرض `10%`).
     - خروجی: افت سرمایهٔ میانه (`p50DdPct`/`p50DdMoney`)، افت بدبینانهٔ صدک ۹۵٪ (`p95DdPct`/`p95DdMoney`)، درصد احتمال رد کردن سقف ضرر (`riskOfRuinPct`)، **حجم لات امن پیشنهادی (`recommendedSafeLot` گردشده به مضرب `0.01` لات که افت صدک ۹۵٪ را زیر `maxAllowedDdPct` نگه می‌دارد)**، سود میانه پس از اسلیپیج و ۵ منحنی نمونه برای نمودار.
   - **گام ج (`regimeValidationEngine.ts`):**
     - تابع خالص `analyzeMarketRegimePerformance`: تفکیک ۱۰۰٪ علیّتی معاملات بسته‌شده به ۳ رژیم جهت (`روند صعودی H1`، `روند نزولی H1`، `بازار رنج و خنثی H1` از `entryContext.h1Trend`)، ۳ رژیم نوسان علیّتی (صدک ۳۳٪ و ۶۷٪ `riskPips` فقط از معاملات *پیش از* `entryTimeMs` هر معامله!) و هم‌جهتی با موج، به‌همراه حکم نهایی (`'all_weather'` چهارفصل، `'regime_vulnerable'` حساس به رنج/رژیم خاص، یا `'insufficient_sample'`).

4. **مراقب باش خراب نشود (دام‌ها):**
   - هر دو فایل جدید `monteCarloEngine.ts` و `regimeValidationEngine.ts` را بلافاصله با `node scripts/dataMapCheck.mjs` چک کن و به فایل‌های متناظر `docs/data-map/*.md` اضافه کن تا خروجی صفر بماند.

5. **تست TDD (اول قرمز، بعد سبز):**
   - ۳ فایل تست جدید بنویس و ابتدا قرمز شدنشان را تایید کن:
     1. `frontend/src/flagpro/__tests__/validationLabCpcv.test.ts` (تولید ۱۵ اسپلیت و ۵ مسیر مستقل با $N=6, k=2$، پاک‌سازی ضدنشت چندبلوکی، تشخیص `PBO` کم‌خطر در برابر پرخطر، و کشف زیرزنجیرهٔ پایدار بدون نگاه به آینده).
     2. `frontend/src/flagpro/__tests__/monteCarloEngine.test.ts` (قطعی بودن با `seed`، بدتر شدن افت با اسلیپیج، و محاسبهٔ دقیق `recommendedSafeLot`).
     3. `frontend/src/flagpro/__tests__/regimeValidationEngine.test.ts` (تشخیص آسیب‌پذیری در رژیم رنج و تست علیّت رژیم نوسان در برابر تزریق اسپایک در انتهای سال).

6. **دستورات راستی‌آزمایی نهایی `A-03`:**
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx vitest run src/flagpro/__tests__/validationLabCpcv.test.ts src/flagpro/__tests__/monteCarloEngine.test.ts src/flagpro/__tests__/regimeValidationEngine.test.ts src/flagpro/__tests__/validationLabWalkForward.test.ts src/flagpro/__tests__/validationLabSelector.test.ts src/flagpro/__tests__/dataMap.test.js`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; node scripts/dataMapCheck.mjs`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx tsc --noEmit`

---

## تسک `A-04` — بازطراحی کامل UI تب «🛡️ آزمون اعتبارسنجی» به «چکاپ یک‌کلیکی با ۴ کارت چراغ‌راهنما» + دکمهٔ `👁️ ورق‌زدن روی چارت` و راهنمای `ⓘ`

1. **هدف و علت ریشه‌ای:**
   - حذف پیچیدگی ۵–۶ زیرتب و ده‌ها عدد ریاضی از جلوی چشم تریدر و پیاده‌سازی دقیق رابط کاربری تأییدشده توسط مالک (کارنامهٔ سلامت ۴گانه با یک کلیک، مخفی‌سازی اعداد فنی در کشوی پیشرفته، کارت حکم نهایی با حجم لات امن، ۴ کارت قابل‌کلیک با راهنمای `ⓘ` و دکمهٔ `👁️ دیدن معاملات روی چارت`).

2. **محل دقیق در کد:**
   - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`
   - `frontend/src/flagpro/dashboard/ValidationHelpModal.tsx`
   - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (پاس دادن `basketRules` و `onPreviewTradesOnChart` به `DashboardValidationTab`).

3. **تغییر دقیق موردنیاز:**
   - **چیدمان ۴بخشی تمیز و خلوت در `DashboardValidationTab.tsx`:**
     1. **نوار فرمان یک‌خطی بالا:**
        - کلید دوحالته: `[تست سبد فعلی من (N قانون)]` (اگر سبد خالی نیست پیش‌فرض فعال، وگرنه غیرفعال با راهنما) و `[جداکردن خودکار نواحی و زیرزنجیره‌های پایدار]`.
        - انتخابگر سادهٔ `سقف افت مجاز حساب/پراپ:` (`۵٪`، `۸٪`، `۱۰٪` پیش‌فرض، `۲۰٪`).
        - دکمهٔ کوچک `⚙️ تنظیمات فنی` (کشوی پیش‌فرض **بسته** شامل ۳ دکمهٔ سطح خودکار `سخت‌گیرانه / متعادل / آزادتر`، فیلتر سشن/استاپ/خروج پایه و فیلدهای عددی فنی `trainDays`, `stepDays`, `kFolds`, `embargoHours`, `extraSlippagePips`).
        - دکمهٔ اصلی **`▶ اجرای چکاپ ۴گانه`** (با وضعیت نارنجی `fp-btn-dirty` هنگام تغییر تنظیمات، که با یک کلیک هر ۴ موتور `Walk-Forward`، `CPCV + PBO`، `مونت‌کارلو` و `رژیم‌های بازار` را روی دیتای دیده‌نشده اجرا و کش می‌کند).
     2. **کارت حکم نهایی یک‌نگاهی (Hero Verdict Card):**
        - نشان چراغ‌راهنما (`✅ تاییدشده` سبز / `⚠️ مشروط` زرد / `⛔ رد شده` قرمز) + امتیاز سلامت `۰..۱۰۰` (ترکیب سوددهی `Walk-Forward`، پایین بودن `PBO`، رد نکردن سقف ضرر مونت‌کارلو و چهارفصل بودن رژیم‌ها) + جملهٔ خلاصهٔ تریدری یک‌خطی.
        - کادر برجستهٔ **«حجم لات امن پیشنهادی»** (`recommendedSafeLot` از مونت‌کارلو متناسب با سقف افت انتخاب‌شده).
        - دکمهٔ اقدام مستقیم **`+ اعمال نواحی و زیرزنجیره‌های پایدار روی سبد و چارت`** (در حالت کشف خودکار، با استفاده از `upsertRuleSortedBySpecificity`).
     3. **۴ کارت سلامت قابل‌کلیک کنار هم (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`، هرکدام با آیکون `ⓘ` `ValidationInfoTrigger`):**
        - کارت ۱ (`pillar = 'wf'`): **`۱. پیشروی در آینده`** — سود دلاری رند دیده‌نشده + تعداد بازه‌های مثبت + وضعیت `Rolling` و `Anchored`.
        - کارت ۲ (`pillar = 'cpcv'`): **`۲. ریسک شانسی بودن (PBO)`** — درصد `PBO` با برچسب کم‌خطر/مرزی/پرخطر + تعداد مسیرهای سودده از کل مسیرهای بازسازی‌شدهٔ سال (`۵ از ۵ مسیر`).
        - کارت ۳ (`pillar = 'mc'`): **`۳. بدترین بدشانسی و لات امن`** — افت بدبینانهٔ صدک ۹۵٪ + درصد ریسک رد سقف ضرر در ۱۰۰۰ سناریو.
        - کارت ۴ (`pillar = 'regime'`): **`۴. وضعیت در روند و رنج`** — حکم چهارفصل بودن یا هشدار حساسیت به رنج/نوسان.
     4. **پنل جزئیات واحد در پایین (فقط مربوط به کارت کلیک‌شده):**
        - با کلیک روی **کارت ۱** (پیش‌فرض فعال): نمودار مقایسهٔ `Rolling OOS` / `Anchored OOS` / `خط مبنا` در `EquityCurveCanvas` + جدول مرتب‌شوندهٔ «نواحی و زیرزنجیره‌های پایدار» (شامل ستون **«بهترین استاپ و خروج پیشنهادی»** برای هر ردیف، نوار ماه‌به‌ماه، چک‌باکس انتخاب، دکمهٔ `🔍 کالبدشکافی` و دکمهٔ **`👁️ ورق‌زدن معاملات روی چارت`**؛ و هنگام زدن دکمهٔ `+ اعمال روی سبد و چارت`، به ازای هر ناحیه/زیرزنجیرهٔ تیک‌خورده یک قانون مستقل با `recommendedSlMode` و `recommendedExitModel` اختصاصی خودش ساخته شود).
        - با کلیک روی **کارت ۲**: کارت‌های ۵ مسیر مستقل بازسازی‌شدهٔ کل سال (`CPCV`) + نمودار چندمسیره در `EquityCurveCanvas` + جدول برش‌ها.
        - با کلیک روی **کارت ۳**: کارت‌های میانه/صدک ۹۵٪/صدک ۹۹٪ افت سرمایه و سود پس از اسلیپیج + نمودار ۵ منحنی نمونهٔ مونت‌کارلو در `EquityCurveCanvas`.
        - با کلیک روی **کارت ۴**: ۳ جدول تمیز عملکرد در رژیم‌های `روند/رنج H1`، `سطح نوسان` و `هم‌جهتی با موج` با نشان `⚠️ نمونه کم`.
   - در `ValidationHelpModal.tsx`: افزودن موضوعات سادهٔ فارسی `'cpcv_pbo'`, `'monte_carlo_safe_lot'`, `'market_regimes'` و `'health_score_hero'` (با رعایت کامل قانون عدم استفاده از کلمات انگلیسی نقشهٔ داده).

4. **مراقب باش خراب نشود (دام‌ها):**
   - تست `validationLabUiSource.test.ts` و `validationHelpModal.test.ts` را متناسب با معماری جدید ۴ کارتی (`pillar` به‌جای ۵ زیرتب قدیمی و مخفی بودن کشوی `⚙️ تنظیمات فنی` به صورت پیش‌فرض) به‌روز کن؛ ولی مطمئن شو همهٔ اصول قبلی (اجرای دستی بدون `useEffect` خودکار، استفادهٔ ۱۰۰٪ از `formatWholeDollar` بدون `.toFixed` روی دلار، حفظ نتیجه هنگام جابه‌جایی بین تب‌ها و کارکرد `saveValidationConfig`/`loadValidationConfig`) برقرار و تست‌شده بمانند.
   - `node scripts/dataMapCheck.mjs` را اجرا کن تا هیچ ناسازگاری نقشهٔ داده‌ای نماند.

5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل تست جدید: `frontend/src/flagpro/__tests__/validationFourPillarUi.test.ts`
   - پیش از پیاده‌سازی بنویس و قرمز شدنش را ببین:
     1. بررسی وجود ۴ کارت قابل‌کلیک (`پیشروی در آینده`، `ریسک شانسی بودن`، `بدترین بدشانسی و لات`، `وضعیت در روند و رنج`)، کادر `حجم لات امن پیشنهادی`، کشوی پیش‌فرض بستهٔ `تنظیمات فنی` و دکمهٔ واحد `اجرای چکاپ ۴گانه`.
     2. بررسی وجود تریگرهای راهنمای `ⓘ` برای هر ۴ کارت و وجود دکمهٔ `👁️` (`onPreviewTradesOnChart`) در جدول نواحی/زیرزنجیره‌های پایدار.
     3. بررسی عدم اجرای خودکار در بدو ورود به تب و رند بودن تمام مقادیر دلاری (`formatWholeDollar`).

6. **دستورات راستی‌آزمایی نهایی کل مجموعه (`A-01` تا `A-04`):**
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx vitest run src/flagpro/__tests__/subChainMotifEngine.test.ts src/flagpro/__tests__/truthScanStandaloneTab.test.ts src/flagpro/__tests__/validationLabCpcv.test.ts src/flagpro/__tests__/monteCarloEngine.test.ts src/flagpro/__tests__/regimeValidationEngine.test.ts src/flagpro/__tests__/validationFourPillarUi.test.ts src/flagpro/__tests__/validationLabUiSource.test.ts src/flagpro/__tests__/validationHelpModal.test.ts src/flagpro/__tests__/dataMap.test.js`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; node scripts/dataMapCheck.mjs`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npx tsc --noEmit`
   - `Set-Location "D:\work\tradingview\Pro-Charts\frontend"; npm run build`
   - ثبت بند کامل در `docs/FLAGPRO_FEATURES_LOG.md` و انتقال `F-09` (`A-01`..`A-04`) به بخش «انجام‌شده» در `docs/NEXT_TASKS.md` (بدون `git commit` مگر به دستور کاربر).
