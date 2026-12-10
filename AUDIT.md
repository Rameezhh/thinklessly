# AUDIT.md — Thinklessly / Webtomate

Read-only audit of the whole repository before adding the AI agent. Generated on the
dev machine (win32, `nproc=8`). Sections that require the Oracle ARM VM are marked
**PENDING VM** and are measured by `scripts/profile-run.ts` / `scripts/bench-model.ts`
(they are never guessed).

Baseline at audit time: `pnpm typecheck` clean (after `pnpm db:generate`),
`pnpm test` 76/76 green.

---

## 1. File inventory

### Root / config
- `package.json` — scripts + deps (`next@16.4.3`, `playwright@1.64.1`, `prisma@6.19.3`, `zod@4`, `croner`, `ws`, scramjet/baremux/wisp).
- `next.config.ts` — `cacheComponents`, `partialPrefetching`, 30 MB server-action body, Tailwind turbopack loader.
- `tsconfig.json` — aliases `@/*→src`, `@shared/*→shared`, `@worker/*→worker`; excludes `thinklessly`.
- `vitest.config.mts` — node env; aliases `@shared`, `@` (missing `@worker`).
- `eslint.config.mjs`, `pnpm-workspace.yaml` (no `packages:`), `.gitignore`, `.env`, `.env.example`, `README.md` (stock boilerplate), `FLOW.md`, `AGENTS.md`.
- Empty scaffolding dirs: `deploy/oracle/`, `deploy/systemd/`, `docs/`, `thinklessly/`.

### prisma/
- `schema.prisma` (SQLite), `postgres/schema.prisma` (identical except provider), `seed.ts`.
- Migrations: `20261030080124_init`, `…082951_add_ephemeral_secrets`, `…091500_phase10_api`, `…094500_phase11_triggers`, `20261105102244_add_live_sessions_and_run_priority` (EMPTY), `20261107000000_add_run_meta`, `20261115174316_admin_team_controls`; Postgres `20261115000000_init`.

### shared/ (36 files + normalize/ + examples/)
- Contracts: `definition.ts`, `recorder-core.ts`, `recorder-merge.ts`, `recorder-capture.ts`, `fields.ts`, `outputs.ts`, `queue.ts`, `team-limits.ts`, `triggers.ts`, `webhook.ts`, `recipes.ts`, `network.ts`, `dom-snapshot.ts`, `json.ts`, `auth.ts`, `redact.ts`, `secrets.ts`, `db.ts`.
- Matching/normalization: `api-values.ts`, `api-fields.ts`, `api-match.ts`, `api-extract.ts`, `heal-score.ts`, `obstructions.ts`, `normalize/{types,dictionary,keys,value,output,index}.ts`.
- Tests: `api-extract`, `api-match`, `api-pipeline`, `criticality`, `definition`, `fields`, `heal-score`, `obstructions`, `outputs`, `recorder-capture`, `recorder-merge`, `secrets`, `normalize`.
- Examples: `example-{extract,login,screenshot}.json`.

### worker/
- `index.ts` (poll/claim/process/bootstrap/shutdown), `scheduler.ts`, `run-file.ts`.
- `browser/launch.ts` — persistent profile or plain Chromium + stealth + adblock.
- `network/collector.ts` (+test) — JSON response capture + `matchesApi/find/waitForApiMatch`.
- `recorder/`: `server.ts` (127.0.0.1:4001), `session.ts`, `script.ts`, `infer.ts`, `sections.ts`, `toolbar.ts`, `api-capture.ts`, `auto-dismiss.ts`.
- `runner/`: `index.ts`, `steps.ts`, `types.ts`, `selectors.ts`, `heal.ts`, `settle.ts`, `structured.ts`, `api.ts`, `blocked.ts`, `obstruction.ts` + `obstruction-{types,find,helpers,actions,human}.ts`, `page-eval.ts`.
- Empty: `worker/live/engine/`.

### src/
- `proxy.ts` (dashboard middleware; exports `proxy`), `app/layout.tsx`, `app/page.tsx`, `app/live/page.tsx`, `(auth)/login|register`, `dashboard/*`.
- `app/api/`: `artifacts/[artifactId]`, `demo/products`, `v1/automations/[id]/runs`, `v1/runs/[id]`, `v1/runs/[id]/cancel`.
- `components/`: account, admin, api, auth, automations, brand, dashboard, live, marketing, runs, ui.
- `lib/`: session/auth/actions, ownership, api-keys + api-auth + api-run, automation/output/trigger/webhook actions, upload, format, `live/{session,dom-extract,inject,scramjet,failure}.ts`.

