import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const CORE_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'server', 'runAnalyticsServerCore.ts');
const JOBS_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'server', 'runResearchJobsServer.ts');
const VAL_WORKER_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'dashboard', 'validation.worker.ts');
const PL_WORKER_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'dashboard', 'patternLab', 'patternLab.worker.ts');
const EXEC_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'server', 'backtestExecutionServer.ts');
const BT_WORKER_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'backtest', 'backtest.worker.ts');
const OUT_FILE = path.join(os.tmpdir(), 'procharts-analytics-sidecar-core.mjs');
const JOBS_OUT_FILE = path.join(os.tmpdir(), 'procharts-analytics-jobs.mjs');
const EXEC_OUT_FILE = path.join(os.tmpdir(), 'procharts-backtest-exec.mjs');
const VAL_WORKER_OUT_FILE = path.join(os.tmpdir(), 'procharts-validation-worker.mjs');
const PL_WORKER_OUT_FILE = path.join(os.tmpdir(), 'procharts-patternlab-worker.mjs');
const BT_WORKER_OUT_FILE = path.join(os.tmpdir(), 'procharts-backtest-worker.mjs');

const PORT = Number(process.env.FLAGPRO_ANALYTICS_PORT || '8011');
const DEFAULT_SQLITE_PATH = process.env.FLAGPRO_SQLITE_PATH || '';

const ignoreCssPlugin = {
  name: 'ignore-css',
  setup(b) {
    b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
  },
};

// JSON punctuation is ASCII. Carry string/escape state and the unfinished value's
// bytes across chunks so even a split UTF-8 code point is decoded exactly once.
export async function parseGzipJsonArray(gzBytes, blockSize = 64 * 1024) {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) throw RangeError('Invalid block size');
  const gunzip = createGunzip({ highWaterMark: blockSize, chunkSize: Math.max(64, blockSize) });
  const result = [];
  let state = 'start';
  let depth = 0, quoted = false, escaped = false;
  const fragments = [];
  const invalid = () => { throw new SyntaxError('Malformed trade array'); };
  gunzip.end(gzBytes);
  for await (const chunk of gunzip) {
    for (let offset = 0; offset < chunk.length; offset += blockSize) {
      const buf = chunk.subarray(offset, offset + blockSize);
      let start = 0;
      for (let i = 0; i < buf.length; i++) {
        const c = buf[i];
        if (state !== 'value') {
          if (c === 32 || c === 9 || c === 10 || c === 13) continue;
          if (state === 'start') {
            if (c !== 0x5b) invalid();
            state = 'first';
            continue;
          }
          if (state === 'done') invalid();
          if (c === 0x5d) {
            if (state !== 'first') invalid();
            state = 'done';
            continue;
          }
          start = i;
          state = 'value';
        }
        if (quoted) {
          if (escaped) escaped = false;
          else if (c === 0x5c) escaped = true;
          else if (c === 0x22) quoted = false;
        } else if (c === 0x22) quoted = true;
        else if (c === 0x7b || c === 0x5b) depth++;
        else if (!depth && (c === 0x2c || c === 0x5d)) {
          const tail = buf.subarray(start, i);
          const bytes = fragments.length ? Buffer.concat([...fragments, tail]) : tail;
          result.push(JSON.parse(bytes.toString('utf8')));
          fragments.length = 0;
          state = c === 0x5d ? 'done' : 'next';
        } else if (c === 0x7d || c === 0x5d) {
          if (!depth) invalid();
          depth--;
        }
      }
      if (state === 'value') fragments.push(buf.subarray(start));
    }
  }
  if (state !== 'done') invalid();
  return result;
}

