"use client";

/**
 * What the New Year looks like: the countdown and the greeting, full screen or
 * as a card in the corner. It only draws - when, and to whom, is
 * `new-year-moment`'s, and the admin preview hands it its own numbers.
 *
 * It takes no focus, so whoever is typing keeps typing, and sits under every
 * dialog. The corner card also sits under the app's bars and lets presses
 * through everywhere but its own buttons. It draws its own night sky in every theme, which is what keeps the
 * operator's colors and the white text readable.
 */

import Link from "next/link";
import { Sparkles, X } from "lucide-react";
import * as core from "@polaris/core";
import { NewYearArt } from "./new-year-art";
import * as sounds from "@/lib/new-year-sounds";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** How many pieces of paper the burst throws. */
const CONFETTI = 90;
/** Sparks in one firework. */
const SPARKS = 28;
/** How long a firework stays drawn. */
const BURST_MS = 1600;
/** The fireworks that go up by themselves after the greeting arrives. */
const SHOW = 7;
/** How long after midnight the bells still ring for somebody arriving. */
const BELLS_WITHIN_MS = 3 * 60_000;

interface Burst {
    readonly id: number;
    /** Where, as fractions of the sky. */
    readonly x: number;
    readonly y: number;
    readonly color: string;
    /** Climbing toward its point, before the bang. */
    readonly climbing: boolean;
}

/** One firework: a rocket that climbs the moment the sky is pressed, then
 *  sparks thrown out from its point, placed by index. */
export function Firework({ burst }: { burst: Burst }) {
    if (burst.climbing) {
        return (
            <div
                aria-hidden="true"
                className="new-year-rocket"
                style={
                    {
                        left: `${burst.x * 100}%`,
                        top: `${burst.y * 100}%`,
                        "--climb": `${sounds.ROCKET_CLIMB_S}s`,
                        backgroundColor: burst.color,
                        boxShadow: `0 0 8px ${burst.color}`
                    } as React.CSSProperties
                }
            />
        );
    }
    return (
        <div
            aria-hidden="true"
            className="new-year-firework"
            style={{ left: `${burst.x * 100}%`, top: `${burst.y * 100}%` }}
        >
            {Array.from({ length: SPARKS }, (_, index) => {
                const angle = (index / SPARKS) * Math.PI * 2;
                const reach = 9 + (index % 3) * 2.5;
                return (
                    <span
                        key={index}
                        style={
                            {
                                "--x": `${Math.cos(angle) * reach}vmin`,
                                "--y": `${Math.sin(angle) * reach}vmin`,
                                backgroundColor: burst.color,
                                boxShadow: `0 0 6px ${burst.color}`
                            } as React.CSSProperties
                        }
                    />
                );
            })}
        </div>
    );
}

/**
 * The fireworks over the greeting: a short show when it arrives, and one more
 * wherever somebody taps the sky. Each is drawn when its bang is heard.
 */
