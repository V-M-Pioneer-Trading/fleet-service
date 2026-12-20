/**
 * @file The stored copy (meta#297): every action's answer is forwarded to
 * agent-service's `/copy/apply`, and cooldown and cargo are read from the copy.
 *
 * Real HTTP stubs for st-gateway and agent-service, so every outbound request
 * is counted, not assumed. Core rule: reads make zero game requests; an action
 * makes the one game call it always made.
 */
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { config } from "../config";
import { COPY_APPLY_TIMEOUT_MS, resetCopyLogLimit } from "../copy";
import { bearer } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";
import { startStub, type Recorded, type Stub } from "../testSupport/stubServers";

const MOUNT = "/api/fleet/v1";
const GAME_ANSWER = { data: { cargo: { capacity: 10, units: 2, inventory: [] }, nav: { status: "IN_ORBIT" } } };
const SHIP = {
  symbol: "SHIP-1",
  cargo: { capacity: 10, units: 2, inventory: [{ symbol: "IRON_ORE", name: "Iron ore", description: "", units: 2 }] },
  cooldown: { shipSymbol: "SHIP-1", totalSeconds: 70, remainingSeconds: 30 },
};

/** Every action family, with the SpaceTraders path it sends and the body it carries. */
const ACTIONS: { name: string; method: "post" | "patch"; path: string; upstream: string; body?: object; status?: number }[] = [
  { name: "orbit", method: "post", path: "ships/SHIP-1/orbit", upstream: "/my/ships/SHIP-1/orbit" },
  { name: "dock", method: "post", path: "ships/SHIP-1/dock", upstream: "/my/ships/SHIP-1/dock" },
  { name: "navigate", method: "post", path: "ships/SHIP-1/navigate", upstream: "/my/ships/SHIP-1/navigate", body: { waypointSymbol: "X1-A1" } },
  { name: "jump", method: "post", path: "ships/SHIP-1/jump", upstream: "/my/ships/SHIP-1/jump", body: { waypointSymbol: "X1-B2-I1" } },
  { name: "warp", method: "post", path: "ships/SHIP-1/warp", upstream: "/my/ships/SHIP-1/warp", body: { waypointSymbol: "X1-B2-A1" } },
  { name: "patch nav", method: "patch", path: "ships/SHIP-1/nav", upstream: "/my/ships/SHIP-1/nav", body: { flightMode: "BURN" } },
  { name: "refuel", method: "post", path: "ships/SHIP-1/refuel", upstream: "/my/ships/SHIP-1/refuel", body: { units: 5 } },
  { name: "extract", method: "post", path: "ships/SHIP-1/extract", upstream: "/my/ships/SHIP-1/extract" },
  {
    name: "extract/survey",
    method: "post",
    path: "ships/SHIP-1/extract/survey",
    upstream: "/my/ships/SHIP-1/extract/survey",
    body: { signature: "S", symbol: "X1-A1", deposits: [{ symbol: "IRON" }], expiration: "2026-01-01T00:00:00Z", size: "SMALL" },
  },
  { name: "survey", method: "post", path: "ships/SHIP-1/survey", upstream: "/my/ships/SHIP-1/survey" },
  { name: "mounts/install", method: "post", path: "ships/SHIP-1/mounts/install", upstream: "/my/ships/SHIP-1/mounts/install", body: { symbol: "MOUNT_A" } },
  { name: "mounts/remove", method: "post", path: "ships/SHIP-1/mounts/remove", upstream: "/my/ships/SHIP-1/mounts/remove", body: { symbol: "MOUNT_A" } },
  { name: "modules/install", method: "post", path: "ships/SHIP-1/modules/install", upstream: "/my/ships/SHIP-1/modules/install", body: { symbol: "MODULE_A" } },
  { name: "modules/remove", method: "post", path: "ships/SHIP-1/modules/remove", upstream: "/my/ships/SHIP-1/modules/remove", body: { symbol: "MODULE_A" } },
  {
    name: "transfer",
    method: "post",
    path: "ships/SHIP-1/transfer",
    upstream: "/my/ships/SHIP-1/transfer",
    body: { tradeSymbol: "IRON_ORE", units: 1, shipSymbol: "SHIP-2" },
  },
  { name: "jettison", method: "post", path: "ships/SHIP-1/jettison", upstream: "/my/ships/SHIP-1/jettison", body: { symbol: "IRON_ORE", units: 1 } },
  { name: "negotiate/contract", method: "post", path: "ships/SHIP-1/negotiate/contract", upstream: "/my/ships/SHIP-1/negotiate/contract", status: 201 },
  { name: "siphon", method: "post", path: "ships/SHIP-1/siphon", upstream: "/my/ships/SHIP-1/siphon" },
  { name: "scan/systems", method: "post", path: "ships/SHIP-1/scan/systems", upstream: "/my/ships/SHIP-1/scan/systems" },
  { name: "scan/waypoints", method: "post", path: "ships/SHIP-1/scan/waypoints", upstream: "/my/ships/SHIP-1/scan/waypoints" },
  { name: "scan/ships", method: "post", path: "ships/SHIP-1/scan/ships", upstream: "/my/ships/SHIP-1/scan/ships" },
  { name: "chart", method: "post", path: "ships/SHIP-1/chart", upstream: "/my/ships/SHIP-1/chart" },
  { name: "repair", method: "post", path: "ships/SHIP-1/repair", upstream: "/my/ships/SHIP-1/repair" },
  { name: "scrap", method: "post", path: "ships/SHIP-1/scrap", upstream: "/my/ships/SHIP-1/scrap" },
  { name: "refine", method: "post", path: "ships/SHIP-1/refine", upstream: "/my/ships/SHIP-1/refine", body: { produce: "IRON" } },
  {
    name: "deliver",
    method: "post",
    path: "contracts/C-1/deliver",
    upstream: "/my/contracts/C-1/deliver",
    body: { shipSymbol: "SHIP-1", tradeSymbol: "IRON_ORE", units: 1 },
  },
];

