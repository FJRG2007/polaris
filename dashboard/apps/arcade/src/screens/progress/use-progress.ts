"use client";

/** A reader's progress: the last answer at once, then what the server says now. */

import { call } from "../party/api";
import type { PartyKind } from "../../lib/party/schema";
import type { Progress } from "../../lib/progress/read";
import { useCallback, useEffect, useState } from "react";

const known = new Map<string, Progress>();

export function useProgress(game: PartyKind | null) {
    const path = game ? `progress?game=${game}` : "progress";
    const [data, setData] = useState<Progress | null>(() => known.get(path) ?? null);
    const [failed, setFailed] = useState(false);
    const load = useCallback(async () => {
        setFailed(false);
        const answer = await call<Progress>(path);
        // Anything that is not progress leaves what is already drawn
        if (!answer.ok || !answer.data.overall) return setFailed(true);
        known.set(path, answer.data);
        setData(answer.data);
    }, [path]);
    useEffect(() => void load(), [load]);
    return { data, failed, reload: load };
}
