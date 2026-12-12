"use client";

/**
 * Picking one person or organization by typing, wherever something goes to
 * "somebody": a transfer, a share, a grant.
 *
 * People and organizations come back from one search, together, as the name is
 * typed - there is no "pick a kind first" step, because the person typing
 * already knows whether "acme" is a company or a colleague and should not have
 * to say so. Options the action always allows (the caller's own account) sit at
 * the top and are one click.
 *
 * Who may be offered is the caller's `search` (a server action that knows the
 * permission); this only draws the answer. An entry the action refuses comes
 * back with `unavailable` and is shown disabled with that reason, never offered
 * and then refused.
 *
 * The list is a portaled popover anchored to the field, so a dialog's scroll
 * container never clips it, and it flips and shifts to stay on screen.
 * Arrow keys move, Enter picks, Escape closes.
 */

import { Avatar } from "@/components/avatar";
import { Building2, Loader2, Search, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cn, Popover, PopoverAnchor, PopoverContent } from "@polaris/ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { DIRECTORY_SEARCH_MIN, type DirectoryEntry } from "@polaris/core";

/** A pick: an entry the search found, or one of the fixed options. */
export interface DirectoryChoice {
    readonly kind: DirectoryEntry["kind"] | "self";
    readonly id: string;
    readonly name: string;
    readonly handle?: string | null;
    readonly image?: string | null;
}

/** Stands for "the search threw", worded at render time. */
const FAILED = "\u0000failed";

/** How long the field sits still before it asks. */
const SEARCH_AFTER = 220;

export interface DirectoryPickerProps {
    readonly value: DirectoryChoice | null;
    readonly onChange: (choice: DirectoryChoice | null) => void;
    /** Who may be offered for what was typed, already normalized. */
    readonly search: (query: string) => Promise<{ results?: readonly DirectoryEntry[]; error?: string }>;
    /** Options shown before anything is typed, picked in one click. */
    readonly fixed?: readonly DirectoryChoice[];
    readonly placeholder?: string;
    readonly id?: string;
    readonly disabled?: boolean;
    readonly "aria-label"?: string;
}

function ChoiceFace({ choice, size }: { choice: DirectoryChoice; size: number }) {
    return choice.kind === "org" ? (
        choice.image ? (
            <Avatar person={{ id: null, name: choice.name, image: choice.image }} size={size} square />
        ) : (
            <span
                className="flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                style={{ width: size, height: size }}
            >
                <Building2 className="size-3.5" />
            </span>
        )
    ) : (
        <Avatar person={{ id: choice.id, name: choice.name, image: choice.image ?? null }} size={size} />
    );
}

