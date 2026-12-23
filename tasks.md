# Phase 2 Tasks — لیست تسک‌های ریز و لقمهٔ آماده (مخصوص اجرای مرحله‌به‌مرحله با مدل سبک)

**Status:** Active  
**ترتیب اجرا:** به ترتیب شماره از `P2-01` تا `P2-27` (هر تسک کاملاً مستقل، کوچک و ۱ تا ۳ فایلی است).
**قانون دائمی محل تسک‌ها:** تمام تسک‌های فاز ۲ و همهٔ تسک‌های جدید فقط در همین فایل (`Pro-Charts/tasks.md`) ثبت می‌شوند؛ `docs/NEXT_TASKS.md` صرفاً آرشیو تاریخی است.

## دستورالعمل اجباری برای مدل مجری (قبل از شروع بخوان!)
1. **در هر نوبت فقط تسک(های) خواسته‌شده را اجرا کن** و بعد از تمام شدن هر تسک تیک `- [x]` آن را در همین فایل بزن.
2. **قانون TDD اجباری:** در هر تسک **اول** فایل تست ذکرشده را بساز/به‌روز کن، با `npx vitest run` اجرایش کن و **قرمز شدنش** را ببین؛ بعد کمترین کد لازم را بزن تا **سبز** شود.
3. **قانون طلایی `dataMapCheck`:** بعد از هر تسک از پوشهٔ `D:\work\tradingview\Pro-Charts\frontend` حتماً `node scripts/dataMapCheck.mjs` و `npx tsc --noEmit` را اجرا کن (هر دو باید با کد خروج `0` تمام شوند). اگر فایل جدیدی ساختی که نام `FlagBoxItem` یا `nodeTypeKey` یا `nodeGroupKeyOf` در آن است، طبق بخش «دام‌ها»ی همان تسک ردیف مربوطه را به `Pro-Charts/docs/data-map/*.md` اضافه کن.
4. **ممنوعیت‌ها:** هرگز `git commit` یا `git push` نزن؛ به `src/__probe__.test.ts` دست نزن؛ هرگز باکس مصنوعی/جعلی نساز؛ و در تمام موتورها قانون **عدم نگاه به آینده (`No Look-Ahead`)** را رعایت کن.

---

## خلاصهٔ ۱۱ قانون مرجع مالک (منبع حقیقت فاز ۲)
1. **تایم‌فریم‌های باکس‌های مادر هدف:** `W1`، `D1`، `H4`، `H1`، `M15`.
2. **تأیید باکس:** صعودی با خروج قیمت از سقف گره؛ نزولی با خروج قیمت از کف گره.
3. **گره‌های واکنش:** برای هر باکس تأییدشدهٔ بالا، ۱ یا ۲ گره واکنش **درون همان باکس** استخراج می‌شود.
4. **اسکیل‌بندی تودرتو (`Scale`):** در زنجیرهٔ `W1 → D1 → H4 → H1 → M15 → M5 → M1`، خود باکس مرجع = `Scale 1`؛ اولین تایم پایین‌تر دارای گره درون `Scale 1` (با پرش از تایم خالی) = `Scale 2`؛ اولین تایم پایین‌تر دارای گره درون `Scale 2` = `Scale 3`.
5. **واکنش به دهانه (`MouthRx`):** قانون فعلی انتخاب خودِ `Mouth` حفظ می‌شود؛ گرهٔ بعدی که از برخورد و واکنش به آن دهانه ساخته شود ویژگی `MouthRx` در شناسنامه می‌گیرد.
6. **گروه‌بندی «جنس گره» در داشبورد (۳ حالت):** (۱) خالص بدون تایم‌فریم و بدون اسکیل، (۲) فراکتال با حفظ `Scale` نسبی، (۳) با تایم‌فریم مطلق.
7. **قانون `LS`:** نام `LS` در شناسنامه و چارت می‌ماند (مرجع تشخیص `RS`)، اما به خاطر `LS` هیچ معامله و انتظار واکنشی نداریم.
8. **`RTP` (`Return to Pivot`):** برگشت `80%` تا `<100%` موج (`0 < |R - P| <= 20% × |Peak - P|`) به پیوت مرجع شکسته نشده (حتی چندتایم‌فریمی)؛ ثبت در شناسنامه + خط‌چین `RTP` روی چارت.
9. **`ENG` (`Engulf` و `Pure ENG`):** شدو رد شده از کف باکس صعودی (یا سقف نزولی) + برگشت = `ENG` و مصرف کامل سفارش‌های باکس (`Consumed`)؛ ساخت گره و ادامهٔ حرکت خلاف جهت = `Swap`. در تشخیص `Pure ENG` (روی فضا): (الف) گره‌های ریز `M15 / M5 / M1` نادیده گرفته می‌شوند؛ (ب) باکس مادرِ دربرگیرنده‌ای که گره از اول درونش بوده نادیده گرفته می‌شود.
10. **اصلاح `Swap`:** تشخیص گرهٔ خلاف‌جهت منشأ موج شکست (حتی اگر از لبهٔ ورودی باکس بلند شده و یک‌نفس کل باکس را شکسته، و نیز `RS` حاصل از شکست `LS`) در دامنهٔ حداکثر **`±2` پله تایم‌فریم** (هم‌تایم‌فریم، تا ۲ پله بالا، و پله‌به‌پله تا ۲ پله پایین مثل `M15 → M5 → M1`؛ ممنوعیت ۳ پله مثل `M1 ↔ H1`).
11. **اصلاح `IP` و `LS`:** لبهٔ باکس‌های بین‌راهی ادامهٔ روند `IP` چرخشی حساب نشود (رفع `LS` کاذب) و `LS` واقعی خودِ تایم‌فریم در حالت `auto_htf` پاک و تبدیل به `Flag` نشود.

---

## بخش الف — رفع باگ لود کندل‌های گذشته در حالت `Replay` (۲ تسک)

### `P2-01` — پشتیبانی از prepend تاریخچهٔ قدیمی‌تر در استور `Replay` بدون جابه‌جایی نقطهٔ برش
- [x] **هدف و علت ریشه‌ای:** در `useChartStore.ts` اکشن `prependCandles` فقط `state.candles` را آپدیت می‌کند و `state.replay.allCandles` و `state.replay.cutIndex` را دست‌نخورده می‌گذارد؛ در نتیجه اگر در حالت `Replay` کندل قدیمی‌تر لود شود، با اولین قدمِ `Replay` کل کندل‌های قدیمی می‌پرند یا ایندکس برش به کندل اشتباهی اشاره می‌کند.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/store/useChartStore.ts`: اکشن `prependCandles` (خطوط `981-990`) و اکشن `stepReplayBackward` (خطوط `2124-2155`).
- **تغییر دقیق موردنیاز:**
  1. در `prependCandles: (older, hasMore) => set((state) => { ... })` (خط `981`):
     - همان فیلتر فعلی برای `state.candles` انجام شود (`filteredVis = older.filter(c => c.timestamp < existingFirst)`).
     - اگر `state.replay.isActive` برقرار است:
       - `existingAllFirst = state.replay.allCandles[0]?.timestamp ?? Infinity`
       - `filteredAll = older.filter(c => c.timestamp < existingAllFirst)`
       - اگر `filteredAll.length > 0` بود، `replay` جدید ساخته شود با:
         - `allCandles: [...filteredAll, ...state.replay.allCandles]`
         - `cutIndex: state.replay.cutIndex + filteredAll.length`
       - این تضمین می‌کند `nextAllCandles[nextCutIndex]` دقیقاً همان کندل قبلیِ لحظهٔ `replayTimeMs` بماند و هیچ کندل آینده‌ای وارد `state.candles` نشود!
  2. در `stepReplayBackward` (خط `2127`): اگر `replay.cutIndex <= 25 && state.hasMoreHistory` برقرار بود، `state.bridge.loadMoreDeepHistory?.(5000)` صدا زده شود تا قبل از رسیدن به کندل ۲۰، تاریخچهٔ قدیمی‌تر خودکار شارژ شود؛ و شرط توقف از `cutIndex <= 20` به `cutIndex <= 1` تغییر کند تا کاربر روی کندل‌های لودشده هم گیر نکند.
- **دام‌ها:** اگر `older` خالی بود، فقط `hasMoreHistory: false` ست شود و `cutIndex` تغییر نکند؛ در `docs/data-map/candles.md` نام تابع جدیدی اضافه نمی‌شود ولی بعد از تغییر `node scripts/dataMapCheck.mjs` چک شود.
- **تست TDD:** در `Pro-Charts/frontend/src/services/__tests__/replayPrependStore.test.ts` یک تست بنویس: استور را در حالت `replay.isActive = true` با ۱۰۰ کندل (`timestamps: 1000..1099`) و `cutIndex = 50` (کندل `1050`) قرار بده؛ `prependCandles` را با ۳۰ کندل قدیمی‌تر (`970..999`) صدا بزن و assert کن: (۱) `candles.length === 81` و آخرین کندلش هنوز `1050` است؛ (۲) `replay.allCandles.length === 130`؛ (۳) `replay.cutIndex === 80` و `replay.allCandles[80].timestamp === 1050`.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/services/__tests__/replayPrependStore.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-02` — باز کردن قفل اسکرول به چپ روی چارت در حالت `Replay`
- [x] **هدف و علت ریشه‌ای:** در `ChartContainer.tsx` سه جا بارگذاری کندل‌های گذشته در حالت `Replay` عمداً مسدود شده است: خط `1038` (`if (... || state.replay.isActive || ...) return;`)، خط `1070` (`if (state.replay.isActive || ...) return;`) و خط `1089` (`chart.applyNewData(..., false)` که `more = false` رد می‌کند و کال‌بک `chart.loadMore` را خاموش می‌کند).
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/components/ChartContainer.tsx`: خطوط `1036-1091` (`fetchMoreHistory`, `checkNearLeftEdge`, `applyReplaySlice`).
  - `Pro-Charts/frontend/src/components/SecondaryChartPane.tsx`: بررسی اسکرول به چپ پنل دوم (اگر گارد مشابه `replay.isActive` دارد همان‌طور باز شود).
- **تغییر دقیق موردنیاز:**
  1. در `ChartContainer.tsx` خط `1038` (`fetchMoreHistory`): شرط `state.replay.isActive` را از `if (!beforeTs || state.replay.isActive || isFetchingMoreRef.current) return;` حذف کن، و فقط اگر `state.replay.isSelectingCut` فعال است (کاربر هنوز نقطهٔ شروع ریپلای را کلیک نکرده) یا `state.replay.isLoadingReplayData` فعال است برگرد (`if (!beforeTs || state.replay.isSelectingCut || state.replay.isLoadingReplayData || isFetchingMoreRef.current) return;`).
  2. در پاسخ `api.getCandles(...)` داخل `fetchMoreHistory` (خط `1042`): کندل‌های برگشتی را با `const safeOlder = res.candles.filter(c => c.timestamp < beforeTs);` فیلتر کن تا ۱۰۰٪ مطمئن باشی هیچ کندلی با زمان `>= beforeTs` (یا بعد از `replayTimeMs`) وارد `chart.applyMoreData` و `state.prependCandles` نمی‌شود.
  3. در `checkNearLeftEdge` (خط `1070`): به جای `state.replay.isActive`، فقط `state.replay.isSelectingCut || state.replay.isLoadingReplayData` را گارد کن.
  4. در `applyReplaySlice` (خط `1088`): به جای `false` ثابت، مقدار `useChartStore.getState().hasMoreHistory` را به آرگومان دوم بده:
     `chart.applyNewData(transformForChartType(sliced), useChartStore.getState().hasMoreHistory);`
- **دام‌ها:** وقتی کاربر در حالت `Heikin Ashi` است، همان تبدیل `computeHeikinAshi(safeOlder, res.digits)` حفظ شود؛ به `restoreAllCandles` دست نزن.
- **تست TDD:** یک تابع کمکی کوچک `filterSafeReplayOlderCandles(candles, beforeTs, replayTimeMs)` در `Pro-Charts/frontend/src/services/replayChartView.ts` استخراج کن و در `Pro-Charts/frontend/src/services/__tests__/replayPrependStore.test.ts` تست کن که کندل‌های `>= beforeTs` یا `> replayTimeMs` را حذف می‌کند و کندل‌های قدیمی‌تر را نگه می‌دارد.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/services/__tests__/replayPrependStore.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش ب — اصلاح تشخیص `IP`، `LS` و ممنوعیت معامله روی `LS` (۳ تسک)

### `P2-03` — تفکیک قفل لبهٔ باکس از پیوت مستقل چرخشی واقعی برای حذف `LS(HTF)` کاذب
- [x] **هدف و علت ریشه‌ای:** در `independentPivots.ts` متد `registerBoxEdgesAsIndependentPivots` (خط `321`) سقف و کفِ **هر باکس عادی بین‌راهی** (مثل فلگ `M5` وسط ریزش) را با `hasIP: true, fromBoxEdgeLock: true` ثبت می‌کند و `resolveAnchorIpsForTimeframe` در `flagNamingEngine.ts` (خطوط `204` و `229`) از همین `lockedByTf` برای ساختن `LS(M5)` استفاده می‌کند؛ در نتیجه بالای یک فلگ بین‌راهی `M5` که اصلاً پیوت چرخشی نیست، به باکس `M1` برچسب کاذب `LS(M5)` می‌خورد!
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/types.ts`: اینترفیس `IndependentPivotItem`.
  - `Pro-Charts/frontend/src/flagpro/engine/independentPivots.ts`: خطوط `58-146` (اسنپ‌شات‌ها)، `160-314` (`upsertPivot`) و `321-349` (`registerBoxEdgesAsIndependentPivots`).
  - `Pro-Charts/frontend/src/flagpro/engine/boxDetector.ts`: خطوط `658-665` (ثبت پیوت‌های چرخشی واقعیِ جذب‌نشده در باکس).
  - `Pro-Charts/frontend/src/flagpro/engine/flagNamingEngine.ts`: خطوط `132-261` (`buildPreBucketedIps` و `resolveAnchorIpsForTimeframe`).