export async function loadSnapshotFromSqlite(sqlitePath, runId, cache, stitchClientTrades, onMiss) {
  if (!sqlitePath || !existsSync(sqlitePath)) {
    return null;
  }
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    db.exec('BEGIN');
    const row = db
      .prepare(
        `SELECT id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
                trades_count, created_at_ms, meta_json,
                status, completed_until_ms, chunk_days, chunks_done, chunks_total, updated_at_ms
         FROM flagpro_backtest_runs WHERE id = ?`
      )
      .get(runId);
    if (!row) return null;

    const status = String(row.status || 'completed');
    const updatedAtMs = Number(row.updated_at_ms || row.created_at_ms || 0);
    const tradesCount = Number(row.trades_count || 0);
    const key = { sqlitePath, runId: String(row.id), updatedAtMs, tradesCount, status };

    return await cache.getOrLoadAsync(key, async () => {
      onMiss?.();
      const meta = row.meta_json ? JSON.parse(row.meta_json) : {};
      let trades = [];
      const pages = db.prepare(
        'SELECT page_gz FROM flagpro_backtest_pages WHERE run_id = ? ORDER BY page_idx ASC'
      );
      let paged = false;
      for (const page of pages.iterate(runId)) {
        paged = true;
        if (!page.page_gz) throw Error('Missing compressed page');
        for (const trade of await parseGzipJsonArray(page.page_gz)) trades.push(trade);
      }
      if (!paged) {
        const chunks = db.prepare(
          'SELECT trades_gz FROM flagpro_backtest_chunks WHERE run_id = ? ORDER BY chunk_idx ASC'
        );
        const lists = [];
        for (const chunk of chunks.iterate(runId)) {
          if (chunk.trades_gz) lists.push(await parseGzipJsonArray(chunk.trades_gz));
        }
        if (lists.length) {
          trades = stitchClientTrades(lists);
        } else {
          // Fetch a legacy blob only on a cache miss, never on a metadata lookup.
          const legacy = db.prepare('SELECT trades_gz FROM flagpro_backtest_runs WHERE id = ?').get(runId);
          if (legacy?.trades_gz?.byteLength) trades = await parseGzipJsonArray(legacy.trades_gz);
        }
      }

      return {
        id: String(row.id),
        symbol: String(row.symbol),
        fromMs: Number(row.from_ms || 0),
        toMs: Number(row.to_ms || 0),
        stepSec: Number(row.step_sec || 60),
        spreadPips: Number(row.spread_pips || 0),
        htfAlignment: String(row.htf_alignment || 'ny_close'),
        createdAtMs: Number(row.created_at_ms || 0),
        tradesCount: trades.length,
        status,
        completedUntilMs: Number(row.completed_until_ms || 0),
        chunkDays: Number(row.chunk_days || 0),
        chunksDone: Number(row.chunks_done || 0),
        chunksTotal: Number(row.chunks_total || 0),
        meta,
        trades,
      };
    });
  } finally {
    db.close();
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err?.message || String(err)}`));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
  });
  res.end(body);
}

function createNodeWorkerFactory(workerScriptPath) {
  return () => {
    const nw = new NodeWorker(workerScriptPath);
    const wrapper = {
      onmessage: null,
      onerror: null,
      postMessage(msg, transfer) {
        if (Array.isArray(transfer) && transfer.length > 0) {
          nw.postMessage(msg, transfer);
        } else {
          nw.postMessage(msg);
        }
      },
      terminate() {
        void nw.terminate();
      },
    };
    nw.on('message', (data) => {
      wrapper.onmessage?.({ data });
    });
    nw.on('error', (err) => {
      wrapper.onerror?.({ message: err?.message || String(err) });
    });
    return wrapper;
  };
}

async function bundleAndLoadCore() {
  const valWorkerEntry = `
    import { parentPort as __pp } from 'node:worker_threads';
    import { handleValidationWorkerMessage } from ${JSON.stringify(VAL_WORKER_TS)};
    __pp?.on('message', (data) => {
      handleValidationWorkerMessage(data, (out) => __pp.postMessage(out));
    });
  `;
  const plWorkerEntry = `
    import { parentPort as __pp } from 'node:worker_threads';
    const __pending = [];
    globalThis.self = globalThis;
    globalThis.postMessage = (msg) => __pp?.postMessage(msg);
    __pp?.on('message', (data) => {
      if (typeof globalThis.onmessage === 'function') globalThis.onmessage({ data });
      else __pending.push(data);
    });
    await import(${JSON.stringify(PL_WORKER_TS)});
    while (__pending.length > 0 && typeof globalThis.onmessage === 'function') {
      globalThis.onmessage({ data: __pending.shift() });
    }
  `;
  const btWorkerEntry = `
    import { parentPort as __pp, workerData } from 'node:worker_threads';
    import { connectStructureCache } from './scripts/backtestStructureCache.mjs';
    if (workerData?.structureCache) {
      try {
        globalThis.__walkCache = connectStructureCache(workerData.structureCache);
      } catch {
        // A locked, full or read-only cache must never prevent an uncached walk.
      }
    }
    const __pending = [];
    globalThis.self = globalThis;
    globalThis.postMessage = (msg) => __pp?.postMessage(msg);
    __pp?.on('message', (data) => {
      if (typeof globalThis.onmessage === 'function') globalThis.onmessage({ data });
      else __pending.push(data);
    });
    await import(${JSON.stringify(BT_WORKER_TS)});
    while (__pending.length > 0 && typeof globalThis.onmessage === 'function') {
      globalThis.onmessage({ data: __pending.shift() });
    }
  `;
  const commonBuild = {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: ['node:sqlite'],
    plugins: [ignoreCssPlugin],
    logLevel: 'silent',
    banner: {
      js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
    },
  };
  await Promise.all([
    build({ ...commonBuild, entryPoints: [CORE_TS], outfile: OUT_FILE }),
    build({ ...commonBuild, entryPoints: [JOBS_TS], outfile: JOBS_OUT_FILE }),
    build({ ...commonBuild, entryPoints: [EXEC_TS], outfile: EXEC_OUT_FILE }),
    build({
      ...commonBuild,
      stdin: { contents: valWorkerEntry, resolveDir: FRONTEND_ROOT, loader: 'ts' },
      outfile: VAL_WORKER_OUT_FILE,
    }),
    build({
      ...commonBuild,
      stdin: { contents: plWorkerEntry, resolveDir: FRONTEND_ROOT, loader: 'ts' },
      outfile: PL_WORKER_OUT_FILE,
    }),
    build({
      ...commonBuild,
      stdin: { contents: btWorkerEntry, resolveDir: FRONTEND_ROOT, loader: 'ts' },
      outfile: BT_WORKER_OUT_FILE,
    }),
  ]);
  const stamp = Date.now();
  const [core, jobs, btExec] = await Promise.all([
    import(`${pathToFileURL(OUT_FILE).href}?t=${stamp}`),
    import(`${pathToFileURL(JOBS_OUT_FILE).href}?t=${stamp}`),
    import(`${pathToFileURL(EXEC_OUT_FILE).href}?t=${stamp}`),
  ]);
  return { core, jobs, btExec };
}

function readRunSummaryFromSqlite(sqlitePath, runId) {
  if (!sqlitePath || !existsSync(sqlitePath)) return null;
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const row = db
      .prepare(
        `SELECT id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
                trades_count, created_at_ms, meta_json,
                status, completed_until_ms, chunk_days, chunks_done, chunks_total
         FROM flagpro_backtest_runs WHERE id = ?`
      )
      .get(runId);
    if (!row) return null;
    return {
      id: String(row.id),
      symbol: String(row.symbol),
      fromMs: Number(row.from_ms || 0),
      toMs: Number(row.to_ms || 0),
      stepSec: Number(row.step_sec || 60),
      spreadPips: Number(row.spread_pips || 0),
      htfAlignment: String(row.htf_alignment || 'ny_close'),
      createdAtMs: Number(row.created_at_ms || 0),
      tradesCount: Number(row.trades_count || 0),
      status: String(row.status || 'completed'),
      completedUntilMs: Number(row.completed_until_ms || 0),
      chunkDays: Number(row.chunk_days || 0),
      chunksDone: Number(row.chunks_done || 0),
      chunksTotal: Number(row.chunks_total || 0),
      meta: row.meta_json ? JSON.parse(row.meta_json) : {},
      trades: [],
    };
  } finally {
    db.close();
  }
}

async function main() {
  if (!globalThis.navigator?.hardwareConcurrency) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { hardwareConcurrency: os.cpus().length },
      configurable: true,
    });
  }
  globalThis.__prochartsCpuCount = os.cpus().length;
  const { core, jobs, btExec } = await bundleAndLoadCore();
  // Experimental until the full parity suite passes. Never use the analytics
  // database for scratch data or allow a request to choose a cache path.
  const structureCache = process.env.FLAGPRO_STRUCTURE_CACHE === '1' && DEFAULT_SQLITE_PATH
    ? {
        path: DEFAULT_SQLITE_PATH + '.walk.sqlite',
        build: createHash('sha256').update(readFileSync(BT_WORKER_OUT_FILE)).digest('hex'),
      }
    : undefined;
  globalThis.Worker = class NodeWebWorker {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this._w = new NodeWorker(BT_WORKER_OUT_FILE, {workerData:{structureCache}});
      this._w.on('message', (data) => this.onmessage?.({ data }));
      this._w.on('error', (err) => this.onerror?.({ message: err?.message || String(err) }));
    }
    postMessage(msg, transfer) {
      if (Array.isArray(transfer) && transfer.length > 0) this._w.postMessage(msg, transfer);
      else this._w.postMessage(msg);
    }
    terminate() {
      void this._w.terminate();
    }
  };
  const cache = new core.RunSnapshotCache(2);
  const jobManager = new jobs.ResearchJobManager();
  const execManager = new btExec.BacktestExecutionManager();
  const valWorkerFactory = createNodeWorkerFactory(VAL_WORKER_OUT_FILE);
  const plWorkerFactory = createNodeWorkerFactory(PL_WORKER_OUT_FILE);

  // Serialize cold reads so two large runs cannot inflate at the same time.
  let readTail = Promise.resolve();
  function loadSnapshotForRequest(sqlitePath, runId) {
    const read = readTail.then(() => loadSnapshotFromSqlite(sqlitePath, runId, cache,
      core.stitchClientTrades, () => jobManager.clearMonthlyCache()));
    readTail = read.then(() => undefined, () => undefined);
    return read;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
      const sqlitePath = String(req.headers['x-sqlite-path'] || DEFAULT_SQLITE_PATH);

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true, cachedRuns: cache.size });
      }

      if (req.method === 'POST' && url.pathname === '/cache/invalidate') {
        const body = await readJsonBody(req);
        const removed = cache.invalidate(body.runId || undefined, body.sqlitePath || sqlitePath || undefined);
        jobManager.clearMonthlyCache();
        return sendJson(res, 200, { invalidated: removed, cachedRuns: cache.size });
      }

      if (req.method === 'POST' && url.pathname === '/backtest-exec/start') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, execManager.start(body));
      }

      if (req.method === 'GET' && url.pathname === '/backtest-exec/status') {
        return sendJson(res, 200, execManager.getStatus());
      }

      if (req.method === 'POST' && url.pathname === '/backtest-exec/pause') {
        return sendJson(res, 200, execManager.pause());
      }

      if (req.method === 'POST' && url.pathname === '/backtest-exec/cancel') {
        return sendJson(res, 200, execManager.cancel());
      }

      if (req.method === 'POST' && url.pathname === '/backtest-exec/calibrate') {
        const body = await readJsonBody(req);
        const result = await execManager.calibrate(body || {});
        return sendJson(res, 200, result);
      }

      const overviewMatch = url.pathname.match(/^\/runs\/([^/]+)\/overview$/);
      if (req.method === 'POST' && overviewMatch) {
        const runId = decodeURIComponent(overviewMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunOverview(snapshot, body);
        return sendJson(res, 200, result);
      }

      const tabMatch = url.pathname.match(/^\/runs\/([^/]+)\/tab$/);
      if (req.method === 'POST' && tabMatch) {
        const runId = decodeURIComponent(tabMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunTab(snapshot, body);
        return sendJson(res, 200, result);
      }

      const journalMatch = url.pathname.match(/^\/runs\/([^/]+)\/journal$/);
      if (req.method === 'POST' && journalMatch) {
        const runId = decodeURIComponent(journalMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunJournal(snapshot, body);
        return sendJson(res, 200, result);
      }

      const csvMatch = url.pathname.match(/^\/runs\/([^/]+)\/csv$/);
      if (req.method === 'POST' && csvMatch) {
        const runId = decodeURIComponent(csvMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const csvText = core.computeRunCsv(snapshot, body.commonParams || body);
        const buf = Buffer.from(csvText, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': buf.byteLength,
        });
        return res.end(buf);
      }

      const inspectMatch = url.pathname.match(/^\/runs\/([^/]+)\/inspect-trades$/);
      if (req.method === 'POST' && inspectMatch) {
        const runId = decodeURIComponent(inspectMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunInspectTrades(snapshot, body);
        return sendJson(res, 200, result);
      }

      const analyzerMatch = url.pathname.match(/^\/runs\/([^/]+)\/analyzer$/);
      if (req.method === 'POST' && analyzerMatch) {
        const runId = decodeURIComponent(analyzerMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunAnalyzer(snapshot, body);
        return sendJson(res, 200, result);
      }

      const analyzerOptMatch = url.pathname.match(/^\/runs\/([^/]+)\/analyzer\/optimize$/);
      if (req.method === 'POST' && analyzerOptMatch) {
        const runId = decodeURIComponent(analyzerOptMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunAnalyzerOptimize(snapshot, body);
        return sendJson(res, 200, result);
      }

      const analyzerUnifyMatch = url.pathname.match(/^\/runs\/([^/]+)\/analyzer\/unify$/);
      if (req.method === 'POST' && analyzerUnifyMatch) {
        const runId = decodeURIComponent(analyzerUnifyMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const result = core.computeRunAnalyzerUnify(snapshot, body);
        return sendJson(res, 200, { result });
      }

      const jobStartMatch = url.pathname.match(/^\/runs\/([^/]+)\/jobs\/start$/);
      if (req.method === 'POST' && jobStartMatch) {
        const runId = decodeURIComponent(jobStartMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const started = jobManager.startJob(runId, snapshot, body, valWorkerFactory, plWorkerFactory);
        return sendJson(res, 200, started);
      }

      const plSourceMatch = url.pathname.match(/^\/runs\/([^/]+)\/pattern-lab-source$/);
      if (req.method === 'GET' && plSourceMatch) {
        const runId = decodeURIComponent(plSourceMatch[1]);
        const summary = readRunSummaryFromSqlite(sqlitePath, runId);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!summary || !snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        return sendJson(res, 200, jobs.computePatternLabSource(summary, snapshot));
      }

      const plVaultMatch = url.pathname.match(/^\/runs\/([^/]+)\/pattern-lab-vault$/);
      if (req.method === 'POST' && plVaultMatch) {
        const runId = decodeURIComponent(plVaultMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        return sendJson(res, 200, jobs.computePatternLabVault(snapshot, { ...body, runId }));
      }

      const jobGetMatch = url.pathname.match(/^\/jobs\/([^/]+)$/);
      if (req.method === 'GET' && jobGetMatch) {
        const jobId = decodeURIComponent(jobGetMatch[1]);
        const state = jobManager.getJob(jobId);
        if (!state) return sendJson(res, 404, { detail: 'Job not found' });
        return sendJson(res, 200, state);
      }

      const jobCancelMatch = url.pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && jobCancelMatch) {
        const jobId = decodeURIComponent(jobCancelMatch[1]);
        return sendJson(res, 200, jobManager.cancelJob(jobId));
      }

      const msVaultMatch = url.pathname.match(/^\/runs\/([^/]+)\/monthly-screener-vault$/);
      if (req.method === 'POST' && msVaultMatch) {
        const runId = decodeURIComponent(msVaultMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const report = jobs.computeMonthlyScreenerVault(snapshot, body);
        return sendJson(res, 200, report);
      }

      const nodeInspectMatch = url.pathname.match(/^\/runs\/([^/]+)\/node-inspect$/);
      if (req.method === 'POST' && nodeInspectMatch) {
        const runId = decodeURIComponent(nodeInspectMatch[1]);
        const body = await readJsonBody(req);
        const snapshot = await loadSnapshotForRequest(sqlitePath, runId);
        if (!snapshot) return sendJson(res, 404, { detail: 'Run not found' });
        const report = jobs.computeNodeInspect(snapshot, body);
        return sendJson(res, 200, report);
      }

      return sendJson(res, 404, { detail: 'Route not found' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isBadJson = msg.startsWith('Invalid JSON body:');
      return sendJson(res, isBadJson ? 400 : 500, { detail: msg });
    }
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[analytics-sidecar] listening on http://127.0.0.1:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) main().catch((err) => {
  console.error('[analytics-sidecar] fatal:', err);
  process.exit(1);
});