describe("stored copy", () => {
  const saved = { gateway: config.gatewayProxyUrl, agent: config.agentServiceUrl };
  const app = createTestApp();
  let gateway: Stub;
  let agent: Stub;
  let agentReply: (req: Recorded) => { status: number; body: unknown; headers?: Record<string, string> };

  const applies = () => agent.calls.filter((c) => c.url === "/api/agent/v1/copy/apply");

  beforeAll(async () => {
    gateway = await startStub(() => ({ status: 200, body: GAME_ANSWER }));
    agent = await startStub((req) => agentReply(req));
    config.gatewayProxyUrl = gateway.url;
    config.agentServiceUrl = `${agent.url}/api/agent/v1`;
  });
  afterAll(async () => {
    config.gatewayProxyUrl = saved.gateway;
    config.agentServiceUrl = saved.agent;
    await Promise.all([gateway.close(), agent.close()]);
  });
  beforeEach(() => {
    gateway.calls.length = 0;
    agent.calls.length = 0;
    agentReply = () => ({ status: 204, body: "" });
    resetCopyLogLimit();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const act = (a: (typeof ACTIONS)[number]) => {
    const req = request(app)[a.method](`${MOUNT}/${a.path}`).set("Authorization", bearer());
    return a.body ? req.send(a.body) : req;
  };

  describe.each(ACTIONS)("$name", (a) => {
    it("makes one game call, no game GET, and forwards the answer once with the exact body", async () => {
      const before = Date.now();
      const res = await act(a);
      const after = Date.now();

      expect(res.status).toBe(a.status ?? 200);
      expect(res.body).toEqual(GAME_ANSWER);
      expect(gateway.calls).toHaveLength(1);
      expect(gateway.calls[0].url).toBe(`/proxy${a.upstream}`);
      expect(gateway.calls.filter((c) => c.method === "GET")).toHaveLength(0);
      expect(applies()).toHaveLength(1);
      // deliver also records the delivery in agent-service's history, as before.
      expect(agent.calls).toHaveLength(a.name === "deliver" ? 2 : 1);
      const [apply] = applies();
      expect(apply.method).toBe("POST");
      expect(apply.headers.authorization).toBe(bearer());
      const sent = JSON.parse(apply.body) as { receivedAt: string };
      const sentToGame = gateway.calls[0].body === "" ? null : (JSON.parse(gateway.calls[0].body) as unknown);
      expect(sent).toEqual({
        method: a.method.toUpperCase(),
        path: a.upstream,
        // Exactly the body the game call carried.
        body: sentToGame,
        data: GAME_ANSWER.data,
        receivedAt: expect.any(String) as string,
      });
      expect(new Date(sent.receivedAt).toISOString()).toBe(sent.receivedAt);
      expect(Date.parse(sent.receivedAt)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(sent.receivedAt)).toBeLessThanOrEqual(after);
    });
  });

  it("does not forward a game refusal", async () => {
    gateway.calls.length = 0;
    const failing = await startStub(() => ({ status: 400, body: { error: { message: "not docked" } } }));
    config.gatewayProxyUrl = failing.url;
    try {
      const res = await request(app).post(`${MOUNT}/ships/SHIP-1/dock`).set("Authorization", bearer());
      expect(res.status).toBe(400);
      expect(agent.calls).toHaveLength(0);
    } finally {
      config.gatewayProxyUrl = gateway.url;
      await failing.close();
    }
  });

  describe("a forward that fails", () => {
    const transfer = ACTIONS.find((a) => a.name === "transfer");
    if (transfer === undefined) throw new Error("fixture");

    it.each([
      ["answers 500", 500],
      ["answers 404 (agent-service not deployed or rolled back)", 404],
    ])("%s: the caller still gets the game's answer, and nothing is retried", async (_label, status) => {
      agentReply = () => ({ status, body: { error: { message: "no" } } });
      const res = await act(transfer);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(GAME_ANSWER);
      expect(gateway.calls).toHaveLength(1);
      expect(applies()).toHaveLength(1);
    });

    it("never answers: gives up after the fixed deadline, no retry, game's answer returned", async () => {
      const hang: Server = createServer(() => undefined); // accepts, never answers
      const hungCalls: string[] = [];
      hang.on("request", (req) => hungCalls.push(req.url ?? ""));
      await new Promise<void>((resolve) => hang.listen(0, "127.0.0.1", resolve));
      config.agentServiceUrl = `http://127.0.0.1:${String((hang.address() as AddressInfo).port)}/api/agent/v1`;
      try {
        const start = Date.now();
        const res = await act(transfer);
        const took = Date.now() - start;

        expect(COPY_APPLY_TIMEOUT_MS).toBe(2000);
        expect(res.status).toBe(200);
        expect(res.body).toEqual(GAME_ANSWER);
        expect(took).toBeGreaterThanOrEqual(COPY_APPLY_TIMEOUT_MS - 100);
        expect(took).toBeLessThan(COPY_APPLY_TIMEOUT_MS + 1500);
        expect(hungCalls).toEqual(["/api/agent/v1/copy/apply"]);
        expect(gateway.calls).toHaveLength(1);
      } finally {
        config.agentServiceUrl = `${agent.url}/api/agent/v1`;
        hang.closeAllConnections();
        await new Promise<void>((resolve) => {
          hang.close(() => {
            resolve();
          });
        });
      }
    }, 15_000);

    it("logs at most one line per minute and never the token", async () => {
      agentReply = () => ({ status: 500, body: {} });
      const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
      let now = 1_000_000;
      jest.spyOn(Date, "now").mockImplementation(() => now);

      await act(transfer);
      await act(transfer);
      expect(log.mock.calls).toHaveLength(1);
      now += 59_000;
      await act(transfer);
      expect(log.mock.calls).toHaveLength(1);
      now += 2_000;
      await act(transfer);
      expect(log.mock.calls).toHaveLength(2);
      expect(JSON.stringify(log.mock.calls)).not.toContain(bearer());
    });
  });

  describe("an answer the forward cannot use", () => {
    it("logs (never silent) when a 2xx answer has no data, and forwards nothing", async () => {
      const bare = await startStub(() => ({ status: 200, body: {} }));
      config.gatewayProxyUrl = bare.url;
      const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const res = await request(app).post(`${MOUNT}/ships/SHIP-1/dock`).set("Authorization", bearer());
        expect(res.status).toBe(200);
        expect(agent.calls).toHaveLength(0);
        expect(log.mock.calls).toHaveLength(1);
        expect(String(log.mock.calls[0][0])).toContain("nothing forwarded");
      } finally {
        config.gatewayProxyUrl = gateway.url;
        await bare.close();
      }
    });

    it("stamps receivedAt after the game answered, not before the call", async () => {
      let answeredAt = 0;
      const slow = createServer((_req, res) => {
        setTimeout(() => {
          answeredAt = Date.now();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(GAME_ANSWER));
        }, 150);
      });
      await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
      config.gatewayProxyUrl = `http://127.0.0.1:${String((slow.address() as AddressInfo).port)}`;
      try {
        await request(app).post(`${MOUNT}/ships/SHIP-1/dock`).set("Authorization", bearer());
        const sent = JSON.parse(applies()[0].body) as { receivedAt: string };
        expect(Date.parse(sent.receivedAt)).toBeGreaterThanOrEqual(answeredAt);
      } finally {
        config.gatewayProxyUrl = gateway.url;
        slow.closeAllConnections();
        await new Promise<void>((resolve) => {
          slow.close(() => {
            resolve();
          });
        });
      }
    });
  });

  describe("cooldown and cargo", () => {
    it("pins agent-service's real 503: text/plain with Retry-After 10", async () => {
      agentReply = () => ({
        status: 503,
        body: "no copy yet",
        headers: { "Content-Type": "text/plain", "Retry-After": "10" },
      });
      for (const route of ["cooldown", "cargo"]) {
        const res = await request(app).get(`${MOUNT}/ships/SHIP-1/${route}`).set("Authorization", bearer());
        expect(res.status).toBe(503);
        expect(res.headers["retry-after"]).toBe("10");
        expect(res.body).toEqual({ error: { message: "no copy yet" } });
      }
      expect(gateway.calls).toHaveLength(0);
    });

    it("pins agent-service's real 404: text/plain 'ship not found'", async () => {
      agentReply = () => ({ status: 404, body: "ship not found", headers: { "Content-Type": "text/plain" } });
      for (const route of ["cooldown", "cargo"]) {
        const res = await request(app).get(`${MOUNT}/ships/NOPE/${route}`).set("Authorization", bearer());
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: { message: "ship not found" } });
      }
    });

    it("answers 502 naming agent-service for a copy ship without cargo, or an empty 200", async () => {
      agentReply = () => ({ status: 200, body: { symbol: "SHIP-1" } });
      let res = await request(app).get(`${MOUNT}/ships/SHIP-1/cargo`).set("Authorization", bearer());
      expect(res.status).toBe(502);
      expect((res.body as { error: { message: string } }).error.message).toContain("agent-service");

      agentReply = () => ({ status: 200, body: "" });
      for (const route of ["cargo", "cooldown"]) {
        res = await request(app).get(`${MOUNT}/ships/SHIP-1/${route}`).set("Authorization", bearer());
        expect(res.status).toBe(502);
        expect((res.body as { error: { message: string } }).error.message).toContain("agent-service");
      }
    });

    it("answers 204 for a copy ship without a cooldown field", async () => {
      agentReply = () => ({ status: 200, body: { symbol: "SHIP-1" } });
      const res = await request(app).get(`${MOUNT}/ships/SHIP-1/cooldown`).set("Authorization", bearer());
      expect(res.status).toBe(204);
    });

    it("answer from the copy: zero game requests, one agent-service request each", async () => {
      agentReply = () => ({ status: 200, body: SHIP });

      const cooldown = await request(app).get(`${MOUNT}/ships/SHIP-1/cooldown`).set("Authorization", bearer());
      const cargo = await request(app).get(`${MOUNT}/ships/SHIP-1/cargo`).set("Authorization", bearer());

      expect(cooldown.status).toBe(200);
      expect(cooldown.body).toEqual({ data: SHIP.cooldown });
      expect(cargo.status).toBe(200);
      expect(cargo.body).toEqual({ data: SHIP.cargo });
      expect(gateway.calls).toHaveLength(0);
      expect(agent.calls.map((c) => [c.method, c.url])).toEqual([
        ["GET", "/api/agent/v1/copy/ships/SHIP-1"],
        ["GET", "/api/agent/v1/copy/ships/SHIP-1"],
      ]);
      expect(agent.calls[0].headers.authorization).toBe(bearer());
    });

    it("encodes the ship symbol in the agent-service path", async () => {
      agentReply = () => ({ status: 200, body: SHIP });
      await request(app).get(`${MOUNT}/ships/${encodeURIComponent("../../agent")}/cargo`).set("Authorization", bearer());
      expect(agent.calls[0].url).toBe("/api/agent/v1/copy/ships/..%2F..%2Fagent");
    });

    it("answers cooldown with 204 when nothing remains", async () => {
      agentReply = () => ({ status: 200, body: { ...SHIP, cooldown: { ...SHIP.cooldown, remainingSeconds: 0 } } });
      const res = await request(app).get(`${MOUNT}/ships/SHIP-1/cooldown`).set("Authorization", bearer());
      expect(res.status).toBe(204);
      expect(res.text).toBe("");
      expect(gateway.calls).toHaveLength(0);
    });

    it("relays 503 with Retry-After while no copy exists", async () => {
      agentReply = () => ({
        status: 503,
        body: { error: { message: "no copy yet" } },
        headers: { "Retry-After": "5" },
      });
      for (const route of ["cooldown", "cargo"]) {
        const res = await request(app).get(`${MOUNT}/ships/SHIP-1/${route}`).set("Authorization", bearer());
        expect(res.status).toBe(503);
        expect(res.headers["retry-after"]).toBe("5");
        expect(res.body).toEqual({ error: { message: "no copy yet" } });
      }
      expect(gateway.calls).toHaveLength(0);
    });

    it("relays 404 for an unknown ship", async () => {
      agentReply = () => ({ status: 404, body: { error: { message: "unknown ship" } } });
      const res = await request(app).get(`${MOUNT}/ships/NOPE/cargo`).set("Authorization", bearer());
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: { message: "unknown ship" } });
      expect(gateway.calls).toHaveLength(0);
    });

    it("ten simulated minutes of cooldown polling every 5 s plus one cargo read: zero game requests", async () => {
      agentReply = () => ({ status: 200, body: SHIP });
      const polls = (10 * 60) / 5;
      for (let i = 0; i < polls; i++) {
        await request(app).get(`${MOUNT}/ships/SHIP-1/cooldown`).set("Authorization", bearer());
      }
      await request(app).get(`${MOUNT}/ships/SHIP-1/cargo`).set("Authorization", bearer());

      console.info(`ten-minute poll: ${String(gateway.calls.length)} game requests, ${String(agent.calls.length)} agent-service requests`);
      expect(gateway.calls).toHaveLength(0);
      expect(agent.calls).toHaveLength(polls + 1);
    }, 30_000);
  });
});
