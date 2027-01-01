/** The computer at Chinchon, playing from what its own seat sees. */

import type { Level } from "../ai";
import type { Action } from "../schema";
import * as deck from "../cards/spanish";
import type { ChinchonView } from "./game";
import { arrange, looseValue } from "./melds";
import type { HouseRules } from "../rules/options";

/** How close a card is to making a meld with the others. */
function promise(card: number, hand: readonly number[]): number {
    if (deck.isJoker(card)) return 20;
    return hand.reduce((sum, other) => {
        if (other === card || deck.isJoker(other)) return sum;
        if (deck.rankOf(other) === deck.rankOf(card)) return sum + 3;
        const apart = Math.abs(deck.rankOf(other) - deck.rankOf(card));
        return deck.suitOf(other) === deck.suitOf(card) && apart <= 2 ? sum + 3 - apart : sum;
    }, 0);
}

/** The card to throw from `hand`, and what the other seven then cost. */
function throwFrom(
    hand: readonly number[],
    allowed: readonly number[],
    eightNine: boolean,
    level: Level
) {
    let best = { card: allowed[0]!, points: Infinity, score: Infinity };
    for (const card of allowed) {
        const rest = hand.filter((each) => each !== card);
        const { points } = arrange(rest, eightNine);
        // An easy computer looks no further than the points in hand
        const keep = level === "hard" ? promise(card, hand) - looseValue(card) / 4 : 0;
        const score = points * 2 + keep;
        if (score < best.score) best = { card, points, score };
    }
    return best;
}

export function chinchonBot(
    view: ChinchonView,
    level: Level,
    rules: HouseRules,
    /** Whether nobody else will deal the next hand. */
    alone: boolean,
    random: () => number = Math.random
): Action | null {
    const { options, hand } = view;
    const eightNine = rules.eightNine === true;
    if (options.next) return alone ? { type: "card", do: "next" } : null;
    if (options.close.length) {
        const { card } = throwFrom(hand, options.close, eightNine, level);
        return { type: "card", do: "close", card };
    }
    if (options.discard.length) {
        // Now and then any card left over goes: computers that each hold what
        // another waits for would otherwise never finish a hand
        const spare = arrange(hand, eightNine).loose.filter((card) =>
            options.discard.includes(card)
        );
        const card =
            spare.length && random() < (level === "easy" ? 0.3 : 0.1)
                ? spare[Math.floor(random() * spare.length)]!
                : throwFrom(hand, options.discard, eightNine, level).card;
        return { type: "card", do: "play", card };
    }
    if (options.take && view.top !== null) {
        const held = arrange(hand, eightNine).points;
        const after = throwFrom([...hand, view.top], hand, eightNine, level).points;
        // Worth it where it makes the hand cheaper, not merely different
        if (after < held - (level === "hard" ? 2 : 4)) return { type: "card", do: "take" };
    }
    if (options.draw) return { type: "card", do: "draw" };
    return options.take ? { type: "card", do: "take" } : null;
}
