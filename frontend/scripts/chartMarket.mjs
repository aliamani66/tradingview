export function chartMarket({api,resampleCandles,seconds}) {
  const tickMs=Date.UTC(2026,10,18,14,37,35);
  const symbol='SYNTH';
  function generate(seed) {
   let state=seed;
   const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
   const round=v=>Math.round(v*100)/100;
   let price=3200;
   const source=[];
   for(let ts=Math.floor(tickMs/60000)*60000-3200000*60000;ts<=tickMs;ts+=60000){
    const day=(Math.floor((ts+2*3600000)/86400000)+4)%7;
    if(day===0||day===6) continue;
    const open=price;
    price=round(open+(rand()+rand()+rand()-1.5)*0.81);
    const high=round(Math.max(price,open)+rand()*0.22);
    const low=round(Math.min(price,open)-rand()*0.22);
    const h=ts-ts%3600000;
    if(ts>tickMs-155000*60000) {
     source.push({timestamp:ts,open,high,low,close:price,volume:60,spread:16});
    } else {
     const last=source.at(-1);
     if(last?.timestamp===h){last.high=Math.max(last.high,high);last.low=Math.min(last.low,low);last.close=price;last.volume+=60}
     else source.push({timestamp:h,open,high,low,close:price,volume:60,spread:16});
    }
   }
   // Allow for partial first/last bars and weekends in 6,500 M15 candles.
   const m1=source.slice(-105000);
   const all={'1m':m1};
   for(let tf of ['5m','15m','1h','4h','1D','1W']) all[tf]=resampleCandles(seconds[tf]<3600?m1:source,tf);
   return all;
  }
  function setup(seed){
   const all=generate(seed);
   api.getCandles=async(s,tf,n)=>({candles:all[tf].slice(-n)});
   api.getCandlesWindow=async(s,tf,ts,b,a)=>{const arr=all[tf];let ix=arr.findIndex(c=>c.timestamp>=ts); if(ix<0)ix=arr.length;return {candles:arr.slice(Math.max(ix-b,0),ix+a)}};
   return all;
  }
  return {all:setup(431),symbol,tickMs};
}
