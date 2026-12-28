"use client";

/**
 * What the New Year looks like: the countdown and the greeting, full screen or
 * as a card in the corner. It only draws - when, and to whom, is
 * `new-year-moment`'s, and the admin preview hands it its own numbers.
 *
 * It takes no focus, so whoever is typing keeps typing, and sits under every
 * dialog. It draws its own night sky in every theme, which is what keeps the
 * operator's colors and the white text readable.
 */

import { X } from "lucide-react";
import * as core from "@polaris/core";
import { useEffect, useState } from "react";
import { NewYearArt } from "./new-year-art";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** How many pieces of paper the burst throws. */
const CONFETTI = 90;

function useReducedMotion(): boolean {
    const [reduced] = useState(
        () =>
            typeof window !== "undefined" &&
            !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    );
    return reduced;
}

/** Thrown from the middle, placed by index so every render agrees. */
function Confetti({ design }: { design: core.NewYearDesign }) {
    const colors = [design.primary, design.secondary, "#ffffff", "#7dd3fc"];
    return (
        <div aria-hidden="true" className="new-year-confetti">
            {Array.from({ length: CONFETTI }, (_, index) => {
                const angle = (index * 137.5 * Math.PI) / 180;
                const reach = 18 + ((index * 29) % 34);
                return (
                    <span
                        key={index}
                        style={
                            {
                                "--x": `${Math.cos(angle) * reach}vmax`,
                                "--y": `${Math.sin(angle) * reach}vmax`,
                                "--turn": `${(index * 97) % 720}deg`,
                                backgroundColor: colors[index % colors.length],
                                animationDelay: `${(index % 9) * 0.06}s`
                            } as React.CSSProperties
                        }
                    />
                );
            })}
        </div>
    );
}

export function NewYearOverlay({
    moment,
    design,
    compact,
    onDismiss
}: {
    moment: core.NewYearMoment;
    design: core.NewYearDesign;
    /** A card in the corner, over nothing, for the long wait and for somebody
     *  who is in the middle of something. */
    compact: boolean;
    onDismiss: () => void;
}) {
    const t = useTranslations("nav");
    const reduced = useReducedMotion();
    const year = String(moment.year);
    const greeting = moment.phase === "greeting";
    const seconds = moment.phase === "countdown" ? Math.ceil(moment.remainingMs / 1000) : 0;
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const title = greeting ? t("newYear.greeting", { year }) : t("newYear.countdown", { year });
    const line = design.message
        ? design.message.replaceAll("{year}", year)
        : t("newYear.message", { year });

    useEffect(() => {
        const escape = (event: KeyboardEvent) => {
            // A dialog above this takes its own Escape.
            if (event.key !== "Escape" || event.defaultPrevented) return;
            if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
            onDismiss();
        };
        window.addEventListener("keydown", escape);
        return () => window.removeEventListener("keydown", escape);
    }, [onDismiss]);

    const close = (
        <button
            type="button"
            onClick={onDismiss}
            aria-label={t("newYear.dismiss")}
            title={t("newYear.dismiss")}
            style={{
                top: compact ? "0.75rem" : "calc(var(--window-controls-height, 0px) + 0.75rem)"
            }}
            // Below the desktop app's window buttons where it fills the window.
            className="absolute end-3 rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white"
        >
            <X aria-hidden="true" className="size-4" />
        </button>
    );

    if (compact) {
        return (
            <div
                data-new-year={moment.phase}
                data-compact=""
                className="new-year-sky fixed bottom-[calc(1rem+var(--safe-bottom))] end-4 z-40 flex w-64 max-w-[calc(100vw-2rem)] flex-col items-center gap-2 rounded-xl border border-white/15 px-4 pb-4 pt-10 text-center text-white shadow-lg"
            >
                {close}
                <NewYearArt value={year} design={design} label={year} className="h-14 w-full" />
                <p role="status" className="text-sm font-medium">
                    {title}
                </p>
                {greeting ? (
                    <p className="break-words text-xs text-white/75">{line}</p>
                ) : (
                    <p className="text-2xl font-semibold tabular-nums">{clock}</p>
                )}
            </div>
        );
    }

    return (
        <div
            data-new-year={moment.phase}
            onClick={onDismiss}
            className="new-year-sky new-year-enter fixed inset-0 z-40 flex flex-col items-center justify-center gap-6 overflow-hidden px-6 pt-[var(--window-controls-height,0px)] text-center text-white"
        >
            {close}
            {greeting && !reduced ? <Confetti design={design} /> : null}
            <p role="status" className="max-w-2xl text-2xl font-semibold sm:text-4xl">
                {title}
            </p>
            {greeting ? (
                <>
                    <NewYearArt
                        value={year}
                        design={design}
                        label={year}
                        className="h-auto max-h-[45vh] w-full max-w-3xl"
                    />
                    <p className="max-w-xl break-words text-base text-white/80 sm:text-lg">
                        {line}
                    </p>
                </>
            ) : (
                // Keyed by the second, so each chime draws itself in.
                <div key={seconds} className="new-year-tick w-full max-w-md">
                    <NewYearArt
                        value={String(seconds)}
                        design={design}
                        label={String(seconds)}
                        className="h-[38vh] w-full"
                    />
                </div>
            )}
        </div>
    );
}
