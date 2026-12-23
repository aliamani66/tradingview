// Run from frontend with a local Chromium executable. No requests to the trading server.
import { buildSync } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const bundle = entry => buildSync({entryPoints:[entry], bundle:true, write:false,
  define:{'process.env.NODE_ENV':'"production"'}, format:'esm', target:'chrome120'}).outputFiles[0].contents;
const js = bundle('scripts/chartBrowser.tsx');
const workerFile = 'src/flagpro/overlay/flagProChart.worker.ts';
const worker = existsSync(workerFile) ? bundle(workerFile) : null;
const server = createServer((req,res) => {
  if(req.method === 'POST' && req.url === '/result'){
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      res.end('ok');
      const report = JSON.parse(data);
      console.log(JSON.stringify(report));
      finish(report.error ? 1 : 0);
    });
    return;
  }
  if(req.url === '/chart.js' || req.url === '/flagProChart.worker.ts'){
    res.setHeader('content-type','text/javascript');
    res.end(req.url === '/chart.js' ? js : worker);
    return;
  }
  res.setHeader('content-type','text/html');
  res.end('<!doctype html><div id="root"></div><script type="module" src="/chart.js"></script>');
});
let child, timer;
function finish(code){
  clearTimeout(timer);
  child?.kill();
  server.close();
  server.closeAllConnections();
  process.exitCode = code;
}
server.listen(0,'127.0.0.1',() => {
  const profile = mkdtempSync(join(tmpdir(),'flagpro-bench-'));
  const url = 'http://127.0.0.1:' + server.address().port + '/?mode=' + (process.argv[2] || 'default');
  child = spawn(browser,['--headless','--no-first-run','--disable-background-networking',
    '--disable-default-apps','--disable-extensions','--enable-precise-memory-info','--user-data-dir='+profile,url],
    {windowsHide:true,stdio:'ignore'});
  child.once('error', e => { console.error(e); finish(1); });
  child.once('exit', code => { if (!child.killed) { console.error('Browser exited',code); finish(1); } });
  timer = setTimeout(()=>{console.error('No result from test page'); finish(1);},150000);
});
