# تسک‌های فیلتر ضد درجا زدن، بازطراحی تب‌بندی و موتور حقیقت‌سنج آماری پایتونی در «آزمون اعتبارسنجی» (`F-08`: `V-02` تا `V-12`)

> **مخصوص مدل اجرایی (Cheap/Fast Execution Model):** این سند طبق استاندارد `cheap-model-task-handoff` نوشته شده است. تسک‌ها را به ترتیب `V-02` ← `V-03` ← `V-04` ← `V-05` ← `V-06` ← `V-07` ← `V-08` ← `V-09` ← `V-10` ← `V-11` ← `V-12` اجرا کن.
> **قانون مخزن (`GEMINI.md`):** بدون دستور مستقیم کاربر `git commit` یا `git push` نزن. تمام مبالغ دلاری نمایشی (`$`) حتماً از `formatWholeDollar` رد شوند.

---

## V-02 — موتور محاسبهٔ «حداکثر مدت درجا زدن اکوئیتی (`maxStagnationDays`)» و «آمار ماه‌به‌ماه (`profitableMonths`)» + نقشهٔ داده

- **هدف و علت ریشه‌ای:**
  در حال حاضر نه آزمون اعتبارسنجی و نه تحلیلگر هوشمند «طولانی‌ترین مدت نرسیدن اکوئیتی به سقف جدید» و «پراکندگی سود در ماه‌های سال» را محاسبه نمی‌کنند؛ در نتیجه سبدی که مثلاً ۶ ماه متوالی (برج ۴ تا برج ۱۰) فقط درجا زده و اسپرد/کمیسیون سوزانده اما در ۲ ماه دیگر سود بزرگ داشته، پایدار تشخیص داده می‌شود. باید یک تابع خالص و واحد در `analyticsEngine.ts` این دو شاخص را حساب کند.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/analyticsEngine.ts` — بلافاصله بعد از `computeWeeklyStats` (حدود خطوط ۱۲۰۰ تا ۱۲۲۳).
  - ایجاد فایل جدید نقشهٔ داده: `docs/data-map/stagnation-monthly.md` و افزودن لینک آن به جدول `Result numbers` در `docs/data-map/README.md` (حدود خط ۳۲).

- **تغییر دقیق موردنیاز:**
  ۱. در `frontend/src/flagpro/dashboard/analyticsEngine.ts` تایپ‌ها و تابع خالص زیر را Export کن:
  ```ts
  export interface MonthlyCell {
    monthKey: string; // 'YYYY-MM' (UTC)
    labelShort: string; // 'MM' (یا 'YY/MM' اگر کل بازه در بیش از یک سال میلادی باشد)
    trades: number;
    netMoney: number;
    state: 'profit' | 'loss_or_flat' | 'no_trade';
  }

  export interface StagnationMonthlyStats {
    maxStagnationDays: number;
    activeMonths: number;
    profitableMonths: number;
    totalMonths: number;
    profitableMonthsPct: number | null;
    monthlyCells: MonthlyCell[];
  }
  ```
  ۲. منطق دقیق `computeStagnationStats(trades: EvaluatedMoneyTrade[], rangeFromMs: number, rangeToMs: number): StagnationMonthlyStats`:
  - فقط معاملات بسته‌شده (`t.isClosed !== false`) را در نظر بگیر.
  - **محاسبهٔ `maxStagnationDays`:**
    - اگر هیچ معاملهٔ بسته‌شده‌ای نیست: `maxStagnationDays = 0`.
    - در غیر این صورت، معاملات بسته‌شده را بر اساس زمان خروج واقعی `exitMs = t.exitTimeMs || t.setup.entryTimeMs` صعودی مرتب کن (تای‌بریک: `t.setup.entryTimeMs` سپس `t.setup.id`).
    - نقطهٔ شروع سقف: `anchorMs = rangeFromMs > 0 ? Math.min(rangeFromMs, firstExitMs) : firstExitMs`، `cumNet = 0`، `peakNet = 0`، `peakTimeMs = anchorMs`، `maxStagMs = 0`.
    - روی هر معاملهٔ بسته‌شده به ترتیب خروج:
      `cumNet = Number((cumNet + t.netMoney).toFixed(4))`؛
      ابتدا فاصلهٔ زمانی از آخرین سقف تا این نقطه را بسنج: `if (exitMs > peakTimeMs) maxStagMs = Math.max(maxStagMs, exitMs - peakTimeMs)`؛
      سپس اگر سقف جدید زده شد (`cumNet > peakNet + 1e-6`): `peakNet = cumNet` و `peakTimeMs = exitMs`.
    - پس از حلقه، اگر تا انتهای بازهٔ بک‌تست (`rangeToMs > peakTimeMs`) سقف جدیدی ثبت نشده (رکود انتهایی)، `maxStagMs = Math.max(maxStagMs, rangeToMs - peakTimeMs)`.
    - خروجی: `maxStagnationDays = Math.max(0, Math.round(maxStagMs / 86_400_000))`.
  - **محاسبهٔ `monthlyCells` و `profitableMonthsPct`:**
    - هر معاملهٔ بسته‌شده را مثل `computeWeeklyStats` بر اساس ماه تقویمی UTC زمان ورود (`t.setup.entryTimeMs` -> `UTCFullYear` و `UTCMonth`) در یک `Map<string, { trades: number; netMoney: number }>` جمع بزن.
    - اگر `rangeToMs >= rangeFromMs && rangeFromMs > 0`، تمام ماه‌های تقویمی UTC از ماهِ `rangeFromMs` تا ماهِ `rangeToMs` (شامل هر دو سر) را به ترتیب زمانی بساز (`totalMonths = monthlyCells.length`)؛ اگر بازه معتبر نبود، از اولین تا آخرین ماهِ معاملات بساز.
    - برای هر ماه: اگر `trades === 0` ← `state = 'no_trade'`؛ اگر `netMoney > 0` ← `state = 'profit'`؛ در غیر این صورت (`trades > 0 && netMoney <= 0`) ← `state = 'loss_or_flat'`.
    - `activeMonths` = تعداد ماه‌های دارای `trades > 0`؛ `profitableMonths` = تعداد ماه‌های دارای `state === 'profit'`؛ `profitableMonthsPct = activeMonths > 0 ? Number(((profitableMonths / activeMonths) * 100).toFixed(1)) : null`.
  ۳. فایل `docs/data-map/stagnation-monthly.md` را با `- Detect: max_?stagnation|profitable_?months|compute_?stagnation_?stats` بساز، ردیف `analyticsEngine.ts` (`compute, define`) را وارد کن و لینک `[stagnation-monthly](stagnation-monthly.md)` را به `docs/data-map/README.md` اضافه کن.

- **مراقب باش خراب نشود (دام‌ها):**
  - **دام نقشهٔ داده (`expectancy.md`):** در نام هیچ متغیر، فیلد یا تابعی از کلمهٔ `streak` استفاده نکن، چون `docs/data-map/expectancy.md` الگوی `streak` را رصد می‌کند و باعث خطای `dataMapCheck.mjs` می‌شود!
  - معاملات باز (`t.isClosed === false`) نباید وارد جمع ماهانه یا محاسبهٔ سقف بسته شوند.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست جدید: `frontend/src/flagpro/__tests__/stagnationMonthly.test.ts`.
  - سناریوی ۱: استراتژی در ماه ۱ سود `+$100` می‌دهد، از ماه ۲ تا ماه ۷ (۱۸۰ روز) ۶ معامله می‌زند که جمعشان `-$5` است (سقف جدید نمی‌زند)، و در ماه ۸ سود `+$200` می‌سازد ← باید `maxStagnationDays` حدود `180..215` روز باشد، `activeMonths === 8`، `profitableMonths === 2`، و ماه‌های ۲ تا ۷ وضعیت `'loss_or_flat'` داشته باشند.
  - سناریوی ۲: استراتژی در ماه ۴ به سقف `+$150` می‌رسد و تا پایان سال (`rangeToMs` در ماه ۱۰) یا معامله نمی‌زند یا درجا می‌زند ← رکود انتهایی (`rangeToMs - peakTimeMs`) باید در `maxStagnationDays` لحاظ شود (~۱۸۰ روز).
  - سناریوی ۳: لیست خالی یا فقط معاملات باز ← `maxStagnationDays === 0` و `profitableMonthsPct === null`.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/stagnationMonthly.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-03 — فیلتر خودکار ضد رکود فصلی در موتور «آزمون اعتبارسنجی» (`validationLab.ts`)

- **هدف و علت ریشه‌ای:**
  در `validationLab.ts` تابع `buildZoneStabilityRows` فقط درصد انتخاب (`selectedPct`)، درصد برش‌های مثبت و وین‌ریت کل OOS را چک می‌کند؛ بنابراین ناحیه‌ای که نصف سال (مثلاً ۶ ماه پیاپی) درجا زده یا ضرر داده ولی در چند هفته سود سنگین کرده، برچسب `'stable'` می‌گیرد و وارد سبد می‌شود. باید آستانهٔ «حداکثر روز رکود مجاز» و «حداقل درصد ماه‌های سودده» به تنظیمات اعتبارسنجی و جدول پایداری اضافه شود.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/validationLab.ts`:
    - `ValidationLabConfig` و `DEFAULT_VALIDATION_LAB_CONFIG` (خطوط ۲۳ تا ۵۵)
    - `buildAutoValidationConfig` (خطوط ۶۲ تا ۹۲) و `sanitizeValidationConfig` (خطوط ۱۰۲ تا ۱۲۴)
    - `ZoneStabilityRow` و `buildZoneStabilityRows` (خطوط ۴۳۶ تا ۵۲۹)
    - فراخوانی‌های `buildZoneStabilityRows` در `runWalkForwardValidation` (خطوط ۷۱۲ تا ۷۱۵) و `runPurgedKFoldValidation` (خطوط ۸۸۰ تا ۸۸۱).
  - `docs/data-map/stagnation-monthly.md` (افزودن ردیف `validationLab.ts`).

