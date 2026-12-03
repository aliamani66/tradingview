// Plain JS on purpose: the checker reads the repo with node:fs and the project has no
// @types/node, so a .ts test would break `tsc --noEmit`.
import { describe, expect, it } from 'vitest';
import { checkDataMap, checkTopic, parseTopic } from '../../../scripts/dataMapCheck.mjs';

const topicText = (rows) =>
  ['# sample', '', '- Detect: `win_?rate`', '', '| File | Role | Where | Note |', '|---|---|---|---|', ...rows].join('\n');

const sources = new Map([
  ['a.ts', { raw: 'function calc() { return winRate; }', code: 'function calc() { return winRate; }' }],
  ['b.py', { raw: 'win_rate = 1  # ok', code: 'win_rate = 1  ' }],
  ['c.ts', { raw: '// winRate only in a comment', code: '' }],
]);

describe('data map checker', () => {
  it('accepts a map that lists every file using the topic', () => {
    const topic = parseTopic('sample', topicText(['| `a.ts` | compute | `calc` | x |', '| `b.py` | define | `win_rate` | y |']));
    expect(checkTopic(topic, sources)).toEqual([]);
  });

  it('reports a file that uses the topic but is not in the map', () => {
    const topic = parseTopic('sample', topicText(['| `a.ts` | compute | `calc` | x |']));
    const problems = checkTopic(topic, sources);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('b.py uses this topic');
  });

  it('reports rows that are stale: file gone, topic gone, symbol gone, bad role', () => {
    const topic = parseTopic(
      'sample',
      topicText([
        '| `a.ts` | compute | `removedFn` | x |',
        '| `b.py` | owner | `win_rate` | y |',
        '| `c.ts` | show | `X` | only a comment mentions it |',
        '| `gone.ts` | show | `X` | z |',
      ]),
    );
    const problems = checkTopic(topic, sources).join('\n');
    expect(problems).toContain('a.ts no longer contains `removedFn`');
    expect(problems).toContain('b.py has role "owner"');
    expect(problems).toContain('c.ts is listed but no longer contains the topic');
    expect(problems).toContain('gone.ts is listed but the file does not exist');
  });
});

describe('docs/data-map', () => {
  it('matches the code (run `node scripts/dataMapCheck.mjs` in frontend/ for the same list)', () => {
    const problems = checkDataMap();
    if (problems.length > 0) {
      throw new Error(`${problems.length} data-map problem(s):\n\n${problems.join('\n')}`);
    }
  });
});
