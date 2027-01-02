"use client";

/**
 * The choices of a `<select>` in the session's browser, drawn over the picture
 * of the page where the list would have opened.
 *
 * The page wrote every word of it: it is shown as text and nothing else.
 */

import * as ui from "@polaris/ui";
import * as icons from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TOUCH_TARGET } from "@/components/use-phone";
import * as choices from "@/lib/polar/browser-choices";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as protocol from "@/lib/agents/session-browser-protocol";

export function BrowserSelect({
    select,
    disabled,
    onChoose
}: {
    select: NonNullable<protocol.BrowserState["select"]>;
    disabled: boolean;
    /** The option's index on the page, or -1 to close the list unchanged. */
    onChoose: (index: number) => void;
}) {
    const t = useTranslations("polar");
    const { options } = select;
    const [active, setActive] = useState(() =>
        Math.max(0, options.findIndex((one) => one.index === select.selected))
    );
    const list = useRef<HTMLUListElement>(null);
    const typed = useRef({ text: "", at: 0 });
    useEffect(() => {
        list.current?.focus({ preventScroll: true });
    }, []);
    useEffect(() => {
        list.current?.querySelector(`[data-at="${active}"]`)?.scrollIntoView({ block: "nearest" });
    }, [active]);

    const take = (at: number) => {
        const one = options[at];
        if (one && !one.disabled && !disabled) onChoose(one.index);
    };

    return (
        <div
            className="absolute z-10 flex w-max min-w-40 max-w-full flex-col overflow-hidden rounded-md border border-border bg-elevated text-sm text-foreground shadow-popover"
            style={choices.listPlace(select.box, protocol.BROWSER_VIEWPORT)}
        >
            <div className="flex min-w-0 items-center justify-between gap-2 border-b ps-3 pe-1">
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {t("code.browser.choices")}
                </span>
                <ui.Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className={`shrink-0 ${TOUCH_TARGET}`}
                    aria-label={t("code.browser.choicesClose")}
                    onClick={() => onChoose(-1)}
                >
                    <icons.X className="size-4 shrink-0" />
                </ui.Button>
            </div>
            <ul
                ref={list}
                role="listbox"
                tabIndex={0}
                aria-label={t("code.browser.choices")}
                aria-activedescendant={options[active] ? `browser-choice-${active}` : undefined}
                className="min-h-0 overflow-y-auto overscroll-contain py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Tab") return onChoose(-1);
                    if (event.ctrlKey || event.metaKey || event.altKey) return;
                    event.preventDefault();
                    if (event.key === "Escape") return onChoose(-1);
                    if (event.key === "Enter") return take(active);
                    if (event.key.length === 1) {
                        const now = Date.now();
                        const run = now - typed.current.at < 700 ? typed.current.text : "";
                        // A space that starts no search picks, as a select does.
                        if (event.key === " " && !run) return take(active);
                        const text = run + event.key;
                        typed.current = { text, at: now };
                        return setActive((at) => choices.typedAt(options, text, at));
                    }
                    setActive((at) => choices.movedAt(options, event.key, at));
                }}
            >
                {options.map((one, at) => (
                    <li key={one.index} role="presentation">
                        {one.group && one.group !== options[at - 1]?.group ? (
                            <span className="block truncate px-3 pt-2 text-xs font-medium text-muted-foreground">
                                {one.group}
                            </span>
                        ) : null}
                        <div
                            id={`browser-choice-${at}`}
                            data-at={at}
                            role="option"
                            aria-selected={one.index === select.selected}
                            aria-disabled={one.disabled || disabled}
                            className={`flex min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:min-h-11 ${at === active ? "bg-muted" : "hover:bg-muted"}`}
                            onClick={() => take(at)}
                        >
                            <icons.Check
                                className={`size-4 shrink-0 ${one.index === select.selected ? "" : "invisible"}`}
                            />
                            <span className="min-w-0 break-words">{one.label}</span>
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );
}
