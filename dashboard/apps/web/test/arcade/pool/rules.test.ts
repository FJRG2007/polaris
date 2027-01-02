import { describe, expect, it } from "vitest";
import * as table from "../../../../arcade/src/lib/party/pool/table";
import {
    playShot,
    startPool,
    type PoolState
} from "../../../../arcade/src/lib/party/pool/rules";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { poolShot } from "../../../../arcade/src/lib/party/pool/bot";
import { angleTo } from "../../../../arcade/src/lib/party/pool/table";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { TUTORIALS } from "../../../../arcade/src/lib/party/tutorials";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { attempt, openStep } from "../../../../arcade/src/screens/kit/party/tutorial-engine";

const eight = defaultRules("pool");
const nine = { ...eight, game: "nine" };

/** A frame already broken, with these balls on it. */
const frame = (balls: readonly table.Ball[], more: Partial<PoolState> = {}): PoolState => ({
    ...startPool(eight),
    opening: false,
    hand: false,
    balls,
    ...more
});

const aim = (state: PoolState, at: table.Point, power = 40) => ({
    angle: table.angleTo(state.balls.find((ball) => ball.n === 0)!, at),
    power,
    side: 0,
    follow: 0
});

const CUE = { n: 0, x: 1400, y: 600 };
/** Straight in line with the cue ball and the top right corner. */
const HANGER = { x: 1750, y: 250 };
const CORNER = { x: 2000, y: 0 };

describe("eight-ball", () => {
    it("racks sixteen balls with the eight inside and none touching", () => {
        const { balls } = startPool(eight);
        expect(balls).toHaveLength(16);
        for (const a of balls)
            for (const b of balls)
                if (a !== b) expect(table.distance(a, b)).toBeGreaterThanOrEqual(48);
    });

    it("gives the shooter the group of the first ball potted", () => {
        const state = frame([
            CUE,
            { n: 11, ...HANGER },
            { n: 2, x: 500, y: 500 },
            { n: 8, x: 600, y: 800 }
        ]);
        const played = playShot(state, 0, aim(state, CORNER), eight)!;
        expect(played.state.foul).toBeNull();
        expect(played.state.groups).toEqual(["stripes", "solids"]);
        expect(played.turn).toBe(0);
    });

    it("passes the turn with the ball in hand after each foul", () => {
        const scratch = frame([{ n: 0, x: 200, y: 200 }, { n: 1, x: 900, y: 900 }]);
        const sunk = playShot(scratch, 0, aim(scratch, { x: 0, y: 0 }), eight)!;
        expect(sunk.state).toMatchObject({ foul: "scratch", hand: true });
        expect(sunk.state.balls.some((ball) => ball.n === 0)).toBe(true);
        expect(sunk.turn).toBe(1);

        const lone = frame([{ n: 0, x: 500, y: 500 }, { n: 1, x: 500, y: 900 }]);
        const missed = playShot(lone, 0, { angle: 0, power: 20, side: 0, follow: 0 }, eight)!;
        expect(missed.state.foul).toBe("miss");

        const owned = frame(
            [{ n: 0, x: 500, y: 500 }, { n: 9, x: 800, y: 500 }, { n: 2, x: 500, y: 900 }],
            { groups: ["solids", "stripes"] }
        );
        expect(playShot(owned, 0, aim(owned, { x: 800, y: 500 }), eight)!.state.foul).toBe("wrong");

        const soft = frame([{ n: 0, x: 500, y: 500 }, { n: 1, x: 900, y: 500 }]);
        expect(playShot(soft, 0, aim(soft, { x: 900, y: 500 }, 8), eight)!.state.foul).toBe("rail");
    });

    it("wins on the eight once the shooter's balls are gone, and not before", () => {
        const done = frame([CUE, { n: 8, ...HANGER }, { n: 12, x: 400, y: 400 }], {
            groups: ["solids", "stripes"]
        });
        expect(playShot(done, 0, aim(done, CORNER), eight)!.winner).toBe(0);
        const early = frame(
            [CUE, { n: 8, ...HANGER }, { n: 3, x: 400, y: 400 }],
            { groups: ["solids", "stripes"] }
        );
        expect(playShot(early, 0, aim(early, CORNER), eight)!.winner).toBe(1);
    });

    it("puts the eight back when it drops off the break", () => {
        const state = frame([CUE, { n: 8, ...HANGER }], { opening: true, hand: true });
        const played = playShot(state, 0, aim(state, CORNER), eight)!;
        expect(played.winner).toBeNull();
        expect(played.state.balls.some((ball) => ball.n === 8)).toBe(true);
    });

    it("refuses a shot the table does not allow", () => {
        const state = frame([CUE, { n: 1, ...HANGER }]);
        const fine = aim(state, CORNER);
        expect(playShot(state, 0, { ...fine, power: 101 }, eight)).toBeNull();
        expect(playShot(state, 0, { ...fine, angle: 1.5 }, eight)).toBeNull();
        expect(playShot(state, 0, { ...fine, side: 90, follow: 90 }, eight)).toBeNull();
        // The cue ball is not in hand here
        expect(playShot(state, 0, { ...fine, x: 100, y: 100 }, eight)).toBeNull();
        const held = { ...state, hand: true };
        expect(playShot(held, 0, { ...fine, ...HANGER }, eight)).toBeNull();
    });
});

