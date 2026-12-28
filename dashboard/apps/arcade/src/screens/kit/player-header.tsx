"use client";

/** Who is playing: avatar, name and score, the one to move lit up. */

import { cn } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { avatarColor } from "./palette";
import type { PublicPlayer } from "../../lib/party/engine";

export function Avatar({
    name,
    color,
    className
}: {
    name: string;
    color?: string;
    className?: string;
}) {
    return (
        <span
            aria-hidden
            className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-bold uppercase",
                className
            )}
            style={{ background: color ?? avatarColor(name), color: "#0f172a" }}
        >
            {[...name.trim()][0] ?? "?"}
        </span>
    );
}

export function PlayerHeader({
    players,
    turn,
    colors
}: {
    players: readonly PublicPlayer[];
    /** The seat to move, or null once nobody is. */
    turn: number | null;
    colors: readonly string[];
}) {
    const t = useArcadeT();
    return (
        <ul className="flex w-full min-w-0 max-w-2xl items-stretch justify-center gap-3 px-2">
            {players.map((player, seat) => (
                <li
                    key={player.id}
                    aria-current={turn === seat ? "true" : undefined}
                    className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-xl border-2 bg-muted px-3 py-1.5 transition-transform duration-300",
                        turn === seat ? "scale-105" : "border-transparent opacity-70"
                    )}
                    style={turn === seat ? { borderColor: colors[seat] } : undefined}
                >
                    <Avatar name={player.name} color={colors[seat]} />
                    <span className="min-w-0 flex-1 truncate text-left font-medium" title={player.name}>
                        {player.name}
                    </span>
                    <span
                        key={player.score}
                        className="kit-pop shrink-0 text-xl font-bold tabular-nums"
                        aria-label={t("party.score", { name: player.name, count: player.score })}
                    >
                        {player.score}
                    </span>
                </li>
            ))}
        </ul>
    );
}
