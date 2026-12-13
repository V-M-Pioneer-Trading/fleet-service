/**
 * @file Real local HTTP stubs: the center, st-gateway and agent-service.
 *
 * Used by the wiring suite, which leaves `global.fetch` alone so that every
 * outbound request this service makes is a real request one of these
 * receives, headers and all.
 */

import { createServer, type IncomingHttpHeaders, type Server } from "http";
import type { AddressInfo } from "net";
import { answerFor } from "./authTokens";

export interface Recorded {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface Stub {
  url: string;
  calls: Recorded[];
  close(): Promise<void>;
}

type Reply = (req: Recorded) => { status: number; body: unknown; headers?: Record<string, string> };

export async function startStub(reply: Reply): Promise<Stub> {
  const calls: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      calls.push(recorded);
      const { status, body: out, headers } = reply(recorded);
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(typeof out === "string" ? out : JSON.stringify(out)); // a string is sent verbatim
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

export const STUB_SECRET = "stub-introspection-secret";

/** A center speaking the contract, for the tokens in authTokens.ts. */
export const startStubCenter = () =>
  startStub((req) => {
    if (req.headers["x-introspection-secret"] !== STUB_SECRET) return { status: 401, body: {} };
    const token = new URLSearchParams(req.body).get("token") ?? "";
    const answer = answerFor(token);
    if (answer.state !== "active") return { status: 200, body: { active: false } };
    const { sub, kind, scopes } = answer.identity;
    return {
      status: 200,
      body: { active: true, sub, kind, scope: scopes.join(" "), exp: Math.floor(Date.now() / 1000) + 300 },
    };
  });