export function useFireworks(design: core.NewYearDesign, sound: boolean, reduced: boolean) {
    const [bursts, setBursts] = useState<readonly Burst[]>([]);
    const next = useRef(0);
    const timers = useRef<number[]>([]);
    useEffect(
        () => () => {
            for (const timer of timers.current) window.clearTimeout(timer);
        },
        []
    );
    const launch = useCallback(
        (x: number, y: number) => {
            if (sound) sounds.playNewYearRocket(x);
            if (reduced) return;
            const colors = [design.primary, design.secondary, "#ffffff", "#7dd3fc"];
            const id = (next.current += 1);
            const burst = { id, x, y, color: colors[id % colors.length]!, climbing: true };
            const later = (ms: number, run: () => void) =>
                timers.current.push(window.setTimeout(run, ms));
            // The rocket shows at once, so a tap answers on the same frame;
            // the sparks open with the bang.
            setBursts((was) => [...was, burst]);
            later(sounds.ROCKET_CLIMB_S * 1000, () =>
                setBursts((was) => was.map((b) => (b.id === id ? { ...b, climbing: false } : b)))
            );
            later(sounds.ROCKET_CLIMB_S * 1000 + BURST_MS, () =>
                setBursts((was) => was.filter((b) => b.id !== id))
            );
        },
        [design.primary, design.secondary, sound, reduced]
    );
    return { bursts, launch, timers };
}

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
    sound,
    ringBells,
    onDismiss
}: {
    moment: core.NewYearMoment;
    design: core.NewYearDesign;
    /** A card in the corner, over nothing, for the long wait and for somebody
     *  who is in the middle of something. */
    compact: boolean;
    /** Whether it may be heard: the reader's New Year sounds are on. */
    sound: boolean;
    /** Ring the twelve bells with the greeting whatever the time: a preview.
     *  Otherwise they ring only for somebody here at midnight. */
    ringBells?: boolean;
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
    const big = !compact;
    const { bursts, launch, timers } = useFireworks(design, sound, reduced);

    // The last ten seconds tick, the way a clock on a tower does.
    useEffect(() => {
        if (sound && big && !greeting && seconds > 0 && seconds <= 10)
            sounds.playNewYearTick(seconds);
    }, [sound, big, greeting, seconds]);

    // Midnight: the twelve bells for whoever is here for it, then the show.
    useEffect(() => {
        if (!greeting || !big) return;
        const sinceMidnight = Date.now() - new Date(moment.year, 0, 1).getTime();
        const bells = ringBells ?? (sinceMidnight >= 0 && sinceMidnight < BELLS_WITHIN_MS);
        const stop = sound ? sounds.playNewYearChimes(bells) : () => undefined;
        const lead = bells ? (sounds.BELLS * sounds.BELL_GAP_S + 0.3) * 1000 : 300;
        const show = timers.current;
        for (let shot = 0; shot < SHOW; shot += 1) {
            show.push(
                window.setTimeout(
                    () => launch(0.15 + ((shot * 0.37) % 0.7), 0.18 + ((shot * 0.23) % 0.3)),
                    lead + shot * 650
                )
            );
        }
        return stop;
        // Once per greeting shown; `launch` changing does not restart the show.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [greeting, big, moment.year]);

    const recapYear = moment.year - 1;
    const recap = greeting && recapYear >= core.FIRST_RECAP_YEAR ? (
        <Link
            href={`/year?year=${recapYear}`}
            onClick={(event) => {
                event.stopPropagation();
                onDismiss();
            }}
            className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm font-medium text-white backdrop-blur transition-colors hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
            <Sparkles aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">
                {t("newYear.recap", { year: String(recapYear) })}
            </span>
        </Link>
    ) : null;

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
            className="pointer-events-auto absolute end-3 rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white"
        >
            <X aria-hidden="true" className="size-4" />
        </button>
    );

    if (compact) {
        return (
            <div
                data-new-year={moment.phase}
                data-compact=""
                className="new-year-sky pointer-events-none fixed bottom-[calc(1rem+var(--safe-bottom))] end-4 z-30 flex w-64 max-w-[calc(100vw-2rem)] flex-col items-center gap-2 rounded-xl border border-white/15 px-4 pb-4 pt-10 text-center text-white shadow-lg"
            >
                {close}
                <NewYearArt value={year} design={design} label={year} className="h-14 w-full" />
                <p role="status" className="text-sm font-medium">
                    {title}
                </p>
                {greeting ? (
                    <>
                        <p className="break-words text-xs text-white/75">{line}</p>
                        {recap}
                    </>
                ) : (
                    <p className="text-2xl font-semibold tabular-nums">{clock}</p>
                )}
            </div>
        );
    }

    return (
        <div
            data-new-year={moment.phase}
            onPointerDown={(event) => {
                // The greeting's sky launches a firework where it is pressed,
                // on the press itself rather than the release.
                if (!greeting || event.button !== 0) return;
                const box = event.currentTarget.getBoundingClientRect();
                launch(
                    (event.clientX - box.left) / Math.max(1, box.width),
                    (event.clientY - box.top) / Math.max(1, box.height)
                );
            }}
            onClick={() => {
                // The countdown's sky closes, as it always has.
                if (!greeting) onDismiss();
            }}
            className="new-year-sky new-year-enter fixed inset-0 z-40 flex flex-col items-center justify-center gap-6 overflow-hidden px-6 pt-[var(--window-controls-height,0px)] text-center text-white"
        >
            {close}
            {greeting && !reduced ? <Confetti design={design} /> : null}
            {bursts.map((burst) => (
                <Firework key={burst.id} burst={burst} />
            ))}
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
                    {recap}
                    <p className="text-xs text-white/50">{t("newYear.tapHint")}</p>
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
