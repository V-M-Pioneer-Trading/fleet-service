import request from "supertest";
import { fetchCalls } from "../testSupport/fetchCalls";
import { createTestApp } from "../testSupport/createTestApp";
import { bearer, bearerWithoutScope, inactiveBearer } from "../testSupport/authTokens";

const SHIP_ON_COOLDOWN = { cooldown: { shipSymbol: "TEST-1", totalSeconds: 70, remainingSeconds: 30 } };

describe("ships controller", () => {
  const app = createTestApp();
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const mockOkFetch = (body: unknown) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(body)),
    });
  };

  it("forwards a successful orbit action and returns SpaceTraders' response", async () => {
    mockOkFetch({ data: { nav: { status: "IN_ORBIT" } } });

    const res = await request(app)
      .post("/api/fleet/v1/ships/TEST-1/orbit")
      .set("Authorization", bearer());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { nav: { status: "IN_ORBIT" } } });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/my/ships/TEST-1/orbit"),
      expect.objectContaining({ method: "POST" })
    );
  });

  // auth-design.md decisions 2 and 5: no game credential passes through this
  // service (st-gateway injects it), and the caller's own Clerk session is
  // forwarded verbatim so st-gateway can derive queue priority from a verified
  // identity — a human session earns the interactive lane there.
  it("forwards the caller's Clerk session, verbatim, as the upstream Authorization", async () => {
    mockOkFetch({ data: { nav: { status: "IN_ORBIT" } } });
    const session = bearer();

    await request(app).post("/api/fleet/v1/ships/TEST-1/orbit").set("Authorization", session);

    const [, options] = fetchCalls(global.fetch)[0];
    expect(options.headers.Authorization).toBe(session);
    expect(options.headers).not.toHaveProperty("X-Priority");
    expect(options.headers).not.toHaveProperty("X-SpaceTraders-Token");
  });

  // Stage 5 of increment 3 removed the game-token header. A stale caller still
  // sending it is served normally — st-gateway overwrites the credential
  // anyway, so rejecting would only create a deploy-ordering trap.
  it("ignores a stray X-SpaceTraders-Token header rather than rejecting it", async () => {
    mockOkFetch({ data: { nav: { status: "IN_ORBIT" } } });

    const res = await request(app)
      .post("/api/fleet/v1/ships/TEST-1/orbit")
      .set("Authorization", bearer());

    expect(res.status).toBe(200);
    const [, options] = fetchCalls(global.fetch)[0];
    expect(options.headers).not.toHaveProperty("X-SpaceTraders-Token");
  });

  it("routes the call through st-gateway's /proxy path, never hitting SpaceTraders directly", async () => {
    mockOkFetch({ data: { nav: { status: "IN_ORBIT" } } });

    await request(app)
      .post("/api/fleet/v1/ships/TEST-1/orbit")
      .set("Authorization", bearer());

    const [url] = fetchCalls(global.fetch)[0];
    expect(url).toMatch(/^http:\/\/localhost:3002\/proxy\/my\/ships\/TEST-1\/orbit$/);
    expect(url).not.toContain("api.spacetraders.io");
  });

  // A ship symbol arrives in the URL path and used to be interpolated into the
  // upstream path unencoded, so `../../agent` walked out of `/proxy/my/ships/`
  // — node's URL parser normalised the result to `http://localhost:3002/proxy/agent/orbit`,
  // letting any caller with fleet:control aim this service at gateway routes it
  // never meant to expose.
  it("encodes the ship symbol so it cannot escape the upstream path", async () => {
    mockOkFetch({ data: {} });

    await request(app)
      .post(`/api/fleet/v1/ships/${encodeURIComponent("../../agent")}/orbit`)
      .set("Authorization", bearer());

    const [url] = fetchCalls(global.fetch)[0];
    expect(new URL(url).pathname).toBe("/proxy/my/ships/..%2F..%2Fagent/orbit");
  });

  it("maps a SpaceTraders 401 to a 401 response instead of crashing", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: () => Promise.resolve(JSON.stringify({ error: { message: "Token is missing or empty." } })),
    });

    const res = await request(app)
      .post("/api/fleet/v1/ships/TEST-1/orbit")
      .set("Authorization", bearer());

    expect(res.status).toBe(401);
  });

  it("forwards the navigate request body to SpaceTraders", async () => {
    mockOkFetch({ data: { nav: { status: "IN_TRANSIT" } } });

    const res = await request(app)
      .post("/api/fleet/v1/ships/TEST-1/navigate")
      .set("Authorization", bearer())
      .send({ waypointSymbol: "X1-FQ86-B29" });

    expect(res.status).toBe(200);
    const [, options] = fetchCalls(global.fetch)[0];
    expect(JSON.parse(options.body)).toEqual({ waypointSymbol: "X1-FQ86-B29" });
  });

  describe.each([
    ["jump", "X1-B2-I1", { data: { nav: { systemSymbol: "X1-B2" }, cooldown: { totalSeconds: 60 }, transaction: { totalPrice: 90 }, agent: { credits: 10 } } }],
    ["warp", "X1-B2-A1", { data: { nav: { status: "IN_TRANSIT" }, fuel: { current: 40 } } }],
  ])("%s", (op, waypointSymbol, answer) => {
    it("makes exactly one gateway call with the body verbatim and relays the answer unchanged", async () => {
      mockOkFetch(answer);

      const res = await request(app)
        .post(`/api/fleet/v1/ships/TEST-1/${op}`)
        .set("Authorization", bearer())
        .send({ waypointSymbol });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(answer);
      const calls = fetchCalls(global.fetch).filter(([url]) => url.includes("/proxy/"));
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toContain(`/my/ships/TEST-1/${op}`);
      expect(JSON.parse(calls[0][1].body)).toEqual({ waypointSymbol });
    });
  });

  it("jettison: one gateway call, body verbatim, answer relayed unchanged", async () => {
    const answer = { data: { cargo: { capacity: 10, units: 1, inventory: [] } } };
    mockOkFetch(answer);
    const res = await request(app)
      .post("/api/fleet/v1/ships/TEST-1/jettison")
      .set("Authorization", bearer())
      .send({ symbol: "IRON_ORE", units: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(answer);
    const calls = fetchCalls(global.fetch).filter(([url]) => url.includes("/proxy/"));
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toContain("/my/ships/TEST-1/jettison");
    expect(JSON.parse(calls[0][1].body)).toEqual({ symbol: "IRON_ORE", units: 1 });
  });

  it("negotiate/contract: one gateway call with no body, the game's 201 answer relayed as a 201", async () => {
    const answer = { data: { contract: { id: "C-9", accepted: false } } };
    mockOkFetch(answer);
    const res = await request(app).post("/api/fleet/v1/ships/TEST-1/negotiate/contract").set("Authorization", bearer());
    expect(res.status).toBe(201);
    expect(res.body).toEqual(answer);
    const calls = fetchCalls(global.fetch).filter(([url]) => url.includes("/proxy/"));
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toContain("/my/ships/TEST-1/negotiate/contract");
    expect(calls[0][1].body).toBeUndefined();
  });

  describe.each([
    ["mounts/install", "MOUNT_MINING_LASER_I"],
    ["mounts/remove", "MOUNT_MINING_LASER_I"],
    ["modules/install", "MODULE_CARGO_HOLD_I"],
    ["modules/remove", "MODULE_CARGO_HOLD_I"],
  ])("%s", (op, symbol) => {
    const url = `/api/fleet/v1/ships/TEST%2F1/${op}`;

    it("makes exactly one gateway call, to the encoded upstream path, body verbatim, and relays the upstream body", async () => {
      const upstream = { data: { transaction: { totalPrice: 100 } } };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 201,
        text: () => Promise.resolve(JSON.stringify(upstream)),
      });

      const res = await request(app).post(url).set("Authorization", bearer()).send({ symbol });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(upstream);
      const calls = fetchCalls(global.fetch).filter(([u]) => u.includes("/proxy/"));
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toContain(`/proxy/my/ships/TEST%2F1/${op}`);
      expect(global.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "POST" }));
      expect(JSON.parse(calls[0][1].body)).toEqual({ symbol });
    });

    it("rejects a session without fleet:control with 403 and no gateway call", async () => {
      global.fetch = jest.fn();
      const res = await request(app).post(url).set("Authorization", bearerWithoutScope()).send({ symbol });
      expect(res.status).toBe(403);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("rejects a body without symbol with 400 and no gateway call", async () => {
      global.fetch = jest.fn();
      const res = await request(app).post(url).set("Authorization", bearer()).send({});
      expect(res.status).toBe(400);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("passes a game refusal through and does not retry", async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        headers: new Headers(),
        text: () => Promise.resolve(JSON.stringify({ error: { code: 4244, message: "not docked" } })),
      });
      const res = await request(app).post(url).set("Authorization", bearer()).send({ symbol });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: { message: "not docked" } });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // Signature, expiry and issuer are auth-service's to check now (decision 21);
  // the wiring suite covers the center's answers over real HTTP. What stays
  // here is the policy as the controllers see it.
  describe("authorization", () => {
    it("rejects a mutating route with no Authorization header at all", async () => {
      global.fetch = jest.fn();
      const res = await request(app).post("/api/fleet/v1/ships/TEST-1/orbit");

      expect(res.status).toBe(401);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("rejects a signed-in session that lacks fleet:control on a mutating route", async () => {
      global.fetch = jest.fn();
      const res = await request(app)
        .post("/api/fleet/v1/ships/TEST-1/orbit")
        .set("Authorization", bearerWithoutScope());

      expect(res.status).toBe(403);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("rejects a token the center reports inactive, including on a read", async () => {
      global.fetch = jest.fn();
      for (const req of [
        request(app).post("/api/fleet/v1/ships/TEST-1/orbit"),
        request(app).get("/api/fleet/v1/ships/TEST-1/cooldown"),
      ]) {
        const res = await req.set("Authorization", inactiveBearer());
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: { message: "invalid or expired session" } });
      }
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("accepts a signed-in session with no scope at all on cooldown, a read", async () => {
      mockOkFetch(SHIP_ON_COOLDOWN);

      const res = await request(app)
        .get("/api/fleet/v1/ships/TEST-1/cooldown")
        .set("Authorization", bearerWithoutScope());

      expect(res.status).toBe(200);
    });

    // Old behaviour: the read/mutate split keyed on `req.method === "GET"`
    // alone, so HEAD — which Express answers from the same GET handler —
    // demanded fleet:control for a body-less version of a route the very same
    // session could already GET.
    it("treats HEAD on a read as a read, not a mutation", async () => {
      mockOkFetch(SHIP_ON_COOLDOWN);

      const res = await request(app)
        .head("/api/fleet/v1/ships/TEST-1/cooldown")
        .set("Authorization", bearerWithoutScope());

      expect(res.status).toBe(200);
    });

    it("rejects cooldown, a read, with no Authorization header", async () => {
      global.fetch = jest.fn();
      const res = await request(app).get("/api/fleet/v1/ships/TEST-1/cooldown");

      expect(res.status).toBe(401);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
