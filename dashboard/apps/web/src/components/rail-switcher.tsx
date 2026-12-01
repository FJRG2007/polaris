"use client";

/**
 * The switch at the top of an app's rail (`APP_RAIL_SWITCHERS`), for an app
 * whose screens all work on one of several things - Hospitality's venues
 * (BUG-0194). It names the one open, lists every one the app says this account
 * works on (searchable once there are many), each a link, and ends with the
 * app's "new" entry when it offers one.
 *
 * The choice is the address's (`?<param>=<id>`): the rail's own links carry it
 * on (`useRailCarry`), and the last one picked is kept on this browser under
 * the key the app names, for an address that carries none. What the app does
 * with it is the app's, and its server decides whether the choice is allowed.
 *
 * Drawn the way the shelf switch beside the app switcher is: a dropdown menu,
 * never a native select.
 */

import { z } from "zod";
import Link from "next/link";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    MenuSearch,
    menuSearchMatches
} from "@polaris/ui";
import type { AppRailSwitcher } from "@/lib/apps";
import { useNavLabel } from "@/components/i18n/use-nav-label";

/** What an app answers the switcher's `source` with. */
export const railSwitcherAnswer = z.object({
    /** A linked device, held to one: no switch is drawn. */
    locked: z.boolean().default(false),
    items: z.array(z.object({ id: z.string().min(1).max(64), name: z.string().max(200) })).max(500),
    /** The localStorage key the last pick is kept under, or null. */
    remember: z.string().max(200).nullable().default(null),
    /** A query (`new=venue`) added to the open screen's address to make another; null when not offered. */
    create: z.string().max(200).nullable().default(null)
});
export type RailSwitcherAnswer = z.infer<typeof railSwitcherAnswer>;

/** Past this many the list opens with a search field. */
const SEARCH_FROM = 7;

const cacheKey = (source: string) => `polaris:rail-switcher:${source}`;

function cached(source: string): RailSwitcherAnswer | null {
    try {
        const raw = window.sessionStorage.getItem(cacheKey(source));
        const parsed = raw ? railSwitcherAnswer.safeParse(JSON.parse(raw)) : null;
        return parsed?.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function readRemembered(key: string | null): string | null {
    if (!key) return null;
    try {
        const raw = window.localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as string) : null;
    } catch {
        return null;
    }
}

function writeRemembered(key: string | null, id: string): void {
    if (!key) return;
    try {
        window.localStorage.setItem(key, JSON.stringify(id));
    } catch {
        // Private windows and full storage: the address still carries the choice.
    }
}

/**
 * Which of `items` is open: the address's, else the one last picked on this
 * browser, else the first - the order the app itself falls back in.
 */
export function currentChoice(items: readonly { id: string }[], param: string | null, remembered: string | null): string | null {
    const known = (id: string | null) => (id && items.some((item) => item.id === id) ? id : null);
    return known(param) ?? known(remembered) ?? items[0]?.id ?? null;
}

/** The address of the open screen with `changes` applied to its query. */
export function withQuery(pathname: string, search: string, changes: Record<string, string | null>): string {
    const params = new URLSearchParams(search);
    for (const [key, value] of Object.entries(changes)) {
        if (value === null) params.delete(key);
        else params.set(key, value);
    }
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
}

// The choice in the address, for the rail's links to carry on. Published by the
// switcher, which reads the address inside its own Suspense boundary.
let carried: Readonly<Record<string, string>> = {};
const listeners = new Set<() => void>();

function carry(param: string, value: string | null) {
    if ((carried[param] ?? null) === value) return;
    const next = { ...carried };
    if (value === null) delete next[param];
    else next[param] = value;
    carried = next;
    for (const listener of listeners) listener();
}

/** The query a rail link of an app with a switcher carries on (`venue=<id>`), or "". */
export function useRailCarry(param: string | null): string {
    const all = useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => carried,
        () => carried
    );
    const value = param ? all[param] : undefined;
    return param && value ? `${param}=${encodeURIComponent(value)}` : "";
}

export function RailSwitcher(props: { config: AppRailSwitcher; sheet?: boolean }) {
    return (
        <Suspense fallback={null}>
            <Switcher {...props} />
        </Suspense>
    );
}

