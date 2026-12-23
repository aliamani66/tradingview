# پلن اجرایی `F-12` — انتقال محاسبات و تحلیل‌های بک‌تست عمیق ذخیره‌شده به بک‌اند (`N-42` تا `N-48`)

> **مخاطب این سند:** مدل اجرایی سریع/ارزان. **هرگز کل پروژه را اسکن نکن.** برای هر تسک فقط فایل‌ها و خطوط ذکرشده در همان تسک را باز کن، اول تست قرمز بنویس (TDD)، سپس کمترین تغییر کامل را بزن و در پایان هر تسک دستورات راستی‌آزمایی همان تسک را اجرا کن.

## معماری مصوب (بدون بازنویسی فرمول‌ها در پایتون)

1. **مرز قطعی بین چارت زنده و بک‌تست عمیق:**
   - وقتی `dataSource.kind === 'live'` (اسنپ‌شات چارت زنده، معمولاً چندصد معامله): **هیچ چیزی عوض نمی‌شود** و تمام محاسبات مثل قبل در مرورگر اجرا می‌شوند.
   - وقتی `dataSource.kind === 'run'` (اجرای بک‌تست عمیق ذخیره‌شده در SQLite، مثلاً ۲ تا ۵ ساله با ۵۰ تا ۳۰۰ هزار معامله): **مرورگر دیگر هرگز کل آرایهٔ خام معاملات (`run.trades`) را دانلود نمی‌کند.** همهٔ محاسبات آماری، فیلتر سبد، جدول‌ها، ژورنال صفحه‌بندی‌شده، خروجی `CSV` و موتورهای پژوهشی در بک‌اند انجام می‌شوند و فقط خلاصه‌ها و ردیف‌های انتخابی/صفحهٔ فعلی به UI فرستاده می‌شوند.
2. **چرا سایدکار `Node.js` در بک‌اند (نه بازنویسی پایتون):**
   - موتورهای فعلی (`analyticsEngine.ts`، `nodeTypeTable.ts`، `mouthDpTable.ts`، `reactionTable.ts`، `backtestAnalyzer.ts`، `validationLab.ts`، `truthAuditEngine.ts`، `monthlyConsistentScreener.ts`، `patternLab/`) بیش از ۱۵ هزار خط منطق دقیق شناور، گرد کردن حجم لات (`0.01`)، افت شناور هیپ، `First-Match-Wins` و قوانین ضدسوگیری دارند و با `docs/data-map/*.md` قفل شده‌اند.
   - همان‌طور که `frontend/scripts/runBacktestHeadless.mjs` و `runPatternLabHeadless.mjs` با `esbuild` کد `TypeScript` را روی `Node.js` اجرا می‌کنند، یک سرویس داخلی دائمی `Node.js` (`127.0.0.1` روی پورت داخلی، مدیریت‌شده توسط `FastAPI lifespan`) مستقیم با `node:sqlite` (`DatabaseSync`، موجود در Node 24 نصب‌شده) و `node:zlib` معاملات هر `run_id` را از `flagpro_analytics.sqlite` (`flagpro_backtest_pages` یا `trades_gz` یا `flagpro_backtest_chunks`) می‌خواند، در حافظهٔ سرور کش `LRU` (حداکثر ۲ اجرای اخیر) نگه می‌دارد و ۱۰۰٪ همان توابع `TypeScript` را اجرا می‌کند؛ `FastAPI` هم زیر `/api/backtest/runs/{run_id}/analytics/...` و `/jobs/...` درخواست‌های فرانت را به آن پروکسی می‌کند.
3. **قوانین تخطی‌ناپذیر در همهٔ تسک‌ها:**
   - **قانون ۸ (ضدنشت ۸۰/۲۰):** وقتی `lockboxEnabled === true` یا در ابزارهای ۸۰/۲۰ (`MonthlyScreener`، `PatternLab`) هستیم، معاملات ۲۰٪ پایانی (`vault`) هرگز نباید در پاسخ‌های عادی به مرورگر درز کنند و فقط با اکشن صریح ارزیابی صندوق خوانده شوند.
   - **قانون ۹ (لودینگ فوری):** هر تغییر فیلتر، سوییچ تب، صفحه‌بندی یا اجرای جاب در حالت `run` باید فوراً لودینگ قابل‌دیدن (`useDashboardBusy` + دکمهٔ لغو برای کارهای زمان‌بر) نشان دهد.
   - **قانون ۵ (دلار رند) و `dataMapCheck`:** نمایش مبالغ دلاری رند بماند و در پایان هر تسک `node scripts/dataMapCheck.mjs` باید خروج `0` بدهد.

---

## وضعیت اجرا

- [x] `N-42` — سایدکار تحلیلی `Node.js` با کش `LRU` مستقیم از SQLite + مدیریت و پروکسی در `FastAPI` + اندپوینت `overview`
- [x] `N-43` — اندپوینت‌های سروری تب‌های جدولی (`tab`)، ژورنال صفحه‌بندی‌شده (`journal`)، خروجی `CSV` و واکشی انتخابی معامله برای چارت (`inspect-trades`)
- [x] `N-44` — سوئیچ داشبورد اصلی (`FlagProDashboardApp`، `NodeTypeTableView`، `DashboardMonitoringTabs`) به حالت سروری برای `dataSource.kind === 'run'` بدون دانلود کل معاملات
- [x] `N-45` — انتقال محاسبات تب «سبد استراتژی و فیلتر دستی» (`BacktestAnalyzerView`) به بک‌اند در حالت `run`
- [x] `N-46` — انتقال جاب‌های سنگین پژوهشی (`Validation` چکاپ ۴گانه، `TruthScan`، `MonthlyScreener`) به `worker_threads` بک‌اند با پیشرفت و لغو
- [x] `N-47` — اتصال تب «کشف الگو و ساخت سبد» (`PatternLab`) در داشبورد به اجرای سروری بدون دانلود `devTrades` / `vaultRows`
- [x] `N-48` — انتقال خودِ اجرای بک‌تست عمیق (`Walk-Forward`) از Web Worker مرورگر به بک‌اند (اجرای پس‌زمینهٔ واقعی مقاوم به بستن تب)

---

### N-42 — سایدکار تحلیلی `Node.js` با کش `LRU` مستقیم از SQLite + مدیریت و پروکسی در `FastAPI` + اندپوینت `overview`

