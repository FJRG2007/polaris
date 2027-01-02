"use client";

/** Mute and volume, one press each, so a remote can reach both. */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { useSyncExternalStore } from "react";
import { playSound, unlockAudio } from "./audio";
import { Music, Volume1, Volume2, VolumeX } from "lucide-react";
import { DEFAULT_AUDIO, nextVolume, readAudio, subscribeAudio, writeAudio } from "./audio-settings";

export function SoundControls() {
    const t = useArcadeT();
    const { muted, volume, quiet = false } = useSyncExternalStore(subscribeAudio, readAudio, () => DEFAULT_AUDIO);
    const mute = muted ? t("party.unmute") : t("party.mute");
    const percent = Math.round(volume * 100);
    const loud = t("party.volume", { percent });
    return (
        <div className="flex shrink-0 items-center">
            <Button
                variant="ghost"
                size="sm"
                data-quiet
                aria-pressed={muted}
                aria-label={mute}
                title={mute}
                onClick={() => {
                    unlockAudio();
                    writeAudio({ muted: !muted });
                }}
            >
                {muted ? (
                    <VolumeX className="h-4 w-4" aria-hidden />
                ) : (
                    <Volume2 className="h-4 w-4" aria-hidden />
                )}
            </Button>
            {!muted && (
                <Button
                    variant="ghost"
                    size="sm"
                    data-quiet
                    aria-pressed={!quiet}
                    aria-label={t("party.music")}
                    title={t("party.music")}
                    className={quiet ? "opacity-40" : undefined}
                    onClick={() => {
                        unlockAudio();
                        writeAudio({ quiet: !quiet });
                    }}
                >
                    <Music className="h-4 w-4" aria-hidden />
                </Button>
            )}
            {!muted && (
                <Button
                    variant="ghost"
                    size="sm"
                    data-quiet
                    aria-label={loud}
                    title={loud}
                    onClick={() => {
                        unlockAudio();
                        writeAudio({ volume: nextVolume(volume) });
                        playSound("join");
                    }}
                >
                    <Volume1 className="h-4 w-4" aria-hidden />
                    <span className="text-xs tabular-nums" aria-hidden>
                        {percent}%
                    </span>
                </Button>
            )}
        </div>
    );
}
