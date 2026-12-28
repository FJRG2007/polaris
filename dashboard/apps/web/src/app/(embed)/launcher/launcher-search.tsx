"use client";

import { useMemo } from "react";
import { CommandPalette } from "@/components/command-palette";
import { isInstancePath, type HostRowAction, type SearchHost } from "@/lib/search/search-host";

/** What Polaris Desktop's search window exposes to this page (its preload). */
interface DesktopLauncherBridge {
    query(text: string, mode: "host-only"): Promise<unknown>;
    run(id: string): Promise<boolean>;
    /** A row's action, naming the answer the row came from (desktop 0.1.132). */
    act(id: string, action: HostRowAction, version: number): Promise<boolean>;
    hide(): Promise<void>;
    open(href: string): Promise<void>;
    onOpened(listener: (query?: unknown) => void): void;
    onHidden(listener: () => void): void;
    plugins(): Promise<unknown>;
    /** `plugins` in a desktop app from before the rename (0.1.122). */
    addons(): Promise<unknown>;
    /** Paste text into the app in front, after putting the window away (Quick AI). */
    paste(text: string): Promise<boolean>;
    /** Hold the account's per-row keys system-wide (desktop 0.1.165). */
    hotkeys(keys: readonly { binding: string; href: string }[]): Promise<unknown>;
    /** Open a quicklink's address in the browser it names (desktop 0.1.167). */
    openLink(url: string, browser: string): Promise<unknown>;
}

declare global {
    interface Window {
        polarisLauncher?: Partial<DesktopLauncherBridge>;
    }
}

/**
 * The dashboard's own palette, given the desktop window as its host. Opened in
 * a plain browser tab there is no bridge: results open in this tab and only
 * the palette's own rows are listed, which is still the same search.
 */
export function LauncherSearch({
    isAdmin,
    appIds,
    held,
    installed,
    limited
}: {
    isAdmin: boolean;
    appIds: string[];
    held: string[];
    installed: string[];
    limited: string[];
}) {
    const host = useMemo<SearchHost>(() => {
        const bridge = typeof window === "undefined" ? undefined : window.polarisLauncher;
        // A launcher from before the rename answers under `addons`.
        const plugins = bridge?.plugins ?? bridge?.addons;
        const onHidden = bridge?.onHidden;
        const act = bridge?.act;
        const paste = bridge?.paste;
        const hotkeys = bridge?.hotkeys;
        const openLink = bridge?.openLink;
        // Feature-detected call by call: a desktop build that predates one of
        // them still gets everything else.
        return {
            query: (text) =>
                typeof bridge?.query === "function"
                    ? bridge.query(text, "host-only")
                    : Promise.resolve({ rows: [] }),
            run: (id) => void bridge?.run?.(id),
            act: typeof act === "function" ? (id, action, version) => act(id, action, version).then((done) => done === true) : undefined,
            navigate: (href) => {
                if (!isInstancePath(href)) return;
                if (typeof bridge?.open === "function") void bridge.open(href);
                else window.location.assign(href);
            },
            close: () => void bridge?.hide?.(),
            onOpened: (listener) => bridge?.onOpened?.((query) => listener(typeof query === "string" ? query : undefined)),
            onHidden: typeof onHidden === "function" ? (listener) => onHidden(listener) : undefined,
            plugins: typeof plugins === "function" ? () => plugins() : undefined,
            paste: typeof paste === "function" ? (text) => paste(text).then((done) => done === true) : undefined,
            hotkeys:
                typeof hotkeys === "function"
                    ? (keys) => hotkeys(keys).then((held) => (typeof held === "number" ? held : 0))
                    : undefined,
            openLink: typeof openLink === "function" ? (url, browser) => openLink(url, browser).then((done) => done === true) : undefined
        };
    }, []);
    return <CommandPalette host={host} isAdmin={isAdmin} appIds={appIds} held={held} installed={installed} limited={limited} />;
}
