"use client";

/**
 * The list a "/" or an "@" opens over a Polar composer, Chat's and Code's
 * alike. Drawn in a portal above the composer, flipping below or shrinking when
 * there is no room. The keys stay with the composer (`use-composer-menu`):
 * focus never leaves the box while the list is open.
 */

import Link from "next/link";
import { rankMatch } from "@/lib/polar/menu/rank";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { suggestionOptionId } from "@/components/rich-text/suggestion-list";
import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { POPUP_CLASS, POPUP_ITEM_CLASS } from "@/components/rich-text/suggestion";
import { cn, Popover, PopoverAnchor, PopoverContent, Skeleton } from "@polaris/ui";

export interface MenuOption {
    readonly key: string;
    readonly group: string;
    readonly label: string;
    readonly detail?: string;
    readonly icon: ComponentType<{ className?: string }>;
    readonly disabled?: boolean;
    /** Opens a further list. */
    readonly drills?: boolean;
    readonly run: () => void;
    /** Tab: write it into the box without running it. */
    readonly complete?: () => void;
}

/** What a group says while it has no rows to show. */
export interface MenuStatus {
    readonly group: string;
    readonly loading?: boolean;
    readonly text?: string;
    readonly action?: { label: string; onSelect?: () => void; href?: string };
}

/** The label with the letters that matched the query marked. */
function Marked({ label, query }: { label: string; query: string }) {
    const slash = label.startsWith("/") ? 1 : 0;
    const ranges = query ? (rankMatch(query, label.slice(slash))?.ranges ?? []) : [];
    if (ranges.length === 0) return <>{label}</>;
    const parts: ReactNode[] = [];
    let at = 0;
    for (const [from, to] of ranges) {
        parts.push(label.slice(at, from + slash));
        parts.push(
            <mark key={from} className="bg-transparent font-semibold text-primary">
                {label.slice(from + slash, to + slash)}
            </mark>
        );
        at = to + slash;
    }
    parts.push(label.slice(at));
    return <>{parts}</>;
}

