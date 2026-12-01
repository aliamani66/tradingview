# FlagPro Phase 1 — Plan 1 of 3: Chart Engine (pivot timing, names, DP, mouth) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the live-chart FlagPro engine recognise independent pivots as soon as the zigzag registers them, give every node one short structured name, and add the DP role and the mouth node.

**Architecture:** All work is in the TypeScript engine under `frontend/src/flagpro/`. The pipeline stays stateless (recomputed from candles on every run), so "a pending pivot is removed when the wrong edge breaks" needs no bookkeeping: the next run simply does not produce it. DP and mouth both read one shared list of "edge-break events". Names come from one formatter fed by a structured identity; the legacy role strings stay untouched for the Kings/Toxic filters.

**Tech Stack:** React 18, TypeScript, Vite, Zustand, Vitest (`npm test` in `frontend/`).

**Spec:** `docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md` — sections 6.1, 6.2, 6.3, 6.4. Sections 6.5–6.7 are Plan 2 (backtest data + engine) and Plan 3 (dashboard + trade inspection), written after this plan is executed.

## Global Constraints

- No new runtime dependency.
- UI text Persian; code, comments and identifiers English, matching the surrounding code.
- Commit messages English, body explains WHY. **Run the commit steps only if the user authorised commits for this execution; otherwise leave changes staged and report.** Never push.
- Work on branch `feat/flagpro-phase1-engine` (repo is on `main`).
- Legacy strings `conciseRoleTag`, `fullChainRoleTag`, `SimulatedTradeSetup.roleTag` and `rsTags` keep their current values. DP and mouth never enter them.
- `getEffectiveBoxBullish` (`engine/boxExtension.ts:59-65`) is not changed.
- `resolveIndepPivotSourceNodes` is not changed.
- The definitions of flag, LS, RS, Swap and the entry/SL/TP rules are not changed.
- Anything that changes the final zigzag output of mode `flagpro_swing` on complete data, other than the last-bar rule of Task 2, must be reported to the user before it is done.
- The live pipeline runs on the main thread: everything added must be bounded (no per-candle loops over all boxes × all candles).
- The diagram scenario used by tests (spec 6.1): `A`,`B` = H4 high / low, `[1]`,`[2]` = M5 nodes, `(3)` = price breaks above `A`. Bearish is the mirror.

## Review Focus

1. A series shorter than `swingBars * 2 + 6` candles on any timeframe: pipeline returns boxes for the other timeframes and does not throw. (Task 2)
2. One candle breaks both the top and the bottom of a parent (outside bar): both edges get an event with the same `breakTimeMs`; nothing is dropped or duplicated. (Task 5)
3. Lower-timeframe candles do not reach back to the break time: that timeframe simply has no DP / no mouth for that event; no crash, no wrong node chosen from a later period. (Tasks 5, 6)
4. Settings saved before this change (no `showMouth`, no `visibleRoles.dp`, no `enableDP`): load with the defaults, without touching the user's other values. (Tasks 5, 6)
5. An anchor label made of several timeframes (`H4/H1` from `auto_htf` with two ticked timeframes): the name prints it as-is inside the parentheses and stays parseable as one token. (Task 4)

---

## File Structure

| File | Responsibility |
|---|---|
| `engine/zigzagEngine.ts` (modify) | last-bar-is-forming rule |
| `engine/pivotStability.ts` (create) | bar-by-bar counter of registered pivots that later move |
| `engine/boxDetector.ts`, `engine/independentPivots.ts` (modify) | pending node → early independent pivots |
| `engine/nodeIdentity.ts` (create) | structured identity, shared trade direction, name formatter |
| `engine/flagNamingEngine.ts`, `engine/chainEngine.ts`, `engine/tradeSimulator.ts` (modify) | use identity / direction / DP in role filter |
| `engine/edgeBreakEngine.ts` (create) | edge-break events + DP assignment |
| `engine/mouthEngine.ts` (create) | mouth assignment |
| `engine/pipeline.ts`, `engine/mtfDataManager.ts`, `engine/smartProximityEngine.ts` (modify) | wiring, timeframe loading, guaranteed visibility |
| `types.ts`, `store/useFlagProStore.ts` (modify) | new fields, defaults, merge |
| `ui/FlagProSidebarPanel.tsx`, `overlay/flagProCanvasLayer.ts`, `overlay/useFlagProChartMount.tsx` (modify) | ticks, colours, markers, passport rows |
| `__tests__/fixtures/originScenario.ts` (create) | the diagram scenario as 1m candles + key timestamps |
| `__tests__/pivotTiming.test.ts`, `nodeNaming.test.ts`, `dpRole.test.ts`, `mouthNode.test.ts` (create) | one test file per part |

All paths below are relative to `frontend/src/flagpro/` unless they start with `frontend/` or `docs/`.

---

### Task 1: Workspace and baseline

**Files:** none changed.

- [ ] **Step 1: Branch**

```bash
git -C C:/work/git-repo/tradingview checkout -b feat/flagpro-phase1-engine
```

- [ ] **Step 2: Install frontend dependencies**

Run in `frontend/`: `npm install`
Expected: exits 0, `node_modules/` exists.

- [ ] **Step 3: Record the baseline**

Run in `frontend/`: `npm test`
Expected: all existing tests pass (16 in `flagProEngine.test.ts` plus any others). Write the pass count in the task report. If any test fails before any change, stop and report.

- [ ] **Step 4: Type-check baseline**

Run in `frontend/`: `npx tsc --noEmit`
Expected: exit 0. Record the result.

---

### Task 2: Zigzag registers a point only on closed candles (spec 6.1 rule 1)

**Files:**
- Modify: `engine/zigzagEngine.ts` (`computeTradingViewZigZag` loop at line 198, `computeFlagProSwings` lines 245-246, `buildAlternatingPivots` lines 433-443)
- Modify: `engine/pipeline.ts` (every `buildAlternatingPivots` call)
- Test: `__tests__/pivotTiming.test.ts`

