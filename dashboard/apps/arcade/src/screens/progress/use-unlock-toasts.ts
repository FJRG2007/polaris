"use client";

/** Says what a match just unlocked, once it is over. */

import { call } from "../party/api";
import { useArcadeT } from "../i18n";
import { useToast } from "@polaris/ui";
import { useEffect, useRef } from "react";
import type { Unlocked } from "../../lib/progress/read";

/** How long the server is given to record the match. */
const SETTLE_MS = 1500;

export function useUnlockToasts(over: boolean) {
    const t = useArcadeT();
    const toast = useToast();
    const since = useRef(Date.now());
    useEffect(() => {
        if (!over) return;
        const timer = setTimeout(async () => {
            // Asked as seconds ago, so the two clocks need not agree
            const recent = Math.ceil((Date.now() - since.current) / 1000);
            const answer = await call<{ unlocked: Unlocked[] }>(
                `progress?recent=${Math.min(recent, 3600)}`
            );
            since.current = Date.now();
            // A guest has no account and is refused: nothing to say
            if (!answer.ok) return;
            for (const { words, title } of answer.data.unlocked ?? [])
                toast.show({
                    key: `arcade-achievement-${words}`,
                    title: t("progress.notifyTitle", { count: 1 }),
                    body: title
                });
        }, SETTLE_MS);
        return () => clearTimeout(timer);
    }, [over]);
}
