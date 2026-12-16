/**
 * Where a line is made, for each way a venue is set up: one kitchen and one
 * bar for the whole place, two rooms each with its own bar and a shared
 * kitchen, a terrace with its own kitchen, a pub with no kitchen, drinks and
 * counter tapas served directly, and a venue never set up at all (its lines
 * go where they always went).
 */

import { describe, expect, it } from "vitest";
import {
    DIRECT,
    defaultRoute,
    firedStatus,
    prepColumns,
    prepModeOf,
    resolveStation,
    stationKey,
    stationKindOf,
    stationLabel,
    stationPrepMode,
    startingStations,
    stepsOf,
    type Station
} from "@polaris-app/hospitality/src/model/stations";

const SALON = "0196f1d2-0000-7000-8000-00000000a001";
const TERRAZA = "0196f1d2-0000-7000-8000-00000000a002";
const BARRA = "0196f1d2-0000-7000-8000-00000000a003";

let n = 0;
const station = (
    key: string,
    kind: Station["kind"],
    roomIds: string[] = [],
    position = n++
): Station => ({ id: `id-${key}`, key, name: "", kind, roomIds, position });

describe("hospitality station routing", () => {
    it("sends everything to the one kitchen and the one bar of a simple venue, from any room or none", () => {
        const stations = [station("kitchen", "kitchen", [], 0), station("bar", "bar", [], 1)];
        for (const room of [SALON, TERRAZA, null]) {
            expect(resolveStation(stations, "kitchen", room)).toBe("kitchen");
            expect(resolveStation(stations, "bar", room)).toBe("bar");
        }
    });

    it("gives each room its own bar and shares one kitchen", () => {
        const stations = [
            station("kitchen", "kitchen", [], 0),
            station("barra-salon", "bar", [SALON], 1),
            station("barra-terraza", "bar", [TERRAZA], 2)
        ];
        expect(resolveStation(stations, "bar", SALON)).toBe("barra-salon");
        expect(resolveStation(stations, "bar", TERRAZA)).toBe("barra-terraza");
        expect(resolveStation(stations, "kitchen", SALON)).toBe("kitchen");
        expect(resolveStation(stations, "kitchen", TERRAZA)).toBe("kitchen");
    });

    it("lets a room have a kitchen of its own while the others share the main one", () => {
        const stations = [
            station("kitchen", "kitchen", [SALON, BARRA], 0),
            station("cocina-terraza", "kitchen", [TERRAZA], 1),
            station("bar", "bar", [], 2)
        ];
        expect(resolveStation(stations, "kitchen", TERRAZA)).toBe("cocina-terraza");
        expect(resolveStation(stations, "kitchen", BARRA)).toBe("kitchen");
    });

    it("still has a dish made when no kitchen lists the room, rather than nowhere", () => {
        const stations = [station("kitchen", "kitchen", [SALON], 0), station("bar", "bar", [], 1)];
        expect(resolveStation(stations, "kitchen", TERRAZA)).toBe("kitchen");
    });

    it("serves directly what the menu says is served directly, and a venue with no kitchen serves its dishes itself", () => {
        const pub = [station("bar", "bar", [], 0)];
        expect(resolveStation(pub, "direct", SALON)).toBe(DIRECT);
        expect(resolveStation(pub, "kitchen", SALON)).toBe(DIRECT);
        expect(resolveStation(pub, "bar", SALON)).toBe("bar");
    });

    it("serves everything directly once the preparation step is off", () => {
        const stations = [station("kitchen", "kitchen", [], 0), station("bar", "bar", [], 1)];
        expect(resolveStation(stations, "kitchen", SALON, { prep: false })).toBe(DIRECT);
        expect(resolveStation(stations, "pizza", SALON, { prep: false })).toBe(DIRECT);
        expect(resolveStation([], "kitchen", SALON, { prep: false })).toBe(DIRECT);
    });

    it("sends a named route to that station, and a name the venue never had keeps going to that name", () => {
        const stations = [
            station("kitchen", "kitchen", [], 0),
            station("bar", "bar", [], 1),
            station("pizza", "other", [], 2)
        ];
        expect(resolveStation(stations, "pizza", SALON)).toBe("pizza");
        expect(resolveStation(stations, "grill", SALON)).toBe("grill");
    });

    it("keeps a venue that was never set up routing exactly as before", () => {
        for (const route of ["kitchen", "bar", "pizza"])
            expect(resolveStation([], route, SALON)).toBe(route);
    });

    it("names a station by its own name, the kind's built-in name, or its key", () => {
        const stations = [
            { key: "kitchen", name: "", kind: "kitchen" as const },
            { key: "barra-terraza", name: "Barra terraza", kind: "bar" as const },
            { key: "pizza", name: "", kind: "other" as const }
        ];
        const builtIn = (kind: "kitchen" | "bar") => (kind === "kitchen" ? "Cocina" : "Barra");
        expect(stationLabel("kitchen", stations, builtIn)).toBe("Cocina");
        expect(stationLabel("barra-terraza", stations, builtIn)).toBe("Barra terraza");
        expect(stationLabel("pizza", stations, builtIn)).toBe("pizza");
        expect(stationLabel("bar", [], builtIn)).toBe("Barra");
        expect(stationKindOf("barra-terraza", stations)).toBe("bar");
        expect(stationKindOf("pizza", stations)).toBeNull();
    });

    it("makes a station's key from its name, never one in use or the direct route", () => {
        expect(stationKey("Barra Terraza", ["kitchen", "bar"])).toBe("barra-terraza");
        expect(stationKey("Barra terraza", ["barra-terraza"])).toBe("barra-terraza-2");
        expect(stationKey("Direct", [])).toBe("direct-2");
        expect(stationKey("¡!", [])).toBe("station");
    });

    it("reads a venue's steps, with a row from before steps as every step on", () => {
        expect(stepsOf({ prepStep: true, passStep: true, freeAfterPaying: false })).toEqual({
            prep: true,
            prepMode: "screen",
            pass: true,
            cleaning: true,
            fireByPrep: false
        });
        expect(stepsOf({ prepStep: false, passStep: false, freeAfterPaying: true })).toEqual({
            prep: false,
            prepMode: "none",
            pass: false,
            cleaning: false,
            fireByPrep: false
        });
        expect(stepsOf({ freeAfterPaying: false })).toEqual({
            prep: true,
            prepMode: "screen",
            pass: true,
            cleaning: true,
            fireByPrep: false
        });
        expect(stepsOf(null)).toEqual({
            prep: true,
            prepMode: "screen",
            pass: true,
            cleaning: true,
            fireByPrep: false
        });
    });

    it("starts a venue with its kitchen, its bar and every other route its menu uses", () => {
        expect(
            startingStations(["kitchen", "bar", null, "pizza", "direct", "pizza", "grill"]).map(
                (s) => [s.key, s.kind]
            )
        ).toEqual([
            ["kitchen", "kitchen"],
            ["bar", "bar"],
            ["grill", "other"],
            ["pizza", "other"]
        ]);
    });
});

