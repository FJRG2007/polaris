"use client";

/**
 * The presenter view of a presentation that is on a Polaris TV: on the phone or
 * computer, the notes, the next slide, the counter and the time; on the TV, the
 * slide alone.
 *
 * The TV decides where the show is - its own remote moves it too. A press here
 * is drawn at once and sent; what the TV reports is taken over once it has
 * applied everything it was sent. Leaving this view keeps the presentation on
 * the TV, and any of the sender's devices can open it again.
 */

import { Button } from "@polaris/ui";
import { Square } from "lucide-react";
import { createPortal } from "react-dom";
import type { CastSession } from "./cast-panel";
import { isOver } from "@/lib/cast/cast-session";
import { useEffect, useRef, useState } from "react";
import type { ShowDeck } from "@/lib/tv/show/deck-types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ShowStep } from "@/app/(app)/office/p/[id]/present";
import { PresenterLayout } from "@/components/slides-show/presenter-layout";
import { DeckSlide, useDeckShow, type DeckMove } from "@/components/slides-show/deck-stage";

const POLL_MS = 1_000;

import type { TvPresenterProps } from "./tv-presenter";
/** The screen of a phone stays on for as long as somebody is presenting from it. */
function useAwake(): void {
    useEffect(() => {
        let lock: { release: () => Promise<void> } | null = null;
        let live = true;
        const hold = (): void => {
            if (document.visibilityState !== "visible") return;
            void navigator.wakeLock
                ?.request("screen")
                .then((held) => {
                    if (live) lock = held;
                    else void held.release();
                })
                // Refused (battery saver): the screen behaves as it always does.
                .catch(() => undefined);
        };
        hold();
        // The browser drops the lock whenever the tab is left.
        document.addEventListener("visibilitychange", hold);
        return () => {
            live = false;
            document.removeEventListener("visibilitychange", hold);
            void lock?.release().catch(() => undefined);
        };
    }, []);
}

export function TvPresenterView({ session: initial, onClose }: TvPresenterProps) {
    const t = useTranslations("cast");
    const slides = useTranslations("office");
    const [session, setSession] = useState<CastSession>(initial);
    const [deck, setDeck] = useState<ShowDeck | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    const show = useDeckShow(deck);
    const [at, setAt] = useState({ slide: Math.max(0, (initial.page ?? 1) - 1), played: initial.step ?? 0 });
    const place = useRef(at);
    // Raised on every press, so an answer asked before it is not taken over.
    const presses = useRef(0);
    const sending = useRef(0);
    const queue = useRef(Promise.resolve());
    const id = initial.id;
    useAwake();

    const take = (next: { slide: number; played: number }): void => {
        place.current = next;
        setAt(next);
    };

    useEffect(() => {
        let live = true;
        void fetch(`/api/cast/sessions/${id}/deck`)
            .then(async (response) => {
                const answer = (await response.json()) as ShowDeck & { error?: string };
                if (!live) return;
                if (response.ok) setDeck(answer);
                else setError(answer.error ?? t("tv.presenter.unreadable"));
            })
            .catch(() => live && setError(t("tv.presenter.unreadable")));
        return () => {
            live = false;
        };
    }, [id, t]);

    useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async (): Promise<void> => {
            const asked = presses.current;
            try {
                const response = await fetch("/api/cast/sessions");
                if (response.ok) {
                    const { sessions } = (await response.json()) as { sessions: CastSession[] };
                    if (!live) return;
                    const found = sessions.find((one) => one.id === id);
                    if (!found) return setGone(true);
                    setSession(found);
                    if (
                        found.page &&
                        found.pending === 0 &&
                        sending.current === 0 &&
                        asked === presses.current
                    ) {
                        take({ slide: found.page - 1, played: found.step ?? 0 });
                    }
                }
            } catch {
                // A dropped request: the next one says the same again.
            }
            if (live) timer = setTimeout(() => void poll(), POLL_MS);
        };
        void poll();
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [id]);

    const over = gone || isOver(session.state);
    const ready = !over && deck !== null && session.allowed.includes("next");

    const control = (body: DeckMove | { command: "stop" }): Promise<void> => {
        presses.current += 1;
        sending.current += 1;
        // One after another: two presses must reach the TV in the order made.
        queue.current = queue.current.then(async () => {
            try {
                const response = await fetch(`/api/cast/sessions/${id}`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body)
                });
                const answer = (await response.json()) as { error?: string };
                setError(response.ok ? null : (answer.error ?? t("tv.errors.failed")));
            } catch {
                setError(t("tv.errors.failed"));
            } finally {
                sending.current -= 1;
            }
        });
        return queue.current;
    };

    const step = (to: ShowStep): void => {
        if (!ready) return;
        const command: DeckMove =
            to === "first"
                ? { command: "goto", page: 1 }
                : to === "last"
                  ? { command: "goto", page: Math.max(1, show.total) }
                  : { command: to };
        take(show.move(place.current, command));
        void control(command);
    };

    const stop = (): void => {
        if (over) return onClose();
        void control({ command: "stop" }).then(onClose);
    };

    const end = slides("slides.endOfShow");
    const following = show.stepsLeft(at) ? { slide: at.slide, played: at.played + 1 } : show.arriving(at.slide + 1);
    const status = over
        ? session.reason
            ? t(`tv.reason.${session.reason}`, { device: session.deviceName })
            : t("tv.presenter.ended")
        : ready
          ? null
          : t("tv.presenter.waiting", { device: session.deviceName });

    return createPortal(
        <PresenterLayout
            key={id}
            at={at.slide}
            total={show.total}
            atStart={at.slide === 0 && at.played <= show.arriving(0).played}
            notes={deck?.notes?.[at.slide] ?? ""}
            elapsedMs={initial.elapsedMs ?? 0}
            closeLabel={t("tv.presenter.leave")}
            onStep={step}
            onClose={onClose}
            actions={
                <>
                    {(error ?? status) ? (
                        <span role="status" className="min-w-0 break-words text-xs text-muted-foreground">
                            {error ?? status}
                        </span>
                    ) : null}
                    {over ? null : (
                        <Button variant="secondary" size="sm" onClick={stop}>
                            <Square className="size-4 shrink-0" aria-hidden />
                            <span className="max-sm:sr-only">{t("tv.presenter.stop")}</span>
                        </Button>
                    )}
                </>
            }
            current={
                <button
                    type="button"
                    onClick={() => step("next")}
                    aria-label={slides("slides.next")}
                    className="block size-full"
                >
                    <DeckSlide show={show} at={at} end={end} />
                </button>
            }
            upcoming={<DeckSlide show={show} at={following} end={end} />}
        />,
        document.body
    );
}
