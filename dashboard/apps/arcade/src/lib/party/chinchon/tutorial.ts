/** The guided tutorial of Chinchon: a hand one card short of closing. */

import * as engine from "../engine";
import type { Action } from "../schema";
import { cardOf } from "../cards/spanish";
import { defaultRules } from "../house-rules";
import type { TutorialStep, TutorialText } from "../tutorials";

const [COINS, CUPS, SWORDS, CLUBS] = [0, 1, 2, 3] as const;

const SET = [cardOf(COINS, 5), cardOf(CUPS, 5), cardOf(SWORDS, 5)];
const RUN = [cardOf(CLUBS, 1), cardOf(CLUBS, 2)];
const ACE = cardOf(SWORDS, 1);
const SPARE = cardOf(COINS, 12);
const WANTED = cardOf(CLUBS, 3);
const HELD = [...SET, ...RUN, ACE, SPARE];

function table(hand: readonly number[], step: "draw" | "discard") {
    return (text: TutorialText, now: number): engine.Match => {
        let match = engine.createMatch("chinchon", {
            rules: { ...defaultRules("chinchon"), players: 2 }
        });
        for (const [index, name] of [text.you, text.rival].entries())
            match = engine.joinMatch(match, { id: String(index), name }, now) ?? match;
        const state = match.chinchon!;
        const rival = [20, 22, 27, 29, 31, 40, 42];
        const top = step === "draw" ? WANTED : cardOf(CUPS, 12);
        const draw = [cardOf(CUPS, 1)];
        return {
            ...match,
            chinchon: {
                ...state,
                turn: 0,
                step,
                table: { ...state.table, hands: [hand, rival], discard: [top], draw }
            }
        };
    };
}

const step = (
    id: string,
    setup: TutorialStep["setup"],
    move: Action,
    targets: readonly string[]
): TutorialStep => ({ id, setup, move, targets });

const card = (id: number) => `[data-target="card-${id}"]`;
const THROWN = cardOf(CUPS, 11);

export const CHINCHON_TUTORIAL: readonly TutorialStep[] = [
    step("take", table(HELD, "draw"), { type: "card", do: "take" }, ['[data-action="take"]']),
    step("throw", table([...HELD, THROWN], "discard"), { type: "card", do: "play", card: THROWN }, [
        card(THROWN),
        '[data-action="discard"]'
    ]),
    step(
        "close",
        table([...SET, ...RUN, WANTED, ACE, SPARE], "discard"),
        { type: "card", do: "close", card: SPARE },
        [card(SPARE), '[data-action="close"]']
    )
];
