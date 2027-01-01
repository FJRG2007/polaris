import { describe, expect, it } from "vitest";
import * as table from "../../../../arcade/src/lib/party/pool/table";
import { startPool } from "../../../../arcade/src/lib/party/pool/rules";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { simulate, type Shot } from "../../../../arcade/src/lib/party/pool/physics";

const shot = (angle: number, power: number, more: Partial<Shot> = {}): Shot => ({
    angle,
    power,
    side: 0,
    follow: 0,
    ...more
});

const rack = () => startPool(defaultRules("pool"), () => 0.5).balls;

/** How fast the balls of two frames moved, as a sum of squares. */
function energy(frames: readonly (readonly table.Ball[])[], at: number): number {
    return frames[at]!.reduce((sum, ball) => {
        const before = frames[at - 1]!.find((each) => each.n === ball.n)!;
        return sum + table.distance(ball, before) ** 2;
    }, 0);
}

describe("pool physics", () => {
    it("agrees with the platform on headings", () => {
        for (let angle = 0; angle < table.TURN; angle += 7_321) {
            const dir = table.heading(angle);
            expect(dir.x).toBeCloseTo(Math.cos((angle / table.TURN) * 2 * Math.PI), 6);
            expect(dir.y).toBeCloseTo(Math.sin((angle / table.TURN) * 2 * Math.PI), 6);
        }
    });

    it("gives the same result for the same shot", () => {
        const balls = rack();
        const taken = shot(700, 100, { side: 40, follow: -30 });
        expect(simulate(balls, taken)).toEqual(simulate(balls, taken));
    });

    it("loses energy as the balls roll and comes to rest", () => {
        const { frames, steps } = simulate(rack(), shot(0, 100), { frames: true });
        expect(steps).toBeLessThan(480 * 30);
        // Seen ten frames at a time, so one bounce's push apart does not count
        const window = (from: number) =>
            Array.from({ length: 10 }, (_, at) => energy(frames, from + at)).reduce((a, b) => a + b);
        for (let from = 11; from + 10 < frames.length; from += 10)
            expect(window(from)).toBeLessThanOrEqual(window(from - 10) * 1.05 + 1);
    });

    it("never lets a ball through another or off the table at full power", () => {
        const balls = [
            { n: 0, x: 100, y: 500 },
            { n: 1, x: 1000, y: 500 }
        ];
        const outcome = simulate(balls, shot(0, 100), { frames: true });
        expect(outcome.first).toBe(1);
        for (let angle = 0; angle < table.TURN; angle += 11_000) {
            const wild = simulate(rack(), shot(angle, 100, { side: 60, follow: 60 }));
            expect(wild.balls.length + wild.potted.length).toBe(16);
            for (const ball of wild.balls) {
                expect(ball.x).toBeGreaterThanOrEqual(0);
                expect(ball.x).toBeLessThanOrEqual(table.WIDTH);
                expect(ball.y).toBeGreaterThanOrEqual(0);
                expect(ball.y).toBeLessThanOrEqual(table.HEIGHT);
            }
        }
    });

    it("pots a ball hit into a corner and into a side pocket", () => {
        const corner = simulate(
            [
                { n: 0, x: 1400, y: 600 },
                { n: 3, x: 1750, y: 250 }
            ],
            shot(table.angleTo({ x: 1400, y: 600 }, { x: 2000, y: 0 }), 40)
        );
        expect(corner.potted).toContainEqual({ n: 3, pocket: 2 });
        const side = simulate(
            [
                { n: 0, x: 1000, y: 600 },
                { n: 4, x: 1000, y: 250 }
            ],
            shot(270_000, 35)
        );
        expect(side.potted[0]).toEqual({ n: 4, pocket: 1 });
    });

    it("draws the cue ball back with bottom spin and follows with top", () => {
        const balls = [
            { n: 0, x: 500, y: 500 },
            { n: 1, x: 900, y: 500 }
        ];
        const end = (follow: number) =>
            simulate(balls, shot(0, 30, { follow })).balls.find((ball) => ball.n === 0)!.x;
        expect(end(-100)).toBeLessThan(end(0) - 20);
        expect(end(100)).toBeGreaterThan(end(0) + 20);
    });
});