- **تغییر دقیق موردنیاز:**
  1. در `types.ts` روی `IndependentPivotItem` فیلد اختیاری `isStructuralTurn?: boolean` اضافه کن.
  2. در `independentPivots.ts`:
     - در `upsertPivot` پارامتر اختیاری `isStructuralTurn?: boolean` بگیر؛ اگر `foundEntry` پیدا شد: `if (isStructuralTurn) found.isStructuralTurn = true;` و هنگام ساخت آیتم جدید: `isStructuralTurn: isStructuralTurn === true ? true : undefined`.
     - در `exportSnapshot`، `matchesSnapshot` و `restoreSnapshot` فیلد `x.isStructuralTurn === y.isStructuralTurn` را هم کپی و مقایسه کن تا کش بک‌تست (`walkCache`) دقیق کار کند!
     - در `registerBoxEdgesAsIndependentPivots` (خط `321`): `isStructuralTurn` را **پاس نده** (تا لبهٔ باکس‌های بین‌راهی فقط `fromBoxEdgeLock: true` برای قفل زیگزاگ بگیرند، نه لنگر چرخشی `LS`!).
  3. در `boxDetector.ts` خط `658` (داخل حلقهٔ `Step 2` که فقط پیوت‌های چرخشیِ بیرون از باکس‌های اصلاحی آن تایم‌فریم ثبت می‌شوند): `isStructuralTurn: true` را به `ipRegistry.upsertPivot(...)` پاس بده.
  4. در `flagNamingEngine.ts` (`buildPreBucketedIps` خطوط `138-166` و `resolveAnchorIpsForTimeframe` خطوط `200-254`): یک آرایهٔ `turnByTf` بساز که فقط آیتم‌های دارای `ip.isStructuralTurn === true` را نگه می‌دارد، و در حالت `'auto_htf'` از `turnByTf` استفاده کن (اگر هیچ `isStructuralTurn` در آن تایم نبود، آرایه خالی بماند و به لبهٔ باکس‌های بین‌راهی برنگردد!).
- **دام‌ها:** به `this.lockedItems` و `applyHtfLocksToLowerTimeframePivots` در `independentPivots.ts` دست نزن چون قفل عدم ساخت باکس تکراری روی لبهٔ باکس تایم بالا باید حفظ شود.
- **تست TDD:** در فایل جدید `Pro-Charts/frontend/src/flagpro/__tests__/lsAndIpPhase2.test.ts` تستی بساز که یک موج ریزشی ممتد با یک باکس بین‌راهی `M5` (که قیمت بعدش به ریزش ادامه داده و هیچ کف چرخشی مستقلی زیرش نساخته) و یک باکس `M1 ▼` بالای آن بسازد و assert کند که آن باکس `M1 ▼` برچسب `LS(M5)` **نمی‌گیرد**.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/lsAndIpPhase2.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-04` — حفظ `LS` واقعی خودِ تایم‌فریم در حالت `auto_htf` تا به `Flag` تنزل پیدا نکند
- [x] **هدف و علت ریشه‌ای:** در `flagNamingEngine.ts` (خطوط `400-414` در مسیر سریع و خطوط `540-553` در مسیر عادی)، وقتی `usingCrossTf` فعال است (`originIpSource = 'auto_htf'`)، کد تمام `b.isPreIP = true` هایی را که `boxDetector.ts` برای `LS` واقعی خودِ آن تایم‌فریم (مثلاً `M1 ▼` قبل از یک کف چرخشی تیز `M1`) تشخیص داده بود **پاک می‌کند** و گرهٔ `LS` واقعی را به اشتباه `Flag` می‌نامد!
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/flagNamingEngine.ts`: خطوط `400-481` (شاخهٔ `fastSaturated`) و خطوط `540-643` (شاخهٔ عادی) در تابع `processOriginAndLSBoxes`.
- **تغییر دقیق موردنیاز:**
  1. در **هر دو شاخه** (`fastSaturated` خط `400` و عادی خط `540`)، بلوک `if (usingCrossTf) { for (...) { b.isPreIP = false; ... } }` را **کاملاً حذف کن**؛ به جایش برای باکس‌هایی که از `boxDetector.ts` دارای `b.isPreIP === true` هستند، اطمینان حاصل کن `b.isLSBull = b.targetIPIsHigh;` و تگ `'LS'` در `b.rsTags` وجود دارد (با `lsSourceTfTag = ''` یعنی `LS` همان تایم‌فریم، که در `formatNodeName` به صورت `M1 ▼ LS` نمایش داده می‌شود).
  2. در حلقهٔ جفت‌کردن `wantLs` با پیوت‌های تایم بالاتر (خط `467` و خط `631`): شرط `if (!lastPreBox.isPreIP)` را تغییر بده به `if (!lastPreBox.lsSourceTfTag)` تا اگر باکسی از قبل `LS` خودِ تایم‌فریم (`lsSourceTfTag === ''`) بود و حالا معلوم شد آن پیوت چرخشی متعلق به تایم بالاتر (مثلاً `M5`) هم هست، بتواند به `LS(M5)` ارتقا پیدا کند، ولی اگر متعلق به تایم بالاتر نبود، همچنان `M1 ▼ LS` باقی بماند و هرگز پاک نشود!
- **دام‌ها:** **هر دو مسیر** `fastSaturated = true` و `fastSaturated = false` در `processOriginAndLSBoxes` باید خط‌به‌خط رفتار یکسان داشته باشند وگرنه تست پاریتی بک‌تست و چارت قرمز می‌شود!
- **تست TDD:** به `Pro-Charts/frontend/src/flagpro/__tests__/lsAndIpPhase2.test.ts` تست دومی اضافه کن: در حالت `originIpSource = 'auto_htf'` با فعال بودن `M5`، یک باکس نزولی `M1 ▼` بساز که زیرش یک کف چرخشی تیز فقط در `M1` شکل گرفته و قیمت برگشته بالا و باکس را شکسته است؛ assert کن که `box.isPreIP === true` و `box.nodeTypeKey` شامل `LS` است (نه `M1 ▼ Flag`)، و خروجی `fastSaturated: true` و `false` کاملاً برابر است.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/lsAndIpPhase2.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-05` — حذف کامل انتظار واکنش و معامله از گره‌های `LS` (با حفظ نام `LS` در شناسنامه و چارت)
- [x] **هدف و علت ریشه‌ای:** طبق قانون ۷ مالک، `LS` فقط مرجعی برای تشخیص `RS` است و هرگز نباید به خاطر نقش `LS` معامله یا انتظار واکنش باز شود (در حالی که الان هم چارت و هم بک‌تست روی گره‌های `LS` معامله باز می‌کنند).
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts`: افزودن ۲ تابع کمکی exportشده.
  - `Pro-Charts/frontend/src/flagpro/engine/tradeSimulator.ts`: حلقهٔ `simBoxes` (حدود خط `352`).
  - `Pro-Charts/frontend/src/flagpro/backtest/tradePass.ts`: حلقهٔ `tl.intervals` (حدود خط `283`).
  - `Pro-Charts/frontend/src/flagpro/dashboard/reactionTable.ts`: حلقهٔ ساخت جدول احتمال واکنش.
- **تغییر دقیق موردنیاز:**
  1. در `nodeIdentity.ts` این دو تابع خالص را export کن:
     - `export function isLsOnlyRoles(roles: readonly NodeRoleKind[]): boolean`: برگرداند `roles.length === 1 && roles[0] === 'LS'`.
     - `export function isLsOnlyNonTradableBox(box: FlagBoxItem, settings: FlagProSettings): boolean`: اگر `!(box.isPreIP && settings.enableLS)` بود برگرداند `false`؛ در غیر این صورت اگر هیچ‌کدام از نقش‌های قابل‌معاملهٔ دیگر (`box.isOInner && settings.enableOInner`، `settings.enableDP && box.dpLinks?.length`، `box.isBOFlag && settings.enableRS`، `box.isSwap && settings.enableSwap`، `box.mouthLinks?.length`) روی باکس نبود، برگرداند `true`!
  2. در `tradeSimulator.ts` خط `353` (اول حلقهٔ `for (let b = 0; b < simBoxes.length; b++)`):
     `if (isLsOnlyNonTradableBox(box, settings)) continue;`
  3. در `backtest/tradePass.ts` خط `283` (داخل `for (const interval of tl.intervals)` قبل از `simulateSingleNodeTrade`):
     `if (isLsOnlyRoles(interval.identity.roles)) continue;`
  4. در `dashboard/reactionTable.ts`: هنگام پیمایش معاملات برای جدول احتمال واکنش، اگر `setup.identity && isLsOnlyRoles(setup.identity.roles)` بود، از آن رد شو (`continue`).
