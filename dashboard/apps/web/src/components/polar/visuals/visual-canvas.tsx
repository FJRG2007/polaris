"use client";

/**
 * A picture or a small interactive piece the model drew itself, in its frame
 * (`lib/polar/visual-frame.ts`). It grows as it is written and its scripts run
 * once it is whole. One that broke before drawing anything reads as its words.
 */

import { SERIES_COLORS } from "@polaris/ui";
import { useLocale } from "@/components/i18n/i18n-provider";
import type { CanvasView } from "@/lib/polar/visual-extras";
import { useCallback, useEffect, useRef, useState } from "react";
import { withOutsideLinks } from "@/components/rich-text/code-run";
import { MessageResponse } from "@/components/polar/elements/message";
import { frameDocument, readFrameMessage, type FrameTheme } from "@/lib/polar/visual-frame";

/** Tallest a drawing gets: past it, its own page scrolls. */
const HEIGHT_MOST = 2_400;
/** How often a drawing still being written is redrawn. */
const REDRAW_MS = 150;

/** Polaris's own classes a drawing's variables take their color from. */
const COLORS = {
    "--text": "text-foreground",
    "--muted": "text-muted-foreground",
    "--border": "text-border",
    "--surface": "text-muted",
    "--background": "text-card",
    "--accent": "text-primary",
    "--good": "text-success-ink",
    "--warning": "text-warning-ink",
    "--bad": "text-danger-ink"
} as const;

/** The theme in force, read from the page as the browser resolved it. */
export function readTheme(): FrameTheme {
    const probe = document.createElement("span");
    probe.hidden = true;
    document.body.append(probe);
    const vars: Record<string, string> = {};
    for (const [key, className] of Object.entries(COLORS)) {
        probe.className = className;
        vars[key] = getComputedStyle(probe).color;
    }
    probe.className = "";
    SERIES_COLORS.forEach((color, index) => {
        probe.style.color = color;
        vars[`--series-${index + 1}`] = getComputedStyle(probe).color;
    });
    probe.remove();
    vars["--font"] = getComputedStyle(document.body).fontFamily;
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    return { scheme: /dark/.test(scheme) ? "dark" : "light", vars };
}

export function VisualCanvas({
    view,
    label,
    writing = false,
    onAsk
}: {
    view: CanvasView;
    label: string;
    /** The model is still writing it. */
    writing?: boolean;
    onAsk?: (text: string) => void;
}) {
    const locale = useLocale();
    const frame = useRef<HTMLIFrameElement>(null);
    const [page, setPage] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [height, setHeight] = useState(0);
    const [failed, setFailed] = useState(false);
    const ask = useRef(onAsk);
    ask.current = onAsk;
    const post = useCallback((message: unknown) => {
        // "*" is the only target a sandboxed frame's origin can be named by.
        frame.current?.contentWindow?.postMessage(message, "*");
    }, []);

    useEffect(() => setPage(withOutsideLinks(frameDocument(readTheme(), locale))), [locale]);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (
                !frame.current ||
                event.source !== frame.current.contentWindow ||
                event.origin !== "null"
            )
                return;
            const message = readFrameMessage(event.data);
            if (!message) return;
            if (message.polar === "ready") setReady(true);
            else if (message.polar === "size") setHeight(Math.min(HEIGHT_MOST, message.height));
            else if (message.polar === "failed") setFailed(true);
            // Only as the answer to a press: a drawing never speaks for the
            // person on its own.
            else if (navigator.userActivation?.isActive) ask.current?.(message.text);
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);

    useEffect(() => {
        if (!ready) return;
        const observer = new MutationObserver(() => post({ polar: "theme", ...readTheme() }));
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"]
        });
        return () => observer.disconnect();
    }, [ready, post]);

    // The newest text is drawn at most every REDRAW_MS while it grows, and at
    // once when it is whole.
    const latest = useRef(view.html);
    latest.current = view.html;
    useEffect(() => {
        if (!ready) return;
        if (!writing) return post({ polar: "draw", html: latest.current, done: true });
        const draw = () => post({ polar: "draw", html: latest.current, done: false });
        draw();
        const timer = window.setInterval(draw, REDRAW_MS);
        return () => window.clearInterval(timer);
    }, [ready, writing, post]);

    if (failed && height < 8) return <MessageResponse>{view.alt}</MessageResponse>;
    return page === null ? (
        <div className="h-24" />
    ) : (
        <iframe
            ref={frame}
            title={view.alt.length > 3 ? view.alt : label}
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            srcDoc={page}
            style={{ height: Math.max(height, writing ? 96 : 24) }}
            className="block w-full border-0 bg-transparent"
        />
    );
}
