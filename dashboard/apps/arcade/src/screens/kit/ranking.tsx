"use client";

/** The places taken so far, where a game is played on after its winner. */

import { useArcadeT } from "../i18n";
import type { MatchView } from "../../lib/party/engine";

const NAMED = ["first", "second", "third"] as const;

export function Ranking({ view }: { view: MatchView }) {
    const t = useArcadeT();
    return (
        <ol
            aria-label={t("party.ranking.title")}
            className="flex max-w-full shrink-0 flex-wrap justify-center gap-2 self-center text-sm"
        >
            {view.ranking!.map((seat, place) => (
                <li
                    key={seat}
                    data-place={place + 1}
                    className="kit-pop flex min-w-0 max-w-full items-center gap-2 rounded-full bg-muted px-3 py-1"
                >
                    <span className="font-black tabular-nums">
                        {NAMED[place] ? t(`party.ranking.${NAMED[place]}`) : place + 1}
                    </span>
                    <span className="min-w-0 truncate" title={view.players[seat]?.name}>
                        {view.players[seat]?.name}
                    </span>
                </li>
            ))}
        </ol>
    );
}
