"use client";

/**
 * The product search of the menu and of order taking: one field, the same
 * matching (`model/product-search`) and the same keys on both. "/" anywhere on
 * the screen puts the caret in it, Escape empties it, and a second Escape
 * leaves it.
 */

import { X } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { TOUCH } from "./touch";
import { useEffect, useRef } from "react";
import { matchParts } from "../model/product-search";
import { Button, SearchField, cn } from "@polaris/ui";

/** True while the person is typing somewhere else, or a dialog is over the screen. */
function typingElsewhere(target: EventTarget | null) {
    if (document.querySelector("[role=dialog][data-state=open]")) return true;
    const el = target instanceof HTMLElement ? target : null;
    return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function ProductSearch(props: {
    value: string;
    onChange: (value: string) => void;
    className?: string;
    large?: boolean;
}) {
    const t = useHospitalityT();
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
            if (typingElsewhere(event.target)) return;
            event.preventDefault();
            field.current?.focus();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    return (
        <div className={cn("relative min-w-0", props.className)}>
            <SearchField
                ref={field}
                value={props.value}
                onChange={(e) => props.onChange(e.target.value)}
                onKeyDown={(e) => {
                    // Enter puts the phone's keyboard away, so the order below it is in view again.
                    if (e.key === "Enter") field.current?.blur();
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    if (props.value) props.onChange("");
                    else field.current?.blur();
                }}
                placeholder={t("search.placeholder")}
                aria-label={t("search.label")}
                aria-keyshortcuts="/"
                enterKeyHint="search"
                autoCapitalize="none"
                autoCorrect="off"
                maxLength={80}
                className={cn("h-11 pe-11 text-base", props.large && "h-12")}
            />
            {props.value ? (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute end-0.5 top-1/2 size-10 -translate-y-1/2"
                    aria-label={t("search.clear")}
                    title={t("search.clear")}
                    onClick={() => {
                        props.onChange("");
                        field.current?.focus();
                    }}
                >
                    <X aria-hidden />
                </Button>
            ) : null}
        </div>
    );
}

/** `text` with the parts that match `query` marked. */
export function Highlight({ text, query }: { text: string; query: string }) {
    return (
        <>
            {matchParts(text, query).map((part, i) =>
                part.match ? (
                    <mark key={i} className="rounded-sm bg-amber-200 text-foreground dark:bg-amber-500/40">
                        {part.text}
                    </mark>
                ) : (
                    <span key={i}>{part.text}</span>
                )
            )}
        </>
    );
}

/** Nothing on the menu matches: says what was searched and offers to start over. */
export function NoMatch({ query, onClear }: { query: string; onClear: () => void }) {
    const t = useHospitalityT();
    return (
        <div className="flex min-w-0 flex-col items-center gap-3 px-4 py-10 text-center" role="status">
            <p className="max-w-full break-words text-sm text-muted-foreground">{t("search.none", { query: query.trim() })}</p>
            <Button className={TOUCH} variant="outline" onClick={onClear}>
                <X aria-hidden /> {t("search.clear")}
            </Button>
        </div>
    );
}
