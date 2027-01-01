/** The guided tutorials of the games with their own state machine. */

import * as engine from "./engine";
import { defaultRules } from "./house-rules";
import type { Action, PartyKind } from "./schema";
import { LEARNER, type TutorialStep, type TutorialText } from "./tutorials";

/** A match started with the learner and as many rivals as it needs. */
function started(kind: PartyKind, text: TutorialText, rivals: number, now: number): engine.Match {
    let match = engine.createMatch(kind, { rules: defaultRules(kind), seed: "tutorial" });
    for (let seat = 0; seat <= rivals; seat += 1) {
        const name = seat === 0 ? text.you : seat === 1 ? text.rival : `${text.rival} ${seat}`;
        match = engine.joinMatch(match, { id: String(seat), name }, now) ?? match;
    }
    return engine.act(match, LEARNER, { type: "start" }, now)!;
}

/** A face, so the book has something to show. */
const FACE: Action = {
    type: "sketch",
    step: 1,
    done: true,
    ops: [
        { do: "line", id: 1, color: 1, size: 3, points: [380, 300, 381, 300] },
        { do: "line", id: 2, color: 1, size: 3, points: [620, 300, 621, 300] },
        { do: "line", id: 3, color: 3, size: 2, points: [360, 460, 500, 560, 640, 460] }
    ]
};

/** Three books filled by the clock and one drawing each, on the second page. */
function reading(text: TutorialText, now: number): engine.Match {
    let match = started("telephone", text, 2, now);
    match = engine.tick(match, match.deadline!)!;
    for (const id of ["0", "1", "2"])
        match = engine.act(match, { host: false, playerId: id }, FACE, now) ?? match;
    match = engine.tick(match, match.deadline!)!;
    return engine.act(match, LEARNER, { type: "advance", at: 0 }, now)!;
}

export const MINI_TUTORIALS: Readonly<Record<string, readonly TutorialStep[]>> = {
    telephone: [
        {
            id: "write",
            setup: (text, now) => started("telephone", text, 2, now),
            move: { type: "tell", step: 0, text: "A cat", done: true },
            targets: ['[data-action="idea"]', '[data-action="tell"]']
        },
        {
            id: "like",
            setup: reading,
            move: { type: "like", book: 0, page: 1 },
            targets: ['[data-like="1"]']
        }
    ],
    wheel: [
        {
            id: "spin",
            setup: (text, now) => started("wheel", text, 0, now),
            move: { type: "spin" },
            targets: ['[data-action="spin"]']
        }
    ],
    likely: [
        {
            id: "vote",
            setup: (text, now) => started("likely", text, 2, now),
            move: { type: "vote", player: "1" },
            targets: ['[data-choice="1"]']
        }
    ],
    hilo: [
        {
            id: "guess",
            setup: (text, now) => started("hilo", text, 0, now),
            move: { type: "guess", higher: true, at: 0 },
            targets: ['[data-action="higher"]']
        }
    ]
};