### live/, public/, scripts/
- `live/wisp-server.ts` (SSRF-hardened Wisp), `live/wisp-js.d.ts`.
- `public/live/sw.js` (Scramjet SW + network tee), `public/live-worker.js`, `public/live-libcurl.mjs`, `public/live/vendor/**` (generated), `public/demo-*.html`.
- `scripts/`: `build-live`, `enqueue-test`, `fetch-adblock-lists`, `gen-key`, `local-proxy.mjs`, `local-tls.mjs`, `sim-build.mjs`, `smoke-runner`, `smoke-obstructions`.

---

## 2. Abstractions map (reuse, do not duplicate)

| Abstraction | Exposes | Callers | Verdict |
|---|---|---|---|
| `shared/definition.ts` | `Step`/`stepSchema`, `Selector`, `Field`, `Settings`, `parseDefinition`, `validateFieldReferences`, `stepCriticality`, `ExtractField` | runner, recorder, src/lib, components, scripts | Canonical contract — extend only |
| `shared/recorder-core.ts` | `RecorderCore`, `eventSchema` | worker recorder session, live session | Reuse for all recording |
| `shared/recorder-capture.ts` | `CapturePayload`, `buildCaptureStep`, `buildApiCaptureStep` | worker api-capture, live session | Reuse capture→step |
| `shared/api-{values,fields,match,extract}.ts` | scoring/alignment/joinKey/shape | recorder api-capture, live session, runner/api | Reuse source resolution |
| `shared/normalize/*` | `buildPlan`, `normalizeWithPlan`, `buildOutputMeta`, `canonicalKey` | runner/api, recorder, live session | Reuse output schema |
| `shared/heal-score.ts` + `runner/heal.ts` | `scoreCandidate`, `chooseCandidate`, `healLocator` | selectors | Layer-1 healer base |
| `shared/obstructions.ts` + `runner/obstruction*` | overlay/challenge catalogs, `dismissObstructions` | runner, live failure | blockerHandler base |
| `runner/steps.ts` + `selectors.ts` + `settle.ts` | `executeStep`, `resolveLocator`, `settle*` | runner | executor base |
| `recorder/infer.ts` + `sections.ts` + `dom-snapshot.ts` | table/section/DOM inference | toolbar, api-capture, live | tableDetector base |
| `shared/secrets.ts`, `redact.ts` | AES-256-GCM, `redactSecrets` | worker, runner, src/lib | reuse; extend masking |
| `shared/team-limits.ts`, `queue.ts`, `db.ts` | gating, `enqueueRun`, prisma | worker, routes | reuse; add priority/quotas |
| `shared/webhook.ts`, `triggers.ts` | HMAC webhook, cron | worker | reuse |

### Duplicate implementations to consolidate (never copy further)
- Structured extraction: `worker/runner/structured.ts` vs `src/lib/live/dom-extract.ts`.
- Selector resolution: `runner/selectors.ts` vs `live/dom-extract.findElementBySelectors` vs `runner/heal.ts`.
- Key slugging: `api-values.normalizeKey`, `fields.normalizeFieldKey`, `outputs.normalizeOutputKey`, `recorder-core.fieldKeyBase`, `infer.ts`, `heal-score`, `obstructions.normalizeLabel`.
- Unique-key suffix loops (7 copies); Jaccard (2); redaction (2).

---

## 3. Live-session flow

Two paths:

**A. Workspace recorder (worker/headful Chromium).** `/dashboard/automations/create` →
`RecorderPanel` (only when `LIVE_RECORDER==="false"`) → `POST 127.0.0.1:4001/sessions`
→ `RecorderSession.start()` launches headful Chromium, `exposeBinding`
`__thinklesslyRecord/Capture/Remove`, injects `script.ts` (+ `infer/sections/toolbar`).
Events → `RecorderCore` → steps, merged by `mergeRecordedStep` (one value step per
element; credentials never downgraded), cap 250. WS `…/sessions/:id/ws` + 1.5 s GET
fallback. Stop → `autoPayloadFields` → client builds
`{version:1,startUrl,fields,steps,settings:{stepTimeoutMs:15000,runTimeoutMs:300000,allowHumanHelp:true}}`
→ `importAutomationAction`.

**B. `/live` (current, in-browser Scramjet).** `LiveRecorder` loads scramjet+baremux,
registers `/live/` SW (probe `thinklessly-sw-2`), configures Wisp transport, creates the
frame, `injectRecorder()` into the same-origin proxied iframe. Bridge forwards
`__thinklesslyRecord/Capture/Remove` via `parent.postMessage`; `LiveRecorderSession`
feeds the same `RecorderCore`. `auto-dismiss.ts` closes benign overlays flagged
`__thinklesslyObstructionDismissing`. End → `RecorderReview` + `LiveSaveForm` → same
`importAutomationAction`. Wisp rejects non-public targets unless `WISP_ALLOW_PRIVATE`.

