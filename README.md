# Fleet Service

**This service holds no credentials and no state.** It is a thin, authenticated
seam between the browser (and the autopilot) and the SpaceTraders game API:
it asks auth-service *who is asking*, then forwards the ship action
through `st-gateway`, which supplies the game credential itself. Everything
else follows from that.

One credential travels on every request:

| Header | What it is | Who checks it |
|---|---|---|
| `Authorization: Bearer <jwt>` | Clerk session — a human operator, or automation-service's machine identity | auth-service, the only verifier (auth-design.md decision 21), which this service asks per request; then forwarded verbatim to st-gateway (queue priority), to agent-service (the `/copy` calls: the forward of every action's answer, and the cooldown and cargo reads; the delivery record) and, for a scan, chart or construction supply answer only, to navigation-service (the universe forward) |

No SpaceTraders token passes through here. st-gateway holds the only copy and
injects it on every upstream call (auth-design.md decision 5), so a stolen
Clerk session is the only thing that could drive the fleet — and it is
short-lived, revocable, and never a game credential. The `X-SpaceTraders-Token`
header of decision 18 is gone; a stale caller still sending it is ignored, not
rejected.

Ship/cargo purchases and cargo sells deliberately live in `agent-service`, not
here — those are the actions that move credits, and agent-service owns the
resulting transaction history.

## Architecture

```mermaid
flowchart LR
  browser["command-interface<br/>browser UI"]
  autopilot["automation-service<br/>autopilot"]
  center["auth-service<br/>POST /auth/v1/introspect"]
  fleet["fleet-service<br/>this service"]
  gateway["st-gateway<br/>shared rate budget"]
  st["SpaceTraders API"]
  agent["agent-service<br/>contract history,<br/>stored copy of the game state"]

  browser -->|"Clerk session (human)"| fleet
  autopilot -->|"Clerk M2M token (machine)"| fleet
  fleet -->|"token, per credentialed request"| center
  fleet -->|"/proxy/*, session forwarded<br/>→ interactive or background lane"| gateway
  gateway --> st
  fleet -->|"record delivery and forward each action answer<br/>(best effort, 2 s), session forwarded"| agent
  fleet -->|"cooldown and cargo read from the copy<br/>(never reach st-gateway)"| agent
```

It stores nothing. There is no database, no cache, no in-memory session — a
restart loses nothing and any number of instances can run behind a load
balancer.

## Request flow

Every API request takes the same path. The only branch is which credential
check applies, and that is decided by the HTTP method alone.

```mermaid
flowchart TD
  req["Request to /api/fleet/v1/*"] --> cors["CORS"]
  cors --> method{"read or mutation?"}
  method -->|"GET or HEAD"| session["active session"]
  method -->|"POST or PATCH"| scope["active session<br/>carrying fleet:control"]
  session -->|"no or bad token"| e401["401"]
  scope -->|"no or bad token"| e401
  scope -->|"scope missing"| e403["403"]
  session -->|"auth-service unavailable"| e503["503"]
  scope -->|"auth-service unavailable"| e503
  session --> body["JSON body parse"]
  body -->|"malformed 400, oversized 413"| e400["400 / 413"]
  body --> route["tsoa route + body validation"]
  scope --> body
  route --> upstream["st-gateway /proxy<br/>(cooldown and cargo: agent-service /copy/ships)"]
  upstream -->|"2xx JSON"| ok["200, body passed through"]
  upstream -->|"game error"| passthru["upstream status,<br/>upstream message"]
  upstream -->|"non-JSON 2xx"| e502["502"]
  upstream -->|"unreachable or timeout"| e504["504"]
```

Reads need only a signed-in operator, not a scope: cooldown and cargo are facts
about the one account the fleet plays, so they are not anonymous (decision 3),
but they move nothing. `HEAD` counts as a read because Express answers it from
the `GET` handler.

### Authentication

