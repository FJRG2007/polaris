"use client";

/**
 * What the rail may show inside an installed app or an organization, handed to
 * it by the server render that draws the screen.
 *
 * The rail is drawn by the app shell, above every screen, and the path it reads
 * carries an id and nothing else. It used to ask a route for the rest once the
 * page was up, so a game server's screens appeared in the rail a moment after the
 * screen itself, on every first visit. Now the answer comes from two places that
 * are already rendering the screen:
 *
 * - the app shell, on a full load, which knows the path from the request and puts
 *   the answer in context, so it is in the server's HTML;
 * - the screen itself (an installed app's page, an organization's frame), on
 *   every navigation after that, through `SeedRailNav`, which records it in a
 *   layout effect - before the browser paints the screen it arrived with.
 *
 * Each answer is also kept in the tab's session (`snapshot-cache`), so a screen
 * visited before draws its rail the moment the path changes, while its page is
 * still on the way.
 *
 * Nothing here is authorization: every screen is enforced on its own route.
 */

import type { InstalledAppNav, PluginNav } from "@/lib/apps";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { createContext, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";

export interface OrgNav {
    readonly name: string;
    readonly permissions: readonly string[];
    /** Whether this reader may end the organization. Separate from the
     *  permissions because deleting is not one - it belongs to the owner, the
     *  successor they named, and an instance administrator. */
    readonly canDelete: boolean;
}

export interface RailNavSeed {
    readonly installed?: { readonly id: string; readonly nav: InstalledAppNav } | null;
    readonly org?: { readonly slug: string; readonly nav: OrgNav } | null;
}

type Kind = "installed" | "org" | "plugin";

/** An installed app is renamed rarely, a role changes less often, and the page
 *  that changes either draws the rail again; an answer stands for the session. */
const MAX_AGE_MS = 30 * 60_000;

const storageKey = (kind: Kind, id: string) => `${kind}.nav:${id}`;

/** The answers this tab's screens were rendered with. Written only from effects,
 *  so never on the server, where this module is shared between requests. */
const live = new Map<string, unknown>();
/** What the session kept, read once per key so a render gets a stable value. */
const kept = new Map<string, unknown>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function record(kind: Kind, id: string, value: unknown): void {
    const key = storageKey(kind, id);
    if (JSON.stringify(live.get(key)) === JSON.stringify(value)) return;
    live.set(key, value);
    kept.set(key, value);
    writeSnapshot(key, value);
    for (const listener of listeners) listener();
}

function keptValue<T>(key: string): T | null {
    if (!kept.has(key)) kept.set(key, readSnapshot<T>(key, MAX_AGE_MS)?.value ?? null);
    return kept.get(key) as T | null;
}

const noValue = () => null;

/** The freshest answer for one id: the screen's, then the shell's, then the
 *  session's. Synchronous - nothing here waits on the network. */
function useRailNav<T>(kind: Kind, id: string | null, seeded: T | null): T | null {
    const key = id ? storageKey(kind, id) : null;
    // The server has no session storage and none of the screen's answers, so it
    // draws from the shell's seed alone; hydration does the same, and the client
    // values take over right after without a mismatch.
    const fromScreen = useSyncExternalStore(subscribe, () => (key ? ((live.get(key) as T) ?? null) : null), noValue);
    const fromSession = useSyncExternalStore(subscribe, () => (key ? keptValue<T>(key) : null), noValue);
    return fromScreen ?? seeded ?? fromSession;
}

const SeedContext = createContext<RailNavSeed>({});

function useRecord(seed: RailNavSeed): void {
    const installedId = seed.installed?.id ?? null;
    const installedNav = seed.installed?.nav ?? null;
    const orgSlug = seed.org?.slug ?? null;
    const orgNav = seed.org?.nav ?? null;
    useLayoutEffect(() => {
        if (installedId && installedNav) record("installed", installedId, installedNav);
        if (orgSlug && orgNav) record("org", orgSlug, orgNav);
    }, [installedId, installedNav, orgSlug, orgNav]);
}

/** The shell's answer for the path it was loaded at, for the whole tree. */
export function RailNavProvider({ seed, children }: { seed: RailNavSeed; children: ReactNode }) {
    useRecord(seed);
    return <SeedContext.Provider value={seed}>{children}</SeedContext.Provider>;
}

/** A screen's own answer, recorded before the browser paints it. Draws nothing. */
export function SeedRailNav(seed: RailNavSeed) {
    useRecord(seed);
    return null;
}

/** What the rail may show for one installed app; null when nothing is known. */
export function useInstalledNav(id: string | null): InstalledAppNav | null {
    const seed = useContext(SeedContext).installed;
    return useRailNav("installed", id, seed && seed.id === id ? seed.nav : null);
}

/** What the rail may show for one organization; null when nothing is known. */
export function useOrgNav(slug: string | null): OrgNav | null {
    const seed = useContext(SeedContext).org;
    return useRailNav("org", slug, seed && seed.slug === slug ? seed.nav : null);
}

/**
 * A device plugin's screens, recorded by its page once the desktop has said
 * what the plugin declares. There is no server answer to seed: the plugin is
 * installed on this computer only, so the page is the one place that knows.
 */
export function SeedPluginNav({ id, nav }: { id: string; nav: PluginNav }) {
    useLayoutEffect(() => record("plugin", id, nav), [id, nav]);
    return null;
}

/** What the rail may show for one device plugin; null until its page has read it. */
export function usePluginNav(id: string | null): PluginNav | null {
    return useRailNav<PluginNav>("plugin", id, null);
}

/** For tests: forget every answer this tab was given. */
export function resetRailNav(): void {
    live.clear();
    kept.clear();
}