**Interfaces:**
- Produces: `buildAlternatingPivots(candles: Candle[], cfg: ZigZagEngineConfig, pointSize?: number, opts?: { lastBarClosed?: boolean }): ZigZagPivot[]`. Default `lastBarClosed = false`: the last candle of the series is treated as still forming and is not counted among the `swingBars` right-side candles.
- Produces: `runFlagProPipeline` param `lastBarClosed?: boolean` (default `false`), passed to every `buildAlternatingPivots` call.

- [ ] **Step 1: Write the failing tests** in `__tests__/pivotTiming.test.ts`

```ts
// helper: a V shape — 10 falling candles to a low at index 10, then rising candles
it('does not register a low while the 3rd candle after it is still open', () => {
  const candles = makeV(/* low at index 10 */).slice(0, 14); // indexes 11,12,13 after the low; 13 is forming
  const pivots = buildAlternatingPivots(candles, { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, includeDevelopingLeg: false }, 0.01);
  expect(pivots.some((p) => !p.isHigh && p.barIndex === 10)).toBe(false);
});
it('registers the low once the 3rd candle after it has closed', () => {
  const candles = makeV().slice(0, 15); // 11,12,13 closed; 14 forming
  const pivots = buildAlternatingPivots(candles, { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, includeDevelopingLeg: false }, 0.01);
  expect(pivots.some((p) => !p.isHigh && p.barIndex === 10 && p.confirmed)).toBe(true);
});
it('lastBarClosed: true keeps the old behaviour', () => {
  const candles = makeV().slice(0, 14);
  const pivots = buildAlternatingPivots(candles, { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, includeDevelopingLeg: false }, 0.01, { lastBarClosed: true });
  expect(pivots.some((p) => !p.isHigh && p.barIndex === 10)).toBe(true);
});
it('same rule in tv_standard mode', () => { /* same three assertions with mode: 'tv_standard', depth: 6 */ });
it('a series shorter than swingBars*2+6 returns [] and does not throw', () => {
  expect(buildAlternatingPivots(makeV().slice(0, 9), DEFAULT_FLAGPRO_SETTINGS.zigzag, 0.01)).toEqual([]);
});
```

`makeV` needs a preceding high so the sequence has two swings (the engine returns `[]` for fewer than 2).

- [ ] **Step 2: Run** `npm test -- src/flagpro/__tests__/pivotTiming.test.ts` — expected FAIL (first test finds the pivot; `opts` not accepted).

- [ ] **Step 3: Implement.** In both engines the fractal scan must stop one bar earlier when `lastBarClosed` is false (`flagpro_swing`: `endBar = n - sBars - 1 - (lastBarClosed ? 0 : 1)`; `tv_standard`: loop bound `n - (lastBarClosed ? 0 : 1)`). `lockAbsoluteExtremes` and `appendDevelopingLegIfEnabled` still receive the full series, so the developing leg (`confirmed: false`) is unchanged.

- [ ] **Step 4: Run the new file** — expected PASS.

- [ ] **Step 5: Run the whole suite** `npm test`.
Expected: PASS. If an existing test fails **only** because a pivot at the very tail of its synthetic series now needs one more candle, append one neutral candle to that test's series and note it in the report. Any other failure is a regression: stop and report.

- [ ] **Step 6: Commit** — `fix(flagpro): register zigzag points on closed candles only` (body: forming candle made points appear and vanish; a registered pivot must not repaint).

---

### Task 3: Count registered pivots that later move (spec 6.1 rule 3)

**Files:**
- Create: `engine/pivotStability.ts`
- Test: `__tests__/pivotTiming.test.ts` (append)

**Interfaces:**
- Produces:

```ts
export interface PivotMoveSample { firstSeenAtBar: number; from: { timestampMs: number; price: number; isHigh: boolean }; to: { timestampMs: number; price: number } | null; }
export interface PivotStabilityReport { registered: number; moved: number; removed: number; samples: PivotMoveSample[]; }
export function measureRegisteredPivotStability(candles: Candle[], cfg: ZigZagEngineConfig, pointSize: number, maxSamples?: number): PivotStabilityReport;
```

Method: for every prefix length `k` (from the minimum the engine accepts to `candles.length`), run `buildAlternatingPivots(candles.slice(0, k), { ...cfg, includeDevelopingLeg: false }, pointSize)`. A pivot is "registered" the first time it appears. On every later prefix, a registered pivot must still be present with the same `timestampMs` and `price`; if it is present at the same position in the alternating sequence with another time or price count it as `moved`, if it is gone count it as `removed`. Count each pivot once.

- [ ] **Step 1: Failing tests**

```ts
it('reports zero moves on a clean alternating series', () => {
  const r = measureRegisteredPivotStability(cleanZigzagSeries, cfg, 0.01);
  expect(r.registered).toBeGreaterThanOrEqual(4);
  expect(r.moved + r.removed).toBe(0);
});
it('detects a same-polarity replacement', () => {
  // low L1 registered, then within 2 candles a lower low L2 with no qualifying bounce between
  const r = measureRegisteredPivotStability(doubleLowSeries, cfg, 0.01);
  expect(r.moved + r.removed).toBeGreaterThanOrEqual(1);
  expect(r.samples[0].from.isHigh).toBe(false);
});
it('prints the count for the standard synthetic series', () => {
  const r = measureRegisteredPivotStability(makeSyntheticTrendWithFlags(/* legs of existing test 1 */), cfg, 0.01);
  console.info(`[pivot-stability] registered=${r.registered} moved=${r.moved} removed=${r.removed}`);
  expect(r.registered).toBeGreaterThan(0);
});
```

