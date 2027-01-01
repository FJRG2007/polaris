"use client";

/**
 * How a match ended, drawn like a game's own end screen: a band in the colors
 * of the outcome - green for the one who won, red for the one who lost, the
 * winner's color on a shared screen - with the winner's avatar, their name and
 * a line to go with it.
 */

import { cn } from "@polaris/ui";
import { Crown, Handshake } from "lucide-react";
import { Avatar } from "./player-header";
import type { ReactNode } from "react";

export type GameOutcome = "won" | "lost" | "draw" | "winner";

export function GameOverBanner({
    outcome,
    title,
    line,
    winner,
    color,
    account,
    children
}: {
    /** "winner" is a screen nobody in particular is looking at: it cheers the winner. */
    outcome: GameOutcome;
    title: string;
    /** The line under the title. */
    line?: string;
    /** Who won, left out on a draw. */
    winner?: string;
    /** The winner's seat color. */
    color?: string;
    /** The winner's account, for their picture. */
    account?: string;
    /** What may be done next, such as another game. */
    children?: ReactNode;
}) {
    return (
        <section
            data-outcome={outcome}
            aria-live="polite"
            className={cn(
                "kit-pop relative flex w-full max-w-md min-w-0 flex-col items-center gap-3 overflow-hidden rounded-2xl border-2 px-5 py-5 text-center shadow-lg",
                outcome === "won" && "border-success bg-success/15",
                outcome === "lost" && "border-danger bg-danger/15",
                outcome === "winner" && "border-primary bg-primary/15",
                outcome === "draw" && "border-border bg-muted/40"
            )}
        >
            <div className="relative">
                {winner ? (
                    <>
                        <Avatar
                            name={winner}
                            color={color}
                            account={account}
                            size={64}
                            className={cn(
                                "h-16 w-16 text-2xl ring-4 ring-background",
                                outcome === "lost" && "grayscale-[40%]"
                            )}
                        />
                        <Crown
                            aria-hidden
                            className="absolute -top-4 left-1/2 h-7 w-7 -translate-x-1/2 -rotate-12 fill-warning text-warning drop-shadow"
                        />
                    </>
                ) : (
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-background">
                        <Handshake aria-hidden className="h-8 w-8 text-muted-foreground" />
                    </span>
                )}
            </div>
            <p
                className={cn(
                    "max-w-full break-words text-3xl font-black uppercase tracking-wide sm:text-4xl",
                    outcome === "won" && "text-success",
                    outcome === "lost" && "text-danger",
                    outcome === "winner" && "text-primary"
                )}
            >
                {title}
            </p>
            {line && <p className="max-w-full break-words text-sm text-muted-foreground">{line}</p>}
            {children}
        </section>
    );
}
