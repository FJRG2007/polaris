"use client";

/** The places taken so far, where a game is played on after its winner. */

import { useArcadeT } from "../i18n";
import type { MatchView } from "../../lib/party/engine";
import { partnerOf } from "../../lib/party/race/parchis";

const NAMED = ["first", "second", "third"] as const;

export function Ranking({ view }: { view: MatchView }) {
    const t = useArcadeT();
    // A pair shares a place, and comes in side by side
    const size = view.race && partnerOf(view.race.pawns.length, 0, view.rules) !== null ? 2 : 1;
    const places = Array.from({ length: Math.ceil(view.ranking!.length / size) }, (_, place) =>
        view.ranking!.slice(place * size, (place + 1) * size)
    );
    return (
        <ol
            aria-label={t("party.ranking.title")}
            className="flex max-w-full shrink-0 flex-wrap justify-center gap-2 self-center text-sm"
        >
            {places.map((seats, place) => {
                const names = seats.map((seat) => view.players[seat]?.name).join(" + ");
                return (
                    <li
                        key={seats[0]}
                        data-place={place + 1}
                        className="kit-pop flex min-w-0 max-w-full items-center gap-2 rounded-full bg-muted px-3 py-1"
                    >
                        <span className="font-black tabular-nums">
                            {NAMED[place] ? t(`party.ranking.${NAMED[place]}`) : place + 1}
                        </span>
                        <span className="min-w-0 truncate" title={names}>
                            {names}
                        </span>
                    </li>
                );
            })}
        </ol>
    );
}