- **تغییر دقیق موردنیاز:**
  ۱. دو فیلد جدید به `ValidationLabConfig` اضافه کن:
  - `maxStagnationDays: number` (حداکثر رکود مجاز به روز؛ `0` یعنی غیرفعال. پیش‌فرض در `DEFAULT_VALIDATION_LAB_CONFIG`: `90`).
  - `stableMinProfitableMonthsPct: number` (حداقل درصد ماه‌های فعالِ سودده؛ `0..100`. پیش‌فرض: `60`).
  ۲. در `sanitizeValidationConfig`: هر دو فیلد را با `num(...)` پاک‌سازی کن (`maxStagnationDays` با حداقل `0`، و `stableMinProfitableMonthsPct` بین `0` تا `100`) تا تنظیمات قبلی `localStorage` بدون خطا مهاجرت کنند.
  ۳. در `buildAutoValidationConfig`: بر اساس طول بازه (`spanDays`):
  - اگر `spanDays < 60` (بک‌تست کوتاه‌تر از ۲ ماه): `maxStagnationDays = 0` و `stableMinProfitableMonthsPct = 0` بگذار تا بک‌تست‌های کوتاه ۲ هفته‌ای یا ۱ ماهه قفل نشوند!
  - اگر `spanDays >= 60`:
    - `strict`: `maxStagnationDays = Math.max(45, Math.round(spanDays * 0.22))` (در بک‌تست ۱ ساله حدود ۸۰ روز)، `stableMinProfitableMonthsPct = 70`
    - `balanced`: `maxStagnationDays = Math.max(60, Math.round(spanDays * 0.30))` (در بک‌تست ۱ ساله حدود ۱۱۰ روز)، `stableMinProfitableMonthsPct = 60`
    - `relaxed`: `maxStagnationDays = Math.max(90, Math.round(spanDays * 0.45))` (در بک‌تست ۱ ساله حدود ۱۶۵ روز)، `stableMinProfitableMonthsPct = 50`
  ۴. به `ZoneStabilityRow` فیلدهای `maxStagnationDays: number`، `activeMonths: number`، `profitableMonths: number`، `totalMonths: number`، `profitableMonthsPct: number | null` و `monthlyCells: MonthlyCell[]` را اضافه کن.
  ۵. در `buildZoneStabilityRows(slices, config, rangeFromMs?, rangeToMs?)`:
  - معاملات OOS متعلق به هر `zoneKey` را در آرایهٔ `zoneOosTrades: EvaluatedMoneyTrade[]` جمع کن و `computeStagnationStats(zoneOosTrades, rangeFromMs ?? 0, rangeToMs ?? 0)` را صدا بزن (در Walk-Forward بازهٔ `oosStartMs..oosEndMs` و در Purged K-Fold بازهٔ `minTimeMs..maxTimeMs` را پاس بده؛ همچنین یک‌بار بیشتر `buildZoneStabilityRows` را در خطوط ۷۱۲–۷۱۳ صدا نزن — خروجی را در متغیر بریز!).
  - شرط ارتقا به `status = 'stable'` (خطوط ۵۰۶ تا ۵۱۱): علاوه بر ۳ شرط فعلی، بررسی کن:
    - `stagnationOk = config.maxStagnationDays <= 0 || stag.maxStagnationDays <= config.maxStagnationDays`
    - `monthsOk = config.stableMinProfitableMonthsPct <= 0 || stag.activeMonths < 3 || (stag.profitableMonthsPct ?? 0) >= config.stableMinProfitableMonthsPct`
    اگر ۳ شرط قبلی برقرار بود ولی `stagnationOk` یا `monthsOk` برقرار نبود، وضعیت ناحیه `'mixed'` شود (نه `'stable'`) تا وارد سبد خودکار نشود.
  ۶. همچنین `oosStagnation: StagnationMonthlyStats` را روی `WalkForwardSeriesResult` (از روی `oosSim.evaluatedTrades` در بازهٔ `oosStartMs..oosEndMs`) و روی `PurgedKFoldResult` (در بازهٔ `minTimeMs..maxTimeMs`) قرار بده تا کارت خلاصهٔ کل سبد هم عدد رکود و ماه‌های مثبت کل OOS را داشته باشد.

- **مراقب باش خراب نشود (دام‌ها):**
  - وقتی `activeMonths < 3` است (مثلاً بک‌تست کوتاه یا ناحیهٔ کم‌تکرار `H1`)، شرط `monthsOk` نباید ناحیه را به خاطر درصد ماهانه رد کند.
  - تست‌های قبلی `validationLabWalkForward.test.ts`، `validationLabPurgedKFold.test.ts` و `validationLabAutoPreset.test.ts` که روی بازه‌های کوتاه (مثلاً ۲۰ تا ۴۰ روز) اجرا می‌شوند با قاعدهٔ `spanDays < 60 -> 0` و مقادیر پیش‌فرض سازگار بمانند و نشکنند.
  - ردیف `validationLab.ts` (`use, carry, define`) را به `docs/data-map/stagnation-monthly.md` اضافه کن.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/validationLabStagnation.test.ts`.
  - سناریو: در یک بک‌تست ۳۶۰ روزه با دو ناحیهٔ `Zone_YearRound` (در هر ۱۲ ماه سودده، حداکثر رکود ۲۵ روز) و `Zone_6MonthDead` (ماه‌های ۱ تا ۳ سود عالی، ماه‌های ۴ تا ۱۰ معامله با برآیند منفی/صفر و رکود ۲۰۰ روزه، ماه‌های ۱۱ و ۱۲ سود عالی — به‌طوری که وین‌ریت کل و درصد برش‌های مثبتش بالای ۵۵٪ باشد):
    - با `maxStagnationDays: 90` و `stableMinProfitableMonthsPct: 60`، `Zone_YearRound` باید `status === 'stable'` شود و در `stableZoneKeys` بیاید، اما `Zone_6MonthDead` باید `status === 'mixed'` بگیرد و از `stableZoneKeys` حذف شود!

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationLabStagnation.test.ts src/flagpro/__tests__/validationLabWalkForward.test.ts src/flagpro/__tests__/validationLabPurgedKFold.test.ts src/flagpro/__tests__/validationLabAutoPreset.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-04 — سورت ستون‌ها (`Sort`)، نوار ماه‌به‌ماه، و چک‌باکس انتخاب دستی در جدول «پایداری نواحی» (`DashboardValidationTab.tsx`)

- **هدف و علت ریشه‌ای:**
  در `DashboardValidationTab.tsx` جدول «پایداری نواحی در سراسر برش‌ها» (خطوط ۷۲۱ تا ۷۶۸) هیچ مرتب‌سازی (`Sort`) ندارد (پایدارها، نیمه‌پایدارها و ناپایدارها قاطی نمایش داده می‌شوند)، کاربر نمی‌تواند عملکرد ماه‌به‌ماه هر ناحیه را ببیند، و دکمهٔ «ساخت سبد» کورکورانه همهٔ نواحی پایدار را برمی‌دارد بدون اینکه کاربر بتواند تیک نواحی دلخواه را بزند یا بردارد.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`:
    - `NUM_FIELDS` (خطوط ۶۶ تا ۷۶) برای ۲ فیلد عددی جدید (`maxStagnationDays` و `stableMinProfitableMonthsPct`)
    - `SummaryCard` (خطوط ۹۲ تا ۱۲۷)
    - دکمهٔ ساخت سبد (خطوط ۵۸۰ تا ۵۹۵)
    - جدول «پایداری نواحی در سراسر برش‌ها» (خطوط ۷۲۱ تا ۷۶۸)
  - استفاده از هوک آمادهٔ پروژه: `useTableSort` در `frontend/src/flagpro/dashboard/tableSort.ts`.

