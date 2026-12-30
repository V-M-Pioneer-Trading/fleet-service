// Shapes for the SpaceTraders endpoints this service proxies.
// Request bodies are closed: tsoa answers 400 for a field not listed, which is intended.
// Response bodies are passed through as-is (this service forwards and wraps errors, never
// transforms), so the response shapes below only document them for the OpenAPI spec and are
// not validated at runtime. Each response model is open (`[key: string]: unknown`), so an
// upstream field not listed here still reaches the caller, and the spec says so.
// Field sets follow SpaceTraders API 2.3.0; a field is required only where upstream
// guarantees it and command-interface reads it as present.

// --- response models (open) ---

export interface RouteWaypoint {
  [key: string]: unknown;
  symbol?: string;
  type?: string;
  systemSymbol?: string;
  x?: number;
  y?: number;
}

export interface ShipRoute {
  [key: string]: unknown;
  destination?: RouteWaypoint;
  origin?: RouteWaypoint;
  departureTime?: string;
  arrival?: string;
}

export interface ShipNav {
  [key: string]: unknown;
  systemSymbol?: string;
  waypointSymbol?: string;
  route?: ShipRoute;
  status?: string;
  flightMode?: string;
}

export interface ShipFuelConsumed {
  [key: string]: unknown;
  amount?: number;
  timestamp?: string;
}

export interface ShipFuel {
  [key: string]: unknown;
  current?: number;
  capacity?: number;
  consumed?: ShipFuelConsumed;
}

export interface CargoItem {
  [key: string]: unknown;
  symbol: string;
  name: string;
  description: string;
  units: number;
}

export interface ShipCargo {
  [key: string]: unknown;
  capacity: number;
  units: number;
  inventory: CargoItem[];
}

export interface Cooldown {
  [key: string]: unknown;
  shipSymbol: string;
  totalSeconds: number;
  remainingSeconds: number;
  expiration?: string;
}

export interface ExtractionYield {
  [key: string]: unknown;
  symbol?: string;
  units?: number;
}

export interface Extraction {
  [key: string]: unknown;
  shipSymbol?: string;
  yield?: ExtractionYield;
}

export interface MarketTransaction {
  [key: string]: unknown;
  waypointSymbol?: string;
  shipSymbol?: string;
  tradeSymbol?: string;
  type?: string;
  units?: number;
  pricePerUnit?: number;
  totalPrice?: number;
  timestamp?: string;
}

export interface Agent {
  [key: string]: unknown;
  accountId?: string;
  symbol?: string;
  headquarters?: string;
  credits?: number;
  startingFaction?: string;
  shipCount?: number;
}

export interface ShipConditionEvent {
  [key: string]: unknown;
  symbol?: string;
  component?: string;
  name?: string;
  description?: string;
}

export interface WaypointModifier {
  [key: string]: unknown;
  symbol?: string;
  name?: string;
  description?: string;
}

export interface ShipSurveyDeposit {
  [key: string]: unknown;
  symbol: string;
}

/** A survey as the survey route answers it. The closed `Survey` below is the request-side twin. */
export interface ShipSurvey {
  [key: string]: unknown;
  signature: string;
  symbol: string;
  deposits: ShipSurveyDeposit[];
  expiration: string;
  size: string;
}

export interface ContractTerms {
  [key: string]: unknown;
  deadline?: string;
}

export interface Contract {
  [key: string]: unknown;
  id?: string;
  factionSymbol?: string;
  type?: string;
  terms?: ContractTerms;
  accepted?: boolean;
  fulfilled?: boolean;
  expiration?: string;
  deadlineToAccept?: string;
}

// --- response bodies, one per route ---

export interface OrbitShipResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav };
}

export interface DockShipResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav };
}

export interface NavigateShipResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav; fuel?: ShipFuel; events?: ShipConditionEvent[] };
}

export interface JumpShipResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav; cooldown?: Cooldown; transaction?: MarketTransaction; agent?: Agent };
}

export interface WarpShipResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav; fuel?: ShipFuel };
}

export interface PatchNavResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; nav?: ShipNav; fuel?: ShipFuel; events?: ShipConditionEvent[] };
}

export interface ExtractResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    extraction?: Extraction;
    cooldown?: Cooldown;
    cargo?: ShipCargo;
    modifiers?: WaypointModifier[];
    events?: ShipConditionEvent[];
  };
}

export interface ExtractWithSurveyResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    extraction?: Extraction;
    cooldown?: Cooldown;
    cargo?: ShipCargo;
    events?: ShipConditionEvent[];
  };
}

export interface SurveyResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cooldown?: Cooldown; surveys?: ShipSurvey[] };
}

export interface RefuelShipResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    agent?: Agent;
    fuel?: ShipFuel;
    transaction?: MarketTransaction;
    cargo?: ShipCargo;
  };
}

/** What a part needs from the ship; every field is optional in the game's spec. */
export interface ShipRequirements {
  [key: string]: unknown;
  power?: number;
  crew?: number;
  slots?: number;
}

export interface ShipMount {
  [key: string]: unknown;
  symbol: string;
  name: string;
  description?: string;
  strength?: number;
  deposits?: string[];
  requirements: ShipRequirements;
}

export interface ShipModule {
  [key: string]: unknown;
  symbol: string;
  name: string;
  description?: string;
  capacity?: number;
  range?: number;
  requirements: ShipRequirements;
}

export interface ShipModificationTransaction {
  [key: string]: unknown;
  waypointSymbol: string;
  shipSymbol: string;
  tradeSymbol: string;
  totalPrice: number;
  timestamp: string;
}