- [ ] **Step 2: Run** — FAIL (module missing).
- [ ] **Step 3: Implement** `measureRegisteredPivotStability`.
- [ ] **Step 4: Run** — PASS. Copy the printed `[pivot-stability]` line into the task report. **Do not change the zigzag to make the number zero**; that decision belongs to the user.
- [ ] **Step 5: Commit** — `test(flagpro): measure how often a registered zigzag pivot moves`.

---

### Task 4: Pending node → independent pivots from zigzag registration (spec 6.1 rule 2)

**Files:**
- Modify: `types.ts` (`IndependentPivotItem`)
- Modify: `engine/independentPivots.ts` (`upsertPivot`, `registerBoxEdgesAsIndependentPivots`)
- Modify: `engine/boxDetector.ts:301-313` and Step 5 `:460-473`
- Modify: the canvas code that draws independent-pivot markers (search `showIndepPivotMarkers` under `overlay/`)
- Create: `__tests__/fixtures/originScenario.ts`
- Test: `__tests__/pivotTiming.test.ts` (append)

**Interfaces:**
- Produces: `IndependentPivotItem.pending?: boolean` — true while the pivot comes only from a pending node.
- Produces: `upsertPivot({ ..., pending?: boolean })` and `registerBoxEdgesAsIndependentPivots({ ..., pending?: boolean })`. Merge rule: an existing item stays/becomes non-pending as soon as any non-pending registration hits it (`found.pending = Boolean(found.pending) && Boolean(pending)`).
- Produces (fixture):

```ts
export interface OriginScenario {
  candles1m: Candle[];        // one continuous 1m series
  tA: number; priceA: number; // H4 high
  tB: number; priceB: number; // H4 low
  tBRegistered: number;       // close time of the 3rd closed H4 candle after B
  box1: { t1: number; confirm: number }; // M5 node [1]: t1 after tB, confirm before tBRegistered
  box2: { t1: number; confirm: number }; // M5 node [2]
  tBreakA: number;            // first 1m candle with high > priceA
  tEnd: number;
}
export function buildOriginScenario(opts?: { failBelowB?: boolean; onlyOneNode?: boolean; bearish?: boolean }): OriginScenario;
export function runScenarioAt(s: OriginScenario, tMs: number, settingsPatch?: Partial<FlagProSettings>): FlagProComputedSnapshot;
```

`runScenarioAt` slices `candles1m` to candles with `timestamp < tMs`, builds 5m/15m/1h/4h with `resampleCandles` (see its use in existing test 3), and calls `runFlagProPipeline` with `chartTf: '5m'`, settings = defaults + `4h.useAsIndepPivot = true`, `5m.showBoxes = true`, `smartDisplayMode: false`, `historyDaysBack: 0`, plus `settingsPatch`. The fixture must assert its own shape at build time (throw if the H4 A→B leg is not a valid flag leg, if `[1]` is not confirmed before `tBRegistered`, or if `tBreakA` is not after `box2.confirm`). `failBelowB`: after `[1]` price falls below `priceB` before reaching `A`. `onlyOneNode`: no `[2]`. `bearish`: mirror all prices around the start price.

Scenario shape requirement: `[1]` must form and confirm in two variants the tests need — its `t1` is after `tB`, and its confirmation is before `tBRegistered` (so there is a moment where `[1]` exists but `B` is not yet registered).

- [ ] **Step 1: Failing tests**

```ts
const originOf = (snap, t1) => snap.boxes.find((b) => b.tf === '5m' && Math.abs(b.t1Ms - t1) <= 300_000);

it('before B is registered, [1] has no H4 role', () => {
  const s = buildOriginScenario();
  const b = originOf(runScenarioAt(s, s.tBRegistered - 60_000), s.box1.t1)!;
  expect(b.isOInner).toBe(false);
});
it('after B is registered and before (3), [1] is Origin(H4) and B is a pending pivot', () => {
  const s = buildOriginScenario();
  const snap = runScenarioAt(s, s.tBreakA - 60_000);
  const b = originOf(snap, s.box1.t1)!;
  expect(b.isOInner).toBe(true);
  expect(b.isOInnerBull).toBe(true);
  expect(b.originSourceTfTag).toBe('H4');
  const ipB = snap.independentPivots.find((p) => !p.isHigh && Math.abs(p.price - s.priceB) < 0.5)!;
  expect(ipB.pending).toBe(true);
});
it('after (3) the pivot is confirmed and [1] is still Origin', () => {
  const s = buildOriginScenario();
  const snap = runScenarioAt(s, s.tEnd);
  expect(originOf(snap, s.box1.t1)!.isOInner).toBe(true);
  expect(snap.independentPivots.find((p) => !p.isHigh && Math.abs(p.price - s.priceB) < 0.5)!.pending).toBeFalsy();
});
it('if price goes below B before (3), the pivot and the Origin are gone', () => {
  const s = buildOriginScenario({ failBelowB: true });
  const snap = runScenarioAt(s, s.tEnd);
  expect(snap.independentPivots.some((p) => Math.abs(p.price - s.priceB) < 0.5 && p.fromBoxEdgeLock)).toBe(false);
  expect(originOf(snap, s.box1.t1)?.isOInner ?? false).toBe(false);
});
it('the HTF lock applies from the pending moment', () => {
  // at tBreakA - 60s no 5m box may have B's 5m pivot as one of its two building pivots
  const s = buildOriginScenario();
  const snap = runScenarioAt(s, s.tBreakA - 60_000);
  expect(snap.boxes.some((b) => b.tf === '5m' && Math.abs(b.bottomPivotTimeMs - s.tB) <= 4 * 3600_000 && Math.abs(b.bottom - s.priceB) < 0.5)).toBe(false);
});
it('bearish mirror: after the H4 high is registered the first 5m node is Origin(H4) bearish', () => { /* buildOriginScenario({ bearish: true }) */ });
it('final state is unchanged: on complete data the confirmed IP list equals the pre-change list', () => {
  // run the synthetic series of existing tests 3 and 5 at full length; no pivot is pending;
  // locked IP count and each 5m/15m box's isOInner / isPreIP / isBOFlag / isSwap match the snapshot
  // values recorded in this test (record them from the baseline run of Task 1 before changing code).
});
```

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement.**
  - `boxDetector.ts`: in the Step 3 loop, when `findBreakoutConfirmation` returns neither `brokeUp` nor `brokeDown` and `(tfCfg.useAsIndepPivot || forceRegisterBoxEdgesAsIp)`, call `ipRegistry.registerBoxEdgesAsIndependentPivots({ tf, topPivotTimeMs, topPrice: boxTop, bottomPivotTimeMs, bottomPrice: boxBottom, pending: true })` and `continue` (no `FlagBoxItem` is created for a pending node). A leg broken on the wrong side keeps today's `continue` with no registration.
  - Because higher timeframes are processed first, `applyHtfLocksToLowerTimeframePivots` and `resolveAnchorIpsForTimeframe` (both filter on `fromBoxEdgeLock`) pick the pending pivots up with no change.
  - Marker: a pending pivot is drawn hollow (stroke only, same colour, same radius); its label gets the suffix `?`.

