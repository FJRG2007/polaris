"use client";

/** The reader's stars per level: the last answer at once, then what the server
 *  says now. */

import { call } from "../api";
import { useCallback, useEffect, useState } from "react";
import type { LevelStars } from "../../../lib/party/memory/levels";

let known: LevelStars | null = null;

export function useLevels() {
    const [stars, setStars] = useState<LevelStars | null>(() => known);
    const [failed, setFailed] = useState(false);
    const load = useCallback(async () => {
        setFailed(false);
        const answer = await call<{ stars?: LevelStars }>("progress?levels=memory");
        if (!answer.ok || !answer.data.stars) return setFailed(true);
        known = answer.data.stars;
        setStars(known);
    }, []);
    useEffect(() => void load(), [load]);
    return { stars, failed, reload: load };
}