- **دام‌ها:** نام `LS` در `buildNodeIdentity`، `formatNodeName` و رسم چارت **نباید** حذف شود (فقط معامله و جدول انتظار واکنش حذف می‌شود). همچنین چک کن `docs/data-map/trade-setups.md` و `docs/data-map/reaction-rate.md` با `node scripts/dataMapCheck.mjs` سبز باشند.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/lsNoTradeRule.test.ts` تست بنویس که: (۱) یک باکس `M1 ▼ LS` روی چارت رسم می‌شود و `displayLabel` آن `M1 ▼ LS` است، اما `simulateFlagProTrades` هیچ معامله‌ای روی آن برنمی‌گرداند؛ (۲) باکس ترکیبی `M5 ▼ LS(M15)/RS` همچنان معامله می‌شود؛ (۳) `simulateTimelineTrades` در بک‌تست هم دقیقاً همین رفتار را دارد.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/lsNoTradeRule.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش ج — بازنویسی موتور تشخیص `Swap` با دامنهٔ `±2` پله تایم‌فریم (۲ تسک)

### `P2-06` — ساخت ماژول خالص انتخاب گرهٔ `Swap` با دامنهٔ `±2` پله و تشخیص گرهٔ منشأ موج شکست (`swapMatcher.ts`)
- [x] **هدف و علت ریشه‌ای:** جدا کردن منطق انتخاب کاندیدای `Swap` در یک ماژول خالص و تست‌شده تا هر ۳ باگ فعلی رفع شود: (۱) شناسایی گره‌ای که از لبهٔ ورودی باکس شروع شده و کل باکس را یک‌نفس شکسته (مثل `M15 ▲` روی `M5 ▼`)؛ (۲) محدودیت فاصلهٔ تایم‌فریم به حداکثر `±2` پله (ممنوعیت `M1 ↔ H1`)؛ (۳) اولویت پله‌به‌پله تایم‌فریم و جلوگیری از دزدیده شدن `Swap` توسط تایم‌های دور.
- **محل دقیق در کد:**
  - فایل جدید: `Pro-Charts/frontend/src/flagpro/engine/swapMatcher.ts`
  - به‌روزرسانی نقشهٔ داده: `Pro-Charts/docs/data-map/node-boxes.md`
- **تغییر دقیق موردنیاز:**
  در `swapMatcher.ts` تابع `findBestSwapCandidateIndex(params)` را بنویس:
  - اندیس تایم‌فریم‌ها از بزرگ به کوچک: `TF_STEP_IDX = { '1W': 0, '1D': 1, '4h': 2, '1h': 3, '15m': 4, '5m': 5, '1m': 6 }`.
  - برای باکس شکسته شده `srcBox` (در اندیس `srcIdx`، جهت مؤثر `srcIsBull`، زمان شروع جستجو `startSearchMs = srcBox.formationTimeMs`، زمان شکست `breakTimeMs` و قیمت لبهٔ شکسته شده `breakPrice`):
  - کاندیدای `cand` (در اندیس `k !== srcIdx`) معتبر است اگر و فقط اگر:
    1. `cand.isBullish === !srcIsBull` (جهت مخالف).
    2. `Math.abs(TF_STEP_IDX[cand.tf] - TF_STEP_IDX[srcBox.tf]) <= 2` (حداکثر ۲ پله بالاتر یا ۲ پله پایین‌تر!).
    3. شرط زمانی بدون نگاه به آینده: `(cand.shapeStartMs ?? cand.t1Ms) >= startSearchMs - candTfMs` و `cand.t1Ms <= breakTimeMs + candTfMs` و `cand.t2Ms + candTfMs * 3 >= breakTimeMs`.
    4. شرط قیمتی (پوشش هر دو حالت «نشستن روی خط شکست» و «منشأ موج شکست از لبهٔ ورودی باکس»):
       - `tol = Math.max(pipSize * 2, (cand.top - cand.bottom) * 0.5)`
       - **حالت الف (روی خط شکست):** `breakPrice >= cand.bottom - tol && breakPrice <= cand.top + tol`
       - **حالت ب (گره منشأ موج یک‌نفس شکست از داخل/لبِ باکس، مثل `M15 ▲` زیر/لبِ `M5 ▼`):** بازهٔ `[cand.bottom - tol, cand.top + tol]` با بازهٔ خودِ `[srcBox.bottom, srcBox.top]` هم‌پوشانی دارد **و** باکس کاندیدا تا لحظهٔ `breakTimeMs` شکسته/مصرف نشده است (`!cand.isMitigated || cand.mitigationTimeMs > breakTimeMs`).
  - **رتبه‌بندی بین کاندیداهای معتبر:**
    - اگر کاندیدایی هم‌زمان `cand.rsParentBoxId === srcBox.id` است (شانهٔ راست `RS` متناظر با همین `LS` در محدودهٔ `±2` پله)، بالاترین اولویت را دارد!
    - در غیر این صورت، اولویت فاصلهٔ پلهٔ تایم‌فریم (`stepDiff = TF_STEP_IDX[cand.tf] - TF_STEP_IDX[srcBox.tf]`):
      1. هم‌تایم‌فریم (`stepDiff === 0`)، مگراینکه کاندیدای ۱ یا ۲ پله بالاتر (`stepDiff === -1` یا `-2`) منشأ مستقیم موج یک‌نفس شکست باشد و هیچ باکس هم‌تایم‌فریمی روی خط شکست (`حالت الف`) وجود نداشته باشد (دقیقاً سناریوی شکست `M5 ▼` توسط `M15 ▲`!).
      2. ۱ پله بالاتر (`stepDiff === -1`)، بعد ۲ پله بالاتر (`stepDiff === -2`).
      3. پله‌به‌پله پایین‌تر: اول **۱ پله پایین‌تر** (`stepDiff === +1`، مثل `M15 → M5`) و فقط در صورت نبود، **۲ پله پایین‌تر** (`stepDiff === +2`، مثل `M15 → M1`).
    - در یک پلهٔ یکسان: حالت الف مقدم بر حالت ب، و سپس کمترین `Math.abs(cand.formationTimeMs - breakTimeMs)`.
- **دام‌ها:** حتماً ۱ ردیف برای `frontend/src/flagpro/engine/swapMatcher.ts` با نقش `use` و سمبل‌های `findBestSwapCandidateIndex`, `FlagBoxItem` به جدول `Pro-Charts/docs/data-map/node-boxes.md` اضافه کن تا `dataMapCheck.mjs` سبز بماند!
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts` هر ۴ سناریو را تست کن: (۱) `M1 ▼` شکسته شده توسط `M1 ▲` در حضور یک باکس بزرگ `H4 ▲` ← `M1 ▲` برنده می‌شود نه `H4 ▲`؛ (۲) `M5 ▼` شکسته شده یک‌نفس توسط `M15 ▲` که از کف `M5 ▼` بلند شده ← `M15 ▲` برنده می‌شود؛ (۳) شکست `M15` بدون کاندیدای `M15` ← اگر `M5` باشد `M5` برنده می‌شود و اگر `M5` نباشد `M1` برنده می‌شود؛ (۴) برای شکست `M1` اگر فقط `H1` باشد، هیچ‌کدام (`-1`) برمی‌گردد چون ۳ پله فاصله دارد.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/swapMatcher.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-07` — اتصال `swapMatcher.ts` به `boxExtension.ts` در هر دو مسیر عادی و سریع بک‌تست
- [x] **هدف و علت ریشه‌ای:** جایگزین کردن حلقهٔ معیوب `Pass 2` در `boxExtension.ts` با `findBestSwapCandidateIndex` و رفع قفل `if (!target.isSwap)` که مانع سواپ شدن گره‌ای می‌شد که قبلاً سواپ یک خرده‌گرهٔ دیگر بوده است.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/boxExtension.ts`: خطوط `876-1058` (`Pass 2: Universal Swap Tagging`).
- **تغییر دقیق موردنیاز:**
  1. در `Pass 2` از `findBestSwapCandidateIndex` استفاده کن (می‌توانی باکت‌های زمانی `SwapTimeBuckets` را حفظ کنی یا با اندیس مرتب‌شدهٔ زمانی `t1Ms` فیلتر اولیه بزنی، به شرطی که در **هر دو مسیر با `swapWs` و بدون `swapWs`** دقیقاً یک کاندیدای واحد انتخاب شود!).
  2. وقتی `target = boxes[matchedIdx]` پیدا شد: اگر `target.isSwap` قبلاً `true` بوده، در صورتی والد سواپ اصلی آن (`swapSourceRole`, `swapParentBoxId`, `_swapParentRef`, `swapBreakTimeMs`) را با `srcBox` جایگزین کن که تایم‌فریم `srcBox` بزرگ‌تر یا مساوی والد قبلیِ سواپش باشد (`FLAGPRO_TF_SECONDS[srcBox.tf] >= FLAGPRO_TF_SECONDS[target._swapParentRef?.tf ?? srcBox.tf]`)، تا یک سواپِ خرده‌گرهٔ قبلی مانع ثبت سواپِ گرهٔ اصلی نشود! (و مراقب چرخهٔ `target.id !== srcBox.swapParentBoxId` باش تا حلقهٔ دوطرفه درست نشود).
- **دام‌ها:** پاریتی با `swapWorkspace` و بدون `swapWorkspace` را در تست چک کن؛ در `chainEngine.ts` تابع `resolveSwapAncestors` از قبل `visited` دارد ولی نبودن چرخهٔ ۱پله‌ای را هم گارد کن.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts` تست یکپارچه با `runFlagProPipeline` اضافه کن که نشان دهد گرهٔ `M1 ▲ RS` حاصل از شکست `M1 ▼ LS` حالا در `nodeTypeKey` برچسب `Swap1[LS]` هم می‌گیرد و خروجی با `walkCache` و بدون `walkCache` یکسان است.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/swapMatcher.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش د — ویژگی «گره حاصل از واکنش به دهانه (`Reaction to Mouth`)» (۲ تسک)

### `P2-08` — تشخیص گره‌های حاصل از واکنش به دهانه در `mouthEngine.ts`
- [x] **هدف و علت ریشه‌ای:** قانون فعلی انتخاب `Mouth` حفظ می‌شود (ریزترین گره روی خط شکست)، اما گرهٔ بعدی که در اثر برخورد قیمت به آن `Mouth` شکل می‌گیرد باید به‌عنوان «حاصل از واکنش به دهانه» علامت‌گذاری شود.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/types.ts`: افزودن `reactedToMouthParentTfTag?: string` و `reactedToMouthBoxId?: string` روی `FlagBoxItem`.
  - `Pro-Charts/frontend/src/flagpro/engine/mouthEngine.ts`: افزودن تابع `assignMouthReactionBoxes`.
- **تغییر دقیق موردنیاز:**
  در `mouthEngine.ts` تابع `export function assignMouthReactionBoxes(params: { mouthBoxes: FlagBoxItem[]; allBoxes: FlagBoxItem[]; settings: FlagProSettings }): FlagBoxItem[]` را اضافه کن:
  1. ابتدا روی همهٔ `allBoxes` فیلدهای `reactedToMouthParentTfTag = undefined` و `reactedToMouthBoxId = undefined` را ریست کن.
  2. برای هر باکس `b` در `allBoxes`:
     - اگر خودش همان `mouth` باشد (`b.id === mouth.id`) رد شو.
     - جهت مؤثر `bBull = resolveTradeDirection(b, settings)`.
     - بین `mouthBoxes` به ترتیب بزرگ‌ترین `parentTf` دهانه (`mouth.mouthLinks?.[0]`) بگرد دنبال `mouth`ای که:
       - هم‌جهت است (`resolveTradeDirection(mouth, settings) === bBull`)؛
       - تایم‌فریم باکس مادر آن دهانه بزرگ‌تر از تایم‌فریم `b` است (`FLAGPRO_TF_SECONDS[mouth.mouthLinks[0].parentTf] > FLAGPRO_TF_SECONDS[b.tf]`)؛
       - **شرط علیت (بدون نگاه به آینده):** دهانه قبل از شکل‌گیری پیوت برگشتیِ `b` تأیید شده است (`mouth.confirmationTimeMs <= b.formationTimeMs`) و تا شروع `b` هنوز شکسته/مصرف نشده است (`!mouth.isMitigated || mouth.mitigationTimeMs >= (b.shapeStartMs ?? b.t1Ms)`)؛
       - **شرط برخورد قیمتی:** لبهٔ منشأ باکس `b` (در صعودی `b.bottom`، در نزولی `b.top`) با باکس `mouth` برخورد کرده است (`bBull ? (b.bottom <= mouth.top && b.top >= mouth.bottom) : (b.top >= mouth.bottom && b.bottom <= mouth.top)`).
     - در صورت تطابق: `b.reactedToMouthParentTfTag = mouth.mouthLinks[0].parentTfTag` و `b.reactedToMouthBoxId = mouth.id` ست شود.
- **دام‌ها:** قانون انتخاب خودِ `assignMouthLinks` اصلاً تغییر نکند!
- **تست TDD:** در فایل جدید `Pro-Charts/frontend/src/flagpro/__tests__/mouthReaction.test.ts` یک باکس مادر `H4 ▼`، یک دهانهٔ کوچک `M5 ▼ Mouth(H4)` و یک باکس بعدی `M15 ▼` بساز که سقفش به `M5 ▼` خورده و ریخته پایین؛ assert کن که `M5` همچنان `Mouth(H4)` است و `M15` دارای `reactedToMouthParentTfTag === 'H4'` شده است (و اگر `M15` قبل از تأیید `M5` بود، این تگ را نمی‌گیرد).
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/mouthReaction.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-09` — ثبت ویژگی واکنش به دهانه (`MouthRx`) در `NodeIdentity`، شناسنامهٔ فارسی و پایپ‌لاین
- [x] **هدف و علت ریشه‌ای:** نمایش ویژگی `MouthRx` در شناسنامهٔ ساختاری (`NodeIdentity`)، توضیح فارسی کارت چارت (`chainEngine.ts`) و اتصال در `pipeline.ts` برای هر دو مسیر چارت و بک‌تست.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts`: افزودن نقش `'MouthRx'` به `NodeRoleKind` و فیلد `mouthRxParentTfTag: string` روی `NodeIdentity` + به‌روزرسانی `formatRoleToken` و `resolveCachedNodeIdentity` (`IdentityTemplateCache`).
  - `Pro-Charts/frontend/src/flagpro/backtest/nodeTimeline.ts`: کپی کردن `mouthRxParentTfTag` در `cloneIdentityFast` و `cloneBoxWithoutPassport`.
  - `Pro-Charts/frontend/src/flagpro/engine/chainEngine.ts`: افزودن گام تکاملی و توضیح فارسی «حاصل از واکنش به دهانهٔ گره X».
  - `Pro-Charts/frontend/src/flagpro/engine/pipeline.ts`: صدا زدن `assignMouthReactionBoxes` بلافاصله بعد از `assignMouthLinks` (خط `878`) و بازسازی `identity` / `nodeTypeKey` / `displayLabel` برای باکس‌های علامت‌خورده.
