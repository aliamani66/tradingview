import type {PatternRuleV1} from '../../engine/patternRule';

export function formatPatternRuleFa(rule:PatternRuleV1) {
  const c=rule.context;
  const labels:Record<string,string>={london_ny:'لندن و نیویورک',london_overlap:'هم‌پوشانی لندن'};
  const parts=[
    c?.tfTag,c?.side && (c.side==='BUY'?'خرید':'فروش'),rule.exactNodeTypeKey,
    rule.nodeRoles?.length && 'نقش '+rule.nodeRoles.join(' یا '),
    rule.refTfs?.length && 'مرجع '+rule.refTfs.join(' یا '),
    rule.exactSwapGen!=null && 'نسل تبدیل '+rule.exactSwapGen,
    rule.minSwapGen!=null && 'حداقل نسل تبدیل '+rule.minSwapGen,
    ...rule.ancestors?.map(a=>['والد زنجیره در فاصلهٔ '+a.offset,a.tfTag,a.roles?.join(' یا '),
      a.refTfs?.join(' یا '),a.edgeFromChild,a.minSwapGen!=null && 'حداقل نسل '+a.minSwapGen].filter(Boolean).join(' '))??[],
    ...rule.nestedParents?.map(a=>['والد تودرتو',a.tfTag,a.roles?.join(' یا '),
      a.aligned!=null && (a.aligned?'هم‌جهت':'خلاف جهت')].filter(Boolean).join(' '))??[],
    c?.trend && (c.trend==='aligned_only'?'هم‌جهت روند':'بدون روند مخالف'),
    c?.minRoomR && 'فضای حرکت حداقل '+c.minRoomR+'R',
    c?.launchedFromHtf!=null && (c.launchedFromHtf?'شروع از تایم بالاتر':'بدون شروع از تایم بالاتر'),
    c?.noSpikeApproach!=null && (c.noSpikeApproach?'ورود بدون جهش':'ورود با جهش'),
    c?.sessionId && 'جلسهٔ '+(labels[c.sessionId]??c.sessionId)
  ];
  return parts.filter(Boolean).join(' · ') || 'همهٔ فرصت‌های مجاز';
}
