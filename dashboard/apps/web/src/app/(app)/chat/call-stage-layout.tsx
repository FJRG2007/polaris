"use client";

/**
 * The pieces of a call with something to watch: the big place, sized to the
 * largest 16:9 that fits, the thumbnails beside it that switch what has it, and
 * the tile of a running game for whoever is not in it. See
 * `docs/call-stage-layout.md`.
 */

import { Button, cn } from "@polaris/ui";
import { useLayerRequest } from "./call-layer";
import { useTileFit, type TileFit } from "./call-grid";
import type { ActivitySession } from "@/lib/chat/call-activity";
import type { CallActivity } from "./call-activity-panel";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronDown, ChevronUp, Joystick, Monitor } from "lucide-react";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import type { AppSlot } from "@/lib/app-extensions/types";
import { forwardRef, useCallback, useEffect, useRef, type ComponentPropsWithoutRef } from "react";

/** The size of the big place inside the element the ref is on. */
export function useStageFit() {
    return useTileFit<HTMLDivElement>(1, 0);
}

/**
 * One picture's place on the stage: the largest 16:9 box that fits, centered.
 * A game (`interactive`) takes all of a stage taller than it is wide - a phone
 * held upright - where a 16:9 strip of it would be too small to play. `away`
 * keeps it mounted without a box of its own. Unmeasured, it fills the stage.
 */
export function StageCell({
    fit,
    interactive = false,
    away = false,
    children
}: {
    fit: TileFit;
    interactive?: boolean;
    away?: boolean;
    children: React.ReactNode;
}) {
    const node = useRef<HTMLDivElement>(null);
    const upright = () => {
        const box = node.current?.parentElement?.getBoundingClientRect();
        return Boolean(box && box.height > box.width);
    };
    const sized = !away && fit.width > 0 && !(interactive && upright());
    return (
        <div
            ref={node}
            data-stage-cell={away ? "away" : "shown"}
            className={away ? "contents" : cn("grid min-h-0 min-w-0", !sized && "size-full")}
            style={sized ? { width: fit.width, height: fit.height } : undefined}
        >
            {children}
        </div>
    );
}

type StageThumbProps = ComponentPropsWithoutRef<"button"> & {
    name: string;
    /** The picture shown on it; without one it is the game. */
    stream?: MediaStream | null;
    /** The game's cover. */
    cover?: AppSlot;
    onPick: () => void;
};

/** A picture waiting in the strip: pressing it gives it the big place. Takes
 *  the ref and the props of a menu opened on it. */
export const StageThumb = forwardRef<HTMLButtonElement, StageThumbProps>(function StageThumb(
    { name, stream, cover, onPick, className, ...props },
    forwarded
) {
    const t = useTranslations("chat");
    const frame = useRef<HTMLButtonElement | null>(null);
    useLayerRequest(stream ?? null, frame, { screen: true, focused: false });
    const attach = useCallback(
        (node: HTMLButtonElement | null) => {
            frame.current = node;
            if (typeof forwarded === "function") forwarded(node);
            else if (forwarded) forwarded.current = node;
        },
        [forwarded]
    );
    const video = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        const element = video.current;
        if (!element || !stream) return;
        element.srcObject = stream;
        void element.play()?.catch(() => undefined);
    }, [stream]);
    const label = t("callStageView.show", { name });
    return (
        <button
            {...props}
            ref={attach}
            type="button"
            onClick={onPick}
            aria-label={label}
            title={label}
            className={cn(
                "relative flex size-full min-w-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted hover:border-border-strong focus-visible:border-border-strong",
                className
            )}
        >
            {stream === undefined ? (
                <GameLogo slot={cover} />
            ) : stream ? (
                <video ref={video} autoPlay playsInline muted className="size-full object-contain" />
            ) : (
                <Monitor aria-hidden className="size-6 text-muted-foreground" />
            )}
            <span className="absolute bottom-1 start-1 max-w-[calc(100%-0.5rem)] truncate rounded bg-background/80 px-1.5 py-0.5 text-[0.6875rem]">
                {name}
            </span>
        </button>
    );
});

/** A game's cover as a small picture, or the controller while there is none. */
export function GameLogo({ slot }: { slot: AppSlot | undefined }) {
    return slot ? (
        <span aria-hidden className="block w-14 shrink-0 overflow-hidden rounded">
            <AppSlotView slot={slot} />
        </span>
    ) : (
        <Joystick aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    );
}

/** A running game as a tile, for whoever is not in it. */
export function ActivityTile({
    activity,
    session
}: {
    activity: CallActivity;
    session: ActivitySession;
}) {
    const t = useTranslations("chat");
    const { answer } = activity;
    const name = activity.gameName(session.game) ?? t("callGames.someGame");
    const cover = answer?.ok
        ? answer.games.find((game) => game.id === session.game)?.cover
        : undefined;
    const starter = activity.nameOf(session.startedBy) || t("callGames.someone");
    const about = `${t("callGames.started", { name: starter, game: name })} - ${t(
        "callGames.playing",
        { count: session.players.length }
    )}`;
    return (
        <div
            role="group"
            aria-label={about}
            title={about}
            className="relative flex size-full min-h-0 min-w-0 flex-col items-center justify-center gap-1 overflow-hidden rounded-md border border-border bg-card p-1"
        >
            <GameLogo slot={cover} />
            <span className="relative flex max-w-full items-center gap-1 text-xs font-medium">
                <span className="min-w-0 truncate" title={name}>
                    {name}
                </span>
            </span>
            {answer === null ? null : answer.ok ? (
                <Button
                    size="sm"
                    className="relative"
                    disabled={activity.busy}
                    onClick={() => activity.play(session.game)}
                >
                    {t("callGames.join")}
                </Button>
            ) : (
                <span className="relative line-clamp-2 text-center text-[0.6875rem] text-muted-foreground">
                    {answer.reason === "denied"
                        ? t("callGames.denied")
                        : answer.reason === "seat"
                          ? t("callGames.seat")
                          : t("callGames.missing")}
                </span>
            )}
        </div>
    );
}

/** Puts the strip under the stage away, and back. */
export function StripToggle({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
    const t = useTranslations("chat");
    const label = hidden ? t("callStageView.showStrip") : t("callStageView.hideStrip");
    return (
        <button
            type="button"
            onClick={onToggle}
            aria-expanded={!hidden}
            aria-label={label}
            title={label}
            className="flex shrink-0 self-center rounded px-3 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
            {hidden ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
    );
}
