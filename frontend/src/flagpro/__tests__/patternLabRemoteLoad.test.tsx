// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {mount,click,result,saved,mocks,vault} from './fixtures/labUi';
import {patternLabApi} from '../dashboard/patternLab/patternLabApi';
it('loads only summaries until clicked and never opens vault',async()=>{
 const run=mocks('completed');
 const get=vi.spyOn(patternLabApi,'getRun').mockResolvedValue({...saved,status:'completed',result:await result()} as never);
 await mount();
 expect(get).not.toHaveBeenCalled();
 await click('بارگذاری');
 expect(document.body.textContent).toContain('سبد اصلی');
 expect(document.querySelectorAll('[role=tab]')).toHaveLength(4);
 expect(document.querySelector('button:not([class])')).toBeNull();
 expect(document.querySelector('[role=tabpanel]:not([hidden])')?.textContent).not.toMatch(/\d+\.00/);
 await click('الگوها و نقشه');
 expect(document.querySelector('[role=tabpanel]:not([hidden]) tbody tr')).toBeTruthy();
 await click('آزمون آینده');
 expect(document.querySelector('[role=tabpanel]:not([hidden])')?.textContent).toContain('آزمون بیرونی');
 await click('صندوق ۲۰٪ و رصد');
 expect(run).not.toHaveBeenCalled();
 expect(vault).not.toHaveBeenCalled();
});
it('stays usable offline',async()=>{
 const run=mocks();
 vi.mocked(patternLabApi.listRuns).mockRejectedValue(Error('offline'));
 await mount();
 expect(document.body.textContent).toContain('کشف و ساخت خودکار سبد');
 expect(run).not.toHaveBeenCalled();
});
