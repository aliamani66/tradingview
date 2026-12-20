import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const ENTRY_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'dashboard','patternLab','headlessPatternLab.ts');
const WORKER_TS = path.join(FRONTEND_ROOT, 'src', 'flagpro', 'dashboard','patternLab','patternLab.worker.ts');
process.env.PROCHARTS_API_BASE ||= 'http://127.0.0.1:8000';
const workDir = mkdtempSync(path.join(os.tmpdir(),'patternlab-'));
const OUT_FILE = path.join(workDir, 'procharts-patternlab-runner.mjs');
const WORKER_OUT_FILE = path.join(workDir, 'procharts-patternlab-worker.mjs');

function installNodeWebWorkerShim() {
  Object.defineProperty(globalThis,'navigator',{value:{hardwareConcurrency:os.cpus().length},configurable:true});
  globalThis.Worker = class NodeWebWorker {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this._w = new NodeWorker(WORKER_OUT_FILE);
      this._w.on('message', (data) => {
        this.onmessage?.({ data });
      });
      this._w.on('error', (err) => {
        this.onerror?.({ message: err?.message || String(err) });
      });
    }
    postMessage(msg, transfer) {
      if (Array.isArray(transfer) && transfer.length > 0) {
        this._w.postMessage(msg, transfer);
      } else {
        this._w.postMessage(msg);
      }
    }
    terminate() {
      void this._w.terminate();
    }
  };
}

async function main() {
  const workerEntry = `
    import { parentPort as __pp } from 'node:worker_threads';
    const __pending = [];
    globalThis.self = globalThis;
    globalThis.postMessage = (msg) => __pp?.postMessage(msg);
    __pp?.on('message', (data) => {
      if (typeof globalThis.onmessage === 'function') {
        globalThis.onmessage({ data });
      } else {
        __pending.push(data);
      }
    });
    await import(${JSON.stringify(WORKER_TS)});
    while (__pending.length > 0 && typeof globalThis.onmessage === 'function') {
      globalThis.onmessage({ data: __pending.shift() });
    }
  `;
  const runnerEntry = `
    import { runHeadlessPatternLabCli } from ${JSON.stringify(ENTRY_TS)};
    await runHeadlessPatternLabCli(process.argv.slice(2));
  `;

  await Promise.all([
    build({
      stdin: { contents: workerEntry, resolveDir: FRONTEND_ROOT, loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      outfile: WORKER_OUT_FILE,
      logLevel: 'silent',
    }),
    build({
      stdin: { contents: runnerEntry, resolveDir: FRONTEND_ROOT, loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      outfile: OUT_FILE,
      logLevel: 'silent',
      banner: {
        js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
      },
    }),
  ]);

  installNodeWebWorkerShim();
  await import(`${pathToFileURL(OUT_FILE).href}?t=${Date.now()}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}).finally(()=>rmSync(workDir,{recursive:true,force:true}));
