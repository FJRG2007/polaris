"use client";

/**
 * Polar in the shell: the provider every page feeds context to, the header
 * button that opens the panel (Ctrl/Cmd+J, free in the shortcut table) and the
 * side panel's frame.
 *
 * The chat inside the panel (`./polar-panel`) is most of Polar's code and is
 * loaded the first time the panel opens, not with every page: the shell parses
 * this module at every cold start, so it carries only what draws the closed
 * state. Pointing at the button, focusing it or touching it fetches the chat
 * ahead of the click, and a desktop fetches it once the page is idle so Ctrl+J
 * opens it as fast as before.
 */

import dynamic from "next/dynamic";
import * as polarShared from "@/lib/polar/shared";
import * as embedBridge from "@/lib/polar/embed-bridge";
import { usePathname } from "next/navigation";
import { Skeleton, useShortcutText } from "@polaris/ui";
import { PolarAllowedContext } from "./polar-allowed";
import { PolarReachContext, type PolarAbout } from "./polar-reach";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useExitPresence } from "@/lib/use-exit-presence";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { avatarStateFor } from "@/components/polar/motion/avatar-engine";
import { PolarAvatar, usePolarOnline } from "@/components/polar/motion/polar-avatar";
import type { PageContext } from "@/lib/polar/shared";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode
} from "react";

export type ExtraContext = Pick<PageContext, "record" | "selection">;

let chatModule: Promise<typeof import("./polar-panel")> | null = null;

/** Fetches the chat's code once; every later call is the same promise, and a
 *  failed fetch (offline, a deploy replaced the chunk) is tried again next time. */
export function preloadPolarChat(): Promise<typeof import("./polar-panel")> {
    chatModule ??= import("./polar-panel").catch((error: unknown) => {
        chatModule = null;
        throw error;
    });
    return chatModule;
}

/** Starts fetching the chat ahead of a click; a failure is the opening's to show. */
function warmChat(): void {
    preloadPolarChat().catch(() => undefined);
}

/** The panel's frame while the chat's code arrives: its header and composer, where they will be. */
function PolarChatPlaceholder() {
    return (
        <div aria-busy="true" className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
                <Skeleton className="size-6 rounded-full" />
                <Skeleton className="h-4 w-24" />
            </div>
            <div className="min-h-0 flex-1" />
            <div className="p-3">
                <Skeleton className="h-24 w-full rounded-lg" />
            </div>
        </div>
    );
}

const PolarChat = dynamic(() => preloadPolarChat().then((module) => module.PolarChat), {
    ssr: false,
    loading: () => <PolarChatPlaceholder />
});

export interface PolarState {
    /** Whether this account may use Polar at all: the same answer every Polar
     *  route gives, read once by the shell. Nothing of Polar is drawn without it. */
    allowed: boolean;
    open: boolean;
    setOpen: (open: boolean) => void;
    extra: ExtraContext | null;
    setExtra: (extra: ExtraContext | null) => void;
    /** Text somebody asked Polar about from a menu, waiting for a chat to
     *  quote it. Taken once, by whichever chat is on screen. */
    asked: string | null;
    /** A question typed in the composer from outside it - the extension's
     *  right-click menu - taken with `asked`. */
    drafted: string | null;
    /** Quotes `text` in the composer, types `draft` under it, and opens the
     *  panel. With `send`, the draft goes as if Enter had been pressed. Does
     *  nothing for an account Polar is not for. */
    ask: (text: string, draft?: string, send?: boolean, server?: PolarServerBinding | null) => void;
    /** Types `draft` about one record, which goes with that message. */
    askAbout: (about: PolarAbout, draft: string, send?: boolean) => void;
    /** What the waiting draft is about, taken with it. */
    about: PolarAbout | null;
    /** The server the chat was asked from (a terminal's Ask Polar): where
     *  Polar's commands go when it names none. Cleared from its chip. */
    server: PolarServerBinding | null;
    setServer: (server: PolarServerBinding | null) => void;
    /** Whether the waiting draft is to be sent as soon as it is typed. */
    sendDrafted: boolean;
    takeAsked: () => void;
}

