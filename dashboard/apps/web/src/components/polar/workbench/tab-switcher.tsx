"use client";

/**
 * The open tabs, latest looked at first: hold the keys and press again to go
 * down the list, let go to stay on the one marked. It takes no focus, so the
 * shortcut that opened it keeps arriving.
 */

import * as ui from "@polaris/ui";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface SwitcherEntry {
    readonly id: string;
    readonly icon: ReactNode;
    readonly title: string;
}

export function TabSwitcher({
    entries,
    at,
    onAt,
    onChoose
}: {
    entries: readonly SwitcherEntry[];
    /** The marked entry; null while the list is closed. */
    at: number | null;
    onAt: (at: number | null) => void;
    onChoose: (id: string) => void;
}) {
    const t = useTranslations("polar");
    const open = at !== null;
    const now = useRef({ entries, at, onAt, onChoose });
    now.current = { entries, at, onAt, onChoose };
    useEffect(() => {
        if (!open) return;
        const finish = (index: number | null) => {
            const entry = index === null ? undefined : now.current.entries[index];
            now.current.onAt(null);
            if (entry) now.current.onChoose(entry.id);
        };
        const down = (event: KeyboardEvent) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (!step && event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            const { at: marked, entries: list } = now.current;
            if (step) now.current.onAt(((marked ?? 0) + step + list.length) % list.length);
            else finish(event.key === "Enter" ? marked : null);
        };
        const up = (event: KeyboardEvent) => {
            if (["Alt", "Control", "Meta"].includes(event.key)) finish(now.current.at);
        };
        const away = () => finish(null);
        window.addEventListener("keydown", down, true);
        window.addEventListener("keyup", up, true);
        window.addEventListener("blur", away);
        return () => {
            window.removeEventListener("keydown", down, true);
            window.removeEventListener("keyup", up, true);
            window.removeEventListener("blur", away);
        };
    }, [open]);
    useEffect(() => {
        if (at === null) return;
        document.querySelector(`[data-switcher-index="${at}"]`)?.scrollIntoView({
            block: "nearest"
        });
    }, [at]);

    if (at === null) return null;
    return (
        <div className="fixed inset-x-0 bottom-0 top-[var(--window-controls-height,0px)] z-50" onPointerDown={() => onAt(null)}>
            <ul
                role="listbox"
                aria-label={t("bench.switcher")}
                className="absolute left-1/2 top-[18%] max-h-[60vh] w-[min(28rem,calc(100vw-1rem))] -translate-x-1/2 overflow-y-auto overscroll-contain rounded-xl border border-border bg-elevated p-1 shadow-lg"
                onPointerDown={(event) => event.stopPropagation()}
            >
                {entries.map((entry, index) => (
                    <li
                        key={entry.id}
                        role="option"
                        aria-selected={index === at}
                        data-switcher-index={index}
                        title={entry.title}
                        onClick={() => {
                            onAt(null);
                            onChoose(entry.id);
                        }}
                        className={ui.cn(
                            "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[0.8125rem] [@media(pointer:coarse)]:h-11",
                            index === at && "bg-foreground/[0.08]"
                        )}
                    >
                        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                            {entry.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate" title={entry.title}>{entry.title}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
