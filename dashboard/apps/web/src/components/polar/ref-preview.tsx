"use client";

/**
 * A card with the title and state of the issue or pull request whose link is
 * hovered or focused, over whatever answer holds it. Touch needs none: the link
 * opens.
 */

import { createPortal } from "react-dom";
import { readPoll } from "@/lib/poll-fetch";
import { useRef, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface Ref {
    readonly title: string;
    readonly state: "open" | "closed" | "merged";
    readonly pull: boolean;
}

interface Shown extends Ref {
    readonly number: number;
    readonly top: number;
    readonly left: number;
}

/** Card width, kept inside the window. */
const WIDTH = 288;

export function RefPreview({ repo, children }: { repo?: string | null; children: ReactNode }) {
    const t = useTranslations("polar");
    const [shown, setShown] = useState<Shown | null>(null);
    const over = useRef<Element | null>(null);
    const seen = useRef(new Map<number, Ref | null>());

    const leave = () => {
        over.current = null;
        setShown(null);
    };

    const enter = async (target: EventTarget) => {
        const link = target instanceof Element ? target.closest("a[href]") : null;
        const prefix = `https://github.com/${repo}/issues/`;
        const href = link?.getAttribute("href") ?? "";
        const number = repo && href.startsWith(prefix) ? Number(href.slice(prefix.length)) : 0;
        if (!link || !Number.isInteger(number) || number < 1 || over.current === link) return;
        over.current = link;
        let found = seen.current.get(number);
        if (found === undefined) {
            found = await readPoll<Ref | null>("/api/polar/code/ref", {
                repo: repo!,
                number: String(number)
            }).catch(() => null);
            seen.current.set(number, found);
        }
        if (!found || over.current !== link) return;
        const box = link.getBoundingClientRect();
        setShown({
            ...found,
            number,
            top: box.bottom + 6,
            left: Math.max(8, Math.min(box.left, window.innerWidth - WIDTH - 8))
        });
    };

    return (
        <div
            className="min-w-0"
            onPointerOver={(event) => {
                if (event.pointerType !== "touch") void enter(event.target);
            }}
            onPointerOut={(event) => {
                const to = event.relatedTarget;
                if (!(to instanceof Node && over.current?.contains(to))) leave();
            }}
            onFocus={(event) => void enter(event.target)}
            onBlur={leave}
        >
            {children}
            {shown
                ? createPortal(
                      <div
                          role="tooltip"
                          style={{ top: shown.top, left: shown.left, width: WIDTH }}
                          className="pointer-events-none fixed z-50 rounded-md border border-border bg-popover p-3 text-sm text-popover-foreground shadow-md"
                      >
                          <p className="break-words font-medium">{shown.title}</p>
                          <p className="text-xs text-muted-foreground">
                              {t(shown.pull ? "code.ref.pull" : "code.ref.issue", {
                                  number: shown.number
                              })}
                              {" - "}
                              {t(`code.ref.state.${shown.state}`)}
                          </p>
                      </div>,
                      document.body
                  )
                : null}
        </div>
    );
}
