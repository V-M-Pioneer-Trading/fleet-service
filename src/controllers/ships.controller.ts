import { Body, Controller, Get, Header, Patch, Path, Post, Request, Response, Route, SuccessResponse, Tags } from "@tsoa/runtime";
import type { Request as ExpressRequest } from "express";
import { requireHandControl } from "../handControl";
import { readLabel } from "../label";
import { readCopyShip, spaceTradersAction, spaceTradersObservedAction } from "../copy";
import { hasScope } from "@v-m-pioneer-trading/clerk-client";
import { SCOPE_FLEET_CONTROL } from "../auth";
import { constructionSupplyPath, shipPath, spaceTradersRequest } from "../spacetraders/client";
import { UpstreamError } from "../spacetraders/errors";
import {
  CargoResponse,
  ConstructionSupplyRequestBody,
  ConstructionSupplyResponse,
  CooldownResponse,
  DockShipResponse,
  HandControlErrorBody,
  ExtractRequestBody,
  ExtractResponse,
  ExtractWithSurveyResponse,
  JumpRequestBody,
  JumpShipResponse,
  NavigateRequestBody,
  NavigateShipResponse,
  WarpRequestBody,
  WarpShipResponse,
  OrbitShipResponse,
  PatchNavRequestBody,
  PatchNavResponse,
  InstallModuleResponse,
  JettisonRequestBody,
  JettisonResponse,
  ChartResponse,
  RefineRequestBody,
  RefineResponse,
  RepairResponse,
  ScanShipsResponse,
  ScanSystemsResponse,
  ScanWaypointsResponse,
  ScrapResponse,
  ScopeErrorBody,
  ShipPriceResponse,
  SiphonResponse,
  NegotiateContractResponse,
  InstallMountResponse,
  RefuelRequestBody,
  RemoveModuleResponse,
  RemoveMountResponse,
  ShipPartRequestBody,
  RefuelShipResponse,
  Survey,
  SurveyResponse,
  TransferCargoRequestBody,
  TransferCargoResponse,
} from "../spacetraders/types";

/** A read that calls the game: any session may use a GET, so these ask for the scope themselves, before the call. */
const requireFleetControl = (req: ExpressRequest): void => {
  if (req.res && hasScope(req.res, SCOPE_FLEET_CONTROL)) return;
  throw new UpstreamError(403, `This read calls the game and needs the ${SCOPE_FLEET_CONTROL} scope.`);
};