describe("hospitality preparation modes", () => {
    it("reads every stored venue as it behaved before modes existed", () => {
        // prepStep is the switch older rows and older servers know: off is no kitchen, whatever the mode says.
        expect(prepModeOf({ prepStep: true })).toBe("screen");
        expect(prepModeOf({ prepStep: false })).toBe("none");
        expect(prepModeOf({ prepStep: false, prepMode: "print" })).toBe("none");
        expect(prepModeOf({ prepStep: true, prepMode: "none" })).toBe("screen");
        expect(prepModeOf({ prepStep: true, prepMode: "print" })).toBe("print");
        expect(prepModeOf({ prepStep: true, prepMode: "something-else" })).toBe("screen");
        expect(prepModeOf(null)).toBe("screen");
    });

    it("stores a mode with the switch kept in step, and reads it back the same", () => {
        for (const mode of ["screen", "print", "none"] as const)
            expect(prepModeOf(prepColumns(mode))).toBe(mode);
        expect(prepColumns("none").prepStep).toBe(false);
        expect(prepColumns("print").prepStep).toBe(true);
    });

    it("keeps routing a print-only venue's lines to their station, so they print where they always did", () => {
        const stations = [
            station("kitchen", "kitchen", [], 0),
            station("barra-salon", "bar", [SALON], 1)
        ];
        const print = stepsOf({ prepStep: true, prepMode: "print" });
        expect(resolveStation(stations, "kitchen", SALON, print)).toBe("kitchen");
        expect(resolveStation(stations, "bar", SALON, print)).toBe("barra-salon");
        expect(resolveStation(stations, "direct", SALON, print)).toBe(DIRECT);
        // No kitchen: nothing reaches a station, nothing prints.
        expect(resolveStation(stations, "kitchen", SALON, stepsOf({ prepStep: false }))).toBe(
            DIRECT
        );
    });

    it("lets one station print only while the rest use the screen, and the other way round", () => {
        const stations = [
            { ...station("kitchen", "kitchen"), prepMode: "" as const },
            { ...station("bar", "bar"), prepMode: "print" as const },
            { ...station("pizza", "other"), prepMode: "screen" as const }
        ];
        expect(stationPrepMode("kitchen", stations, "screen")).toBe("screen");
        expect(stationPrepMode("bar", stations, "screen")).toBe("print");
        expect(stationPrepMode("kitchen", stations, "print")).toBe("print");
        expect(stationPrepMode("pizza", stations, "print")).toBe("screen");
        // A key with no row (a venue never set up) follows the venue; no kitchen overrides every station.
        expect(stationPrepMode("kitchen", [], "print")).toBe("print");
        expect(stationPrepMode("bar", stations, "none")).toBe("none");
        expect(stationPrepMode(DIRECT, stations, "screen")).toBe("none");
    });

    it("serves a line as it is sent at a station that only prints, and sends it to the screen otherwise", () => {
        expect(firedStatus("kitchen")).toBe("sent");
        expect(firedStatus("kitchen", "screen")).toBe("sent");
        expect(firedStatus("kitchen", "print")).toBe("served");
        expect(firedStatus(DIRECT)).toBe("served");
    });
});

