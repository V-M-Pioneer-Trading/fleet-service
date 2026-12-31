import dns from "dns";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { config } from "../config";
import { fetchVerdict, type Verdict } from "../handControl";
import { bearer, machineBearer } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";
import { fetchCalls } from "../testSupport/fetchCalls";

const MOUNT = "/api/fleet/v1";
const ok = { data: {} };

/** Every gated route, with a body that passes validation. `ship` is the symbol the gate is asked about. */
const GATED: { name: string; method: "post" | "patch"; path: string; body?: object; status?: number }[] = [
  { name: "orbit", method: "post", path: "ships/SHIP-1/orbit" },
  { name: "dock", method: "post", path: "ships/SHIP-1/dock" },
  { name: "navigate", method: "post", path: "ships/SHIP-1/navigate", body: { waypointSymbol: "X1-A1" } },
  { name: "jump", method: "post", path: "ships/SHIP-1/jump", body: { waypointSymbol: "X1-B2-I1" } },
  { name: "warp", method: "post", path: "ships/SHIP-1/warp", body: { waypointSymbol: "X1-B2-A1" } },
  { name: "extract", method: "post", path: "ships/SHIP-1/extract" },
  { name: "survey", method: "post", path: "ships/SHIP-1/survey" },
  { name: "refuel", method: "post", path: "ships/SHIP-1/refuel" },
  { name: "install mount", method: "post", path: "ships/SHIP-1/mounts/install", body: { symbol: "MOUNT_MINING_LASER_I" } },
  { name: "remove mount", method: "post", path: "ships/SHIP-1/mounts/remove", body: { symbol: "MOUNT_MINING_LASER_I" } },
  { name: "install module", method: "post", path: "ships/SHIP-1/modules/install", body: { symbol: "MODULE_CARGO_HOLD_I" } },
  { name: "remove module", method: "post", path: "ships/SHIP-1/modules/remove", body: { symbol: "MODULE_CARGO_HOLD_I" } },
  { name: "patch nav", method: "patch", path: "ships/SHIP-1/nav", body: { flightMode: "CRUISE" } },
  { name: "transfer", method: "post", path: "ships/SHIP-1/transfer", body: { tradeSymbol: "IRON", units: 1, shipSymbol: "SHIP-2" } },
  { name: "jettison", method: "post", path: "ships/SHIP-1/jettison", body: { symbol: "IRON_ORE", units: 2 } },
  { name: "construction supply", method: "post", path: "ships/SHIP-1/construction/supply", status: 201, body: { waypointSymbol: "X1-AA11-I1", tradeSymbol: "FAB_MATS", units: 1 } },
  { name: "negotiate", method: "post", path: "ships/SHIP-1/negotiate/contract", status: 201 },
  { name: "siphon", method: "post", path: "ships/SHIP-1/siphon" },
  { name: "scan/systems", method: "post", path: "ships/SHIP-1/scan/systems" },
  { name: "scan/waypoints", method: "post", path: "ships/SHIP-1/scan/waypoints" },
  { name: "scan/ships", method: "post", path: "ships/SHIP-1/scan/ships" },
  { name: "chart", method: "post", path: "ships/SHIP-1/chart" },
  { name: "repair", method: "post", path: "ships/SHIP-1/repair" },
  { name: "scrap", method: "post", path: "ships/SHIP-1/scrap" },
  { name: "refine", method: "post", path: "ships/SHIP-1/refine", body: { produce: "IRON" } },
  { name: "deliver", method: "post", path: "contracts/C-1/deliver", body: { shipSymbol: "SHIP-1", tradeSymbol: "IRON", units: 1 } },
];

const allow: Verdict = { kind: "verdict", allowed: true, reason: "" };
const DENY_REASON = "On autopilot (armed, live). Take manual control of SHIP-1 first.";
const deny: Verdict = { kind: "verdict", allowed: false, reason: DENY_REASON };

