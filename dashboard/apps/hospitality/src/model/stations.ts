/**
 * Where a line is made, and the venue's service steps. Pure, so every case a
 * venue can be set up for is asserted in a test.
 *
 * A product (or its category) has a route: "kitchen", "bar", "direct" (served
 * by whoever takes the order: a caña, a tapa already on the counter - no ticket,
 * no screen, served the moment it is sent) or the key of one station ("pizza").
 * A venue has stations, each of a kind (kitchen, bar, other) and serving some
 * rooms (none listed: all of them). A line ordered in a room goes to the first
 * station of its route's kind that serves that room: two rooms each with their
 * own bar and one shared kitchen, a terrace with a kitchen of its own, a pub with
 * no kitchen at all.
 *
 * Every venue keeps working as it did before stations were set up: a venue with
 * no station rows sends each line to its route's name, as lines always went.
 *
 * How a station prepares is the venue's preparation mode, which one station may
 * override: "screen" (the order prints and waits on the kitchen screen until it
 * is bumped), "print" (the order prints at the station and nothing more is
 * tracked: the line is served as it is sent, no screen, no pass) or "none" (no
 * kitchen at all: every line is served by whoever takes it, nothing printed).
 * A venue row from before modes existed reads from its prepStep: on is
 * "screen", off is "none".
 */

import type { StationFire } from "./fire-by-prep";

/** A line with no station: served by whoever took it, never on a screen or a printer. */
export const DIRECT = "";
/** The route that asks for it. */
export const DIRECT_ROUTE = "direct";

export const STATION_KINDS = ["kitchen", "bar", "other"] as const;
export type StationKind = (typeof STATION_KINDS)[number];

/** Routes a category or product picks from, before the venue's own stations. */
export const BUILT_IN_ROUTES = ["kitchen", "bar", DIRECT_ROUTE] as const;

/** How a venue's orders are prepared: tracked on a screen, printed only, or not at all. */
export const PREP_MODES = ["screen", "print", "none"] as const;
export type PrepMode = (typeof PREP_MODES)[number];

/** What one station may choose instead of the venue's mode; empty follows the venue. */
export const STATION_PREP_MODES = ["", "screen", "print"] as const;
export type StationPrepMode = (typeof STATION_PREP_MODES)[number];

export interface Station {
    readonly id: string;
    readonly key: string;
    /** Empty: the kind's built-in name, in the reader's language. */
    readonly name: string;
    readonly kind: StationKind;
    /** Empty: every room. */
    readonly roomIds: readonly string[];
    readonly position: number;
    /** Empty: the venue's mode. Missing on a row read before stations had one. */
    readonly prepMode?: StationPrepMode;
    /** Stagger by prep time here: "" follows the venue, "on" or "off" is this station's own. Missing on a row read before it. */
    readonly fireByPrep?: StationFire;
}

/** A station a screen offers: its key and the name it is shown by. */
export interface StationChoice {
    readonly key: string;
    readonly label: string;
    readonly kind: StationKind;
}

export interface ServiceSteps {
    /** Orders go to the stations; off, every line is served by whoever takes it. Always `prepMode !== "none"`. */
    readonly prep: boolean;
    /** How the stations prepare them (see the top of this file). */
    readonly prepMode: PrepMode;
    /** What a station finishes waits at the pass; off, the station's bump is served. */
    readonly pass: boolean;
    /** A paid table is left to clean before it takes guests again. */
    readonly cleaning: boolean;
    /** Lines of one course are released staggered by their prep time so they finish together (model/fire-by-prep). Off until turned on. */
    readonly fireByPrep: boolean;
}

type VenueSteps = {
    prepStep?: boolean | null;
    prepMode?: string | null;
    passStep?: boolean | null;
    freeAfterPaying?: boolean | null;
    fireByPrep?: boolean | null;
};

/**
 * What a venue made from now on starts with: its kitchen and bar (given on
 * first read, `startingStations`) and no pass, so what a station finishes is
 * served at once - the simple bar stays simple. Only the path that makes a new
 * venue writes it; a venue that exists keeps the steps it has.
 */
export const NEW_VENUE_STEPS = { passStep: false } as const;