- [ ] **Step 4: Run** the new tests and the whole suite — PASS.
- [ ] **Step 5: Commit** — `feat(flagpro): recognise independent pivots when the node shape completes` (body: waiting for the breakout made Origin a hindsight label).

---

### Task 5: Structured identity, shared trade direction, one name formatter (spec 6.2)

**Files:**
- Create: `engine/nodeIdentity.ts`
- Modify: `types.ts` (`FlagBoxItem`, `SimulatedTradeSetup`, `BoxNodePassport`)
- Modify: `engine/flagNamingEngine.ts:360-485`, `engine/chainEngine.ts:281-316`, `engine/tradeSimulator.ts:286-308` and the trade record at `:534`, `buildFlagProTradesCsv`
- Modify: `engine/boxDetector.ts:380`, `engine/reactionEngine.ts:552,654`, `overlay/flagProCanvasLayer.ts:443`
- Test: `__tests__/nodeNaming.test.ts`

**Interfaces:**
- Consumes (from Task 6/7, optional fields already declared here): `FlagBoxItem.dpLinks?: EdgeBreakLink[]`, `FlagBoxItem.mouthLinks?: EdgeBreakLink[]`. Declare the type now:

```ts
export interface EdgeBreakLink {
  parentBoxId: string; parentTf: FlagProTimeframe; parentTfTag: string;
  edge: 'top' | 'bottom'; edgePrice: number; breakDir: 'up' | 'down'; breakTimeMs: number;
}
```

- Produces:

```ts
export type NodeRoleKind = 'LS' | 'Origin' | 'DP' | 'RS' | 'Swap' | 'Mouth';
export interface NodeIdentity {
  tf: FlagProTimeframe; tfTag: string;
  roles: NodeRoleKind[];            // fixed order: LS, Origin, DP, RS, Swap, Mouth
  lsRefTfTag: string; originRefTfTag: string; dpRefTfTag: string; mouthParentTfTag: string; // '' when none or same as tfTag
  swapSourceRole: '' | 'LS' | 'Origin' | 'RS' | 'Swap' | 'Flag';
  swapGeneration: number;           // 0 when unknown
  isBullish: boolean;               // traded direction
}
export function resolveTradeDirection(box: FlagBoxItem, settings: FlagProSettings): boolean;
export function buildNodeIdentity(box: FlagBoxItem, settings: FlagProSettings, swapGeneration?: number): NodeIdentity;
export function formatNodeName(id: NodeIdentity, opts?: { showRefTf?: boolean; separator?: '+' | ' > ' }): string;
```

- Produces fields: `FlagBoxItem.identity?: NodeIdentity`, `FlagBoxItem.nodeTypeKey?: string`, `SimulatedTradeSetup.nodeName?: string`, `SimulatedTradeSetup.nodeTypeKey?: string`, `SimulatedTradeSetup.identity?: NodeIdentity`.

Rules the signatures do not determine:
- `resolveTradeDirection` priority: Origin (`isOInnerBull`) → DP (`dpLinks[0].breakDir === 'up'`) → Swap (`isSwapBull`) → RS (`isRSBull`) → LS (`isLSBull`) → `box.isBullish`. A role counts only if its `enable*` setting is on (`enableOInner`, `enableDP`, `enableSwap`, `enableRS`, `enableLS`).
- Role tokens: `LS`, `Origin`, `DP`, `RS`, `Mouth` with `(<ref>)` appended when the ref tag is non-empty and `showRefTf` is not false; `Mouth` always prints its parent tag. Swap token: `S-LS` / `S-Origin` / `S-RS` / `S-Swap`, and plain `Swap` when the source is `Flag`; generation ≥ 2 appends `-G<n>` (`S-LS-G2`, `Swap-G2`).
- Name = `<tfTag> <tokens joined by separator> <BU|BE>`; with no role: `<tfTag> <BU|BE>`.
- `dpRefTfTag` / `mouthParentTfTag` = parent tag of the link with the highest parent timeframe.
- `nodeTypeKey` = `formatNodeName(id, { showRefTf: true })`, always, independent of `showOriginSourceTag`.
- `displayLabel` and `passport.shortChartTitle` = `formatNodeName(id, { showRefTf: settings.showOriginSourceTag, separator: settings.labelFormat === 'full_chain' ? ' > ' : '+' })`.
- `finalizeBoxLabelsAndStyles` sets `identity` (generation 0), `nodeTypeKey`, `displayLabel`, and takes `isBull` for colours from `resolveTradeDirection`. `chainEngine` rebuilds the identity with the real swap generation and rewrites the three fields. The legacy `conciseRoleTag` / `fullChainRoleTag` assignments stay exactly as they are.
- `tradeSimulator`: `isBuy = resolveTradeDirection(box, settings)`; the Origin anchor-price lookup that follows stays. Trade record gets `nodeName`, `nodeTypeKey`, `identity`. CSV gets one new last column `NodeName`.
- Plain boxes created in `boxDetector.ts:380` → `` `${tfTag} ${isBullish ? 'BU' : 'BE'}` ``; FTR boxes → `` `${tfTag} FTR BE` `` / `FTR BU`; canvas flip label → `` `S-Flip ${box.displayLabel}` ``.

