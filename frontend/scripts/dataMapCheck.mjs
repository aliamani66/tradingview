// Checks docs/data-map/ against the source code.
//
// Every topic file in docs/data-map/ names a `Detect` pattern and a table of the files
// that touch that number or data. This script scans the code for the pattern and reports
// every difference, so the map cannot silently go stale.
//
//   node scripts/dataMapCheck.mjs            check, exit 1 on any problem
//   node scripts/dataMapCheck.mjs --hits ID  list every file and line matching topic ID
//
// The same check runs in the test suite: src/flagpro/__tests__/dataMap.test.js

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAP_DIR = 'docs/data-map';
const INDEX_FILE = 'README.md';

export const ROLES = ['compute', 'define', 'carry', 'use', 'show', 'unrelated'];

const SCAN_ROOTS = [
  { dir: 'frontend/src', exts: ['.ts', '.tsx'] },
  { dir: 'backend', exts: ['.py'] },
];
const SKIP_DIRS = new Set(['__tests__', 'tests', 'node_modules', '__pycache__', 'data']);

function isSkippedFile(name) {
  return /\.test\.|\.d\.ts$|^__probe__/.test(name);
}

function walk(absDir, exts, out) {
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      walk(path.join(absDir, entry.name), exts, out);
    } else if (exts.includes(path.extname(entry.name)) && !isSkippedFile(entry.name)) {
      out.push(path.join(absDir, entry.name));
    }
  }
}

/** Comments are blanked (line count kept) so a word in a comment is not a usage. */
function stripComments(text, ext) {
  if (ext === '.py') return text.replace(/(^|\s)#.*$/gm, '$1');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ''))
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

export function loadSources(repoRoot = REPO_ROOT) {
  const sources = new Map();
  for (const root of SCAN_ROOTS) {
    const absRoot = path.join(repoRoot, root.dir);
    if (!fs.existsSync(absRoot)) continue;
    const found = [];
    walk(absRoot, root.exts, found);
    for (const abs of found) {
      const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
      const raw = fs.readFileSync(abs, 'utf8');
      sources.set(rel, { raw, code: stripComments(raw, path.extname(abs)) });
    }
  }
  return sources;
}

function backticked(cell) {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

export function parseTopic(id, text) {
  const problems = [];
  const detectLine = text.match(/^- Detect:\s*`([^`]+)`\s*$/m);
  let detect = null;
  if (!detectLine) {
    problems.push(`${id}: no "- Detect: \`pattern\`" line`);
  } else {
    try {
      detect = new RegExp(detectLine[1], 'gi');
    } catch (err) {
      problems.push(`${id}: Detect pattern is not a valid regex (${err.message})`);
    }
  }
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length !== 4) {
      problems.push(`${id}: row needs 4 cells (File | Role | Where | Note): ${line}`);
      continue;
    }
    rows.push({
      file: backticked(cells[0])[0],
      roles: cells[1].split(',').map((r) => r.trim()).filter(Boolean),
      symbols: backticked(cells[2]),
      note: cells[3],
    });
  }
  return { id, detect, rows, problems };
}

function hitsIn(code, detect) {
  const tokens = new Set();
  let firstLine = 0;
  detect.lastIndex = 0;
  for (const m of code.matchAll(detect)) {
    // widen the match to the whole identifier so the report names real code
    const start = code.slice(0, m.index).search(/[A-Za-z0-9_]*$/);
    const tail = code.slice(m.index + m[0].length).match(/^[A-Za-z0-9_]*/)[0];
    tokens.add(code.slice(start, m.index + m[0].length) + tail);
    if (!firstLine) firstLine = code.slice(0, m.index).split('\n').length;
  }
  return { tokens: [...tokens], firstLine };
}

export function checkTopic(topic, sources) {
  const problems = [...topic.problems];
  if (!topic.detect) return problems;
  const where = `${MAP_DIR}/${topic.id}.md`;

  const matching = new Map();
  for (const [rel, src] of sources) {
    const hit = hitsIn(src.code, topic.detect);
    if (hit.tokens.length > 0) matching.set(rel, hit);
  }

  const listed = new Set();
  for (const row of topic.rows) {
    if (listed.has(row.file)) problems.push(`${where}: ${row.file} is listed twice`);
    listed.add(row.file);

    const badRoles = row.roles.filter((r) => !ROLES.includes(r));
    if (row.roles.length === 0 || badRoles.length > 0) {
      problems.push(`${where}: ${row.file} has role "${row.roles.join(', ')}"; allowed: ${ROLES.join(', ')}`);
    }
    if (!row.note || /^(todo|—|-)?$/i.test(row.note)) {
      problems.push(`${where}: ${row.file} has no Note`);
    }

    const src = sources.get(row.file);
    if (!src) {
      problems.push(`${where}: ${row.file} is listed but the file does not exist (renamed or deleted?) - remove or fix the row`);
      continue;
    }
    if (!matching.has(row.file)) {
      problems.push(`${where}: ${row.file} is listed but no longer contains the topic - remove the row`);
      continue;
    }
    if (!row.roles.includes('unrelated') && row.symbols.length === 0) {
      problems.push(`${where}: ${row.file} needs at least one \`symbol\` in the Where cell`);
    }
    for (const symbol of row.symbols) {
      if (!src.raw.includes(symbol)) {
        problems.push(`${where}: ${row.file} no longer contains \`${symbol}\` (Where cell) - update the row`);
      }
    }
  }

  for (const [rel, hit] of matching) {
    if (listed.has(rel)) continue;
    problems.push(
      `${where}: ${rel} uses this topic (${hit.tokens.slice(0, 4).join(', ')}; line ${hit.firstLine}) but is not in the map. ` +
        `Add a row:  | \`${rel}\` | <role> | \`<function>\` | <what it does with it> |`,
    );
  }
  return problems;
}