- **تغییر دقیق موردنیاز:**
  ۱. به `NUM_FIELDS` دو ردیف جدید اضافه کن:
  - `{ key: 'maxStagnationDays', label: 'حداکثر رکود مجاز اکوئیتی (روز، ۰=خاموش)', min: 0, presets: [0, 60, 90, 120] }`
  - `{ key: 'stableMinProfitableMonthsPct', label: 'حداقل ٪ ماه‌های سودده (پایداری)', min: 0, max: 100, presets: [0, 60, 70, 80] }`
  ۲. در `SummaryCard` دو خط اطلاعاتی مفید اضافه کن (وقتی `stagnation` پاس داده شد):
  - `حداکثر رکود`: `{maxStagnationDays} روز` (اگر بالای `config.maxStagnationDays` بود با رنگ `fp-warn` / `fp-loss`)
  - `ماه‌های سودده`: `{profitableMonths}/{activeMonths}` (`{profitableMonthsPct}%`).
  ۳. **سورت کامل جدول «پایداری نواحی در سراسر برش‌ها» با `useTableSort`:**
  - کلید پیش‌فرض سورت: `defaultKey = 'status'` و `defaultDesc = true`.
  - تابع ارزش‌دهی سورت (`stabilitySortValue(row: ZoneStabilityRow, key: string)` — آن را به‌صورت تابع خالص Export کن تا مستقیم تست شود!):
    - برای `'status'`: عدد ترکیبی برگردان تا در حالت نزولی (`desc = true`) **همهٔ `stable`ها اول بیایند، بعد `mixed`، بعد `unstable`**، و داخل هر گروه به ترتیب `oosNetMoney` نزولی مرتب شوند! (مثلاً `rankBase = row.status === 'stable' ? 2e9 : row.status === 'mixed' ? 1e9 : 0` به علاوهٔ `Math.max(-5e8, Math.min(5e8, row.oosNetMoney))`).
    - برای `'zoneKey'`: `row.zoneKey`
    - برای `'selectedPct'`: `row.selectedPct`
    - برای `'oosTrades'`: `row.oosTrades`
    - برای `'oosWinRate'`: `row.oosWinRate`
    - برای `'oosProfitFactor'`: `Number.isFinite(row.oosProfitFactor) ? row.oosProfitFactor : 999999`
    - برای `'oosNetMoney'`: `row.oosNetMoney`
    - برای `'maxStagnationDays'`: `row.maxStagnationDays`
    - برای `'profitableMonthsPct'`: `row.profitableMonthsPct ?? -1`
  - روی هدر تمام این ستون‌ها `onClick={() => toggleSort(...)}` و `arrow(...)` و `cursor-pointer select-none` بگذار.
  ۴. **ستون جدید «نوار ماهانه» و «رکود»:**
  - ستون `حداکثر رکود`: نمایش `{r.maxStagnationDays}d` با رنگ هشدار اگر از سقف رد شده است.
  - ستون `ماه‌های سودده`: نمایش `{r.profitableMonths}/{r.activeMonths}` + در کنارش یک نوار افقی ظریف از مربع‌های کوچک (`w-2 h-3 rounded-[2px]`) به ازای `r.monthlyCells`:
    - `'profit'` ← سبز (`var(--fp-profit)`)
    - `'loss_or_flat'` ← قرمز (`var(--fp-loss)`)
    - `'no_trade'` ← خاکستری کم‌رنگ (`var(--fp-border)`)
    - با `title` فارسی/LTR روی هر خانه: `${cell.monthKey}: ${formatWholeDollar(cell.netMoney, { signed: true })} (${cell.trades} معامله)` تا کاربر با بردن موس ببیند دقیقاً از برج ۴ تا برج ۱۰ چه اتفاقی افتاده است!
  ۵. **چک‌باکس انتخاب دستی نواحی:**
  - یک `checkedZones: Set<string>` در استیت نگه دار که هر بار خروجی اعتبارسنجی عوض می‌شود، به‌طور پیش‌فرض با `new Set(stableZoneKeys)` پر شود.
  - ستون اول جدول یک چک‌باکس برای تیک زدن/برداشتن تک‌تک نواحی داشته باشد (حتی کاربر بتواند یک ناحیهٔ `mixed` خوش‌رفتار را دستی اضافه کند یا یک ناحیهٔ `stable` را خط بزند).
  - بالای جدول دکمه‌های کوچک «انتخاب فقط پایدارها ({stableZoneKeys.length})» و «پاک کردن همه» بگذار.
  - دکمهٔ «ساخت سبد» از `Array.from(checkedZones)` استفاده کند (`ساخت سبد از نواحی انتخابی (${checkedZones.size})`) و وقتی `checkedZones.size === 0` است غیرفعال باشد.

- **مراقب باش خراب نشود (دام‌ها):**
  - مبالغ دلاری در `title` خانه‌های ماهانه حتماً با `formatWholeDollar` ساخته شوند (قانون `Whole Dollars Only`).
  - ردیف `DashboardValidationTab.tsx` (`show, use`) را در `docs/data-map/stagnation-monthly.md` ثبت کن.
  - تست موجود `validationLabUiSource.test.ts` را چک کن که با تغییر متن دکمه تداخل نداشته باشد (در صورت نیاز assertion آن را با برچسب جدید هم‌تراز کن).

- **تست TDD (اول قرمز، بعد سبز):**
  - در فایل تست `frontend/src/flagpro/__tests__/validationLabStagnation.test.ts` (یا `zoneSortValue.test.ts`):
    - تست کن `stabilitySortValue` با `sortByKey` در حالت پیش‌فرض (`status` نزولی) ردیف‌های `stable` را بالای `mixed` و `unstable` می‌آورد و درون `stable`ها ردیف پرسودتر را بالاتر می‌گذارد.
    - تست کن سورت روی `oosWinRate`، `oosNetMoney`، `maxStagnationDays` و `profitableMonthsPct` دقیق کار می‌کند و `Infinity` در `PF` کرش نمی‌کند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationLabStagnation.test.ts src/flagpro/__tests__/validationLabUiSource.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-05 — فیلتر و مرتب‌سازی «حداکثر مدت درجا زدن» و «ماه‌های سودده» در تحلیلگر هوشمند و تب نمودار اکوئیتی

- **هدف و علت ریشه‌ای:**
  وقتی کاربر مستقیم در «تحلیلگر هوشمند» (`BacktestAnalyzerView.tsx`) یا «منحنی رشد اکوئیتی» (`DashboardEquityTab.tsx`) استراتژی‌ها را می‌بیند، هیچ عددی از «مدت درجا زدن اکوئیتی» یا «تعداد ماه‌های مثبت سال» نمایش داده نمی‌شود و فیلتر سقف رکود هم وجود ندارد. باید هر پروفایل بهینه‌ساز (`OptimizerProfile`) و خود نمودار اکوئیتی این شاخص را نشان دهند و قابل فیلتر و سورت باشند.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/backtestAnalyzer.ts`:
    - `StrategyRankSortBy` (خطوط ۴۷۶ تا ۴۸۵): افزودن `'min_stagnation'` و `'monthly_consistency'`
    - `OptimizerProfile` (خطوط ۴۹۴ تا ۵۳۹): افزودن `maxStagnationDays`، `activeMonths`، `profitableMonths`، `totalMonths`، `profitableMonthsPct`
    - `searchStrategies` (خطوط ۶۸۰ تا ۱۷۴۱): پارامتر اختیاری `maxStagnationDaysCap?: number`، فیلتر در Stage 2 (کنار `maxEquityDdCapPct` در خطوط ۱۵۶۰ تا ۱۵۶۶) و پر کردن فیلدها در `finalize` (خطوط ۱۷۰۶ تا ۱۷۳۸) با کش `stagBySig` مشابه `weeklyBySig`
    - `extractTopStrategies` و `extractStrategyCategories` (عبور دادن `maxStagnationDaysCap`)
    - `sortCategoryProfiles` (خطوط ۱۹۲۲ تا ۱۹۵۵): افزودن کیس‌های `'min_stagnation'` (`a.maxStagnationDays - b.maxStagnationDays || b.netProfit - a.netProfit`) و `'monthly_consistency'` (`pctDesc(a.profitableMonthsPct, b.profitableMonthsPct) || a.maxStagnationDays - b.maxStagnationDays`).
  - `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx`:
    - افزودن ورودی عددی `حداکثر رکود مجاز (روز، ۰=بدون سقف)` کنار ورودی `حداکثر افت شناور مجاز (%)`، افزودن گزینه‌های سورت «کمترین مدت رکود (بدون درجا زدن)» و «بیشترین ماه‌های سودده»، و نمایش نشان `رکود: X روز · ماه مثبت: M/K` روی کارت هر استراتژی.
  - `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` و `FlagProDashboardApp.tsx`:
    - پاس دادن `stagnationStats = useMemo(() => computeStagnationStats(sim.evaluatedTrades, snapshot?.minTimeMs ?? 0, snapshot?.maxTimeMs ?? 0), ...)` به `DashboardEquityTab` و نمایش نوار خلاصهٔ ماه‌های سال (`monthlyCells` با مربع‌های سبز/قرمز و تولتیپ دلاری رند) + نشان `طولانی‌ترین درجا زدن اکوئیتی: X روز · ماه‌های سودده: M از K` بالای نمودار رشد سرمایه!

- **مراقب باش خراب نشود (دام‌ها):**
  - در `searchStrategies` وقتی `lazyWeekly === true` است (`extractTopStrategies`)، در صورت فعال بودن `maxStagnationDaysCap > 0` باید `collectTrades` برای محاسبهٔ رکود روشن باشد؛ وقتی `maxStagnationDaysCap` تعریف نشده یا `0` است، مسیر سریع قبلی کند نشود.
  - در `BacktestAnalyzerView.tsx` مقدار `maxStagnationDaysCap` را حتماً وارد `buildAnalyzerEvalSig` کن تا با تغییر عدد توسط کاربر، لیست استراتژی‌ها بلافاصله بازمحاسبه شود!
  - تمام فایل‌های اضافه‌شده (`backtestAnalyzer.ts`، `BacktestAnalyzerView.tsx`، `DashboardEquityTab.tsx`، `FlagProDashboardApp.tsx`) را در جدول `docs/data-map/stagnation-monthly.md` ثبت کن تا `dataMapCheck.mjs` صفر خطا بماند.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/optimizerStagnationFilter.test.ts`.
  - سناریو: مجموعه معاملاتی بساز که در آن سشن `all_24h` سود کل `$500` دارد ولی ۱۵۰ روز وسط سال درجا می‌زند، و سشن `london_ny` سود `$380` دارد ولی در تمام ماه‌ها سقف جدید می‌زند (`maxStagnationDays <= 35`).
    - بدون فیلتر (`maxStagnationDaysCap: undefined`) هر دو در خروجی `extractStrategyCategories` هستند و سورت `'min_stagnation'` استراتژی دوم را اول می‌گذارد.
    - با `maxStagnationDaysCap: 60`، استراتژی ۱۵۰ روز رکود کاملاً حذف می‌شود و فقط استراتژی چهارفصل برمی‌گردد!

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/optimizerStagnationFilter.test.ts src/flagpro/__tests__/smartOptimizer.test.ts src/flagpro/__tests__/strategyCategories.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-06 — ارسال مستقیم نواحی گلچین‌شده از «آزمون اعتبارسنجی» به «تحلیلگر هوشمند» برای اجرای بررسی هوشمند قفل‌شده

