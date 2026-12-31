/**
 * @file The work label (meta#474): what a caller says an action was for, in the
 * headers `X-Work-Kind`, `X-Work-Cycle` and optionally `X-Work-Contract`, and
 * the route of that work (meta#492) in `X-Work-From`, `X-Work-To` and
 * `X-Work-Good`, each optional on its own, as is the ship's role in that work
 * (meta#567) in `X-Work-Role` (`extracts` or `hauls`). Each
 * is 1 to 64 printable ASCII characters (0x20-0x7E), sent once; HTTP itself
 * strips spaces at the ends. Never interpreted: the only place it goes is
 * agent-service's `/copy/apply`, as the same headers. The rules and messages
 * are agent-service's own (its `src/http/label.ts`).
 */
import type { IncomingMessage } from "node:http";
import { UpstreamError } from "./spacetraders/errors";

const VALUE = /^[\x20-\x7e]{1,64}$/;

/** A header's one value; null when it was not sent. */
function one(req: IncomingMessage, name: string): string | null {
  // headersDistinct keeps a repeated header apart; `headers` would join the lines into one value.
  const all = req.headersDistinct[name.toLowerCase()];
  if (all === undefined) return null;
  const [value = ""] = all;
  if (all.length > 1) throw new UpstreamError(400, `${name} must be sent once`);
  if (!VALUE.test(value)) throw new UpstreamError(400, `${name} must be 1 to 64 printable ASCII characters`);
  return value;
}

/** The request's label as the headers to pass on; empty when it has none. A label that is invalid or half given is a 400. */
export function readLabel(req: IncomingMessage): Record<string, string> {
  const kind = one(req, "X-Work-Kind");
  const cycle = one(req, "X-Work-Cycle");
  const optional = ["X-Work-Contract", "X-Work-From", "X-Work-To", "X-Work-Good", "X-Work-Role"].map((name) => [name, one(req, name)] as const);
  const sent = Object.fromEntries(optional.filter(([, value]) => value !== null)) as Record<string, string>;
  if (kind === null && cycle === null && Object.keys(sent).length === 0) return {};
  if (kind === null || cycle === null) {
    throw new UpstreamError(400, "X-Work-Kind and X-Work-Cycle go together, and the other X-Work headers only with them");
  }
  return { "X-Work-Kind": kind, "X-Work-Cycle": cycle, ...sent };
}
