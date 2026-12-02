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
 */

/** A line with no station: served by whoever took it, never on a screen or a printer. */
export const DIRECT = "";
/** The route that asks for it. */
export const DIRECT_ROUTE = "direct";

export const STATION_KINDS = ["kitchen", "bar", "other"] as const;
export type StationKind = (typeof STATION_KINDS)[number];

/** Routes a category or product picks from, before the venue's own stations. */
export const BUILT_IN_ROUTES = ["kitchen", "bar", DIRECT_ROUTE] as const;

export interface Station {
    readonly id: string;
    readonly key: string;
    /** Empty: the kind's built-in name, in the reader's language. */
    readonly name: string;
    readonly kind: StationKind;
    /** Empty: every room. */
    readonly roomIds: readonly string[];
    readonly position: number;
}

/** A station a screen offers: its key and the name it is shown by. */
export interface StationChoice {
    readonly key: string;
    readonly label: string;
    readonly kind: StationKind;
}

export interface ServiceSteps {
    /** Orders go to the stations; off, every line is served by whoever takes it. */
    readonly prep: boolean;
    /** What a station finishes waits at the pass; off, the station's bump is served. */
    readonly pass: boolean;
    /** A paid table is left to clean before it takes guests again. */
    readonly cleaning: boolean;
}

/** The steps a venue row has; a row from before steps existed reads as every step on. */
export function stepsOf(venue: { prepStep?: boolean | null; passStep?: boolean | null; freeAfterPaying?: boolean | null } | null | undefined): ServiceSteps {
    return { prep: venue?.prepStep !== false, pass: venue?.passStep !== false, cleaning: venue?.freeAfterPaying !== true };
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
export function resolveStation(stations: readonly Station[], route: string, roomId: string | null, steps: Pick<ServiceSteps, "prep"> = { prep: true }): string {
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
export function stationLabel(key: string, stations: readonly Pick<Station, "key" | "name" | "kind">[], builtIn: (kind: "kitchen" | "bar") => string): string {
    const own = stations.find((s) => s.key === key);
    if (own?.name) return own.name;
    if (own && own.kind !== "other") return builtIn(own.kind);
    if (key === "kitchen" || key === "bar") return builtIn(key);
    return key;
}

/** The kind of the station a key names, for the messages screen ("kitchen", "bar"); null for any other. */
export function stationKindOf(key: string | null, stations: readonly Pick<Station, "key" | "kind">[]): "kitchen" | "bar" | null {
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
export function startingStations(usedRoutes: ReadonlyArray<string | null>): Array<Omit<Station, "id" | "roomIds">> {
    const others = [...new Set(usedRoutes.flatMap((r) => (r && !["kitchen", "bar", DIRECT_ROUTE].includes(r) ? [r] : [])))].sort();
    return [
        { key: "kitchen", name: "", kind: "kitchen", position: 0 },
        { key: "bar", name: "", kind: "bar", position: 1 },
        ...others.map((r) => ({ key: r, name: r, kind: "other" as const, position: 2 }))
    ];
}

/** A line status at the moment it is fired: a direct line is served there and then. */
export function firedStatus(station: string): "sent" | "served" {
    return station === DIRECT ? "served" : "sent";
}
