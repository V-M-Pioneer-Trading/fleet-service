/**
 * @file The hand supply of a construction site (meta#520): one game call, then the answer to
 * agent-service (the hold) and navigation-service (the site). Real HTTP stubs for st-gateway and
 * both receivers, so every outbound request is counted and its path and body pinned.
 */
import { createServer } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { config } from "../config";
import { OBSERVATION_TIMEOUT_MS, resetCopyLogLimit } from "../copy";
import type { Verdict } from "../handControl";
import { bearer, bearerWithoutScope } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";
import { startStub, type Recorded, type Stub } from "../testSupport/stubServers";

const ROUTE = "/api/fleet/v1/ships/SHIP-1/construction/supply";
const UPSTREAM = "/systems/X1-AA11/waypoints/X1-AA11-I1/construction/supply";
const BODY = { waypointSymbol: "X1-AA11-I1", tradeSymbol: "FAB_MATS", units: 40 };
const GAME_BODY = { shipSymbol: "SHIP-1", tradeSymbol: "FAB_MATS", units: 40 };
const DATA = {
  construction: { symbol: "X1-AA11-I1", isComplete: false, materials: [{ tradeSymbol: "FAB_MATS", required: 1600, fulfilled: 40 }] },
  cargo: { capacity: 40, units: 0, inventory: [] },
};

interface Reply { status: number; body: unknown }