- **تغییر دقیق موردنیاز:**
  1. در `nodeIdentity.ts`:
     - `export type NodeRoleKind = 'LS' | 'Origin' | 'DP' | 'RS' | 'Swap' | 'Mouth' | 'MouthRx';`
     - در `formatRoleToken`: برای `'MouthRx'` برگردان `id.mouthRxParentTfTag ? \`MouthRx(${cleanRefTag(id.mouthRxParentTfTag)})\` : 'MouthRx'`.
     - در `IdentityTemplateCache` (`createIdentityTemplateCache` خط `173` و `slot` خط `210`): چون تعداد بیت‌های `roleMask` از ۶ به ۷ می‌رسد (`hasMouthRx ? 64 : 0`)، اندازهٔ آرایهٔ `buckets` را از `7 << 7` به `7 << 8` تغییر بده و شیفت `ID_TF_IDX[box.tf]` را `<< 8` بگذار تا هیچ تداخل اسلاتی رخ ندهد!
  2. در `pipeline.ts` خط `878` (قبل از `if (labelsOnly)` خط `928` تا بک‌تست هم ۱۰۰٪ ببیند!): `const mouthRxBoxes = assignMouthReactionBoxes({ mouthBoxes, allBoxes: edgeBreakBoxes, settings });` را صدا بزن و در `labelsOnly` هم اگر باکسی در `mouthRxBoxes` بود هویتش به‌روز باشد.
- **دام‌ها:** شیفت بیت `IdentityTemplateCache` (`7 << 8` و `tfIdx << 8`) را فراموش نکن وگرنه اسلات‌های تایم‌فریم‌ها روی هم می‌افتند! در `PLAIN_FLAG_TEMPLATE_CACHE` (`flagNamingEngine.ts:1161`) هم فیلد `mouthRxParentTfTag: ''` را اضافه کن.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/mouthReaction.test.ts` تست کن که `nodeTypeKey` گرهٔ `M15 ▼` شامل `MouthRx(H4)` می‌شود و توضیح فارسی `passport.descriptionFa` عبارت «واکنش به دهانه» را دارد.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/mouthReaction.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش هـ — مفهوم جدید `RTP` (`Return to Pivot`) در شناسنامه و چارت (۲ تسک)

### `P2-10` — موتور تشخیص `RTP` (بازگشت ۸۰٪ تا ۹۹٪ موج بدون شکست پیوت) و ثبت در شناسنامه
- [x] **هدف و علت ریشه‌ای:** طبق قانون ۸ مالک، وقتی قیمت از یک پیوت مرجع شکسته نشده (`P`) حرکت کرده و سپس بین **۸۰٪ تا زیر ۱۰۰٪** ارتفاع آن موج را تا نزدیکی `P` برمی‌گردد (`0 < |R - P| <= 20% × |Peak - P|`) بدون اینکه از `P` رد شود، و از همان نقطهٔ `R` گره می‌سازد، باید هم در شناسنامهٔ گره و هم در لیست خطوط `RTP` ثبت شود (حتی اگر پیوت مرجع در تایم‌فریم همسایه باشد، مثل کف باکس `H4` روی `RTP` تایم `H1`).
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/types.ts`: افزودن `RtpLinkItem`، تنظیمات `enableRTP: boolean` (پیش‌فرض `true`) و `rtpMinRetracePct: number` (پیش‌فرض `80`)، فیلد `rtpLink?: RtpLinkItem` روی `FlagBoxItem`، فیلد `rtpLines: RtpLinkItem[]` روی `FlagProComputedSnapshot`.
  - `Pro-Charts/frontend/src/flagpro/store/useFlagProStore.ts` (یا محل `DEFAULT_FLAGPRO_SETTINGS`): مقداردهی پیش‌فرض `enableRTP: true, rtpMinRetracePct: 80`.
  - فایل جدید: `Pro-Charts/frontend/src/flagpro/engine/rtpEngine.ts` + ثبت ردیف در `Pro-Charts/docs/data-map/node-boxes.md`.
  - `Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts`، `chainEngine.ts`، `backtest/nodeTimeline.ts` و `pipeline.ts`.
- **تغییر دقیق موردنیاز:**
  1. ساختار `RtpLinkItem`:
     `{ id: string; boxId: string; boxTf: FlagProTimeframe; pivotTf: FlagProTimeframe; pivotTfTag: string; isBullish: boolean; anchorTimeMs: number; anchorPrice: number; peakPrice: number; returnTimeMs: number; returnPrice: number; retracePct: number }`.
  2. الگوریتم `detectRtpLinksAndTagBoxes` در `rtpEngine.ts`:
     - برای هر باکس تأییدشده `box` (در صعودی `R = (box.bottomPivotTimeMs, box.bottom)`؛ در نزولی `R = (box.topPivotTimeMs, box.top)`):
     - تایم‌فریم‌های کاندید برای پیوت مرجع `P`: `[box.tf, یک پله پایین‌تر، یک پله بالاتر]` (در زنجیرهٔ ۷تایی `1W..1m`).
     - در پیوت‌های زیگزاگ تأییدشدهٔ آن تایم‌فریم (`pivotsByTf[candTf]`)، به عقب بگرد (`t(P) < R.timeMs`) دنبال نزدیک‌ترین پیوت هم‌نوع (کف برای صعودی، سقف برای نزولی) که:
       - در صعودی: `R.price > P.price` و در کندل‌های مرجع بین `t(P)` و `t(R)` **هیچ کندلی `low <= P.price` نزده باشد** (پیوت مرجع ۱۰۰٪ زنده و شکسته نشده باشد!). در نزولی قرینه: `R.price < P.price` و هیچ کندلی `high >= P.price` نزده باشد.
       - بیشترین سقف میانی `Peak` (در صعودی) یا کمترین کف میانی `Peak` (در نزولی) در بازهٔ `(t(P), t(R))` محاسبه شود؛ `leg = Math.abs(Peak - P.price)`.
       - اگر `leg > 0`، درصد بازگشت `retracePct = (Math.abs(Peak - R.price) / leg) * 100`.
       - شرط قبولی: `retracePct >= settings.rtpMinRetracePct && retracePct < 100`.
     - اگر قبول شد: `box.rtpLink` ست شود، نقش `'RTP'` به `NodeRoleKind` (`RTP` اگر هم‌تایم‌فریم بود، و `RTP(H1)` اگر از تایم‌فریم دیگر بود) اضافه شود و در `IdentityTemplateCache` بیت مخصوص خودش را بگیرد (اندازهٔ `buckets` متناسب با تعداد کل نقش‌ها تنظیم شود).
- **دام‌ها:** فقط برای باکس‌های تأییدشده (`confirmationTimeMs <= latestTs`) ثبت شود تا هیچ نگاه به آینده‌ای رخ ندهد. ردیف `rtpEngine.ts` را به `docs/data-map/node-boxes.md` اضافه کن!
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/rtpEngine.test.ts` چهار تست بنویس: (۱) بازگشت `87%` بدون شکست پیوت ← ثبت `RTP` و `retracePct ≈ 87`؛ (۲) بازگشت `70%` ← رد شدن؛ (۳) رد شدن شدو از پیوت مرجع در میانهٔ راه ← رد شدن؛ (۴) نشستن کف باکس `H4 ▲` روی `RTP` تایم `H1` ← برچسب `RTP(H1)`.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/rtpEngine.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-11` — رسم خطوط و برچسب `RTP` روی چارت و افزودن تنظیمات در پنل کناری
- [x] **هدف و علت ریشه‌ای:** نمایش گرافیکی خط‌چین آبی `RTP` بین پیوت مرجع و نقطهٔ برگشت روی چارت (مطابق تصویر مالک) و امکان روشن/خاموش کردن و تنظیم درصد در پنل FlagPro.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/overlay/flagProCanvasLayer.ts`: کنار رسم `rsLines` (حدود خط `585`).
  - `Pro-Charts/frontend/src/flagpro/ui/FlagProSidebarPanel.tsx`: افزودن سوییچ `enableRTP` و ورودی عددی `rtpMinRetracePct` (پیش‌فرض `80%`).
- **تغییر دقیق موردنیاز:**
  1. در `flagProCanvasLayer.ts`: اگر `settings.enableRTP && snapshot.rtpLines?.length > 0` برقرار بود، برای هر آیتم `rtp`:
     - مختصات `(x1, y1)` و `(x2, y2)` را با همان مبدل مختصات استاندارد لایهٔ بوم حساب کن؛ اگر هر دو بیرون دید چپ یا راست صفحه بودند رد شو.
     - یک خط‌چین آبی (`strokeStyle = '#3b82f6'`, `lineWidth = 1.5`, `setLineDash([4, 4])`) از `(x1, y1)` تا `(x2, y2)` بکش.
     - در دو نقطهٔ `(x1, y1)` و `(x2, y2)` دایرهٔ کوچک توخالی با حاشیهٔ آبی (`radius = 4`) بکش و وسط خط برچسب `rtp.pivotTf === rtp.boxTf ? 'RTP' : \`RTP(${rtp.pivotTfTag})\`` را بنویس.
  2. در `FlagProSidebarPanel.tsx`: چک‌باکس «تشخیص و رسم `RTP` (Return to Pivot)» و اینپوت درصد حداقل برگشت (`50..98`، پیش‌فرض `80`) را اضافه کن.
- **دام‌ها:** بعد از کشیدن خط‌چین حتماً `ctx.setLineDash([])` را ریست کن تا کادرهای بعدی خط‌چین نشوند!
- **تست TDD:** یک تابع کمکی خالص `formatRtpCanvasLabel(rtp: RtpLinkItem): string` در `rtpEngine.ts` export کن و در `rtpEngine.test.ts` تست کن که هم‌تایم‌فریم `'RTP'` و غیرهم‌تایم‌فریم `'RTP(H1)'` برمی‌گرداند + بیلد کامل تایپ‌اسکریپت.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/rtpEngine.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش و — مفهوم جدید `ENG` (`Engulf` و `Pure ENG`) در موتور، چرخهٔ حیات و چارت (۲ تسک)

