/**
 * @file The work label (meta#474): taken on the nine routes that move credits
 * and the five that move cargo (meta#567), passed on to agent-service's
 * `/copy/apply`, and nowhere else.
 *
 * Real HTTP stubs for st-gateway, agent-service and navigation-service, so
 * every header that leaves this service is seen as it arrives.
 */
import request from "supertest";
import { config } from "../config";
import { resetCopyLogLimit } from "../copy";
import { bearer } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";
import { startStub, type Stub } from "../testSupport/stubServers";

const MOUNT = "/api/fleet/v1";
const NAMES = ["x-work-kind", "x-work-cycle", "x-work-contract", "x-work-from", "x-work-to", "x-work-good", "x-work-role"];
const FULL = {
  "X-Work-Kind": "contract ~!\"run\"",
  "X-Work-Cycle": "c".repeat(64),
  "X-Work-Contract": "cm 1/2%20;=,",
  "X-Work-From": "X1-A1-B2 %~",
  "X-Work-To": "t".repeat(64),
  "X-Work-Good": "IRON_ORE",
  "X-Work-Role": "extracts",
};

const LABELLED: [string, object?][] = [
  ["refuel", { units: 5 }],
  ["jump", { waypointSymbol: "X1-B2-I1" }],
  ["repair"],
  ["scrap"],
  ["chart"],
  ["mounts/install", { symbol: "MOUNT_A" }],
  ["mounts/remove", { symbol: "MOUNT_A" }],
  ["modules/install", { symbol: "MODULE_A" }],
  ["modules/remove", { symbol: "MODULE_A" }],
  ["extract", {}],
  ["extract/survey", { signature: "S-1", symbol: "X1-B2-A1", deposits: [{ symbol: "IRON_ORE" }], expiration: "2027-01-01T00:00:00.000Z", size: "SMALL" }],
  ["siphon"],
  ["transfer", { tradeSymbol: "IRON_ORE", units: 3, shipSymbol: "SHIP-2" }],
  ["refine", { produce: "IRON" }],
];

