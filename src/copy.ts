/**
 * @file The stored copy of the game state (meta#297), kept by agent-service.
 *
 * Two jobs, both calls to our own backend and never to the game:
 * - `spaceTradersAction` sends one action upstream exactly as before, then tells
 *   the copy what the game answered, so no later read has to ask the game.
 * - `readCopyShip` answers cooldown and cargo from the copy.
 */
import { config } from "./config";
import { spaceTradersRequest, upstreamRequest } from "./spacetraders/client";
import type { Cooldown, ShipCargo } from "./spacetraders/types";

/** Deadline of the forward. Fixed: a slow copy must never hold up an action's answer for longer. */
export const COPY_APPLY_TIMEOUT_MS = 2_000;
/** At most one log line per this long for a failed forward. Fixed. */
export const COPY_LOG_INTERVAL_MS = 60_000;

let lastLoggedAt = Number.NEGATIVE_INFINITY;

const logFailure = (message: string): void => {
  const now = Date.now();
  if (now - lastLoggedAt < COPY_LOG_INTERVAL_MS) return;
  lastLoggedAt = now;
  console.error(message);
};

/** Test hook: forget when the last failure was logged. */
export const resetCopyLogLimit = (): void => {
  lastLoggedAt = Number.NEGATIVE_INFINITY;
};

/**
 * Tells agent-service what the game answered to one action. Never retried (a
 * transfer's receiving side is a delta and would apply twice), never throws:
 * a failure costs the copy an update, which the next reconcile repairs, and
 * must not turn a completed game action into an error for the caller.
 */
async function forwardToCopy(
  method: string,
  path: string,
  body: unknown,
  data: unknown,
  receivedAt: string,
  authorization: string | undefined
): Promise<void> {
  const what = `${method} ${JSON.stringify(path)}`;
  try {
    const res = await fetch(`${config.agentServiceUrl}/copy/apply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authorization !== undefined ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify({ method, path, body: body ?? null, data, receivedAt }),
      signal: AbortSignal.timeout(COPY_APPLY_TIMEOUT_MS),
    });
    if (!res.ok) {
      logFailure(`agent-service did not apply the answer to ${what} to the copy: ${String(res.status)}`);
    }
  } catch (err) {
    logFailure(`failed to reach agent-service to apply the answer to ${what} to the copy: ${(err as Error).message}`);
  }
}

/**
 * One game action (POST or PATCH): the game call, then the forward. The game
 * call is unchanged and happens once; the answer returned is the game's own.
 */
export async function spaceTradersAction<T extends { data?: unknown }>(
  method: "POST" | "PATCH",
  path: string,
  authorization: string | undefined,
  body?: unknown
): Promise<T> {
  const result = await spaceTradersRequest<T>(method, path, authorization, body);
  const receivedAt = new Date().toISOString();
  // A 2xx with no body (not expected from the game) has nothing to forward.
  if ((result as T | undefined)?.data !== undefined) {
    await forwardToCopy(method, path, body, result.data, receivedAt, authorization);
  }
  return result;
}

interface CopyShip {
  cooldown?: Cooldown;
  cargo?: ShipCargo;
}

/** The ship from the copy. An agent-service error is relayed with its status, message and pacing headers. */
export async function readCopyShip(shipSymbol: string, authorization: string | undefined): Promise<CopyShip> {
  const path = `/copy/ships/${encodeURIComponent(shipSymbol)}`;
  const ship = await upstreamRequest<CopyShip | undefined>(
    "agent-service",
    `${config.agentServiceUrl}${path}`,
    "GET",
    path,
    authorization
  );
  return ship ?? {};
}
