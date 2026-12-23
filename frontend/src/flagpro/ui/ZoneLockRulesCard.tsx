import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { MARKET_SESSION_PRESETS, utcHourToIranLabel } from '../dashboard/backtestAnalyzer';
import { EXIT_MODEL_SHORT_LABELS, NodeGroupingMode } from '../dashboard/nodeTypeTable';
import { EXIT_STRATEGY_MODELS, FIXED_EXIT_CONFIGS } from '../engine/exitModelEvaluator';
import {
  ExitStrategyModel,
  FlagBoxItem,
  SimulatedTradeSetup,
  StopLossMode,
  ZoneFilterRule,
  ZoneLockApplyMode,
  ZoneLockSettings,
} from '../types';
import {
  collectAvailableBoxChoices,
  describeHoursFa,
  extractZoneLockRules,
  moveZoneLockRule,
  removeZoneLockRule,
  SL_MODE_SHORT_LABELS_FA,
  upsertZoneLockRule,
} from './zoneLockSummary';

const TF_TAGS_FOR_RULES = ['W1', 'D1', 'H4', 'H1', 'M15', 'M5', 'M1'];
const ALL_24_HOURS = Array.from({ length: 24 }, (_, i) => i);

const SIDE_LABELS_FA: Record<ZoneFilterRule['side'], string> = {
  ALL: 'خرید و فروش',
  BUY: 'فقط خرید',
  SELL: 'فقط فروش',
};

const GROUPING_LABELS_FA: Array<{ id: NodeGroupingMode; label: string }> = [
  { id: 'pure_genus', label: 'جنس خالص گره' },
  { id: 'scale_genus', label: 'جنس فراکتال (اسکیل)' },
  { id: 'exact', label: 'با تایم‌فریم کامل' },
  { id: 'tf_role_family', label: 'تایم + نقش' },
  { id: 'role_family', label: 'نقش باکس' },
];

export interface ZoneLockRulesCardProps {
  zoneLock: ZoneLockSettings | null;
  applyMode: ZoneLockApplyMode;
  fallbackExitModel?: ExitStrategyModel;
  boxes?: FlagBoxItem[];
  evaluatedTrades?: SimulatedTradeSetup[];
  onChangeZoneLock: (next: ZoneLockSettings | null) => void;
}

