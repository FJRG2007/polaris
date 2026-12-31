"use client";

/**
 * BusyVerb: what Polar says it is doing while it thinks - one word picked at
 * random for each wait ("Brewing", "Following the North Star"), instead of the
 * same "Thinking" every time. The word stays put for the whole wait so a screen
 * reader is not told something new every second.
 */

import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

const BUSY_VERBS = [
    "pondering",
    "brewing",
    "mulling",
    "rummaging",
    "sniffing",
    "pawing",
    "fishing",
    "thawing",
    "honey",
    "whittling",
    "simmering",
    "kneading",
    "stirring",
    "untangling",
    "puzzling",
    "tinkering",
    "noodling",
    "concocting",
    "sketching",
    "weaving",
    "stargazing",
    "northStar",
    "charting",
    "navigating",
    "whisking",
    "marinating",
    "distilling",
    "polishing",
    "connecting",
    "igloo",
    "mixing",
    "juggling",
    "hatching",
    "unfolding",
    "snowballing"
] as const;

type Verb = (typeof BUSY_VERBS)[number];

/** The word last on screen. A sent message moves from the composer to its
 *  thread within one wait, and the word goes with it. */
let last: { verb: Verb; goneAt: number } | null = null;
const SAME_WAIT_MS = 2_000;

function pickVerb(): Verb {
    if (last && Date.now() - last.goneAt < SAME_WAIT_MS) return last.verb;
    return BUSY_VERBS[Math.floor(Math.random() * BUSY_VERBS.length)]!;
}

export function BusyVerb() {
    const t = useTranslations("polar");
    const [verb] = useState(pickVerb);
    useEffect(
        () => () => {
            last = { verb, goneAt: Date.now() };
        },
        [verb]
    );
    return <>{t(`busyVerbs.${verb}`)}</>;
}