- **هدف و علت ریشه‌ای:**
  کاربر می‌خواهد بتواند در تب «آزمون اعتبارسنجی» نواحی واقعاً سالم و چهارفصل را انتخاب کند و با یک کلیک آن‌ها را بفرستد داخل «تحلیلگر هوشمند» تا موتور بهینه‌ساز (بررسی هوشمند) بهترین ترکیب `ساعت ترید + مدل استاپ + مدل خروج` را **فقط و فقط روی همین نواحی گلچین‌شده** پیدا کند (بدون اینکه دوباره نواحی خراب یا ۶ ماه درجا‌زن را قاطی کند).

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` — کنار دکمهٔ «ساخت سبد از نواحی انتخابی» (حدود خط ۵۸۰) و پراپ جدید `onSendZonesToSmartAnalyzer?: (payload: { zoneKeys: string[]; grouping: NodeGroupingMode; sourceLabel: string }) => void`.
  - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` — استیت جدید `lockedAnalyzerZoneScope` و اتصال `DashboardValidationTab` (حدود خط ۱۶۳۴) به `BacktestAnalyzerView` (حدود خط ۱۴۹۵).
  - `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` — پراپ‌های `lockedZoneScope?: { zoneKeys: string[]; grouping: NodeGroupingMode; sourceLabel: string } | null` و `onClearLockedZoneScope?: () => void`، اعمال روی `effectiveRawSetups` (خط ۱۰۳۹) و بنر بالای تب بررسی هوشمند.

- **تغییر دقیق موردنیاز:**
  ۱. در `DashboardValidationTab.tsx`: کنار دکمهٔ «ساخت سبد از نواحی انتخابی»، دکمهٔ دوم اضافه کن:
  `بررسی هوشمند روی نواحی انتخابی (${checkedZones.size})` (غیرفعال وقتی `checkedZones.size === 0`). با کلیک روی آن `onSendZonesToSmartAnalyzer({ zoneKeys: Array.from(checkedZones), grouping: config.grouping, sourceLabel: 'نواحی منتخب اعتبارسنجی' })` صدا زده شود.
  ۲. در `FlagProDashboardApp.tsx`:
  - استیت `const [lockedAnalyzerZoneScope, setLockedAnalyzerZoneScope] = useState<{ zoneKeys: string[]; grouping: NodeGroupingMode; sourceLabel: string } | null>(null);` تعریف کن (در تغییر سیمبل یا ریست کلی فیلترها `null` شود).
  - در هندلر `onSendZonesToSmartAnalyzer`:
    - `setLockedAnalyzerZoneScope(payload)`
    - `setActiveTab('analyzer')` و `setAnalyzerSubTab('smart_auto')`
    - پیام نوتیفیکیشن: `${payload.zoneKeys.length} ناحیهٔ منتخب به تحلیلگر هوشمند منتقل شد و بررسی هوشمند فقط روی آن‌ها قفل شد.`
  ۳. در `BacktestAnalyzerView.tsx`:
  - در محاسبهٔ `effectiveRawSetups` (خط ۱۰۳۹): اگر `lockedZoneScope && lockedZoneScope.zoneKeys.length > 0` برقرار بود، ابتدا `baseSetups` را با `const allowed = new Set(lockedZoneScope.zoneKeys); baseSetups.filter((s) => allowed.has(nodeGroupKeyOf(s, lockedZoneScope.grouping)))` فیلتر کن! (چون `datasetSig` از روی `effectiveRawSetups` ساخته می‌شود، افکت خط ۱۳۰۹ به‌صورت خودکار بلافاصله `extractStrategyCategories` را فقط روی همین نواحی اجرا می‌کند و بهترین دسته و پروفایل را می‌آورد!).
  - توجه مهم در ساخت قانون سبد (`buildRuleFromProfile`): وقتی `lockedZoneScope` فعال است و `lockedZoneScope.grouping !== 'exact'` (مثلاً `'tf_role_family'`)، مطمئن شو کلیدهای `selectedZoneKeys` تولیدیِ بهینه‌ساز (`nodeTypeKeyOf` دقیقِ زیرمجموعهٔ همان خانواده) با `grouping: 'exact'` ذخیره می‌شوند — که همین الان هم `searchStrategies` کلید دقیق `nodeTypeKeyOf(s)` همان معاملاتِ فیلترشده را برمی‌گرداند و کاملاً با `buildRuleFromProfile` سازگار است!
  - بالای بخش بررسی هوشمند یک بنر واضح بگذار:
    `🔒 بررسی هوشمند قفل‌شده روی ${lockedZoneScope.zoneKeys.length} ناحیه از «${lockedZoneScope.sourceLabel}»` + دکمهٔ `حذف قفل و بازگشت به کل نواحی` که `onClearLockedZoneScope()` را صدا بزند.

- **مراقب باش خراب نشود (دام‌ها):**
  - وقتی کاربر دکمهٔ «ریست فیلترها» در هدر داشبورد یا تغییر نماد (`activateSymbol`) را می‌زند، حتماً `lockedAnalyzerZoneScope` هم `null` شود تا قفل نواحی نماد قبلی روی نماد بعدی جا نماند!
  - اگر در بازهٔ انتخابی هیچ معامله‌ای با `lockedZoneScope` مطابقت نداشت، تحلیلگر هوشمند بدون کرش لیست خالی و پیام مناسب نشان دهد.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/validationToSmartAnalyzer.test.ts`.
  - یک تابع خالص کمکی `filterRawSetupsByLockedScope(setups, lockedZoneScope)` در `BacktestAnalyzerView.tsx` Export کن و تست کن:
    ۱. وقتی `lockedZoneScope` برابر `null` است، همهٔ معاملات دست‌نخورده برمی‌گردند.
    ۲. وقتی `lockedZoneScope` شامل `['M5 ▲ Origin(H1)']` با `grouping: 'exact'` (یا `'tf_role_family'`) است، خروجی `extractStrategyCategories` روی خروجی این تابع **هیچ ناحیه‌ای خارج از قفل** را در `selectedZoneKeys` هیچ‌کدام از دسته‌های ۴گانه وارد نمی‌کند!

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationToSmartAnalyzer.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-07 — حذف اجرای خودکار آزاردهنده + دکمهٔ اجرای دستی هوشمند با تغییر رنگ در حالت تغییر تنظیمات (`Dirty State`) و حفظ نتیجه بین تب‌ها

- **هدف و علت ریشه‌ای:**
  در `DashboardValidationTab.tsx` خطوط ۲۲۴ تا ۲۳۲ یک `useEffect` گذاشته شده که با هر بار ورود به تب «آزمون اعتبارسنجی»، جابه‌جایی بین تب‌های داشبورد (چون کامپوننت دوباره mount می‌شود و استیت محلی `wf`/`kfold` می‌پرد) یا تغییر کوچک‌ترین دکمه/عدد، خودبه‌خود محاسبهٔ سنگین اعتبارسنجی را اجرا می‌کند و صفحه چند ثانیه معطل می‌شود. باید اجرای خودکار کاملاً حذف شود، خروجی آخرین اجرا بین تب‌ها حفظ بماند، و وقتی تنظیمات عوض می‌شود دکمهٔ اجرا تغییر رنگ بدهد و به کاربر بگوید برای دیدن نتیجهٔ جدید کلیک کند.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` — خطوط ۱۵۳ تا ۲۳۳ (`wf`، `kfold`، `applyAuto`، `runValidation` و `useEffect` اجرای خودکار در خطوط ۲۲۴–۲۳۲) و دکمه‌های اجرا در خطوط ۲۸۰–۲۸۷ و ۴۹۶–۵۰۴.
  - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` — حدود خط ۱۶۲۵ (نگهداری کش آخرین خروجی اعتبارسنجی در سطح والد یا کش ماژول بر اساس سیمبل/بک‌تست تا با تعویض تب پاک نشود).
  - `frontend/src/flagpro/dashboard/dashboard.css` — استایل دکمهٔ هشدار تغییر تنظیمات (`.fp-btn-dirty`).

- **تغییر دقیق موردنیاز:**
  ۱. **حذف کامل `useEffect` اجرای خودکار** در خطوط ۲۲۴ تا ۲۳۲ `DashboardValidationTab.tsx`! هیچ محاسبه‌ای هنگام باز کردن تب یا تغییر اعداد/دکمه‌ها نباید خودکار استارت بخورد.
  ۲. یک تابع خالص `buildValidationExecSig(params)` بساز و Export کن که از روی پارامترهای مؤثر در محاسبه (همهٔ فیلدهای `config` **به‌جز `activeWfSeries`** چون هر دو سری `Rolling` و `Anchored` هم‌زمان محاسبه می‌شوند + فیلدهای `market` + `pool.length` + `minTimeMs` + `maxTimeMs` + `moneyCfg.startingBalance/lotSize/commissionPerLot/pipValuePerStdLot/minStopPips/swapBuyPerLotPerNight/swapSellPerLotPerNight` + `excludeH4Plus`) یک رشتهٔ امضای یکتا بسازد.
  ۳. خروجی آخرین اجرا (`{ wf, kfold, executedSig }`) را در استیت `FlagProDashboardApp.tsx` (یا پراپ‌های کنترل‌شدهٔ `cachedResult` / `onSaveResult`) نگه دار (و هنگام تغییر سیمبل یا تغییر ران بک‌تست ریست کن) تا اگر کاربر رفت تب «نمودار اکوئیتی» و برگشت به «آزمون اعتبارسنجی»، نتیجهٔ قبلی فوراً بدون یک میلی‌ثانیه مکث سر جایش باشد!
  ۴. منطق ۳ وضعیتهٔ دکمهٔ اصلی اجرا (`resolveRunButtonState(executedSig, currentSig, isRunning)` — تابع خالص و Export شده):
  - **حالت ۱ — هنوز هیچ باری اجرا نشده (`executedSig === null`):** استایل آبی/فیروزه‌ای اصلی (`fp-btn-primary`)، متن: `▶ اجرای آزمون اعتبارسنجی`.
  - **حالت ۲ — تنظیمات تغییر کرده (`executedSig !== null && executedSig !== currentSig` -> `isDirty = true`):** کلاس جدید `.fp-btn-dirty` در `dashboard.css` (پس‌زمینهٔ کهربایی/نارنجی پررنگ `#f59e0b` / `#d97706` با متن تیره/سفید خوانا و حاشیهٔ براق) + متن صریح: `🔄 تنظیمات تغییر کرد — برای مشاهدهٔ نتیجهٔ جدید کلیک کنید` + یک نشان کوچک کنارش: `نتیجهٔ پایین مربوط به تنظیمات قبلی است`.
  - **حالت ۳ — نتیجه به‌روز است (`executedSig === currentSig`):** استایل آرام ثانویه/سبز ملایم، متن: `✓ نتیجه به‌روز است (اجرای مجدد)`.
  ۵. دکمه‌های پیش‌تنظیم `متعادل / سخت‌گیرانه / آزادتر` فقط اعداد `config` را پر کنند (که باعث نارنجی شدن دکمهٔ اجرا می‌شود) و فقط دکمهٔ اصلی `اجرای آزمون` (و در صورت تمایل دکمهٔ صریح `✨ تنظیم خودکار + اجرا`) محاسبه را استارت بزند.

