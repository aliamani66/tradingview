# Staggered Box Right Edges, Line Styles & Passport Reaction Telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stagger the right edges of unmitigated boxes at the right end of the chart (smaller boxes extend further right so each right border is clickable and visually distinct), expand zone border line styles from 3 to 6 distinct dash patterns, and expose exact deduplicated reaction counts (`0`, `1`, `2+`) and reaction history in the box passport, hover tooltip, and focus HUD.

**Architecture:**
1. **Staggered Right Edges (`overlay/boxDrawExtent.ts` + `overlay/flagProCanvasLayer.ts`):** Pure helper `computeLiveEdgeStaggerOffsets` ranks unbroken boxes reaching the chart's right end from largest price span (`top - bottom`, tie-break coarser `tf` then older `t1Ms` then `id`) to smallest. Rank `0` (largest) gets base forward lip (`2.5 * barSpace`), and each subsequent smaller box gets an incremental rightward step (`min(barSpace * 1.6, 16)` px, floored at `10` px when space allows), clamped cleanly inside `viewRight - 4` (and in `live_infinite`, stepped leftward from `viewRight - 4` in reverse so smaller boxes still sit furthest right!).
2. **6 Distinct Line Styles (`types.ts`, `store/useFlagProStore.ts`, `engine/flagNamingEngine.ts`, `overlay/flagProCanvasLayer.ts`, `ui/FlagProSidebarPanel.tsx`):** Expand `FlagLineStyle` to `'solid' | 'long_dash' | 'dashed' | 'dash_dot' | 'dash_dot_dot' | 'dotted'`, validate stored `lineStyle` on load, map distinct dash arrays on canvas, and assign distinct role/timeframe defaults without changing trade simulation or node naming.
3. **Deduplicated Reaction History & Passport UI (`types.ts`, `engine/reactionEngine.ts`, `engine/chainEngine.ts`, `overlay/useFlagProChartMount.tsx`):** Record deduplicated `BoxReactionEvent[]` on `FlagBoxItem.reactions` and `BoxNodePassport.reactions` + `reactionCount` (merging an `IP` reaction and a `chartZigZag` reaction at the same pivot timestamp within `<= 1` bar so one bounce is never double-counted), and display explicit reaction count (`بدون واکنش (۰ بار)` / `۱ بار واکنش` / `N بار واکنش`) plus event details in both the hover tooltip and the top focus banner.

**Tech Stack:** React 18 + TypeScript + Vite + Vitest + KLineCharts custom canvas indicator. Zero new dependencies.

**Spec:** Approved inline in user conversation (2026-12-03) + `GEMINI.md` project rules. Do NOT commit to git unless the user explicitly asks (`GEMINI.md` section 6).

## Global Constraints

- **Never commit to git** unless explicitly requested by the user (`GEMINI.md` rule 6). Skip `git commit` steps.
- **Real Boxes Only (`GEMINI.md` rule 3.1):** Never fabricate synthetic boxes in `reactionEngine.ts`.
- **Unmitigated Definition:** "Unmitigated" means `!box.isMitigated` (price has NOT broken `bottom` for bullish or `top` for bearish). A box that has `1` or more reactions (`hasReaction === true`) while `!box.isMitigated` is STILL alive, reaches the right end of the chart, and participates in staggering!
- **Golden Trade Fixtures Invariant:** `singleNodeSim.test.ts` (`trades-origin.json`, `trades-passport.json`, `trades-visible-roles.json`) strips `passport` and checks trade fields. Do NOT alter `drawColor`, `isBullish`, `nodeName`, `nodeTypeKey`, or trade entry/SL/TP math.
- **Persian RTL UI:** All user-facing labels in `useFlagProChartMount.tsx` and `FlagProSidebarPanel.tsx` must be clean Persian with `<bdi dir="ltr">` around LTR numbers/tags.
- **Verification Commands (run from `d:\work\tradingview\Pro-Charts\frontend`):**
  - Per task: `npx vitest run src/flagpro/__tests__/<file>.test.ts` and `npx tsc --noEmit`
  - Final check: `npx vitest run`

## Review Focus