1. **هدف و علت ریشه‌ای:** برای حذف انتقال صدها مگابایت معاملات بک‌تست به مرورگر و حفظ ۱۰۰٪ یکسانی فرمول‌ها با چارت زنده، یک پردازش دائمی `Node.js` کنار بک‌اند پایتون بالا می‌آید که فایل SQLite را مستقیم می‌خواند، حداکثر ۲ اجرای بک‌تست را به شکل نرمال‌شده (`runToSnapshot`) در رم سرور کش می‌کند و خلاصهٔ هدر + منحنی رشد سبک (`overview`) را در چند میلی‌ثانیه تحویل می‌دهد.
2. **محل دقیق در کد:**
   - فایل جدید TS (هستهٔ محاسبات سروری): `Pro-Charts/frontend/src/flagpro/server/runAnalyticsServerCore.ts`
   - فایل جدید راه‌انداز `esbuild` + HTTP داخلی: `Pro-Charts/frontend/scripts/runAnalyticsSidecar.mjs` (الگو از `Pro-Charts/frontend/scripts/runBacktestHeadless.mjs` خطوط ۱ تا ۹۶)
   - فایل جدید مدیریت پروسه و پروکسی در بک‌اند پایتون: `Pro-Charts/backend/analytics_sidecar_service.py`
   - `Pro-Charts/backend/main.py`: تابع `lifespan` (خطوط ۷۳ تا ۸۱) برای روشن/خاموش کردن خودکار سایدکار
   - `Pro-Charts/backend/backtest_api.py`: افزودن روت `POST /api/backtest/runs/{run_id}/analytics/overview` و پاک‌سازی کش سایدکار هنگام `delete_run` / `finalize_run` / `save_run` (خطوط ۱۸۳ تا ۲۲۶)
3. **تغییر دقیق موردنیاز:**
   - در `runAnalyticsServerCore.ts`:
     - یک کلاس `RunSnapshotCache` با ظرفیت پیش‌فرض `maxEntries = 2` بساز که ورودی‌اش `{ runRow, trades }` را به `runToSnapshot` (`dashboard/dataSource.ts` خط ۱۴۳) می‌دهد و کلید اعتبارش `(runId, updatedAtMs, tradesCount, status)` است؛ اگر `updated_at_ms` یا `trades_count` در SQLite عوض شد، کش قدیمی دور ریخته شود.
     - خواندن از SQLite با `DatabaseSync` از `node:sqlite` (فقط‌خواندنی `readOnly: true`) و `gunzipSync` از `node:zlib`:
       1. ابتدا ردیف `flagpro_backtest_runs` را بخوان (اگر نبود `404`).
       2. اگر در `flagpro_backtest_pages` صفحاتی برای `run_id` بود، به ترتیب `page_idx ASC` باز و الحاق کن؛ وگرنه اگر در `flagpro_backtest_chunks` ردیف بود با `stitchClientTrades` (`backtest/chunkedRunner.ts` خط ۱۲۸) بدوز؛ وگرنه `trades_gz` جدول اصلی را باز کن.
     - تابع خالص `slimEquityCurve(curve: EquityPoint[], maxPoints = 4000): EquityPoint[]`:
       - روی تمام نقاط `trade: null` بگذارد (تا رفرنس معامله و `passport` روی هر نقطهٔ منحنی تکرار نشود).
       - اگر `curve.length <= maxPoints` همهٔ نقاط را برگرداند؛ اگر بیشتر بود، نقطهٔ اول و آخر + در هر باکت زمانی/اندیسی نقاط `min(floatingEquity)`، `max(balance)`، `max(equityDdPct)` و آخرین نقطهٔ باکت را نگه دارد تا شکل ظاهری و عدد حداکثر افت منحنی ۱۰۰٪ دست‌نخورده بماند.
     - تابع `computeRunOverview(snapshot, params)`:
       - ورودی `params`: `{ lockboxEnabled: boolean, excludeSimpleFlags: boolean, excludeH4Plus: boolean, scopeMode: DatasetScopeMode, moneyCfg: DashboardMoneyConfig, analyzerFilter: AnalyzerDashboardFilter | null, basketOverrideMode: 'per_rule' | 'global_override', revealLockbox?: boolean }`.
       - دقیقاً طبق ترتیب `FlagProDashboardApp.tsx` (خطوط ۸۶۱ تا ۸۹۵ و ۱۲۰۴ تا ۱۳۶۴): پارتیشن `partitionBacktestLockboxPool` (در صورت `lockboxEnabled`)، فیلتر `isUnidentifiedSimpleFlag`، استخراج `activeSetups` با `resolveActiveSetupPool` + `tradeMatchesZoneFilter` + `resolveHeaderActiveSetups`، اجرای `computePortfolioSimulation`، محاسبهٔ `computeStagnationStats`، `equityDateSpan` و فقط اگر `revealLockbox === true && lockboxEnabled && analyzerFilter` بود اجرای `evaluateBasketOnLockbox`.
       - خروجی JSON: `{ symbol, digits, pointSize, pipSize, minTimeMs, maxTimeMs, rawMinTimeMs, rawMaxTimeMs, activeSettings, rawPoolCount, unmaskedRawPoolCount, activeSetupsCount, activeRunSpanInfo, kpis, curve: slimEquityCurve(sim.curve), stagnationStats, equityDateSpan, lockboxReport }`.
   - در `runAnalyticsSidecar.mjs`:
     - با `esbuild` فایل `runAnalyticsServerCore.ts` را در `os.tmpdir()` باندل کند و یک سرور `node:http` روی `127.0.0.1` و پورت `process.env.FLAGPRO_ANALYTICS_PORT || '8011'` با مسیرهای `GET /health`، `POST /runs/:runId/overview` و `POST /cache/invalidate` بالا بیاورد؛ مسیر SQLite را از `process.env.FLAGPRO_SQLITE_PATH` بخواند.
   - در `analytics_sidecar_service.py`:
     - کلاس `AnalyticsSidecarManager` که در صورت باز نبودن پورت، پروسهٔ `node frontend/scripts/runAnalyticsSidecar.mjs` را با `FLAGPRO_SQLITE_PATH=flagpro_service.SQLITE_PATH` اسپاون می‌کند (Lazy start در اولین درخواست + شروع در `lifespan` و بستن تمیز در `shutdown`) و متد `post_json(path, payload, timeout=60.0)` با `urllib.request` / `httpx` دارد. اگر `flagpro_service.SQLITE_PATH` در تست‌ها با `monkeypatch` عوض شد، هدر `X-Sqlite-Path` بفرستد تا سایدکار از همان فایل موقت تست بخواند!
   - در `backtest_api.py`: اندپوینت `POST /api/backtest/runs/{run_id}/analytics/overview` را به سایدکار وصل کن و در `delete_run` / `save_run` / `finalize_run` کش همان `run_id` را invalidate کن.