/** A server a chat is bound to, with the name its chip shows. */
export interface PolarServerBinding {
    id: string;
    root: boolean;
    name: string;
}

export const PolarContext = createContext<PolarState | null>(null);

/** Whether this account may use Polar, where it is asked outside the provider too. */
export function usePolarAllowed(): boolean {
    return useContext(PolarContext)?.allowed ?? false;
}

/** Polar, where a component may also render outside the provider (a terminal
 *  shown in an embedded surface): null there instead of a thrown error. */
export function usePolarOptional(): PolarState | null {
    return useContext(PolarContext);
}

export function usePolar(): PolarState {
    const state = useContext(PolarContext);
    if (!state) throw new Error("usePolar outside PolarProvider");
    return state;
}

/** What a page tells Polar about itself: the record open, what is selected. */
export function usePolarContext(extra: ExtraContext | null): void {
    const state = useContext(PolarContext);
    const key = JSON.stringify(extra);
    const latest = useRef(state?.extra ?? null);
    if (state) latest.current = state.extra;
    useEffect(() => {
        if (!state) return;
        // A part drawn over the page (a dialog) says more for a while; when it
        // closes, what the page said before is back.
        const before = latest.current;
        state.setExtra(extra);
        return () => state.setExtra(before);
    }, [key]);
}

/** For a server-rendered screen: declares the record it shows, by name. */
export function PolarRecord({ kind, id, name }: { kind: string; id: string; name?: string }) {
    usePolarContext({ record: { kind, id, name } });
    return null;
}

const OPEN_KEY = "polar.open";
const WIDTH_KEY = "polar.width";
let reloadSeen = false;
/** Whether the browser reloaded this very address (not another page of the
 *  dashboard, then moved here). */
function pageReloaded(): boolean {
    const entry = performance.getEntriesByType?.("navigation")[0] as
        PerformanceNavigationTiming | undefined;
    if (entry?.type !== "reload") return false;
    try {
        return new URL(entry.name, window.location.href).pathname === window.location.pathname;
    } catch {
        return false;
    }
}
/** Whether this is the first chat since the browser reloaded the page it is
 *  on, not a visit or a later opening of Polar on the same page. */
export function reloaded(): boolean {
    if (reloadSeen) return false;
    reloadSeen = true;
    return pageReloaded();
}
/** The side panel was open when the page reloaded: its first chat is the same
 *  view coming back, not Polar being opened. Set once, taken once. */
let panelCameBack = false;
export function takePanelCameBack(): boolean {
    const was = panelCameBack;
    panelCameBack = false;
    return was;
}

/** Treat the next chat as the first since the page loaded; `panelOpen` is the
 *  side panel kept open across that load, as `PolarProvider` reads it. Tests only. */
export function resetReloadForTests({ panelOpen = false }: { panelOpen?: boolean } = {}): void {
    reloadSeen = false;
    panelCameBack = panelOpen && pageReloaded();
}
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;

