// Explicit, write-once snapshot of the working tree. Never regenerate in a test.
import { build, version } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { deepStrictEqual } from 'node:assert';

export const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const root = resolve(frontend, '..');
export const work = join(root, 'backtests', 'f15');
export const reference = join(work, 'reference');
const fixtures = join(frontend, 'src/flagpro/__tests__/fixtures/golden');
const golden = join(fixtures, 'backtest-v3.json');
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const writeNew = (file, data) => {
  mkdirSync(dirname(file), {recursive:true});
  writeFileSync(file, data, {flag:'wx'});
};

const entries = {
  engine: `
    export * from './src/flagpro/backtest/runner';
    export * from './src/flagpro/backtest/chunkedRunner';
    export * from './src/flagpro/backtest/engineSettings';
    export * from './src/flagpro/backtest/runSettings';
    export * from './src/flagpro/backtest/asOfSlicer';
    export * from './src/flagpro/server/backtestExecutionServer';
    export { DEFAULT_FLAGPRO_SETTINGS } from './src/flagpro/types';
    export { XAUUSD_1M_2026_11_20 } from './src/flagpro/__tests__/fixtures/xauusd1m20261120';
  `,
  worker: `
    import { parentPort } from 'node:worker_threads';
    globalThis.self = globalThis;
    globalThis.postMessage = msg => parentPort.postMessage(msg);
    await import('./src/flagpro/backtest/backtest.worker');
    parentPort.on('message', data => self.onmessage({data}));
  `,
};

export async function bundleEngine(dir, capture = false) {
  const sources = new Set(['frontend/package.json','frontend/package-lock.json',
    'frontend/scripts/runAnalyticsSidecar.mjs','backend/requirements.txt',
    'backend/backtest_api.py','backend/backtest_store.py','backend/flagpro_service.py']);
  for (const [name,contents] of Object.entries(entries)) {
    const result = await build({absWorkingDir:frontend, stdin:{contents, resolveDir:frontend, loader:'ts'},
      platform:'node', format:'esm', target:'node20', bundle:true, metafile:true,
      write:false, outfile:name+'.mjs', logLevel:'silent'});
    writeNew(join(dir,name+'.mjs'),result.outputFiles[0].contents);
    for (const file of Object.keys(result.metafile.inputs)) {
      if (!file.startsWith('<')) sources.add(relative(root,resolve(frontend,file)).replaceAll('\\','/'));
    }
  }
  if (!capture) return;
  const hashes = {};
  for (const name of [...sources].sort()) {
    if (name.startsWith('../')) throw Error('External source '+name);
    const bytes = readFileSync(join(root,name));
    writeNew(join(dir,name),bytes);
    hashes[name] = digest(bytes);
  }
  for (const name of ['engine.mjs','worker.mjs']) hashes[name] = digest(readFileSync(join(dir,name)));
  return {node:process.version, esbuild:version, hashes};
}

export function checkReference() {
  const pin = JSON.parse(readFileSync(golden,'utf8'));
  const manifest = readFileSync(join(reference,'manifest.json'));
  if (digest(manifest) !== pin.manifestSha256) throw Error('Unrecognized reference manifest');
  const meta = JSON.parse(manifest);
  if (digest(Buffer.from(pin.gzipBase64, 'base64')) !== meta.fixtureSha256) {
    throw Error('Reference golden fixture changed');
  }
  for (const [path,expected] of Object.entries(meta.hashes)) {
    if (digest(readFileSync(join(reference,path))) !== expected) throw Error('Reference changed: '+path);
  }
  if (process.version !== meta.node) throw Error('Use reference Node version '+meta.node);
  return meta;
}

export function goldInput(engine,stepSec) {
  const m1 = engine.XAUUSD_1M_2026_11_20;
  const spec = {id:'golden',symbol:'XAUUSD',fromMs:m1[20].timestamp,toMs:m1[125].timestamp,
    stepSec,spreadPips:0.8,htfAlignment:'ny_close',warmupMs:20*60000,runoffMs:15*60000,
    pointSize:0.01,digits:2,settings:engine.buildBacktestSettings(engine.DEFAULT_FLAGPRO_SETTINGS,{stepSec})};
  return {spec,m1};
}

async function freeze() {
  if (existsSync(reference) || existsSync(golden)) throw Error('Refusing to overwrite an existing reference');
  const manifest = await bundleEngine(reference,true);
  const engine = await import(pathToFileURL(join(reference,'engine.mjs')));
  const cases = [60,300].map(step => {
    const input = goldInput(engine,step);
    const run = () => {
      const {trades,timelines,warmupSpentNodeKeys} = engine.runBacktestSync(structuredClone(input));
      if (!trades.length) throw Error('Empty fixture');
      return {trades,timelines,warmupSpentNodeKeys};
    };
    const raw = run();
    deepStrictEqual(run(),raw);
    return {input,raw};
  });
  const packed = gzipSync(JSON.stringify(cases,(_k,v)=>{
    if (v === undefined) return {$fpUndefined:true};
    if (Object.is(v,-0)) return {$fpNumber:'-0'};
    if (typeof v === 'number' && !Number.isFinite(v)) return {$fpNumber:String(v)};
    return v;
  }),{level:9});
  manifest.inputs = cases.map(({input})=>digest(JSON.stringify(input)));
  manifest.fixtureSha256 = digest(packed);
  const json = JSON.stringify(manifest,null,2);
  writeNew(join(reference,'manifest.json'),json);
  writeNew(golden,JSON.stringify({manifestSha256:digest(json),gzipBase64:packed.toString('base64')},null,2)+'\n');
  console.log('Frozen',reference,'files',Object.keys(checkReference().hashes).length,
    'trades',cases.map(c=>c.raw.trades.length));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--freeze') await freeze();
  else console.log('Verified',Object.keys(checkReference().hashes).length,'files');
}
