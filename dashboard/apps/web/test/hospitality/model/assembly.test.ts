/**
 * One dish at several stations: a dish is ready only when every station
 * holding a part has bumped it, a set menu's dishes are never an assembly, and
 * a dish with no option at another station reads as it always did. The
 * property cases run a seeded generator over many shapes of a check.
 */

import { describe, expect, it } from "vitest";
import {
    assembledToServe,
    assemblies,
    assemblyOf,
    servable,
    type AssemblyLine
} from "@polaris-app/hospitality/src/model/assembly";

const line = (
    id: string,
    status: string,
    station = "kitchen",
    setOf: string | null = null
): AssemblyLine => ({ id, status, station, setOf });

/** A small seeded generator, so a failing case can be replayed. */
function random(seed: number) {
    let state = seed;
    return () => {
        state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
        return state / 4_294_967_296;
    };
}

describe("assemblies", () => {
    it("ties a dish to its parts at other stations and waits on the stations not done", () => {
        const [burger] = assemblies([
            line("b", "ready", "plancha"),
            line("f", "sent", "freidora", "b")
        ]);
        expect(burger).toEqual({
            root: "b",
            parts: ["b", "f"],
            ready: false,
            waiting: ["freidora"]
        });
    });

    it("is ready once every part is ready or already taken out", () => {
        expect(
            assemblies([line("b", "ready", "plancha"), line("f", "ready", "freidora", "b")])[0]!
                .ready
        ).toBe(true);
        expect(
            assemblies([line("b", "served", "plancha"), line("f", "ready", "freidora", "b")])[0]!
                .ready
        ).toBe(true);
    });

    it("never makes one of a dish with no part, nor of a set menu's dishes", () => {
        expect(assemblies([line("a", "sent"), line("b", "sent")])).toEqual([]);
        // The set menu's own line is never at a station: its dishes go out one by one.
        expect(
            assemblies([
                line("menu", "set"),
                line("d1", "sent", "kitchen", "menu"),
                line("d2", "ready", "bar", "menu")
            ])
        ).toEqual([]);
    });

    it("leaves a voided part out of the dish", () => {
        expect(assemblies([line("b", "ready"), line("f", "void", "freidora", "b")])).toEqual([]);
    });

    it("offers a dish's parts to the pass only together, and a line on its own at once", () => {
        const lines = [
            line("b", "ready", "plancha"),
            line("f", "sent", "freidora", "b"),
            line("c", "ready", "bar")
        ];
        expect(servable(lines)).toEqual(["c"]);
        expect(
            servable(lines.map((l) => (l.id === "f" ? { ...l, status: "ready" } : l))).sort()
        ).toEqual(["b", "c", "f"]);
    });

    it("serves, with no pass, the ready parts of a dish once the last one is bumped", () => {
        expect(
            assembledToServe([line("b", "ready", "plancha"), line("f", "sent", "freidora", "b")])
        ).toEqual([]);
        expect(
            assembledToServe([
                line("b", "ready", "plancha"),
                line("f", "ready", "freidora", "b")
            ]).sort()
        ).toEqual(["b", "f"]);
        // Already served parts are not served again.
        expect(
            assembledToServe([line("b", "served", "plancha"), line("f", "ready", "freidora", "b")])
        ).toEqual(["f"]);
    });

    it("property: a part is servable iff it is ready and every part of its dish is", () => {
        const statuses = ["sent", "ready", "served", "void", "pending"];
        for (let seed = 1; seed <= 300; seed++) {
            const next = random(seed);
            const lines: AssemblyLine[] = [];
            const roots = 1 + Math.floor(next() * 4);
            for (let r = 0; r < roots; r++) {
                lines.push(line(`r${r}`, statuses[Math.floor(next() * 3)]!, "kitchen"));
                const parts = Math.floor(next() * 4);
                for (let p = 0; p < parts; p++)
                    lines.push(
                        line(
                            `r${r}p${p}`,
                            statuses[Math.floor(next() * statuses.length)]!,
                            ["bar", "freidora", "kitchen"][Math.floor(next() * 3)]!,
                            `r${r}`
                        )
                    );
            }
            const out = new Set(servable(lines));
            const tied = assemblyOf(lines);
            for (const l of lines) {
                const group = tied.get(l.id);
                const wholeDish = group
                    ? group.parts.every((id) =>
                          ["ready", "served"].includes(lines.find((x) => x.id === id)!.status)
                      )
                    : true;
                expect(out.has(l.id), `seed ${seed} line ${l.id}`).toBe(
                    l.status === "ready" && wholeDish
                );
                if (group) expect(group.ready, `seed ${seed} dish ${group.root}`).toBe(wholeDish);
            }
        }
    });

    it("property: serving by assembly never leaves a dish half served", () => {
        for (let seed = 1; seed <= 200; seed++) {
            const next = random(seed);
            const lines: AssemblyLine[] = [line("r", "ready")];
            const parts = 1 + Math.floor(next() * 4);
            for (let p = 0; p < parts; p++)
                lines.push(line(`p${p}`, next() < 0.5 ? "ready" : "sent", "freidora", "r"));
            const go = assembledToServe(lines);
            const allReady = lines.every((l) => l.status === "ready");
            expect(go.length, `seed ${seed}`).toBe(allReady ? lines.length : 0);
        }
    });
});
