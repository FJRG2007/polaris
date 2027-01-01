/** The guided tutorial of Brisca: a deal laid out by hand, cups as trumps. */

import * as engine from "../engine";
import { cardOf } from "../cards/spanish";
import { defaultRules } from "../house-rules";
import type { TutorialStep, TutorialText } from "../tutorials";

const [COINS, CUPS, SWORDS] = [0, 1, 2];

/** The learner's three cards, and what the rival has already led. */
function table(hand: readonly number[], led: number | null) {
    return (text: TutorialText, now: number): engine.Match => {
        let match = engine.createMatch("brisca", { rules: defaultRules("brisca") });
        for (const [index, name] of [text.you, text.rival].entries())
            match = engine.joinMatch(match, { id: String(index), name }, now) ?? match;
        return {
            ...match,
            brisca: {
                ...match.brisca!,
                turn: 0,
                trump: cardOf(CUPS!, 4),
                hands: [hand, [cardOf(SWORDS!, 4), cardOf(SWORDS!, 5)]],
                trick: led === null ? [] : [{ seat: 1, card: led }]
            }
        };
    };
}

const step = (
    id: string,
    hand: readonly number[],
    led: number | null,
    card: number
): TutorialStep => ({
    id,
    setup: table(hand, led),
    move: { type: "card", do: "play", card },
    targets: [`[data-target="card-${card}"]`]
});

export const BRISCA_TUTORIAL: readonly TutorialStep[] = [
    step(
        "lead",
        [cardOf(SWORDS!, 2), cardOf(COINS!, 1), cardOf(CUPS!, 3)],
        null,
        cardOf(SWORDS!, 2)
    ),
    step(
        "higher",
        [cardOf(COINS!, 1), cardOf(SWORDS!, 6), cardOf(CUPS!, 5)],
        cardOf(COINS!, 12),
        cardOf(COINS!, 1)
    ),
    step(
        "trump",
        [cardOf(CUPS!, 5), cardOf(SWORDS!, 6), cardOf(COINS!, 4)],
        cardOf(COINS!, 3),
        cardOf(CUPS!, 5)
    )
];
