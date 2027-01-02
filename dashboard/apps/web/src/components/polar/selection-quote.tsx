"use client";

/**
 * A "Quote" button beside words selected in the conversation. It is drawn as a
 * child of the thread's content, which is what a selection has to be inside.
 */

import { Quote } from "lucide-react";
import { Button, windowControlsHeight } from "@polaris/ui";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface Held {
    readonly text: string;
    readonly top: number;
    readonly left: number;
}

export function SelectionQuote({ onQuote }: { onQuote: (text: string) => void }) {
    const t = useTranslations("polar");
    const anchor = useRef<HTMLSpanElement | null>(null);
    const [held, setHeld] = useState<Held | null>(null);

    useEffect(() => {
        const read = () => {
            const selection = window.getSelection();
            const root = anchor.current?.parentElement;
            const text = selection?.toString() ?? "";
            if (!selection || !root || selection.rangeCount === 0 || !text.trim())
                return setHeld(null);
            const range = selection.getRangeAt(0);
            if (!root.contains(range.commonAncestorContainer)) return setHeld(null);
            const rect = range.getBoundingClientRect();
            setHeld({
                text,
                top: Math.max(
                    windowControlsHeight() + 8,
                    Math.min(rect.bottom + 8, window.innerHeight - 56)
                ),
                left: Math.max(8, Math.min(rect.left, window.innerWidth - 120))
            });
        };
        // A scroll moves the words, so the button follows them.
        document.addEventListener("selectionchange", read);
        window.addEventListener("scroll", read, true);
        return () => {
            document.removeEventListener("selectionchange", read);
            window.removeEventListener("scroll", read, true);
        };
    }, []);

    return (
        <>
            <span ref={anchor} hidden />
            {held
                ? createPortal(
                      <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          style={{ top: held.top, left: held.left }}
                          // The press must not clear the selection it quotes.
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => {
                              window.getSelection()?.removeAllRanges();
                              setHeld(null);
                              onQuote(held.text);
                          }}
                          className="fixed z-50 bg-elevated shadow-popover [@media(pointer:coarse)]:h-11"
                      >
                          <Quote />
                          {t("find.quote")}
                      </Button>,
                      document.body
                  )
                : null}
        </>
    );
}