describe("nine-ball", () => {
    it("asks for the lowest ball first and wins with the nine", () => {
        const state = frame([CUE, { n: 9, ...HANGER }, { n: 2, x: 500, y: 500 }]);
        const wrong = playShot(state, 0, aim(state, CORNER), nine)!;
        expect(wrong.state.foul).toBe("wrong");
        expect(wrong.winner).toBeNull();
        // Potted on a foul, the nine comes back
        expect(wrong.state.balls.some((ball) => ball.n === 9)).toBe(true);
        const only = frame([CUE, { n: 9, ...HANGER }]);
        expect(playShot(only, 1, aim(only, CORNER), nine)!.winner).toBe(1);
        expect(startPool(nine).balls).toHaveLength(10);
    });
});

describe("the pool computer", () => {
    it("pots a straight ball at its hardest", () => {
        const state = frame([CUE, { n: 2, ...HANGER }, { n: 11, x: 300, y: 800 }]);
        const shot = poolShot(state, 0, "hard", eight);
        const played = playShot(state, 0, shot, eight)!;
        expect(played.state.foul).toBeNull();
        expect(played.state.last!.potted).toContain(2);
    });

    it("always takes a shot the table and the schema accept", () => {
        for (const rules of [eight, nine])
            for (const skill of ["easy", "normal", "hard"] as const) {
                let state = startPool(rules);
                let seat: 0 | 1 = 0;
                for (let turn = 0; turn < 12; turn += 1) {
                    const shot = poolShot(state, seat, skill, rules);
                    expect(actionSchema.safeParse({ type: "pool", ...shot }).success).toBe(true);
                    const played = playShot(state, seat, shot, rules);
                    expect(played).not.toBeNull();
                    if (played!.winner !== null) break;
                    state = played!.state;
                    seat = played!.turn;
                }
            }
    }, 60_000);

    it("finds a legal touch when its ball is hidden", () => {
        const state = frame(
            [
                { n: 0, x: 400, y: 500 },
                { n: 9, x: 700, y: 500 },
                { n: 2, x: 1000, y: 500 }
            ],
            { groups: ["solids", "stripes"] }
        );
        const played = playShot(state, 0, poolShot(state, 0, "hard", eight), eight)!;
        expect(played.state.foul).toBeNull();
    });
});

