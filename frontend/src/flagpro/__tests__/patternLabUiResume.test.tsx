// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {mount,click,saved,mocks,vault} from './fixtures/labUi';
import {patternLabApi} from '../dashboard/patternLab/patternLabApi';
it('waits for explicit resume and forwards checkpoints',async()=>{
 const run=mocks();
 vi.spyOn(patternLabApi,'getRun').mockResolvedValue(saved as never);
 vi.spyOn(patternLabApi,'startRun').mockResolvedValue({...saved,checkpoints:{today:{today:null}}} as never);
 vi.spyOn(patternLabApi,'finalizeRun').mockResolvedValue(saved as never);
 await mount();
 expect(run).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('اجرای ناتمام');
 await click('ادامه از گام');
 expect(patternLabApi.finalizeRun).toHaveBeenCalledOnce();
 expect(run.mock.calls[0][4]?.initialUnits?.has('today')).toBe(true);
 expect(vault).not.toHaveBeenCalled();
});

it('pauses the server job without clearing completed units on cancel',async()=>{
 const run=mocks();
 run.mockImplementationOnce((_input,_id,signal)=>new Promise((_,reject)=>{
   signal.addEventListener('abort',()=>reject(Error('aborted')));
 }));
 vi.spyOn(patternLabApi,'startRun').mockResolvedValue({...saved,checkpoints:{}} as never);
 const pause=vi.spyOn(patternLabApi,'updateStatus').mockResolvedValue(saved as never);
 const remove=vi.spyOn(patternLabApi,'deleteRun');
 await mount();
 await click('کشف و ساخت خودکار سبد');
 await click('لغو');
 expect(pause).toHaveBeenCalledWith(saved.id,'paused');
 expect(remove).not.toHaveBeenCalled();
});