- [ ] **Step 1: Failing tests** (`makeBox(partial)` builds a minimal `FlagBoxItem`)

```ts
const name = (b, o?) => formatNodeName(buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS, o?.gen), o);
it.each([
  [{ tfTag: 'M5', isBullish: true }, 'M5 BU'],
  [{ tfTag: 'M5', isOInner: true, isOInnerBull: false, originSourceTfTag: 'H4', rsTags: ['Origin'] }, 'M5 Origin(H4) BE'],
  [{ tfTag: 'M15', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', rsTags: ['LS'] }, 'M15 LS(H4) BU'],
  [{ tfTag: 'M5', isPreIP: true, isLSBull: true, lsSourceTfTag: 'H4', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['LS', 'Origin'] }, 'M5 LS(H4)+Origin(H4) BU'],
  [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', isBOFlag: true, isRSBull: true, rsTags: ['Origin', 'RS'] }, 'M5 Origin(H4)+RS BU'],
  [{ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] }, 'M1 S-LS BE'],
  [{ tfTag: 'M1', isSwap: true, isSwapBull: true, swapSourceRole: 'Flag', rsTags: ['S-Flag'] }, 'M1 Swap BU'],
  [{ tfTag: 'M5', isBullish: true, dpLinks: [link('H4', 'up')] }, 'M5 DP(H4) BU'],
  [{ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4', rsTags: ['Origin'], dpLinks: [link('H4', 'up')] }, 'M5 Origin(H4)+DP(H4) BU'],
  [{ tfTag: 'M1', isBullish: true, mouthLinks: [link('H4', 'up')] }, 'M1 Mouth(H4) BU'],
])('formats %j as %s', (partial, expected) => expect(name(makeBox(partial))).toBe(expected));

it('swap generation is written only from G2', () => {
  const b = makeBox({ tfTag: 'M1', isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] });
  expect(name(b, { gen: 1 })).toBe('M1 S-LS BE');
  expect(name(b, { gen: 2 })).toBe('M1 S-LS-G2 BE');
});
it('a multi-timeframe anchor label is printed as one token', () => {
  expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4/H1', rsTags: ['Origin'] }))).toBe('M5 Origin(H4/H1) BU');
});
it('same-timeframe origin has no parentheses', () => {
  expect(name(makeBox({ tfTag: 'M5', isOInner: true, isOInnerBull: true, originSourceTfTag: '', rsTags: ['Origin'] }))).toBe('M5 Origin BU');
});
it('direction priority is Origin > DP > Swap > RS > LS > own', () => {
  const b = makeBox({ isBullish: false, isPreIP: true, isLSBull: false, isBOFlag: true, isRSBull: true, rsTags: ['LS', 'RS'] });
  expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(true);            // RS beats LS
  b.isSwap = true; b.isSwapBull = false; b.swapSourceRole = 'LS';
  expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(false);           // Swap beats RS
  b.dpLinks = [link('H4', 'up')];
  expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(true);            // DP beats Swap
  b.isOInner = true; b.isOInnerBull = false;
  expect(resolveTradeDirection(b, DEFAULT_FLAGPRO_SETTINGS)).toBe(false);           // Origin beats DP
});
it('a disabled role does not decide the direction', () => {
  const b = makeBox({ isBullish: true, isSwap: true, isSwapBull: false, swapSourceRole: 'LS', rsTags: ['S-LS'] });
  expect(resolveTradeDirection(b, { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: false })).toBe(true);
});
it('pipeline: every box label equals its formatted identity and every trade direction equals the name direction', () => {
  const snap = /* pipeline run of existing test 5 */;
  for (const b of snap.boxes) {
    expect(b.displayLabel).not.toMatch(/\[|Flag/);
    expect(b.displayLabel.endsWith(b.identity!.isBullish ? ' BU' : ' BE')).toBe(true);
  }
  for (const t of snap.allEvaluatedTrades) expect(t.nodeName!.endsWith(t.isBuy ? ' BU' : ' BE')).toBe(true);
});
it('legacy role strings are unchanged', () => {
  // conciseRoleTag / fullChainRoleTag of every box in the test-5 and test-7 pipelines equal the values recorded from the baseline
});
it('showOriginSourceTag=false hides the reference in the label but not in nodeTypeKey', () => { /* label 'M5 Origin BU', key 'M5 Origin(H4) BU' */ });
```

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `nodeIdentity.ts`, then the call sites listed above.
- [ ] **Step 4: Run** the new file — PASS. Run the whole suite. Existing assertions on `displayLabel` / `shortChartTitle` text (tests 2, 5, 7 use the old `[...]` form) are updated to the new names; assertions on `conciseRoleTag`, `fullChainRoleTag`, `roleTag`, role booleans and trade outcomes must pass **unchanged**. A changed trade direction on a multi-role box is expected only where the old label priority (Swap first) disagreed with the simulator; list each such case in the report.
- [ ] **Step 5: Commit** — `feat(flagpro): one structured node name shared by chart, passport and trades`.

---

### Task 6: Edge-break events and the DP role (spec 6.3)

