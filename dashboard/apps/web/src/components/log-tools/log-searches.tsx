"use client";

/** The searches this person kept, on every log they open. */

import { useState, useTransition } from "react";
import { Bookmark, Trash2 } from "lucide-react";
import type { LogSearch, SavedLogSearch } from "@/lib/log-explore";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

/** Loaded on use: a log is drawn on many screens, and most never open this. */
const actions = () => import("@/app/(app)/log-search-actions");

/** Kept for the page's life, so the menu opens on what it last showed. */
let known: SavedLogSearch[] | null = null;

export function LogSearches({
    current,
    active,
    onApply,
    className
}: {
    current: LogSearch;
    /** Whether the log is narrowed at all: there is nothing to keep otherwise. */
    active: boolean;
    onApply: (search: LogSearch) => void;
    className: string;
}) {
    const t = useTranslations("components");
    const [open, setOpen] = useState(false);
    const [list, setList] = useState<SavedLogSearch[] | null>(known);
    const [name, setName] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    function show(next: SavedLogSearch[]): void {
        known = next;
        setList(next);
    }

    function run(
        ask: (api: Awaited<ReturnType<typeof actions>>) => Promise<{ searches?: SavedLogSearch[]; error?: string }>,
        done?: () => void
    ): void {
        startTransition(async () => {
            const result = await actions().then(ask).catch(() => ({ error: t("logViewer.saved.failed") }) as { searches?: SavedLogSearch[]; error?: string });
            setError(result.error ?? null);
            if (!result.searches) return;
            show(result.searches);
            done?.();
        });
    }

    function change(next: boolean): void {
        setOpen(next);
        if (!next) return;
        setName("");
        setError(null);
        setList(known);
        run((api) => api.listLogSearchesAction());
    }

    return (
        <Popover open={open} onOpenChange={change}>
            <PopoverTrigger asChild>
                <button type="button" className={className}>
                    <Bookmark className="size-3.5" aria-hidden />
                    {t("logViewer.saved.title")}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="flex flex-col gap-3 focus-visible:outline-none">
                {list && list.length > 0 ? (
                    <ul className="flex min-w-0 flex-col">
                        {list.map((saved) => (
                            <li key={saved.id} className="flex min-w-0 items-center gap-1">
                                <button
                                    type="button"
                                    title={saved.name}
                                    className="min-w-0 flex-1 truncate rounded px-2 py-1.5 text-start text-sm hover:bg-muted"
                                    onClick={() => {
                                        onApply(saved.search);
                                        setOpen(false);
                                    }}
                                >
                                    {saved.name}
                                </button>
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={pending}
                                    aria-label={t("logViewer.saved.delete", { name: saved.name })}
                                    onClick={() => run((api) => api.deleteLogSearchAction(saved.id))}
                                >
                                    <Trash2 className="size-3.5" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-xs text-muted-foreground">
                        {list || error ? t("logViewer.saved.none") : t("userProfile.loading")}
                    </p>
                )}
                <form
                    className="flex min-w-0 items-center gap-2 border-t border-border pt-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!active || !name.trim() || pending) return;
                        run((api) => api.saveLogSearchAction({ name, search: current }), () => setName(""));
                    }}
                >
                    <Input
                        value={name}
                        maxLength={60}
                        disabled={!active}
                        onChange={(event) => setName(event.target.value)}
                        aria-label={t("logViewer.saved.name")}
                        placeholder={t(active ? "logViewer.saved.name" : "logViewer.saved.nothing")}
                        className="min-w-0 flex-1"
                    />
                    <Button type="submit" size="sm" disabled={!active || !name.trim() || pending}>
                        {t("logViewer.saved.save")}
                    </Button>
                </form>
                {error && <p role="alert" className="text-xs text-danger">{error}</p>}
            </PopoverContent>
        </Popover>
    );
}