**Toolbar/picker/tracker.** `toolbar.ts` closed shadow DOM host `[data-thinklessly-ui]`;
pick mode sends `{payload,selectionId}`: single → `{kind:"single",element,attribute:"text"}`,
structured → `{kind:"structured",container,root:__thinklesslyInferAuto}`. Selections are
sent immediately on add; "Done" only clears local state. Tracker (`script.ts`) uses
capture-phase click/input/change/keydown/focusout, `selectorsFor` order
`testid → #id → label → placeholder → role+name → text → css-path`, 400 ms debounced
input flush, password blanked + `secret:true`.

**Exact step JSON** (discriminated on `type`): `goto{url}` · `click{selectors,identity,criticality}`
· `fill{selectors,value:{mode:literal|field},secret}` · `select{selectors,value}` ·
`check{selectors,checked}` · `upload{selectors,fieldKey}` · `press{selectors?,key}` ·
`wait{kind:ms|selector|url|networkIdle,value}` · `extract{selectors,attribute,outputKey}` ·
`extractStructured{selectors,root}` · `extractApi{outputKey,request,match,path,shape,keySource,flatten,fields,limit,container?,fallback?,outputSchema?}`
· `screenshot{name,fullPage}` · `assert{kind,selectors?,value?}`. Common: `id,enabled,label?,timeoutMs?,optional,criticality?,identity?`.

---

## 4. Run flow

- **API** `POST /api/v1/automations/:id/runs`: `authenticateApiKey` (Bearer/x-api-key →
  sha256 keyHash → `getTeamControls`) → `prepareApiRun` (validate inputs vs definition,
  encrypt ephemeral secrets, reject file inputs) → idempotency (`Idempotency-Key` unique
  per team) → `enqueueRun` → `{run}` **200 if terminal else 202**. `GET /api/v1/runs/:id`
  (`?wait=0..30`, DB poll 500 ms), `POST …/cancel`.
- **Worker** `index.ts`: poll every `WORKER_POLL_MS` (1 s); `claimNextRun` =
  `findFirst status=QUEUED & scheduledAt<=now & automationId notIn active` → atomic
  `updateMany(QUEUED→RUNNING)`; concurrency `WORKER_CONCURRENCY` (2). `runAutomation`
  opens the browser, loops enabled steps, per step `dismissObstructions`, one
  obstruction retry, `stepCriticality` (required fails; preferred/optional skip),
  `detectBlocked` → `NEEDS_HUMAN`. Results → `outputs`+`meta` (JSON strings), `RunLog`
  rows (redacted), `RunArtifact`, `error`, terminal status, `ephemeralSecrets=null`;
  `void sendRunWebhook`.
- **Browser lifecycle:** `openBrowser` → persistent profile `data/profiles/<automationId>`
  (or plain Chromium) + stealth + adblock; `finally { session.close() }`. On boot
  `recoverStaleRuns` marks RUNNING→FAILED ("worker restarted").

---

## 5. Data model

`User`, `Team` (status/plan/limits/allow* /webhook*), `Membership` (role),
`Automation` (`currentVersionId`, `draftDefinition`), `AutomationVersion` (immutable
`versionNumber`+`definition`), `Secret` (encryptedValue/iv/authTag, unique
`[automationId,fieldKey]`), `Trigger` (CRON/DELAY), `Run` (status/triggerSource/
idempotencyKey/inputs/ephemeralSecrets/outputs/meta/error/timestamps), `RunLog`,
`RunArtifact`, `ApiKey`. Indexes include `Run(status,scheduledAt)`, `Run(teamId)`,
`Run(automationId)`, `Run(versionId)`. No queue/job table, no `agent_decisions`, no
priority/lease, no rate-limit table.

---

## 6. Step types and target resolution

`goto` (`page.goto`); `click/fill/select/check/press/upload` via `resolveLocator`
(`getByTestId|getByRole|getByLabel|getByPlaceholder|getByText|locator(css/xpath)`,
sequential `waitFor visible`, then `healLocator`); `wait` (ms/selector/url/networkIdle);
`extract` (text/value/attr); `extractStructured` (recursive `ExtractField`, `header`/
`column`); `extractApi` (passive observed → replay `fetch credentials:include` → DOM
fallback, then `shapeApiBody`+`normalizeWithPlan`); `screenshot`; `assert` (visible/text/url).
Healing: `shared/heal-score.ts` scores visible interactive candidates against recorded
labels/name/id/role; unique confident winner only (0.5 click / 0.6 others, margin 0.08).