- **مراقب باش خراب نشود (دام‌ها):**
  - تغییر سوییچ نمایشی `Rolling | Anchored` (`activeWfSeries`) نباید دکمه را `dirty` (نارنجی) کند، چون هر دو در `wf` از قبل حساب شده‌اند!
  - در فایل تست قدیمی `frontend/src/flagpro/__tests__/validationLabAutoPreset.test.ts` خطوط ۶۶ تا ۷۴ قبلاً وجود `useEffect(` برای اجرای خودکار را چک می‌کرد؛ آن تست را به‌روز کن تا برعکس **نبودِ اجرای خودکار روی تغییر تنظیمات** و **وجود منطق `isDirty` / `.fp-btn-dirty`** را چک کند!

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/validationManualDirtyState.test.ts` (و آپدیت `validationLabAutoPreset.test.ts`):
    ۱. تست `buildValidationExecSig`: تغییر `trainDays`، `slMode` یا `sessionPresetId` امضا را عوض می‌کند (`isDirty === true`)، اما تغییر `activeWfSeries` از `'rolling'` به `'anchored'` امضا را عوض نمی‌کند (`isDirty === false`).
    ۲. تست `resolveRunButtonState`: قبل از اولین اجرا وضعیت `'initial'`، بعد از اجرا با همان امضا `'up_to_date'`، و به‌محض تغییر یک عدد وضعیت `'dirty'` برمی‌گرداند.
    ۳. تست سورس روی `DashboardValidationTab.tsx` و `dashboard.css`: کلاس `.fp-btn-dirty` تعریف شده و هیچ `useEffect`ای `executeValidation` را خودکار صدا نمی‌زند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationManualDirtyState.test.ts src/flagpro/__tests__/validationLabAutoPreset.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-08 — بازطراحی کامل و تب‌بندی تمیز صفحهٔ «آزمون اعتبارسنجی» (حذف شلوغی و اسکرول طولانی)

- **هدف و علت ریشه‌ای:**
  در حال حاضر در `DashboardValidationTab.tsx` همهٔ بخش‌ها (توضیحات طولانی، ۱۱ فیلد عددی، دکمه‌های بازار ثابت، کارت‌های خلاصه، نمودار اکوئیتی، جدول گام‌ها و جدول پایداری نواحی) زیر هم در یک صفحهٔ بلند ریخته شده‌اند که خواندن و کار کردن با آن خسته‌کننده است و اسکرول مداوم می‌خواهد. باید صفحه به یک **نوار فرمان جمع‌وجور بالا** + **۴ زیرتب تفکیک‌شده و خلوت** تبدیل شود.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` (بازچینی JSX خطوط ۲۶۱ تا ۷۷۲).
  - در صورت نیاز استایل کمکی تب‌های داخلی در `frontend/src/flagpro/dashboard/dashboard.css`.

- **تغییر دقیق موردنیاز:**
  ۱. **نوار فرمان بالای صفحه (ثابت و یک‌خطی/جمع‌وجور — همیشه جلوی چشم):**
  - سمت راست: عنوان کوتاه `آزمون اعتبارسنجی` + سوییچ سریع نوع آزمون (`Walk-Forward` | `Purged K-Fold`) + خلاصهٔ ۱ خطی تنظیمات فعلی به‌صورت تگ‌های ریز (مثلاً: `سشن: لندن-نیویورک · M5,M15 · ATR+بافر · پنجره ۱۴/۷ روز`).
  - سمت چپ: دکمهٔ راهنمای مفاهیم (`ⓘ راهنما` — تسک `V-09`) + **دکمهٔ اصلی اجرای آزمون** (با رنگ هوشمند آبی / نارنجیِ تغییر تنظیمات از تسک `V-07`).
  ۲. **نوار ۴ زیرتب داخلی (`validationSubTab`: `'overview' | 'zones' | 'slices' | 'settings'`):**
  - پیش‌فرض اولیه: اگر هنوز هیچ آزمونی اجرا نشده `'settings'` باز باشد؛ به‌محض اینکه کاربر دکمهٔ «اجرای آزمون» را زد (یا وقتی از قبل نتیجهٔ کش‌شده وجود دارد)، خودکار برود روی `'overview'`! همچنین روی عنوان تب `'zones'` تعداد نواحی پایدار را نشان بده (مثلاً `🏆 نواحی پایدار و ساخت سبد (۸)`).
  - **زیرتب ۱ — `📊 نمای کلی و نمودار` (`overview`):**
    فقط کارت‌های خلاصهٔ مقایسه (`Rolling OOS`، `Anchored OOS`، `همهٔ نواحی` یا `OOS کل تکه‌ها`) + باکس خلاصهٔ نتیجهٔ فارسی و دکمهٔ سریع ساخت سبد + نمودار مقایسه‌ای اکوئیتی (`EquityCurveCanvas` یا نمودار میله‌ای فولدها). کل این نما در یک صفحه بدون اسکرول جا می‌شود!
  - **زیرتب ۲ — `🏆 پایداری نواحی و ساخت سبد` (`zones`):**
    کل عرض و ارتفاع صفحه فقط مخصوص جدول «پایداری نواحی در سراسر برش‌ها» (شامل سورت همهٔ ستون‌ها، نوار رنگی ۱۲ ماهه، چک‌باکس انتخاب دستی از `V-04`) + نوار دکمه‌های بالای جدول: `انتخاب فقط پایدارها`، `پاک کردن انتخاب`، `ساخت سبد از نواحی انتخابی (N)` و `بررسی هوشمند روی نواحی انتخابی (N)`.
  - **زیرتب ۳ — `🗓️ ریزِ گام‌ها / فولدها` (`slices`):**
    سوییچ `Rolling | Anchored` (در حالت `Walk-Forward`) + جدول کامل تک‌تک گام‌ها یا فولدها (آموزش، Purge، نواحی انتخابی، وین‌ریت، PF و سود خالص هر برش).
  - **زیرتب ۴ — `⚙️ تنظیمات آزمون و بازار` (`settings`):**
    چیدمان تمیز ۲ ستونه در یک قاب بدون شلوغی:
    - ستون اول: **بازار و مدیریت معاملهٔ آزمون** (انتخاب حالت «انتخاب خالص نواحی» / «تحلیلگر هوشمند کامل»، سشن بازار، تایم‌فریم‌ها، جهت، مدل استاپ، مدل خروج، گروه‌بندی نواحی).
    - ستون دوم: **پارامترهای زمانی و سخت‌گیری پایداری** (دکمه‌های سریع `متعادل / سخت‌گیرانه / آزادتر` + فیلدهای عددی مرتب در گرید ۲ ستونه، بدون نیاز به کشوی مخفیِ گیج‌کننده چون خودش تب مجزای تنظیمات دارد!).

- **مراقب باش خراب نشود (دام‌ها):**
  - تست سورس `frontend/src/flagpro/__tests__/validationLabUiSource.test.ts` و `validationLabAutoPreset.test.ts` را چک کن: تمام کنترل‌ها و شناسه‌های لازم (`Walk-Forward`، `Purged K-Fold`، `EquityCurveCanvas`، `onApplyStableBasket`، `formatWholeDollar`) همچنان در کامپوننت باشند و اگر تستی روی `showAdvanced` قدیمی حساس بود با ساختار تب `'settings'` هم‌تراز شود.
  - وقتی کاربر در تب `'settings'` عددی را عوض می‌کند و دکمهٔ نارنجی «اجرای آزمون» در نوار بالا را می‌زند، بعد از اتمام محاسبه خودکار سوییچ شود روی تب `'overview'` تا نتیجه را بلافاصله ببیند!

- **تست TDD (اول قرمز، بعد سبز):**
  - در فایل تست `frontend/src/flagpro/__tests__/validationLabUiSource.test.ts`:
    - بررسی کن هر ۴ کلید زیرتب (`'overview'`، `'zones'`، `'slices'`، `'settings'`) و تابع تغییر تب پس از اجرا (`resolvePostRunSubTab`) تعریف و تست شده باشند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationLabUiSource.test.ts src/flagpro/__tests__/validationLabAutoPreset.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-09 — آیکون اطلاعات (`ⓘ`) و پاپ‌آپ راهنمای فارسی ساده برای `Rolling OOS`، `Anchored OOS` و مفاهیم اعتبارسنجی