4. **مراقب باش خراب نشود (دام‌ها):**
   - در `pytest` که `monkeypatch.setattr(flagpro_service, "SQLITE_PATH", ...)` می‌زند، حتماً مسیر فعلی `flagpro_service.SQLITE_PATH` در هر درخواست به سایدکار پاس داده شود تا هرگز به دیتابیس واقعی کاربر وصل نشود.
   - روی تمام نقاط `curve` برگشتی، فیلد `trade` باید `null` باشد تا حجم JSON زیر ~۲۰۰ کیلوبایت بماند.
   - وقتی `lockboxEnabled: true` و `revealLockbox: false` است، هیچ معامله یا آماری از ۲۰٪ پایانی (`vaultPool`) به جز شمارش کلی `vaultCount` و `purgedCount` در `activeRunSpanInfo` نباید در پاسخ باشد.
5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل جدید فرانت: `Pro-Charts/frontend/src/flagpro/__tests__/runAnalyticsServerCore.test.ts` — تست برابری دقیق `kpis` و `stagnationStats` خروجی `computeRunOverview` با محاسبهٔ مستقیم `FlagProDashboardApp` (هم با `lockboxEnabled: false` و هم `true` + تست `slimEquityCurve` روی منحنی ۱۰,۰۰۰ نقطه‌ای که نقاط اول/آخر و قلهٔ `equityDdPct` را دقیق حفظ می‌کند و `trade === null` دارد).
   - فایل جدید بک‌اند: `Pro-Charts/backend/tests/test_run_analytics_sidecar.py` — ذخیرهٔ یک اجرای بک‌تست در `tmp_path`، فراخوانی `POST /api/backtest/runs/{id}/analytics/overview`، بررسی `200`، صحت `kpis.totalTrades`، نبود فیلد `trades` خام در پاسخ، و `404` پس از حذف اجرا.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/runAnalyticsServerCore.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_run_analytics_sidecar.py backend\tests\test_backtest_api.py -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-42`.

---

### N-43 — اندپوینت‌های سروری تب‌های جدولی (`tab`)، ژورنال صفحه‌بندی‌شده (`journal`)، خروجی `CSV` و واکشی انتخابی معامله برای چارت (`inspect-trades`)

1. **هدف و علت ریشه‌ای:** تب‌های عملکرد، بهینه‌سازی و پایش (`kings`, `reaction`, `scaleout`, `sl_battle`, `timeframes`, `weekly`, `journal`) و دکمهٔ نمایش روی چارت (`👁️`) نباید نیاز به کل معاملات در مرورگر داشته باشند؛ هر تب فقط خروجی جدول خودش و ژورنال فقط صفحهٔ فعلی (`100` ردیف) یا معاملات انتخاب‌شده را از سایدکار می‌گیرد.
2. **محل دقیق در کد:**
   - `Pro-Charts/frontend/src/flagpro/server/runAnalyticsServerCore.ts` (افزودن ۴ هندلر جدید)
   - `Pro-Charts/frontend/scripts/runAnalyticsSidecar.mjs` (روت‌های HTTP متناظر)
   - `Pro-Charts/backend/backtest_api.py` (۴ اندپوینت زیر `/api/backtest/runs/{run_id}/analytics/...`)
   - مراجع فرمول‌های موجود (فقط فراخوانی، بدون کپی منطق): `nodeTypeTable.ts` (`buildNodeTypeTable`, `buildTimeframeSummary`)، `mouthDpTable.ts` (`buildMouthDpTable`)، `reactionTable.ts` (`buildReactionTable`)، `analyticsEngine.ts` (`buildFourSlModeBattle`, `buildScaleOutComparison`, `buildPeriodBreakdowns`, `computeWeeklyStats`)، `FlagProDashboardApp.tsx` (`buildDashboardJournalCsv` خط ۵۷۵، `toInspectableBacktestTrade` خط ۶۷۷).
3. **تغییر دقیق موردنیاز:**
   - توابع مشترک ساخت CSV و تبدیل معاملهٔ قابل‌بازرسی (`buildDashboardJournalCsv`, `buildJournalCsvRows`, `toInspectableBacktestTrade`) را در یک ماژول خالص کوچک `dashboard/journalExportUtils.ts` استخراج و از `FlagProDashboardApp.tsx` re-export کن تا هم فرانت زنده و هم سایدکار بک‌اند بدون ایمپورت React از آن استفاده کنند.
   - در `runAnalyticsServerCore.ts` و `backtest_api.py` این ۴ اندپوینت را اضافه کن:
     1. `POST /api/backtest/runs/{run_id}/analytics/tab` با بدنهٔ `{ tab: 'kings' | 'reaction' | 'scaleout' | 'sl_battle' | 'timeframes' | 'weekly', commonParams, kingsOpts?: { grouping, tfFilter, minSample, tablesUseActiveFilter, riskThresholds }, reactionSlMode?: StopLossMode }`:
        - برای `kings`: `{ rawCount, activeCount, tfSummary, nodeTypeRows, mouthDpRows }`
        - برای `reaction`: `{ reactionTable }`
        - برای `scaleout`: `{ scaleOutRows }`
        - برای `sl_battle`: `{ slBattle }` (منحنی هر یک از ۴ مدل استاپ با `slimEquityCurve(..., 1500)` سبک شود)
        - برای `timeframes`: `{ breakdowns }`
        - برای `weekly`: `{ byWeek: breakdowns.byWeek, weeklyStats: computeWeeklyStats(sim.evaluatedTrades, minTimeMs, maxTimeMs) }`
     2. `POST /api/backtest/runs/{run_id}/analytics/journal` با بدنهٔ `{ commonParams, search, tfFilter, ruleFilter, outcomeFilter, sort?: TableSortState, page: number, pageSize: number }` (سقف `pageSize = 500`، پیش‌فرض `100`):
        - فیلتر و سورت دقیقاً مطابق `FlagProDashboardApp.tsx` خطوط ۱۷۵۳ تا ۱۷۸۶ و `DashboardMonitoringTabs.tsx` خطوط ۳۴۷ تا ۳۶۰ انجام شود.
        - خروجی: `{ rows: pageSlice, page, pageSize, totalPages, totals: { count, sumR, netMoney }, availableRuleLabels }` (در هر آیتم `rows` برای سبک شدن، از `row.setup` فیلد سنگین `slModes` غیرفعال را حذف نکن اگر نمایش `mfe` نیاز دارد، چون ۱۰۰ ردیف فقط ~۵۰۰ کیلوبایت است و کامل بودنش جلوی هر باگی را می‌گیرد).
     3. `POST /api/backtest/runs/{run_id}/analytics/csv` با بدنهٔ `{ commonParams }`:
        - رشتهٔ UTF-8 خروجی `buildDashboardJournalCsv` را با `Content-Type: text/csv; charset=utf-8` استریم کند.
     4. `POST /api/backtest/runs/{run_id}/analytics/inspect-trades` با بدنهٔ `{ commonParams, mode: 'by_ids' | 'journal_filtered', tradeIds?: string[], journalFilter?: {...}, slModeArg?: StopLossMode, exitModelArg?: ExitStrategyModel, limit?: number }` (سقف ایمن پیش‌فرض `1000` معامله برای ارسال به چارت):
        - فقط معاملات منطبق را با `toInspectableBacktestTrade` آماده کند و `{ symbol, trades, totalMatched, truncated }` برگرداند؛ اگر `lockboxEnabled === true && !allowVaultIds` بود، فقط از `unmaskedDevPool` بخواند تا معاملهٔ صندوق ۲۰٪ لو نرود (برای دکمهٔ پیش‌نمایش صندوق پس از افشا، پرچم صریح `includeRevealedVault: true` مجاز است).
4. **مراقب باش خراب نشود (دام‌ها):**
   - با استخراج `buildJournalCsvRows` و `buildDashboardJournalCsv` به `journalExportUtils.ts`، حتماً re-export در `FlagProDashboardApp.tsx` بماند و اگر `docs/data-map/risk-pips.md` یا فایل دیگری به آن اشاره دارد با `node scripts/dataMapCheck.mjs` چک و در صورت لزوم به‌روز شود.
   - جمع کل ژورنال (`totals.count`, `totals.sumR`, `totals.netMoney`) باید روی **کل ردیف‌های فیلترشده** حساب شود، نه فقط ۱۰۰ ردیف صفحهٔ جاری!
5. **تست TDD (اول قرمز، بعد سبز):**
   - در `runAnalyticsServerCore.test.ts` و `test_run_analytics_sidecar.py`:
     - تست تب `kings` با تغییر `grouping` (`exact` در برابر `tf_role_family`) و `tablesUseActiveFilter`.
     - تست صفحه‌بندی `journal` با ۲۵۰ معامله (`pageSize=100` → صفحه ۰ و ۱ صدتایی، صفحه ۲ پنجاه‌تایی، `totals.count === 250`).
     - تست `inspect-trades` با ۲ شناسهٔ خاص و بررسی مسدود بودن شناسهٔ داخل ۲۰٪ پایانی وقتی `includeRevealedVault: false` است.
     - تست خروجی `csv`.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/runAnalyticsServerCore.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_run_analytics_sidecar.py -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-43`.