### `P2-12` — موتور تشخیص `ENG` و `Pure ENG`، مرز با `Swap` و مصرف کامل سفارش‌های باکس
- [x] **هدف و علت ریشه‌ای:** طبق قانون ۹ مالک، وقتی قیمت با شدو زیر کف باکس صعودی (یا بالای سقف باکس نزولی) را می‌زند و برمی‌گردد (برخلاف `Swap` که گرهٔ خلاف‌جهت می‌سازد و ادامه می‌دهد)، باکس قبلی **انگالف (`ENG`)** و تمام سفارش‌هایش مصرف‌شده (`Consumed`) محسوب می‌شود؛ همچنین باید `Pure ENG` (روی فضا) با رعایت ۲ استثنای مالک تفکیک گردد.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/types.ts`: تایپ `EngulfEventItem`، تنظیم `enableEngulf: boolean` (پیش‌فرض `true`)، فیلدهای `engulfedByEvent?: EngulfEventItem` و `createdFromEngulf?: EngulfEventItem` روی `FlagBoxItem` و `engulfEvents: EngulfEventItem[]` روی `FlagProComputedSnapshot`.
  - فایل جدید: `Pro-Charts/frontend/src/flagpro/engine/engulfEngine.ts` + ثبت ردیف در `Pro-Charts/docs/data-map/node-boxes.md`.
  - `Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts`، `chainEngine.ts`، `backtest/nodeTimeline.ts` و `pipeline.ts`.
- **تغییر دقیق موردنیاز:**
  1. در `engulfEngine.ts` تابع `detectEngulfEventsAndTagBoxes` را بنویس (اجرا در `pipeline.ts` بعد از `applyForwardExtensionAndSwaps` تا معلوم باشد کدام شکست‌ها `Swap` شده‌اند!):
     - برای هر باکس `B` که `B.isMitigated === true` و `B.mitigationTimeMs > 0` است:
       - بررسی کن آیا شکست `B` منجر به ساخت یک گرهٔ `Swap` (`other.swapParentBoxId === B.id`) شده که قیمت بعدش در خلاف جهت `B` ادامه داده است؟ اگر بله ← این شکست **`Swap`** است، نه `ENG` (`continue`).
       - در کندل‌های ریز اطراف `B.mitigationTimeMs`، اکستریم‌ترین نوک شدویی که از لبهٔ `B` رد شده (`wickPrice < B.bottom` در صعودی، `wickPrice > B.top` در نزولی) را پیدا کن، به شرطی که قیمت پس از زدن این شدو **در جهت اصلی `B` برگشته باشد** (مثلاً سقف باکس صعودی `B.top` یا حداقل میانهٔ باکس `B` را به سمت بالا پس گرفته یا یک گرهٔ هم‌جهت با `B` از همان نوک شدو ساخته باشد — و تا لحظهٔ `asOf` این برگشت رخ داده باشد تا نگاه به آینده پیش نیاید!).
     - **تشخیص `isPureEngulf` با ۲ استثنای الزامی مالک:**
       بگرد ببین آیا نقطهٔ `(wickTimeMs, wickPrice)` داخل محدودهٔ قیمتی هیچ باکس زنده و هم‌جهت دیگری (`cand.id !== B.id`، `cand.t1Ms <= wickTimeMs`، `!cand.isMitigated || cand.mitigationTimeMs >= wickTimeMs`، `wickPrice >= cand.bottom && wickPrice <= cand.top`) افتاده است یا نه، با **رد کردن اجباری این ۲ مورد**:
       - **استثنای ۱ (نادیده گرفتن تایم‌های ریز):** `if (cand.tf === '1m' || cand.tf === '5m' || cand.tf === '15m') continue;`
       - **استثنای ۲ (نادیده گرفتن باکس مادر دربرگیرنده):** اگر تایم‌فریم `cand` بزرگ‌تر از `B` است و خودِ باکس `B` از قبل با دل `cand` هم‌پوشانی/قرارگیری داشته (`FLAGPRO_TF_SECONDS[cand.tf] > FLAGPRO_TF_SECONDS[B.tf] && cand.bottom <= B.top && cand.top >= B.bottom`)، `continue;` (چون باکس مادر مثل `H1` مانع `ENG` و `Pure ENG` شدن گره‌های `M1/M5/M15` درونش نیست!).
       - اگر هیچ `cand` معتبری باقی نماند ← `isPureEngulf = true` (`Pure ENG`)؛ وگرنه `isPureEngulf = false` و `landedInBoxId = cand.id`.
     - باکس `B` با `B.engulfedByEvent = ev` علامت مصرف کامل می‌خورد؛ و اگر گرهٔ جدیدی از همان نوک شدوی برگشتی شکل گرفته باشد، `newBox.createdFromEngulf = ev` می‌گیرد و نقش `'ENG'` (مثلاً `PureENG(H1)` یا `ENG(H1)`) در `NodeIdentity` و توضیح فارسی `chainEngine.ts` ثبت می‌شود.
- **دام‌ها:** مراقب سایز آرایهٔ `IdentityTemplateCache` در `nodeIdentity.ts` هنگام افزودن بیت نقش `'ENG'` باش (`7 << (ROLE_COUNT + 1)`). ردیف `engulfEngine.ts` را به `docs/data-map/node-boxes.md` اضافه کن!
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/engulfEngine.test.ts` هر ۴ حالت را تست کن: (۱) شدو زیر باکس `H1 ▲` در فضای خالی و برگشت بالا ← `isPureEngulf === true` و مصرف کامل `H1`؛ (۲) افتادن نوک شدوی `H1 ▲` داخل یک باکس ریز `M5 ▲` ← به خاطر استثنای ۱ همچنان `isPureEngulf === true`؛ (۳) انگالف شدن باکس `M5 ▲` که از اول درون باکس مادر `H1 ▲` قرار داشته ← به خاطر استثنای ۲ هم `ENG` ثبت می‌شود و هم `isPureEngulf === true`؛ (۴) شکست `H1 ▲` با تشکیل باکس نزولی `Swap` و ادامهٔ ریزش ← `ENG` ثبت **نمی‌شود**.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/engulfEngine.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-13` — رسم برچسب `ENG` روی نوک شدوها در چارت و گزینهٔ پنل تنظیمات
- [x] **هدف و علت ریشه‌ای:** نمایش واضح `ENG` زیر/بالای نوک شدوی انگالف روی چارت با اشاره به باکس انگالف‌شده (مثلاً `ENG(H1)`) و امکان روشن/خاموش کردن در پنل تنظیمات.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/overlay/flagProCanvasLayer.ts`
  - `Pro-Charts/frontend/src/flagpro/ui/FlagProSidebarPanel.tsx`
- **تغییر دقیق موردنیاز:**
  1. در `flagProCanvasLayer.ts`: اگر `settings.enableEngulf && snapshot.engulfEvents?.length > 0` برقرار بود، در نقطهٔ `(ev.wickTimeMs, ev.wickPrice)` (زیر شدو برای صعودی با آفست `+14px`، بالای شدو برای نزولی با آفست `-10px`) یک نشانگر کوچک و متن `ENG(${ev.engulfedTfTag})` (و در صورت `ev.isPureEngulf` با رنگ متمایز کهربایی/نارنجی `#f59e0b`) رسم کن.
  2. در `FlagProSidebarPanel.tsx`: سوییچ «تشخیص و نمایش `ENG` (Engulf)» را اضافه کن.
- **دام‌ها:** متن خارج از محدودهٔ افقی صفحه (`x < -50 || x > canvasWidth + 50`) رسم نشود تا رندر چارت سبک بماند.
- **تست TDD:** تابع فرمت لیبل `formatEngulfCanvasLabel(ev: EngulfEventItem): string` را در `engulfEngine.ts` بنویس و در `engulfEngine.test.ts` تست کن + تایپ‌چک کامل.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/engulfEngine.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش ز — موتور `Scale 1 / 2 / 3` و کشف گره‌های واکنش درون باکس‌های `W1..M15` (۲ تسک)

### `P2-14` — موتور محاسبهٔ مقیاس‌های تودرتو (`Scale 1 / Scale 2 / Scale 3 / ...`) با پرش از تایم‌فریم خالی
- [x] **هدف و علت ریشه‌ای:** پیاده‌سازی دقیق قانون ۴ مالک: خود باکس مرجع = `Scale 1`؛ اولین تایم‌فریم پایین‌تر دارای گره درون `Scale 1` (با پرش از تایم‌فریم خالی) = `Scale 2`؛ اولین تایم پایین‌تر دارای گره درون `Scale 2` = `Scale 3` (و ادامه تا `M1`).
- **محل دقیق در کد:**
  - فایل جدید: `Pro-Charts/frontend/src/flagpro/engine/scaleHierarchyEngine.ts` + ثبت ردیف در `Pro-Charts/docs/data-map/node-boxes.md`.
  - `Pro-Charts/frontend/src/flagpro/types.ts`: تایپ `ScaleLevelGroup` (`scale: number; tf: FlagProTimeframe; tfTag: string; boxIds: string[]`) و `BoxScaleHierarchy`.
- **تغییر دقیق موردنیاز:**
  در `scaleHierarchyEngine.ts` تابع `buildBoxScaleHierarchy(rootBox: FlagBoxItem, candidatePool: FlagBoxItem[], asOfTimeMs?: number): BoxScaleHierarchy` را بنویس:
  - تایم‌فریم‌های هدف باکس مادر: `TARGET_PARENT_TFS = ['1W', '1D', '4h', '1h', '15m']`.
  - شرط تأیید باکس مادر (قانون ۲): `rootBox.confirmationTimeMs > 0 && (asOfTimeMs === undefined || rootBox.confirmationTimeMs <= asOfTimeMs)`.
  - شرط «قرارگیری گره فرزند `child` درون باکس والد `parent`»:
    1. `FLAGPRO_TF_SECONDS[child.tf] < FLAGPRO_TF_SECONDS[parent.tf]`
    2. علیت بدون نگاه به آینده: `child.confirmationTimeMs > 0 && (asOfTimeMs === undefined || child.confirmationTimeMs <= asOfTimeMs)` و `child.t1Ms <= parent.confirmationTimeMs` و `child.confirmationTimeMs >= (parent.shapeStartMs ?? parent.t1Ms)`.
    3. قرارگیری قیمتی در دل والد: میانهٔ قیمتی `childMid = (child.top + child.bottom) * 0.5` داخل `[parent.bottom, parent.top]` باشد!
  - حلقهٔ ساخت پله‌های `Scale`:
    - `levels = [{ scale: 1, tf: rootBox.tf, tfTag: rootBox.tfTag, boxes: [rootBox] }]`
    - در هر گام، از تایم‌فریمِ آخرین سطح به پایین در `TF_TOP_DOWN_ORDER` حرکت کن؛ **اولین تایم‌فریم `candTf`** را پیدا کن که حداقل یک باکس دارد که درون یکی از باکس‌های سطح قبلی (`levels[levels.length - 1].boxes`) قرار گرفته است! اگر پیدا شد، آن را به‌عنوان `scale: levels.length + 1` اضافه کن و از همان `candTf` به پایین ادامه بده تا به `1m` برسی یا دیگر گره درونی وجود نداشته باشد.
- **دام‌ها:** ردیف `scaleHierarchyEngine.ts` را به `docs/data-map/node-boxes.md` اضافه کن! هیچ نگاه به آینده‌ای (`child.confirmationTimeMs > asOfTimeMs`) مجاز نیست.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/scaleHierarchy.test.ts` سه سناریوی دقیق مثال مالک را تست کن: (۱) باکس `H1` دارای باکس `M15` و درون `M15` باکس `M5` ← `Scale1=H1, Scale2=M15, Scale3=M5`؛ (۲) باکس `H1` دارای `M15` بدون `M5` ولی دارای `M1` درون `M15` ← `Scale1=H1, Scale2=M15, Scale3=M1`؛ (۳) باکس `D1` بدون `H4` درونی ولی دارای `H1` درونی ← `Scale1=D1, Scale2=H1`.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/scaleHierarchy.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-15` — کشف ۱ یا ۲ گره واکنش درون هر باکس تأییدشدهٔ `W1..M15` و نمایش در شناسنامه و چارت
- [x] **هدف و علت ریشه‌ای:** طبق قوانین ۱ تا ۳ مالک، برای هر باکس تأییدشده در `W1, D1, H4, H1, M15` باید ۱ یا ۲ گره واکنش درون همان باکس از دل اسکیل‌های درونی استخراج، در شناسنامهٔ باکس مادر ثبت و روی چارت قابل‌مشاهده شود.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/scaleHierarchyEngine.ts`: افزودن تابع `discoverInnerReactionNodesForParent`.
  - `Pro-Charts/frontend/src/flagpro/types.ts`: افزودن `innerReactionBoxIds?: string[]` و `scaleLevelsSummary?: string` روی `FlagBoxItem`.
  - `Pro-Charts/frontend/src/flagpro/engine/pipeline.ts` و `chainEngine.ts` و `overlay/flagProCanvasLayer.ts`.
- **تغییر دقیق موردنیاز:**
  1. در `discoverInnerReactionNodesForParent(rootBox, hierarchy, settings, asOfTimeMs)`:
     - از بین گره‌های سطوح درونی (`Scale 2` و `Scale 3`؛ با ترجیح گره‌های تصفیه‌شدهٔ `Scale 3` درون `Scale 2`، و در صورت نبود `Scale 2`) کاندیداهایی را نگه دار که:
       - هم‌جهت با `rootBox` هستند (`resolveTradeDirection(c, settings) === resolveTradeDirection(rootBox, settings)`)؛
       - زنده هستند (تا `asOfTimeMs` شکسته/مصرف/انگالف نشده‌اند: `!c.isMitigated && !c.engulfedByEvent`)؛
       - گرهٔ `LS` خالص نیستند (`!isLsOnlyNonTradableBox(c, settings)`).
     - امتیازدهی قطعی به کاندیداها: داشتن نقش‌های قوی (`Origin`: `+4`, `RS`: `+4`, `Swap`: `+3`, `RTP`: `+3`, `DP`: `+2`, `Mouth`/`MouthRx`: `+2`) + عمق اسکیل (`Scale 3`: `+2`, `Scale 2`: `+1`).
     - حداکثر **۲ گره واکنش برتر** را انتخاب کن به طوری که گره دوم با گره اول هم‌پوشانی قیمتی بیش از `50%` نداشته باشد (تا اگر دو ناحیهٔ مجزا مثل ناحیهٔ نزدیک لبهٔ ورودی و ناحیهٔ منشأ درون باکس مادر وجود دارد هر دو نمایان شوند، و اگر یکی است همان ۱ گره برگردد).
  2. در `pipeline.ts` (در حالت غیر `labelsOnly` قبل از `buildBoxPassportsAndChains`) برای باکس‌های تأییدشدهٔ `W1, D1, H4, H1, M15` این تابع را اجرا کن؛ در کارت شناسنامه (`chainEngine.ts`) اسکیل‌ها و ۱ یا ۲ گره واکنش درونی را نمایش بده؛ و در `flagProCanvasLayer.ts` وقتی کاربر روی باکس مادر `W1..M15` کلیک/فوکوس کرده (`focusedBoxId === rootBox.id`)، کادر ۱ یا ۲ گره واکنش درونی آن را با حاشیهٔ درخشان فیروزه‌ای (`#06b6d4`) و تگ `گره واکنش ۱ / ۲` هایلایت کن!
