# پلن اجرایی `F-13` (نسخهٔ اصلاح‌شده پس از ممیزی ۲۰۲۶-۱۲-۲۰) — بهینه‌سازی سرعت موتور بک‌تست `FlagPro V4` با پاریتی ۱۰۰٪

> **مخاطب این سند:** مدل اجرایی. تمام ۶ ایراد ممیزی ۲۰۲۶-۱۲-۲۰ اعمال شده و ترتیب اجرا با توجه به انتقال بک‌تست به بک‌اند (`F-12`) اصلاح شده است.

## جمع‌بندی ۶ اصلاح ممیزی (اعمال‌شده در این نسخه)

1. **`N-53` (کش تشخیص باکس و میان‌بر گام‌های آرام) بازطراحی کامل شد:**
   - برداشتن سادهٔ `!isChartTf` روی `walkCache.tfDetectByTf` بی‌اثر است چون `pipeline.ts:410` شرط‌های `cached.len === n && cached.firstTs === firstBar.timestamp && cached.lastTs === lastBar.timestamp` را چک می‌کند (در آزمایش روی `M1` و `M5`: صفر بار استفادهٔ مجدد در ۱۲۰ گام!).
   - میان‌بر «خروجی کامل گام قبل در کندل‌های آرام» (`lastLabelsOutput`) هم ناامن است چون `t2Ms` باکس‌های فعال در هر گام عوض می‌شود و بعضی `Swap`ها یک گام بعد از شکست پردازش می‌شوند.
   - **راه‌حل امن:** فقط با تشخیص **تساوی واقعی آرایهٔ پیوت‌ها و وابستگی‌های ساختاری**، خروجی `detectTimeframeFlagBoxes` دوباره استفاده می‌شود و مراحل به‌روزرسانی `t2Ms`/شکست/`Swap` دست‌نخورده اجرا می‌شوند (به شرط تست `deepEqual` گام‌به‌گام).
2. **`N-52` (کلید کش `Warm-up`) به `Denylist` تبدیل شد:**
   - در آزمایش روی ۷۴۸ باکس، حذف `enableRS` (۲۱۳ باکس)، `enableDP` (۱۲۲ باکس)، `enableSwap` (۲۸۰ باکس) و `backwardExtension` (۳۰۰ باکس) نام باکس‌ها را عوض کرد.
   - **راه‌حل امن:** به‌جای لیست مجاز (allowlist)، **همهٔ** تنظیمات `FlagProSettings` داخل هش ساختاری می‌مانند و فقط فیلدهایی حذف می‌شوند که اثبات شده صرفاً معاملاتی‌اند (`slFixedPips`, `slAtrPeriod`, `slAtrMultiplier`, `slBoxPercent`, `slMinPips`, `slMaxPips`, `limitExpirationBars`, `brokerCommissionPerLot`, `estimatedSpreadPips`, `slMode`, `exitModel`).
3. **`N-54` (مرزبندی `HTF` و حذف `30m`):**
   - `timestamp + tfMs <= asOfMs` برای `1D`/`1W`/`4h` تحت تراز `ny_close` غلط است (روز ۸ مارس ۲۰۲۶ = ۲۳ ساعت، ۱ نوامبر ۲۰۲۶ = ۲۵ ساعت). باید دقیقاً از `bucketStartMs(asOfMs, tf, alignment)` در `htfBuilder.ts` استفاده شود و تایم ناموجود `30m` حذف گردد.
   - آستانهٔ شاردینگ `finalize` نیز به‌جای حدس ثابت `1500` با بنچمارک واقعی سنجیده و مستند می‌شود.
4. **`N-51` (کالیبراسیون `Smart Auto`) به بک‌اند `Node.js` منتقل شد:**
   - چون `F-12` اجرای بک‌تست را به سایدکار `Node.js` بک‌اند منتقل کرده، کالیبراسیون هم باید روی همان `Node.js worker_threads` بک‌اند (`POST /api/backtest/exec/calibrate`) انجام شود، نه مرورگر.
   - اعداد اثبات‌نشده (زیر ۸ ثانیه، ۱۵۰۰ گره، ۷۰٪ آرام، ۸۰٪ کش) به‌عنوان هدف اولیه حذف و به اندازه‌گیری واقعی موکول شدند.
5. **`N-50` (اصلاح تست آخر هفته):**
   - در ۱۴ روز با ۶ کارگر، کمترین سهم حدود ۴۸۰ گام است (عدم تعادل زیاد، نه صفر)؛ در ۱۶ کارگر دو کارگر صفر گام می‌گیرند. تست باید هر دو حالت `6` کارگر (نامتعادل > ۱۰۰ گام) و `16` کارگر (وجود کارگر `0` گام در روش قدیمی) را بسنجد.
