"use client";

/**
 * The table a match is played on: the whole viewport, a slim bar with the way
 * out, sound and full screen, and everything else given to the game. Safe areas
 * keep it off a phone's notch and a television's edges.
 */

import { useArcadeT } from "../i18n";
import { KitStyles } from "./styles";
import { useGameKeys } from "./game-keys";
import { useEffect, useState } from "react";
import { Expand, Shrink } from "lucide-react";
import { SoundControls } from "./sound-controls";
import { playSound, useGameAudio, type Mood } from "./audio";
import { Button, clearWindowControls, windowControlsBand } from "@polaris/ui";

/** Every press on a control clicks, except those with a sound of their own. */
export function pressSound(event: React.MouseEvent) {
    const control = (event.target as HTMLElement).closest("button, a");
    if (control && !control.matches('[data-quiet], [aria-disabled="true"]')) playSound("button");
}

function FullScreen() {
    const t = useArcadeT();
    const [full, setFull] = useState(false);
    const [able, setAble] = useState(false);
    useEffect(() => {
        setAble(Boolean(document.fullscreenEnabled));
        const read = () => setFull(Boolean(document.fullscreenElement));
        read();
        document.addEventListener("fullscreenchange", read);
        return () => document.removeEventListener("fullscreenchange", read);
    }, []);
    if (!able) return null;
    const label = full ? t("exitFullscreen") : t("fullscreen");
    const Icon = full ? Shrink : Expand;
    return (
        <Button
            variant="ghost"
            size="sm"
            aria-pressed={full}
            aria-label={label}
            title={label}
            onClick={() => {
                // The whole page, so dialogs stay on top of the game
                const change = full
                    ? document.exitFullscreen()
                    : document.documentElement.requestFullscreen();
                void change.catch(() => undefined);
            }}
        >
            <Icon className="h-4 w-4" aria-hidden />
        </Button>
    );
}

export function GameStage({
    title,
    accent,
    mood,
    exit,
    children
}: {
    title: string;
    /** The game's own color, glowing behind the table. */
    accent: string;
    mood: Mood;
    /** The way out, a control marked `data-back`. A television has none. */
    exit?: React.ReactNode;
    children: React.ReactNode;
}) {
    useGameAudio(mood);
    useGameKeys();
    return (
        <div
            onClickCapture={pressSound}
            className={clearWindowControls(
                "kit-root fixed inset-0 z-50 flex flex-col bg-background"
            )}
            style={{
                backgroundImage: `radial-gradient(120% 80% at 50% 0%, ${accent}40, transparent 70%)`,
                paddingBottom: "env(safe-area-inset-bottom)",
                paddingLeft: "env(safe-area-inset-left)",
                paddingRight: "env(safe-area-inset-right)"
            }}
        >
            <KitStyles />
            <div aria-hidden className={windowControlsBand("bg-background")} />
            <header
                className="flex min-h-12 shrink-0 items-center gap-2 px-2"
                style={{ paddingTop: "env(safe-area-inset-top)" }}
            >
                {exit}
                <h1 className="min-w-0 flex-1 truncate text-base font-semibold" title={title}>
                    {title}
                </h1>
                <SoundControls />
                <FullScreen />
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2 sm:p-4">
                {children}
            </div>
        </div>
    );
}
