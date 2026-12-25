"use client";

/**
 * Jump to any note by name (Ctrl/Cmd+P on the notes screen).
 *
 * Ranked as the tree's own search ranks: the title counts for more than the
 * opening line, and a typo is still forgiven when nothing matches as typed.
 * With nothing typed it lists the notes touched most recently. When nothing
 * matches, Enter makes a note with what was typed as its title.
 */

import { FileText, Plus, Search } from "lucide-react";
import type { NoteSummary } from "@/lib/notes/note-service";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cn, Dialog, DialogContent, DialogTitle } from "@polaris/ui";
import { searchItems, type SearchField } from "@polaris/core/search-text";

export interface SwitcherNote extends NoteSummary {
    /** The shelf it is on, drawn under its title. */
    readonly where: string;
}

const FIELDS: readonly SearchField<SwitcherNote>[] = [
    { text: (note) => note.title, weight: 3 },
    { text: (note) => note.excerpt, weight: 1 }
];

/** As many as a glance takes in; typing narrows it. */
const SHOWN = 30;

export function QuickSwitcher({
    open,
    onOpenChange,
    notes,
    onOpen,
    onCreate
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    notes: readonly SwitcherNote[];
    onOpen: (noteId: string) => void;
    /** Make a note titled with what was typed; absent where none can be made. */
    onCreate?: (title: string) => void;
}) {
    const t = useTranslations("notes");
    const [query, setQuery] = useState("");
    const [at, setAt] = useState(0);
    const list = useRef<HTMLUListElement>(null);

    useEffect(() => {
        if (!open) return;
        setQuery("");
        setAt(0);
    }, [open]);

    const term = query.trim();
    const hits = useMemo(() => {
        if (!term) return [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, SHOWN);
        return searchItems(notes, term, FIELDS).slice(0, SHOWN);
    }, [notes, term]);
    const offersNew = Boolean(onCreate && term);
    const count = hits.length + (offersNew ? 1 : 0);

    useEffect(() => setAt(0), [term]);
    useEffect(() => {
        list.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
    }, [at]);

    const choose = (index: number) => {
        const hit = hits[index];
        onOpenChange(false);
        if (hit) onOpen(hit.id);
        else if (offersNew) onCreate?.(term);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent showClose={false} className="max-w-lg gap-0 overflow-hidden p-0">
                <DialogTitle className="sr-only">{t("switcher.title")}</DialogTitle>
                <div className="flex items-center gap-2 border-b border-border px-3">
                    <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <input
                        autoFocus
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowDown") {
                                event.preventDefault();
                                setAt((index) => (count === 0 ? 0 : (index + 1) % count));
                            } else if (event.key === "ArrowUp") {
                                event.preventDefault();
                                setAt((index) => (count === 0 ? 0 : (index - 1 + count) % count));
                            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                if (count > 0) choose(at);
                            }
                        }}
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="note-switcher-list"
                        aria-activedescendant={count > 0 ? `note-switcher-${at}` : undefined}
                        aria-label={t("switcher.search")}
                        placeholder={t("switcher.search")}
                        className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    />
                </div>
                <ul id="note-switcher-list" ref={list} role="listbox" className="max-h-80 overflow-y-auto overscroll-contain p-1">
                    {hits.map((note, index) => (
                        <li
                            key={note.id}
                            id={`note-switcher-${index}`}
                            data-index={index}
                            role="option"
                            aria-selected={index === at}
                            onMouseMove={() => setAt(index)}
                            onClick={() => choose(index)}
                            className={cn(
                                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5",
                                index === at && "bg-muted"
                            )}
                        >
                            <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-sm">
                                {note.icon ?? <FileText className="size-4 text-muted-foreground" />}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm" title={note.title}>
                                    {note.title}
                                </span>
                                <span className="block truncate text-xs text-muted-foreground">
                                    {note.where}
                                    {note.excerpt ? ` - ${note.excerpt}` : ""}
                                </span>
                            </span>
                        </li>
                    ))}
                    {offersNew && (
                        <li
                            id={`note-switcher-${hits.length}`}
                            data-index={hits.length}
                            role="option"
                            aria-selected={at === hits.length}
                            onMouseMove={() => setAt(hits.length)}
                            onClick={() => choose(hits.length)}
                            className={cn(
                                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                                at === hits.length && "bg-muted"
                            )}
                        >
                            <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="min-w-0 truncate">{t("switcher.create", { title: term })}</span>
                        </li>
                    )}
                    {count === 0 && (
                        <li className="px-2 py-6 text-center text-sm text-muted-foreground">{t("switcher.empty")}</li>
                    )}
                </ul>
            </DialogContent>
        </Dialog>
    );
}