export function checkDataMap(repoRoot = REPO_ROOT) {
  const mapDir = path.join(repoRoot, MAP_DIR);
  if (!fs.existsSync(mapDir)) return [`${MAP_DIR}/ does not exist`];
  const sources = loadSources(repoRoot);
  const problems = [];

  const topicIds = fs
    .readdirSync(mapDir)
    .filter((name) => name.endsWith('.md') && name !== INDEX_FILE)
    .map((name) => name.slice(0, -3))
    .sort();
  if (topicIds.length === 0) problems.push(`${MAP_DIR}/ has no topic files`);

  for (const id of topicIds) {
    const text = fs.readFileSync(path.join(mapDir, `${id}.md`), 'utf8');
    problems.push(...checkTopic(parseTopic(id, text), sources));
  }

  const indexPath = path.join(mapDir, INDEX_FILE);
  const indexText = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
  const indexed = new Set([...indexText.matchAll(/\]\(([a-z0-9-]+)\.md\)/g)].map((m) => m[1]));
  for (const id of topicIds) {
    if (!indexed.has(id)) problems.push(`${MAP_DIR}/${INDEX_FILE}: topic ${id}.md is missing from the index table`);
  }
  for (const id of indexed) {
    if (!topicIds.includes(id)) problems.push(`${MAP_DIR}/${INDEX_FILE}: links to ${id}.md which does not exist`);
  }
  return problems;
}

function printHits(id) {
  const text = fs.readFileSync(path.join(REPO_ROOT, MAP_DIR, `${id}.md`), 'utf8');
  const topic = parseTopic(id, text);
  if (!topic.detect) {
    console.log(topic.problems.join('\n'));
    return;
  }
  for (const [rel, src] of loadSources()) {
    const lines = src.code.split('\n');
    const found = [];
    lines.forEach((line, i) => {
      topic.detect.lastIndex = 0;
      if (topic.detect.test(line)) found.push(`  ${i + 1}: ${line.trim().slice(0, 160)}`);
    });
    if (found.length > 0) console.log(`${rel}\n${found.join('\n')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hitsFlag = process.argv.indexOf('--hits');
  if (hitsFlag !== -1) {
    printHits(process.argv[hitsFlag + 1]);
  } else {
    const problems = checkDataMap();
    if (problems.length === 0) {
      console.log('data map is in sync with the code');
    } else {
      console.log(`${problems.length} data-map problem(s):\n\n${problems.join('\n')}`);
      process.exit(1);
    }
  }
}