1. **Mitigated boxes must NEVER stagger past their break candle:** A broken box (`isMitigated: true`) stops strictly at `mitigationTimeMs`, even if its `mitigationTimeMs` equals `liveCandleTs`. Pin with unit test in Task 1.
2. **Viewport right-edge overflow when chart has little right margin:** If 6 boxes stagger at the right edge and `liveRightPixel + offset` exceeds `viewRight - 4`, compress the total stagger span proportionally into the available pixel budget `[liveCandleX + 8, viewRight - 4]` so relative order (smaller boxes strictly >= larger boxes, separated by at least `6px` when possible) is preserved instead of clamping all boxes back onto `viewRight - 4`! Pin with unit test in Task 1.
3. **Malformed stored `lineStyle` in `localStorage`:** Unknown string in `raw.timeframes[tf].lineStyle` must fall back to `DEFAULT_FLAGPRO_SETTINGS.timeframes[tf].lineStyle` in `mergeLoadedSettings`. Pin with unit test in Task 2.
4. **Same bounce hit by both `resolveIndepPivotSourceNodes` and `detectBoxStructuralReactions`:** When an `IP-H(H1)` pivot and a chart `HH` pivot refer to the same turn (timestamps within `<= max(60_000, boxTfSec * 1000)`), `reactionCount` must be `1` (upgrading label to the IP label if needed), NOT `2`. Two distinct bounces at different times must give `reactionCount === 2`. Pin with unit test in Task 3.
5. **1-time reaction visibility in Passport & HUD:** Previously `(reactionCount ?? 1) > 1` hid the count when `reactionCount === 1`. Both `1 بار` and `0 بار` (untouched) must render clearly in hover tooltip and focus HUD. Pin with test in Task 3.

---

### Task 1: Staggered Right Edges at Chart End (Smaller Boxes Further Right)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/overlay/boxDrawExtent.ts`
- Modify: `Pro-Charts/frontend/src/flagpro/overlay/flagProCanvasLayer.ts:273-345`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/boxDrawExtent.test.ts`

**Interfaces:**
- Produces in `overlay/boxDrawExtent.ts`:
```ts
export interface StaggeredRightEdgeInput {
  box: FlagBoxItem;
  reachesLiveCandle: boolean;
  extendInfinite: boolean;
}

/**
 * Returns a Map<boxId, rightPixelX> for boxes whose right edge reaches the live chart end
 * (`reachesLiveCandle || extendInfinite`). Mitigated or historical-stopped boxes are omitted from the map.
 * Ordering: largest price height `(top - bottom)` gets the leftmost end; smallest height gets the rightmost end.
 * Tie-breakers: coarser `FLAGPRO_TF_SECONDS[box.tf]` first, then earlier `t1Ms`, then `box.id`.
 */