describe("supply a construction site by hand", () => {
  const saved = { gateway: config.gatewayProxyUrl, agent: config.agentServiceUrl, nav: config.navigationServiceUrl, timeout: config.upstreamTimeoutMs };
  let gateway: Stub;
  let agent: Stub;
  let navigation: Stub;
  let gatewayReply: Reply;
  let agentReply: Reply;
  let navigationReply: Reply;

  const supply = (body: object = BODY, token = bearer(), app = createTestApp()) =>
    request(app).post(ROUTE).set("Authorization", token).send(body);
  const sent = (calls: Recorded[]) => calls.map((c) => [c.method, c.url, JSON.parse(c.body) as unknown, c.headers.authorization]);
  const calls = () => gateway.calls.length + agent.calls.length + navigation.calls.length;

  beforeAll(async () => {
    gateway = await startStub(() => gatewayReply);
    agent = await startStub(() => agentReply);
    navigation = await startStub(() => navigationReply);
  });
  afterAll(async () => {
    await Promise.all([gateway.close(), agent.close(), navigation.close()]);
  });
  beforeEach(() => {
    config.gatewayProxyUrl = gateway.url;
    config.agentServiceUrl = `${agent.url}/api/agent/v1`;
    config.navigationServiceUrl = `${navigation.url}/api/navigation/v1`;
    for (const stub of [gateway, agent, navigation]) stub.calls.length = 0;
    gatewayReply = { status: 201, body: { data: DATA } };
    agentReply = { status: 204, body: "" };
    navigationReply = { status: 204, body: "" };
    resetCopyLogLimit();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    Object.assign(config, { gatewayProxyUrl: saved.gateway, agentServiceUrl: saved.agent, navigationServiceUrl: saved.nav, upstreamTimeoutMs: saved.timeout });
    jest.restoreAllMocks();
  });

  it("makes one game call with the ship from the path, then tells the copy and the universe, and answers 201", async () => {
    const res = await supply();

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ data: DATA });
    expect(sent(gateway.calls)).toEqual([["POST", `/proxy${UPSTREAM}`, GAME_BODY, bearer()]]);
    expect(sent(agent.calls)).toEqual([
      ["POST", "/api/agent/v1/copy/apply", { method: "POST", path: UPSTREAM, body: GAME_BODY, data: DATA, receivedAt: expect.any(String) as string }, bearer()],
    ]);
    expect(sent(navigation.calls)).toEqual([
      ["POST", "/api/navigation/v1/universe/observations", { kind: "construction-supply", data: DATA, receivedAt: expect.any(String) as string }, bearer()],
    ]);
  });

  it.each<[string, Verdict, number]>([
    ["a ship on autopilot", { kind: "verdict", allowed: false, reason: "on autopilot" }, 409],
    ["an unknown autopilot state", { kind: "unavailable" }, 503],
  ])("%s is refused before any call", async (_label, verdict, status) => {
    const res = await supply(BODY, bearer(), createTestApp(() => Promise.resolve(verdict)));

    expect(res.status).toBe(status);
    expect(calls()).toBe(0);
  });

  it("is refused without the scope (403) and without a token (401), with no call", async () => {
    expect((await supply(BODY, bearerWithoutScope())).status).toBe(403);
    expect((await request(createTestApp()).post(ROUTE).send(BODY)).status).toBe(401);
    expect(calls()).toBe(0);
  });

  it.each<[string, object]>([
    ["no waypoint", { tradeSymbol: "FAB_MATS", units: 1 }],
    ["a waypoint that is a system", { ...BODY, waypointSymbol: "X1-AA11" }],
    ["a waypoint with a path in it", { ...BODY, waypointSymbol: "X1-AA11-I1/../x" }],
    ["no good", { waypointSymbol: BODY.waypointSymbol, units: 1 }],
    ["an empty good", { ...BODY, tradeSymbol: "" }],
    ["zero units", { ...BODY, units: 0 }],
    ["half a unit", { ...BODY, units: 1.5 }],
    ["a ship in the body", { ...BODY, shipSymbol: "SHIP-2" }],
  ])("a body with %s is 400 with no call", async (_label, body) => {
    expect((await supply(body)).status).toBe(400);
    expect(calls()).toBe(0);
  });

  it("encodes the ship of the path and sends it to the game as it is", async () => {
    await request(createTestApp()).post("/api/fleet/v1/ships/A%20B/construction/supply").set("Authorization", bearer()).send(BODY);

    expect(gateway.calls[0].url).toBe(`/proxy${UPSTREAM}`);
    expect(JSON.parse(gateway.calls[0].body)).toEqual({ ...GAME_BODY, shipSymbol: "A B" });
  });

  it("passes the game's refusal on in its words and forwards nothing", async () => {
    gatewayReply = { status: 400, body: { error: { message: "Ship is not at the site.", code: 4000 } } };

    const res = await supply();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: "Ship is not at the site." } });
    expect(gateway.calls).toHaveLength(1);
    expect(agent.calls.length + navigation.calls.length).toBe(0);
  });

  it.each([502, 503])("a %d is one game call, relayed, with nothing forwarded", async (status) => {
    gatewayReply = { status, body: { error: { message: "upstream broke" } } };

    const res = await supply();

    expect(res.status).toBe(status);
    expect(gateway.calls).toHaveLength(1);
    expect(agent.calls.length + navigation.calls.length).toBe(0);
  });

  it("a game call that never answers is sent once, 504, with nothing forwarded", async () => {
    let seen = 0;
    const silent = createServer(() => {
      seen++;
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    config.gatewayProxyUrl = `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}`;
    config.upstreamTimeoutMs = 200;
    try {
      const res = await supply();

      expect(res.status).toBe(504);
      expect(seen).toBe(1);
      expect(agent.calls.length + navigation.calls.length).toBe(0);
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });

  it.each(["agent-service", "navigation-service"])("%s failing still answers 201 and is not retried", async (who) => {
    if (who === "agent-service") agentReply = { status: 500, body: {} };
    else navigationReply = { status: 400, body: {} };

    const res = await supply();

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ data: DATA });
    expect(agent.calls).toHaveLength(1);
    expect(navigation.calls).toHaveLength(1);
  });

  it("navigation-service never answering still gives 201 after the fixed deadline", async () => {
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    config.navigationServiceUrl = `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}/api/navigation/v1`;
    try {
      const started = Date.now();
      const res = await supply();

      expect(res.status).toBe(201);
      expect(Date.now() - started).toBeGreaterThanOrEqual(OBSERVATION_TIMEOUT_MS - 100);
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });
});
