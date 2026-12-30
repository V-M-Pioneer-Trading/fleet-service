import { config } from "../config";
import { FORWARDED_HEADERS, UpstreamError } from "./errors";

/**
 * Builds a SpaceTraders path, URL-encoding every caller-supplied segment.
 *
 * Symbols arrive from the URL path and are interpolated into the upstream
 * request, so an unencoded `..` (or `?`, or `#`) in one lets a caller steer
 * the request at a gateway route this service never meant to expose —
 * `/proxy/my/ships/../../agent/orbit` normalises to `/proxy/agent/orbit`.
 * Every path this service sends upstream is built here.
 */
export const shipPath = (shipSymbol: string, action: string): string =>
  `/my/ships/${encodeURIComponent(shipSymbol)}/${action}`;

/** The waypoint is well-formed (`SECTOR-SYSTEM-ID`), so its system is everything before the last dash. */
export const constructionSupplyPath = (waypointSymbol: string): string => {
  const system = waypointSymbol.slice(0, waypointSymbol.lastIndexOf("-"));
  return `/systems/${encodeURIComponent(system)}/waypoints/${encodeURIComponent(waypointSymbol)}/construction/supply`;
};

export const contractPath = (contractId: string, action: string): string =>
  `/my/contracts/${encodeURIComponent(contractId)}/${action}`;

/**
 * Pulls the human-readable reason out of an upstream error body.
 *
 * SpaceTraders (and st-gateway, which passes its bodies through) answers with
 * `{ error: { message, code } }`. Surfacing that message is what makes a 400
 * actionable in the UI; the raw body is the fallback for anything else.
 */
const upstreamMessage = (text: string): string => {
  try {
    const message = (JSON.parse(text) as { error?: { message?: unknown } } | null)?.error?.message;
    if (typeof message === "string" && message.length > 0) return message;
  } catch {
    // Not JSON — an HTML error page from a proxy, say. Fall through.
  }
  // Capped: an upstream that answers with a full HTML error page shouldn't
  // have all of it echoed back through this service.
  return text.length > 0 ? text.slice(0, 500) : "upstream request failed";
};

const pacingHeaders = (headers: Headers): Record<string, string> => {
  const pacing: Record<string, string> = {};
  for (const name of FORWARDED_HEADERS) {
    const value = headers.get(name);
    // `Headers.get` joins duplicates with a comma. st-gateway sends each of
    // these once, so a doubled one came from an intermediary — and relaying
    // "3, 9" as a Retry-After parses to NaN at the other end, which is worse
    // than relaying the first of the two.
    if (value !== null) pacing[name] = value.split(",")[0].trim();
  }
  return pacing;
};

/**
 * Sends one request to SpaceTraders through st-gateway.
 *
 * No game credential travels: st-gateway injects the agent token itself
 * (auth-design.md decision 5). `authorization` is the caller's own Clerk
 * session, already verified by server.ts, forwarded verbatim so st-gateway can
 * derive queue priority from a verified identity (decision 2): a human session
 * earns the interactive lane, a machine token (automation-service's M2M) or
 * nothing queues as background. Nothing here is a caller's to spoof.
 *
 * Every non-2xx, unreadable, or timed-out response becomes an UpstreamError so
 * server.ts's handler can map it to a status; nothing here fails silently.
 */
export async function spaceTradersRequest<T>(
  method: string,
  path: string,
  authorization: string | undefined,
  body?: unknown
): Promise<T> {
  return upstreamRequest<T>("st-gateway", `${config.gatewayProxyUrl}/proxy${path}`, method, path, authorization, body);
}

/**
 * The shared transport of every JSON call this service makes to an upstream it
 * relays answers from (st-gateway, and agent-service's stored copy): same
 * deadline, same error mapping, same pacing headers. `who` only names the
 * upstream in a message.
 */
export async function upstreamRequest<T>(
  who: string,
  url: string,
  method: string,
  path: string,
  authorization: string | undefined,
  body?: unknown
): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(authorization !== undefined ? { Authorization: authorization } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(config.upstreamTimeoutMs),
    });
    // Read inside the same guard: a connection dropped mid-body is the same
    // class of failure as one that never connected, and leaves `text` unusable.
    text = await res.text();
  } catch (err) {
    // Unreachable upstream (st-gateway or agent-service), DNS failure, a truncated body, or the timeout
    // above. 504 rather than a bare 500: the fault is upstream and the caller
    // may retry.
    throw new UpstreamError(504, `${who} did not answer ${method} ${path}: ${(err as Error).message}`);
  }

  if (!res.ok) {
    throw new UpstreamError(res.status, upstreamMessage(text), pacingHeaders(res.headers));
  }

  if (text.length === 0) return undefined as T;

  try {
    return JSON.parse(text) as T;
  } catch {
    // A 2xx whose body isn't JSON means the gateway answered with something
    // this service can't pass on — surfaced as a 502 rather than crashing the
    // request handler with a SyntaxError and reporting a generic 500.
    throw new UpstreamError(502, `${who} returned a non-JSON body for ${method} ${path}`);
  }
}