function Switcher({ config, sheet = false }: { config: AppRailSwitcher; sheet?: boolean }) {
    const label = useNavLabel();
    const pathname = usePathname();
    const search = useSearchParams();
    const asked = search.get(config.param);
    const [answer, setAnswer] = useState<RailSwitcherAnswer | null>(null);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    // Fetched once, and again when the address names one the list does not hold
    // yet (one made a moment ago, from the "new" entry).
    const missing = answer !== null && asked !== null && !answer.items.some((item) => item.id === asked);
    useEffect(() => {
        if (answer === null) setAnswer(cached(config.source));
        let live = true;
        fetch(config.source, { credentials: "same-origin", cache: "no-store" })
            .then((response) => (response.ok ? response.json() : null))
            .then((body: unknown) => {
                const parsed = body ? railSwitcherAnswer.safeParse(body) : null;
                if (!live || !parsed?.success) return;
                setAnswer(parsed.data);
                try {
                    window.sessionStorage.setItem(cacheKey(config.source), JSON.stringify(parsed.data));
                } catch {
                    // Not kept: the next visit asks again.
                }
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `answer` only seeds the first paint
    }, [config.source, missing]);

    const items = answer && !answer.locked ? answer.items : [];
    const remember = answer?.remember ?? null;
    const current = currentChoice(items, asked, readRemembered(remember));
    const chosen = asked !== null && items.some((item) => item.id === asked) ? asked : null;

    // An address that names one is the latest pick: kept for the next visit, and
    // carried on by the rail's links.
    useEffect(() => {
        if (chosen) writeRemembered(remember, chosen);
        carry(config.param, chosen);
    }, [chosen, remember, config.param]);
    useEffect(() => () => carry(config.param, null), [config.param]);

    const shown = useMemo(() => items.filter((item) => menuSearchMatches(item.name, query)), [items, query]);
    if (!answer || answer.locked || (items.length === 0 && !answer.create)) return null;
    const name = items.find((item) => item.id === current)?.name ?? "";
    const create = answer.create ? withQuery(pathname, search.toString(), Object.fromEntries(new URLSearchParams(answer.create))) : null;

    return (
        <DropdownMenu
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setQuery("");
            }}
        >
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    data-rail-switcher={config.param}
                    aria-label={`${label(config.label)}: ${name}`}
                    className={cn(
                        "flex w-full min-w-0 items-center gap-2 rounded-md border border-border bg-background text-start transition-colors hover:bg-card-hover",
                        sheet ? "min-h-12 px-3 py-2" : "mb-3 px-2 py-1.5"
                    )}
                >
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle">
                            {label(config.label)}
                        </span>
                        <span className={cn("truncate font-medium", sheet ? "text-base" : "text-[0.8125rem] leading-5")} title={name}>
                            {name || label(config.createLabel)}
                        </span>
                    </span>
                    <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" collisionPadding={8} className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-56 max-w-[calc(100vw-2rem)]">
                {items.length >= SEARCH_FROM ? <MenuSearch value={query} onChange={setQuery} placeholder={label(config.searchLabel)} /> : null}
                <div className="max-h-[min(20rem,50dvh)] overflow-y-auto overscroll-contain">
                    {shown.map((item) => (
                        <DropdownMenuItem key={item.id} asChild onSelect={() => writeRemembered(remember, item.id)}>
                            <Link
                                href={withQuery(pathname, search.toString(), { [config.param]: item.id })}
                                data-closes-nav=""
                                aria-current={item.id === current ? "true" : undefined}
                            >
                                <span className="min-w-0 flex-1 truncate" title={item.name}>
                                    {item.name}
                                </span>
                                {item.id === current ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
                            </Link>
                        </DropdownMenuItem>
                    ))}
                </div>
                {create ? (
                    <>
                        {items.length > 0 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuItem asChild>
                            <Link href={create} data-closes-nav="">
                                <Plus className="size-4 shrink-0" aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate">{label(config.createLabel)}</span>
                            </Link>
                        </DropdownMenuItem>
                    </>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