export function PolarProvider({
    allowed = true,
    children
}: {
    allowed?: boolean;
    children: ReactNode;
}) {
    const [stored, setOpenState] = useState(false);
    const open = allowed && stored;
    const [extra, setExtra] = useState<ExtraContext | null>(null);
    /** When this page's own Ctrl+J last toggled the panel. */
    const lastKey = useRef(0);
    useEffect(() => {
        const wasOpen = readStored(OPEN_KEY) === "1";
        // Only a panel actually on screen at that reload: /polar has none.
        panelCameBack =
            wasOpen && allowed && !onPolarChat(window.location.pathname) && pageReloaded();
        setOpenState(wasOpen);
    }, []);
    // A keyboard and mouse reach for Ctrl+J without pointing at the button
    // first: fetch the chat once the page has nothing else to do. A phone opens
    // it from the button, whose touch fetches it.
    useEffect(() => {
        if (!allowed || !window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
        const idle =
            window.requestIdleCallback ??
            ((run: () => void, _options?: IdleRequestOptions) => window.setTimeout(run, 2000));
        const cancel = window.cancelIdleCallback ?? window.clearTimeout;
        const handle = idle(warmChat, { timeout: 10_000 });
        return () => cancel(handle);
    }, [allowed]);
    const setOpen = useCallback((next: boolean) => {
        setOpenState(next);
        writeStored(OPEN_KEY, next ? "1" : "0");
    }, []);
    useEffect(() => {
        if (!allowed) return;
        function onKey(event: KeyboardEvent) {
            if (
                (event.ctrlKey || event.metaKey) &&
                !event.altKey &&
                !event.shiftKey &&
                event.key.toLowerCase() === "j"
            ) {
                event.preventDefault();
                lastKey.current = Date.now();
                setOpenState((current) => {
                    writeStored(OPEN_KEY, current ? "0" : "1");
                    return !current;
                });
            }
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [allowed]);
    const [asked, setAsked] = useState<string | null>(null);
    const [drafted, setDrafted] = useState<string | null>(null);
    const [sendDrafted, setSendDrafted] = useState(false);
    const [server, setServer] = useState<PolarServerBinding | null>(null);
    const [about, setAbout] = useState<PolarAbout | null>(null);
    const ask = useCallback(
        (text: string, draft?: string, send = false, bound: PolarServerBinding | null = null) => {
            const quote = polarShared.selectionQuote(text);
            const typed = draft?.trim().slice(0, 2000) || null;
            if (!allowed || (!quote && !typed)) return;
            setAsked(quote);
            setAbout(null);
            setDrafted(typed);
            setSendDrafted(send);
            // Asked from somewhere else, the chat is no longer about that server.
            setServer(bound);
            setOpen(true);
        },
        [allowed, setOpen]
    );
    const askAbout = useCallback(
        (subject: PolarAbout, draft: string, send = false) => {
            if (!allowed || !draft.trim()) return;
            ask("", draft, send);
            setAbout(subject);
        },
        [allowed, ask]
    );
    const takeAsked = useCallback(() => {
        setAsked(null);
        setAbout(null);
        setDrafted(null);
        setSendDrafted(false);
    }, []);
    // The browser extension on this page: its shortcut is this page's Ctrl+J,
    // which the browser hands to the extension first, so the extension passes
    // it on here (`polarCommandFrom`). A press that reached this page as well
    // is not counted twice.
    useEffect(() => {
        if (!allowed) return;
        function onMessage(event: MessageEvent) {
            const command = embedBridge.polarCommandFrom(event, window);
            if (!command) return;
            if (command.action === "toggle") {
                if (Date.now() - lastKey.current < 500) return;
                setOpenState((current) => {
                    writeStored(OPEN_KEY, current ? "0" : "1");
                    return !current;
                });
                return;
            }
            if (command.quote || command.draft) ask(command.quote ?? "", command.draft);
            else setOpen(true);
        }
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [allowed, ask, setOpen]);
    const value = useMemo(
        () => ({
            allowed,
            open,
            setOpen,
            extra,
            setExtra,
            asked,
            drafted,
            sendDrafted,
            ask,
            askAbout,
            about,
            server,
            setServer,
            takeAsked
        }),
        [
            allowed,
            open,
            setOpen,
            extra,
            asked,
            drafted,
            sendDrafted,
            ask,
            askAbout,
            about,
            server,
            takeAsked
        ]
    );
    return (
        <PolarContext.Provider value={value}>
            <PolarAllowedContext.Provider value={allowed}>
                <PolarReachContext.Provider value={value}>{children}</PolarReachContext.Provider>
            </PolarAllowedContext.Provider>
        </PolarContext.Provider>
    );
}

/** Whether this address is Polar's own chat, where the side panel has no place:
 *  the page is the same chat, full size. Only that route (`app/(app)/polar/page`):
 *  Polar's settings, sessions, board and the rest are pages to ask from. */
export function onPolarChat(pathname: string): boolean {
    return pathname === "/polar";
}

/** The header button. */
export function PolarToggle() {
    const t = useTranslations("polar");
    const { allowed, open, setOpen } = usePolar();
    const online = usePolarOnline();
    const shortcut = useShortcutText();
    const pathname = usePathname();
    // Hidden rather than offered: the administrator keeps Polar to some people,
    // and a button that only ever answers "not for you" is noise in the header.
    // On Polar's own chat it would open a second copy of the chat on screen.
    if (!allowed || onPolarChat(pathname)) return null;
    return (
        <button
            type="button"
            aria-pressed={open}
            title={t("toggle.title", { keys: shortcut("Mod+J") })}
            onClick={() => setOpen(!open)}
            onPointerEnter={warmChat}
            onFocus={warmChat}
            onTouchStart={warmChat}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm text-muted-foreground transition-colors duration-fast hover:bg-card-hover tb-sm:px-2 hover:text-foreground aria-pressed:bg-card-hover aria-pressed:text-foreground"
        >
            <PolarAvatar size={20} state={avatarStateFor({ open, online, busy: false })} />
            <span className="hidden tb-lg:inline">{t("toggle.label")}</span>
            <kbd className="hidden rounded border border-border px-1 font-mono text-[10px] text-foreground-subtle tb-xl:inline">
                {shortcut("Mod+J")}
            </kbd>
        </button>
    );
}

/** The side panel, rendered by the shell beside the content. */
export function PolarAside() {
    const { allowed } = usePolar();
    return allowed ? <PolarAsideOpen /> : null;
}

function PolarAsideOpen() {
    const t = useTranslations("polar");
    const { open, setOpen } = usePolar();
    const pathname = usePathname();
    const [width, setWidth] = useState(400);
    useEffect(() => {
        const stored = Number(readStored(WIDTH_KEY));
        if (stored >= MIN_WIDTH && stored <= MAX_WIDTH) setWidth(stored);
    }, []);
    const startResize = (event: React.PointerEvent) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = width;
        let last = startWidth;
        const move = (next: PointerEvent) => {
            last = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + startX - next.clientX));
            setWidth(last);
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            writeStored(WIDTH_KEY, String(last));
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };
    // Kept on screen while it slides away; the page itself has no side panel.
    const presence = useExitPresence(open && !onPolarChat(pathname));
    if (!presence.mounted) return null;
    return (
        <aside
            aria-label={t("page.title")}
            data-state={presence.state}
            onAnimationEnd={presence.onAnimationEnd}
            style={{ ["--polar-width" as string]: `${width}px` }}
            className="polar-aside fixed inset-0 top-[var(--window-controls-height)] z-50 flex flex-col overflow-hidden bg-card safe-p-0 sm:inset-auto sm:bottom-[var(--safe-bottom)] sm:end-[var(--safe-end)] sm:top-[calc(var(--connection-banner-height)+var(--header-safe-top)+var(--header-height))] sm:p-0 sm:w-[var(--polar-width)] sm:border-s sm:border-border sm:shadow-popover xl:static xl:z-auto xl:h-auto xl:shrink-0 xl:shadow-none"
        >
            <div
                role="separator"
                aria-orientation="vertical"
                onPointerDown={startResize}
                className="absolute inset-y-0 start-0 hidden w-1.5 cursor-col-resize hover:bg-primary/30 sm:block"
            />
            {/* Its own width from xl, so growing the panel uncovers it instead of
                squeezing it. */}
            <div className="flex min-h-0 flex-1 flex-col xl:w-[calc(var(--polar-width)-1px)]">
                <PolarChat onClose={() => setOpen(false)} />
            </div>
        </aside>
    );
}
