"use client";

/**
 * Points at what to press next inside what it wraps: everything else is dimmed
 * and the target is ringed and focused, so a finger, a keyboard and a remote all
 * find it. It never catches a press itself.
 */

import { useLayoutEffect, useRef, useState } from "react";

interface Box {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

/** Entry animations have ended by then, so what was measured has stopped. */
const SETTLED_MS = 500;

const same = (a: Box, b: Box) =>
    a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

export function Spotlight({
    targets,
    children
}: {
    /** Selectors, in order; empty points at nothing. */
    targets: readonly string[];
    children: React.ReactNode;
}) {
    const wrap = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const focused = useRef<Element | null>(null);
    const [box, setBox] = useState<Box | null>(null);

    useLayoutEffect(() => {
        const root = content.current!;
        const measure = () => {
            const found = targets
                .map((selector) => root.querySelector<HTMLElement>(selector))
                .filter((item) => item !== null);
            const next =
                found.find((item) => item.getAttribute("aria-pressed") !== "true") ?? found.at(-1);
            if (!next) {
                focused.current = null;
                return setBox(null);
            }
            if (focused.current !== next) {
                focused.current = next;
                next.focus();
            }
            const outer = wrap.current!.getBoundingClientRect();
            const inner = next.getBoundingClientRect();
            const spot = {
                left: inner.left - outer.left,
                top: inner.top - outer.top,
                width: inner.width,
                height: inner.height
            };
            setBox((current) => (current && same(current, spot) ? current : spot));
        };
        measure();
        const changes = new MutationObserver(measure);
        changes.observe(root, { subtree: true, childList: true, attributes: true });
        const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
        sizes?.observe(root);
        const settled = setTimeout(measure, SETTLED_MS);
        window.addEventListener("resize", measure);
        return () => {
            changes.disconnect();
            sizes?.disconnect();
            clearTimeout(settled);
            window.removeEventListener("resize", measure);
        };
    }, [targets]);

    return (
        <div ref={wrap} className="relative flex w-full min-w-0 shrink-0 grow flex-col overflow-hidden">
            <div ref={content} className="flex w-full min-w-0 grow flex-col items-center gap-3 p-1">
                {children}
            </div>
            {box && (
                <div
                    aria-hidden
                    data-spotlight
                    className="pointer-events-none absolute rounded-lg"
                    style={{ ...box, boxShadow: "0 0 0 100vmax hsl(var(--background) / 0.6)" }}
                >
                    <div className="absolute -inset-1 rounded-lg border-4 border-primary motion-safe:animate-pulse" />
                </div>
            )}
        </div>
    );
}