export function computeStaggeredLiveRightEdges(params: {
  items: StaggeredRightEdgeInput[];
  liveCandleX: number;
  viewRight: number;
  barSpace: number;
}): Map<string, number>;
```

- [ ] **Step 1: Write the failing tests in `Pro-Charts/frontend/src/flagpro/__tests__/boxDrawExtent.test.ts`**
  Add a `describe('computeStaggeredLiveRightEdges', ...)` suite testing:
  1. Three unmitigated boxes reaching live candle (`H1` height `40`, `M15` height `15`, `M5` height `5`) with `liveCandleX = 700`, `viewRight = 950`, `barSpace = 8`:
     - All three are in the returned map.
     - `x(H1) < x(M15) < x(M5)` (smaller box strictly further right).
     - Adjacent right edges differ by at least `10` pixels so `getFlagProHitBoxAtPoint` (`±6px` right-border hit zone) selects each box cleanly without overlap.
  2. Mitigated box (`isMitigated: true`, `reachesLiveCandle: false`, `extendInfinite: false`) is NOT in the map.
  3. Reacted but unmitigated box (`hasReaction: true`, `reactionCount: 1`, `isMitigated: false`, `reachesLiveCandle: true`) IS in the map and ordered by its height.
  4. Tight right margin compression (`liveCandleX = 880`, `viewRight = 920`, `barSpace = 8`, 4 boxes): all returned `x <= 916` (`viewRight - 4`), all `x > liveCandleX`, and strict monotonic order `x(largest) < ... < x(smallest)` still holds.
  5. `extendInfinite: true` mode (`liveCandleX = 700`, `viewRight = 950`, `barSpace = 8`, 3 boxes): smallest box ends closest to `viewRight - 4` and larger boxes step inward to the left by at least `10px` each so infinite-mode right borders are also staggered and selectable.

- [ ] **Step 2: Run test to verify it fails**
  Run (in `Pro-Charts/frontend`): `npx vitest run src/flagpro/__tests__/boxDrawExtent.test.ts`
  Expected: FAIL (`computeStaggeredLiveRightEdges` is not exported).

- [ ] **Step 3: Implement `computeStaggeredLiveRightEdges` in `boxDrawExtent.ts` and wire into `flagProCanvasLayer.ts`**
  - In `boxDrawExtent.ts`:
    - Filter `items` to `it => !it.box.isMitigated && (it.reachesLiveCandle || it.extendInfinite)`.
    - Sort descending by `height = Math.max(0, b.top - b.bottom)`, then descending by `FLAGPRO_TF_SECONDS[b.tf]`, then ascending by `b.t1Ms`, then `b.id.localeCompare(...)`.
    - Let `maxRight = viewRight - 4`, `minStart = Math.min(maxRight - 4, liveCandleX + Math.max(8, barSpace * 2))`.
    - Ideal step `idealStep = Math.max(12, Math.min(20, barSpace * 1.75))`.
    - If `n === 1`: for `extendInfinite` return `maxRight`, else `Math.min(maxRight, liveCandleX + barSpace * 3.5)`.
    - For `n > 1`:
      - Available span `avail = Math.max(0, maxRight - minStart)`.
      - Actual step `step = (n - 1) * idealStep <= avail ? idealStep : avail / (n - 1)`.
      - If any item has `extendInfinite`: anchor rank `n - 1` (smallest) at `maxRight` and set rank `i` at `maxRight - (n - 1 - i) * step`.
      - Otherwise (`until_mitigated` / normal live lip): anchor rank `0` (largest) at `minStart` and set rank `i` at `Math.min(maxRight, minStart + i * step)`.
  - In `flagProCanvasLayer.ts`:
    - Precompute extents for `boxesToRender` once before the draw loop, call `computeStaggeredLiveRightEdges({ items, liveCandleX: xAxis.convertToPixel(candles.length - 1), viewRight, barSpace })`, and in the loop use `const staggeredX2 = staggeredRightMap.get(box.id)` when present (`rawX2 = Math.max(rawX1 + 6, staggeredX2)`), keeping existing behavior for mitigated / non-live boxes.
    - Also ensure Paint Order or Hit-Test works seamlessly: `getFlagProHitBoxAtPoint` already checks `nearRight` (`Math.abs(px - (r.x + r.width)) <= 6`), so distinct `clampedX2` columns make every box's right edge directly clickable!

- [ ] **Step 4: Run tests and typecheck**
  Run: `npx vitest run src/flagpro/__tests__/boxDrawExtent.test.ts` and `npx tsc --noEmit`
  Expected: PASS, 0 errors.

---

### Task 2: Expand Zone Border Line Styles (6 Distinct Dash Patterns)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/types.ts:58,641-719`
- Modify: `Pro-Charts/frontend/src/flagpro/store/useFlagProStore.ts:33-68`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/flagNamingEngine.ts:450-493`
- Modify: `Pro-Charts/frontend/src/flagpro/overlay/flagProCanvasLayer.ts:99-107,369-376`
- Modify: `Pro-Charts/frontend/src/flagpro/ui/FlagProSidebarPanel.tsx:45-56`
- Create Test: `Pro-Charts/frontend/src/flagpro/__tests__/lineStyles.test.ts`

**Interfaces:**
- Produces in `types.ts`:
```ts
export type FlagLineStyle =
  | 'solid'
  | 'long_dash'
  | 'dashed'
  | 'dash_dot'
  | 'dash_dot_dot'
  | 'dotted';

export const FLAG_LINE_STYLES_ORDER: FlagLineStyle[] = [
  'solid',
  'long_dash',
  'dashed',
  'dash_dot',
  'dash_dot_dot',
  'dotted',
];
```
- Produces in `overlay/flagProCanvasLayer.ts`:
```ts
export function getLineDashPattern(style: FlagLineStyle): number[];
```

- [ ] **Step 1: Write failing tests in `Pro-Charts/frontend/src/flagpro/__tests__/lineStyles.test.ts`**
  Test cases:
  1. `getLineDashPattern` returns 6 distinct dash arrays:
     - `'solid'` -> `[]`
     - `'long_dash'` -> `[11, 5]`
     - `'dashed'` -> `[6, 4]`
     - `'dash_dot'` -> `[9, 3, 2, 3]`
     - `'dash_dot_dot'` -> `[9, 3, 2, 3, 2, 3]`
     - `'dotted'` -> `[2, 3]`
  2. Default timeframe settings in `DEFAULT_FLAGPRO_SETTINGS.timeframes` diversify across timeframes (e.g. `1W: 'solid'`, `1D: 'long_dash'`, `4h: 'dash_dot'`, `1h: 'long_dash'`, `15m: 'dashed'`, `5m: 'dash_dot'`, `1m: 'dotted'`).
  3. Role styling in `finalizeBoxLabelsAndStyles` produces distinct `drawStyle` across roles when using default base styles:
     - `Origin` -> `'long_dash'`
     - `LS` -> `'dashed'`
     - `DP` -> `'dash_dot'`
     - `LS+RS` or `Origin+RS` combo -> `'dash_dot_dot'`
     - `RS` -> `'dotted'`
     - `Swap` -> `'dash_dot_dot'` (or `'dotted'`)
     - Plain `Flag` -> keeps `box.baseStyle` (user's timeframe line style).
  4. `mergeLoadedSettings` sanitizes invalid `lineStyle: 'unknown_style'` on a timeframe back to that timeframe's default `FlagLineStyle`, while preserving any valid `FlagLineStyle` (including `'dash_dot'` and `'long_dash'`).

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run src/flagpro/__tests__/lineStyles.test.ts`
  Expected: FAIL (`getLineDashPattern` / new `FlagLineStyle` values missing).