export function DirectoryPicker({
    value,
    onChange,
    search,
    fixed = [],
    placeholder,
    id,
    disabled = false,
    "aria-label": ariaLabel
}: DirectoryPickerProps) {
    const t = useTranslations("components");
    const listId = useId();
    const field = useRef<HTMLInputElement | null>(null);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [results, setResults] = useState<readonly DirectoryEntry[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [searching, setSearching] = useState(false);
    const [active, setActive] = useState(0);
    // Answers can come back out of order; only the newest may win.
    const asked = useRef(0);

    // Trailing spaces do not change the question, so they do not ask again.
    const asking = query.trim();
    const typed = asking.length >= DIRECTORY_SEARCH_MIN;

    useEffect(() => {
        const mine = ++asked.current;
        setError(null);
        if (!typed) {
            setResults([]);
            setSearching(false);
            return;
        }
        setSearching(true);
        const timer = setTimeout(async () => {
            const answer = await search(asking).catch(() => ({ error: FAILED }));
            if (mine !== asked.current) return;
            setResults("results" in answer ? (answer.results ?? []) : []);
            setError(answer.error ?? null);
            setActive(0);
            setSearching(false);
        }, SEARCH_AFTER);
        return () => clearTimeout(timer);
    }, [asking, typed, search]);

    // The fixed options stay offered while typing when their name matches, so
    // "my account" is never more than one click away.
    const needle = query.trim().toLowerCase();
    const options: readonly (DirectoryChoice & { unavailable?: string })[] = typed
        ? [...fixed.filter((choice) => choice.name.toLowerCase().includes(needle)), ...results]
        : fixed;

    function choose(choice: DirectoryChoice & { unavailable?: string }): void {
        if (choice.unavailable) return;
        onChange({
            kind: choice.kind,
            id: choice.id,
            name: choice.name,
            handle: choice.handle ?? null,
            image: choice.image ?? null
        });
        setQuery("");
        setResults([]);
        setOpen(false);
    }

    function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
        if (event.key === "Escape" && open) {
            event.preventDefault();
            setOpen(false);
            return;
        }
        if (options.length === 0) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive((current) => (current + 1) % options.length);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            setActive((current) => (current + options.length - 1) % options.length);
        } else if (event.key === "Enter" && open) {
            event.preventDefault();
            const option = options[active];
            if (option) choose(option);
        }
    }

    if (value) {
        return (
            <div className="flex h-9 min-w-0 items-center gap-2 rounded-md border border-border bg-field px-2 text-sm">
                <ChoiceFace choice={value} size={20} />
                <span className="min-w-0 flex-1 truncate" title={value.name}>
                    {value.name}
                </span>
                {value.handle ? (
                    <span className="max-w-[9rem] shrink-0 truncate text-xs text-muted-foreground" title={value.handle}>
                        @{value.handle}
                    </span>
                ) : null}
                <button
                    type="button"
                    disabled={disabled}
                    aria-label={t("directory.clear", { name: value.name })}
                    onClick={() => {
                        onChange(null);
                        requestAnimationFrame(() => field.current?.focus());
                    }}
                    className="shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                >
                    <X className="size-3.5" />
                </button>
            </div>
        );
    }

    const showing = open && (options.length > 0 || typed);

    return (
        <Popover open={showing} onOpenChange={setOpen}>
            <PopoverAnchor asChild>
                <div className="relative min-w-0">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                        ref={field}
                        id={id}
                        value={query}
                        disabled={disabled}
                        placeholder={placeholder ?? t("directory.placeholder")}
                        aria-label={ariaLabel ?? t("directory.label")}
                        role="combobox"
                        aria-expanded={showing}
                        aria-controls={listId}
                        aria-autocomplete="list"
                        aria-activedescendant={showing && options[active] ? `${listId}-${active}` : undefined}
                        autoComplete="off"
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setOpen(true);
                        }}
                        onFocus={() => setOpen(true)}
                        onKeyDown={onKeyDown}
                        className="h-9 w-full min-w-0 rounded-md border border-border bg-field ps-7 pe-7 text-sm hover:border-border-strong focus:border-border-strong disabled:opacity-60"
                    />
                    {searching ? (
                        <Loader2 className="absolute end-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                    ) : null}
                </div>
            </PopoverAnchor>
            <PopoverContent
                align="start"
                className="w-[--radix-popover-trigger-width] min-w-[16rem] p-1"
                // The caret stays in the field: the list follows the typing.
                onOpenAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                    if (event.target instanceof Node && field.current?.contains(event.target)) event.preventDefault();
                }}
            >
                <ul id={listId} role="listbox" aria-label={ariaLabel ?? t("directory.label")}>
                    {options.length === 0 ? (
                        <li className="px-2 py-2 text-xs text-muted-foreground" role="presentation">
                            {(error === FAILED ? t("directory.failed") : error) ?? (searching ? t("directory.looking") : t("directory.nobody"))}
                        </li>
                    ) : (
                        options.map((option, index) => (
                            <li
                                key={`${option.kind}:${option.id}`}
                                id={`${listId}-${index}`}
                                role="option"
                                aria-selected={index === active}
                                aria-disabled={option.unavailable ? true : undefined}
                                onMouseDown={(event) => {
                                    // Before the blur, so the press lands.
                                    event.preventDefault();
                                    choose(option);
                                }}
                                onMouseEnter={() => setActive(index)}
                                className={cn(
                                    "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                                    option.unavailable
                                        ? "cursor-not-allowed"
                                        : cn("cursor-pointer", index === active ? "bg-option-hover" : "hover:bg-option-hover/60")
                                )}
                            >
                                <span className={cn("flex min-w-0 flex-1 items-center gap-2", option.unavailable && "opacity-60")}>
                                    <ChoiceFace choice={option} size={20} />
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate" title={option.name}>
                                            {option.name}
                                        </span>
                                        {option.unavailable ? (
                                            <span className="truncate text-xs text-muted-foreground" title={option.unavailable}>
                                                {option.unavailable}
                                            </span>
                                        ) : option.handle ? (
                                            <span className="truncate text-xs text-muted-foreground">@{option.handle}</span>
                                        ) : null}
                                    </span>
                                </span>
                                {option.kind === "org" ? (
                                    <span className="shrink-0 text-[0.6875rem] text-muted-foreground">
                                        {t("directory.org")}
                                    </span>
                                ) : null}
                            </li>
                        ))
                    )}
                </ul>
            </PopoverContent>
        </Popover>
    );
}
