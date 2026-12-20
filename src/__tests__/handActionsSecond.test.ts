/**
 * @file Hand actions, second batch (meta#344): siphon, refine, scan, chart, repair, scrap, the
 * two price reads, and the universe forward of scan and chart answers to navigation-service.
 *
 * Real HTTP stubs for st-gateway, agent-service and navigation-service, so every outbound
 * request is counted, not assumed.
 */
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { config } from "../config";
import { OBSERVATION_TIMEOUT_MS, resetCopyLogLimit } from "../copy";
import { bearer, bearerWithoutScope, machineBearer } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";
import { startStub, type Recorded, type Stub } from "../testSupport/stubServers";

const MOUNT = "/api/fleet/v1";
const DATA = { cooldown: { shipSymbol: "SHIP-1", totalSeconds: 70, remainingSeconds: 70 }, marker: "answer" };
const ANSWER = { data: DATA };

type Kind = "scan-systems" | "scan-waypoints" | "chart";
const ACTIONS: { name: string; path: string; upstream: string; body?: object; kind?: Kind }[] = [
  { name: "siphon", path: "ships/SHIP-1/siphon", upstream: "/my/ships/SHIP-1/siphon" },
  { name: "refine", path: "ships/SHIP-1/refine", upstream: "/my/ships/SHIP-1/refine", body: { produce: "IRON" } },
  { name: "scan systems", path: "ships/SHIP-1/scan/systems", upstream: "/my/ships/SHIP-1/scan/systems", kind: "scan-systems" },
  { name: "scan waypoints", path: "ships/SHIP-1/scan/waypoints", upstream: "/my/ships/SHIP-1/scan/waypoints", kind: "scan-waypoints" },
  { name: "scan ships", path: "ships/SHIP-1/scan/ships", upstream: "/my/ships/SHIP-1/scan/ships" },
  { name: "chart", path: "ships/SHIP-1/chart", upstream: "/my/ships/SHIP-1/chart", kind: "chart" },
  { name: "repair", path: "ships/SHIP-1/repair", upstream: "/my/ships/SHIP-1/repair" },
  { name: "scrap", path: "ships/SHIP-1/scrap", upstream: "/my/ships/SHIP-1/scrap" },
];

