"use client";

/** A TV app's wordmark, filling the key it is drawn on, in the theme's version. */

import { cn } from "@polaris/ui";
import type { TvAppLogo } from "./tv-app-logos";

/** One color where the brand's own file would not read on the key. */
const MONO = {
    light: "brightness-0 dark:brightness-100",
    dark: "dark:brightness-0 dark:invert"
} as const;

function Art({ src, className }: { src: string; className?: string }) {
    return (
        <img
            src={src}
            alt=""
            draggable={false}
            className={cn("absolute inset-0 size-full object-contain", className)}
        />
    );
}

export function TvAppWordmark({ logo, large }: { logo: TvAppLogo; large: boolean }) {
    const keep = logo.mono?.keep;
    const height = large ? 1.75 : 1.5;
    return (
        <span
            className={cn("relative block max-w-full", !keep && "w-full", large ? "h-7" : "h-6")}
            // Sized to the file, so the part kept in color lines up with the one under it.
            style={
                keep
                    ? {
                          width: `min(100%, ${height * keep.ratio}rem)`,
                          height: "auto",
                          aspectRatio: keep.ratio
                      }
                    : undefined
            }
        >
            {logo.darkSrc ? (
                <>
                    <Art src={logo.src} className="dark:hidden" />
                    <Art src={logo.darkSrc} className="hidden dark:block" />
                </>
            ) : (
                <Art
                    src={logo.src}
                    className={cn(
                        logo.mono && MONO[logo.mono.theme],
                        logo.square && "object-cover"
                    )}
                />
            )}
            {keep && (
                <span
                    className="absolute inset-0"
                    style={{ clipPath: `inset(0 ${(1 - keep.part) * 100}% 0 0)` }}
                >
                    <Art src={logo.src} />
                </span>
            )}
        </span>
    );
}