- **هدف و علت ریشه‌ای:**
  اصطلاحات تخصصی مثل `Rolling OOS`، `Anchored OOS`، `Purged K-Fold`، `Purge` و `همهٔ نواحی (مبنا)` روی کارت‌ها و نمودار بدون توضیح نمایش داده می‌شوند و کاربر تریدر نمی‌داند تفاوت دقیق `Rolling` و `Anchored` چیست و از مقایسهٔ آن‌ها چه نتیجه‌ای باید بگیرد. باید کنار هر اصطلاح یک آیکون `ⓘ` کلیک‌پذیر باشد که پاپ‌آپ (مودال) راهنمای فارسی روان و کاربردی باز کند.

- **محل دقیق در کد:**
  - ایجاد فایل کوچک و تمیز: `frontend/src/flagpro/dashboard/ValidationHelpModal.tsx` (شامل دیکشنری توضیحات فارسی ساده + کامپوننت مودال RTL و دکمهٔ آیکون کوچک `ValidationInfoTrigger`).
  - اتصال در `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`: کنار عنوان کارت‌های `Rolling OOS`، `Anchored OOS`، `همهٔ نواحی (مبنا)`، `OOS کل تکه‌ها`، کنار دکمه‌های `Walk-Forward` / `Purged K-Fold` و دکمهٔ کلی `ⓘ راهنمای اصطلاحات` در هدر تب.

- **تغییر دقیق موردنیاز:**
  ۱. در `ValidationHelpModal.tsx` آرایهٔ ثابت `VALIDATION_HELP_TOPICS` را با زبان **کاملاً ساده، تریدری و غیرآکادمیک** بساز و Export کن:
  - **`rolling_oos` (`Rolling OOS — پنجرهٔ متحرک خارج از نمونه`):**
    «مثل تریدری عمل می‌کند که فقط **گذشتهٔ نزدیک** را ملاک قرار می‌دهد؛ مثلاً ۳۰ روز اخیر را بررسی می‌کند، نواحی قوی را برای هفتهٔ بعد انتخاب و ترید می‌کند، و در گام بعدی پنجره را یک هفته جلو می‌کشد و داده‌های خیلی قدیمی را کنار می‌گذارد. **فایده:** اگر رفتار بازار در ماه‌های اخیر عوض شده باشد، سریع خودش را با شرایط جدید وفق می‌دهد.»
  - **`anchored_oos` (`Anchored OOS — پنجرهٔ لنگرخورده / تجمعی خارج از نمونه`):**
    «نقطهٔ شروع یادگیری را در **روز اول بک‌تست میخکوب (لنگر) می‌کند** و هر هفته که جلو می‌رود، دیتای جدید را هم به کل تجربهٔ قبلی‌اش اضافه می‌کند (هیچ گذشته‌ای را فراموش نمی‌کند). **فایده:** نشان می‌دهد کدام نواحی در بلندمدت و با بزرگ شدن حجم تاریخچه، ذاتاً قوی و چهارفصل هستند.»
  - **`rolling_vs_anchored` (`مقایسهٔ Rolling و Anchored چطور به من کمک می‌کند؟`):**
    «اگر **هر دو خط با هم صعودی** باشند، بهترین حالت است (نواحی هم در کل سال و هم در بازار اخیر قوی‌اند). اگر `Rolling` سودده است ولی `Anchored` ضعیف، یعنی رژیم بازار عوض شده و فقط الگوهای ماه‌های اخیر کار می‌کنند. اگر هیچ‌کدام در یک بازهٔ طولانی رشد نکرده‌اند، استراتژی در آن فصل درجا زده است.»
  - **`baseline` (`همهٔ نواحی — خط مبنا`):**
    «نتیجهٔ ترید کردن تمام نواحی بدون جدا کردن نواحی قوی (فقط با همان ساعت، جهت، استاپ و خروج انتخابی). اگر خط `Rolling` یا `Anchored` بالاتر از خط مبنا نباشد، یعنی فیلتر کردن نواحی ارزش اضافه‌ای نساخته است.»
  - **`purged_kfold` (`Purged K-Fold — آزمون تکه‌های پراکنده در کل فصل‌ها`):**
    «کل بک‌تست را به `K` تکه (مثلاً ۵ فصل مختلف سال) تقسیم می‌کند؛ هر بار یک فصل را کنار می‌گذارد، از بقیهٔ سال یاد می‌گیرد و روی آن فصلِ دیده‌نشده تست می‌کند تا مطمئن شوی سود استراتژی اتفاقی و مخصوص یک ماه خاص نبوده است.»
  - **`purge_embargo` (`Purge و Embargo — حذف نشت معاملات مرزی`):**
    «اگر معامله‌ای در دورهٔ آموزش باز شده ولی بسته شدنش افتاده داخل دورهٔ تست، موتور آن را از آموزش حذف (`Purge`) می‌کند تا تقلب و نگاه به آینده رخ ندهد.»
  ۲. کامپوننت `ValidationInfoTrigger`: یک دکمهٔ کوچک آیکون `<Info className="w-3.5 h-3.5" />` (`type="button"`, `onClick={(e) => { e.stopPropagation(); onOpenTopic(topicId); }}`, استایل ظریف فیروزه‌ای با افکت hover) که کنار عناوین قرار می‌گیرد بدون اینکه کلیک روی دکمه‌های سوییچ را خراب کند (`stopPropagation`).
  ۳. کامپوننت `ValidationHelpModal`: یک مودال تمیز راست‌چین (`dir="rtl"`, پس‌زمینهٔ نیمه‌شفاف تیره با کلیک بیرون و دکمهٔ `✕` و کلید `Escape` برای بستن) که آیتمِ کلیک‌شده را در بالا با کادر برجسته (هایلایت فیروزه‌ای) نشان می‌دهد و بقیهٔ مفاهیم را هم زیرش لیست می‌کند تا کاربر همه را یک‌جا ببیند.

- **مراقب باش خراب نشود (دام‌ها):**
  - در متن توضیحات `VALIDATION_HELP_TOPICS` از کلمات انگلیسی حساس نقشهٔ داده (مثل `win_rate`, `profit_factor`, `drawdown`, `streak`, `equity`) در کد خارج از کامنت استفاده نکن (متن‌های داخل رشتهٔ کد هم توسط `dataMapCheck.mjs` اسکن می‌شوند!). در متن فارسی از معادل‌های فارسی («وین‌ریت»، «ضریب سود»، «افت سرمایه»، «رشد حساب») استفاده کن تا هیچ تداخلی با `dataMapCheck.mjs` پیش نیاید!

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/validationHelpModal.test.ts`:
    ۱. بررسی کن `VALIDATION_HELP_TOPICS` شامل کلیدهای `'rolling_oos'`، `'anchored_oos'`، `'rolling_vs_anchored'`، `'baseline'`، `'purged_kfold'` و `'purge_embargo'` با عنوان و توضیح غیرخالی فارسی است.
    ۲. بررسی کن در `DashboardValidationTab.tsx` آیکون راهنما (`ValidationInfoTrigger` / `ValidationHelpModal`) کنار `Rolling OOS` و `Anchored OOS` رندر شده است.
    ۳. اجرای `node scripts/dataMapCheck.mjs` بدون خطا (خروج `0`).

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/validationHelpModal.test.ts`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-10 — پورت مستقیم موتورهای آماری پایتون (`partA.py` + `partB2.py` + `partC.py`) به داخل برنامه روی هر ۳۶ مدل استاپ و خروج (`truthAuditEngine.ts`)

- **هدف و علت ریشه‌ای:**
  اسکریپت‌های پایتونی (`oos_analysis/partA.py`, `partB2.py`, `partC.py`) یک کالبدشکافی آماری درجه‌یک (بوت‌استرپ هفتگی بازهٔ اطمینان ۹۵٪، تست بُر زدن تصادفی `Permutation Null`، پایداری نیمهٔ اول و دوم `H1 & H2`، کالبدشکافی خفه‌شدن سود در ریسک‌فری `MFE`، و اثر ورود مجدد بعد از استاپ) انجام دادند، اما فقط روی فایل `CSV` که به ۱ استاپ و ۱ خروج محدود بود. باید دقیقاً همین موتور را در TypeScript روی آرایهٔ خام `SimulatedTradeSetup[]` بسازیم تا هم همان تست‌های سخت‌گیرانهٔ ضدتقلب را داخل خود برنامه داشته باشیم و هم هر **۴ مدل استاپ × ۹ مدل خروج (۳۶ حالت)** را یک‌جا اسکن کند!

- **محل دقیق در کد:**
  - ایجاد ماژول خالص و بدون وابستگی UI: `frontend/src/flagpro/dashboard/truthAuditEngine.ts`
  - استفاده از توابع موجود: `STOP_LOSS_MODES_ORDER`, `EXIT_STRATEGY_MODELS`, `resolveEffectiveRForExitModel`, `computePortfolioSimulation`, `nodeGroupKeyOf`, `nodeTypeKeyOf`.
  - به‌روزرسانی فایل‌های نقشهٔ داده در `docs/data-map/*.md` برای هر شناسه‌ای که در `truthAuditEngine.ts` استفاده می‌شود.