/**
 * The preparation mode a venue row has. prepStep off is "none" whatever the
 * mode says, so a row written before modes existed (or by a server that only
 * knew the switch) keeps exactly the behavior it had.
 */
export function prepModeOf(
    venue: Pick<VenueSteps, "prepStep" | "prepMode"> | null | undefined
): PrepMode {
    if (venue?.prepStep === false) return "none";
    return venue?.prepMode === "print" ? "print" : "screen";
}

/** The steps a venue row has; a row from before steps existed reads as every step on. */
export function stepsOf(venue: VenueSteps | null | undefined): ServiceSteps {
    const prepMode = prepModeOf(venue);
    return {
        prep: prepMode !== "none",
        prepMode,
        pass: venue?.passStep !== false,
        cleaning: venue?.freeAfterPaying !== true,
        fireByPrep: venue?.fireByPrep === true
    };
}

/** The columns a venue row stores for a mode: prepStep stays the switch older readers know. */
export function prepColumns(mode: PrepMode): { prepStep: boolean; prepMode: PrepMode } {
    return { prepStep: mode !== "none", prepMode: mode };
}

export function readStationPrepMode(raw: string | null | undefined): StationPrepMode {
    return raw === "screen" || raw === "print" ? raw : "";
}

/**
 * How the station a line went to prepares it: its own choice, else the
 * venue's. A key with no station row (a venue never set up) follows the venue.
 * "none" only when the venue has no preparation, and then no line reaches a
 * station anyway.
 */
export function stationPrepMode(
    key: string,
    stations: readonly Pick<Station, "key" | "prepMode">[],
    venueMode: PrepMode
): PrepMode {
    if (venueMode === "none" || key === DIRECT) return "none";
    return stations.find((s) => s.key === key)?.prepMode || venueMode;
}

export function readKind(raw: string): StationKind {
    return (STATION_KINDS as readonly string[]).includes(raw) ? (raw as StationKind) : "other";
}

function serves(station: Station, roomId: string | null): boolean {
    return roomId === null || station.roomIds.length === 0 || station.roomIds.includes(roomId);
}

/**
 * The station key a line of `route` ordered in `roomId` goes to; `DIRECT` when
 * nobody makes it. `roomId` is null for a check with no table (a bar tab, a
 * takeaway): any station of the kind takes it, the first one first.
 */
export function resolveStation(
    stations: readonly Station[],
    route: string,
    roomId: string | null,
    steps: Pick<ServiceSteps, "prep"> = { prep: true }
): string {
    if (!steps.prep || route === DIRECT_ROUTE || route === DIRECT) return DIRECT;
    // A venue never set up keeps the route as the station, as every line went before stations.
    if (stations.length === 0) return route;
    const builtIn = route === "kitchen" || route === "bar";
    const sorted = [...stations].sort((a, b) => a.position - b.position);
    const candidates = sorted.filter((s) => s.key === route || (builtIn && s.kind === route));
    const own = candidates.find((s) => serves(s, roomId));
    if (own) return own.key;
    // Made somewhere rather than nowhere: a terrace with no kitchen of its own still has its dishes cooked.
    const first = candidates[0];
    if (first) return first.key;
    // A venue with no kitchen (or no bar) serves those itself; a name it never had keeps going to that name.
    return builtIn ? DIRECT : route;
}

/** The name a station is shown and printed by: its own, the kind's for a built-in one, else its key. */
export function stationLabel(
    key: string,
    stations: readonly Pick<Station, "key" | "name" | "kind">[],
    builtIn: (kind: "kitchen" | "bar") => string
): string {
    const own = stations.find((s) => s.key === key);
    if (own?.name) return own.name;
    if (own && own.kind !== "other") return builtIn(own.kind);
    if (key === "kitchen" || key === "bar") return builtIn(key);
    return key;
}

/** The kind of the station a key names, for the messages screen ("kitchen", "bar"); null for any other. */
export function stationKindOf(
    key: string | null,
    stations: readonly Pick<Station, "key" | "kind">[]
): "kitchen" | "bar" | null {
    if (key === null) return null;
    const kind = stations.find((s) => s.key === key)?.kind ?? key;
    return kind === "kitchen" || kind === "bar" ? kind : null;
}