**Files:**
- Create: `engine/edgeBreakEngine.ts`
- Modify: `types.ts` (`BoxRoleVisibility`, `ALL_ROLES_VISIBLE`, `ONLY_ORIGIN_VISIBLE`, `FlagProSettings`, defaults, `BoxNodePassport`)
- Modify: `engine/flagNamingEngine.ts` (`doesBoxPassRoleFilter`, colours in `finalizeBoxLabelsAndStyles`; export the anchor-timeframe resolver)
- Modify: `engine/pipeline.ts` (after step 2, before the background `finalizeBoxLabelsAndStyles`)
- Modify: `engine/chainEngine.ts` (passport), `ui/FlagProSidebarPanel.tsx` (role tick, toggle, colours), `overlay/useFlagProChartMount.tsx` (passport row)
- Test: `__tests__/dpRole.test.ts`

**Interfaces:**
- Consumes: `EdgeBreakLink`, `resolveTradeDirection`, `buildNodeIdentity` (Task 5); `buildOriginScenario`, `runScenarioAt` (Task 4).
- Produces:

```ts
export interface EdgeBreakEvent extends EdgeBreakLink { legStartTimeMs: number; legStartPrice: number; }
export function computeEdgeBreakEvents(params: {
  boxes: FlagBoxItem[];            // all computed boxes, active + background
  chartCandles: Candle[]; chartTf: string; mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
}): EdgeBreakEvent[];
export function assignDpLinks(params: { events: EdgeBreakEvent[]; boxes: FlagBoxItem[]; settings: FlagProSettings }): void;
// flagNamingEngine.ts
export function resolveAnchorTimeframes(tf: FlagProTimeframe, settings: FlagProSettings): FlagProTimeframe[]; // [] for 'self' and for auto_htf with no ticked higher timeframe
```

- Produces fields: `BoxRoleVisibility.dp: boolean` (`ALL_ROLES_VISIBLE.dp = true`, `ONLY_ORIGIN_VISIBLE.dp = false`), `FlagProSettings.enableDP: boolean` (default `true`), `dpBullColor: string` (`'#b388ff'`), `dpBearColor: string` (`'#ff8a65'`), `BoxNodePassport.dpLinks?: EdgeBreakLink[]`.

Rules:
- Parent = a box whose timeframe has `useAsIndepPivot`, or is named explicitly as another timeframe's `originIpSource`. Two events at most per parent (top, bottom).
- Break = first candle **after** the candle at `formationTimeMs` with `high > top` (edge `top`, `breakDir` `up`) or `low < bottom` (edge `bottom`, `down`). Search on the finest series among `1m, 5m, 15m, 1h, 4h, 1D, 1W` (and `chartCandles` at `chartTf`) that is not coarser than the parent timeframe and whose first candle is at or before `formationTimeMs`. One candle may break both edges: both events are produced.
- Leg start: for edge `top`, the lowest low between `topPivotTimeMs` and `breakTimeMs`; for edge `bottom`, the highest high between `bottomPivotTimeMs` and `breakTimeMs`; on the finest series covering that whole span.
- DP for one event and one lower timeframe `tf` (only if `resolveAnchorTimeframes(tf, settings)` contains the parent timeframe): among boxes of `tf` with `box.isBullish === (breakDir === 'up')`, `Math.min(topPivotTimeMs, bottomPivotTimeMs) > legStartTimeMs` and `confirmationTimeMs <= breakTimeMs`, the one with the greatest `formationTimeMs`. Push the link onto `dpLinks`; keep `dpLinks` sorted by parent timeframe, highest first.
- `assignDpLinks` does nothing when `settings.enableDP` is false.
- `doesBoxPassRoleFilter`: `hasDP = Boolean(box.dpLinks?.length)`; `hasDP && roles.dp` passes; a box that has DP is not a plain flag.
- Colour: a box with DP and neither Origin nor Swap is drawn with `dpBullColor` / `dpBearColor`, width 2, dashed.
- Passport: `dpLinks` copied; `descriptionFa` gets `گره شکست (DP) برای شکست <سقف|کف> گره <parentTfTag>`; `evolutionChain` gets a step with `role: 'DP'` at `breakTimeMs`.
- Sidebar: a `DP` tick next to the existing role ticks of each timeframe row, an `enableDP` toggle and two colour inputs next to the LS/Origin/RS/Swap ones.

- [ ] **Step 1: Failing tests**

```ts
const m5 = (snap, t1) => snap.boxes.find((b) => b.tf === '5m' && Math.abs(b.t1Ms - t1) <= 300_000)!;
it('before (3) no node is DP', () => {
  const s = buildOriginScenario();
  expect(runScenarioAt(s, s.tBreakA - 60_000).boxes.some((b) => b.dpLinks?.length)).toBe(false);
});
it('from (3), [2] is DP(H4) and [1] stays Origin(H4)', () => {
  const s = buildOriginScenario();
  const snap = runScenarioAt(s, s.tBreakA + 120_000);
  expect(m5(snap, s.box2.t1).nodeTypeKey).toBe('M5 DP(H4) BU');
  expect(m5(snap, s.box1.t1).nodeTypeKey).toBe('M5 Origin(H4) BU');
  const link = m5(snap, s.box2.t1).dpLinks![0];
  expect(link).toMatchObject({ parentTf: '4h', parentTfTag: 'H4', edge: 'top', breakDir: 'up' });
  expect(Math.abs(link.breakTimeMs - s.tBreakA)).toBeLessThanOrEqual(60_000);
  expect(Math.abs(link.edgePrice - s.priceA)).toBeLessThan(0.5);
});
it('with only one node before the break it is Origin+DP', () => {
  const s = buildOriginScenario({ onlyOneNode: true });
  expect(m5(runScenarioAt(s, s.tBreakA + 120_000), s.box1.t1).nodeTypeKey).toBe('M5 Origin(H4)+DP(H4) BU');
});
it('a node confirmed after the break is not DP', () => { /* every box with dpLinks has confirmationTimeMs <= link.breakTimeMs */ });
it('bearish mirror gives M5 DP(H4) BE', () => { /* buildOriginScenario({ bearish: true }) */ });
it('a pending node that fails produces no DP', () => {
  const s = buildOriginScenario({ failBelowB: true });
  expect(runScenarioAt(s, s.tEnd).boxes.some((b) => b.dpLinks?.some((l) => Math.abs(l.edgePrice - s.priceA) < 0.5))).toBe(false);
});
it('originIpSource "self" on 5m gives no DP on 5m', () => { /* settingsPatch sets timeframes['5m'].originIpSource = 'self' */ });
it('enableDP=false removes DP from names and direction', () => { /* nodeTypeKey of [2] is 'M5 BU' */ });
it('a DP-only box passes the role filter only when the DP tick is on', () => {
  // visibleRoles { ...all false, dp: true } -> passesRoleFilter true; { ...all false, flag: true } -> false
});
it('an outside bar breaking both edges yields two events with the same breakTimeMs', () => {
  // unit test on computeEdgeBreakEvents with a hand-built parent box and 1m candles
});
it('when 5m candles start after the break time, no 5m DP is assigned and nothing throws', () => {
  // unit test on assignDpLinks / computeEdgeBreakEvents with mtfCandles['5m'] starting after breakTimeMs
});
it('settings saved without dp / enableDP load with defaults', () => {
  // mergeLoadedSettings is not exported: export it from store/useFlagProStore.ts for this test.
  // input: JSON of the current defaults with visibleRoles.dp and enableDP deleted and 5m.showBoxes=false
  // expect: timeframes['5m'].visibleRoles.dp === true, enableDP === true, timeframes['5m'].showBoxes === false
});
```

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `edgeBreakEngine.ts`, then wire it into `pipeline.ts`: compute events once from `[...activeBoxes, ...backgroundBoxes]` right after `processOriginAndLSBoxes` for the active boxes; call `assignDpLinks` on the same combined list; keep the `events` array in scope for Task 7. Then the filter, colours, passport and sidebar.
- [ ] **Step 4: Run** the new file and the whole suite — PASS.
- [ ] **Step 5: Commit** — `feat(flagpro): DP role from the first break of an independent-pivot node edge`.