describe("hand-control gate on routes", () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const mockGateway = () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () => Promise.resolve(JSON.stringify(ok)),
    });
  };
  const call = (app: ReturnType<typeof createTestApp>, r: (typeof GATED)[number], token = bearer()) => {
    const req = request(app)[r.method](`${MOUNT}/${r.path}`).set("Authorization", token);
    return r.body ? req.send(r.body) : req;
  };
  const source = (v: Verdict | (() => Promise<Verdict>)) =>
    jest.fn<Promise<Verdict>, [string]>(typeof v === "function" ? v : () => Promise.resolve(v));

  describe.each(GATED)("$name", (r) => {
    it("operator + denied: 409 with code and reason, zero gateway calls", async () => {
      mockGateway();
      const res = await call(createTestApp(source(deny)), r);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: { code: "ship_on_autopilot", message: DENY_REASON } });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("operator + allowed: forwarded", async () => {
      mockGateway();
      const res = await call(createTestApp(source(allow)), r);
      expect(res.status).toBe(r.status ?? 200);
      expect(global.fetch).toHaveBeenCalled();
    });

    it("machine token: no verdict asked, forwarded", async () => {
      mockGateway();
      const verdicts = source(deny);
      const res = await call(createTestApp(verdicts), r, machineBearer());
      expect(res.status).toBe(r.status ?? 200);
      expect(verdicts).not.toHaveBeenCalled();
    });

    it("refused connection: forwarded", async () => {
      mockGateway();
      const res = await call(createTestApp(source({ kind: "absent" })), r);
      expect(res.status).toBe(r.status ?? 200);
    });

    it("state unavailable: 503, zero gateway calls", async () => {
      mockGateway();
      const res = await call(createTestApp(source({ kind: "unavailable" })), r);
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        error: {
          code: "autopilot_state_unavailable",
          message: "Cannot confirm the autopilot state; the ship was not acted on.",
        },
      });
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  it("extract/survey is gated too", async () => {
    mockGateway();
    const res = await request(createTestApp(source(deny)))
      .post(`${MOUNT}/ships/SHIP-1/extract/survey`)
      .set("Authorization", bearer())
      .send({ signature: "S", symbol: "X1-A1", deposits: [{ symbol: "IRON" }], expiration: "2026-01-01T00:00:00Z", size: "SMALL" });
    expect(res.status).toBe(409);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("reads are not gated: cooldown and cargo never ask for a verdict", async () => {
    // Answered from the stored copy.
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () =>
        Promise.resolve(
          JSON.stringify({
            cargo: { capacity: 10, units: 0, inventory: [] },
            cooldown: { shipSymbol: "SHIP-1", totalSeconds: 9, remainingSeconds: 5 },
          })
        ),
    });
    const verdicts = source(deny);
    const app = createTestApp(verdicts);
    expect((await request(app).get(`${MOUNT}/ships/SHIP-1/cargo`).set("Authorization", bearer())).status).toBe(200);
    expect((await request(app).get(`${MOUNT}/ships/SHIP-1/cooldown`).set("Authorization", bearer())).status).toBe(200);
    expect(verdicts).not.toHaveBeenCalled();
  });

  it("asks about the path ship", async () => {
    mockGateway();
    const verdicts = source(allow);
    await call(createTestApp(verdicts), GATED[0]);
    expect(verdicts).toHaveBeenCalledWith("SHIP-1");
  });

  it.each(GATED.filter((g) => /\/(mounts|modules)\//.test(g.path)))(
    "$name asks about the path ship and only that ship",
    async (r) => {
      mockGateway();
      const verdicts = source(allow);
      await call(createTestApp(verdicts), r);
      expect(verdicts).toHaveBeenCalledTimes(1);
      expect(verdicts).toHaveBeenCalledWith("SHIP-1");
    }
  );

  it("deliver refused: no agent-service delivery record, no gateway call", async () => {
    mockGateway();
    const r = GATED.find((g) => g.name === "deliver");
    if (!r) throw new Error("deliver missing");
    await call(createTestApp(source(deny)), r);
    expect(fetchCalls(global.fetch).filter(([url]) => url.includes("/deliveries"))).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("deliver is gated on the body ship, not the contract id: only SHIP-9 is locked", async () => {
    mockGateway();
    const verdicts = source(allow);
    verdicts.mockImplementation((ship) =>
      Promise.resolve(ship === "SHIP-9" ? { ...deny, reason: "On autopilot (armed, live). Take manual control of SHIP-9 first." } : allow)
    );
    const res = await request(createTestApp(verdicts))
      .post(`${MOUNT}/contracts/C-1/deliver`)
      .set("Authorization", bearer())
      .send({ shipSymbol: "SHIP-9", tradeSymbol: "IRON", units: 1 });
    expect(res.status).toBe(409);
    expect((res.body as { error: { message: string } }).error.message).toContain("SHIP-9");
    expect(verdicts.mock.calls).toEqual([["SHIP-9"]]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("transfer with a locked target: 409 naming the target, zero gateway calls", async () => {
    mockGateway();
    const r = GATED.find((g) => g.name === "transfer");
    if (!r) throw new Error("transfer missing");
    const verdicts = source((): Promise<Verdict> => Promise.resolve(allow));
    verdicts.mockImplementation((ship) =>
      Promise.resolve(ship === "SHIP-2" ? { ...deny, reason: "On autopilot (armed, live). Take manual control of SHIP-2 first." } : allow)
    );
    const res = await call(createTestApp(verdicts), r);
    expect(verdicts.mock.calls.map(([s]) => s)).toEqual(["SHIP-1", "SHIP-2"]);
    expect(res.status).toBe(409);
    expect((res.body as { error: { message: string } }).error.message).toContain("SHIP-2");
    expect(global.fetch).not.toHaveBeenCalled();
  });

});

describe("fetchVerdict against a stub automation-service", () => {
  let server: Server;
  let reply: (url: string) => { status: number; body: string; delayMs?: number };
  const seen: string[] = [];
  const originalUrl = config.automationServiceUrl;

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
      const r = reply(req.url ?? "");
      setTimeout(() => {
        res.writeHead(r.status, { "Content-Type": "application/json" });
        res.end(r.body);
      }, r.delayMs ?? 0);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    config.automationServiceUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/automation/v1`;
  });
  afterAll(async () => {
    config.automationServiceUrl = originalUrl;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    seen.length = 0;
  });

  it("200 allowed", async () => {
    reply = () => ({ status: 200, body: JSON.stringify({ allowed: true, reason: "" }) });
    expect(await fetchVerdict("A B/1")).toEqual({ kind: "verdict", allowed: true, reason: "" });
    expect(seen).toEqual(["GET /api/automation/v1/autopilot/ships/A%20B%2F1/hand-control"]);
  });

  it("200 denied carries the reason", async () => {
    reply = () => ({ status: 200, body: JSON.stringify({ allowed: false, reason: "no" }) });
    expect(await fetchVerdict("S")).toEqual({ kind: "verdict", allowed: false, reason: "no" });
  });

  it("404 is absent", async () => {
    reply = () => ({ status: 404, body: "{}" });
    expect(await fetchVerdict("S")).toEqual({ kind: "absent" });
  });

  it("500 is unavailable", async () => {
    reply = () => ({ status: 500, body: "{}" });
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
  });

  it("bad JSON and a body without a boolean are unavailable", async () => {
    reply = () => ({ status: 200, body: "not json" });
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
    reply = () => ({ status: 200, body: JSON.stringify({ allowed: "yes" }) });
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
  });

  it("a hang past 2 s is unavailable", async () => {
    reply = () => ({ status: 200, body: JSON.stringify({ allowed: true, reason: "" }), delayMs: 2600 });
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
  }, 10_000);

  it("a closed port is absent", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const saved = config.automationServiceUrl;
    config.automationServiceUrl = `http://127.0.0.1:${String(port)}/api/automation/v1`;
    try {
      expect(await fetchVerdict("S")).toEqual({ kind: "absent" });
    } finally {
      config.automationServiceUrl = saved;
    }
  });
});

/**
 * meta#413: only "this name does not exist" counts as not running. The real
 * fetch runs; only the resolver's answer is faked, as docker's DNS gives it for
 * a stopped container (ENOTFOUND) or a failing upstream (EAI_AGAIN).
 */
describe("automation-service's name at the resolver", () => {
  const originalUrl = config.automationServiceUrl;
  beforeEach(() => {
    config.automationServiceUrl = "http://automation-service.invalid:3003/api/automation/v1";
  });
  afterEach(() => {
    config.automationServiceUrl = originalUrl;
    jest.restoreAllMocks();
  });

  const resolverFails = (code: string) =>
    jest.spyOn(dns, "lookup").mockImplementation(((host: string, _options: unknown, done: (err: Error) => void) => {
      process.nextTick(done, Object.assign(new Error(`getaddrinfo ${code} ${host}`), { code, syscall: "getaddrinfo" }));
    }) as unknown as typeof dns.lookup);

  it("a name that does not resolve is absent", async () => {
    const lookup = resolverFails("ENOTFOUND");
    expect(await fetchVerdict("S")).toEqual({ kind: "absent" });
    expect(lookup).toHaveBeenCalled();
  });

  it("a temporary resolver failure is unavailable", async () => {
    const lookup = resolverFails("EAI_AGAIN");
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
    expect(lookup).toHaveBeenCalled();
  });

  it("a resolver that does not answer within 2 s is unavailable", async () => {
    const lookup = jest.spyOn(dns, "lookup").mockImplementation((() => undefined));
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
    expect(lookup).toHaveBeenCalled();
  }, 10_000);

  /** Node's AggregateError for a name with several addresses: its own `code` is the first address's. */
  const failsPerAddress = (codes: string[]) =>
    jest.spyOn(global, "fetch").mockRejectedValue(
      new TypeError("fetch failed", { cause: { code: codes[0], errors: codes.map((code) => ({ code })) } })
    );

  it.each([
    ["ECONNREFUSED", "ETIMEDOUT"],
    ["ETIMEDOUT", "ECONNREFUSED"],
  ])("addresses failing with %s then %s are unavailable", async (first, second) => {
    failsPerAddress([first, second]);
    expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
  });

  it.each([
    ["ECONNREFUSED", "ECONNREFUSED"],
    ["ECONNREFUSED", "ENOTFOUND"],
  ])("addresses failing with %s then %s are absent", async (first, second) => {
    failsPerAddress([first, second]);
    expect(await fetchVerdict("S")).toEqual({ kind: "absent" });
  });

  it.each(["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT", "ECONNRESET", "ENETUNREACH"])(
    "a connection that fails with %s is unavailable",
    async (code) => {
      jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed", { cause: { code } }));
      expect(await fetchVerdict("S")).toEqual({ kind: "unavailable" });
    }
  );

  it("an operator's hand action runs when the name does not resolve", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const gateway: string[] = [];
    const realFetch = global.fetch;
    jest.spyOn(global, "fetch").mockImplementation((input, init) => {
      const url = input as string;
      if (url.includes("/hand-control")) return realFetch(input, init);
      gateway.push(url);
      return Promise.resolve(new Response(JSON.stringify(ok)));
    });
    resolverFails("ENOTFOUND");
    const res = await request(createTestApp(fetchVerdict))
      .post(`${MOUNT}/ships/SHIP-1/orbit`)
      .set("Authorization", bearer());
    expect(res.status).toBe(200);
    expect(gateway.filter((u) => u.includes("/proxy/"))).toHaveLength(1);
  });
});