- **تغییر دقیق موردنیاز:**
  در `frontend/src/flagpro/dashboard/truthAuditEngine.ts` توابع خالص زیر را با PRNG قطعی (`mulberry32(seed = 7)` — بدون `Math.random` غیردترمینستیک تا تست‌ها ۱۰۰٪ تکرارپذیر باشند!) پیاده‌سازی و Export کن:
  ۱. **بازهٔ اطمینان ۹۵٪ با بوت‌استرپ بلوکی هفتگی (`weeklyBlockBootstrapCi95` — معادل `ci` در `partC.py` و `node_check.py`):**
  - معاملات بسته‌شده را در سطل‌های هفتگی UTC (`weekBucket = Math.floor(entryTimeMs / (7 * 86_400_000))`) گروه‌بندی کن (برای سرعت بالا، به ازای هر هفته فقط `{ sumR, count }` نگه دار!).
  - در `B = 300` تکرار با `mulberry32(7)`، به تعداد هفته‌های فعال (`W`) با جایگذاری نمونه‌گیری کن، مجموع `sumR` را بر مجموع `count` تقسیم کن، مرتب کن و صدک `2.5%` (`ciLow`) و `97.5%` (`ciHigh`) میانگین `R` را برگردان. (اگر کمتر از ۲ هفته یا کمتر از ۱۰ معامله بود، `[NaN, NaN]` برگردان.)
  ۲. **آزمون ضدشانس (`runPermutationNullCheck` — معادل بخش ۳ `partA.py`):**
  - ورودی: لیست معاملات (دارای `tfTag`, `zoneKey`, `rVal`, `isSecondHalf`) و حداقل نمونه `minSliceTrades` (مثلاً `30`).
  - در دنیای واقعی بشمار چند برش (`zoneKey`) هم میانگین `R > 0` دارند (`realPositiveCount`) و هم **در هر دو نیمهٔ زمانی اول و دوم مثبت‌اند (`realBothHalvesCount`)**.
  - در `B = 150` تکرار با `mulberry32(13)`، مقادیر `rVal` را **درون هر تایم‌فریم (`tfTag`)** به‌صورت Fisher-Yates بُر بزن (در حالی که تاریخ و برچسب ناحیه ثابت می‌ماند) و میانگین تعداد برش‌های مثبت شانسی (`nullMeanPositive`, `nullMeanBothHalves`) را حساب کن تا مشخص شود آیا برچسب نواحی واقعاً سیگنال دارد (`realBothHalvesCount > nullMeanBothHalves * 1.5 + 1`) یا صرفاً نویز است!
  ۳. **اسکنر ماتریس ۳۶ مدل استاپ × خروج + هم‌جهتی + ورود اول (`scanAllModelsTruthMatrix` — ارتقای `partB2.py` و `partC.py` روی دیتای کامل):**
  - روی `pool` (پس از حذف `H4/D1/W1` وقتی `excludeH4Plus` روشن است)، مرز نیمهٔ زمانی `midMs = minTimeMs + (maxTimeMs - minTimeMs) / 2` و ۴ فصل (`quarterIdx = 0..3`) را مشخص کن.
  - برای هر معامله از قبل محاسبه کن:
    - `htfAlign`: از `setup.passport?.mtfAlignment` (`'aligned'` = هم‌جهت، `'counter'` = خلاف جهت، بقیه = سایر)
    - `isFirstTouchOfDay`: آیا اولین معاملهٔ این `nodeTypeKeyOf(setup)` در همان روز تقویمی UTC است؟ (`ordinal === 1` در برابر `ordinal >= 2` از بخش `4d` فایل `partA.py`).
  - به ازای هر ترکیب `(slMode, exitModel)` (۳۶ ترکیب) و ۲ حالت فیلتر پایه (`'all_intraday'` و `'m5_m15_aligned_first_touch'` یعنی حذف `M1`، فقط هم‌جهت `aligned` و فقط ورود اول روز):
    - در یک حلقهٔ سریع تکی با آرایه‌های تایپ‌شده، به ازای هر خانوادهٔ ناحیه (`nodeGroupKeyOf(s, 'tf_role_family')` و `'exact'`) مقادیر نیمهٔ اول (`H1`)، نیمهٔ دوم (`H2`)، ۴ فصل (`qPosCount`) و ماه‌های مثبت را جمع بزن.
    - **بازماندگان واقعی (`SurvivorZoneRow`)** را استخراج کن: نواحی‌ای که در هر نیمه حداقل `minHalfTrades` (پیش‌فرض `15` در بازه‌های بلندمدت، مقیاس‌پذیر برای بازه‌های کوتاه) معامله دارند، **هم در `H1` مثبت‌اند (`h1MeanR > 0 && h1Pf >= 1.05`) و هم در `H2` مثبت‌اند (`h2MeanR > 0`)**، و سپس برای آن‌ها `weeklyBlockBootstrapCi95` و `netMoney` واقعی (با کسر کمیسیون/سواپ از `moneyCfg`) را حساب کن!
  ۴. **کالبدشکافی ۴ گلوگاه استراتژی (`buildForensicDiagnostics` — معادل بخش‌های `1, 4a, 4c, 4d, 4f` فایل `partA.py` و `1b` فایل `partC.py`):**
  - **آناتومی خفه‌شدن سود (`mfeGiveback`):** چند معامله به `MFE >= 2R` رسیدند ولی در مدل فعلی با `<= +0.35R` بسته شدند؟ و چند بازنده قبل از استاپ تا `>= +0.5R` در سود رفته بودند؟
  - **آناتومی ورود مجدد (`reEntryDecay`):** مقایسهٔ میانگین نتیجه و وین‌ریتِ `ورود اول روز روی گره` در برابر `ورود مجدد همان روز بعد از استاپ خوردن معاملهٔ اول`!
  - **آناتومی جهت و تلهٔ باکس پیر تایم بالا (`alignmentAndParentTrap`):** مقایسهٔ `هم‌جهت (aligned)` در برابر `خلاف جهت (counter)`، به‌علاوهٔ هشدار اگر بیش از ۴۰٪ معاملات یک نیمه داخل یک باکس مادر `W1` یا `D1` گیر کرده‌اند (`parentTfShare` از بخش `1b` فایل `partC.py`).
  - **حساسیت روند ماهانه (`monthlySideBias`):** جدول ۱۲ ماههٔ `BUY` در برابر `SELL` (بخش `4f` فایل `partA.py`).
  ۵. **صدور حکم نهایی صریح (`verdict: 'confirmed_edge' | 'marginal_regime_dependent' | 'no_stat_edge'` + `verdictSummaryFa: string[]`):**
  - اگر بازمانده‌ای با `H1 > 0 & H2 > 0` و `ciLow > 0` و بالاتر از شانس تصادفی (`Permutation Null`) پیدا شد ← `'confirmed_edge'`؛
  - اگر در هر دو نیمه مثبت داشت ولی `ciLow <= 0` بود ← `'marginal_regime_dependent'`؛
  - اگر هیچ بازمانده‌ای نبود ← `'no_stat_edge'` همراه با بیان صریح مقصرهای اصلی از روی اعداد کالبدشکافی (بدون هیچ تعارف یا خوش‌بینی کاذب!).

