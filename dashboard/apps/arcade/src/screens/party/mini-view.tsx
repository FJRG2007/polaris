"use client";

/** The board of the games with their own state machine, one view each. */

import { HiloBoard } from "./hilo/view";
import { WheelBoard } from "./wheel/view";
import { LikelyBoard } from "./likely/view";
import type { MatchProps } from "./match-view";
import { TelephoneBoard } from "./telephone/view";

export function MiniView({ view, send }: Pick<MatchProps, "view" | "send">) {
    const extra = view.extra;
    if (!extra) return null;
    if (extra.kind === "telephone")
        return <TelephoneBoard view={view} extra={extra} send={send} />;
    if (extra.kind === "wheel") return <WheelBoard view={view} extra={extra} send={send} />;
    if (extra.kind === "likely") return <LikelyBoard view={view} extra={extra} send={send} />;
    return <HiloBoard view={view} extra={extra} send={send} />;
}
