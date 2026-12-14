/**
 * @file meta#199: a visitor can look, never touch. Every mutating operation of the committed
 * openapi.json refuses a caller with no session, a bad token, a malformed body or an oversized
 * one with 401, and nothing reaches st-gateway or agent-service (`global.fetch` is the counting
 * fake of both). The routes are read from the spec, never listed by hand.
 */
import fs from "fs";
import path from "path";
import request from "supertest";
import { bearer, inactiveBearer } from "../testSupport/authTokens";
import { createTestApp } from "../testSupport/createTestApp";

interface Spec {
  paths: Record<string, Record<string, unknown>>;
}
const spec = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "openapi.json"), "utf8")) as Spec;
const MUTATING = ["post", "put", "patch", "delete"] as const;
const writes = Object.entries(spec.paths).flatMap(([p, methods]) =>
  MUTATING.filter((m) => m in methods).map((method) => ({ method, url: p.replace(/\{\w+\}/g, "x") })),
);

const MALFORMED = "{not json";
// express.json()'s default limit is 100kb
const OVERSIZED = JSON.stringify({ pad: "a".repeat(200 * 1024) });
const JSON_TYPE = "application/json";

describe("write refusal for a caller with no valid session", () => {
  const app = createTestApp();
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("the spec yields mutating routes", () => {
    expect(writes.length).toBeGreaterThan(0);
  });

  it("every one answers 401 to no header (empty, malformed, oversized body) and to a bad token, and calls nothing", async () => {
    for (const { method, url } of writes) {
      const label = `${method.toUpperCase()} ${url}`;
      const answers = [
        await request(app)[method](url),
        await request(app)[method](url).set("Content-Type", JSON_TYPE).send(MALFORMED),
        await request(app)[method](url).set("Content-Type", JSON_TYPE).send(OVERSIZED),
        await request(app)[method](url).set("Authorization", inactiveBearer()),
        await request(app)[method](url).set("Authorization", inactiveBearer()).set("Content-Type", JSON_TYPE).send(MALFORMED),
        await request(app)[method](url).set("Authorization", inactiveBearer()).set("Content-Type", JSON_TYPE).send(OVERSIZED),
      ].map((res) => res.status);
      expect([label, ...answers]).toEqual([label, 401, 401, 401, 401, 401, 401]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The guard runs first, so a caller who is allowed still gets the body's own refusal.
  it("an authorized caller still gets 400 for a malformed body and 413 for an oversized one", async () => {
    const url = "/api/fleet/v1/ships/X/navigate";
    const bad = await request(app).post(url).set("Authorization", bearer()).set("Content-Type", JSON_TYPE).send(MALFORMED);
    const big = await request(app).post(url).set("Authorization", bearer()).set("Content-Type", JSON_TYPE).send(OVERSIZED);
    expect([bad.status, big.status]).toEqual([400, 413]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
