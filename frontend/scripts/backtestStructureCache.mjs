// Node workers cache only the result of walkSegmentWithStats, before any carry,
// trade filtering or exit simulation. A failed cache operation is always optional.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { serialize, deserialize } from 'node:v8';
import { gzipSync, gunzipSync } from 'node:zlib';

const MAX_DECODE_BYTES = 192 * 1024 * 1024;
const DEFAULT_BUDGET = 2 * 1024 ** 3;
const checksum = (key, bytes) => createHash('sha256').update(key).update(bytes).digest('hex');

const isBusy = error => /database is locked|database is busy/i.test(String(error?.message ?? error));
const waitForLock = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function retrySqlite(action, attempts = 8) {
  for (let attempt = 0; ; attempt++) {
    try { return action(); }
    catch (error) {
      if (!isBusy(error) || attempt >= attempts - 1) throw error;
      waitForLock(Math.min(25 * 2 ** attempt, 500));
    }
  }
}

export function structureKey(request, workerBuild) {
  const {m1, spec, segFromMs, segToMs, seedLastClosed, seedHtf} = request;
  // Only ignore fields known not to reach labels_only or TimelineRecorder.
  // Keep unknown settings by default, including all visibility and structural flags.
  // The trade end and exit runoff are outside the walk. The exact segment
  // boundary and all bars actually sent to this worker are part of the key.
  const {id, spreadPips, settings, toMs, runoffMs, ...rest} = spec;
  const {limitExpirationBars, slFixedPips, ...structure} = settings;
  const header = serialize(['walk-v1',process.versions.v8,workerBuild,rest,structure,
    segFromMs,segToMs,seedLastClosed,seedHtf]);
  return createHash('sha256').update(header).update(m1).digest('hex');
}

export function openStructureCache(db, build, budget = DEFAULT_BUDGET) {
  if (!build || !Number.isSafeInteger(budget) || budget <= 0) throw Error('Invalid walk cache options');
  retrySqlite(() => db.exec(`PRAGMA busy_timeout=10000;
    PRAGMA journal_mode=WAL;`));
  retrySqlite(() => db.exec(`CREATE TABLE IF NOT EXISTS segments (
      id TEXT PRIMARY KEY, payload BLOB NOT NULL, digest TEXT NOT NULL, touched INTEGER NOT NULL
    );`));
  retrySqlite(() => db.exec('CREATE INDEX IF NOT EXISTS segment_age ON segments(touched);'));
  const select = db.prepare('SELECT payload,digest FROM segments WHERE id=?');
  const touch = db.prepare('UPDATE segments SET touched=? WHERE id=?');
  const save = db.prepare('INSERT OR REPLACE INTO segments(id,payload,digest,touched) VALUES(?,?,?,?)');
  const size = db.prepare('SELECT coalesce(sum(length(payload)),0) AS bytes FROM segments');
  const evict = db.prepare('DELETE FROM segments WHERE rowid=(SELECT rowid FROM segments ORDER BY touched,rowid LIMIT 1) RETURNING length(payload) AS bytes');
  return {
    key: request => structureKey(request,build),
    get(key) {
      const row = retrySqlite(() => select.get(key));
      if (!row || row.digest !== checksum(key,row.payload)) return null;
      let value;
      try {
        value = deserialize(gunzipSync(row.payload,{maxOutputLength:MAX_DECODE_BYTES}));
      } catch {
        return null;
      }
      if (!Array.isArray(value?.timelines) || !Number.isSafeInteger(value.stepsRun) || value.stepsRun<0 ||
        (value.stepsRun>0 ? !Number.isFinite(value.firstObservedMs) :
          value.firstObservedMs !== undefined || value.timelines.length !== 0)) return null;
      retrySqlite(() => touch.run(Date.now(),key));
      return value;
    },
    set(key,{timelines,stepsRun,firstObservedMs}) {
      const bytes = serialize({timelines,stepsRun,firstObservedMs});
      if (bytes.length > MAX_DECODE_BYTES) return 0;
      const payload = gzipSync(bytes,{level:1});
      if (payload.length > budget) return 0;
      const hash = checksum(key,payload);
      retrySqlite(() => db.exec('BEGIN IMMEDIATE'));
      try {
        retrySqlite(() => save.run(key,payload,hash,Date.now()));
        let total = retrySqlite(() => size.get()).bytes;
        while (total > budget) total -= retrySqlite(() => evict.get()).bytes;
        retrySqlite(() => db.exec('COMMIT'));
        return payload.length;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* the transaction may already be gone */ }
        throw error;
      }
    },
  };
}

export function connectStructureCache({path,build,budget}) {
  const db = new DatabaseSync(path);
  try {
    return openStructureCache(db,build,budget);
  } catch (error) {
    db.close();
    throw error;
  }
}
