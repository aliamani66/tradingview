# فهرست کنترل ۵۸ کارت F-10

هر سطر به یک فایل آزمون اختصاصی در [برنامهٔ اصلی](superpowers/plans/2026-12-19-flagpro-pattern-lab-tasks.md) متصل است. ستون آخر شواهد تکمیلی یا محدودیت آزمایش را نشان می‌دهد. وجود و موفقیت تست، جای بررسی تمام معیارهای پذیرش در محیط عملیاتی را نمی‌گیرد. [گزارش اجرا](F10-INTEGRATION.md) و [تست اتصال چند کارت](../frontend/src/flagpro/__tests__/patternLabIntegrated.test.ts) را هم ببینید.

| کارت | هدف | آزمون اختصاصی | شواهد یا محدوده |
|---|---|---|---|
| PL-01 | حفاظت از صفحه‌های موجود | [patternLabMenu](../frontend/src/flagpro/__tests__/patternLabMenu.test.ts) | آزمون اختصاصی |
| PL-02 | تنظیمات مستقل و نسخهٔ تحقیق | [patternLabConfig](../frontend/src/flagpro/__tests__/patternLabConfig.test.ts) | آزمون اختصاصی |
| PL-02A | ثبت پروفایل قبل از مشاهدهٔ نتیجه | [patternLabProfile](../frontend/src/flagpro/__tests__/patternLabProfile.test.ts) | آزمون اختصاصی |
| PL-03 | تشخیص منبع، کامل بودن و کیفیت | [patternLabSource](../frontend/src/flagpro/__tests__/patternLabSource.test.ts) | اتصال به بک‌اند و تشخیص نسخهٔ قدیمی |
| PL-04 | مرز ۸۰/۲۰ و حذف نشت در زمان | [patternLabSplit](../frontend/src/flagpro/__tests__/patternLabSplit.test.ts) | تقسیم ۶۹٬۶۱۳ و ۱۷٬۱۲۲ ردیف |
| PL-05 | تقویم قطعی و آزمون‌های داخلی | [patternLabCalendar](../frontend/src/flagpro/__tests__/patternLabCalendar.test.ts) | آزمون اختصاصی |
| PL-06 | نمونهٔ تست مرجع برای مسیر کشف | [patternLabFixture](../frontend/src/flagpro/__tests__/patternLabFixture.test.ts) | آزمون اختصاصی |
| PL-07 | ثبت نسب ساختاری هنگام تصمیم | [patternLabLineage](../frontend/src/flagpro/__tests__/patternLabLineage.test.ts) | ثبت شناسنامه در ۳۳۶ فرصت تازه |
| PL-08 | حفظ شناسنامه در ذخیره و بازیابی | [patternLabRoundTrip](../frontend/src/flagpro/__tests__/patternLabRoundTrip.test.ts) | نسخهٔ قدیمی این داده را ندارد |
| PL-09 | ویژگی‌های قابل مشاهده و تفکیک نتیجه | [patternLabFacts](../frontend/src/flagpro/__tests__/patternLabFacts.test.ts) | آزمون اختصاصی |
| PL-10 | زبان قواعد و تطبیق مشترک | [patternLabRule](../frontend/src/flagpro/__tests__/patternLabRule.test.ts) | آزمون اختصاصی |
| PL-11 | سطح ۱، ناحیه و نقش مشترک | [patternLabRole](../frontend/src/flagpro/__tests__/patternLabRole.test.ts) | آزمون اختصاصی |
| PL-12 | سطح ۲، زیرزنجیره‌های علّی و تکامل | [patternLabSequence](../frontend/src/flagpro/__tests__/patternLabSequence.test.ts) | اعتبارسنجی زنجیرهٔ بلند روی سابقهٔ قدیمی ممکن نیست |
| PL-13 | سطح ۲، والدهای تودرتو | [patternLabNesting](../frontend/src/flagpro/__tests__/patternLabNesting.test.ts) | آزمون اختصاصی |
| PL-14 | سطح ۳، ترکیب ساختار و بازار | [patternLabCombinations](../frontend/src/flagpro/__tests__/patternLabCombinations.test.ts) | آزمون اختصاصی |
| PL-15 | فهرست اعضا و مهار تعداد ترکیب‌ها | [patternLabIndex](../frontend/src/flagpro/__tests__/patternLabIndex.test.ts) | آزمون اختصاصی |
| PL-15A | سهمیهٔ جست‌وجو بدون استفاده از بازده | [patternLabBudget](../frontend/src/flagpro/__tests__/patternLabBudget.test.ts) | تطابق ماسک‌ها با ارزیابی مستقیم |
| PL-16 | محاسبهٔ مدل‌ها با ارقام داشبورد | [patternLabMoney](../frontend/src/flagpro/__tests__/patternLabMoney.test.ts) | تطابق مبالغ خالص معاملات بسته |
| PL-17 | شمارش فرصت و کنترل نمونه | [patternLabSupport](../frontend/src/flagpro/__tests__/patternLabSupport.test.ts) | آزمون اختصاصی |
| PL-17A | محاسبهٔ دقیق PF و امید خالص | [patternLabNetQuality](../frontend/src/flagpro/__tests__/patternLabNetQuality.test.ts) | آزمون اختصاصی |
| PL-18 | مقایسهٔ منصفانه و حذف تک‌شرط | [patternLabContrast](../frontend/src/flagpro/__tests__/patternLabContrast.test.ts) | افزودن مقایسهٔ مجزا برای هر محور شرط |
| PL-18A | شبکهٔ کامل ۳۶ مدل و شاهدهای هر مدل | [patternLabGrid](../frontend/src/flagpro/__tests__/patternLabGrid.test.ts) | آزمون اختصاصی |
| PL-19 | پایداری دو نیمه و بازهٔ اطمینان | [patternLabConfidence](../frontend/src/flagpro/__tests__/patternLabConfidence.test.ts) | آزمون اختصاصی |
| PL-19A | آزمون فلات و وابستگی به استاپ | [patternLabPlateau](../frontend/src/flagpro/__tests__/patternLabPlateau.test.ts) | آزمون اختصاصی |
| PL-19B | تمرکز سود روی چند برد یا یک ماه | [patternLabConcentration](../frontend/src/flagpro/__tests__/patternLabConcentration.test.ts) | آزمون اختصاصی |
| PL-19C | هزینهٔ بیشتر و فشار ثابت هر قانون | [patternLabCostStress](../frontend/src/flagpro/__tests__/patternLabCostStress.test.ts) | آزمون اختصاصی |
| PL-20 | انتخاب بهترین جفت پایدار برای هر ستاپ و فهرست کوتاه | [patternLabShortlist](../frontend/src/flagpro/__tests__/patternLabShortlist.test.ts) | مقایسهٔ جست‌وجوی شاخص‌دار و مستقیم |
| PL-20A | دفتر شمارش جست‌وجو و تثبیت فهرست | [patternLabRegistry](../frontend/src/flagpro/__tests__/patternLabRegistry.test.ts) | آزمون اختصاصی |
| PL-21 | تأیید داخلی مستقل و تعدد آزمون | [patternLabConfirmation](../frontend/src/flagpro/__tests__/patternLabConfirmation.test.ts) | آزمون اختصاصی |
| PL-22 | جداسازی خانواده و نام دیده‌نشده | [patternLabFamilySplit](../frontend/src/flagpro/__tests__/patternLabFamilySplit.test.ts) | آزمون اختصاصی |
| PL-23 | اجرای زمان‌مند و اولویت قوانین | [patternLabExecute](../frontend/src/flagpro/__tests__/patternLabExecute.test.ts) | آزمون اختصاصی |
| PL-24 | سقف ریسک و کیفیت اجرای سبد | [patternLabRisk](../frontend/src/flagpro/__tests__/patternLabRisk.test.ts) | آزمون اختصاصی |
| PL-25 | ساخت سبد متعادل و دو سیاست اختیاری | [patternLabBasket](../frontend/src/flagpro/__tests__/patternLabBasket.test.ts) | آزمون اختصاصی |
| PL-26 | اجرای یک پنجرهٔ آموزش از ابتدا تا تثبیت | [patternLabTrain](../frontend/src/flagpro/__tests__/patternLabTrain.test.ts) | آزمون اختصاصی |
| PL-27 | آزمون بیرونی روش کشف | [patternLabWalkForward](../frontend/src/flagpro/__tests__/patternLabWalkForward.test.ts) | دو گام روی نمونهٔ واقعی |
| PL-28 | آزمون انتقال به خانواده‌های حذف‌شده | [patternLabTransfer](../frontend/src/flagpro/__tests__/patternLabTransfer.test.ts) | هفت خانواده روی نمونهٔ واقعی |
| PL-29 | فشار هزینه و تمرکز سود | [patternLabStress](../frontend/src/flagpro/__tests__/patternLabStress.test.ts) | آزمون اختصاصی |
| PL-30 | آزمون دقیق اسپرد و تغییرات اجرایی | [patternLabSpreadReplay](../frontend/src/flagpro/__tests__/patternLabSpreadReplay.test.ts) | بازاجرا روی ۴٬۳۱۹ کندل |
| PL-31 | وضعیت و علت قابل پیگیری | [patternLabVerdict](../frontend/src/flagpro/__tests__/patternLabVerdict.test.ts) | آزمون اختصاصی |
| PL-31A | واژگان واحد برای پنج نتیجه | [patternLabReasons](../frontend/src/flagpro/__tests__/patternLabReasons.test.ts) | آزمون اختصاصی |
| PL-32 | اجرای پس‌زمینه با پیشرفت و لغو | [patternLabWorker](../frontend/src/flagpro/__tests__/patternLabWorker.test.ts) | اجرای واقعی پردازشگر در Chrome |
| PL-32A | انتقال کم‌حجم داده و استفادهٔ مجدد از محاسبات مستقل | [patternLabPacked](../frontend/src/flagpro/__tests__/patternLabPacked.test.ts) | استفادهٔ مجدد از بستهٔ داده داخل هر پردازشگر |
| PL-32B | پردازش موازی با تنظیم خودکار ظرفیت | [patternLabPool](../frontend/src/flagpro/__tests__/patternLabPool.test.ts) | ۱۵ اجرای مرورگر، حداکثر هفت کار مستقل |
| PL-33 | کنترل اجرا و ذخیرهٔ محدود | [patternLabSession](../frontend/src/flagpro/__tests__/patternLabSession.test.ts) | آزمون اختصاصی |
| PL-33A | یک دکمه تا یک سبد ثابت | [patternLabAutomatic](../frontend/src/flagpro/__tests__/patternLabAutomatic.test.ts) | اجرای کامل پیش‌نمایش روی دادهٔ آزمایشی |
| PL-34 | صفحهٔ شروع و گزارش مرحله‌ای | [patternLabPanel](../frontend/src/flagpro/__tests__/patternLabPanel.test.ts) | هشدار دادهٔ قدیمی در صفحه |
| PL-35 | جدول الگوها و شواهد خانواده‌ها | [patternLabTable](../frontend/src/flagpro/__tests__/patternLabTable.test.ts) | بررسی جدول در مرورگر |
| PL-35A | نقشهٔ مدل‌ها و گزارش کاهش نامزدها | [patternLabPlateauUi](../frontend/src/flagpro/__tests__/patternLabPlateauUi.test.ts) | آزمون اختصاصی |
| PL-36 | کالبدشکافی الگو و مشاهده روی چارت | [patternLabDetails](../frontend/src/flagpro/__tests__/patternLabDetails.test.ts) | کنترل محاسبات و تطبیق شناسهٔ چارت |
| PL-37 | کارگاه سبد تحقیق و گزارش ریسک | [patternLabDraft](../frontend/src/flagpro/__tests__/patternLabDraft.test.ts) | آزمون اختصاصی |
| PL-38 | ثبت سابقهٔ مشاهدهٔ صندوق | [patternLabExposure](../frontend/src/flagpro/__tests__/patternLabExposure.test.ts) | بررسی ماشینی و مشاهدهٔ صندوق آزمایشی |
| PL-39 | تثبیت نسخه و نتیجهٔ جداگانهٔ ۲۰٪ | [patternLabFinal](../frontend/src/flagpro/__tests__/patternLabFinal.test.ts) | صندوق دادهٔ واقعی باز نشده است |
| PL-40 | اجرای شرط ساختاری در قفل نواحی | [patternLabZoneLock](../frontend/src/flagpro/__tests__/patternLabZoneLock.test.ts) | آزمون اختصاصی |
| PL-41 | انتقال سیاست ریسک به اجرای مشترک | [patternLabRiskParity](../frontend/src/flagpro/__tests__/patternLabRiskParity.test.ts) | آزمون محدودیت پذیرش با قانون تشخیصی |
| PL-42 | تطابق اجرای چارت، ریپلای و بک‌تست | [patternLabParity](../frontend/src/flagpro/__tests__/patternLabParity.test.ts) | تطابق شناسهٔ ۵۷ معامله در موتور چارت و داشبورد |
| PL-43 | انتقال صریح به سبد دستی | [patternLabExport](../frontend/src/flagpro/__tests__/patternLabExport.test.ts) | ارسال و بازخوانی از FastAPI و SQLite موقت |
| PL-44 | رصد دمو و گزارش قابل بازتولید | [patternLabForward](../frontend/src/flagpro/__tests__/patternLabForward.test.ts) | فید اختیاری متصل شد. دریافت فرصت آتی هنوز مشاهده نشده است |
| PL-45 | رگرسیون، ظرفیت و تحویل نهایی | [patternLabAcceptance](../frontend/src/flagpro/__tests__/patternLabAcceptance.test.ts) | تست ظرفیت کامل مرورگر روی اجرای بزرگ باز است |