export interface InstallMountResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; mounts?: ShipMount[]; cargo?: ShipCargo; transaction?: ShipModificationTransaction };
}

export interface RemoveMountResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; mounts?: ShipMount[]; cargo?: ShipCargo; transaction?: ShipModificationTransaction };
}

export interface InstallModuleResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; modules?: ShipModule[]; cargo?: ShipCargo; transaction?: ShipModificationTransaction };
}

export interface RemoveModuleResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; modules?: ShipModule[]; cargo?: ShipCargo; transaction?: ShipModificationTransaction };
}

export interface CooldownResponse {
  [key: string]: unknown;
  data: Cooldown;
}

export interface CargoResponse {
  [key: string]: unknown;
  data?: ShipCargo;
}

export interface TransferCargoResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cargo?: ShipCargo };
}

export interface JettisonResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cargo?: ShipCargo };
}

export interface ConstructionMaterial {
  [key: string]: unknown;
  tradeSymbol: string;
  required: number;
  fulfilled: number;
}

export interface ConstructionSite {
  [key: string]: unknown;
  symbol: string;
  isComplete: boolean;
  materials: ConstructionMaterial[];
}

export interface ConstructionSupplyResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; construction?: ConstructionSite; cargo?: ShipCargo };
}

export interface NegotiateContractResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; contract?: Contract };
}

export interface SiphonResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    siphon?: { [key: string]: unknown; shipSymbol?: string; yield?: ExtractionYield };
    cooldown?: Cooldown;
    cargo?: ShipCargo;
    events?: ShipConditionEvent[];
  };
}

export interface RefineResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    cargo?: ShipCargo;
    cooldown?: Cooldown;
    produced?: { [key: string]: unknown; tradeSymbol?: string; units?: number }[];
    consumed?: { [key: string]: unknown; tradeSymbol?: string; units?: number }[];
  };
}

export interface ScannedSystem {
  [key: string]: unknown;
  symbol?: string;
  type?: string;
  x?: number;
  y?: number;
}

export interface ScannedWaypoint {
  [key: string]: unknown;
  symbol?: string;
  type?: string;
  systemSymbol?: string;
  x?: number;
  y?: number;
}

export interface ScannedShip {
  [key: string]: unknown;
  symbol?: string;
}

export interface ScanSystemsResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cooldown?: Cooldown; systems?: ScannedSystem[] };
}

export interface ScanWaypointsResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cooldown?: Cooldown; waypoints?: ScannedWaypoint[] };
}

export interface ScanShipsResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; cooldown?: Cooldown; ships?: ScannedShip[] };
}

export interface ChartResponse {
  [key: string]: unknown;
  data?: {
    [key: string]: unknown;
    chart?: { [key: string]: unknown; waypointSymbol?: string };
    waypoint?: ScannedWaypoint;
    transaction?: MarketTransaction;
    agent?: Agent;
  };
}

export interface RepairResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; ship?: { [key: string]: unknown; symbol?: string }; transaction?: MarketTransaction };
}

export interface ScrapResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; agent?: Agent; transaction?: MarketTransaction };
}

/** What the game would charge (repair) or pay (scrap) now. A read of the game, so the route needs `fleet:control`. */
export interface ShipPriceResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; transaction?: MarketTransaction };
}

export interface DeliverContractResponse {
  [key: string]: unknown;
  data?: { [key: string]: unknown; contract?: Contract; cargo?: ShipCargo };
}

// --- request bodies (closed) ---

export interface NavigateRequestBody {
  waypointSymbol: string;
}

/** Jump and warp both take the destination waypoint: a gate waypoint, or one in another system. */
export interface JumpRequestBody {
  waypointSymbol: string;
}

export interface WarpRequestBody {
  waypointSymbol: string;
}

export interface SurveyDeposit {
  symbol: string;
}

export interface Survey {
  signature: string;
  symbol: string;
  deposits: SurveyDeposit[];
  expiration: string;
  size: "SMALL" | "MODERATE" | "LARGE";
}

export interface ExtractRequestBody {
  survey?: Survey;
}

export interface RefuelRequestBody {
  units?: number;
  fromCargo?: boolean;
}

/** Body of the four mount and module calls: the part's symbol, forwarded verbatim. */
export interface ShipPartRequestBody {
  symbol: string;
}

export interface DeliverContractRequestBody {
  shipSymbol: string;
  tradeSymbol: string;
  units: number;
}

export interface PatchNavRequestBody {
  flightMode: "DRIFT" | "STEALTH" | "CRUISE" | "BURN";
}

export interface JettisonRequestBody {
  symbol: string;
  /** @isInt @minimum 1 */
  units: number;
}

export interface ConstructionSupplyRequestBody {
  /** The waypoint of the site the ship is at. @pattern ^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+$ */
  waypointSymbol: string;
  /** @minLength 1 */
  tradeSymbol: string;
  /** @isInt @minimum 1 */
  units: number;
}

export interface RefineRequestBody {
  produce: "IRON" | "COPPER" | "SILVER" | "GOLD" | "ALUMINUM" | "PLATINUM" | "URANITE" | "MERITIUM" | "FUEL";
}

export interface TransferCargoRequestBody {
  tradeSymbol: string;
  units: number;
  shipSymbol: string;
}

/** The refusal of a game read that needs `fleet:control` and was asked without it (403). */
export interface ScopeErrorBody {
  error: { message: string };
}

/** The refusal the autopilot gate answers on a gated route (409 or 503); `code` tells which. */
export interface HandControlErrorBody {
  error: {
    code: "ship_on_autopilot" | "autopilot_state_unavailable";
    message: string;
  };
}