---

### Task 7: Mouth node (spec 6.4)

**Files:**
- Create: `engine/mouthEngine.ts`
- Modify: `types.ts` (`TimeframeBoxSetting.showMouth`, defaults, `BoxSelectionReason`, `BoxNodePassport.mouthLinks`)
- Modify: `engine/pipeline.ts` (compute gating at lines 125-157; mouth step after step 5 `finalizeBoxLabelsAndStyles(activeBoxes)` and before passports)
- Modify: `engine/mtfDataManager.ts` (`getRequiredTimeframes`), `engine/smartProximityEngine.ts` (guaranteed window, next to Window D at `:483-491`)
- Modify: `engine/chainEngine.ts` (passport), `ui/FlagProSidebarPanel.tsx` (column «دهانه»), `overlay/flagProCanvasLayer.ts` (distinct look), `overlay/useFlagProChartMount.tsx` (passport row)
- Test: `__tests__/mouthNode.test.ts`

**Interfaces:**
- Consumes: `EdgeBreakEvent[]` kept in scope by Task 6; `buildNodeIdentity`, `formatNodeName`.
- Produces:

```ts
export function mouthParentTimeframes(settings: FlagProSettings, chartTf: string): FlagProTimeframe[]; // useAsIndepPivot && showMouth && chart timeframe not above it
export function assignMouthLinks(params: {
  events: EdgeBreakEvent[]; boxes: FlagBoxItem[]; settings: FlagProSettings; chartTf: string;
}): FlagBoxItem[]; // the boxes that became a mouth
```

- Produces fields: `TimeframeBoxSetting.showMouth: boolean` (default `true` for `1W, 1D, 4h, 1h, 15m`; `false` for `5m, 1m`), `BoxSelectionReason` gains `'mouth'`, `BoxNodePassport.mouthLinks?: EdgeBreakLink[]`.

Rules:
- Only events whose `parentTf` is in `mouthParentTimeframes(settings, chartTf)`.
- Candidate: a box of a timeframe below the parent with `bottom < edgePrice && edgePrice < top` and `t1Ms - tol <= breakTimeMs && breakTimeMs <= confirmationTimeMs + tol`, `tol = 2 * FLAGPRO_TF_SECONDS[candidate.tf] * 1000`.
- Choice: finest timeframe; then smallest `|formationTimeMs - breakTimeMs|`; then smallest `top - bottom`. At most one mouth per event.
- A mouth box gets the link pushed on `mouthLinks` (sorted highest parent first), and its `identity`, `nodeTypeKey`, `displayLabel` are rebuilt. Its trade direction is **not** changed.
- Pipeline compute gating: when `mouthParentTimeframes(...)` is non-empty, every timeframe below the highest such parent, down to `1m`, counts as a background candidate (same treatment as `isMicroReactionCandidate`), independent of `showIndepPivotSourceNodes` and of the `chartSec <= 14400` condition. `getRequiredTimeframes` adds the same timeframes.
- Mouth boxes from `backgroundBoxes` are added to the promoted list so they get passports.
- Visibility: in `selectSmartVisibleBoxes`, every box with `mouthLinks?.length` is selected in smart and classic mode with `selectionReason = 'mouth'` unless already selected for another reason, and is not counted against the radar/reaction caps.
- Canvas: mouth boxes drawn with a solid border of width 2 and a small `◈` before the label.
- Passport: `mouthLinks` copied; `descriptionFa` gets `دهانه‌ی شکست <سقف|کف> گره <parentTfTag>`; `evolutionChain` gets a step with `role: 'Mouth'` at `breakTimeMs`.
- Sidebar: in the timeframe matrix (header row at `ui/FlagProSidebarPanel.tsx:318-319`), a new tick column «دهانه» after «پیوت مستقل», disabled when that row's `useAsIndepPivot` is off. Re-balance the `col-span-*` classes so the row still sums to the grid width.

- [ ] **Step 1: Failing tests**

