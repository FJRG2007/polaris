/** The computer at Brisca, playing from what its own seat sees. */

import type { Level } from "../ai";
import type { Action } from "../schema";
import * as deck from "../cards/spanish";
import { leading, pointsOf, sideOf, strength, type BriscaView } from "./game";

export function briscaBot(
    view: BriscaView,
    seat: number,
    level: Level,
    /** Whether nobody else will deal the next hand. */
    alone: boolean,
    random: () => number = Math.random
): Action | null {
    const { options } = view;
    if (options.next) return alone ? { type: "card", do: "next" } : null;
    if (options.sing.length) return { type: "card", do: "sing", color: options.sing[0] as 0 };
    if (options.swap !== null) return { type: "card", do: "swap" };
    const cards = options.playable;
    if (!cards.length) return null;
    const play = (card: number): Action => ({ type: "card", do: "play", card });
    // An easy computer often just throws something
    if (level === "easy" && random() < 0.5)
        return play(cards[Math.floor(random() * cards.length)]!);
    const trumps = deck.suitOf(view.trump);
    const isTrump = (card: number) => deck.suitOf(card) === trumps;
    /** How much a card is worth keeping. */
    const worth = (card: number) =>
        pointsOf(card) * 3 + strength(card) + (isTrump(card) ? 20 : 0);
    const cheapest = [...cards].sort((a, b) => worth(a) - worth(b))[0]!;
    const best = leading(view.trick, trumps);
    if (!best) return play(cheapest);
    const atStake = view.trick.reduce((sum, each) => sum + pointsOf(each.card), 0);
    const last = view.trick.length === view.counts.length - 1;
    if (sideOf(best.seat) === sideOf(seat)) {
        // The partner has it: load it with points, where nobody can take it away
        const safe = last || isTrump(best.card);
        const loaded = cards
            .filter((card) => !isTrump(card) && pointsOf(card) > 0)
            .sort((a, b) => pointsOf(b) - pointsOf(a))[0];
        return play(safe && loaded !== undefined ? loaded : cheapest);
    }
    const winning = cards.filter((card) => leading([best, { seat, card }], trumps)!.seat === seat);
    // Taken with the same suit, the card's own points come along
    const plain = winning
        .filter((card) => !isTrump(card))
        .sort((a, b) => pointsOf(b) - pointsOf(a) || strength(b) - strength(a))[0];
    if (plain !== undefined && (atStake > 0 || pointsOf(plain) > 0)) return play(plain);
    const trump = winning.filter(isTrump).sort((a, b) => worth(a) - worth(b))[0];
    if (trump !== undefined && (atStake >= 10 || (atStake > 0 && pointsOf(trump) === 0)))
        return play(trump);
    return play(cheapest);
}