describe("work label", () => {
  const saved = {
    gateway: config.gatewayProxyUrl,
    agent: config.agentServiceUrl,
    navigation: config.navigationServiceUrl,
  };
  const verdicts = jest.fn(() => Promise.resolve({ kind: "verdict" as const, allowed: true, reason: "" }));
  const app = createTestApp(verdicts);
  let gateway: Stub;
  let agent: Stub;
  let navigation: Stub;

  beforeAll(async () => {
    gateway = await startStub(() => ({ status: 200, body: { data: { ok: true } } }));
    agent = await startStub(() => ({ status: 204, body: "" }));
    navigation = await startStub(() => ({ status: 204, body: "" }));
    config.gatewayProxyUrl = gateway.url;
    config.agentServiceUrl = `${agent.url}/api/agent/v1`;
    config.navigationServiceUrl = `${navigation.url}/api/navigation/v1`;
  });
  afterAll(async () => {
    config.gatewayProxyUrl = saved.gateway;
    config.agentServiceUrl = saved.agent;
    config.navigationServiceUrl = saved.navigation;
    await Promise.all([gateway.close(), agent.close(), navigation.close()]);
  });
  beforeEach(() => {
    gateway.calls.length = 0;
    agent.calls.length = 0;
    navigation.calls.length = 0;
    verdicts.mockClear();
    resetCopyLogLimit();
  });

  const act = (action: string, body?: object, headers: Record<string, string | string[]> = {}) => {
    const req = request(app).post(`${MOUNT}/ships/SHIP-1/${action}`).set("Authorization", bearer());
    for (const [name, value] of Object.entries(headers)) req.set(name, value as string);
    return body ? req.send(body) : req;
  };
  const labelOf = (headers: object) => Object.fromEntries(Object.entries(headers).filter(([name]) => NAMES.includes(name)));
  const expected = (headers: Record<string, string>) =>
    Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

  describe.each(LABELLED)("%s", (action, body) => {
    it("passes the label byte for byte to /copy/apply and nowhere else", async () => {
      const res = await act(action, body, FULL);

      expect(res.status).toBe(200);
      expect(agent.calls.map((c) => c.url)).toEqual(["/api/agent/v1/copy/apply"]);
      expect(labelOf(agent.calls[0].headers)).toEqual(expected(FULL));
      // The label is transport only: neither the game body nor the envelope gains a member.
      expect(gateway.calls[0].body).toBe(body ? JSON.stringify(body) : "");
      expect(Object.keys(JSON.parse(agent.calls[0].body) as object).sort()).toEqual(["body", "data", "method", "path", "receivedAt"]);
      for (const call of [...gateway.calls, ...navigation.calls]) expect(labelOf(call.headers)).toEqual({});
    });

    it("sends no label headers when the caller sent none", async () => {
      expect((await act(action, body)).status).toBe(200);
      expect(labelOf(agent.calls[0].headers)).toEqual({});
    });

    it("refuses a half label before the hand-control check and any call", async () => {
      const res = await act(action, body, { "X-Work-Kind": "mining" });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: { message: "X-Work-Kind and X-Work-Cycle go together, and the other X-Work headers only with them" } });
      expect(verdicts).not.toHaveBeenCalled();
      expect([...gateway.calls, ...agent.calls, ...navigation.calls]).toHaveLength(0);
    });
  });

  it("takes a label without a contract, and one-character values", async () => {
    const label = { "X-Work-Kind": "k", "X-Work-Cycle": "~" };
    expect((await act("refuel", undefined, label)).status).toBe(200);
    expect(labelOf(agent.calls[0].headers)).toEqual(expected(label));
  });

  it.each(["X-Work-From", "X-Work-To", "X-Work-Good"])("takes %s on its own beside kind and cycle", async (name) => {
    const label = { "X-Work-Kind": "k", "X-Work-Cycle": "c", [name]: "x" };
    expect((await act("refuel", undefined, label)).status).toBe(200);
    expect(labelOf(agent.calls[0].headers)).toEqual(expected(label));
  });

  it.each(["extracts", "hauls", "guards"])("passes the role %s on as sent", async (role) => {
    const label = { "X-Work-Kind": "k", "X-Work-Cycle": "c", "X-Work-Role": role };
    expect((await act("extract", undefined, label)).status).toBe(200);
    expect(labelOf(agent.calls[0].headers)).toEqual(expected(label));
  });

  const together = "X-Work-Kind and X-Work-Cycle go together, and the other X-Work headers only with them";
  const chars = (name: string) => `${name} must be 1 to 64 printable ASCII characters`;
  const ok = { "X-Work-Kind": "k", "X-Work-Cycle": "c" };

  it.each<[string, Record<string, string | string[]>, string]>([
    ["cycle without kind", { "X-Work-Cycle": "c" }, together],
    ["contract alone", { "X-Work-Contract": "x" }, together],
    ["contract with kind only", { "X-Work-Kind": "k", "X-Work-Contract": "x" }, together],
    ["an empty value", { ...ok, "X-Work-Kind": "" }, chars("X-Work-Kind")],
    ["65 characters", { ...ok, "X-Work-Cycle": "c".repeat(65) }, chars("X-Work-Cycle")],
    ["a tab inside", { ...ok, "X-Work-Contract": "a\tb" }, chars("X-Work-Contract")],
    ["a non-ASCII character", { ...ok, "X-Work-Kind": "f\u00fcr" }, chars("X-Work-Kind")],
    ["a repeated header", { ...ok, "X-Work-Kind": ["a", "b"] }, "X-Work-Kind must be sent once"],
    ["a route without a label", { "X-Work-From": "F" }, together],
    ["a route with half a label", { "X-Work-Cycle": "c", "X-Work-Good": "G" }, together],
    ["an empty from", { ...ok, "X-Work-From": "" }, chars("X-Work-From")],
    ["a to of 65", { ...ok, "X-Work-To": "t".repeat(65) }, chars("X-Work-To")],
    ["a non-ASCII good", { ...ok, "X-Work-Good": "f\u00fcr" }, chars("X-Work-Good")],
    ["a repeated from", { ...ok, "X-Work-From": ["a", "b"] }, "X-Work-From must be sent once"],
    ["a role alone", { "X-Work-Role": "hauls" }, together],
    ["a role with kind only", { "X-Work-Kind": "k", "X-Work-Role": "hauls" }, together],
    ["a role with cycle only", { "X-Work-Cycle": "c", "X-Work-Role": "hauls" }, together],
    ["an empty role", { ...ok, "X-Work-Role": "" }, chars("X-Work-Role")],
    ["a role of 65", { ...ok, "X-Work-Role": "r".repeat(65) }, chars("X-Work-Role")],
    ["a repeated role", { ...ok, "X-Work-Role": ["extracts", "hauls"] }, "X-Work-Role must be sent once"],
  ])("refuses %s", async (_name, headers, message) => {
    const res = await act("refuel", { units: 5 }, headers);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message } });
    expect(verdicts).not.toHaveBeenCalled();
    expect([...gateway.calls, ...agent.calls]).toHaveLength(0);
  });

  it("ignores the headers on a route that does not read them", async () => {
    const res = await act("orbit", undefined, { "X-Work-Kind": "" });

    expect(res.status).toBe(200);
    for (const call of [...gateway.calls, ...agent.calls]) expect(labelOf(call.headers)).toEqual({});
  });
});