describe("hospitality default route of a new category", () => {
    it("sends drinks to the bar, in either language and any casing or accent", () => {
        for (const name of [
            "Refrescos",
            "Soft drinks",
            "Cervezas",
            "CAÑAS",
            "Vinos",
            "Wines",
            "Cócteles",
            "Copas y combinados",
            "Cafés",
            "Coffee",
            "Infusiones",
            "Zumos",
            "Aguas",
            "Bebidas"
        ]) {
            expect(defaultRoute(name), name).toBe("bar");
        }
    });

    it("keeps food, mixed names and anything unknown in the kitchen", () => {
        for (const name of [
            "Carnes",
            "Meat",
            "Tapas",
            "Postres",
            "Tapas y bebidas",
            "Cafés y postres",
            "Desayunos",
            "Ginger",
            "",
            "Especiales"
        ]) {
            expect(defaultRoute(name), name).toBe("kitchen");
        }
    });
});

describe("a new venue's steps", () => {
    it("starts with no pass, and an existing row keeps the pass it has", async () => {
        const { NEW_VENUE_STEPS } = await import("@polaris-app/hospitality/src/model/stations");
        expect(NEW_VENUE_STEPS).toEqual({ passStep: false });
        expect(stepsOf({ passStep: NEW_VENUE_STEPS.passStep }).pass).toBe(false);
        // A venue that exists has passStep stored (true until a manager turns it off) and reads as it did.
        expect(stepsOf({ passStep: true }).pass).toBe(true);
        expect(stepsOf({}).pass).toBe(true);
    });
});
