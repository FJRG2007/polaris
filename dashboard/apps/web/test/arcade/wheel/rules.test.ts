import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { follow } from "../../../../arcade/src/lib/progress/round";
import * as hilo from "../../../../arcade/src/lib/party/hilo/game";
import * as wheel from "../../../../arcade/src/lib/party/wheel/game";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import * as likely from "../../../../arcade/src/lib/party/likely/game";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { arcs, restingAt } from "../../../../arcade/src/screens/party/wheel/disc";

const NOW = 1_000_000;
const HOST = { host: true, playerId: null } as const;
const as = (id: string) => ({ host: false, playerId: id });

function started(
    kind: "wheel" | "likely" | "hilo",
    count: number,
    rules: Record<string, string | number | boolean> = {}
): engine.Match {
    let match = engine.createMatch(kind, { rules: { ...defaultRules(kind), ...rules } });
    for (let seat = 0; seat < count; seat += 1)
        match = engine.joinMatch(match, { id: `p${seat}`, name: `P${seat}` }, NOW) ?? match;
    return engine.act(match, HOST, { type: "start" }, NOW)!;
}

const wheelOf = (match: engine.Match) => match.extra as wheel.WheelState;
const likelyOf = (match: engine.Match) => match.extra as likely.LikelyState;
const hiloOf = (match: engine.Match) => match.extra as hilo.HiloState;

const THREE = [
    { label: "A", weight: 1 },
    { label: "B", weight: 2 },
    { label: "C", weight: 7 }
];

describe("the party wheel", () => {
    it("picks each slice as often as its weight", () => {
        const counts = [0, 0, 0];
        for (let at = 0; at < 10_000; at += 1) counts[wheel.pick(THREE, (at + 0.5) / 10_000)]! += 1;
        expect(counts).toEqual([1000, 2000, 7000]);
        expect(wheel.pick(THREE, 0.9999999)).toBe(2);
    });

    it("rests with the chosen slice under the pointer", () => {
        for (let index = 0; index < 3; index += 1) {
            const spin = { seq: 1, slices: THREE, index, turns: 5, offset: 0.5, at: 0, ms: 1 };
            const rest = restingAt(123, spin);
            expect(rest).toBeGreaterThanOrEqual(123 + 5 * 360);
            const top = (((360 - rest) % 360) + 360) % 360;
            const [from, to] = arcs(THREE)[index]!;
            expect(top).toBeGreaterThan(from);
            expect(top).toBeLessThan(to);
        }
    });

    const set = (match: engine.Match, mode: "classic" | "raffle" | "elimination") =>
        engine.act(match, HOST, { type: "wheel", segments: THREE, mode }, NOW)!;

    it("keeps every slice in a classic game, and lets no one spin a turning wheel", () => {
        let match = set(started("wheel", 0), "classic");
        match = engine.act(match, HOST, { type: "spin" }, NOW, () => 0)!;
        expect(wheelOf(match).history).toEqual(["A"]);
        expect(wheelOf(match).segments).toHaveLength(3);
        expect(engine.act(match, HOST, { type: "spin" }, NOW + 4999)).toBeNull();
        expect(engine.act(match, HOST, { type: "spin" }, NOW + 5000)).not.toBeNull();
    });

    it("takes each raffle winner off until none is left", () => {
        let match = set(started("wheel", 1), "raffle");
        for (const [turn, label] of ["A", "B", "C"].entries()) {
            match = engine.act(match, as("p0"), { type: "spin" }, NOW + turn * 10_000, () => 0)!;
            expect(wheelOf(match).history[0]).toBe(label);
            expect(wheelOf(match).segments).toHaveLength(2 - turn);
        }
        expect(engine.act(match, HOST, { type: "spin" }, NOW + 90_000)).toBeNull();
        expect(match.phase).toBe("playing");
    });

    it("ends an elimination with the last one, and a new round restores the wheel", () => {
        let match = set(started("wheel", 2), "elimination");
        const seats = { accounts: new Map([["p0", "u0"]]), computers: new Map() };
        const round = follow(null, { ...match, phase: "lobby" }, match, seats, NOW).round;
        match = engine.act(match, HOST, { type: "spin" }, NOW, () => 0)!;
        const last = engine.act(match, HOST, { type: "spin" }, NOW + 10_000, () => 0)!;
        expect(last.phase).toBe("over");
        expect(wheelOf(last).champion).toBe("C");
        expect(follow(round, match, last, seats, NOW).results).toEqual([]);
        const again = engine.act(last, HOST, { type: "rematch" }, NOW + 20_000)!;
        expect(wheelOf(again).segments).toEqual(THREE);
        expect(wheelOf(again).mode).toBe("elimination");
    });

    it("lets only the host change it, within bounds", () => {
        const match = started("wheel", 1);
        const change = { type: "wheel", segments: THREE, mode: "classic" } as const;
        expect(engine.act(match, as("p0"), change, NOW)).toBeNull();
        const bad = (segments: unknown) => actionSchema.safeParse({ ...change, segments }).success;
        expect(bad([])).toBe(false);
        expect(bad(new Array(49).fill(THREE[0]))).toBe(false);
        expect(bad([{ label: "A", weight: 21 }])).toBe(false);
        expect(bad([{ label: "  ", weight: 1 }])).toBe(false);
    });
});

