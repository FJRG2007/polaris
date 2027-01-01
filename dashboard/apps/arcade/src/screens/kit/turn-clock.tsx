"use client";

/** What is left of the running turn, counted down from what the view said. */

import { cn } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { playSound } from "./audio";
import { useEffect, useState } from "react";
import type { MatchView } from "../../lib/party/engine";

/** The last seconds are told apart, and ticked. */
const URGENT_S = 5;

export function TurnClock({ view }: { view: MatchView }) {
    const t = useArcadeT();
    const [seconds, setSeconds] = useState(() => Math.ceil((view.turnLeftMs ?? 0) / 1000));
    useEffect(() => {
        const end = Date.now() + (view.turnLeftMs ?? 0);
        const count = () => setSeconds(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
        count();
        const timer = setInterval(count, 250);
        return () => clearInterval(timer);
    }, [view]);
    const urgent = seconds <= URGENT_S;
    useEffect(() => {
        if (urgent && seconds > 0) playSound("tick");
    }, [urgent, seconds]);
    return (
        <p
            role="timer"
            data-urgent={urgent || undefined}
            className={cn(
                "shrink-0 self-center rounded-full border border-border px-3 py-0.5 text-sm font-semibold tabular-nums",
                urgent ? "bg-danger/15 text-danger" : "bg-muted"
            )}
        >
            {t("party.turnLeft", { count: seconds })}
        </p>
    );
}