describe("hand actions, second batch", () => {
  const saved = { gateway: config.gatewayProxyUrl, agent: config.agentServiceUrl, nav: config.navigationServiceUrl };
  const app = createTestApp();
  let gateway: Stub;
  let agent: Stub;
  let navigation: Stub;
  let navigationReply: (req: Recorded) => { status: number; body: unknown };

  const observations = () => navigation.calls.filter((c) => c.url === "/api/navigation/v1/universe/observations");

  beforeAll(async () => {
    gateway = await startStub(() => ({ status: 200, body: ANSWER }));
    agent = await startStub(() => ({ status: 204, body: "" }));
    navigation = await startStub((req) => navigationReply(req));
    config.gatewayProxyUrl = gateway.url;
    config.agentServiceUrl = `${agent.url}/api/agent/v1`;
    config.navigationServiceUrl = `${navigation.url}/api/navigation/v1`;
  });
  afterAll(async () => {
    Object.assign(config, {
      gatewayProxyUrl: saved.gateway,
      agentServiceUrl: saved.agent,
      navigationServiceUrl: saved.nav,
    });
    await Promise.all([gateway.close(), agent.close(), navigation.close()]);
  });
  beforeEach(() => {
    gateway.calls.length = 0;
    agent.calls.length = 0;
    navigation.calls.length = 0;
    navigationReply = () => ({ status: 204, body: "" });
    resetCopyLogLimit();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe.each(ACTIONS)("$name", (a) => {
    const act = (token = bearer()) => {
      const req = request(app).post(`${MOUNT}/${a.path}`).set("Authorization", token);
      return a.body ? req.send(a.body) : req;
    };

    it("makes exactly one game call with the body verbatim and relays the answer unchanged", async () => {
      const res = await act();

      expect(res.status).toBe(200);
      expect(res.body).toEqual(ANSWER);
      expect(gateway.calls).toHaveLength(1);
      expect(gateway.calls[0].url).toBe(`/proxy${a.upstream}`);
      expect(gateway.calls[0].method).toBe("POST");
      expect(gateway.calls[0].body === "" ? undefined : (JSON.parse(gateway.calls[0].body) as unknown)).toEqual(a.body);
      expect(gateway.calls.filter((c) => c.method === "GET")).toHaveLength(0);
    });

    it("forwards the answer to the stored copy", async () => {
      await act();

      const applies = agent.calls.filter((c) => c.url === "/api/agent/v1/copy/apply");
      expect(applies).toHaveLength(1);
      expect((JSON.parse(applies[0].body) as { path: string }).path).toBe(a.upstream);
    });

    if (a.kind) {
      it("tells navigation-service what the game answered, with the caller's Authorization", async () => {
        const before = Date.now();
        await act();

        expect(observations()).toHaveLength(1);
        const [sent] = observations();
        expect(sent.method).toBe("POST");
        expect(sent.headers.authorization).toBe(bearer());
        const body = JSON.parse(sent.body) as { kind: string; data: unknown; receivedAt: string };
        expect(body).toEqual({ kind: a.kind, data: DATA, receivedAt: expect.any(String) as string });
        expect(Date.parse(body.receivedAt)).toBeGreaterThanOrEqual(before);
        expect(gateway.calls).toHaveLength(1);
      });

      it.each([
        ["answers 500", 500],
        ["answers 403", 403],
      ])("navigation-service %s: the action still answers 2xx, nothing is retried, one log line", async (_l, status) => {
        navigationReply = () => ({ status, body: {} });
        const log = jest.spyOn(console, "error").mockImplementation(() => undefined);

        const res = await act();
        await act();

        expect(res.status).toBe(200);
        expect(res.body).toEqual(ANSWER);
        expect(observations()).toHaveLength(2); // once per action, never retried
        expect(log).toHaveBeenCalledTimes(1);
        expect(String(log.mock.calls[0][0])).not.toContain("test-token");
      });

      it("navigation-service unreachable: the action still answers 2xx", async () => {
        config.navigationServiceUrl = "http://127.0.0.1:1/api/navigation/v1";
        try {
          const res = await act();
          expect(res.status).toBe(200);
          expect(res.body).toEqual(ANSWER);
        } finally {
          config.navigationServiceUrl = `${navigation.url}/api/navigation/v1`;
        }
      });

      it("a machine token forwards too, with its own Authorization", async () => {
        await act(machineBearer());
        expect(observations()).toHaveLength(1);
        expect(observations()[0].headers.authorization).toBe(machineBearer());
      });
    } else {
      it("sends nothing to navigation-service", async () => {
        await act();
        expect(navigation.calls).toHaveLength(0);
      });
    }

    it("does not forward a game refusal to navigation-service", async () => {
      const failing = await startStub(() => ({ status: 400, body: { error: { message: "no" } } }));
      config.gatewayProxyUrl = failing.url;
      try {
        const res = await act();
        expect(res.status).toBe(400);
        expect(navigation.calls).toHaveLength(0);
      } finally {
        config.gatewayProxyUrl = gateway.url;
        await failing.close();
      }
    });
  });

  it("an answer without data sends nothing to navigation-service", async () => {
    const empty = await startStub(() => ({ status: 200, body: {} }));
    config.gatewayProxyUrl = empty.url;
    try {
      const res = await request(app).post(`${MOUNT}/ships/SHIP-1/chart`).set("Authorization", bearer());
      expect(res.status).toBe(200);
      expect(navigation.calls).toHaveLength(0);
    } finally {
      config.gatewayProxyUrl = gateway.url;
      await empty.close();
    }
  });

  describe.each(ACTIONS.filter((a) => a.kind !== undefined))("a 2xx answer with an empty body: $name", (action) => {
    it("answers like an empty-bodied action, sends nothing to navigation-service", async () => {
      const bare = await startStub(() => ({ status: 201, body: "" }));
      config.gatewayProxyUrl = bare.url;
      const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const res = await request(app).post(`${MOUNT}/${action.path}`).set("Authorization", bearer());
        expect(res.status).toBeLessThan(300);
        expect(navigation.calls).toHaveLength(0);
        expect(log.mock.calls.flat().join(" ")).toContain("no data in the answer");
      } finally {
        log.mockRestore();
        config.gatewayProxyUrl = gateway.url;
        await bare.close();
      }
    });
  });

  it("navigation-service never answers: gives up after the fixed deadline, game's answer returned", async () => {
    const hang: Server = createServer(() => undefined);
    const seen: string[] = [];
    hang.on("request", (req) => seen.push(req.url ?? ""));
    await new Promise<void>((resolve) => hang.listen(0, "127.0.0.1", resolve));
    config.navigationServiceUrl = `http://127.0.0.1:${String((hang.address() as AddressInfo).port)}/api/navigation/v1`;
    try {
      const start = Date.now();
      const res = await request(app).post(`${MOUNT}/ships/SHIP-1/chart`).set("Authorization", bearer());
      const took = Date.now() - start;

      expect(OBSERVATION_TIMEOUT_MS).toBe(2000);
      expect(res.status).toBe(200);
      expect(took).toBeGreaterThanOrEqual(OBSERVATION_TIMEOUT_MS - 100);
      expect(took).toBeLessThan(OBSERVATION_TIMEOUT_MS + 1500);
      expect(seen).toEqual(["/api/navigation/v1/universe/observations"]);
    } finally {
      config.navigationServiceUrl = `${navigation.url}/api/navigation/v1`;
      hang.closeAllConnections();
      await new Promise<void>((resolve) => {
        hang.close(() => {
          resolve();
        });
      });
    }
  }, 15_000);

  describe("refine body", () => {
    it.each([{ produce: "WATER" }, {}, { produce: "IRON", extra: 1 }])("%j is a 400 and no game call", async (body) => {
      const res = await request(app).post(`${MOUNT}/ships/SHIP-1/refine`).set("Authorization", bearer()).send(body);
      expect(res.status).toBe(400);
      expect(gateway.calls).toHaveLength(0);
    });
  });

  describe.each([["repair"], ["scrap"]])("GET %s (price read)", (action) => {
    const read = (token: string) => request(app).get(`${MOUNT}/ships/SHIP-1/${action}`).set("Authorization", token);

    it("passes the game's answer through: one GET, no copy forward, no navigation call", async () => {
      const res = await read(bearer());

      expect(res.status).toBe(200);
      expect(res.body).toEqual(ANSWER);
      expect(gateway.calls).toHaveLength(1);
      expect(gateway.calls[0].method).toBe("GET");
      expect(gateway.calls[0].url).toBe(`/proxy/my/ships/SHIP-1/${action}`);
      expect(agent.calls).toHaveLength(0);
      expect(navigation.calls).toHaveLength(0);
    });

    it("a session without fleet:control is 403 and makes zero game calls", async () => {
      const res = await read(bearerWithoutScope());

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: { message: expect.stringContaining("fleet:control") as string } });
      expect(gateway.calls).toHaveLength(0);
    });

    it("no hand-control verdict is asked", async () => {
      const verdict = jest.fn();
      const res = await request(createTestApp(verdict)).get(`${MOUNT}/ships/SHIP-1/${action}`).set("Authorization", bearer());
      expect(res.status).toBe(200);
      expect(verdict).not.toHaveBeenCalled();
    });

    it("no token is 401 and makes zero game calls", async () => {
      const res = await request(app).get(`${MOUNT}/ships/SHIP-1/${action}`);
      expect(res.status).toBe(401);
      expect(gateway.calls).toHaveLength(0);
    });
  });
});
