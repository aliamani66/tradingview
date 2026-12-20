import { it, expect, vi } from 'vitest';
import { research } from '../dashboard/patternLab/research';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildFullSpanPatternLabFixture } from './fixtures/patternLab';
const f = buildFullSpanPatternLabFixture();
const input = {
  runId: 'probe', symbol: 'EURUSD', originMs: f.originMs, cutoffMs: f.researchEndMs,
  profile: buildResearchProfile(createDefaultPatternLabConfig()), rows: f.setups.filter(t => t.entryTimeMs < f.researchEndMs)
};
import {parsePatternLabCliArgs,runHeadlessPatternLabCli} from '../dashboard/patternLab/headlessPatternLab';
import {backtestApi} from '../backtest/backtestApi';
import {patternLabApi} from '../dashboard/patternLab/patternLabApi';
it('validates arguments',()=>{
 expect(()=>parsePatternLabCliArgs(['run','--bad'])).toThrow();
 for(const line of ['list --json','show --id a','run --latest --symbol EURUSD --balance 200 --commission 0 --lot 1 --min-stop-pips 2 --concurrency 1 --max-dd 3 --max-dd-unit pct --max-open-risk 1 --max-open-risk-unit usd']) expect(()=>parsePatternLabCliArgs(line.split(' '))).not.toThrow();
});
it('guards source, splits before research and saves unless disabled',async()=>{
 const toMs=input.originMs+Math.round((input.cutoffMs-input.originMs)/0.8);
 const run={id:'a',fromMs:input.originMs,toMs,symbol:'EURUSD',rawStatus:'completed',tradesCount:2,
 trades:[input.rows[0],{...input.rows[0],entryTimeMs:toMs-1,id:'vault'}]};
 const get=vi.spyOn(backtestApi,'getRun').mockResolvedValue(run as never);
 const start=vi.spyOn(patternLabApi,'startRun').mockImplementation(async p=>({...p,id:'s',checkpoints:{}} as never));
 const save=vi.spyOn(patternLabApi,'saveRun').mockResolvedValue({id:'s'} as never);
 const stdout=vi.fn();
 const execute=vi.fn(async (i:typeof input)=>research(i));
 const cli=(...extra:string[])=>runHeadlessPatternLabCli(['run','--run-id','a','--json',...extra],{execute,stdout});
 get.mockResolvedValueOnce({...run,rawStatus:'running'} as never);
 await expect(cli()).rejects.toThrow();
 get.mockResolvedValueOnce({...run,toMs:run.fromMs+1000} as never);
 await expect(cli()).rejects.toThrow();
 await cli('--no-save');
 expect(start).not.toHaveBeenCalled();
 expect(save).not.toHaveBeenCalled();
 await cli();
 expect(save).toHaveBeenCalledOnce();
 expect(execute.mock.calls[0][0].rows.map(t=>t.id)).toEqual([input.rows[0].id]);
 expect(JSON.parse(stdout.mock.calls[0][0]).previewOnly).toBe(true);
 vi.restoreAllMocks();
});