describe("pool in a match", () => {
    const seated = () => {
        const match = engine.createMatch("pool", { rules: eight });
        const one = engine.joinMatch(match, { id: "0", name: "A" })!;
        return engine.joinMatch(one, { id: "1", name: "B", computer: true })!;
    };

    it("lets only the seat to play shoot, and hands the computer its turn", () => {
        const match = seated();
        const shot = { type: "pool", angle: 0, power: 100, side: 0, follow: 0 } as const;
        expect(engine.act(match, { host: false, playerId: "1" }, shot, 0)).toBeNull();
        const next = engine.act(match, { host: true, playerId: "0" }, shot, 0)!;
        expect(next.pool!.shots).toBe(1);
        expect(engine.viewFor(next, { host: false, playerId: "1" }, 0).pool).toEqual(next.pool);
        const theirs = { ...next, turn: 1 as const };
        expect(computerAction(theirs, 1, "easy")?.type).toBe("pool");
        expect(computerAction(theirs, 0, "easy")).toBeNull();
    });

    it("can be walked through its tutorial with one press each", () => {
        const text = { you: "You", rival: "Computer", quiz: { title: "", questions: [] } };
        const steps = TUTORIALS.pool!;
        steps.forEach((step, index) => {
            const opened = openStep(steps, index, text, 0);
            const pool = opened.match!.pool!;
            const cue = pool.balls.find((ball) => ball.n === 0)!;
            const near = pool.balls
                .filter((ball) => ball.n !== 0 && (step.id !== "eight" || ball.n === 8))
                .sort((a, b) => table.distance(cue, a) - table.distance(cue, b))[0]!;
            const done = attempt(opened, step, {
                type: "pool",
                angle: angleTo(cue, near),
                power: 50,
                side: 0,
                follow: 0
            });
            expect([step.id, done.done]).toEqual([step.id, true]);
        });
    });
});

describe("two against two", () => {
    const doubles = () => {
        let match = engine.createMatch("pool", { rules: { ...eight, teams: true } });
        for (const [id, name] of ["Ana", "Ben", "Cam", "Dee"].entries())
            match = engine.joinMatch(match, { id: String(id), name })!;
        return match;
    };
    const play = (match: engine.Match, seat: number) =>
        engine.act(
            match,
            { host: false, playerId: String(seat) },
            // Too soft to reach anything: a foul that hands the table over
            { type: "pool", angle: 0, power: 1, side: 0, follow: 0 },
            Date.now()
        );

    it("starts once four are seated", () => {
        expect(engine.maxPlayers(doubles())).toBe(4);
        expect(doubles().phase).toBe("playing");
    });

    it("alternates the sides, and the teammates within each side", () => {
        let match = doubles();
        const order = [match.turn as number];
        for (let visit = 0; visit < 4; visit += 1) {
            match = play(match, match.turn)!;
            order.push(match.turn);
        }
        expect(order).toEqual([0, 1, 2, 3, 0]);
    });

    it("refuses a teammate out of turn and tells the third and fourth their seat", () => {
        const match = doubles();
        expect(play(match, 2)).toBeNull();
        const view = engine.viewFor(match, { host: false, playerId: "3" }, Date.now());
        expect(view.you.seat).toBe(3);
    });
});

describe("practice alone", () => {
    const practice = { ...eight, practice: true };

    it("keeps the table after a miss and never finds a winner", () => {
        const state = frame([CUE, { n: 8, ...HANGER }]);
        const missed = playShot(state, 0, { ...aim(state, CORNER), power: 1 }, practice)!;
        expect(missed.turn).toBe(0);
        expect(missed.state.foul).toBeNull();
        expect(missed.winner).toBeNull();
    });

    it("racks again once the table is cleared", () => {
        const state = frame([CUE, { n: 8, ...HANGER }]);
        const played = playShot(state, 0, aim(state, CORNER), practice)!;
        expect(played.winner).toBeNull();
        expect(played.state.balls).toHaveLength(16);
    });
});
