import { formatWholeDollar } from '../dashboardFormat';
import React, { useEffect, useRef, useState } from 'react';
import { backtestApi } from '../../backtest/backtestApi';
import { BACKTEST_ENGINE_VERSION } from '../../backtest/chunkedRunner';
import { packCandlesToFloat64 } from '../../backtest/runner';
import type { LabSourceResult } from './source';
import type { SpreadExperiment } from './spreadExperiment';
import type { SpreadReplayStressResult } from './spreadReplay';

export function SpreadPanel({ source, input, rules }: Pick<SpreadExperiment, 'input' | 'rules'> & { source: LabSourceResult }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const start = async () => {
    const run = source.run;
    const snapshot = source.rawSnapshot;
    if (!run || !snapshot || run.meta.engineVersion !== BACKTEST_ENGINE_VERSION ||
      !run.meta.settings || !Number.isFinite(run.spreadPips) || !(run.spreadPips > 0) ||
      typeof run.meta.warmupMs !== 'number' || run.meta.warmupMs < 0 ||
      !Number.isFinite(run.meta.warmupMs) || (run.stepSec !== 60 && run.stepSec !== 300)) {
      setMessage('تنظیمات اصلی، نسخهٔ موتور یا اسپرد قابل تأیید نیست.'); return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setMessage('دریافت کندل‌های بخش کشف');
    let worker: Worker | undefined;
    try {
      const from = input.originMs - run.meta.warmupMs;
      const candles = packCandlesToFloat64((await backtestApi.loadM1(input.symbol, from, input.cutoffMs - 1, undefined, controller.signal))
        .filter(c => c.timestamp >= from && c.timestamp + 60000 <= input.cutoffMs));
      if (controller.signal.aborted) return;
      const data: SpreadExperiment = {
        input: { ...input, rows: input.rows.filter(r => r.entryTimeMs < input.cutoffMs) }, rules, candles,
        spec: {
          id: run.id, symbol: run.symbol, fromMs: input.originMs, toMs: input.cutoffMs, warmupMs: run.meta.warmupMs,
          runoffMs: 0, stepSec: run.stepSec, spreadPips: run.spreadPips, htfAlignment: run.htfAlignment,
          digits: snapshot.digits, pointSize: snapshot.pointSize, settings: snapshot.activeSettings
        }
      };
      setMessage('بازپخش موقت و مقایسه با مبنا');
      const result = await new Promise<SpreadReplayStressResult>((resolve, reject) => {
        worker = new Worker(new URL('./spreadExperiment.worker.ts', import.meta.url), { type: 'module' });
        controller.signal.addEventListener('abort', () => reject(new Error('لغو شد')), { once: true });
        worker.onerror = ev => reject(new Error(ev.message));
        worker.onmessage = ev => ev.data.error ? reject(new Error(ev.data.error)) : resolve(ev.data.result);
        worker.postMessage(data, [candles.buffer]);
      });
      setMessage(result.status === 'ok' ? 'سود مبنا ' + formatWholeDollar(result.baseline!.netMoney,{signed:true}) + ' · اسپرد ۲۵٪ بیشتر ' + formatWholeDollar(result.plus25!.netMoney,{signed:true}) + ' · ۵۰٪ بیشتر ' + formatWholeDollar(result.plus50!.netMoney,{signed:true}) :
        'آزمون معتبر نیست. ' + result.mismatchReason);
    } catch (error) { if (!controller.signal.aborted) setMessage(String(error)); }
    finally { worker?.terminate(); if (!controller.signal.aborted) setBusy(false); }
  };
  return <section className="fp-subcard p-3"><button className="fp-btn-secondary" type="button" onClick={() => {
    if (!busy) void start();
    else { pending.current?.abort(); setMessage('لغو شد'); setBusy(false); }
  }}>
    {busy ? 'لغو بازپخش' : 'آزمون اسپرد روی کندل‌های کشف'}</button> <span>{message}</span></section>;
}
