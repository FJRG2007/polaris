import { describe, expect, it } from "vitest";
import { parseContainerState, type ContainerState } from "@polaris/deploy";
import { explainingLine, judge, reasonOf, type Spell } from "@/lib/service-crashes/judge";

const NOW = new Date("2026-12-29T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const up = (restartCount: number, forMs = 30_000): ContainerState => ({
    status: "running",
    restartCount,
    startedAt: ago(forMs)
});
const down = (exitCode: number, restartCount = 0): ContainerState => ({
    status: "exited",
    restartCount,
    exitCode
});
const spell = (over: Partial<Spell> = {}): Spell => ({
    state: "restarted",
    reason: "error",
    exitCode: 1,
    restarts: 1,
    lastCount: 1,
    ...over
});

describe("whether it keeps going down", () => {
    it("says nothing of a container read for the first time, whatever its count", () => {
        expect(judge(null, null, false, up(40), NOW)).toEqual({ kind: "fine" });
        expect(judge(null, 40, false, up(40), NOW)).toEqual({ kind: "fine" });
    });

    it("counts restarts from the last reading, and calls the third in a spell a loop", () => {
        const first = judge(null, 5, false, up(6), NOW);
        expect(first).toMatchObject({ kind: "crashed", spell: { state: "restarted", restarts: 1 } });
        const third = judge(spell({ restarts: 2, lastCount: 7 }), 7, false, up(8), NOW);
        expect(third).toMatchObject({ kind: "crashed", spell: { state: "looping", restarts: 3 } });
    });

    it("keeps the reason seen while it was down when it is read up again", () => {
        const waiting: ContainerState = {
            status: "restarting",
            restartCount: 2,
            exitCode: 137,
            oomKilled: true
        };
        const first = judge(null, 1, false, waiting, NOW);
        expect(first).toMatchObject({ spell: { reason: "memory", exitCode: 137 } });
        const again = judge(spell({ reason: "memory", exitCode: 137, lastCount: 2 }), 2, false, up(3), NOW);
        expect(again).toMatchObject({ spell: { reason: "memory", exitCode: 137, restarts: 2 } });
    });

    it("calls it down only when two readings in a row found it so", () => {
        expect(judge(null, 0, false, down(1), NOW)).toEqual({ kind: "fine" });
        expect(judge(null, 0, true, down(1), NOW)).toMatchObject({
            kind: "crashed",
            spell: { state: "down", reason: "error", exitCode: 1 }
        });
        // Said once, not on every reading after.
        expect(judge(spell({ state: "down", lastCount: 0 }), 0, true, down(1), NOW)).toEqual({
            kind: "same"
        });
    });

    it("is over only after it has stayed up for ten minutes", () => {
        expect(judge(spell(), 1, false, up(1, 9 * 60_000), NOW)).toEqual({ kind: "same" });
        expect(judge(spell(), 1, false, up(1, 10 * 60_000), NOW)).toEqual({ kind: "over" });
        // Without a start time there is nothing to count from.
        expect(judge(spell(), 1, false, { status: "running", restartCount: 1 }, NOW)).toEqual({
            kind: "same"
        });
    });

    it("starts over with a container made again, whose count did too", () => {
        expect(judge(null, 9, false, up(0), NOW)).toEqual({ kind: "fine" });
    });

    it("leaves alone one that ended well and is set not to start again", () => {
        expect(judge(null, 0, true, down(0), NOW, true)).toEqual({ kind: "fine" });
        expect(judge(null, 0, true, down(0), NOW)).toMatchObject({ spell: { reason: "finished" } });
        expect(judge(null, 0, true, down(2), NOW, true)).toMatchObject({ kind: "crashed" });
    });
});

it("reads why from what the engine says", () => {
    const of = (State: object) => reasonOf(parseContainerState({ RestartCount: 0, State }));
    expect(of({ Status: "exited", ExitCode: 137, OOMKilled: true })).toBe("memory");
    // A program that catches its own child being killed ends with a code of its own.
    expect(of({ Status: "exited", ExitCode: 1, OOMKilled: true })).toBe("memory");
    expect(of({ Status: "exited", ExitCode: 137, OOMKilled: false })).toBe("killed");
    expect(of({ Status: "exited", ExitCode: 143 })).toBe("stopped");
    expect(of({ Status: "exited", ExitCode: 0 })).toBe("finished");
    expect(of({ Status: "exited", ExitCode: 3 })).toBe("error");
    expect(of({ Status: "exited" })).toBe("unknown");
});

describe("the line that explains it", () => {
    it("is the last one that says why, not where", () => {
        expect(
            explainingLine([
                "listening on 3000",
                "Error: connect ECONNREFUSED",
                "    at TCPConnectWrap.afterConnect (error.js:1)",
                "bye"
            ])
        ).toBe("Error: connect ECONNREFUSED");
    });

    it("is none when nothing does, and is cut when it is endless", () => {
        expect(explainingLine(["ready", ""])).toBeNull();
        expect(explainingLine([`fatal ${"x".repeat(900)}`])).toHaveLength(300);
    });
});