---

### N-44 — سوئیچ داشبورد اصلی (`FlagProDashboardApp`، `NodeTypeTableView`، `DashboardMonitoringTabs`) به حالت سروری برای `dataSource.kind === 'run'`

1. **هدف و علت ریشه‌ای:** در حال حاضر `FlagProDashboardApp.tsx` هنگام انتخاب بک‌تست ذخیره‌شده تابع `backtestApi.getRun(runId)` را صدا می‌زند و کل ده‌ها هزار معامله را وارد حافظهٔ مرورگر می‌کند. در این تسک، بارگذاری اولیهٔ `run` و تب‌های نمایشی (`equity`, `kings`, `reaction`, `scaleout`, `sl_battle`, `timeframes`, `weekly`, `journal`) به اندپوینت‌های سبک `N-42`/`N-43` وصل می‌شوند تا صفحه زیر یک ثانیه باز شود.
2. **محل دقیق در کد:**
   - فایل جدید کلاینت API: `Pro-Charts/frontend/src/flagpro/dashboard/runAnalyticsApi.ts`
   - `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (بخش `reloadFromDatabase` خطوط ۱۰۵۸ تا ۱۱۴۲، مموهای خطوط ۱۳۲۰ تا ۱۷۸۸، هندلرهای `handleExportCsv` خط ۱۷۲۵، `handlePreviewTradeIdsOnChart` خط ۱۵۱۹، `onInspectTrade` خط ۲۴۱۰)
   - `Pro-Charts/frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` (خطوط ۱۶ تا ۱۶۰: پشتیبانی از `tfSummaryOverride` و کال‌بک کنترل‌شدهٔ `grouping` / `tfFilter` در حالت سروری)
   - `Pro-Charts/frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` (خطوط ۱۰ تا ۸۶: عبور دادن پراپ‌های اختیاری حالت سروری به `NodeTypeTableView`)
   - `Pro-Charts/frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` (خطوط ۲۲ تا ۹۰ و ۲۴۰ تا ۵۷۰: پشتیبانی از `journalTotalsOverride`، کنترل صفحه‌بندی `page / totalPages / onPageChange` و محاسبهٔ `weeklyStats` سروری)
3. **تغییر دقیق موردنیاز:**
   - در `runAnalyticsApi.ts`: متدهای تایپ‌شده `fetchRunOverview`, `fetchRunTab`, `fetchRunJournal`, `downloadRunCsv`, `fetchInspectTrades` با پشتیبانی از `AbortSignal`.
   - در `FlagProDashboardApp.tsx`:
     - یک فلگ روشن `const isRemoteRunMode = dataSource.kind === 'run';` تعریف کن. *(نکتهٔ موقت برای سازگاری تدریجی تا تسک‌های `N-45`..`N-47`: فقط اگر کاربر وارد تب‌های `analyzer`، `validation`، `truth_scan`، `monthly_screener` یا `pattern_lab` شد که هنوز در این تسک مهاجرت نکرده‌اند، به شکل تنبل `ensureRunTradesLoaded()` را صدا بزن؛ در تسک‌های `N-45` تا `N-47` این fallback تنبل هم یک‌به‌یک حذف می‌شود تا هیچ تبی در هیچ مرحله‌ای شکسته نماند!)*
     - در `reloadFromDatabase`: وقتی `dataSource.kind === 'run'` است، به‌جای دانلود معاملات با `backtestApi.getRun(runId)`، خلاصهٔ اجرا (`getRun(runId, { includeCarry: false, includeTrades: false })`) و `runAnalyticsApi.fetchRunOverview(runId, ...)` را موازی بگیر، یک اسنپ‌شات سبک بدون معاملات (`trades: []`, `allEvaluatedTrades: []`, ولی با `symbol`, `digits`, `pointSize`, `pipSize`, `minTimeMs`, `maxTimeMs`, `activeSettings`) بساز و `kpis`، `curve`، `stagnationStats`، `rawPoolCount`، `activeSetupsCount`، `activeRunSpanInfo` را از پاسخ سرور نمایش بده.
     - هر تغییر در پارامترهای مالی (`moneyCfg`)، سبد (`analyzerFilter`, `basketOverrideMode`)، `lockboxEnabled` یا `activeTab` در حالت `isRemoteRunMode` با `AbortController` و اسپینر `useDashboardBusy` درخواست جدید به `fetchRunOverview` / `fetchRunTab` / `fetchRunJournal` بزند.
     - در ژورنال حالت `isRemoteRunMode`، نوار صفحه‌بندی (`صفحه X از Y`، دکمهٔ قبلی/بعدی، ۱۰۰ ردیف در صفحه) نمایش داده شود و `handleExportCsv` از `downloadRunCsv` استفاده کند؛ دکمه‌های چارت عادی/ریپلی و `handlePreviewTradeIdsOnChart` هم از `fetchInspectTrades` استفاده کنند.
   - در حالت `dataSource.kind === 'live'`: تمام مسیر فعلی بدون کوچک‌ترین تغییر کار کند.
4. **مراقب باش خراب نشود (دام‌ها):**
   - هرگز متغیرهای رصدشده توسط `docs/data-map/*.md` در `FlagProDashboardApp.tsx` را حذف نکن (آن‌ها برای حالت `live` سر جایشان می‌مانند).
   - هنگام تغییر سریع عدد لات یا موجودی اولیه توسط کاربر در نوار بالا، درخواست قبلی را با `AbortController` لغو کن و ۲۰۰ میلی‌ثانیه debounce بگذار تا سرور بمباران نشود.
   - طبق قانون ۹ `GEMINI.md`، کلیک روی سوییچ تب یا تغییر صفحهٔ ژورنال یا دکمهٔ خروجی CSV / چارت باید بلافاصله وضعیت لودینگ نشان دهد.
5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل جدید: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardRemoteRunMode.test.tsx` — ماک کردن `fetch`، باز کردن داشبورد با `localStorage` روی `{ kind: 'run', runId: 'r_2y' }` در تب `kings` و سپس `journal` و `equity`:
     - اثبات اینکه **هیچ درخواستی** به `/trades/page/` یا `/runs/r_2y` با `include_trades=true` ارسال نمی‌شود!
     - اثبات نمایش درست KPIهای برگشتی از `/analytics/overview`، جدول گره‌ها از `/analytics/tab` و صفحه‌بندی ژورنال از `/analytics/journal`.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/dashboardRemoteRunMode.test.tsx src/flagpro/__tests__/dashboardSource.test.ts src/flagpro/__tests__/dashboardBasketSync.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs` · `npm run build`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-44`.

---

### N-45 — انتقال محاسبات تب «سبد استراتژی و فیلتر دستی» (`BacktestAnalyzerView`) به بک‌اند در حالت `run`

1. **هدف و علت ریشه‌ای:** تب پیش‌فرض داشبورد (`analyzer`) هم‌اکنون در `BacktestAnalyzerView.tsx` چهار محاسبهٔ سنگین (`baseReport`, `baseSim`, `filteredSim`, `filteredReport`) و بهینه‌ساز هوشمند (`extractStrategyCategories` و `unifyBasketWithBestModels`) را روی کل معاملات خام در مرورگر اجرا می‌کند. با انتقال این محاسبات به سایدکار بک‌اند برای حالت `run`، حتی باز کردن تب اول داشبورد روی بک‌تست ۲ ساله هم بدون دانلود هیچ معامله‌ای انجام می‌شود.
2. **محل دقیق در کد:**
   - `Pro-Charts/frontend/src/flagpro/server/runAnalyticsServerCore.ts` و `scripts/runAnalyticsSidecar.mjs`
   - `Pro-Charts/backend/backtest_api.py` (اندپوینت‌های `POST /api/backtest/runs/{run_id}/analytics/analyzer`، `POST .../analyzer/optimize` و `POST .../analyzer/unify`)
   - `Pro-Charts/frontend/src/flagpro/dashboard/runAnalyticsApi.ts`
   - `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` (خطوط ۷۳ تا ۱۰۷ پراپ‌ها، خطوط ۱۱۳۵ تا ۱۱۹۶ مموهای `baseReport`/`baseSim`/`filteredSim`/`filteredReport`، بخش بهینه‌ساز هوشمند و `handleUnifyBasket` خط ۱۲۹۶)
   - `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (حذف `analyzer` از fallback تنبل `ensureRunTradesLoaded` و پاس دادن `remoteRunId`)
3. **تغییر دقیق موردنیاز:**
   - در سایدکار بک‌اند ۳ عملیات روی کش اجرای ذخیره‌شده اضافه کن:
     1. `analyzer` (پیش‌نمایش زندهٔ فیلتر دستی): ورودی `{ commonParams, grouping, minSample, activePreviewFilter, lockedZoneScope }` → در سرور `filterRawSetupsByLockedScope`، `computePortfolioSimulation` پایه و فیلترشده، و `analyzeBacktestRun` پایه و فیلترشده را اجرا کند و `{ baseReport, filteredReport, baseKpis, filteredKpis, baseCurve: slimEquityCurve(...), filteredCurve: slimEquityCurve(...), zoneRows }` برگرداند (در `AnalyzerReport` اگر لیست خام معاملات داخل آبجکت هست، فقط فیلدهای خلاصهٔ موردنیاز UI فرستاده شود).
     2. `analyzer/optimize` (بهینه‌ساز هوشمند ۷۰/۳۰ چهار مدل استاپ): اجرای همان تابع `extractStrategyCategories` از `backtestAnalyzer.ts` روی پولِ مجاز (با رعایت `lockboxEnabled` یعنی فقط ۸۰٪ اول وقتی قفل ۲۰٪ روشن است!) و برگرداندن دسته‌ها و قوانین پیشنهادی.
     3. `analyzer/unify`: اجرای `unifyBasketWithBestModels` روی سرور و برگرداندن نتیجهٔ ادغام.
   - در `BacktestAnalyzerView.tsx`: پراپ اختیاری `remoteRunId?: string | null` و `lockboxEnabled?: boolean` اضافه کن؛ وقتی `remoteRunId` ست است، به‌جای `useMemo` روی `trades`/`rawSetups` محلی، از استیت سروری (با لودینگ `useDashboardBusy` و debounce ۲۰۰ms روی تغییر تیک ساعت/تایم‌فریم/ناحیه) بخواند؛ وقتی `remoteRunId` خالی است (چارت زنده)، دقیقاً مسیر محلی فعلی اجرا شود.
4. **مراقب باش خراب نشود (دام‌ها):**
   - وقتی `lockboxEnabled === true` است، بهینه‌ساز هوشمند در سرور هم **فقط** باید روی `devPool` (۸۰٪ اول پالایش‌شده) اجرا شود و هرگز به ۲۰٪ پایانی دسترسی نداشته باشد (قانون ۸).
   - تست‌های موجود `analyzerSelection.test.ts` و `manualBasketWorkbenchUi.test.ts` که بدون `remoteRunId` کامپوننت را تست می‌کنند باید ۱۰۰٪ بدون تغییر سبز بمانند.
5. **تست TDD (اول قرمز، بعد سبز):**
   - در `runAnalyticsServerCore.test.ts`: تست برابری خروجی `analyzer`، `analyzer/optimize` و `analyzer/unify` با فراخوانی مستقیم توابع `backtestAnalyzer.ts`.
   - در `dashboardRemoteRunMode.test.tsx`: باز کردن داشبورد روی تب پیش‌فرض `analyzer` با `runId` و اثبات اینکه هیچ معاملهٔ خامی دانلود نمی‌شود و تیک زدن یک ناحیه درخواست `/analytics/analyzer` می‌فرستد و KPI فیلترشده را آپدیت می‌کند.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/dashboardRemoteRunMode.test.tsx src/flagpro/__tests__/analyzerSelection.test.ts src/flagpro/__tests__/manualBasketWorkbenchUi.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_run_analytics_sidecar.py -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-45`.

---

### N-46 — انتقال جاب‌های سنگین پژوهشی (`Validation` چکاپ ۴گانه، `TruthScan`، `MonthlyScreener`) به `worker_threads` بک‌اند با پیشرفت و لغو

1. **هدف و علت ریشه‌ای:** سه تب سنگین پژوهشی (`validation`, `truth_scan`, `monthly_screener`) در حال حاضر کل معاملات را در مرورگر کپی می‌کنند و چند Web Worker در تب مرورگر بالا می‌آورند. با انتقال اجرای آن‌ها به `node:worker_threads` داخل سایدکار بک‌اند برای حالت `run`، هم مرورگر هیچ معامله‌ای دانلود نمی‌کند و هم از تمام توان CPU سرور بدون قفل شدن مرورگر استفاده می‌شود.
2. **محل دقیق در کد:**
   - فایل جدید مدیر جاب در سایدکار: `Pro-Charts/frontend/src/flagpro/server/runResearchJobsServer.ts`
   - `Pro-Charts/frontend/scripts/runAnalyticsSidecar.mjs` (باندل کردن `validation.worker.ts` برای `node:worker_threads` عین شیم `runBacktestHeadless.mjs` خطوط ۱۷ تا ۵۹ + روت‌های `/jobs/start`, `/jobs/:jobId`, `/jobs/:jobId/cancel`)
   - `Pro-Charts/backend/backtest_api.py` (پروکسی روت‌های `POST /api/backtest/runs/{run_id}/jobs/start`، `GET /api/backtest/jobs/{job_id}`، `POST /api/backtest/jobs/{job_id}/cancel` و `POST /api/backtest/runs/{run_id}/analytics/monthly-screener-vault`)
   - `Pro-Charts/frontend/src/flagpro/dashboard/runAnalyticsApi.ts` (کلاینت اجرای جاب با پولینگ پیشرفت هر ۳۵۰ms + لغو)
   - `Pro-Charts/frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`، `DashboardTruthScanTab.tsx`، `DashboardMonthlyScreenerTab.tsx` و `NodeInspectorModal.tsx` (در حالت `remoteRunId`، صدا زدن جاب بک‌اند به‌جای ورکر مرورگر؛ و برای `NodeInspectorModal` یک اندپوینت سبک `POST .../analytics/node-inspect` که آمار تک‌گره را بدون نیاز به `pool` در مرورگر برمی‌گرداند)
   - `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (حذف این ۳ تب از fallback تنبل)
3. **تغییر دقیق موردنیاز:**
   - در `runResearchJobsServer.ts`:
     - پشتیبانی از ۴ نوع جاب روی `runId` کش‌شده در سرور:
       1. `validation_checkup`: اجرای همان `runValidationCheckupTask` (`validationWorkerClient.ts` خط ۱۶۱) با `workerFactory` متکی بر `node:worker_threads` روی پولِ مجاز (با اعمال `lockboxEnabled` و `excludeH4Plus`). قبل از ارسال نتیجهٔ نهایی به کلاینت، در آرایه‌های درونی `wf` و `cpcv` اگر `evaluatedTrades` پرحجم وجود دارد که UI فقط طول یا خلاصه‌اش را می‌خواند، چک کن کدام فیلدها در `DashboardValidationTab.tsx` واقعاً خوانده می‌شوند و آرایه‌های غیرضروری `setup.slModes` را سبک کن تا پاسخ زیر چند مگابایت بماند.
       2. `truth_audit` / `sub_chains` / `contextual_discovery`: اجرای همان `executeTruthTaskCore` در `worker_threads` و برگرداندن نتیجه (توجه: آرایهٔ `tradeIds` هر ردیف نگه داشته شود تا دکمهٔ پیش‌نمایش روی چارت `👁️` با `/inspect-trades` کار کند!).
       3. `monthly_screener`: اجرای `screenMonthlyZonesAndChains` روی ۸۰٪ اول پالایش‌شده (`prepareMonthlyScreenerSplit`) در `worker_threads` با گزارش درصد پیشرفت زنده.
     - اندپوینت جداگانهٔ ارزیابی یک‌بارهٔ صندوق ۲۰٪ غربال‌گر ماهانه: `POST /api/backtest/runs/{run_id}/analytics/monthly-screener-vault` که **فقط** قوانین تیک‌خوردهٔ کاربر را روی ۲۰٪ پایانی با `evaluateMonthlyScreenerVault` می‌سنجد و گزارش خلاصه + `tradeIds` را برمی‌گرداند (در فرانت هم دقیقاً مثل قبل `recordVaultExposure` صدا زده می‌شود).
     - لغو جاب (`/jobs/{job_id}/cancel`) بلافاصله `worker.terminate()` را روی `worker_threads` مربوطه صدا بزند و حافظه را آزاد کند.
4. **مراقب باش خراب نشود (دام‌ها):**
   - **قانون ۸ (ضدنشت مطلق):** جاب `monthly_screener` هرگز نباید `vaultPool` را در خروجی بفرستد؛ ارزیابی ۲۰٪ فقط از مسیر صریح `monthly-screener-vault` انجام شود و در فرانت حتماً `recordVaultExposure` ثبت گردد.
   - **قانون ۹ (لودینگ و لغو):** هنگام اجرای جاب سروری، اورلی `useDashboardBusy` با درصد پیشرفت واقعی (`pct` و `detailFa` برگشتی از `/jobs/{job_id}`) و دکمهٔ «لغو عملیات» متصل به `/cancel` فعال باشد.
   - در حالت `dataSource.kind === 'live'`، هر سه تب همچنان با Web Worker مرورگر کار کنند تا هیچ تستی نشکند.
5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل جدید بک‌اند/یکپارچه: `Pro-Charts/backend/tests/test_run_research_jobs.py` — شروع جاب `monthly_screener` و `truth_audit` روی اجرای ذخیره‌شده در `tmp_path`، پولینگ تا `status == 'completed'`، بررسی خروجی و تست `cancel` روی جاب در حال اجرا.
   - فایل تست فرانت: `Pro-Charts/frontend/src/flagpro/__tests__/remoteResearchTabs.test.tsx` — رندر تب `monthly_screener` و `truth_scan` با `remoteRunId` و `pool={[]}`، کلیک روی دکمهٔ اجرا، مشاهدهٔ لودینگ و نمایش ردیف‌های برگشتی سرور + کلیک روی `👁️` که `onPreviewTradesOnChart(tradeIds)` را صدا می‌زند.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/remoteResearchTabs.test.tsx src/flagpro/__tests__/monthlyScreenerTabUi.test.tsx src/flagpro/__tests__/truthScanStandaloneTab.test.ts src/flagpro/__tests__/validationFourPillarUi.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_run_research_jobs.py -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-46`.

---

### N-47 — اتصال تب «کشف الگو و ساخت سبد» (`PatternLab`) در داشبورد به اجرای سروری بدون دانلود `devTrades` / `vaultRows`

1. **هدف و علت ریشه‌ای:** آخرین تبی که هنوز باعث دانلود کل معاملات اجرای ذخیره‌شده به مرورگر می‌شود، تب `pattern_lab` است (`FlagProDashboardApp.tsx` خطوط ۸۳۵ تا ۸۵۰ و ۲۱۴۳ تا ۲۱۸۰ که `labData` را از `rawSnapshot.allEvaluatedTrades` می‌سازد). با انتقال بررسی صلاحیت منبع (`buildLabSource`)، اجرای پژوهش (`research`) و ارزیابی یک‌بارهٔ صندوق ۲۰٪ (`evaluateFinalVault`) به سایدکار بک‌اند، دیگر **هیچ تبی در کل داشبورد** آرایهٔ خام معاملات بک‌تست را به مرورگر نمی‌آورد.
2. **محل دقیق در کد:**
   - `Pro-Charts/frontend/src/flagpro/server/runResearchJobsServer.ts` و `runAnalyticsServerCore.ts`
   - `Pro-Charts/frontend/scripts/runAnalyticsSidecar.mjs` (باندل کردن `patternLab.worker.ts` برای `node:worker_threads` عین `scripts/runPatternLabHeadless.mjs` خطوط ۴۶ تا ۷۷)
   - `Pro-Charts/backend/backtest_api.py` (روت‌های `GET /api/backtest/runs/{run_id}/analytics/pattern-lab-source`، جاب `pattern_lab_research` با ذخیرهٔ چک‌پوینت مستقیم در `flagpro_service`، و `POST /api/backtest/runs/{run_id}/analytics/pattern-lab-vault`)
   - `Pro-Charts/frontend/src/flagpro/dashboard/patternLab/usePatternLab.ts` و `PatternLabWorkspace.tsx` (پشتیبانی از حالت اجرای سروری وقتی `devTrades` خالی است ولی `remoteRunId` وجود دارد)
   - `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (حذف کامل fallback تنبل دانلود معاملات خام در حالت `dataSource.kind === 'run'`!)
3. **تغییر دقیق موردنیاز:**
   - اندپوینت `GET /api/backtest/runs/{run_id}/analytics/pattern-lab-source`: در سایدکار `splitPatternLabDataset` و `buildLabSource` را روی اجرای کش‌شده اجرا کند و خروجی سبک `{ cutoffMs, exclusiveEndMs, devCount, vaultCount, check: { ...labSourceResult, run: null, rawSnapshot: null } }` را بدون آرایهٔ معاملات برگرداند.
   - جاب سروری `pattern_lab_research`: دقیقاً مثل `headlessPatternLab.ts` پژوهش را فقط روی `devDataset.rows` اجرا کند، واحدهای کامل‌شده (`unit`) و نتیجهٔ نهایی (`finalize`) را در جداول موجود `flagpro_pattern_lab_runs` و `flagpro_pattern_lab_checkpoints` ذخیره کند (با قابلیت `Pause` / `Resume` / `Cancel`) و پیشرفت را از `/jobs/{job_id}` گزارش دهد.
   - اندپوینت `POST /api/backtest/runs/{run_id}/analytics/pattern-lab-vault`: فقط هنگام کلیک صریح کاربر روی ارزیابی نهایی صندوق ۲۰٪، تابع `evaluateFinalVault` (`patternLab/finalEvaluation.ts`) را در سرور روی نتیجهٔ منجمدشده و `vaultRows` اجرا کند و گزارش ۵وضعیتی نهایی را برگرداند (در کلاینت هم بلافاصله `recordVaultExposure` ثبت شود).
   - در `FlagProDashboardApp.tsx`: کل دانلود معاملات خام برای `dataSource.kind === 'run'` حذف شود تا حافظهٔ مرورگر روی بک‌تست ۲ یا ۵ ساله عملاً ثابت و سبک بماند.
4. **مراقب باش خراب نشود (دام‌ها):**
   - تست‌های ۵۸ کارت `F-10` (`patternLab*.test.ts` و `patternLab*.test.tsx`) که `devTrades` و `readVaultTrades` را مستقیم در حافظه به `PatternLabWorkspace` پاس می‌دهند باید ۱۰۰٪ بدون تغییر سبز بمانند (`remoteRunId` یک مسیر جایگزین تمیز کنار `devTrades` است، نه شکنندهٔ قرارداد تست‌های واحد!).
   - در ذخیرهٔ نتیجه در SQLite هرگز فیلدهای با پیشوند `vault`, `finalResult`, `exposure`, `lockbox` وارد `result_json` نشوند (`_lab_json` در `flagpro_service.py` خط ۱۲۰۱ آن‌ها را رد می‌کند).
5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل جدید: `Pro-Charts/frontend/src/flagpro/__tests__/patternLabServerExecution.test.tsx` — باز کردن `PatternLabWorkspace` با `remoteRunId` و `devTrades={[]}`، اجرای کشف سروری، مشاهدهٔ پیشرفت و نتیجه، و تست ارزیابی صندوق ۲۰٪ از مسیر سروری + ثبت `exposure`.
   - در `dashboardRemoteRunMode.test.tsx`: تست گشت‌وگذار بین همهٔ تب‌ها (`analyzer`, `kings`, `equity`, `journal`, `validation`, `truth_scan`, `monthly_screener`, `pattern_lab`) روی اجرای ذخیره‌شده و اثبات اینکه در هیچ نقطه‌ای کل معاملات خام دانلود نمی‌شوند.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/patternLabServerExecution.test.tsx src/flagpro/__tests__/patternLabAcceptance.test.ts src/flagpro/__tests__/patternLabRemoteLoad.test.tsx src/flagpro/__tests__/dashboardRemoteRunMode.test.tsx` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs` · `npm run build`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و علامت‌زدن `N-47`.

---

### N-48 — انتقال خودِ اجرای بک‌تست عمیق (`Walk-Forward`) از Web Worker مرورگر به بک‌اند (اجرای پس‌زمینهٔ واقعی)

1. **هدف و علت ریشه‌ای:** در حال حاضر وقتی کاربر در `BacktestPanel.tsx` دکمهٔ «شروع اجرای بک‌تست عمیق» را می‌زند، مرورگر میلیون‌ها کندل ۱ دقیقه را صفحه به صفحه از بک‌اند دانلود می‌کند و در Web Workerهای تب مرورگر شبیه‌سازی می‌کند (که رم مرورگر را پر می‌کند و با بستن تب متوقف می‌شود). چون موتور `headlessRunner.ts` از قبل وجود دارد، اجرای خودِ بک‌تست هم باید مستقیم در سایدکار `Node.js` بک‌اند با `worker_threads` انجام شود و UI فقط وضعیت پیشرفت، توقف موقت (`Pause`)، ادامه (`Resume`) و لغو (`Cancel`) را کنترل کند.
2. **محل دقیق در کد:**
   - `Pro-Charts/frontend/src/flagpro/backtest/headlessRunner.ts` (استفاده از هستهٔ موجود `executeHeadlessBacktest`)
   - `Pro-Charts/frontend/src/flagpro/server/backtestExecutionServer.ts` (فایل جدید مدیر اجرای بک‌تست در سایدکار با باندل `backtest.worker.ts`)
   - `Pro-Charts/frontend/scripts/runAnalyticsSidecar.mjs` (باندل `backtest.worker.ts` و روت‌های `/backtest-exec/start`, `/backtest-exec/status`, `/backtest-exec/pause`, `/backtest-exec/cancel`)
   - `Pro-Charts/backend/backtest_api.py` (۴ اندپوینت زیر `/api/backtest/exec/...`)
   - `Pro-Charts/frontend/src/flagpro/backtest/backtestApi.ts` (متدهای `startServerRun`, `getServerRunProgress`, `pauseServerRun`, `cancelServerRun`)
   - `Pro-Charts/frontend/src/flagpro/dashboard/BacktestPanel.tsx` (خطوط ۵۸۳ تا ۷۹۰: اتصال `handleStartRun`، `handlePauseRun` و `handleCancelRun` به اجرای بک‌اند و نمایش درصد پیشرفت زنده با پولینگ ۱ ثانیه‌ای؛ حتی اگر صفحه رفرش یا بسته و باز شود، نوار پیشرفت خودکار به اجرای فعال در بک‌اند وصل می‌شود!)
3. **تغییر دقیق موردنیاز:**
   - در `backtestExecutionServer.ts`:
     - یک اجرای فعال در هر لحظه را با `AbortController` و همان `runChunkedBacktest` (`chunkedRunner.ts` خط ۲۱۸) و `NodeWorker` روی `backtest.worker.ts` مدیریت کند.
     - کندل‌های `1m` را مستقیم روی لوکال از بک‌اند پایتون (یا مستقیم در حافظه بدون عبور از مرورگر) بخواند و تکه‌ها را مثل قبل در SQLite ذخیره کند تا مکانیزم `Pause / Resume` و چک اثرانگشت `K-03` ۱۰۰٪ دست‌نخورده بماند.
     - وضعیت لحظه‌ای (`running`, `runId`, `symbol`, `chunkProgress`, `startedAtMs`, `stoppingMode`, `error`) را از `/backtest-exec/status` برگرداند.
   - در `BacktestPanel.tsx`:
     - کلیک روی «شروع اجرای بک‌تست عمیق» یا «ادامه (Resume)» مشخصات `spec` و `engineSettings` را به `backtestApi.startServerRun` بفرستد و با پولینگ ۱ ثانیه‌ای `chunkProgress` و `elapsedSec` را آپدیت کند.
     - در `useEffect` اولیهٔ مانت شدن `BacktestPanel`، وضعیت `/backtest-exec/status` را چک کند؛ اگر بک‌تستی از قبل در بک‌اند در حال اجرا بود، خودکار دکمه‌های `Pause` / `Cancel` و نوار پیشرفت زنده را به آن وصل کند!
4. **مراقب باش خراب نشود (دام‌ها):**
   - قوانین `K-01` (دنبال کردن معاملات باز در مرز تکه)، `K-02` (`nodeCarry` + `htfCarry`) و `K-03` (قفل `engineVersion`، `settingsFingerprint` و `chunkDays` هنگام `Resume`) باید دست‌نخورده از طریق همان `runChunkedBacktest` اجرا شوند؛ هیچ موتور دومی ننویس!
   - دستور CLI قبلی `npm run backtest:cli` باید همچنان مستقل و بدون شکست کار کند.
   - تست‌های موجود `dashboardBacktestPanel.test.ts`، `backtestChunked.test.ts` و `backtestResumeCheck.test.ts` باید سبز بمانند.
5. **تست TDD (اول قرمز، بعد سبز):**
   - فایل جدید: `Pro-Charts/backend/tests/test_server_backtest_exec.py` — وارد کردن دیتای ۱ دقیقهٔ کوچک در `BacktestStore(tmp_path)`، زدن `POST /api/backtest/exec/start`، پولینگ `/status` تا اتمام، بررسی ذخیره شدن اجرا در SQLite، و تست `pause` → `resume` → `cancel`.
   - در `Pro-Charts/frontend/src/flagpro/__tests__/serverBacktestPanel.test.tsx`: تست اتصال مجدد خودکار `BacktestPanel` به اجرای فعال بک‌اند پس از بسته و باز شدن کامپوننت + کارکرد دکمه‌های `Pause` و دو مرحله‌ای `Cancel`.
6. **دستورات راستی‌آزمایی نهایی:**
   - از `Pro-Charts/frontend`: `npx vitest run src/flagpro/__tests__/serverBacktestPanel.test.tsx src/flagpro/__tests__/dashboardBacktestPanel.test.ts src/flagpro/__tests__/backtestChunked.test.ts src/flagpro/__tests__/headlessBacktestCli.test.ts` · `npx tsc --noEmit` · `node scripts/dataMapCheck.mjs` · `npm run build`
   - از `Pro-Charts`: `backend\.venv\Scripts\python.exe -m pytest backend\tests -q`
   - ثبت در `docs/FLAGPRO_FEATURES_LOG.md` و انتقال `N-42..N-48` (`F-12`) به بخش «انجام‌شده» در `docs/NEXT_TASKS.md`.
