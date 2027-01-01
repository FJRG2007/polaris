/** The guided tutorial of Prism Rush: hands laid out by hand on a real table. */

import * as engine from "../engine";
import type { Action } from "../schema";
import { defaultRules } from "../house-rules";
import type { TutorialStep, TutorialText } from "../tutorials";

/** A ruby 5 on top, then what the step needs in the learner's hand. */
function table(hand: readonly number[]) {
    return (text: TutorialText, now: number): engine.Match => {
        let match = engine.createMatch("shed", {
            rules: { ...defaultRules("shed"), players: 2 }
        });
        for (const [index, name] of [text.you, text.rival].entries())
            match = engine.joinMatch(match, { id: String(index), name }, now) ?? match;
        const top = 9;
        const rival = [40, 41, 42, 43];
        const used = new Set([top, ...hand, ...rival]);
        const state = match.shed!;
        return {
            ...match,
            shed: {
                ...state,
                turn: 0,
                color: 0,
                table: {
                    ...state.table,
                    hands: [hand, rival],
                    discard: [top],
                    draw: Array.from({ length: 108 }, (_, card) => card).filter(
                        (card) => !used.has(card)
                    )
                }
            }
        };
    };
}

const step = (
    id: string,
    hand: readonly number[],
    move: Action,
    targets: readonly string[]
): TutorialStep => ({ id, setup: table(hand), move, targets });

const card = (id: number) => `[data-target="card-${id}"]`;

/** Cards that fit nothing on a ruby 5, so each step has one answer in a full hand. */
const REST = [31, 54, 78, 92] as const;

/** A real hand of seven, as a round deals it, the call step aside: that one is
 *  about the last two cards. */
export const CARD_TUTORIAL: readonly TutorialStep[] = [
    step("match", [15, 28, 67, ...REST], { type: "card", do: "play", card: 15 }, [card(15)]),
    step("draw", [28, 67, ...REST, 44], { type: "card", do: "draw" }, ['[data-action="draw"]']),
    step(
        "wild",
        [100, 28, 29, 67, ...REST.slice(1)],
        { type: "card", do: "play", card: 100, color: 1 },
        [card(100), '[data-color="1"]']
    ),
    step("call", [15, 28], { type: "card", do: "call" }, ['[data-action="call"]'])
];