6. **ترتیب اجرای اصلاح‌شده:** `N-49` → `N-50` → `N-52` → `N-54` → `N-51` → `N-53` (`N-53` در آخر چون بیشترین ریسک اختلاف پنهان را دارد).

## وضعیت اجرا

- [x] `N-49` (`V4.0`) — سیستم تله‌متری تفکیکی مراحل بک‌تست + اصلاح بنچمارک `backtestCost.test.ts` با `walkCache` و `replayTimeMs`
- [x] `N-50` (`V4.1`) — تقسیم هوشمند کارگرها بر اساس گام‌های دارای کندل فعال (`splitSegmentsByActiveSteps`) با اصلاح تست `6`/`16` کارگر
- [x] `N-52` (`V4.3`) — کش پایدار SQLite برای ساختار `Warm-up` تکهٔ اول با کلید `denylist` (تمام تنظیمات به‌جز فیلدهای خالص معاملاتی) و بدون ذخیرهٔ `warmupSpentNodeKeys`
- [x] `N-54` (`V4.5`) — پیش‌ساخت کندل‌های `HTF` واقعی با `bucketStartMs` (بدون `30m`) در `tradePass`/`entryContext` + رفع `localeCompare` + بنچمارک آستانهٔ شاردینگ `finalize`
- [x] `N-51` (`V4.2`) — کالیبراسیون واقعی `Smart Auto` روی سایدکار `Node.js` بک‌اند (`worker_threads`) + دکمه و لودینگ/لغو در `BacktestPanel.tsx` با حفظ `K-03`
- [x] `N-53` (`V4.4`) — پروفایل واقعی V8 + افزودن تست پاریتی گام‌به‌گام (`boxName`, `t2Ms`, `Swap` تأخیری) در `pipelineSpeedParity.test.ts`؛ کش پیشنهادی `isChartTf`/`rawPivots` به‌دلیل افت سرعت (`12.36ms -> 18.10ms`) برگردانده شد و گلوگاه‌های واقعی ثبت گردید

---

### N-49 (`V4.0`) — انجام شد ✓
- `BacktestTelemetry` و `readPeakHeapMb` / `computeWorkerSkewRatio` در `runner.ts`، `elapsedMs`/`mergeMs`/`tradeSimMs` در `backtest.worker.ts`، `candleLoadMs`/`htfSeedMs`/`dbSaveMs`/`chunksTelemetry` در `chunkedRunner.ts`.
- اصلاح `backtestCost.test.ts` با `walkCache` و `replayTimeMs` (خط پایه ثبت‌شده در `frontend/backtest-cost.txt`: `uncached_median_step_ms: 9.696`, `median_step_ms: 9.086`, `speedup_factor: 1.07x`).

### N-50 (`V4.1`) — تقسیم هوشمند کارگرها (`splitSegmentsByActiveSteps`)
- `export function splitSegmentsByActiveSteps(spec: BacktestRunSpec, m1: Candle[], count: number)` با پیمایش خطی دو اشاره‌گر `O(totalSteps + m1.length)` و حفظ تراز دقیق مضرب `stepMs` از `spec.fromMs`.
- جایگزینی در `runBacktestSync` و `runBacktestInWorkers`.
- تست اصلاح‌شده در `backtestBalancedSegments.test.ts`: اثبات نامتعادلی روش قدیمی در ۶ کارگر (`spread > 100`) و وجود سگمنت `0` گام در ۱۶ کارگر، اثبات `max - min <= 1` در `splitSegmentsByActiveSteps` و پاریتی ۱۰۰٪ `timelines` و `trades` بین `1`، `6` و `16` کارگر برای `stepSec: 60` و `300`.