/** A new station's key from its name: lowercase, dashes, never one the venue has. */
export function stationKey(name: string, taken: readonly string[]): string {
    const base =
        name
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 32) || "station";
    const used = new Set([...taken, DIRECT_ROUTE]);
    if (!used.has(base)) return base;
    for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * The stations a venue starts with: its kitchen and bar, and one for every other
 * route name its menu uses - what the migration gives an existing venue, and
 * what a venue made later gets on first read, so neither routes differently.
 */
export function startingStations(
    usedRoutes: ReadonlyArray<string | null>
): Array<Omit<Station, "id" | "roomIds">> {
    const others = [
        ...new Set(
            usedRoutes.flatMap((r) =>
                r && !["kitchen", "bar", DIRECT_ROUTE].includes(r) ? [r] : []
            )
        )
    ].sort();
    return [
        { key: "kitchen", name: "", kind: "kitchen", position: 0 },
        { key: "bar", name: "", kind: "bar", position: 1 },
        ...others.map((r) => ({ key: r, name: r, kind: "other" as const, position: 2 }))
    ];
}

/**
 * A line status at the moment it is fired: a direct line is served there and
 * then, and so is one whose station only prints (the paper is the whole step:
 * nobody bumps it on a screen or takes it from a pass).
 */
export function firedStatus(station: string, mode: PrepMode = "screen"): "sent" | "served" {
    return station === DIRECT || mode !== "screen" ? "served" : "sent";
}

/**
 * Words that make a category a drinks one, accentless and lowercase. The bar
 * makes drinks in every venue Polaris has seen, so a new category named with
 * one goes to the bar unless the person picks another station. The backfill
 * migration (hospitality_drinks_to_bar) matches the same words; a test keeps
 * the two lists identical.
 */
export const DRINK_WORDS = [
    "drink",
    "drinks",
    "beverage",
    "beverages",
    "bebida",
    "bebidas",
    "refresco",
    "refrescos",
    "soda",
    "sodas",
    "beer",
    "beers",
    "cerveza",
    "cervezas",
    "canas",
    "wine",
    "wines",
    "vino",
    "vinos",
    "cava",
    "cavas",
    "champagne",
    "champan",
    "cocktail",
    "cocktails",
    "coctel",
    "cocteles",
    "combinados",
    "copas",
    "licor",
    "licores",
    "spirits",
    "liquors",
    "gin",
    "gins",
    "ginebras",
    "whisky",
    "whiskies",
    "rones",
    "vermut",
    "vermu",
    "vermouth",
    "coffee",
    "coffees",
    "cafe",
    "cafes",
    "cafeteria",
    "infusiones",
    "tea",
    "teas",
    "zumo",
    "zumos",
    "juice",
    "juices",
    "agua",
    "aguas",
    "water",
    "batidos",
    "smoothies",
    "shakes"
] as const;

/**
 * Words that keep a category in the kitchen even beside a drinks word: "Tapas y
 * bebidas" or "Cafés y postres" hold food, and food is never sent to the bar on
 * a guess.
 */
export const FOOD_WORDS = [
    "tapa",
    "tapas",
    "racion",
    "raciones",
    "carne",
    "carnes",
    "meat",
    "pescado",
    "pescados",
    "fish",
    "postre",
    "postres",
    "dessert",
    "desserts",
    "plato",
    "platos",
    "dishes",
    "comida",
    "comidas",
    "food",
    "bocadillo",
    "bocadillos",
    "sandwiches",
    "hamburguesas",
    "burgers",
    "ensaladas",
    "salads",
    "entrantes",
    "starters",
    "pizzas",
    "menu",
    "menus",
    "tostadas",
    "desayunos",
    "breakfast"
] as const;

const DRINKS: ReadonlySet<string> = new Set(DRINK_WORDS);
const FOOD: ReadonlySet<string> = new Set(FOOD_WORDS);

/**
 * The route a category starts with when nobody picked one: "bar" for a drinks
 * category ("Refrescos", "Cervezas", "Soft drinks", "Cafés"), "kitchen" for
 * anything else, including a name that mixes food and drink.
 */
export function defaultRoute(categoryName: string): "kitchen" | "bar" {
    const words = categoryName
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
    if (words.some((w) => FOOD.has(w))) return "kitchen";
    return words.some((w) => DRINKS.has(w)) ? "bar" : "kitchen";
}
