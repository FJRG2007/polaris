"use client";

/** Who is playing: avatar, name and score, the one to move lit up. */

import { cn } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { useArcadeT } from "../i18n";
import { playSound } from "./audio";
import { avatarColor } from "./palette";
import { useEffect, useState, type ReactNode } from "react";
import type { Clock, PublicPlayer } from "../../lib/party/engine";

export function Avatar({
    name,
    color,
    className,
    account,
    size = 36
}: {
    name: string;
    color?: string;
    className?: string;
    /** A signed-in player's account: their own picture instead of an initial. */
    account?: string;
    /** In pixels, for the picture. */
    size?: number;
}) {
    const Face = account ? (hostUi as { avatar?: { Avatar?: AccountFace } }).avatar?.Avatar : undefined;
    if (Face && account)
        return (
            <span
                aria-hidden
                className={cn("flex shrink-0 rounded-full", className)}
                style={{ boxShadow: color ? `0 0 0 3px ${color}` : undefined }}
            >
                <Face person={{ id: account, name }} size={size} status={false} />
            </span>
        );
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

type AccountFace = (props: {
    person: { id: string; name: string };
    size: number;
    status: boolean;
}) => ReactNode;

/** Minutes and seconds, rounded up: 0:00 only once the time is truly gone. */
export function clockText(ms: number): string {
    const seconds = Math.ceil(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** One player's time, counting down here from what the server last said. */
function Time({ clock, seat, name }: { clock: Clock; seat: 0 | 1; name: string }) {
    const t = useArcadeT();
    const [left, setLeft] = useState(clock.remainingMs[seat]);
    const running = clock.running === seat;
    useEffect(() => {
        const since = Date.now();
        const read = () =>
            setLeft(Math.max(0, clock.remainingMs[seat] - (running ? Date.now() - since : 0)));
        read();
        if (!running) return;
        const timer = setInterval(read, 200);
        return () => clearInterval(timer);
    }, [clock, seat, running]);
    const seconds = Math.ceil(left / 1000);
    const low = seconds <= 10;
    useEffect(() => {
        if (running && low && seconds > 0) playSound("tick");
    }, [running, low, seconds]);
    return (
        <span
            role="timer"
            aria-label={t("party.timeLeft", { name, time: clockText(left) })}
            className={cn(
                "block text-sm font-semibold tabular-nums",
                low ? "text-danger" : "text-muted-foreground",
                running && !low && "text-foreground"
            )}
        >
            {clockText(left)}
        </span>
    );
}

export function PlayerHeader({
    players,
    turn,
    colors,
    clock,
    note
}: {
    players: readonly PublicPlayer[];
    /** The seat to move, or null once nobody is. */
    turn: number | null;
    colors: readonly string[];
    clock?: Clock | null;
    note?: (seat: number) => string;
}) {
    const t = useArcadeT();
    return (
        <ul
            className={cn(
                "flex w-full min-w-0 max-w-2xl items-stretch justify-center gap-3 px-2",
                // Four names side by side leave a phone no room for any of them
                players.length > 2 && "flex-wrap"
            )}
        >
            {players.map((player, seat) => (
                <li
                    key={player.id}
                    aria-current={turn === seat ? "true" : undefined}
                    className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-xl border-2 bg-muted px-3 py-1.5 transition-transform duration-300",
                        players.length > 2 && "basis-36",
                        turn === seat ? "scale-105" : "border-transparent opacity-70"
                    )}
                    style={turn === seat ? { borderColor: colors[seat] } : undefined}
                >
                    <Avatar name={player.name} color={colors[seat]} account={player.account} />
                    <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate font-medium" title={player.name}>
                            {player.name}
                        </span>
                        {note && (
                            <span className="block truncate text-sm text-muted-foreground">
                                {note(seat)}
                            </span>
                        )}
                        {clock && !player.computer && (
                            <Time clock={clock} seat={seat as 0 | 1} name={player.name} />
                        )}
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