This service verifies nothing itself. For every request that carries an
`Authorization` header, the shared
[`@v-m-pioneer-trading/clerk-client`](https://github.com/V-M-Pioneer-Trading/clerk-client)
package POSTs the token to auth-service (`AUTH_INTROSPECTION_URL`, caller
secret in `X-Introspection-Secret`, 1 s timeout, no retry, no cache) and
compares the answer with the requirement `src/auth.ts` declares for the method.
The exact behaviour is fixed by `meta/fixtures/introspection.json`:

| Situation | Answer | auth-service called |
|---|---|---|
| No `Authorization`, or one that is not exactly `Bearer <token>` (`Bearer`, `Bearer `, `Bearer abc def`), or more than one `Authorization` line on the wire (client 1.1.2 and later count them in `rawHeaders`) | `401 a bearer token is required` | no |
| auth-service says the token is inactive | `401 invalid or expired session` | yes |
| Active, mutation, no `fleet:control` | `403 this action requires a scope this session does not carry` | yes |
| auth-service unreachable, slow, non-2xx, malformed (client 1.1.3 refuses a repeated key at any depth), or refusing our secret | `503 the authentication service could not process this request` | yes |

The health routes and Swagger UI are declared `ignoreCredentials()`: their
`Authorization` header is never read and they never call auth-service, so
they answer the same with no header, a bad one, or auth-service down. The
app is wrapped in the package's `secured()`, so a route added without a
declaration refuses to start; the tsoa-generated router cannot carry
declarations, so the guard sits on its mount instead. Fail-closed is
deliberate: with auth-service down every API route here answers `503`, and
there is no fallback to local verification (decision 21).

## Setup

```bash
npm install
npm run build   # tsoa spec/routes into src/generated, then tsc
npm start
```

`npm run dev` is build + start. `npm test` runs the suite and `npm run lint` lints it with the shared
`@v-m-pioneer-trading/eslint-config` (meta#105; needs the tsoa output from a build or test run). The service listens
on port `3001`; Swagger UI is at http://localhost:3001/api/fleet/swagger.

The service **will not start** without `AUTH_INTROSPECTION_URL` and
`AUTH_INTROSPECTION_SECRET`: it exits naming the missing variable before a port
is bound, rather than coming up healthy and answering `503` to everything.

For Docker: run auth-service locally, export `AUTH_INTROSPECTION_SECRET` to the
value it was started with, and `docker compose up --build`.

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP port. Must be a positive integer; the process refuses to start otherwise |
| `ST_GATEWAY_URL` | `http://localhost:3002` | st-gateway base URL; every SpaceTraders call goes to its `/proxy` path |
| `AGENT_SERVICE_URL` | `http://localhost:8080/api/agent/v1` | agent-service base URL, used to record contract deliveries, to forward every action's answer to the stored copy, and to read cooldown and cargo from it (meta#297) |
| `NAVIGATION_SERVICE_URL` | `http://localhost:8080/api/navigation/v1` | navigation-service base URL, used only to hand it the answer of a scan, chart or construction supply (meta#344, meta#520). Production runs both services on one host, so the default holds there |
| `CORS_ALLOWED_ORIGIN` | `http://localhost:3000` | Frontend origin allowed to call this service |
| `UPSTREAM_TIMEOUT_MS` | `30000` | Deadline for every outbound call. Must be a positive integer |
| `AUTOMATION_SERVICE_URL` | `http://localhost:3003/api/automation/v1` | automation-service base URL, asked before a hand action on a ship (see "Autopilot gate"). Logged at startup |
| `AUTH_INTROSPECTION_URL` | — | **Required.** The full introspection endpoint, used verbatim, e.g. `http://localhost:3005/auth/v1/introspect` in production |
| `AUTH_INTROSPECTION_SECRET` | — | **Required.** Caller secret for that endpoint (SSM `auth-service-introspection-secret`). Never the vault's `AUTH_SERVICE_SHARED_SECRET` |

## API

All routes live under `/api/fleet/v1` and need the `Authorization` header from
the table at the top. Which st-gateway queue the call lands in is derived from
that session by the gateway itself; nothing a caller declares can change it.

| Method | Path | Auth | Body |
|---|---|---|---|
| `POST` | `/ships/{shipSymbol}/orbit` | `fleet:control` | — |
| `POST` | `/ships/{shipSymbol}/dock` | `fleet:control` | — |
| `POST` | `/ships/{shipSymbol}/navigate` | `fleet:control` | `{ waypointSymbol }` |
| `POST` | `/ships/{shipSymbol}/jump` | `fleet:control` | `{ waypointSymbol }` (the destination gate waypoint) |
| `POST` | `/ships/{shipSymbol}/warp` | `fleet:control` | `{ waypointSymbol }` (a waypoint in another system) |
| `POST` | `/ships/{shipSymbol}/extract` | `fleet:control` | optional `{ survey }` |
| `POST` | `/ships/{shipSymbol}/extract/survey` | `fleet:control` | a `Survey` from `/survey` |
| `POST` | `/ships/{shipSymbol}/survey` | `fleet:control` | — |
| `POST` | `/ships/{shipSymbol}/refuel` | `fleet:control` | optional `{ units?, fromCargo? }` |
| `POST` | `/ships/{shipSymbol}/transfer` | `fleet:control` | `{ shipSymbol, tradeSymbol, units }` |
| `POST` | `/ships/{shipSymbol}/jettison` | `fleet:control` | `{ symbol, units }` (`units` ≥ 1; the goods are lost) |
| `POST` | `/ships/{shipSymbol}/construction/supply` | `fleet:control` | `{ waypointSymbol, tradeSymbol, units }` (`units` ≥ 1; the goods leave the hold for the site the ship is at; 201; also handed to navigation-service). After a 5xx or no answer the goods may have been taken: read hold and site again before another try |
| `POST` | `/ships/{shipSymbol}/negotiate/contract` | `fleet:control` | — (answers 201 with the new contract) |
| `POST` | `/ships/{shipSymbol}/siphon` | `fleet:control` | — (needs a siphon mount and a gas processor; the game decides) |
| `POST` | `/ships/{shipSymbol}/refine` | `fleet:control` | `{ produce }` — `IRON`, `COPPER`, `SILVER`, `GOLD`, `ALUMINUM`, `PLATINUM`, `URANITE`, `MERITIUM` or `FUEL` |
| `POST` | `/ships/{shipSymbol}/scan/systems`, `/scan/waypoints` | `fleet:control` | — (also handed to navigation-service, see below) |
| `POST` | `/ships/{shipSymbol}/scan/ships` | `fleet:control` | — |
| `POST` | `/ships/{shipSymbol}/chart` | `fleet:control` | — (also handed to navigation-service, see below) |
| `POST` | `/ships/{shipSymbol}/repair`, `/scrap` | `fleet:control` | — (at a shipyard; a scrap removes the ship) |
| `GET` | `/ships/{shipSymbol}/repair`, `/scrap` | `fleet:control` | — (the price: one game read, so it needs the scope although it is a GET; `403` without it, before any game call; no autopilot gate) |
| `PATCH` | `/ships/{shipSymbol}/nav` | `fleet:control` | `{ flightMode }` — `CRUISE`/`BURN`/`DRIFT`/`STEALTH` |
| `GET` | `/ships/{shipSymbol}/cooldown` | signed-in | — (read from the stored copy, no game request) |
| `GET` | `/ships/{shipSymbol}/cargo` | signed-in | — (read from the stored copy, no game request) |
| `POST` | `/contracts/{contractId}/deliver` | `fleet:control` | `{ shipSymbol, tradeSymbol, units }` |

`GET /health` and `GET /api/fleet/health` need no auth, ignore any
`Authorization` header, and answer
`{"status":"ok"}` with `Cache-Control: no-store`. Both exist because local
compose hits the bare path while production CloudFront only routes paths
matching its configured pattern.

### Work label (meta#474)

A caller may say what an action was for, in the headers `X-Work-Kind` and `X-Work-Cycle` (both or neither) and optionally `X-Work-Contract`, and the route of that work in `X-Work-From`, `X-Work-To` and `X-Work-Good` (meta#492, each optional on its own, only with kind and cycle), on the nine routes that move credits: `refuel`, `jump`, `repair`, `scrap`, `chart`, `mounts/install`, `mounts/remove`, `modules/install`, `modules/remove`, and on the five that move cargo (meta#567): `extract`, `extract/survey`, `siphon`, `transfer`, `refine`. Beside kind and cycle a caller may also send `X-Work-Role`, the ship's role in that work (`extracts` or `hauls`; like the kind it is not checked against a list here). Each is 1 to 64 printable ASCII characters (0x20-0x7E), sent once; HTTP strips spaces at the ends. Anything else is a `400` before the autopilot gate and the game. The strings go unchanged to agent-service with the answer (`/copy/apply`), which stores the label of an action that moved credits in its ledger (the five cargo routes make no ledger entry; agent-service does not read the role yet); they never reach SpaceTraders. No label means the action was made by hand. Other routes ignore the headers. The CORS headers do not allow them, so a browser on another origin cannot send a label.

### Autopilot gate (meta#191)

A ship the autopilot drives refuses hand actions. Before ships `orbit`, `dock`,
`navigate`, `jump`, `warp`, `extract`, `extract/survey`, `survey`, `refuel`, `PATCH nav`,
`transfer` (source and target ship), `jettison`, `construction/supply`, `negotiate/contract`, `siphon`, `refine`, `scan/*`, `chart`, `repair`, `scrap` and contracts `deliver` (the ship in the
body), an operator call asks automation-service
`GET {AUTOMATION_SERVICE_URL}/autopilot/ships/{ship}/hand-control` (fixed 2 s
timeout). automation-service owns the rule; this service only enforces it.
A machine token (the autopilot's own calls) is never gated. Cooldown and cargo
reads are not gated.

| Answer | Result |
|---|---|
| `allowed: false` | **409** `{ error: { code: "ship_on_autopilot", message } }` (the message is automation-service's reason); no st-gateway call, and a refused deliver records nothing |
| connection refused, name not found (`ENOTFOUND`: on a docker network a stopped or removed container has no name), or 404 | allowed (automation-service sends no orders); a warning at most once a minute |
| timeout (resolving, connecting or answering), temporary resolver failure (`EAI_AGAIN`), other network error, 5xx, unreadable body | **503** `{ error: { code: "autopilot_state_unavailable", message } }`; the ship was not acted on |

A wrong host name in `AUTOMATION_SERVICE_URL` does not resolve either, so it opens the gate; the warning is the only sign.

### Universe forward (meta#344)

After a scan of systems or waypoints, a chart, or a construction supply answers 2xx, this service also posts `{ kind, data, receivedAt }` to `{NAVIGATION_SERVICE_URL}/universe/observations` with the caller's `Authorization`, so the map gains from it. Best effort like the stored copy: awaited, fixed 2 s deadline, never retried, a failure logged at most once a minute and never changing the answer. No other action talks to navigation-service, and `scan/ships` has nothing to store.

### Contract delivery

The one route that talks to two upstreams, and the one place a failure is
deliberately swallowed:

```mermaid
sequenceDiagram
  participant C as Caller
  participant F as fleet-service
  participant G as st-gateway
  participant A as agent-service

  C->>F: POST /contracts/{id}/deliver
  F->>G: POST /my/contracts/{id}/deliver
  G-->>F: 200 delivery result
  F->>A: POST /copy/apply (2 s cap, no retry)
  A-->>F: 204, or an error that is only logged
  F->>A: POST /contracts/{id}/deliveries
  alt agent-service answers
    A-->>F: 200
  else fails, times out, or rejects
    A--xF: error, logged only
  end
  F-->>C: 200 delivery result
```

The forward to `/copy/apply` (meta#297) is the same kind of call: it follows every
2xx action answer, is never retried (a transfer's receiving side is a delta), and
never changes the caller's answer. A blackholed agent-service adds up to 2 s to
every action (no circuit breaker, by design). agent-service must be deployed
before this image: until it is, the forward answers 404 and is logged, and
cooldown and cargo answer 404.

The cargo is gone from the ship either way — there is nothing to roll back, and
losing a history row should not report a successful gameplay action as failed.
The cost is stated plainly under known limitations.

### Errors

Every failure answers with the same shape SpaceTraders itself uses, so a caller
has exactly one thing to read:

```json
{ "error": { "message": "Ship is not currently docked." } }
```

Validation failures add `error.fields`.

| Status | Means |
|---|---|
| `400` | Malformed JSON body, missing/invalid header or body field |
| `401` | No usable `Bearer` credential, or one auth-service reports inactive (expired, forged, wrong issuer) |
| `403` | Valid session without `fleet:control` on a mutating route |
| `4xx`/`5xx` from st-gateway | Relayed with its own status and message, and with its `Retry-After` / `X-RateLimit-*` headers. That covers the game's refusals, `429` when the shared rate budget is spent, and `503 SpaceTraders credential not configured` when auth-service holds no agent token |
| `404` | Unknown route |
| `4xx`/`5xx` from agent-service on cooldown and cargo | Relayed with its own status and message (its 401, 403, 404, and 503 while no copy exists) and with its `Retry-After` |
| `502` | st-gateway, or agent-service on cooldown and cargo, answered 2xx with something that is not JSON, or answered a ship without the field asked for |
| `504` | st-gateway, or agent-service on cooldown and cargo, unreachable or slower than `UPSTREAM_TIMEOUT_MS` |
| `503` `the authentication service could not process this request` | auth-service could not answer; nothing was attempted |
| `500` | A genuine fault here — logged with a stack; nothing else returns it |

The relayed row is st-gateway's verdict, not this service's. It is the only party
that talked to SpaceTraders and the only one that can see whether a credential
exists, so re-deciding its answer here would be a guess overwriting a fact. The
rule and its conformance cases are
[specified in meta](https://github.com/V-M-Pioneer-Trading/meta/blob/main/docs/design/upstream-errors.md);
this service was already closest to it, and what it was still dropping were the
pacing headers the gateway forwards so a caller can back off.

A `401` never says *why* (expired vs. bad signature vs. wrong issuer), and a
`403` never names the scope: the first is a probing oracle, the second
advertises what to steal.

## OpenAPI spec

The API spec is committed at `openapi.json` in the repo root. Regenerate it with `npm run openapi` (no server, database or network needed) and commit the result. CI runs the same command and fails if `openapi.json` differs from what is committed. Pushes to main will sync it to meta's `openapi/fleet-service.json`. The committed spec carries absolute paths (`/api/fleet/v1/...`, the mount), added by `scripts/write-openapi.cjs`; the runtime Swagger UI still reads the gitignored `src/generated/swagger.json`, whose paths are relative to the mount.

## Tests

```bash
npm test
```

No test signs a token. Controller suites use the package's real Express
adapter over an in-process stub center (they mock `global.fetch` for st-gateway
and agent-service, which the package's own center call also goes through).
`introspectionWiring.test.ts` leaves `fetch` alone and runs against real local
HTTP stubs of auth-service, st-gateway and agent-service: public routes, the
per-method requirement, `HEAD`, the `503`, the bearer-parsing rule, and where
the caller's credential is sent. Nothing reaches beyond localhost.

## Known limitations

Deliberate, and worth knowing before you file a bug:

- **A failed delivery record is lost forever.** No retry, no outbox, no queue —
  just a `console.error`. Contract history in agent-service can silently drift
  from what actually happened in the game.
- **The delivery record is authenticated by agent-service.**
  fleet-service forwards the caller's `Authorization` verbatim on that call
  (meta#80 step 5); agent-service requires `fleet:control` there (step 6,
  meta#71).
- **No retries anywhere.** A single failed upstream call fails the request.
  Rate limiting and back-off are st-gateway's job by design; transient network
  faults are the caller's problem.
- **Response types document, they do not validate.** `src/spacetraders/types.ts`
  declares a typed, open body for each route (so the spec gives clients real
  types), but the body is still forwarded unmodified: an upstream schema change
  reaches the frontend unannounced, and an unlisted field passes through.
- **Swagger UI is unauthenticated.** The API shape is public to anyone who can
  reach the service. There are no secrets in it, but it is not access-gated.
- **auth-service is on the hot path.** One localhost call per credentialed
  request, and a `503` on every API route while it is down or deploying.
- **No structured logging, metrics, or tracing.** Failures reach stdout as
  `console.error` and nothing aggregates them.
- **One CORS origin.** A single string, not a list — no second frontend, no
  preview deploys.