---

## 7. Performance findings

**PENDING VM (measured):** time per step, browser-launch cost, memory per context, slow
queries, unclosed contexts. Harness: `scripts/profile-run.ts` (added in build step 1).
Until run on the VM these are static, evidence-backed findings only — no guessed numbers.

**Step 1 measured on the dev machine (win32 x64, 8 cores — NOT the ARM VM).**
`scripts/profile-run.ts` against a local 20-row table (goto → click → extract):
- Browser launch (cold): ~128 ms.
- Non-shared runs: 867 ms / 828 ms; steps goto 332/250 ms, click 220/282 ms, extract 35/36 ms.
- Shared browser (`--shared`): 889 / 715 / 694 ms; process RSS ~169–190 MB.
- Takeaway: per-run win is modest on a warm dev box; the real win is one Chromium for
  many concurrent runs (memory + launch) and must be confirmed by the VM load test.
  Shared mode is opt-in (`WORKER_SHARED_BROWSER=true`) and preserves login via
  per-profile `storageState`.

Static findings:
1. **No shared browser across API runs** — `launchPersistentContext` per run
   (`worker/browser/launch.ts:81`); full browser boot per run.
2. **Per-step obstruction scan** — up to 5 passes × ≤6 frames × selectors +
   3×3 `elementsFromPoint` grid (`runner/obstruction*.ts`) before every step.
3. **Fixed waits that add up** — `settle.ts` (≤1200 ms quiet + 120 ms; nav clamp
   1000–15000); obstruction (180/220/200/250/400/500/1500 ms); collector poll 100 ms;
   recorder stop 250 ms.
4. **Sequential selector resolution** — `resolveLocator` waits `clamp(timeout/N,500,2500)`
   per selector in sequence.
5. **Log write per line** — `prisma.runLog.create` per log message.
6. **Redundant validation** — `validateFieldReferences` at enqueue and run start.
7. **Webhook backoff** fixed 1 s/2 s, fire-and-forget (`shared/webhook.ts`).
8. **Duplicated core logic** (structured extraction/selectors) risks drift.

---

## 8. Reliability findings

- **No run-level retry/backoff** (only per-step obstruction retry).
- **`recoverStaleRuns` marks all RUNNING → FAILED on any worker boot**
  (`worker/index.ts:209`) — unsafe with >1 worker; no lease/heartbeat.
- **`activeAutomations` is in-memory only** — no cross-process protection.
- **Swallowed errors**: `page-eval.ts`, `obstruction-human.ts`, `collector.ts`,
  `sections.ts` (silent no-op if `infer.ts` isn't loaded first).
- **No API rate limit / per-user queue cap.**
- **Selector fragility**: no fallback for ambiguous cases beyond rules healing.
- **Uploads**: size+path-safe but no type allow-list; referenced by absolute path.
- **Committed admin password** in `.env.example` / seed fallback.
- **`prepareApiRun` does not pre-check the daily counter** (only `assertRunAllowed`).

---

## 9. Dead code / duplication / risky areas

- Empty migration `20261105102244_add_live_sessions_and_run_priority`.
- Unused exports: `isSkippableStep`, `isValidCron`, `teamFeatureEnabled`,
  `canonicalKeys`, `stableType`, `isJsonMime`, `humanizeKey`,
  `NetworkCollector.latestTimestamp`, `CHALLENGE_HINT_SELECTORS`.
- Dead components: `FillFieldsPanel`, `RecipePicker`, several `ui/*`, `format.statusClasses`.
- Duplication list in §2. Stale `.env` keys (`LIVE_*`, `PROXY_ALLOWED_ORIGINS`);
  `WORKER_HEADLESS` default mismatch; `README` inaccurate.
- Risky: live SW broadcasts parsed response bodies (possible PII) into page memory.

---

## 10. VM resource usage

**PENDING VM.** Commands to capture:
```
nproc; free -h; cat /proc/meminfo | head
ss -ltnp            # 3000/3010/4001/4002/8080(llama)
```
Current deployment: **none** (no Docker/Caddy/systemd; `deploy/` empty). Only local
`sim:*` scripts (Next :3010, Wisp :4002, recorder :4001, HTTPS proxy :8443).
Target (per PLAN): 2 OCPU / 12 GB, ~3.5–5.5 GB peak with the model.
Dev-machine reference only: win32 x64, `nproc=8`, worker RSS ~170–190 MB for a short run.
The ARM VM numbers must be captured with the commands above before trusting the budget.