describe("who is most likely", () => {
    const vote = (match: engine.Match, voter: string, player: string) =>
        engine.act(match, as(voter), { type: "vote", player }, NOW)!;

    it("keeps votes secret, then gives every one tied at the top a point", () => {
        let match = started("likely", 4, { rounds: 3 });
        match = vote(match, "p0", "p1");
        expect(vote(match, "p0", "p2")).toBeNull();
        expect(engine.viewFor(match, as("p2"), NOW).extra).toMatchObject({
            voted: ["p0"],
            counts: null,
            yours: null
        });
        match = vote(match, "p1", "p0");
        match = vote(match, "p2", "p1");
        match = vote(match, "p3", "p0");
        expect(likelyOf(match).stage).toBe("reveal");
        expect(likelyOf(match).scores).toEqual({ p0: 1, p1: 1 });
    });

    it("refuses a vote for oneself where the house says so", () => {
        expect(vote(started("likely", 3, { selfVote: false }), "p0", "p0")).toBeNull();
        expect(vote(started("likely", 3), "p0", "p0")).not.toBeNull();
    });

    it("closes on time, and ends after the last question with ties shared", () => {
        let match = started("likely", 3, { rounds: 3 });
        const asked = new Set<number>();
        for (let round = 0; round < 3; round += 1) {
            asked.add(likelyOf(match).questions[round]!);
            match = vote(match, "p0", round === 2 ? "p2" : `p${round}`);
            match = engine.tick(match, match.deadline!)!;
            match = engine.act(match, HOST, { type: "advance", at: round }, NOW)!;
        }
        expect(asked.size).toBe(3);
        expect(match.phase).toBe("over");
        expect(likelyOf(match).winnerIds).toEqual(["p0", "p1", "p2"]);
    });
});

describe("higher or lower", () => {
    const guess = (match: engine.Match, higher: boolean, random: number) => {
        const state = hiloOf(match);
        const action = { type: "guess", higher, at: state.calls } as const;
        return engine.act(match, as(state.turn), action, NOW, () => random)!;
    };
    /** A number game showing `card`. */
    const showing = (card: number, players = 2, rules = {}) => {
        const match = started("hilo", players, { deck: "numbers", rounds: 3, ...rules });
        return { ...match, extra: { ...hiloOf(match), card } };
    };

    it("pays a run of right calls more each time, and resets on a miss", () => {
        let match = showing(50, 1);
        match = guess(match, true, 0.6);
        match = guess(match, true, 0.7);
        expect(hiloOf(match).scores).toEqual({ p0: 3 });
        match = guess(match, true, 0);
        expect(hiloOf(match).streaks.p0).toBe(0);
        expect(match.phase).toBe("over");
        expect(match.players[0]!.score).toBe(3);
    });

    it("counts a tie for nothing and passes the turn", () => {
        let match = showing(51);
        expect(engine.act(match, as("p1"), { type: "guess", higher: true, at: 0 }, NOW)).toBeNull();
        match = guess(match, true, 0.5);
        expect(hiloOf(match).last).toMatchObject({ right: null, points: 0 });
        expect(hiloOf(match).turn).toBe("p1");
    });

    it("treats a turn that runs out as a miss, and shares a tied game", () => {
        let match = showing(50, 2, { turnSeconds: 10 });
        while (match.phase === "playing") match = engine.tick(match, match.deadline!)!;
        expect(hiloOf(match).calls).toBe(6);
        expect(hiloOf(match).winnerIds).toEqual(["p0", "p1"]);
    });

    it("draws a whole deck of cards without repeating one", () => {
        let match = started("hilo", 3, { rounds: 17 });
        const seen = new Set([hiloOf(match).card]);
        for (let turn = 0; turn < 51; turn += 1) {
            match = guess(match, true, Math.random());
            seen.add(hiloOf(match).card);
        }
        expect(seen.size).toBe(52);
    });
});
