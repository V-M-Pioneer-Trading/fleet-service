/**
 * @file Test credentials: opaque strings, and what a stub center says of them.
 *
 * fleet-service no longer verifies a token (auth-design.md decision 21), so a
 * test token is not a signed JWT; it is a string the stub center recognises.
 * Two stubs speak the same table:
 *
 * - {@link inProcessIntrospector}, for the controller suites. They replace
 *   `global.fetch` to fake st-gateway and agent-service, and the package calls
 *   the center through that same `fetch`, so a real HTTP center would collide
 *   with their mocks. Only the transport differs: the adapter, the authorizer
 *   and every message are the package's real ones.
 * - `stubCenter.ts`, a real local HTTP center, for the wiring suite.
 */

import type { CenterAnswer, Introspector } from "@v-m-pioneer-trading/clerk-client";

export const TEST_ACTOR = "user_2TestOperator";

export const CONTROL_TOKEN = "test-token-fleet-control";
export const MACHINE_TOKEN = "test-token-machine";
export const SESSION_TOKEN = "test-token-session-no-scope";
export const INACTIVE_TOKEN = "test-token-inactive";
export const WRONG_SCOPE_TOKEN = "test-token-wrong-scope";

// Scope strings are literals on purpose, never auth.ts constants: a test
// center that echoed SCOPE_FLEET_CONTROL would keep passing if the constant
// itself drifted from the contract string the center really issues.
const FLEET_CONTROL = "fleet:control";
const NEIGHBOURING_SCOPE = "fleet:read";

/** What the center answers for a bare token. Anything not listed is inactive. */
export const answerFor = (token: string): CenterAnswer => {
  if (token === CONTROL_TOKEN) {
    return { state: "active", identity: { sub: TEST_ACTOR, kind: "operator", scopes: [FLEET_CONTROL] } };
  }
  if (token === MACHINE_TOKEN) {
    return { state: "active", identity: { sub: "automation-service", kind: "machine", scopes: [FLEET_CONTROL] } };
  }
  if (token === WRONG_SCOPE_TOKEN) {
    return { state: "active", identity: { sub: TEST_ACTOR, kind: "operator", scopes: [NEIGHBOURING_SCOPE] } };
  }
  if (token === SESSION_TOKEN) {
    return { state: "active", identity: { sub: TEST_ACTOR, kind: "operator", scopes: [] } };
  }
  return { state: "inactive" };
};

export const inProcessIntrospector: Introspector = {
  introspect: (token: string) => Promise.resolve(answerFor(token)),
};

/** An operator holding `fleet:control`. */
export const bearer = (): string => `Bearer ${CONTROL_TOKEN}`;

/** A signed-in operator who holds no scope at all. */
export const bearerWithoutScope = (): string => `Bearer ${SESSION_TOKEN}`;

/** A token the center answers `{"active": false}` for. */
export const inactiveBearer = (): string => `Bearer ${INACTIVE_TOKEN}`;

/** An operator holding a scope other than `fleet:control`. */
export const bearerWithWrongScope = (): string => `Bearer ${WRONG_SCOPE_TOKEN}`;

/** The autopilot's own token: a machine holding `fleet:control`. */
export const machineBearer = (): string => `Bearer ${MACHINE_TOKEN}`;