- **مراقب باش خراب نشود (دام‌ها):**
  - **دام نقشهٔ داده (`dataMapCheck.mjs`):** بلافاصله پس از نوشتن `truthAuditEngine.ts` دستور `node scripts/dataMapCheck.mjs` را اجرا کن! هر فایلی از `docs/data-map/*.md` (مثل `mfe`, `sl-modes`, `exit-model`, `trade-setups`, `node-type-key` و غیره) که گزارش داد `truthAuditEngine.ts` در جدولش نیست، ردیف دقیقش (`compute` یا `use`) را به همان فایل `.md` اضافه کن و از کلمهٔ `streak` در نام‌گذاری استفاده نکن.
  - سرعت اجرا روی ۳۵,۰۰۰ معامله باید زیر `400ms` باشد (در حلقهٔ ۳۶تایی از ساخت آبجکت‌های سنگین خودداری کن و فقط برای بازماندگان نهایی `weeklyBlockBootstrapCi95` اجرا کن، دقیقاً مثل قیف دو مرحله‌ای!).

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/truthAuditEngine.test.ts`.
  - سناریوی ۱ (رد شدن نویز شانسی): ۶۰۰ معاملهٔ تصادفی با امید ریاضی منفی (`-0.1R`) بساز ← `verdict` باید `'no_stat_edge'` شود و `runPermutationNullCheck` نشان دهد تعداد مثبت‌ها بیشتر از شانس نیست.
  - سناریوی ۲ (کشف لبهٔ واقعی در مدل خروج دیگر!): ۲۰۰ معامله برای `M5 ▼ DP` بساز که در هر دو نیمهٔ سال تا `+2.5R` می‌روند ولی قبل از `TP6` به نقطهٔ ورود برمی‌گردند (پس در مدل پله‌ای فقط `+0.25R` می‌گیرند ولی در مدل `fixed_2r` سود کامل `+2R` می‌گیرند!) ← `scanAllModelsTruthMatrix` باید `fixed_2r` را با `h1MeanR > 0`, `h2MeanR > 0` و `ciLow > 0` کشف کند و حکم `'confirmed_edge'` بدهد!
  - سناریوی ۳ (تشخیص تلهٔ ورود مجدد بعد از استاپ): در داده‌ای که ورود دوم بعد از باخت اول همگی `-1R` هستند، `reEntryDecay` باید افت شدید بعد از باخت اول را دقیق گزارش کند.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/truthAuditEngine.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-11 — پاپ‌آپ کالبدشکافی تک‌گره (`NodeInspectorModal.tsx` — معادل مستقیم `node_check.py` و `partE.py`)

- **هدف و علت ریشه‌ای:**
  اسکریپت `node_check.py` وقتی نام یک ناحیه (مثل `M5 ▼ Origin/RS/Swap1[Origin]`) را می‌گرفت، در یک صفحه تمام زوایای آن گره را باز می‌کرد (نیمهٔ اول در برابر نیمهٔ دوم، هم‌جهت در برابر خلاف جهت، تایم‌فریم مادر، ۴ سشن آسیا/لندن/نیویورک/شب، استاپ ریز/متوسط/درشت، جدول ماه‌به‌ماه و دلایل خروج). کاربر باید بتواند در داشبورد روی آیکون `🔍` جلوی هر ناحیه کلیک کند و دقیقاً همین گزارش کامل را بدون نیاز به پایتون ببیند!

- **محل دقیق در کد:**
  - تابع محاسباتی خالص `inspectSingleZone(params)` در `frontend/src/flagpro/dashboard/truthAuditEngine.ts`.
  - کامپوننت مودال نمایشی: `frontend/src/flagpro/dashboard/NodeInspectorModal.tsx`.
  - دکمهٔ ذره‌بین `🔍` جلوی هر ردیف در جدول پایداری `DashboardValidationTab.tsx` (و در صورت تمایل در `NodeTypeTableView.tsx`).

- **تغییر دقیق موردنیاز:**
  ۱. تابع `inspectSingleZone({ pool, zoneKey, grouping, slMode, exitModel, moneyCfg, minTimeMs, maxTimeMs })` دقیقاً همان ۸ بخش `node_check.py` را محاسبه و برگرداند:
  - خلاصهٔ کل سال + نیمهٔ اول (`H1`) + نیمهٔ دوم (`H2`) به همراه بازهٔ اطمینان بوت‌استرپ `CI95`
  - تفکیک `هم‌جهت با مادر` در برابر `خلاف جهت با مادر`
  - تفکیک بر اساس `تایم‌فریم باکس مادر` (`M5, M15, H1, H4, D1, W1, بدون مادر`)
  - تفکیک ۴ سشن UTC (`آسیا ۰-۸`، `لندن ۸-۱۳`، `نیویورک ۱۳-۱۷`، `شب ۱۷-۲۴`)
  - تفکیک فاصلهٔ استاپ به ۳ بخش مساوی (`استاپ کوچک`، `متوسط`، `بزرگ`)
  - جدول ماه‌به‌ماه (`YYYY-MM`: تعداد، میانگین R، ضریب سود، درصد برد، سود دلاری رند با `formatWholeDollar`)
  - شمارش دلایل خروج (`ExitReason`).
  *(برخلاف `node_check.py` که زیر ۱۵ معامله را مخفی می‌کرد، ردیف‌های زیر ۱۵ معامله را هم نشان بده ولی با نشان `⚠️ نمونه کم` علامت بزن تا هیچ داده‌ای غیب نشود!)*
  ۲. در `NodeInspectorModal.tsx`: مودال راست‌چین تمیز و خوانا با سوییچ سریع تغییر `slMode` و `exitModel` بالای همان مودال تا کاربر درجا ببیند همین یک گره با عوض کردن مدل خروج (مثلاً از پله‌ای به `Fixed 2R`) چطور در نیمهٔ اول و دوم سال تغییر می‌کند!

- **مراقب باش خراب نشود (دام‌ها):**
  - مبالغ دلاری داخل مودال حتماً با `formatWholeDollar` فرمت شوند.
  - پس از ساخت `NodeInspectorModal.tsx` حتماً `node scripts/dataMapCheck.mjs` را اجرا کن و در صورت نیاز ردیف `show` را به فایل‌های نقشهٔ داده اضافه کن.

- **تست TDD (اول قرمز، بعد سبز):**
  - فایل تست: `frontend/src/flagpro/__tests__/nodeInspector.test.ts`:
    - تست کن `inspectSingleZone` روی مجموعه‌ای از معاملات یک گره، تفکیک نیمهٔ اول/دوم، ۴ سشن، ۳ پلهٔ فاصلهٔ استاپ و ماه‌ها را دقیق جمع می‌زند و مجموع معاملات سشن‌ها برابر کل معاملات بسته‌شدهٔ آن گره است.

- **دستورات راستی‌آزمایی نهایی:**
  - `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/nodeInspector.test.ts src/flagpro/__tests__/dataMap.test.js`
  - `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs`

---

## V-12 — زیرتب پنجم «🔬 حکم آماری و اسکنر ۳۶ مدل» در صفحهٔ «آزمون اعتبارسنجی» (`DashboardValidationTab.tsx`)

- **هدف و علت ریشه‌ای:**
  اتصال موتور حقیقت‌سنج `V-10` و بازرس تک‌گره `V-11` به رابط کاربری تب‌بندی‌شدهٔ `DashboardValidationTab.tsx` تا کاربر با یک کلیک دستی روی دکمه، بدون خروجی گرفتن اکسل و بدون کد بیرونی، حکم صادقانهٔ کل بک‌تست و بهترین ترکیب‌های ۳۶ مدل را ببیند و در صورت وجود بازماندهٔ واقعی، مستقیم سبد بسازد.

- **محل دقیق در کد:**
  - `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` (افزودن زیرتب پنجم `'truth_scan'` به زیرتب‌های تسک `V-08`).
  - `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (نگهداری آخرین خروجی اسکن حقیقت‌سنج در کش والد کنار نتیجهٔ Walk-Forward تا با تعویض تب نپرد).

- **تغییر دقیق موردنیاز:**
  ۱. به زیرتب‌های `DashboardValidationTab` زیرتب **`🔬 حکم آماری و اسکن جامع`** (`'truth_scan'`) را اضافه کن.
  ۲. بالای این زیرتب یک دکمهٔ دستی صریح بگذار (بدون هیچ اجرای خودکار!):
  **`🔍 اجرای اسکن حقیقت‌سنج (همهٔ ۳۶ مدل استاپ/خروج + تست ضدشانس)`**.
  ۳. پس از کلیک و اجرای `scanAllModelsTruthMatrix` + `buildForensicDiagnostics` + `runPermutationNullCheck`:
  - **کارت حکم نهایی (رنگی — سبز / زرد / قرمز):** به فارسی ساده و روراست نتیجه را بگوید (مثلاً اگر رد شد: *«در این بک‌تست هیچ ناحیه‌ای با اطمینان ۹۵٪ در هر دو نیمهٔ سال سودده نماند — مقصرهای اصلی در پایین مشخص شده‌اند»*؛ و اگر تأیید شد: *«X ترکیب ناحیه و مدل خروج از هر ۳ سد نیمهٔ اول/دوم، بازهٔ اطمینان ۹۵٪ و آزمون ضدشانس عبور کردند»*).
  - **۴ کارت کالبدشکافی گلوگاه‌ها (خلاصهٔ پایتونی):**
    ۱) *سودهای خفه‌شده در ریسک‌فری (`MFE >= 2R`)*
    ۲) *تأثیر ورود مجدد بعد از استاپ همان روز*
    ۳) *عملکرد هم‌جهت در برابر خلاف جهت باکس مادر (+ هشدار باکس پیر `W1/D1`)*
    ۴) *آزمون ضدشانس (`Permutation Null`: واقعی در برابر تصادفی)*.
  - **جدول «بازماندگان دو نیمهٔ سال در بین ۳۶ مدل» (قابل سورت + دکمهٔ ذره‌بین `🔍` بازرس تک‌گره + چک‌باکس ساخت سبد مستقیم):** ستون‌های نام ناحیه، مدل استاپ و خروجِ برنده، فیلتر پایه (همه / فقط هم‌جهت ورود اول)، سود و میانگین R نیمهٔ اول (`H1`)، نیمهٔ دوم (`H2`)، فصل‌های مثبت (`q+/4`)، ماه‌های مثبت، بازهٔ اطمینان `CI95` و سود دلاری کل + دکمهٔ یک‌کلیکی **«ساخت سبد از بازماندگان انتخابی»** (که هر ردیف را با همان `slMode` و `exitModel` برندهٔ خودش و در صورت انتخاب حالت هم‌جهت، با تگ واضح به سبد می‌دهد!).

- **مراقب باش خراب نشود (دام‌ها):**
  - این اسکن فقط با زدن دکمه توسط کاربر اجرا شود (هرگز در `useEffect` هنگام باز شدن تب اجرا نشود).
  - همهٔ اعداد دلاری از `formatWholeDollar` عبور کنند و `dataMapCheck.mjs` صفر خطا بماند.

- **تست TDD (اول قرمز، بعد سبز):**
  - در `frontend/src/flagpro/__tests__/validationLabUiSource.test.ts`:
    - بررسی کن زیرتب `'truth_scan'`، اتصال به `truthAuditEngine` و `NodeInspectorModal` در `DashboardValidationTab.tsx` وجود دارند و هیچ اجرای خودکاری در ورود به تب رخ نمی‌دهد.

- **دستورات راستی‌آزمایی نهایی (گیت پایانی کل بستهٔ کامل `F-08`: `V-02` تا `V-12`):**
  1. `cd Pro-Charts/frontend && npx vitest run src/flagpro/__tests__/stagnationMonthly.test.ts src/flagpro/__tests__/validationLabStagnation.test.ts src/flagpro/__tests__/optimizerStagnationFilter.test.ts src/flagpro/__tests__/validationToSmartAnalyzer.test.ts src/flagpro/__tests__/validationManualDirtyState.test.ts src/flagpro/__tests__/validationHelpModal.test.ts src/flagpro/__tests__/truthAuditEngine.test.ts src/flagpro/__tests__/nodeInspector.test.ts src/flagpro/__tests__/validationLabUiSource.test.ts src/flagpro/__tests__/validationLabAutoPreset.test.ts src/flagpro/__tests__/dataMap.test.js`
  2. `cd Pro-Charts/frontend && npx tsc --noEmit && node scripts/dataMapCheck.mjs && npm run build`
  3. ثبت کامل فیچرهای `F-08` (`V-02` تا `V-12`) در `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md` و انتقال `F-08` به بخش «انجام‌شده» در `Pro-Charts/docs/NEXT_TASKS.md`.
