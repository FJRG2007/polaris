"use client";

/**
 * Small pieces the Sounds tab draws in several places: a level slider, and the
 * one player the screen listens through.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Slider } from "@polaris/ui";

/** A volume, 0 to 1, as a level slider shows it. */
export const volumeText = (volume: number) => `${Math.round(volume * 100)}%`;

/** A pitch, 1 being as recorded, as a level slider shows it. */
export const pitchText = (pitch: number) => `${Number(pitch.toFixed(2))}x`;

/** Where the screen reads one of the server's sounds from. The time it last
 *  changed is in the address, so a replaced file is not answered from cache. */
export function soundUrl(installedAppId: string, soundId: string, updatedAt: string): string {
    return `/api/apps/installed/${installedAppId}/minecraft/sounds/${soundId}?v=${encodeURIComponent(updatedAt)}`;
}

/** A volume or a pitch, as a slider with its value beside it. */
export function LevelSlider({
    label,
    value,
    min,
    max,
    step,
    disabled,
    format,
    onChange
}: {
    label: string;
    value: number;
    /** How the value reads beside the track: `volumeText` or `pitchText`. */
    format: (value: number) => string;
    min: number;
    max: number;
    step: number;
    disabled?: boolean;
    onChange: (value: number) => void;
}) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-xs">
            <span className="truncate text-muted-foreground" title={label}>
                {label}
            </span>
            <Slider
                min={min}
                max={max}
                step={step}
                value={value}
                disabled={disabled}
                aria-label={label}
                format={format}
                onValueChange={onChange}
            />
        </label>
    );
}

/**
 * One audio element for the whole screen: pressing Listen on another sound
 * stops the first. Pitch is played as the game plays it, by speed, so a 1.5 is
 * heard here as it will be heard in the game. `unplayable` is set when the
 * browser cannot play Ogg at all (Safari before 17).
 */
export function usePreview(): {
    playing: string | null;
    unplayable: boolean;
    play: (id: string, url: string, volume?: number, pitch?: number) => void;
    stop: () => void;
} {
    const audio = useRef<HTMLAudioElement | null>(null);
    const [playing, setPlaying] = useState<string | null>(null);
    const [unplayable, setUnplayable] = useState(false);

    const stop = useCallback(() => {
        audio.current?.pause();
        setPlaying(null);
    }, []);

    useEffect(() => () => audio.current?.pause(), []);

    const play = useCallback((id: string, url: string, volume = 1, pitch = 1) => {
        audio.current?.pause();
        const element = new Audio(url);
        audio.current = element;
        element.volume = Math.min(1, Math.max(0, volume));
        element.preservesPitch = false;
        element.playbackRate = pitch;
        element.onended = () => setPlaying((current) => (current === id ? null : current));
        setPlaying(id);
        element.play().catch((caught: unknown) => {
            setPlaying((current) => (current === id ? null : current));
            if (caught instanceof DOMException && caught.name === "NotSupportedError")
                setUnplayable(true);
        });
    }, []);

    return { playing, unplayable, play, stop };
}