- **دام‌ها:** اگر باکس مادر هنوز تأیید نشده یا خودش مصرف/انگالف شده، گره واکنش فعال برایش هایلایت نشود.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/scaleHierarchy.test.ts` تست کن که درون یک باکس تأییدشدهٔ `H1 ▲` شامل یک گرهٔ `LS` خالص، یک گرهٔ مصرف‌شده، یک گرهٔ زندهٔ `Origin` در کف باکس و یک گرهٔ زندهٔ `RS/Swap` در نیمهٔ بالایی باکس، دقیقاً همان **۲ گرهٔ زنده (`Origin` و `RS/Swap`)** به‌عنوان گره‌های واکنش باکس `H1` انتخاب می‌شوند و `LS` خالص انتخاب نمی‌شود.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/scaleHierarchy.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش ح — سوییچ ۳حالتهٔ گروه‌بندی «جنس گره» در داشبورد و سبد انتخاب (۲ تسک)

### `P2-16` — توابع کلیدسازی ۳حالتهٔ «جنس گره» (`pure_genus` و `scale_genus`) در `nodeIdentity.ts` و `nodeTypeTable.ts`
- [x] **هدف و علت ریشه‌ای:** طبق قانون ۶ مالک، برای جلوگیری از خرد شدن نمونهٔ آماری بین تایم‌فریم‌ها، دو کلید گروه‌بندی جدید لازم است: (۱) خالصِ جنس گره بدون هیچ تایم‌فریم و اسکیلی، و (۲) فراکتال با تبدیل تایم‌فریم‌های مطلق به `Scale1 / Scale2 / Scale3` نسبی!
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/nodeIdentity.ts`: افزودن توابع `formatPureGenusKey` و `formatScaleGenusKey`.
  - `Pro-Charts/frontend/src/flagpro/dashboard/nodeTypeTable.ts`: گسترش `NodeGroupingMode` (خط `153`) و `nodeGroupKeyOf` (خط `197`).
  - `Pro-Charts/docs/data-map/node-type-key.md`: به‌روزرسانی توضیح مدهای `NodeGroupingMode`.
- **تغییر دقیق موردنیاز:**
  1. در `nodeIdentity.ts`:
     - **`formatPureGenusKey(id: NodeIdentity): string`:** جهت + نقش‌ها با نسل و منبع سواپ، **بدون تایم‌فریم خود گره و بدون تایم‌فریم‌های مرجع داخل پرانتز**!
       - مثال: هم `M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)` و هم `M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)` خروجی یکسان می‌دهند:
         `▲ Origin/Swap2[Origin]/Mouth` (و اگر `roles` خالی بود: `▲ Flag`).
     - **`formatScaleGenusKey(id: NodeIdentity): string`:**
       - تمام تگ‌های تایم‌فریم حاضر در `id` (شامل `id.tfTag` و تک‌تک تگ‌های کاماجدا در `lsRefTfTag`, `originRefTfTag`, `dpRefTfTag`, `mouthParentTfTag`, `mouthRxParentTfTag`, و در صورت وجود `rtp` / `eng`) را استخراج کن، یکتا کن و به ترتیب بزرگی تایم‌فریم (`W1, D1, H4, H1, M15, M5, M1`) مرتب کن؛ به بزرگ‌ترین تگ برچسب `Scale1`، به دومی `Scale2`، به سومی `Scale3` و... بده!
       - حالا نام گره را دقیقاً مثل `formatNodeName` بساز با این تفاوت که به جای هر تگ تایم‌فریم (`H1`, `M15`, `M5`...)، معادل `ScaleX` آن را بگذار!
       - مثال اثبات‌شده:
         - `M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)` ← تگ‌های حاضر `[H1, M15, M5]` ← خروجی: `Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)`
         - `M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)` ← تگ‌های حاضر `[M15, M5, M1]` ← خروجی: `Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)` (۱۰۰٪ یکسان!).
     - همچنین یک پارسر فالبک روی رشتهٔ `exactKey` بنویس تا برای معاملات ذخیره‌شدهٔ قدیمی در SQLite که آبجکت `setup.identity` ندارند هم از روی رشتهٔ `nodeTypeKey` دقیقاً همین دو کلید را بسازد!
  2. در `dashboard/nodeTypeTable.ts`:
     - `export type NodeGroupingMode = 'exact' | 'pure_genus' | 'scale_genus' | 'role_family' | 'tf_role_family';`
     - در `groupKeyCache` (`WeakMap` خط `195`) و `nodeGroupKeyOf` هر دو مد `'pure_genus'` و `'scale_genus'` را کش و پشتیبانی کن.
- **دام‌ها:** فایل `Pro-Charts/docs/data-map/node-type-key.md` را با مدهای جدید `pure_genus` و `scale_genus` به‌روز کن و `node scripts/dataMapCheck.mjs` را چک کن!
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/fractalNodeGrouping.test.ts` تست کن که دو گرهٔ مثال مستقیم مالک (`M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)` و `M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)` — هم با آبجکت `identity` و هم فقط با رشتهٔ `nodeTypeKey` از دیتابیس) در `pure_genus` هر دو برابر `▲ Origin/Swap2[Origin]/Mouth` و در `scale_genus` هر دو برابر `Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)` می‌شوند!
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/fractalNodeGrouping.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

### `P2-17` — افزودن سوییچ UI سه‌حالتهٔ «جنس گره» در داشبورد و تطابق کامل با سبد انتخاب (`ZoneLock`)
- [x] **هدف و علت ریشه‌ای:** در دسترس قرار دادن ۳ حالت موردنظر مالک در رابط کاربری داشبورد و اطمینان از اینکه اگر کاربر یک ردیف از حالت `pure_genus` یا `scale_genus` را وارد سبد انتخاب (`ZoneLock`) کرد، هم داشبورد و هم چارت زنده با همان کلید معامله‌ها و گره‌ها را فیلتر کنند.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/dashboard/NodeTypeTableView.tsx`
  - `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx`
  - `Pro-Charts/frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`
  - `Pro-Charts/frontend/src/flagpro/engine/zoneLock.ts` و `Pro-Charts/frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` و `zoneLockSummary.ts`
- **تغییر دقیق موردنیاز:**
  1. در انتخابگر گروه‌بندی جداول داشبورد (`NodeTypeTableView.tsx`, `BacktestAnalyzerView.tsx`, `DashboardValidationTab.tsx`) و کارت قوانین سبد (`ZoneLockRulesCard.tsx`) این ۳ گزینهٔ اصلی را قرار بده:
     - `pure_genus`: «جنس خالص گره (بدون تایم‌فریم و اسکیل)»
     - `scale_genus`: «جنس فراکتال گره (با حفظ اسکیل)»
     - `exact`: «با تایم‌فریم کامل»
     *(گزینه‌های قدیمی `tf_role_family` و `role_family` هم در تایپ و دراپ‌داون به‌عنوان گزینه‌های فرعی حفظ شوند تا سناریوهای ذخیره‌شدهٔ قبلی نشکنند).*
  2. در `engine/zoneLock.ts` (`boxAllowedByZoneLock` و `tradeMatchesZoneFilter`): هنگام تطابق `selectedZoneKeys`، علاوه بر چک کردن `exactKey`، کلیدهای `nodeGroupKeyOf(..., 'pure_genus')` و `nodeGroupKeyOf(..., 'scale_genus')` باکس/معامله را هم چک کن تا هر ردیفی که از حالت ۱ یا ۲ به سبد اضافه شد روی چارت زنده هم بدون نقص فیلتر شود!
- **دام‌ها:** اگر تغییر گروه‌بندی روی دیتای بزرگ بک‌تست محاسبه انجام می‌دهد، قانون لودینگ پروژه رعایت شود و دراپ‌داون قفل نکند؛ `docs/data-map/zone-lock.md` و `node-type-key.md` را با `dataMapCheck.mjs` چک کن.
- **تست TDD:** در `Pro-Charts/frontend/src/flagpro/__tests__/fractalNodeGrouping.test.ts` تست اضافه کن که یک قانون `ZoneLock` با کلید `Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)` هم معاملهٔ `M5` و هم معاملهٔ `M1` هم‌جنس را در `tradeAllowedByZoneLock` و `boxAllowedByZoneLock` تأیید می‌کند و گرهٔ غیرهم‌جنس را رد می‌کند.
- **دستورات راستی‌آزمایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/fractalNodeGrouping.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit`

---

## بخش ط — پذیرش نهایی و بستن فاز ۲ (۱ تسک)

### `P2-18` — تست یکپارچهٔ سراسری، پاریتی چارت/بک‌تست، بیلد نهایی و ثبت در `FLAGPRO_FEATURES_LOG.md`
- [x] **هدف:** اطمینان ۱۰۰٪ از اینکه تمام ۱۷ تسک قبلی بدون هیچ تداخل، نشت داده یا شکستن تست‌های قبلی کنار هم کار می‌کنند.
- **کارهای دقیق:**
  1. اجرای یکجای تمام تست‌های جدید فاز ۲:
     `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/services/__tests__/replayPrependStore.test.ts src/flagpro/__tests__/lsAndIpPhase2.test.ts src/flagpro/__tests__/lsNoTradeRule.test.ts src/flagpro/__tests__/swapMatcher.test.ts src/flagpro/__tests__/mouthReaction.test.ts src/flagpro/__tests__/rtpEngine.test.ts src/flagpro/__tests__/engulfEngine.test.ts src/flagpro/__tests__/scaleHierarchy.test.ts src/flagpro/__tests__/fractalNodeGrouping.test.ts`
  2. اجرای تست نقشهٔ داده، تایپ‌چک کامل و بیلد پروداکشن:
     `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit; npm run build`
  3. ثبت خلاصهٔ قابلیت‌ها و اصلاحات فاز ۲ در `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md`.

---

## بخش ی — اصلاحات تکمیلی چارت، `RTP`، `Swap` و ایزولهٔ زنجیرهٔ علّی (`P2-19` تا `P2-23` — ۲۰۲۶-۱۲-۲۳)

### `P2-19` — اصلاح تشخیص `RTP` به دو قله/درهٔ بلافاصله پشت‌سرهم در همان تایم‌فریم
- [x] **خلاصه:** حذف جست‌وجوی بین‌تایم‌فریمی (`±1 step`) و توقف فوری (`break`) روی اولین پیوت تأییدشدهٔ هم‌جهتِ قبل از نقطهٔ بازگشت در `frontend/src/flagpro/engine/rtpEngine.ts` + تست‌های `rtpEngine.test.ts` (معادل `N-87` در آرشیو، بند ۱۱۹ `FLAGPRO_FEATURES_LOG.md`).

### `P2-20` — حذف کامل تشخیص و رسم `RTP` در تایم‌فریم `1m` (`M5` به بالا)
- [x] **خلاصه:** رد کردن `box.tf === '1m'` در `rtpEngine.ts`، گارد دفاعی رسم در `overlay/flagProCanvasLayer.ts` و به‌روزرسانی `docs/data-map/node-boxes.md` (معادل `N-88`، بند ۱۱۹ `FLAGPRO_FEATURES_LOG.md`).

### `P2-21` — تنظیم مستقل نمایش `RTP` و `ENG` روی چارت (`showRtpLines` و `showEngulfLabels`)
- [x] **خلاصه:** افزودن `showRtpLines` و `showEngulfLabels` (پیش‌فرض `true`) به `types.ts`، `canvasOnly` (`useFlagProChartMount.tsx`)، `DISPLAY_ONLY_SETTINGS` (`tradeLedger.ts`) و `TRADE_ONLY_WARMUP_DENYLIST` (`warmupCacheKey.ts`)؛ دکمه‌های سریع بالای پنل و چک‌باکس‌های پایین در `FlagProSidebarPanel.tsx` + تست در `chartDisplayOnly.test.tsx` (معادل `N-89`، بند ۱۱۹).

### `P2-22` — اصلاح ریشه‌ای موتور `Swap`: حذف ارفاق ۵۰٪ ارتفاع باکس، منع سواپ از ریزگرهٔ درونی و اولویت هم‌اسکیل
- [x] **خلاصه:** حذف `halfHeight` و کد مردهٔ استخر سواپ در `swapMatcher.ts`/`boxExtension.ts`، شرط علّی `candPivotStartMs >= srcBox.formationTimeMs` برای تایم‌فریم درشت‌تر، و اولویت مطلق هم‌اسکیل همراه جایگزینی `S-<Role>` والد برنده + تست در `swapMatcher.test.ts` (معادل `N-90`، بند ۱۱۹).

### `P2-23` — دکمهٔ «نمایش زنجیره» جلوی «زنجیرهٔ علّی» در بنر فوکوس چارت
- [x] **خلاصه:** افزودن `causalChainBoxIds` در `chainEngine.ts`، حفظ اجداد علّی در `retainedBoxes` (`pipeline.ts`)، استیت `isolatedCausalChain` در `useFlagProStore.ts`، فیلتر انحصاری رسم باکس‌ها/خطوط در `flagProCanvasLayer.ts` و دکمهٔ `نمایش زنجیره` / `نمایش همه (خروج از زنجیره)` در `useFlagProChartMount.tsx` + تست در `causalChainIsolation.test.tsx` (معادل `N-91`، بند ۱۱۹).

---

### `P2-24` — منع سواپ شدنِ باکس تایم‌بالاتر (`H1 ▼`) به یک باکس تایم‌پایین‌تر (`M5 ▲`) که پایین‌تر و قبل از شکست شکل گرفته است
- [x] **هدف و علت ریشه‌ای:** روی چارت واقعی (`XAUUSD 1m`)، باکس `M5 ▲ Origin(W1,H4,H1,M15)` که پایین‌تر از باکس نزولی `H1 ▼` متولد شده و پیش از شکست سقف `H1 ▼` معاملهٔ خودش (`3586.73`) را باز کرده است، به‌غلط از `H1 ▼` (`Swap2[RS]`) تگ **`Swap3[RS]`** می‌گیرد و در «نمایش زنجیره» باکس نارنجی `H1 ▼` و باکس سبز قبلی وارد زنجیرهٔ علّی‌اش می‌شوند. علت ریشه‌ای در `isCaseB` داخل `swapMatcher.ts` (خطوط `106-117`) است که: (۱) برای باکس تایم‌فریم ریزتر (`stepDiff > 0`) هم اجازهٔ `isCaseB` بدون قرارگیری روی خط شکست می‌دهد؛ و (۲) پنجرهٔ زمانی `Math.max(candTfMs, srcTfMs) * 3` را بر اساس تایم‌فریمِ بزرگ‌ترِ والد (`H1` ← `3` ساعت!) باز می‌کند.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/swapMatcher.ts`: بلوک `Case B` در تابع `findBestSwapCandidateIndex` (خطوط `106-118`).
  - `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts`: افزودن تست جدید `P2-24`.