- [ ] **Step 3: Implement the 6 line styles across types, store, engine, canvas, and sidebar**
  - Update `FlagLineStyle`, `FLAG_LINE_STYLES_ORDER`, and `DEFAULT_FLAGPRO_SETTINGS.timeframes` in `types.ts`.
  - Add `normalizeLineStyle(val, fallback)` in `useFlagProStore.ts` inside `mergeLoadedSettings` for each `tf`.
  - Export `getLineDashPattern(style: FlagLineStyle): number[]` in `flagProCanvasLayer.ts` and call `ctx.setLineDash(getLineDashPattern(style))` inside `applyDashStyle`. In `flagProCanvasLayer.ts:369-376`, only upgrade `'dotted'` on `isIpSourceBox || isReactedBox` to `'dash_dot'` (instead of flattening everything to `'dashed'`), keeping `'long_dash'`, `'dashed'`, `'dash_dot'`, `'dash_dot_dot'` intact!
  - Update `finalizeBoxLabelsAndStyles` in `flagNamingEngine.ts` to assign the distinct role styles from Step 1.3.
  - Update `NEXT_LINE_STYLE` and `LINE_STYLE_LABEL` in `FlagProSidebarPanel.tsx` to cycle through all 6 styles (`───`, `── ──`, `- - -`, `─·─`, `─··─`, `····`) with updated Persian `title`.

- [ ] **Step 4: Run tests and typecheck**
  Run: `npx vitest run src/flagpro/__tests__/lineStyles.test.ts src/flagpro/__tests__/singleNodeSim.test.ts` and `npx tsc --noEmit`
  Expected: PASS (golden trade tests remain 100% green), 0 type errors.

---

### Task 3: Deduplicated Reaction Count & Reaction History in Box Passport and HUD

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/types.ts:193-243,336-347`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/reactionEngine.ts:196-218,248-255,436-444`
- Modify: `Pro-Charts/frontend/src/flagpro/engine/chainEngine.ts:228-243,401-438`
- Modify: `Pro-Charts/frontend/src/flagpro/overlay/useFlagProChartMount.tsx:807-850,961-976`
- Create Test: `Pro-Charts/frontend/src/flagpro/__tests__/passportReactions.test.ts`

**Interfaces:**
- Produces in `types.ts`:
```ts
export interface BoxReactionEvent {
  timestampMs: number;
  price: number;
  pivotLabel: string; // e.g. 'IP-H(H1)' or 'HL'
  movePips: number;
  isIp: boolean;
  isFlip?: boolean;
}
```
  - On `FlagBoxItem`: add `reactions?: BoxReactionEvent[];`
  - On `BoxNodePassport`: add `reactionCount: number;` and `reactions: BoxReactionEvent[];`

