import { describe, expect, it } from "vitest";
import enPolar from "../../../messages/en-US/polar.json";
import esPolar from "../../../messages/es-ES/polar.json";
import enAgents from "../../../messages/en-US/agents.json";
import esAgents from "../../../messages/es-ES/agents.json";

/** The value under the first object holding every key of `path` in turn. */
function at(tree: unknown, ...path: string[]): Record<string, string> {
    const seek = (node: unknown): unknown => {
        if (!node || typeof node !== "object") return undefined;
        let here: unknown = node;
        for (const key of path) here = (here as Record<string, unknown> | undefined)?.[key];
        if (here) return here;
        return Object.values(node).map(seek).find(Boolean);
    };
    return seek(tree) as Record<string, string>;
}

describe("one word per session state", () => {
    for (const [locale, agents, polar] of [
        ["en-US", enAgents, enPolar],
        ["es-ES", esAgents, esPolar]
    ] as const) {
        it(`names a state the same on every screen in ${locale}`, () => {
            const word = at(agents, "sessionState");
            const bench = at(polar, "bench", "state");
            expect(bench.asking).toBe(word.waiting);
            expect(bench.done).toBe(word.idle);
            expect(bench.off).toBe(word.stopped);
            expect(bench.working).toBe(word.working);
            expect(bench.failed).toBe(word.failed);
            expect(at(polar, "bench", "status").needs).toBe(word.waiting);
            expect(at(polar, "bench", "status").ready).toBe(word.idle);
            expect(at(polar, "live", "state").waiting).toBe(word.waiting);
            expect(at(polar, "live", "state").working).toBe(word.working);
            expect(at(polar, "board", "status").idle).toBe(word.idle);
        });
    }
});