function createEmptyRule(existingCount: number): ZoneFilterRule {
  return {
    id: `ind-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    label: `قانون ${(existingCount + 1).toLocaleString('fa-IR')}`,
    allowedTfs: ['M5', 'M15'],
    allowedHours: [...ALL_24_HOURS],
    side: 'ALL',
    selectedZoneKeys: [],
    grouping: 'role_family',
  };
}

export const ZoneLockRulesCard: React.FC<ZoneLockRulesCardProps> = ({
  zoneLock,
  applyMode,
  fallbackExitModel = 'scale_out_be',
  boxes,
  evaluatedTrades,
  onChangeZoneLock,
}) => {
  const rules = useMemo(() => extractZoneLockRules(zoneLock), [zoneLock]);
  const [draft, setDraft] = useState<ZoneFilterRule | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const availableChoices = useMemo(() => {
    if (!draft) return [];
    const choices = collectAvailableBoxChoices({
      boxes,
      evaluatedTrades,
      allowedTfs: draft.allowedTfs,
      side: draft.side,
      grouping: draft.grouping,
    });
    const present = new Set(choices.map((c) => c.key));
    const preserved = draft.selectedZoneKeys
      .filter((k) => !present.has(k))
      .map((key) => ({ key, count: 0, tradeCount: 0 }));
    return preserved.length > 0 ? [...preserved, ...choices] : choices;
  }, [draft, boxes, evaluatedTrades]);

  const startNewRule = () => {
    setErrorMsg('');
    setDraft(createEmptyRule(rules.length));
  };

  const startEditRule = (rule: ZoneFilterRule) => {
    setErrorMsg('');
    setDraft({
      ...rule,
      allowedTfs: [...rule.allowedTfs],
      allowedHours: [...rule.allowedHours],
      selectedZoneKeys: [...rule.selectedZoneKeys],
    });
  };

  const toggleDraftTf = (tf: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.allowedTfs.includes(tf);
      const nextTfs = exists
        ? prev.allowedTfs.filter((t) => t !== tf)
        : [...prev.allowedTfs, tf];
      return { ...prev, allowedTfs: nextTfs };
    });
  };

  const toggleDraftHour = (hr: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.allowedHours.includes(hr);
      const nextHours = exists
        ? prev.allowedHours.filter((h) => h !== hr)
        : [...prev.allowedHours, hr].sort((a, b) => a - b);
      return { ...prev, allowedHours: nextHours };
    });
  };

  const toggleDraftZone = (key: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.selectedZoneKeys.includes(key);
      const nextKeys = exists
        ? prev.selectedZoneKeys.filter((k) => k !== key)
        : [...prev.selectedZoneKeys, key];
      return { ...prev, selectedZoneKeys: nextKeys };
    });
  };

  const handleSaveDraft = () => {
    if (!draft) return;
    if (draft.allowedTfs.length === 0) {
      setErrorMsg('حداقل یک تایم‌فریم باید انتخاب شود.');
      return;
    }
    if (draft.allowedHours.length === 0) {
      setErrorMsg('حداقل یک ساعت مجاز باید انتخاب شود.');
      return;
    }
    const cleanDraft: ZoneFilterRule = {
      ...draft,
      label: draft.label?.trim() || undefined,
      slMode: draft.slMode || undefined,
      exitModel: draft.exitModel || undefined,
    };
    const nextLock = upsertZoneLockRule(
      zoneLock,
      cleanDraft,
      Date.now(),
      fallbackExitModel
    );
    onChangeZoneLock(nextLock);
    setDraft(null);
    setErrorMsg('');
  };

  const handleRemoveRule = (ruleId: string) => {
    if (draft?.id === ruleId) setDraft(null);
    onChangeZoneLock(
      removeZoneLockRule(zoneLock, ruleId, Date.now(), fallbackExitModel)
    );
  };

  const handleMoveRule = (ruleId: string, delta: -1 | 1) => {
    const next = moveZoneLockRule(
      zoneLock,
      ruleId,
      delta,
      Date.now(),
      fallbackExitModel
    );
    if (next) onChangeZoneLock(next);
  };

  return (
    <div className="rounded bg-[#131722] border border-[#38bdf8]/35 p-2 space-y-2">
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 font-semibold text-[#38bdf8] text-[11px]">
          <Lock className="w-3 h-3 shrink-0" />
          <span>
            {zoneLock ? `قفل باکس و ساعت فعال (${rules.length})` : 'ساعت معامله به تفکیک باکس'}
          </span>
        </div>
        {!draft && (
          <button
            type="button"
            onClick={startNewRule}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10px] font-bold cursor-pointer transition-colors"
          >
            <Plus className="w-3 h-3" />
            <span>قانون جدید</span>
          </button>
        )}
      </div>

      {/* Inline Editor for Adding/Editing a Box-Hour Rule */}
      {draft && (
        <div className="rounded border border-[#38bdf8]/50 bg-[#0b101b] p-2 space-y-2 text-[10px]">
          <div className="flex items-center justify-between gap-1.5">
            <span className="font-bold text-white">تنظیم قانون باکس و ساعت:</span>
            <input
              type="text"
              value={draft.label ?? ''}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              placeholder="نام قانون (اختیاری)"
              className="w-28 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-[10px] text-white outline-none focus:border-[#38bdf8]"
            />
          </div>

          {/* Timeframes */}
          <div className="space-y-1">
            <div className="text-[9.5px] text-[#787b86]">۱. تایم‌فریم باکس:</div>
            <div className="flex flex-wrap gap-1">
              {TF_TAGS_FOR_RULES.map((tf) => {
                const active = draft.allowedTfs.includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => toggleDraftTf(tf)}
                    dir="ltr"
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold cursor-pointer ${
                      active
                        ? 'bg-[#2962ff]/25 border-[#2962ff] text-white'
                        : 'bg-[#131722] border-[#2a2e39] text-[#64748b] hover:text-white'
                    }`}
                  >
                    {tf}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Direction */}
          <div className="space-y-1">
            <div className="text-[9.5px] text-[#787b86]">۲. جهت معامله:</div>
            <div className="grid grid-cols-3 gap-1">
              {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setDraft({ ...draft, side: s })}
                  className={`py-0.5 rounded border text-[9.5px] font-bold cursor-pointer ${
                    draft.side === s
                      ? s === 'BUY'
                        ? 'bg-[#089981]/25 border-[#089981] text-[#089981]'
                        : s === 'SELL'
                        ? 'bg-[#f23645]/25 border-[#f23645] text-[#f23645]'
                        : 'bg-[#0284c7]/30 border-[#38bdf8] text-white'
                      : 'bg-[#131722] border-[#2a2e39] text-[#787b86]'
                  }`}
                >
                  {SIDE_LABELS_FA[s]}
                </button>
              ))}
            </div>
          </div>

          {/* Box / Role Picker */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[9.5px] text-[#787b86]">
                ۳. نوع باکس ({draft.selectedZoneKeys.length === 0 ? 'همه باکس‌ها' : `${draft.selectedZoneKeys.length} انتخاب`}):
              </span>
              {draft.selectedZoneKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, selectedZoneKeys: [] })}
                  className="text-[9.5px] text-[#38bdf8] hover:underline cursor-pointer"
                >
                  همه باکس‌ها
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1">
              {GROUPING_LABELS_FA.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() =>
                    setDraft({ ...draft, grouping: g.id, selectedZoneKeys: [] })
                  }
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold cursor-pointer ${
                    draft.grouping === g.id
                      ? 'bg-[#1e293b] border-[#38bdf8] text-[#38bdf8]'
                      : 'bg-[#131722] border-[#2a2e39] text-[#787b86]'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>

            <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1 p-1 rounded bg-[#131722] border border-[#2a2e39]">
              {availableChoices.length === 0 ? (
                <span className="text-[9.5px] text-[#787b86] p-1 leading-relaxed">
                  باکس محاسبه‌شده‌ای برای این تایم‌فریم روی چارت باز نیست (باکس‌ها پس از ذخیره قانون خودکار محاسبه می‌شوند، یا از حالت «نقش باکس» / «تایم + نقش» انتخاب کنید).
                </span>
              ) : (
                availableChoices.map((c) => {
                  const picked = draft.selectedZoneKeys.includes(c.key);
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => toggleDraftZone(c.key)}
                      title={`${c.count} باکس · ${c.tradeCount} معامله ارزیابی‌شده`}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] cursor-pointer ${
                        picked
                          ? 'bg-[#38bdf8]/20 border-[#38bdf8] text-white font-bold'
                          : 'bg-[#1e222d] border-[#2a2e39] text-[#cbd5e1] hover:border-[#64748b]'
                      }`}
                    >
                      <bdi dir="ltr">{c.key}</bdi>
                      {(c.count > 0 || c.tradeCount > 0) && (
                        <span className="text-[8.5px] text-[#787b86]">
                          ({c.count || c.tradeCount})
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Allowed Hours Picker (Iran time + UTC) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[9.5px] text-[#787b86] flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-300" />
                <span>۴. ساعت معامله (ایران):</span>
              </span>
              <div className="flex items-center gap-2 text-[9.5px]">
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, allowedHours: [...ALL_24_HOURS] })}
                  className="text-[#38bdf8] hover:underline cursor-pointer"
                >
                  ۲۴ ساعت
                </button>
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, allowedHours: [] })}
                  className="text-rose-400 hover:underline cursor-pointer"
                >
                  پاک کردن
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {MARKET_SESSION_PRESETS.map((preset) => {
                const isActive =
                  draft.allowedHours.length === preset.hoursUtc.length &&
                  preset.hoursUtc.every((h) => draft.allowedHours.includes(h));
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, allowedHours: [...preset.hoursUtc] })
                    }
                    title={`${preset.titleFa} (${preset.iranRangeFa})`}
                    className={`px-1.5 py-0.5 rounded border text-[9px] cursor-pointer ${
                      isActive
                        ? 'bg-[#0284c7] border-[#38bdf8] text-white font-bold'
                        : 'bg-[#131722] border-[#2a2e39] text-[#94a3b8] hover:text-white'
                    }`}
                  >
                    {preset.titleFa}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-6 gap-1">
              {ALL_24_HOURS.map((hr) => {
                const active = draft.allowedHours.includes(hr);
                const ir = utcHourToIranLabel(hr);
                return (
                  <button
                    key={hr}
                    type="button"
                    onClick={() => toggleDraftHour(hr)}
                    title={`ایران ${ir} | UTC ${String(hr).padStart(2, '0')}:00`}
                    dir="ltr"
                    className={`py-0.5 rounded border text-center font-mono text-[9px] cursor-pointer ${
                      active
                        ? 'bg-amber-500/20 border-amber-400/70 text-amber-200 font-bold'
                        : 'bg-[#131722] border-[#2a2e39] text-[#64748b] hover:text-[#cbd5e1]'
                    }`}
                  >
                    {ir}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Per-rule SL & Exit Model */}
          <div className="space-y-1">
            <div className="text-[9.5px] text-[#787b86]">۵. مدل حد ضرر و خروج قانون:</div>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={draft.slMode ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    slMode: (e.target.value || undefined) as StopLossMode | undefined,
                  })
                }
                className="w-full px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-[9.5px] text-white outline-none focus:border-[#38bdf8]"
              >
                <option value="">SL: پیش‌فرض اندیکاتور</option>
                {(Object.keys(SL_MODE_SHORT_LABELS_FA) as StopLossMode[]).map((m) => (
                  <option key={m} value={m}>
                    SL: {SL_MODE_SHORT_LABELS_FA[m]}
                  </option>
                ))}
              </select>
              <select
                value={draft.exitModel ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    exitModel: (e.target.value || undefined) as ExitStrategyModel | undefined,
                  })
                }
                className="w-full px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-[9.5px] text-white outline-none focus:border-[#38bdf8]"
              >
                <option value="">خروج: پیش‌فرض قفل</option>
                {EXIT_STRATEGY_MODELS.map((m) => (
                  <option key={m.model} value={m.model}>
                    {EXIT_MODEL_SHORT_LABELS[m.model] ?? m.title}
                  </option>
                ))}
                <optgroup label="تارگت یکجا (Fixed R:R)">
                  {(Object.keys(FIXED_EXIT_CONFIGS) as ExitStrategyModel[]).map((m) => (
                    <option key={m} value={m}>
                      {EXIT_MODEL_SHORT_LABELS[m] ?? m}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {errorMsg && <div className="text-[9.5px] text-rose-400 font-semibold">{errorMsg}</div>}

          <div className="flex items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={handleSaveDraft}
              className="flex-1 py-1 rounded bg-[#089981] hover:bg-[#077d69] text-white font-bold text-[10px] cursor-pointer transition-colors"
            >
              ذخیره و اعمال روی چارت
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setErrorMsg('');
              }}
              className="px-2.5 py-1 rounded bg-[#1e222d] hover:bg-[#2a2e39] border border-[#2a2e39] text-[#cbd5e1] text-[10px] cursor-pointer"
            >
              انصراف
            </button>
          </div>
        </div>
      )}

      {/* Active Rules List */}
      {zoneLock ? (
        <div className="space-y-1.5">
          {rules.map((rule, idx) => (
            <div
              key={rule.id}
              className="rounded border border-[#2a2e39] bg-[#0b101b] p-1.5 space-y-1 text-[10px]"
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="font-bold text-violet-300">
                    {rule.label || `قانون ${(idx + 1).toLocaleString('fa-IR')}`}
                  </span>
                  <span dir="ltr" className="text-[#38bdf8] font-mono text-[9.5px]">
                    [{rule.allowedTfs.join(',')}]
                  </span>
                  <span
                    className={`font-semibold text-[9.5px] ${
                      rule.side === 'BUY'
                        ? 'text-emerald-400'
                        : rule.side === 'SELL'
                        ? 'text-rose-400'
                        : 'text-[#d1d4dc]'
                    }`}
                  >
                    {SIDE_LABELS_FA[rule.side]}
                  </span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {rules.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveRule(rule.id, -1)}
                        title="افزایش اولویت قانون (بالاتر)"
                        className="p-0.5 rounded text-[#787b86] hover:text-white disabled:opacity-25 cursor-pointer disabled:cursor-default"
                      >
                        <ChevronUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === rules.length - 1}
                        onClick={() => handleMoveRule(rule.id, 1)}
                        title="کاهش اولویت قانون (پایین‌تر)"
                        className="p-0.5 rounded text-[#787b86] hover:text-white disabled:opacity-25 cursor-pointer disabled:cursor-default"
                      >
                        <ChevronDown className="w-3 h-3" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => startEditRule(rule)}
                    title="ویرایش این قانون"
                    className="p-0.5 rounded text-[#787b86] hover:text-[#38bdf8] cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveRule(rule.id)}
                    title="حذف این قانون"
                    className="p-0.5 rounded text-[#787b86] hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1 text-[9px]">
                <span className="px-1 py-0.2 rounded bg-[#131722] border border-[#2a2e39] text-[#cbd5e1]">
                  {rule.slMode ? SL_MODE_SHORT_LABELS_FA[rule.slMode] : 'SL عمومی'}
                </span>
                <span
                  dir="ltr"
                  className="px-1 py-0.2 rounded bg-[#1e293b] border border-[#38bdf8]/40 text-[#7dd3fc] font-semibold"
                >
                  {EXIT_MODEL_SHORT_LABELS[rule.exitModel ?? zoneLock.exitModel ?? fallbackExitModel] ??
                    rule.exitModel ??
                    zoneLock.exitModel}
                </span>
              </div>

              <div className="text-[9.5px] text-amber-300">
                ساعت (ایران):{' '}
                {rule.allowedHours.length === 24
                  ? 'کل ۲۴ ساعت'
                  : describeHoursFa(rule.allowedHours)}
              </div>

              <div className="text-[9.5px] text-[#cbd5e1] flex flex-wrap gap-1">
                {rule.selectedZoneKeys.length === 0 ? (
                  <span className="text-[#787b86]">همه باکس‌های تایم‌فریم انتخاب‌شده</span>
                ) : (
                  rule.selectedZoneKeys.map((zk) => (
                    <bdi
                      key={zk}
                      dir="ltr"
                      className="px-1 py-0.2 rounded bg-[#131722] border border-[#2a2e39] text-[9px] font-mono"
                    >
                      {zk}
                    </bdi>
                  ))
                )}
              </div>
            </div>
          ))}

          <div className="flex items-center justify-between text-[9.5px] text-[#787b86]">
            <span>
              خروج:{' '}
              <bdi dir="ltr" className="text-[#cbd5e1]">
                {EXIT_MODEL_SHORT_LABELS[zoneLock.exitModel] ?? zoneLock.exitModel}
              </bdi>
            </span>
            <span dir="ltr" className="font-mono">
              {new Date(zoneLock.appliedAtMs).toLocaleString('en-GB', {
                timeZone: 'Asia/Tehran',
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </span>
          </div>

          <div className="text-[9.5px] text-[#787b86]">
            {applyMode === 'keep'
              ? 'روی چارت فقط باکس‌ها و معامله‌های جدید این قوانین نمایش داده می‌شوند؛ معامله‌های قبلی می‌مانند.'
              : 'روی چارت فقط باکس‌ها و معامله‌های این قوانین نمایش داده و باز می‌شوند.'}
          </div>

          <button
            type="button"
            onClick={() => {
              setDraft(null);
              onChangeZoneLock(null);
            }}
            className="w-full px-2 py-1 rounded bg-[#1e222d] hover:bg-[#2a2e39] border border-[#2a2e39] text-[10px] text-[#ff9800] font-semibold cursor-pointer transition-colors"
          >
            برداشتن همه قفل‌ها
          </button>
        </div>
      ) : (
        !draft && (
          <div className="text-[10px] text-[#787b86]">
            قفل باکس خاموش است؛ روی «قانون جدید» بزنید تا مشخص کنید هر باکس دقیقاً در چه ساعتی معامله کند (یا از داشبورد اعمال کنید).
          </div>
        )
      )}
    </div>
  );
};