// `Authorization` on every route here is the Clerk session server.ts's auth
// middleware already verified before a request reaches a controller method.
// It is declared again as a parameter only so it can be forwarded verbatim to
// st-gateway, which derives queue priority from it (auth-design.md decision
// 2). No SpaceTraders credential passes through here: st-gateway injects the
// agent token itself (decision 5).
@Route("ships")
@Tags("ships")
export class ShipsController extends Controller {
  /** Move a ship from docked to orbit at its current waypoint. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/orbit")
  public async orbit(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string
  ): Promise<OrbitShipResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "orbit"), authorization);
  }

  /** Dock a ship at its current waypoint. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/dock")
  public async dock(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string
  ): Promise<DockShipResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "dock"), authorization);
  }

  /** Navigate a ship (must be in orbit) to a waypoint in the same system. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/navigate")
  public async navigate(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: NavigateRequestBody,
  ): Promise<NavigateShipResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "navigate"), authorization, body);
  }

  /** Jump a ship in orbit at a jump gate to the gate waypoint of a connected system. Buys one antimatter at the market price. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/jump")
  public async jump(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: JumpRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<JumpShipResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "jump"), authorization, body, label);
  }

  /** Warp a ship in orbit, with a warp drive fitted, to a waypoint in another system. Spends fuel. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/warp")
  public async warp(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: WarpRequestBody,
  ): Promise<WarpShipResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "warp"), authorization, body);
  }

  /** Extract resources at the ship's current waypoint. Optionally targets a prior survey. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service with the answer; the action moves no credits, so it makes no ledger entry. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/extract")
  public async extract(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body?: ExtractRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<ExtractResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "extract"), authorization, body, label);
  }

  /** Extract resources using a previously created survey. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service with the answer; the action moves no credits, so it makes no ledger entry. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/extract/survey")
  public async extractWithSurvey(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: Survey,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<ExtractWithSurveyResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "extract/survey"), authorization, body, label);
  }

  /** Create a resource survey at the ship's current waypoint. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/survey")
  public async survey(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string
  ): Promise<SurveyResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "survey"), authorization);
  }

  /** Refuel a docked ship at a waypoint with a market that sells fuel. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/refuel")
  public async refuel(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body?: RefuelRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<RefuelShipResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "refuel"), authorization, body, label);
  }

  /** Install a mount from the cargo hold. The game requires the ship docked at a waypoint with a Shipyard trait and the mount in the hold, and charges a flat fee per mount. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/mounts/install")
  public async installMount(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: ShipPartRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<InstallMountResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "mounts/install"), authorization, body, label);
  }

  /** Remove an installed mount to the cargo hold. The game requires the ship docked at a waypoint with a Shipyard trait, and charges a flat fee per mount. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/mounts/remove")
  public async removeMount(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: ShipPartRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<RemoveMountResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "mounts/remove"), authorization, body, label);
  }

  /** Install a module from the cargo hold ("The module must be in your cargo."). The game documents no dock or shipyard rule for modules; its fee is per slot the module occupies (Shipyard.json:39). A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/modules/install")
  public async installModule(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: ShipPartRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<InstallModuleResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "modules/install"), authorization, body, label);
  }

  /** Remove an installed module ("The module will be placed in cargo."). The game documents no dock or shipyard rule for modules; its fee is per slot the module occupies (Shipyard.json:39). A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/modules/remove")
  public async removeModule(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: ShipPartRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<RemoveModuleResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "modules/remove"), authorization, body, label);
  }

  /** Get the ship's current cooldown (e.g. after extract/survey). */
  @Response(204, "No active cooldown: SpaceTraders answers with no body.")
  @Get("{shipSymbol}/cooldown")
  // Answered from agent-service's stored copy: no game request.
  public async cooldown(
    @Path() shipSymbol: string,
    @Header("Authorization") authorization: string
  ): Promise<CooldownResponse> {
    const { cooldown } = await readCopyShip(shipSymbol, authorization);
    if (cooldown === undefined || cooldown.remainingSeconds <= 0) {
      this.setStatus(204);
      return undefined as unknown as CooldownResponse;
    }
    return { data: cooldown };
  }

  /** Get the ship's current cargo hold contents. */
  @Get("{shipSymbol}/cargo")
  // Answered from agent-service's stored copy: no game request.
  public async cargo(
    @Path() shipSymbol: string,
    @Header("Authorization") authorization: string
  ): Promise<CargoResponse> {
    const { cargo } = await readCopyShip(shipSymbol, authorization);
    if (cargo === undefined) {
      throw new UpstreamError(502, "agent-service answered the copy of this ship without a cargo");
    }
    return { data: cargo };
  }

  /** Set the ship's flight mode (CRUISE, BURN, DRIFT, STEALTH), used on subsequent navigation. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Patch("{shipSymbol}/nav")
  public async patchNav(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: PatchNavRequestBody,
  ): Promise<PatchNavResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("PATCH", shipPath(shipSymbol, "nav"), authorization, body);
  }

  /** Transfer cargo from this ship to another ship at the same waypoint. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service with the answer; the action moves no credits, so it makes no ledger entry. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/transfer")
  public async transferCargo(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: TransferCargoRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<TransferCargoResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    await requireHandControl(req, body.shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "transfer"), authorization, body, label);
  }

  /** Jettison cargo into space: the goods are lost. The game decides whether the ship may; nothing is checked here. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/jettison")
  public async jettison(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: JettisonRequestBody,
  ): Promise<JettisonResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "jettison"), authorization, body);
  }

  /** Give units of a good in the ship's hold to the construction site it is at: one game call, and the game decides what it accepts. After a 5xx or no answer the goods may have been taken: read the hold and the site again before another press. */
  @SuccessResponse(201, "Created")
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/construction/supply")
  public async supplyConstruction(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: ConstructionSupplyRequestBody,
  ): Promise<ConstructionSupplyResponse> {
    await requireHandControl(req, shipSymbol);
    const gameBody = { shipSymbol, tradeSymbol: body.tradeSymbol, units: body.units };
    const answer = await spaceTradersObservedAction<ConstructionSupplyResponse>("construction-supply", constructionSupplyPath(body.waypointSymbol), authorization, undefined, gameBody);
    this.setStatus(201);
    return answer;
  }

