"use client";

/** The big moments of a parchis turn, shouted over the board for a beat. Mounted
 *  anew at every step, so two alike are both seen. */

import { useArcadeT } from "../../i18n";
import { useEffect, useState } from "react";
import type { RaceEvent } from "../../../lib/party/race/types";

const SHOWN_MS = 1600;

/** Most telling first. */
const BIG = ["penalty", "capture", "home", "barrier"] as const;

export function Announce({ events }: { events: readonly RaceEvent[] }) {
    const t = useArcadeT();
    const found = BIG.find((event) => events.includes(event));
    const [shown, setShown] = useState(true);
    useEffect(() => {
        const timer = setTimeout(() => setShown(false), SHOWN_MS);
        return () => clearTimeout(timer);
    }, []);
    if (!found || !shown) return null;
    return (
        <div className="pointer-events-none fixed inset-x-0 top-1/3 z-40 flex justify-center px-4">
            <p
                aria-hidden
                data-announce={found}
                className="kit-pop max-w-full break-words rounded-2xl border-4 border-foreground bg-background px-6 py-3 text-center text-3xl font-black shadow-2xl motion-reduce:animate-none sm:text-4xl"
            >
                {t(`party.race.shout.${found}`)}
            </p>
        </div>
    );
}