export function ComposerMenu({
    open,
    id,
    label,
    query,
    options,
    statuses,
    order,
    active,
    back,
    onHover,
    onDismiss
}: {
    open: boolean;
    id: string;
    label: string;
    query: string;
    options: readonly MenuOption[];
    statuses: readonly MenuStatus[];
    /** The groups, first to last. */
    order: readonly string[];
    active: number;
    /** The way out of a list opened from a row. */
    back: { label: string; onSelect: () => void } | null;
    onHover: (index: number) => void;
    /** A press outside the composer closes the list. */
    onDismiss: () => void;
}) {
    const anchor = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open || active < 0) return;
        const row = document.getElementById(suggestionOptionId(id, active));
        row?.scrollIntoView?.({ block: "nearest" });
    }, [open, active, id]);

    const said = new Set([...options.map((o) => o.group), ...statuses.map((s) => s.group)]);
    const groups = [...order.filter((g) => said.delete(g)), ...said];

    return (
        <Popover open={open}>
            <PopoverAnchor asChild>
                <div
                    ref={anchor}
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 top-0 h-0"
                />
            </PopoverAnchor>
            {open ? (
                <PopoverContent
                    side="top"
                    align="start"
                    collisionPadding={8}
                    className="w-[min(30rem,var(--radix-popper-anchor-width),calc(100vw-1rem))] overflow-visible border-0 bg-transparent p-0 shadow-none"
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    // Escape is the composer's.
                    onEscapeKeyDown={(event) => event.preventDefault()}
                    onInteractOutside={(event) => {
                        const composer = anchor.current?.parentElement;
                        if (
                            composer &&
                            event.target instanceof Node &&
                            composer.contains(event.target)
                        ) {
                            event.preventDefault();
                            return;
                        }
                        onDismiss();
                    }}
                >
                    <div
                        ref={list}
                        id={id}
                        role="listbox"
                        aria-label={label}
                        aria-busy={statuses.some((status) => status.loading) || undefined}
                        className={cn(
                            POPUP_CLASS,
                            "max-h-[min(22rem,var(--radix-popover-content-available-height))] w-full overflow-y-auto overscroll-contain"
                        )}
                    >
                        {back ? (
                            <button
                                type="button"
                                tabIndex={-1}
                                onMouseDown={(event) => {
                                    event.preventDefault();
                                    back.onSelect();
                                }}
                                className={cn(
                                    POPUP_ITEM_CLASS,
                                    "font-medium hover:bg-option-hover/60"
                                )}
                            >
                                <ChevronLeft className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 truncate" title={back.label}>
                                    {back.label}
                                </span>
                            </button>
                        ) : null}
                        {groups.map((group) => (
                            <div key={group} role="group" aria-label={group}>
                                <p
                                    aria-hidden
                                    hidden={back?.label === group}
                                    className="px-2 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-foreground-subtle"
                                >
                                    {group}
                                </p>
                                {options.map((option, index) =>
                                    option.group !== group ? null : (
                                        <button
                                            key={option.key}
                                            type="button"
                                            id={suggestionOptionId(id, index)}
                                            role="option"
                                            tabIndex={-1}
                                            aria-selected={index === active}
                                            aria-disabled={option.disabled || undefined}
                                            title={
                                                option.detail
                                                    ? `${option.label}: ${option.detail}`
                                                    : option.label
                                            }
                                            // Mouse down, so the box keeps its focus and caret.
                                            onMouseDown={(event) => {
                                                event.preventDefault();
                                                if (!option.disabled) option.run();
                                            }}
                                            onMouseEnter={() => {
                                                if (!option.disabled) onHover(index);
                                            }}
                                            className={cn(
                                                POPUP_ITEM_CLASS,
                                                "min-h-8 pointer-coarse:min-h-11",
                                                index === active
                                                    ? "bg-option-hover"
                                                    : "hover:bg-option-hover/60",
                                                option.disabled &&
                                                    "cursor-not-allowed opacity-50 hover:bg-transparent"
                                            )}
                                        >
                                            <option.icon className="size-4 shrink-0 text-muted-foreground" />
                                            <span className="max-w-[60%] shrink-0 truncate">
                                                <Marked label={option.label} query={query} />
                                            </span>
                                            {option.detail ? (
                                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                                    {option.detail}
                                                </span>
                                            ) : null}
                                            {option.drills ? (
                                                <ChevronRight className="ms-auto size-4 shrink-0 text-muted-foreground" />
                                            ) : null}
                                        </button>
                                    )
                                )}
                                {statuses
                                    .filter((status) => status.group === group)
                                    .map((status, at) =>
                                        status.loading ? (
                                            <div key={at} className="space-y-2 px-2 py-2">
                                                <Skeleton className="h-3 w-2/3" />
                                                <Skeleton className="h-3 w-1/2" />
                                            </div>
                                        ) : (
                                            <p
                                                key={at}
                                                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1 text-xs text-muted-foreground"
                                            >
                                                <span className="min-w-0 break-words">
                                                    {status.text}
                                                </span>
                                                {status.action?.href ? (
                                                    <Link
                                                        href={status.action.href}
                                                        className="text-primary hover:underline"
                                                    >
                                                        {status.action.label}
                                                    </Link>
                                                ) : status.action ? (
                                                    <button
                                                        type="button"
                                                        tabIndex={-1}
                                                        className="text-primary hover:underline"
                                                        onMouseDown={(event) => {
                                                            event.preventDefault();
                                                            status.action?.onSelect?.();
                                                        }}
                                                    >
                                                        {status.action.label}
                                                    </button>
                                                ) : null}
                                            </p>
                                        )
                                    )}
                            </div>
                        ))}
                    </div>
                </PopoverContent>
            ) : null}
        </Popover>
    );
}
