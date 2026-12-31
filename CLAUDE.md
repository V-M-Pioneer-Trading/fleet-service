# CLAUDE.md — fleet-service

Contributor and agent notes. The README explains what the service is and why;
this file is the stuff you need to change it without breaking something.

## Commands

| Command | What it does |
|---|---|
| `npm ci` | Install exactly what the lockfile pins |
| `npm run build` | `tsoa spec-and-routes` → `src/generated/`, then `tsc` → `dist/` |
| `npm start` | `node dist/server.js`. Needs a build first |
| `npm run dev` | build + start |
| `npm test` | `pretest` runs tsoa codegen, then jest |
| `npm run lint` | Shared ESLint config (`@v-m-pioneer-trading/eslint-config`, meta#105), type-aware, `--max-warnings 0`. Needs `src/generated/` to exist. Fix violations; an `eslint-disable` needs a `-- reason`. Bump the config: `npm install --save-dev <new release tarball URL>`, commit `package.json` + lockfile |
| `npx tsc --noEmit` | Typecheck alone. Needs `src/generated/` to exist |
| `npx jest path/to/file.test.ts` | One suite. Skips codegen, so run `npm test` at least once first |
| `docker compose up --build` | Needs `AUTH_INTROSPECTION_SECRET` exported and a reachable auth-service (`AUTH_INTROSPECTION_URL`, default host port 3005) |

`src/generated/` is gitignored and regenerated from the controllers. Never edit
it, never import from it outside `server.ts`.

## Module map

| File | Owns | Depends on |
|---|---|---|
| `src/server.ts` | App construction (`secured()`), middleware order, the guard on the generated router's mount, the error contract, process bootstrap and shutdown | `config`, `auth`, `generated/routes`, `spacetraders/errors`, the introspection package |
| `src/config.ts` | Env parsing and validation (the introspection vars are read by the package's `loadIntrospectionConfig()`) | nothing |
| `src/handControl.ts` | The autopilot gate: `requireHandControl(req, ship)`, the verdict read from automation-service (`fetchVerdict`), the 409/503 refusal | `config`, the package's `kindOf` |
| `src/label.ts` | The work label (meta#474): `readLabel(req)` validates the `X-Work-*` headers and returns them for the copy forward | `spacetraders/errors` |
| `src/auth.ts` | `SCOPE_FLEET_CONTROL` and `fleetRequirement`, the per-method policy. No verification | the package's types only |
| `src/spacetraders/client.ts` | The single outbound path to st-gateway: path encoding, `Bearer` construction, priority, timeout, and the relay of the gateway's status, message and pacing headers | `config`, `./errors` |
| `src/spacetraders/errors.ts` | `UpstreamError` and `FORWARDED_HEADERS` — the pacing headers relayed from st-gateway, in the same order and casing it sends them | nothing |
| `src/spacetraders/types.ts` | Request-body shapes tsoa validates against (closed), and the open per-route response shapes that only feed the spec | nothing |
| `src/controllers/*.controller.ts` | Route declarations. `requireHandControl` first on every route that acts on one ship, then one `spaceTradersRequest` call | `handControl`, `spacetraders/client`, `spacetraders/types`, (contracts only) `config` |
| `src/testSupport/*` | Opaque test tokens and the center's answers for them, an in-process introspector, real HTTP stubs (`stubServers.ts`), `createTestApp` | `auth`, `server` |

### Dependency rules

- Controllers never import `server.ts` — that is the cycle tsoa's codegen would
  otherwise close (`server` → `generated/routes` → controllers).
- Controllers never call `fetch` for SpaceTraders. Every game call goes through
  `spaceTradersRequest`; that is the only place path encoding, the forwarded
  session and the timeout are applied.
- `createApp` takes an `ExpressAuth` as its argument, so a test supplies a stub
  center without touching a different code path. There is no local verifier.
- `testSupport/` is imported only by tests.

## Invariants

Each of these is a rule you can catch a violation of by reading a diff:

1. **No SpaceTraders credential exists in this service.** The inbound `Authorization`
   (a verified Clerk session) is forwarded verbatim to exactly two places:
   st-gateway, so it can derive queue priority (auth-design.md decision 2), and
   agent-service's `deliveries` call and its `/copy` calls (the action forward and the
   cooldown and cargo reads, meta#297), so it can introspect the same token
   (meta#80); and, for the answer of a scan, chart or construction supply only, to navigation-service's
   `/universe/observations` (`spaceTradersObservedAction`, meta#344), which requires
   `fleet:control` on it. The package also sends the bare token to auth-service in a form
   body. Anywhere else, any other `Authorization`, or any `X-Priority`, is a bug.
2. **Logs are safe to read.** No token is ever stored, logged, or put in an
   error message — grep any new `console.*` for token variables before merging.
   Caller-supplied values are `JSON.stringify`'d into log lines and upstream
   bodies are capped at 500 chars, in the client's `upstreamMessage` and in
   `recordDelivery`: a raw newline in a path param otherwise forges a log line,
   and an upstream HTML error page otherwise becomes kilobytes of log per
   request.
3. **Every caller-supplied path segment is `encodeURIComponent`'d** before it
   reaches an outbound URL — in `shipPath`/`contractPath`, and by hand for the
   agent-service URL in `contracts.controller.ts`. Unencoded, a `..` in a ship
   symbol steers the request at a different gateway route.
4. **Every failure leaves the process with a signal.** Nothing swallows an error
   silently. The three deliberate exceptions are `recordDelivery`, the forward to
   the stored copy (`forwardToCopy` in `src/copy.ts`), and the universe forward of a scan, chart or construction supply (`forwardObservation`, same file): all three are best effort, log
   and continue on purpose (the forward logs at most once a minute, and also when
   a 2xx answer has no `data` to forward) — see the README.
5. **Every outbound `fetch` carries `signal: AbortSignal.timeout(...)`.** Node's
   fetch has no default timeout; without one a hung upstream pins the request.
6. **Every response body is `{ error: { message } }` or a passed-through
   SpaceTraders success body.** Nothing returns a bare string under `error`.
7. **The service refuses to start without `AUTH_INTROSPECTION_URL` and
   `AUTH_INTROSPECTION_SECRET`.** Do not add a default, a dev bypass, a "skip auth
   in test" flag, or a fallback to local verification (decision 21).
8. **Reads are GET/HEAD, mutations are everything else.** `fleetRequirement` keys
   on the method, not on a route list (the package presents `HEAD` to it as `GET`), so a new GET route is a read automatically.
   A new route that mutates must not be a GET. The `cors()` `methods` list must
   stay in step with what the router accepts, or a browser refuses a preflight
   for a method the server would have served.

9. **Every route that acts on one ship calls `requireHandControl(req, ship)` first**, after tsoa validation and before any st-gateway call (meta#191); a transfer asks for both ships. The one check ahead of it is `readLabel` on the routes that take a work label: a bad work label is a 400 before the gate is asked. The refusal makes no SpaceTraders request. The failure split is fixed: refused connection, name not found (ENOTFOUND) or 404 allows; timeout, temporary resolver failure (EAI_AGAIN), 5xx or bad body is 503. meta#196's fit parts must call it.

## Critical sequences

**Middleware order in `createApp`** — changing it changes behaviour:

1. `app.set("etag", false)` — before any handler, or the health check degrades
   to a bodyless 304 for a client replaying a stale `If-None-Match`.
2. `express.json()` is not app-level: it sits inside the `/api/fleet/v1` mount, after the guard (item 5). A caller with
   no valid session gets the 401 whatever the body is (meta#199); an authorized one still gets 400 for a malformed
   body and 413 for an oversized one.
3. `cors()`, as a `passthrough()` — must answer preflight before the guard,
   which would 401 an `OPTIONS` request that carries no `Authorization`.
4. Health routes — `ignoreCredentials()` (never `allowPublic()`: that would
   verify a stray bearer and tie health to auth-service), and before the API
   router.
5. `/api/fleet/v1`: `auth.guard(fleetRequirement)`, then `express.json()` (item 2), then the plain router
   `RegisterRoutes` filled. Never `secured()` that router, and never mount it
   without the guard: `secured(app)` refuses the bare mount at startup.
6. Swagger UI — `ignoreCredentials()` on a GET route (not `use`: a POST
   must reach the JSON 404, not a 500 from the declaration).
7. JSON 404 — `notFound()`, after every real mount, or it shadows them.
8. Error handler — last, and the only 4-argument `app.use`.

**Stored copy (meta#297)** — game state is kept by agent-service. After every 2xx
POST or PATCH answer (all ship actions and `deliver`), `src/copy.ts` posts
`{ method, path, body, data, receivedAt }` to `{AGENT_SERVICE_URL}/copy/apply`: awaited,
fixed 2 s deadline, never retried (a transfer's receiving side is a delta and
would apply twice), failures logged at most once a minute and never change the
caller's answer. `GET /ships/{s}/cooldown` and `/cargo` read
`{AGENT_SERVICE_URL}/copy/ships/{s}` and make no game request; agent-service's
503 (with `Retry-After`), 404 and 401 are relayed like gateway errors. No route of
this service reads from the game.

**Work label (meta#474)** — the nine routes that move credits (`refuel`, `jump`, `repair`, `scrap`, `chart`, `mounts/*`, `modules/*`) and the five that move cargo (`extract`, `extract/survey`, `siphon`, `transfer`, `refine`; meta#567) read `X-Work-Kind`, `X-Work-Cycle`, optionally `X-Work-Contract`, the route of the work in `X-Work-From`, `X-Work-To`, `X-Work-Good` (meta#492) and the role in it in `X-Work-Role` (meta#567: `extracts` or `hauls`, passed on unchecked like the kind), each optional on its own, with `readLabel`, before the hand-control check, and send them unchanged as headers on `/copy/apply` only: never in its envelope, never to st-gateway or navigation-service. The rules (1-64 printable ASCII 0x20-0x7E, sent once, kind and cycle together, the others only with them, else 400) are agent-service's and must stay identical; agent-service does not read `X-Work-Role` yet and ignores it. Every other route ignores the headers. CORS does not allow them.

**Universe forward (meta#344)** — only `scan/systems`, `scan/waypoints`, `chart` and `construction/supply` call `spaceTradersObservedAction` (kind `construction-supply`; its game call is `POST /systems/{s}/waypoints/{w}/construction/supply` with `{ shipSymbol, tradeSymbol, units }`, the ship from the path, the same object going to `/copy/apply`; a supply is never sent twice, and after a failed one nothing is forwarded): the action as above (game call, copy forward), then `POST {NAVIGATION_SERVICE_URL}/universe/observations` with `{ kind, data, receivedAt }` and the caller's `Authorization`. Awaited, fixed 2 s deadline (`OBSERVATION_TIMEOUT_MS`), never retried, own once-a-minute log line, never changes the answer. Never inside `spaceTradersAction`: every other action sends navigation-service nothing. `GET .../repair` and `.../scrap` are game reads that answer 403 without `fleet:control` (`requireFleetControl`) before any game call; the GET tier alone would let any session spend the shared budget.

**Contract delivery** — SpaceTraders first, agent-service second (with the
caller's `Authorization`), always in that order. The game call is the one that can fail meaningfully; recording a delivery
that never happened is worse than losing one that did.

**Startup** — `loadIntrospectionConfig()` before `createApp`, so a missing
variable kills the process before a port is bound and a health check can pass.

**Shutdown** — `server.close()`, then `closeIdleConnections()`, then an unref'd
force-exit timer. All three are needed: `close()` alone waits on keep-alive
sockets, and a request stuck on a slow upstream can hold it past the
orchestrator's SIGKILL grace period, so the clean exit never happens. Signals
are bound with `process.once` so a second SIGTERM terminates rather than
restarting the timer. This block lives under `require.main === module` and is
**not reachable from the test harness** — changes to it are verified by reading.

## Public surface

Things outside this repo depend on. Changing any of them is a coordinated change.

| Identifier | Consumer | Note |
|---|---|---|
| `/api/fleet/v1/*` route paths | command-interface, automation-service | Also the CloudFront path pattern in production |
| `/health`, `/api/fleet/health` | compose healthcheck, ALB/CloudFront | Both must stay; production only routes the prefixed one |
| `Authorization` forwarded verbatim to st-gateway | st-gateway's priority derivation | A human session lands in the interactive lane; automation-service's M2M token in background |
| `fleet:control` scope string | Clerk JWT templates | Defined once in `src/auth.ts` as `SCOPE_FLEET_CONTROL` |
| `{ error: { message } }` body (optional `code` on the gate's refusals) | command-interface error rendering | Uniform since the error-contract change; 400s add `error.fields` |
| `POST {AGENT_SERVICE_URL}/contracts/{id}/deliveries` with `{ shipSymbol, tradeSymbol, units }` and the caller's `Authorization` | agent-service | Outbound contract this service must keep sending; agent-service requires `fleet:control` on it from meta#80 step 6 |
| `X-Work-Kind`, `X-Work-Cycle`, `X-Work-Contract`, `X-Work-From`, `X-Work-To`, `X-Work-Good`, `X-Work-Role` | automation-service (sends them, meta#476; the role not yet, meta#567), agent-service (receives them on `/copy/apply`; reads the role from a later change) | Same rules and 400 as agent-service |
| `GET {AUTOMATION_SERVICE_URL}/autopilot/ships/{ship}/hand-control` → `{ allowed, reason }` | automation-service | Outbound; the gate's only source (meta#191). Default URL matches production host networking, so no infra env |
| `409 ship_on_autopilot` / `503 autopilot_state_unavailable` on gated routes | command-interface | `{ error: { code, message } }`; the first carries automation-service's reason |
| `AUTH_INTROSPECTION_URL` / `AUTH_INTROSPECTION_SECRET` | infrastructure `fleet-service/main.tf` | Apply the stack before deploying an image that needs them |
| `ghcr.io/v-m-pioneer-trading/fleet-service` | SSM bootstrap document `fleet-service-bootstrap-i-011b6b82a9072a385` | Image name is wired into the deploy |

## Domain facts not obvious from the code

- **st-gateway is not optional.** SpaceTraders rate-limits per agent token
  across every service in the fleet, so a direct call from here would spend
  budget the gateway is accounting for. There is deliberately no
  `SPACETRADERS_BASE_URL`.
- **Priority is a two-value ladder, not a number.** st-gateway understands
  `interactive` and `background`. Anything else, including a missing header,
  becomes `background` — a malformed header must never jump the queue ahead of
  the browser.
- **SpaceTraders errors are `{ error: { message, code } }`.** The client lifts
  `message` out; `code` is dropped, deliberately and across all three gateway
  clients — it cannot be relayed as a field through agent-service's plain text
  or navigation-service's `ProblemDetail`, and the gateway's own errors carry
  none. See meta's `docs/design/upstream-errors.md`.
- **`extract` and `extract/survey` are separate upstream endpoints.** The first
  takes an optional survey in the body; the second takes a `Survey` as the
  whole body. Both exist because SpaceTraders has both.
- **auth-service verifies; this service asks.** The package is installed from a
  GitHub Release tarball URL pinned by integrity hash in the lockfile, so the
  Docker build needs no git and no token. Upgrade by installing the new URL.

## Testing

- `supertest` against `createTestApp()` — the real app and the package's real
  adapter over an in-process introspector (`testSupport/authTokens.ts`); tokens
  are opaque strings. `introspectionWiring.test.ts` instead uses real HTTP
  stubs (`stubServers.ts`) and never mocks `fetch`: the package calls the
  center through `global.fetch`, so a fetch mock would swallow center calls.
- `global.fetch` is replaced per test and restored in `afterEach`. **A test that
  mocks `fetch` without restoring it poisons every later test in the file** —
  this is the flake pattern to watch for. Keep the
  `afterEach(() => { global.fetch = originalFetch; })` in any new suite.
- A test that asserts on log output must `jest.spyOn(console, "error")` and
  restore it; `jest.restoreAllMocks()` in `afterEach` covers this.
- `config.test.ts` is the faster harness level: config validation happens before
  any request exists, so it `jest.resetModules()` and re-`require`s the module
  instead of going through HTTP. Restore `process.env` in `afterAll` — Jest
  isolates module registries per file but not the process environment within one.
- **A `fetch` mock must look like a `Response`.** Three suites stubbed
  `{ ok, status, text }` and nothing else; the client now reads `res.headers`
  too, so each of them threw a `TypeError` that surfaced as a 500 and looked
  like a routing bug. Include `headers: new Headers()`.
- `__tests__/writeRefusal.test.ts` builds every mutating route from the committed `openapi.json` and asserts 401 (no header, malformed or oversized body, bad token) with `global.fetch`, the counting fake of st-gateway and agent-service, never called (meta#199).
- `__tests__/gatewayErrorConformance.test.ts` drives the shared upstream-error
  contract, one case per condition, from `testSupport/gateway-errors.json` — a
  **verbatim copy** of `meta/fixtures/gateway-errors.json`. Change meta first,
  then re-copy, or the copy is just a local opinion. Unknown assertion keys fail
  the case rather than being skipped, so a copy that falls behind says so
  instead of quietly checking less. `resolveJsonModule` puts the fixture in
  `dist/` beside the compiled tests; nothing at runtime imports it.
- Suite is currently 14 files / 453 tests and has no known flakes; it was run 5×
  clean at the last change. If you see an intermittent failure, suspect an
  unrestored `fetch` mock first.
- No test reaches beyond localhost. If a new test would, mock `fetch` or use a
  local stub instead.

## Extending

- **New ship action that moves credits or cargo of a route**: also call `readLabel(req)` before `requireHandControl`, declare the seven `@Header` parameters and pass the label to `spaceTradersAction`.
- **New ship action**: add a method to `ShipsController`, one line calling
  `spaceTradersRequest("POST", shipPath(shipSymbol, "<action>"), ...)`. Do not
  build the path inline. Rebuild so tsoa regenerates routes and the spec, then
  add the route to the README's API table.
- **New route**: give it a typed `<Action>Response` interface in `spacetraders/types.ts`
  (open, `[key: string]: unknown`) and add it to the hard-coded list in
  `__tests__/openapi.test.ts`, which fails on a free-form success body. Never a
  generic envelope (tsoa emits it closed) and never `@SuccessResponse(204)` (tsoa
  would then answer 204 every time).
- **New request body**: add the interface to `spacetraders/types.ts` and use it
  as the `@Body()` type. `noImplicitAdditionalProperties: "throw-on-extras"` is
  on, so an unexpected field is a 400 — that is intended.
- **New env var**: put it in the `config` object. If it is numeric, use
  `envInt` so it is validated at startup rather than becoming `NaN` at use.
  Then add a row to the README table and, if compose needs it, `docker-compose.yml`.
- **New scope**: define the string in `auth.ts` next to `SCOPE_FLEET_CONTROL`.
  Never write a scope as a literal at a call site.
- **New upstream**: give it a timeout and an `UpstreamError` mapping. Do not add
  a second bare `fetch` call site without both.

---

**Update this file in the same PR as the change it describes.** A module map,
an invariant list and a public-surface table are only worth reading if they are
true; stale ones are worse than none.

## Agent skills (heinzelwerk)

- **Precedence**: for heinzelwerk team work, these pointers override any other agent-skills block in this file.
- **Issue tracker**: GitHub issues, one tracker for the workspace in V-M-Pioneer-Trading/meta. See `docs/agents/heinzelwerk/issue-tracker.md` before creating, reading, or labelling issues.
- **Triage labels**: the five canonical labels, defined in meta only. See `docs/agents/heinzelwerk/triage-labels.md` before applying any label.
- **Domain docs**: multi-context workspace, one context per repo; map in `../meta/GLOSSARY-MAP.md`. Read `docs/agents/heinzelwerk/domain.md` before exploring code or naming anything.
- **Team rules**: read `docs/agents/heinzelwerk/team.md` before any team task.
- **Out of scope**: see `../meta/docs/agents/heinzelwerk/out-of-scope.md` before proposing or triaging discovered work.
- **Repo map**: see `docs/agents/heinzelwerk/repo-map.md` when locating code.
- **Learnings**: read `../meta/docs/agents/heinzelwerk/learnings.md` before starting any task.
- **Sibling paths** (workspace mode only): `../<repo>/…` above is relative to this repo's main checkout, i.e. the workspace folder. From a task worktree (`.claude/worktrees/<x>`), resolve it as `$(cd "$(git rev-parse --git-common-dir)/../.." && pwd)/<repo>/…`.
