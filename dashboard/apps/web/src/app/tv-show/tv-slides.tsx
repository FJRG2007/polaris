"use client";

/**
 * A presentation on the TV: the slide and nothing else. The presenter's device
 * moves it, and so does the TV's own remote (or a presentation clicker).
 */

import type { Player } from "./player";
import { useEffect, useRef, useState } from "react";
import type { ShowDeck } from "@/lib/tv/show/deck-types";
import { DeckSlide, useDeckShow, type DeckMove } from "@/components/slides-show/deck-stage";

const DECK_URL = "/api/tv/show/deck";
const NEXT_KEYS = ["ArrowRight", "ArrowDown", "Enter", " ", "PageDown", "MediaFastForward"];
const BACK_KEYS = ["ArrowLeft", "ArrowUp", "PageUp", "MediaRewind"];

export function TvSlides({
    player,
    end,
    onFail
}: {
    player: React.RefObject<Player | null>;
    end: string;
    onFail: (failed: boolean) => void;
}) {
    const [deck, setDeck] = useState<ShowDeck | null>(null);
    const show = useDeckShow(deck);
    const [at, setAt] = useState({ slide: 0, played: 0 });
    // Read by the check-in the moment after a command ran, before any render.
    const place = useRef(at);

    useEffect(() => {
        let live = true;
        void fetch(DECK_URL)
            .then(async (response) => {
                if (!response.ok) throw new Error("unreadable");
                const read = (await response.json()) as ShowDeck;
                if (live) setDeck(read);
            })
            .catch(() => live && onFail(true));
        return () => {
            live = false;
        };
    }, [onFail]);

    const go = (to: DeckMove): void => {
        place.current = show.move(place.current, to);
        setAt(place.current);
    };

    // A first slide whose first animation plays by itself starts with it done.
    useEffect(() => {
        if (!deck) return;
        place.current = show.arriving(0);
        setAt(place.current);
    }, [deck, show.arriving]);

    useEffect(() => {
        player.current = {
            report: () =>
                !deck
                    ? { phase: "loading" }
                    : show.total === 0
                      ? { phase: "playing" }
                      : {
                            phase: "playing",
                            page: place.current.slide + 1,
                            pages: show.total,
                            step: place.current.played
                        },
            run: (command) => {
                if (!deck) return false;
                if (command.command === "goto") go({ command: "goto", page: command.page });
                else if (command.command === "next") go({ command: "next" });
                else if (command.command === "previous") go({ command: "previous" });
                return true;
            }
        };
    });

    useEffect(() => {
        const listen = (event: KeyboardEvent): void => {
            if (NEXT_KEYS.includes(event.key)) go({ command: "next" });
            else if (BACK_KEYS.includes(event.key)) go({ command: "previous" });
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    });

    return <DeckSlide show={show} at={at} moving end={end} />;
}
