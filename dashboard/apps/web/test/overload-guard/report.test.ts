/**
 * What a guard says is read from the same example its own tests check, and only
 * what nobody was told about is news.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as report from "@/lib/overload-guard/report";

const EXAMPLE = readFileSync(
    new URL("../../../../../crates/polaris-hostd/src/guard-status.example.json", import.meta.url),
    "utf8"
);
const status = report.parseGuardStatus(JSON.parse(EXAMPLE))!;
const AT = status.at * 1000;

describe("reading a guard", () => {
    it("reads what the daemon writes", () => {
        expect(status.state.events.map((event) => event.kind)).toEqual([
            "memory-held",
            "helpless",
            "query-stopped"
        ]);
        expect(status.state.events[2]?.detail).toBe("app orders");
        expect(Object.keys(status.state.memoryHolds)).toHaveLength(1);
    });

    it("finds it among whatever else a server printed", () => {
        const said = `Welcome\n${JSON.stringify(JSON.parse(EXAMPLE))}\n`;
        expect(report.guardStatusFromOutput(said)?.at).toBe(status.at);
        expect(report.guardStatusFromOutput("POLARIS_GUARD=none")).toBeNull();
        expect(report.guardStatusFromOutput("{cut")).toBeNull();
    });

    it("calls a quiet one stopped", () => {
        expect(report.isStale(status, AT + 60_000)).toBe(false);
        expect(report.isStale(status, AT + 10 * 60_000)).toBe(true);
    });
});

describe("what is news", () => {
    const seqs = (told: number | null, now = AT) =>
        report.unreadEvents(status, told, now).map((event) => event.seq);

    it("is what came after the last one told", () => {
        expect(seqs(1)).toEqual([2, 3]);
        expect(seqs(3)).toEqual([]);
    });

    it("on a first look is only what just happened", () => {
        expect(seqs(null)).toEqual([1, 2, 3]);
        expect(seqs(null, AT + 7 * 24 * 3600_000)).toEqual([]);
    });

    it("starts over with a guard that did", () => {
        expect(seqs(90)).toEqual([1, 2, 3]);
    });

    it("is never a service being let go", () => {
        const event = { ...status.state.events[0]!, seq: 3, kind: "released" as const };
        const later = { ...status, state: { ...status.state, events: [event] } };
        expect(report.unreadEvents(later, 2, AT)).toEqual([]);
    });
});

it("compares policies whatever order the names come in", () => {
    const policy = { enabled: true, restart: true, protect: ["a", "b"], expendable: [] };
    expect(report.samePolicy(policy, { ...policy, protect: ["b", "a"] })).toBe(true);
    expect(report.samePolicy(policy, { ...policy, restart: false })).toBe(false);
});

it("treats an unknown stored priority as the default", () => {
    expect(report.overloadPriorityOf("later")).toBe("normal");
    expect(report.overloadPriorityOf("never")).toBe("never");
});