- [ ] **Step 1: Write failing tests in `Pro-Charts/frontend/src/flagpro/__tests__/passportReactions.test.ts`**
  Test cases:
  1. **Zero reactions:** A freshly confirmed box with no subsequent bounce has `box.passport.reactionCount === 0` and `box.passport.reactions` equal to `[]`.
  2. **Single reaction (`1 بار`) deduplication when IP and chart ZigZag coincide:** When a box is hit once by an Independent Pivot (`IP-H(H1)` at `T1`) AND `detectBoxStructuralReactions` also sees a `chartZigZag` `HH` pivot at `T1` (or within `<= 1` box-TF bar of `T1`), `box.reactionCount` is `1`, `box.passport.reactionCount` is `1`, `box.passport.reactions` has length `1` with `isIp: true` and `pivotLabel` containing `'IP-H(H1)'`.
  3. **Multiple distinct reactions (`2+ بار`) while box stays unbroken:** When price bounces off a bullish box `[2010..2020]` at `T1` (`HL` @ `2014`, rally to `2040`) and returns later to bounce a second time at `T2` (`HL` @ `2012`, rally to `2045`) without ever breaking `< 2010`:
     - `box.isMitigated` is `false`
     - `box.reactionCount` is `2`
     - `box.passport.reactionCount` is `2`
     - `box.passport.reactions` has `2` chronological entries (`T1`, `T2`) with their `pivotLabel` and `movePips`
     - `box.passport.evolutionChain` includes reaction step(s) even for non-IP structural reactions!
  4. **Reset cleanliness across recomputations:** Re-running reaction detection on boxes that already had `reactions` / `reactionCount` resets stale reaction fields cleanly before scanning, so counts never accumulate across pipeline runs.

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run src/flagpro/__tests__/passportReactions.test.ts`
  Expected: FAIL (`passport.reactionCount` / `passport.reactions` undefined or double-counted).

- [ ] **Step 3: Implement deduplicated `reactions` tracking, Passport fields, and HUD rendering**
  - In `reactionEngine.ts`:
    - At the start of `resolveIndepPivotSourceNodes` (or a shared `resetBoxReactionTelemetry(boxes)` called at the start of Stage 5.5 in `pipeline.ts` before `resolveIndepPivotSourceNodes` and `detectBoxStructuralReactions`), clear `hasReaction = false`, `reactionCount = 0`, `reactions = undefined`, `lastReactionTimeMs = undefined`, `lastReactionPrice = undefined`, `lastReactionPivotLabel = undefined`, `lastReactionMovePips = undefined`, `isFlipReaction = undefined`, `reactedByIps = undefined` on `activeBoxes` and `backgroundBoxes`.
    - Update `attachReactionToBox` (accepting `isIp?: boolean`):
      - Deduplicate against `box.reactions`: two events match the same bounce if `Math.abs(existing.timestampMs - timestampMs) <= Math.max(60_000, FLAGPRO_TF_SECONDS[box.tf] * 1000)`.
      - If a duplicate exists: keep the higher-priority metadata (prefer `isIp: true` label, and `Math.max` of `movePips`) without incrementing `reactionCount`!
      - Otherwise push the new `BoxReactionEvent`, sort `box.reactions` ascending by `timestampMs`, set `box.reactionCount = box.reactions.length`, and update `lastReaction*` from the latest event.
    - In `detectBoxStructuralReactions`, increase `maxRecentPivotsToScan` from `24` to `60` so earlier bounces on long-lived unmitigated HTF/intraday boxes are not missed in the count.
  - In `chainEngine.ts`:
    - Populate `reactionCount: box.reactions?.length ?? (box.reactionCount ?? 0)` and `reactions: box.reactions ? box.reactions.map(r => ({ ...r })) : []` on `box.passport`.
    - For non-IP reactions in `box.reactions` (`!r.isIp`), also add an evolution chain step `⚡ واکنش ${r.pivotLabel}` (`واکنش ساختاری ${r.pivotLabel} (@ ${r.price.toFixed(digits)}، برگشت ${r.movePips}p)`) so `evolutionChain` shows every bounce in chronological order alongside IP reactions.
  - In `overlay/useFlagProChartMount.tsx` (`FlagProChartHud`):
    - **Hover Tooltip (Passport Card):** Always show a clear reaction row in the passport telemetry:
      - When `(passport?.reactionCount ?? hoveredBox.box.reactionCount ?? 0) === 0`: show `واکنش‌های ثبت‌شده:` -> `بدون واکنش (۰ بار — دست‌نخورده)` in muted/emerald styling.
      - When `count >= 1`: show `⚡ تعداد واکنش به گره:` -> badge `${count} بار واکنش` (works for **1 بار** as well as 2, 3, ...!), followed by a compact list of up to 3 reactions (`pivotLabel`, `MM-DD HH:mm`, `${movePips}p`).
    - **Top Focus Banner (when box is clicked):** Add a concise reaction summary badge/line next to the title or inside the focused passport block showing `${focusedPassport.reactionCount} بار واکنش` (or `بدون واکنش`) plus the reaction details for both regular structural bounces and IP bounces.

- [ ] **Step 4: Run tests and full verification**
  Run (in `Pro-Charts/frontend`):
  - `npx vitest run src/flagpro/__tests__/passportReactions.test.ts src/flagpro/__tests__/flagProEngine.test.ts src/flagpro/__tests__/nodeNaming.test.ts`
  - `npx tsc --noEmit`
  - `npx vitest run`
  Expected: All test suites PASS and `tsc --noEmit` exits with code `0`.