  /** Negotiate a new contract with the faction at the ship's waypoint. The game decides whether it may; nothing is checked here. */
  @SuccessResponse(201, "Created")
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/negotiate/contract")
  public async negotiateContract(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<NegotiateContractResponse> {
    await requireHandControl(req, shipSymbol);
    const answer = await spaceTradersAction<NegotiateContractResponse>("POST", shipPath(shipSymbol, "negotiate/contract"), authorization);
    this.setStatus(201);
    return answer;
  }

  /** Siphon gas at a gas giant: needs a siphon mount and a gas processor. The game decides; nothing is checked here. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service with the answer; the action moves no credits, so it makes no ledger entry. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/siphon")
  public async siphon(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<SiphonResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "siphon"), authorization, undefined, label);
  }

  /** Refine cargo into the chosen product: needs a refinery module. The game decides whether the hold has what it takes. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service with the answer; the action moves no credits, so it makes no ledger entry. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/refine")
  public async refine(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Body() body: RefineRequestBody,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<RefineResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "refine"), authorization, body, label);
  }

  /** Scan for systems: needs a sensor array. The answer also goes into the stored universe data. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/scan/systems")
  public async scanSystems(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<ScanSystemsResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersObservedAction("scan-systems", shipPath(shipSymbol, "scan/systems"), authorization);
  }

  /** Scan for waypoints: needs a sensor array. The answer also goes into the stored universe data. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/scan/waypoints")
  public async scanWaypoints(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<ScanWaypointsResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersObservedAction("scan-waypoints", shipPath(shipSymbol, "scan/waypoints"), authorization);
  }

  /** Scan for ships: needs a sensor array. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/scan/ships")
  public async scanShips(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<ScanShipsResponse> {
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "scan/ships"), authorization);
  }

  /** Chart the waypoint the ship is at. The answer also goes into the stored universe data. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/chart")
  public async chart(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<ChartResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersObservedAction("chart", shipPath(shipSymbol, "chart"), authorization, label);
  }

  /** Repair the ship at a shipyard; costs credits. The game decides; nothing is checked here. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/repair")
  public async repair(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<RepairResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "repair"), authorization, undefined, label);
  }

  /** Scrap the ship at a shipyard: it is gone for good and the game pays out its value. The game decides; nothing is checked here. A work label (`X-Work-Kind` with `X-Work-Cycle`, `X-Work-Contract` optional, the route of the work in `X-Work-From`, `X-Work-To` and `X-Work-Good`, and the role in it in `X-Work-Role` (`extracts` or `hauls`), each optional on its own; all 1-64 printable ASCII characters 0x20-0x7E, sent once) is passed to agent-service, which stores it with the ledger entry; without one the action counts as made by hand. An invalid or half label is a 400. */
  @Response<HandControlErrorBody>(409, "The ship is on autopilot: take manual control first.")
  @Response<HandControlErrorBody>(503, "The autopilot state could not be confirmed; the ship was not acted on.")
  @Post("{shipSymbol}/scrap")
  public async scrap(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
    @Header("X-Work-Kind") _workKind?: string,
    @Header("X-Work-Cycle") _workCycle?: string,
    @Header("X-Work-Contract") _workContract?: string,
    @Header("X-Work-From") _workFrom?: string,
    @Header("X-Work-To") _workTo?: string,
    @Header("X-Work-Good") _workGood?: string,
    @Header("X-Work-Role") _workRole?: string,
  ): Promise<ScrapResponse> {
    const label = readLabel(req);
    await requireHandControl(req, shipSymbol);
    return spaceTradersAction("POST", shipPath(shipSymbol, "scrap"), authorization, undefined, label);
  }

  /** What repairing this ship would cost now. A read of the game, so it needs `fleet:control` like a mutation; no hand-control gate. */
  @Response<ScopeErrorBody>(403, "The session does not carry fleet:control.")
  @Get("{shipSymbol}/repair")
  public async repairPrice(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<ShipPriceResponse> {
    requireFleetControl(req);
    return spaceTradersRequest("GET", shipPath(shipSymbol, "repair"), authorization);
  }

  /** What scrapping this ship would pay now. A read of the game, so it needs `fleet:control` like a mutation; no hand-control gate. */
  @Response<ScopeErrorBody>(403, "The session does not carry fleet:control.")
  @Get("{shipSymbol}/scrap")
  public async scrapPrice(
    @Path() shipSymbol: string,
    @Request() req: ExpressRequest,
    @Header("Authorization") authorization: string,
  ): Promise<ShipPriceResponse> {
    requireFleetControl(req);
    return spaceTradersRequest("GET", shipPath(shipSymbol, "scrap"), authorization);
  }
}