- **تغییر دقیق موردنیاز:**
  در `swapMatcher.ts` خطوط `106-118`:
  1. تعریف کن `const isDirectRs = srcId !== '' && cand.rsParentBoxId === srcId;` را **قبل** از بلوک `isCaseB` بیاور (تا یک‌بار حساب شود).
  2. شرط `if (!isCaseA)` را به **`if (!isCaseA && (isDirectRs || stepDiff <= 0))`** تغییر بده تا یک باکس تایم‌پایین‌ترِ غیراز `RS` مستقیم (مثل `M5 ▲` زیر `H1 ▼`) **هرگز** از مسیر `Case B` به `Swap`ِ باکس تایم‌بالاتر تبدیل نشود و فقط وقتی واقعاً روی خط شکست (`isCaseA`) نشسته باشد مجاز باشد.
  3. در `inBreakWave` (خطوط `113-115`): عبارت `Math.max(candTfMs, srcTfMs) * 3` را به **`candTfMs * 2`** و مبنای زمان را به **`Math.max(cand.confirmationTimeMs || 0, cand.formationTimeMs)`** تغییر بده تا تایم‌فریم والد (مثل `H1`) هیچ‌وقت پنجرهٔ عقب‌گردِ چندساعته برای باکس ریزتر ایجاد نکند.
  4. مقدار `overlapsBreakLeg` و `aliveAtBreak` بدون تغییر بمانند.
- **مراقب باش خراب نشود (دام‌ها):**
  - تست `P2-06` (`picks M15 ▲ originating at the entry edge of M5 ▼`) چون `stepDiff = -1 <= 0` است و `2_400_000 + 2 * 900_000 >= 2_700_000` دارد باید سبز بماند.
  - تست `P2-07` (`M1 ▲ RS` حاصل از شکست `M1 ▼ LS`) چون `isDirectRs === true` و `stepDiff === 0` است باید سبز بماند.
  - تمام تست‌های `P2-22` (`N-90`) و `nodeNaming.test.ts` (تست `Swap1[DP]`) باید سبز بمانند.
  - هیچ تغییری در `chainEngine.ts` یا `boxExtension.ts` لازم نیست؛ با قطع شدن `swapParentBoxId` اشتباه، زنجیرهٔ علّی در بنر و دکمهٔ «نمایش زنجیره» خودکار تمیز می‌شود.
- **تست TDD (اول قرمز، بعد سبز):**
  در `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts` قبل از اصلاح کد یک تست اضافه کن (بازتولید دقیق عکس مالک):
  - `srcH1Bear`: `tf: '1h'`, `isBullish: false`, `top: 3594`, `bottom: 3585`, `t1Ms: T0`, `formationTimeMs: T0 + 1h`, `confirmationTimeMs: T0 + 2h`, شکست روبه‌بالا روی `breakPrice: 3594` در `breakTimeMs: T0 + 4h`.
  - `candM5Bull`: `tf: '5m'`, `isBullish: true`, `top: 3586.7`, `bottom: 3575`, `t1Ms: T0 + 3h + 20m`, `formationTimeMs: T0 + 3h + 25m`, `confirmationTimeMs: T0 + 3h + 30m` (پایین‌تر از سقف `H1` و حدود ۳۰ دقیقه قبل از شکست سقف `H1`!).
  - انتظار: `findBestSwapCandidateIndex(...)` قبل از اصلاح `1` برمی‌گرداند (قرمز) و بعد از اصلاح **`-1`** برمی‌گرداند (سبز).
  - یک تست دوم (قرینه/مکمل): اگر `candM5Bull` واقعاً روی سقف `H1` (`[3593..3595]`) درست در لحظهٔ شکست تشکیل شده باشد (`isCaseA`)، همچنان `1` برمی‌گرداند.
