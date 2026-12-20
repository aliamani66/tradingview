// @vitest-environment jsdom
import React from 'react';
import {it,expect} from 'vitest';
import {mount,click} from './fixtures/labUi';
import {PatternTable} from '../dashboard/patternLab/PatternTable';
import {formatPatternRuleFa} from '../dashboard/patternLab/formatPatternRuleFa';
it('formats rules and sorts only visible rows',async()=>{
 const label=formatPatternRuleFa({version:1,context:{side:'BUY',minRoomR:2}});
 expect(label).toContain('خرید');
 expect(label).not.toMatch(/[{"}]/);
 const rows=['a','b'].map((executionKey,i)=>({executionKey,label:executionKey,trainNetMoney:i,
   evidenceStatus:i?'verified_in_test':'rejected',oosNetMoney:null,transferNetMoney:null}));
 await mount(<PatternTable selectedExecutionKey="b" rows={rows as never}/>);
 await click('کشف');
 expect(document.querySelector('tbody td')?.textContent).toBe('b');
 expect(document.querySelector('tbody tr')?.className).toContain('border-violet');
 await click('تأییدشده');
 expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
 expect(rows[0].label).toBe('a');
});