```ts
it('default showMouth is true except 1m and 5m', () => {
  const tfs = DEFAULT_FLAGPRO_SETTINGS.timeframes;
  expect([tfs['1W'], tfs['1D'], tfs['4h'], tfs['1h'], tfs['15m']].every((t) => t.showMouth)).toBe(true);
  expect(tfs['5m'].showMouth || tfs['1m'].showMouth).toBe(false);
});
it('picks the finest node that straddles the broken edge at the break time', () => {
  // unit: event { edge:'top', edgePrice: 100, breakTimeMs: T, parentTf:'4h' }
  // boxes: 1m box [99.5,100.5] t1=T-3m confirm=T+1m ; 5m box [99,101] t1=T-20m confirm=T+5m ; 1m box [100.2,100.9] (does not straddle)
  const out = assignMouthLinks({ events: [ev], boxes, settings, chartTf: '5m' });
  expect(out.map((b) => b.id)).toEqual(['m1_straddle']);
  expect(out[0].nodeTypeKey).toBe('M1 Mouth(H4) BU');
  expect(out[0].mouthLinks![0]).toMatchObject({ parentTfTag: 'H4', edge: 'top', breakDir: 'up' });
});
it('respects the 2-candle tolerance', () => {
  // 1m box confirmed at T-3m (break is 3 candles after confirmation) -> not a mouth; confirmed at T-2m -> mouth
});
it('no straddling node means no mouth', () => { expect(assignMouthLinks({ events: [ev], boxes: [nonStraddling], settings, chartTf: '5m' })).toEqual([]); });
it('needs both ticks on the parent timeframe', () => {
  // showMouth false on 4h -> []; useAsIndepPivot false on 4h -> []
});
it('is not computed when the chart timeframe is above the parent', () => {
  expect(mouthParentTimeframes(settings, '1D')).not.toContain('4h');
  expect(mouthParentTimeframes(settings, '4h')).toContain('4h');
});
it('being a mouth does not change the trade direction', () => {
  // a bearish Origin box that is also a mouth of an up-break keeps identity.isBullish === false and name '... Origin(H4)+Mouth(H4) BE'
});
it('pipeline: with 1m showBoxes off and showIndepPivotSourceNodes off, the mouth of the (3) break is in visibleBoxes', () => {
  const s = buildOriginScenario();
  const snap = runScenarioAt(s, s.tEnd, { showIndepPivotSourceNodes: false, smartDisplayMode: true });
  const mouths = snap.visibleBoxes.filter((b) => b.mouthLinks?.length);
  expect(mouths.length).toBeGreaterThanOrEqual(1);
  expect(mouths[0].selectionReason === 'mouth' || mouths[0].selectionReason === 'both').toBe(true);
  expect(mouths[0].passport?.mouthLinks?.length).toBeGreaterThanOrEqual(1);
});
it('same in classic mode', () => { /* smartDisplayMode: false */ });
it('getRequiredTimeframes adds lower timeframes down to 1m when a timeframe has both ticks', () => {
  expect(getRequiredTimeframes({ ...settings, showIndepPivotSourceNodes: false }, '15m')).toEqual(expect.arrayContaining(['1h', '15m', '5m', '1m']));
});
it('when 1m candles do not reach the break time, the mouth falls back to the next finer timeframe that does', () => { /* unit: only 5m and 15m candidates exist */ });
it('settings saved without showMouth load with the defaults', () => { /* mergeLoadedSettings: 4h true, 5m false, user's other values kept */ });
```

If the origin scenario of Task 4 has no 1m node straddling `A` at `(3)`, extend the fixture with an option `mouthAtBreak?: boolean` (default true) that inserts a 2–4 candle 1m pause across `priceA` at `tBreakA`.

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** in the order: types/defaults → `mouthEngine.ts` → pipeline gating and step → `getRequiredTimeframes` → smart selection → passport → sidebar and canvas.
- [ ] **Step 4: Run** the new file and the whole suite — PASS.
- [ ] **Step 5: Commit** — `feat(flagpro): mouth node on the broken edge of an independent-pivot node`.

---

### Task 8: Whole-plan verification

**Files:** none new.

- [ ] **Step 1:** `npm test` in `frontend/` — all pass. Paste the summary line.
- [ ] **Step 2:** `npx tsc --noEmit` — exit 0.
- [ ] **Step 3:** `npm run build` — exit 0.
- [ ] **Step 4: Cost check.** In a test, time `runFlagProPipeline` on the origin scenario at `tEnd`, 20 runs, before (stash) and after. Report both medians. If the median grew by more than 25 %, report it instead of optimising.
- [ ] **Step 5: Report** to the user, in Persian: tests passed/total, the `[pivot-stability]` numbers from Task 3, every multi-role box whose colour or direction changed (Task 5), the cost numbers, and what could not be checked without real data (pivot-stability on real candles; the look of the markers on a live chart).

---

## Model split (user preference: cheap models where the task is mechanical)

| Task | Model | Why |
|---|---|---|
| 1 | haiku | install + run |
| 2, 3 | sonnet | contained, fully specified by tests |
| 4 | opus | fixture design + detector change decide whether every later test means anything |
| 5 | sonnet | wide but mechanical once the formatter exists |
| 6 | opus | event/leg-start semantics, pipeline ordering |
| 7 | sonnet | follows Task 6's pattern |
| 8 | sonnet | verification |

Order is strictly sequential: 2 → 3 → 4 → 5 → 6 → 7 (each consumes the previous one's interfaces). Tasks 2 and 3 touch disjoint files after Task 2's signature exists, so Task 3 may run in parallel with Task 4.

## Not in this plan

- Plan 2: separate backtest 1m store and import job, New-York-close HTF building, the walk-forward engine, extraction of the single-node simulator (spec 6.5).
- Plan 3: dashboard on backtest runs, node-type table keyed by `nodeTypeKey` with no automatic "king" verdict, mouth/DP table, inspect-on-chart (spec 6.6, 6.7).
