/**
 * @file `createApp` with a stub center, and nothing else changed.
 *
 * Requests still run through the package's real Express adapter and
 * authorizer; only the center's transport is in-process (see authTokens.ts for
 * why). The wiring suite builds its app against a real HTTP stub instead.
 */

import { createExpressAuth } from "@v-m-pioneer-trading/clerk-client";
import { createApp } from "../server";
import type { VerdictSource } from "../handControl";
import { inProcessIntrospector } from "./authTokens";

/** Every ship is hand-controllable unless a test passes its own verdict source. */
const allowAll: VerdictSource = () => Promise.resolve({ kind: "verdict", allowed: true, reason: "" });

export const createTestApp = (verdictSource: VerdictSource = allowAll) =>
  createApp(createExpressAuth(inProcessIntrospector), verdictSource);
