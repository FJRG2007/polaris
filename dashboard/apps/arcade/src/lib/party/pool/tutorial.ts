/** Pool's guided tutorial: a straight pot, the ball in hand and the eight. */

import * as engine from "../engine";
import { angleTo, type Ball } from "./table";
import type { Action } from "../schema";
import { defaultRules } from "../house-rules";
import { startPool, type PoolState } from "./rules";
import type { TutorialStep, TutorialText } from "../tutorials";

const SHOOT = ['[data-action="shoot"]'];

/** Any shot is accepted, and passes by potting without a foul: this one does. */
const shot = (from: readonly [number, number], to: readonly [number, number]): Action => ({
    type: "pool",
    angle: angleTo({ x: from[0], y: from[1] }, { x: to[0], y: to[1] }),
    power: 50,
    side: 0,
    follow: 0
});

function lesson(balls: readonly Ball[], more: Partial<PoolState>) {
    return (text: TutorialText, now: number): engine.Match => {
        const rules = defaultRules("pool");
        const empty = engine.createMatch("pool", { rules });
        const seated = engine.joinMatch(empty, { id: "0", name: text.you }, now)!;
        const match = engine.joinMatch(seated, { id: "1", name: text.rival }, now)!;
        const pool = { ...startPool(rules), opening: false, hand: false, balls, ...more };
        return { ...match, turn: 0, pool };
    };
}

export const POOL_TUTORIAL: readonly TutorialStep[] = [
    {
        id: "pot",
        setup: lesson(
            [
                { n: 0, x: 1400, y: 600 },
                { n: 2, x: 1750, y: 250 },
                { n: 8, x: 600, y: 500 },
                { n: 11, x: 300, y: 800 }
            ],
            {}
        ),
        move: shot([1400, 600], [1750, 250]),
        targets: SHOOT
    },
    {
        id: "hand",
        setup: lesson(
            [
                { n: 0, x: 500, y: 500 },
                { n: 5, x: 250, y: 250 },
                { n: 8, x: 1200, y: 500 },
                { n: 12, x: 1600, y: 800 }
            ],
            { hand: true, foul: "scratch", groups: ["solids", "stripes"] }
        ),
        move: shot([500, 500], [250, 250]),
        targets: SHOOT
    },
    {
        id: "eight",
        setup: lesson(
            [
                { n: 0, x: 1350, y: 650 },
                { n: 8, x: 1700, y: 300 },
                { n: 12, x: 400, y: 400 }
            ],
            { groups: ["solids", "stripes"] }
        ),
        move: shot([1350, 650], [1700, 300]),
        targets: SHOOT
    }
];
