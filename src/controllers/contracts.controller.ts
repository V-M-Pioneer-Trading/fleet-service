import { Body, Controller, Header, Path, Post, Request, Response, Route, Tags } from "@tsoa/runtime";
import type { Request as ExpressRequest } from "express";
import { requireHandControl } from "../handControl";
import { config } from "../config";
import { spaceTradersAction } from "../copy";
import { contractPath } from "../spacetraders/client";
import { DeliverContractRequestBody, DeliverContractResponse, HandControlErrorBody } from "../spacetraders/types";

@Route("contracts")
@Tags("contracts")
export class ContractsController extends Controller {
  /**
   * Deliver cargo against a contract. Calls SpaceTraders' deliver-contract, then records the
   * delivery in agent-service's contract history. If that recording call fails, the
   * SpaceTraders delivery (already completed) is still returned to the caller — there's
   * nothing to roll back, and losing delivery history shouldn't hide a successful gameplay
   * action.
   */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{contractId}/deliver")
  public async deliver(
    @Request() req: ExpressRequest,
    @Path() contractId: string,
    @Header("Authorization") authorization: string | undefined,
    @Body() body: DeliverContractRequestBody,
  ): Promise<DeliverContractResponse> {
    // Before SpaceTraders and before the delivery record: a refusal reaches neither.
    await requireHandControl(req, body.shipSymbol);
    // spaceTradersAction: the game call, then the answer is forwarded to agent-service's stored
    // copy (best effort, 2 s, meta#297); then the delivery is recorded below. (Not in the JSDoc
    // above: that text is the OpenAPI description and a change would need a consumer refresh.)
    const result = await spaceTradersAction<DeliverContractResponse>(
      "POST",
      contractPath(contractId, "deliver"),
      authorization,
      body
    );

    await recordDelivery(contractId, body, authorization);

    return result;
  }
}

/**
 * `authorization` is the caller's own header, forwarded verbatim so that
 * agent-service can introspect the same token and require `fleet:control` on
 * this route (meta#80 step 6, closing meta#71). It is sent here, to
 * st-gateway and on the `/copy` calls (src/copy.ts), and nowhere else, and it never reaches a log line: neither log
 * call below mentions it, and a fetch error does not carry request headers.
 */
async function recordDelivery(
  contractId: string,
  body: DeliverContractRequestBody,
  authorization: string | undefined
): Promise<void> {
  // Encoded for the same reason as the SpaceTraders paths: contractId is
  // caller-supplied and would otherwise be able to steer this at another
  // agent-service route.
  const url = `${config.agentServiceUrl}/contracts/${encodeURIComponent(contractId)}/deliveries`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authorization !== undefined ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify({
        shipSymbol: body.shipSymbol,
        tradeSymbol: body.tradeSymbol,
        units: body.units,
      }),
      // Without a deadline a hung agent-service holds the caller's delivery
      // response open, even though this call is best-effort bookkeeping.
      signal: AbortSignal.timeout(config.upstreamTimeoutMs),
    });
    if (!res.ok) {
      // contractId is caller-supplied and reaches the log verbatim: a raw
      // newline in it forges a second log line. JSON.stringify escapes it (and
      // quotes it, so the boundary is visible). The body is capped for the
      // same reason the client caps an upstream message — an agent-service
      // HTML error page shouldn't become kilobytes of log per request.
      console.error(
        `agent-service rejected delivery record for contract ${JSON.stringify(contractId)}: ` +
          `${String(res.status)} ${(await res.text()).slice(0, 500)}`
      );
    }
  } catch (err) {
    console.error(
      `failed to reach agent-service to record delivery for contract ${JSON.stringify(contractId)}:`,
      err
    );
  }
}