- **دستورات راستی‌آزمایی نهایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/swapMatcher.test.ts src/flagpro/__tests__/causalChainIsolation.test.tsx src/flagpro/__tests__/nodeNaming.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit; npm run build`
  - ثبت در `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md` و تیک `[x]` روی `P2-24` در `Pro-Charts/tasks.md`.

---

### `P2-25` — ارتقای `Swap` از گرهٔ مینور (`1m`) به گرهٔ ماژور دربرگیرنده (`5m` و بالاتر) پس از تأیید ماژور
- [x] **هدف و علت ریشه‌ای:** طبق قانون قطعی مالک، وقتی یک باکس `A` می‌شکند، در لایو بازار ابتدا گرهٔ کوچک مینور `m` (مثلاً `1m ▲`) به‌عنوان `Swap`ِ `A` ثبت می‌شود؛ اما اگر جلوتر یک گرهٔ هم‌جهتِ درشت‌تر ماژور `M` (مثلاً `5m ▲`، و اگر `5m` را هم `15m` بلعید به `15m`) تأیید شد و هم سقف و هم کف `m` را درون خود دربرگرفت، `Swap` باید از `m` به **`M`** منتقل شود و برچسب `Swap` از روی `m` برداشته شود (بدون نگاه به آینده: قبل از تأیید `M`، همان `m` می‌ماند). در حال حاضر `Pass 2` در `boxExtension.ts` (خطوط `717-750`) هیچ مرحلهٔ ارتقای مینور→ماژور ندارد.
- **محل دقیق در کد:**
  - `Pro-Charts/frontend/src/flagpro/engine/boxExtension.ts`: پایان `applyForwardExtensionAndSwaps` (بلافاصله بعد از حلقهٔ `Pass 2` خط `750`) — افزودن `Pass 2.5: Minor-to-Major Swap Promotion` (و ایمپورت `SWAP_TF_STEP_IDX` از `./swapMatcher`).
  - `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts`: افزودن تست جدید `P2-25`.
- **تغییر دقیق موردنیاز:**
  در `boxExtension.ts` بلافاصله بعد از خط `750` (قبل از پایان `applyForwardExtensionAndSwaps`):
  1. یک تابع کمکی کوچک/حلقه روی باکس‌های `isSwap && _swapParentRef` بنویس و آن‌ها را بر اساس **`FLAGPRO_TF_SECONDS[b.tf]` صعودی** مرتب کن (یا در پله‌های `['1m', '5m', '15m', '1h', '4h', '1D']` پردازش کن) تا زنجیرهٔ `1m → 5m → 15m` در همان یک پاس کامل شود.
  2. برای هر گرهٔ سواپ مینور `m` با والد `parentA = m._swapParentRef`:
     - بازهٔ زمانی واقعیِ **تشکیل** `m` (نه `m.t2Ms`ِ امتدادیافته در Pass 1!) را حساب کن:
       - `mStart = m.shapeStartMs ?? m.t1Ms`
       - `mLeft = Math.min(m.topPivotTimeMs || mStart, m.bottomPivotTimeMs || mStart)`
       - `mRight = Math.max(m.topPivotTimeMs || 0, m.bottomPivotTimeMs || 0, m.formationTimeMs || 0, m.confirmationTimeMs || 0)`
     - از بین باکس‌های هم‌جهت (`sameDirIndices = m.isBullish ? bullCandIndices : bearCandIndices`)، **کوچک‌ترین تایم‌فریم ماژور `M`** (سپس نزدیک‌ترین `Math.abs(M.formationTimeMs - m.formationTimeMs)`) را پیدا کن که تمام شروط زیر را دارد:
       1. `M !== m && M !== parentA`
       2. `FLAGPRO_TF_SECONDS[M.tf] > FLAGPRO_TF_SECONDS[m.tf]`
       3. `Math.abs(SWAP_TF_STEP_IDX[M.tf] - SWAP_TF_STEP_IDX[parentA.tf]) <= 2` (حفظ سقف `±2` پله از `parentA`!)
       4. **بدون نگاه به آینده:** `M.confirmationTimeMs > 0 && (globalLiveTimeMs === 0 || M.confirmationTimeMs <= globalLiveTimeMs)`
       5. **بلعیده شدن کامل سقف و کف مینور درون ماژور:** `M.bottom <= m.bottom && M.top >= m.top`
       6. **هم‌پوشانی زمانیِ واقعیِ تشکیل (با پیوت/تشکیل، نه `t2Ms` امتدادیافته!):**
          `MStart = M.shapeStartMs ?? M.t1Ms`, `MLeft = Math.min(M.topPivotTimeMs || MStart, M.bottomPivotTimeMs || MStart)`, `MRight = Math.max(M.topPivotTimeMs || 0, M.bottomPivotTimeMs || 0, M.formationTimeMs || 0, M.confirmationTimeMs || 0)`، و شرط `MLeft <= mRight && MRight >= mLeft`
       7. گارد ضدچرخه: `(M.id === '' || M.id !== parentA.swapParentBoxId) && M !== parentA._swapParentRef`.
     - اگر `M` واجد شرایط پیدا شد (و در صورت `M.isSwap` بودن، اولویت `parentA` طبق همان قاعدهٔ `srcRank`/`prevRank` خطوط `723-730` بر والد فعلی `M` برتری داشت یا مساوی بود):
       - **انتقال `Swap` به `M`:** `M.isSwap = true`, `M.isSwapBull = m.isSwapBull`, `M.swapSourceRole = m.swapSourceRole`, `M.swapParentBoxId = parentA.id`, `M._swapParentRef = parentA`, `M.swapBreakTimeMs = m.swapBreakTimeMs` + آپدیت `M.rsTags` (`S-${m.swapSourceRole}` و حذف `S-` قبلی `M` در صورت جایگزینی).
       - **پاک کردن `Swap` از مینور `m`:** ذخیرهٔ `oldRole = m.swapSourceRole`، سپس `m.isSwap = false; m.isSwapBull = false; m.swapSourceRole = ''; m.swapParentBoxId = undefined; m._swapParentRef = undefined; m.swapBreakTimeMs = 0;` و حذف تگ `S-${oldRole}` از `m.rsTags`.
       - **حفظ پیوستگی فرزندان احتمالی:** اگر باکس سومی `child` وجود داشت که `child._swapParentRef === m` (یا `child.swapParentBoxId === m.id` و `child !== M`) بود، به `child.swapParentBoxId = M.id; child._swapParentRef = M;` ارجاع شود.
     - اگر `M` هنوز در لیست تأییدشده‌ها نبود (لایو قبل از تشکیل `M`)، هیچ تغییری رخ ندهد و `m` همچنان `Swap`ِ `parentA` بماند.
     - نکته: در حلقهٔ `while` / ترتیب صعودی TF، اگر `m` (`1m`) به `M1` (`5m`) ارتقا یافت و سپس `M2` (`15m`) هم `M1` را دربرگرفته بود (و هنوز داخل `±2` پله از `parentA` بود)، `M1` نیز به `M2` ارتقا می‌یابد.
- **مراقب باش خراب نشود (دام‌ها):**
  - **هرگز** از `t2Ms`ِ پس از Pass 1 برای چک هم‌پوشانی زمانی استفاده نکن؛ یک `1m` نشکسته تا ۲ ساعت بعد امتداد پیدا می‌کند و نباید توسط یک `5m` جدید و بی‌ربط بلعیده شود!
  - اگر فقط بخشی از `m` داخل `M` بود (مثلاً `m.top > M.top` یا `m.bottom < M.bottom`) ارتقا انجام نشود — هر دو لبهٔ `m` باید داخل `M` باشند.
  - معاملهٔ قبلی `m` در لایو اگر پیش از تأیید `M` باز شده باشد در `tradeLedger` / `tradePass` سر جایش می‌ماند و حذف نمی‌شود.
  - خروجی در هر دو حالت عادی و `fastSaturated: true` (`swapWorkspace`) باید ۱۰۰٪ یکسان بماند.
- **تست TDD (اول قرمز، بعد سبز):**
  در `Pro-Charts/frontend/src/flagpro/__tests__/swapMatcher.test.ts` قبل از اصلاح کد این سناریوها را با `applyForwardExtensionAndSwaps` بنویس:
  1. **قبل از تأیید `5m`:** باکس نزولی `M5 ▼` (`A`) می‌شکند، فقط `M1 ▲` (`m`) روی خط شکست وجود دارد ← `m.isSwap === true` و `m.swapParentBoxId === A.id`.
  2. **پس از تأیید `5m` دربرگیرنده:** باکس صعودی `M5 ▲` (`M`) با `M.bottom <= m.bottom && M.top >= m.top` و هم‌پوشان با بازهٔ تشکیل `m` اضافه و تأیید می‌شود ← `M.isSwap === true`, `M.swapParentBoxId === A.id`, `M.rsTags` شامل `S-<role>` است، **و** `m.isSwap === false`, `m.swapParentBoxId === undefined` و `S-<role>` از `m.rsTags` حذف شده است (با پاریتی کامل `fastSaturated: true/false`).
  3. **جلوگیری از بلعیده شدن توسط `5m` آیندهٔ بی‌ربط:** اگر `M` دو ساعت بعد از تشکیل `m` در همان قیمت ساخته شده باشد، ارتقا رخ نمی‌دهد (`m` همچنان `Swap` می‌ماند).
  4. **زنجیرهٔ `1m → 5m → 15m`:** وقتی `A` از `M5` است، `1m` توسط `5m` و `5m` توسط `15m` در همان بازه بلعیده شده باشند ← `15m` (`stepDiff = -1` نسبت به `M5`) برندهٔ نهایی `Swap` می‌شود و `1m` و `5m` هر دو `isSwap === false` می‌شوند.
- **دستورات راستی‌آزمایی نهایی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/swapMatcher.test.ts src/flagpro/__tests__/nodeNaming.test.ts src/flagpro/__tests__/causalChainIsolation.test.tsx src/flagpro/__tests__/backtestIncrementalBoxes.test.ts`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit; npm run build`
  - ثبت در `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md` و تیک `[x]` روی `P2-25` در `Pro-Charts/tasks.md`.


---

### `P2-26` - دکمهٔ نمایش اجزای توضیح علّی کنار شرح کامل گره
- [ ] **هدف:** کنار متن توضیح کامل گره در HUD یا پنجرهٔ اطلاعات، که نمونه‌ای از آن شامل «گره H1 نزولی، نقش LS ماقبل کف مستقل، گره Swap نسل یک و حاصل شکست ...» است، یک دکمهٔ قابل کلیک اضافه شود. با کلیک روی آن، تمام گره‌ها و نقش‌هایی که در همان توضیح استفاده شده‌اند به‌صورت قابل فهم نمایش داده شوند.
- **رفتار مورد انتظار:**
  1. دکمه کنار `focusedPassport.descriptionFa` و در صورت وجود در کارت هاور `passport.descriptionFa` قرار بگیرد و به وضعیت focus یا isolate فعلی وابسته نباشد.
  2. با کلیک، یک پنل یا popover جزئیات باز شود و برای هر جزء، `tfTag`، جهت، نقش، نسل Swap، عنوان نمایشی گره و دلیل رابطه را نشان دهد. برای نمونه باید بتواند گره H4، گره DP، گره LS ماقبل IP مستقل، گره Origin یا RS و گره Swap نسل یک یا چند را جداگانه نشان دهد.
  3. همان گره‌های شرح‌داده‌شده روی چارت نیز با هایلایت مشخص شوند و با کلیک روی هر ردیف، چارت روی باکس مربوط scroll یا focus کند. گره‌های علّی، اجداد Swap، والد DP و پیوت مستقل مرتبط باید از داده‌های واقعی پاسپورت resolve شوند.
  4. متن توضیح فعلی بدون تغییر باقی بماند. دکمه فقط جزئیات قابل پیمایش آن را باز کند و برای گره‌های بدون رابطه، دکمه یا ردیف جعلی تولید نشود.
  5. بستن پنل، کلیک دوباره، `Esc` و تغییر گره فوکوس‌شده باید وضعیت جزئیات را پاک یا با گره جدید همگام کند. عملکرد `نمایش زنجیره` فعلی نباید مختل شود.
- **داده و پیاده‌سازی پیشنهادی:**
  - `frontend/src/flagpro/engine/chainEngine.ts`: تولید فهرست ساخت‌یافتهٔ اجزای توضیح، شامل `boxId`، تایم‌فریم، نقش، رابطه، نسل و متن دلیل در پاسپورت. فهرست باید از `causalChainBoxIds`، اجداد Swap، `dpLinks`، `reactedByIps` و پیوندهای LS یا Origin استفاده کند.
  - `frontend/src/flagpro/types.ts`: افزودن نوعی مانند `PassportExplanationNodeRef` و فیلد اختیاری آن روی پاسپورت با حفظ سازگاری snapshotهای قدیمی.
  - `frontend/src/flagpro/overlay/useFlagProChartMount.tsx`: افزودن دکمه، پنل جزئیات، focus یا scroll روی باکس انتخاب‌شده و اتصال به `Esc` و بستن پنل.
  - `frontend/src/flagpro/overlay/flagProCanvasLayer.ts`: رسم هایلایت موقت اجزای توضیح در زمان باز بودن پنل، با حذف هایلایت هنگام بستن.
  - در صورت نیاز `frontend/src/flagpro/store/useFlagProStore.ts` برای state جزئیات توضیح و شناسهٔ ریشه.
- **معیار پذیرش:**
  - برای یک نمونهٔ واقعی که متن آن H1 نزولی، LS ماقبل IP، Swap نسل یک و شکست والد را توضیح می‌دهد، دکمه همهٔ گره‌های قابل استناد را نشان دهد و هر ردیف به `boxId` واقعی متصل باشد.
  - گره‌های H4، DP و والد یا جد Swap در صورت وجود در شرح، جداگانه قابل مشاهده و focus باشند.
  - برای گره‌ای که هیچ جزء قابل resolve ندارد، متن فعلی حفظ شود و UI خالی یا خطایابی‌شده نمایش داده نشود.
  - وضعیت جزئیات در normal، worker و replay یکسان باشد و با `showRtpLines` یا `showEngulfLabels` تداخل نکند.
- **TDD پیشنهادی:** افزودن تست `explanationNodeRefs.test.tsx` برای ساخت refs از پاسپورت، نمایش دکمه، بازشدن فهرست H4/DP/LS/Swap و focus هر ردیف. تست بستن با `Esc` و نبودن ردیف جعلی نیز اضافه شود.
- **اعتبارسنجی:**
  - `cd D:\work\tradingview\Pro-Charts\frontend; npx vitest run src/flagpro/__tests__/explanationNodeRefs.test.tsx src/flagpro/__tests__/causalChainIsolation.test.tsx`
  - `cd D:\work\tradingview\Pro-Charts\frontend; node scripts/dataMapCheck.mjs; npx tsc --noEmit; npm run build`

---

### `P2-27` — نمایش پیش‌فرض باکس‌های کم‌رنگ روی چارت با اختلاف شدت ملایم

- [ ] **هدف** از لحظهٔ باز شدن چارت، همهٔ باکس‌ها به همان اندازه‌ای کم‌رنگ باشند که امروز بعد از انتخاب یک باکس، بقیهٔ باکس‌ها دیده می‌شوند. حتی در نواحی شلوغ، مرز هر باکس و کندل‌های زیر آن با چشم قابل تشخیص باشند.
- **رفتار مورد انتظار**
  1. رنگ اصلی هر باکس حفظ شود. شدت رنگ حاشیه و زمینه بر اساس حالت فعلی باکس‌های انتخاب‌نشده در زمان فوکوس تنظیم شود. مرجع حاشیه آلفای `0.22` و مرجع زمینه `boxFillOpacity * 0.25` است که با تنظیم پیش‌فرض فعلی به `0.02` می‌رسد.
  2. بین باکس‌ها اختلاف شدت جزئی و ثابت وجود داشته باشد تا باکس‌های روی هم از هم قابل تشخیص باشند. هیچ باکسی در حالت عادی آن‌قدر پررنگ نشود که کندل‌ها را بپوشاند یا آن‌قدر محو شود که مرزش گم شود.
  3. با کلیک، فقط باکس انتخاب‌شده مثل قبل زرد و برجسته شود. بقیه دوباره کم‌رنگ نشوند. با لغو انتخاب، همان ظاهر ملایم اولیه برگردد.
- **محل تغییر** در `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` شدت رنگ `strokeColor` و `fillAlpha` را مستقل از شرط `dimmed` تنظیم کن. فعال کردن دائمی این شرط برچسب‌ها، خط وسط و نشانگرهای واکنش را هم مخفی می‌کند. تنظیمات نمایش، رفتار «نمایش زنجیره» و منطق تحلیل گره‌ها حفظ شوند.
- **معیار پذیرش و تست** در `frontend/src/flagpro/__tests__/chartDisplayOnly.test.tsx` حالت اولیه، انتخاب و لغو انتخاب را پوشش بده. روی یک نمای ثابت با چند باکس تودرتو، قبل و بعد از انتخاب بررسی کن که فقط باکس انتخابی برجسته شود، اختلاف شدت بقیه ملایم بماند و در حالت عادی برچسب‌های فعال و کندل‌ها خوانا باشند.
- **راستی‌آزمایی** در پوشهٔ `frontend` تست‌های `chartDisplayOnly.test.tsx` و `causalChainIsolation.test.tsx`، سپس `node scripts/dataMapCheck.mjs`، `npx tsc --noEmit` و `npm run build` را اجرا کن.
