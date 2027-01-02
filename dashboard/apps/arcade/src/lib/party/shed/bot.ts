/**
 * The computer at Prism Rush. It reads only what its seat is shown, and its
 * choice depends on nothing but that, so asked twice it answers the same.
 */

import type { HouseRules } from "../rules/options";
import type { CardAction, ShedView } from "./game";
import { COLORS, DECK, points, type CardColor } from "./cards";

export type BotLevel = "easy" | "hard";

/** A number from the move and seat: how the computer forgets now and then. */
const chance = (view: ShedView, seat: number) =>
    (Math.imul(view.ply + 1, 2654435761) ^ Math.imul(seat + 7, 40503)) >>> 7;

function favorite(hand: readonly number[], skip: number): CardColor {
    const held = COLORS.map(
        (color) => hand.filter((card) => card !== skip && DECK[card]!.color === color).length
    );
    return held.indexOf(Math.max(...held)) as CardColor;
}

/** The other seat holding the fewest cards. */
const leader = (counts: readonly number[], seat: number) =>
    counts.reduce(
        // A seat with no cards has taken its place
        (best, count, at) =>
            at !== seat && count > 0 && (best < 0 || count < counts[best]!) ? at : best,
        -1
    );

function playing(view: ShedView, seat: number, card: number, rules: HouseRules): CardAction {
    const { color, face } = DECK[card]!;
    return {
        type: "card",
        do: "play",
        card,
        ...(color === null ? { color: favorite(view.hand, card) } : {}),
        ...(rules.sevenZero === true && face === "7" && view.hand.length > 1
            ? { target: leader(view.counts, seat) }
            : {})
    };
}

function best(view: ShedView, seat: number, level: BotLevel): number {
    const { playable } = view.options;
    if (level === "easy") return playable[chance(view, seat) % playable.length]!;
    const near = Math.min(...view.counts.filter((count, at) => at !== seat && count > 0)) <= 2;
    const held = (card: number) =>
        view.hand.filter((each) => DECK[each]!.color === DECK[card]!.color).length;
    const worth = (card: number) => {
        const { color, face } = DECK[card]!;
        const attack = face === "two" || face === "four" || face === "skip";
        // Wilds are kept for when nothing else fits, or somebody is nearly out
        if (color === null) return near && attack ? 200 : -50;
        return held(card) * 5 + points(card) + (near && attack ? 100 : 0);
    };
    return playable.reduce((a, b) => (worth(b) > worth(a) ? b : a));
}

/** The computer's next action from `seat`, or null where nothing waits on it.
 *  `alone` is a table with no person at it, which deals itself on. */
export function botAction(
    view: ShedView,
    seat: number,
    level: BotLevel,
    rules: HouseRules,
    alone = false
): CardAction | null {
    const may = view.options;
    if (may.next) return alone ? { type: "card", do: "next" } : null;
    const roll = chance(view, seat);
    const forgets = level === "easy" ? roll % 3 === 0 : roll % 12 === 0;
    if (may.catch && (level === "hard" || roll % 2 === 0)) return { type: "card", do: "catch" };
    if (view.turn !== seat) {
        if (view.exposed === seat) return forgets ? null : { type: "card", do: "call" };
        const [jump] = may.playable;
        return jump !== undefined && level === "hard" ? playing(view, seat, jump, rules) : null;
    }
    if (may.call && !forgets) return { type: "card", do: "call" };
    // A four from someone still holding many cards is worth doubting
    if (may.challenge && level === "hard" && roll % 3 === 0)
        return { type: "card", do: "challenge" };
    if (may.playable.length) return playing(view, seat, best(view, seat, level), rules);
    if (may.take) return { type: "card", do: "take" };
    if (may.pass) return { type: "card", do: "pass" };
    return may.draw ? { type: "card", do: "draw" } : null;
}