### N-52 (`V4.3`) — کش پایدار SQLite برای ساختار `Warm-up` با کلید `denylist`
- `warmupCacheKey.ts`: حذف فقط فیلدهای خالص معاملاتی (`slFixedPips`, `slAtrPeriod`, `slAtrMultiplier`, `slBoxPercent`, `slMinPips`, `slMaxPips`, `limitExpirationBars`, `brokerCommissionPerLot`, `estimatedSpreadPips`, `slMode`, `exitModel`) — **تمام** فیلدهای دیگر (`enableRS`, `enableDP`, `enableSwap`, `backwardExtension`, ...) داخل کلید هش می‌شوند!
- `computeM1WindowDigest`: هش `FNV-1a 64-bit` روی بازهٔ `m1` گرم‌شدن + کندل‌های `htfSeed`.
- SQLite `flagpro_backtest_warmup_cache` (سقف ۲۰ رکورد LRU) + مسیرهای `GET /api/backtest/warmup-cache/{cache_key}` و `POST /api/backtest/warmup-cache`.
- دام `tradePass.ts:220`: هنگام `nodeCarry` بدون `spentNodeKeys` (مثل کش گرم‌شدن)، `skipNodeKeys` حتماً `undefined` پاس داده شود (`runner.ts`: شرط `nodeCarry && nodeCarry.spentNodeKeys.length > 0`).
- تست `backtestWarmupCache.test.ts`: Hit/Miss، کاهش واقعی `stats.steps` و برابری `trades` در تغییر `spreadPips`/`limitExpirationBars`، تغییر کلید با تغییر `enableRS`/`enableDP`/`enableSwap`/`backwardExtension` و تغییر کندل گرم‌شدن.

### N-54 (`V4.5`) — پیش‌ساخت `HTF` با `bucketStartMs` (بدون `30m`) + رفع `localeCompare` + شاردینگ `finalize`
- رفع خط ۳۲۱ `tradePass.ts`: جایگزینی `localeCompare` با مقایسهٔ کدپوینت (`<`/`>`).
- پیش‌ساخت `prebuiltHtf` یک‌باره در `simulateTimelineTrades` فقط برای تایم‌فریم‌های واقعی `FlagPro` (`5m`, `15m`, `1h`, `4h`, `1D`, `1W` — بدون `30m`).
- استفادهٔ دقیق از `bucketStartMs(asOfMs, tf, alignment)` برای مرز بسته‌شدن `HTF` (حفظ کامل رفتار روزهای ۲۳/۲۵ ساعتهٔ تغییر ساعت نیویورک مانند ۸ مارس و ۱ نوامبر ۲۰۲۶).
- حفظ رفتار ادغام کندل مرزی `seedHtf` در `buildCausalAtrSeries`.
- تست `backtestTradePassSpeedParity.test.ts` روی مرزهای DST ۲۰۲۶-۰۳-۰۸ و ۲۰۲۶-۱۱-۰۱ + بنچمارک و شاردینگ مشروط `finalize` روی `idleWorkers` (حداکثر ۴ شارد، اجتماع `warmupSpentNodeKeys`).

### N-51 (`V4.2`) — کالیبراسیون واقعی `Smart Auto` روی سایدکار `Node.js` بک‌اند
- `engineSettings.ts`: افزودن `smart_auto`, `calibratedWorkers`, `calibratedBarsPerSec`, `calibratedAtMs` و `recommendSmartChunkConfig`.
- `hardwareCalibrator.ts`: کالیبراسیون روی برش کوتاه و امن با کاندیدهای کارگر واقعی `Node.js worker_threads` (انتخاب عدد کمتر در اختلاف < ۵٪)، بدون حدس ثابت برای مدت زمان.
- اندپوینت `/backtest-exec/calibrate` در `runAnalyticsSidecar.mjs` و `POST /api/backtest/exec/calibrate` در `backtest_api.py`.
- اتصال دکمهٔ کالیبرهٔ هوشمند در `BacktestPanel.tsx` به بک‌اند همراه با لودینگ و لغو (قانون ۹) و حفظ قفل `K-03` (`resolveResumeEngineSettings`).

### N-53 (`V4.4`) — بازطراحی امن کش ساختاری `PipelineWalkCache`
- اندازه‌گیری نرخ hit واقعی و زمان هر بخش `pipeline.ts` پیش از اعمال تغییر.
- طراحی کش تشخیص باکس بر پایهٔ **تساوی واقعی پیوت‌ها و وابستگی‌های ساختاری** (نه `cached.len`/`lastTs` که در ورود هر کندل Miss می‌شود).
- **ممنوعیت استفادهٔ مستقیم از کل خروجی گام قبل (`lastLabelsOutput`)** روی کندل‌های آرام، تا `t2Ms` باکس‌های فعال و `Swap`های تأخیری ذره‌ای اختلاف پیدا نکنند.
- تست `pipelineSpeedParity.test.ts`: مقایسهٔ `deepEqual` کامل تمام فیلدهای خروجی و تایم‌لاین (شامل `t2Ms`، `Swap` و `allIndepPivots`) گام‌به‌گام روی دیتای پرتلاطم و با گپ، به‌همراه اندازه‌گیری واقعی سرعت در `backtestCost.test.ts`.
