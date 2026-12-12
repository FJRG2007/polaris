"use client";

/**
 * The global search: a header field, Alt+Space or Ctrl/Cmd+K from anywhere, and a centered
 * panel that finds any page of the dashboard plus the things the user owns.
 *
 * Two halves, and the split is what keeps it cheap. Pages and the resource index
 * - deploy projects and services, servers, runner pools, installed apps - are
 * known up front and matched here with the shared search, so a typo in a name
 * still lands, a word nothing has finds nothing, and typing costs nothing.
 * Tasks, pages, notes and people are too many to hold and too live to cache, so
 * they are searched in the database, one scope at a time, and only behind a
 * command: "/tasks", "/servers node-0", "@ana". Typing a name on its own never
 * starts four searches nobody asked for.
 *
 * What was searched before is kept in this browser and on the account. The local
 * copy is what the panel opens with - instantly, on the first frame - and the
 * account's copy arrives a moment later and merges, so the list follows somebody
 * to another machine without the panel ever waiting for it.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import * as core from "@polaris/core";
import { useAppUrl } from "@/components/app-url";
import { ArrowLeft, Compass, CornerDownRight, Loader2, Search, Star, Tag, X } from "lucide-react";
import { useLauncherItems } from "@/lib/search/use-launcher-items";
import { useQuicklinks } from "@/lib/search/use-quicklinks";
import { useSnippets } from "@/lib/search/use-snippets";
import { launcherCommandEntries } from "@/lib/search/launcher-commands";
import { launcherParsersOf } from "@/lib/apps/app-integrations";
import { useTourEntries } from "@/components/tours/guided-tours";
import * as recentStore from "@/lib/search/recent";
import { dropSnapshots } from "@/lib/snapshot-cache";
import { PlainNames } from "@/components/person-name";
import { usePathname, useRouter } from "next/navigation";
import type { SearchHit } from "@/lib/search/lookup-service";
import { FileDetailPanel } from "@/components/search-file-details";
import {
    fileDownloadUrl,
    fileOpenUrl,
    fileShareHref,
    fileToHit,
    type FileHit
} from "@/lib/search/file-hits";
import { sealedChatActive } from "@/lib/chat/e2ee/sealed-chat";
import { commandSuggestions, detectCommand } from "@/lib/search/parse";
import {
    OPEN_SEARCH_EVENT,
    openDesktopLauncher,
    requestedQuery,
    requestedScope,
    requestedText
} from "@/lib/search/open-search";
import {
    KEY_GLYPHS,
    KeyHint,
    SegmentedControl,
    applePlatform,
    cn,
    shortcutPressed,
    useShortcutBindings,
    useShortcutHint
} from "@polaris/ui";
import {
    CHAT_SCOPE_FILTERS,
    scopeOffered,
    scopeWords,
    searchScope,
    type SearchScopeDefinition
} from "@/lib/search/scopes";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import {
    ClockRow,
    EmojiCommandRow,
    clockCommandText,
    CommandRow,
    EntryRow,
    HitRow,
    hostGroup,
    HostActionRow,
    RowActionRow,
    hostActionEntries,
    HostResultRow,
    QuicklinkRow,
    SnippetRow,
    RecentRow,
    type HostActionEntry
} from "@/components/search-rows";
import { QuickAiFooter, QuickAiView, useQuickAi } from "@/components/polar/quick-ai";
import * as emojiView from "@/components/emoji-symbols";
import {
    CALCULATION_ACTIONS,
    CalculationActionRow,
    CalculationCard,
    calculationCardView,
    type CalculationAction
} from "@/components/calculation-card";
import { useToast } from "@polaris/ui";
import { byNameMatch, groupRows, stepActive } from "@polaris/ui/search-match";
import {
    SearchGroup,
    SearchMessage,
    SearchPalette,
    SearchSheet,
    SearchSkeleton,
    type SearchPaletteProps
} from "@polaris/ui/search-palette";
import { useDisplayFormat } from "@/components/display-format";
import {
    COMMAND_ENTRY_FIELDS,
    navigationEntries,
    resourceEntries,
    type CommandEntry,
    type SearchResource
} from "@/lib/search/entries";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent
} from "react";
import {
    clearSearchHistoryAction,
    forgetSearchAction,
    recordSearchAction
} from "@/app/(app)/search-actions";
import * as polls from "./shared-polls";
import {
    readHostRows,
    readHostVersion,
    type HostRow,
    type HostRowKind,
    type SearchHost
} from "@/lib/search/search-host";
import { usePluginEntries } from "@/lib/search/use-plugin-entries";
import { useCurrencyRates } from "@/lib/search/use-currency-rates";
import { keepUnlockProofs } from "@/app/(app)/chat/lock-session";
import { openLockedChatsAction, searchLockAction } from "@/app/(app)/chat/lock-actions";
import { maybeLockCode, revealLockedChats } from "@/app/(app)/chat/lock-reveal";
import { useDesktopAppSettings, usePhoneAppSettings } from "@/components/desktop-app";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How long a fetched resource index is reused before it is asked for again. */
const INDEX_TTL_MS = 60_000;
/** How long one scoped search is reused. Long enough to cover a backspace and a
 *  retype of the same word, short enough that something renamed in another tab
 *  is not remembered wrong for long. */
const LOOKUP_TTL_MS = 30_000;
/** The pause that turns typing into a query. */
const LOOKUP_DEBOUNCE_MS = 220;
/** How long a reopened panel waits before asking again for an index it already
 *  shows, so the request and its answer land after the panel has appeared. */
const INDEX_REVALIDATE_DELAY_MS = 400;
/** Matches shown at once. Past this the query is the thing to narrow, not the list. */
const MAX_RESULTS = 40;
/** Earlier searches offered alongside live matches, so they lead without burying. */
const MAX_RECENT_SUGGESTIONS = 3;

// Kept outside the component so opening the palette a second time paints from
// what the first open already loaded.
let indexCache: { at: number; resources: SearchResource[] } | null = null;
/** A background refresh of that index is already on its way. */
let indexRevalidating = false;

/** Whether two indexes list the same things, so an unchanged answer redraws nothing. */
function sameResources(a: SearchResource[], b: SearchResource[]): boolean {
    return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The palette in a host's window (Polaris Desktop's Alt+Space): mounted only
 * while open, with no dimmed page and no exit animation. A window hidden mid
 * animation never finishes it, so a dialog closing there stayed mounted and the
 * next open reused a field that was never focused again; and a shade inside a
 * window over other programs only flashed its last frame on the next show.
 */
function HostPalette({ open, onOpenChange, title, ...panel }: SearchPaletteProps) {
    useEffect(() => {
        if (!open) return;
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            onOpenChange(false);
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, onOpenChange]);
    if (!open) return null;
    return <SearchSheet {...panel} title={title} dim={false} onClose={() => onOpenChange(false)} />;
}

/** Answers held per scope. Bounded because it outlives the panel: a session
 *  spent searching would otherwise keep every distinct query it ever ran, and
 *  a sign-out without a reload would leave one account's names in the next
 *  account's memory. */
const lookupCache = new Map<string, { at: number; hits: SearchHit[]; next?: number | null }>();

/** This device's sealed messages for one lookup, with the module that merges them in. */
interface SealedLookup {
    readonly lookup: typeof import("@/lib/search/sealed-lookup");
    readonly hits: SearchHit[];
}
const MAX_LOOKUP_CACHE = 40;

function rememberLookup(key: string, hits: SearchHit[], next?: number | null): void {
    // Insertion order, so the first key is the one held longest.
    if (lookupCache.size >= MAX_LOOKUP_CACHE) {
        const oldest = lookupCache.keys().next().value;
        if (oldest !== undefined) lookupCache.delete(oldest);
    }
    lookupCache.set(key, { at: Date.now(), hits, next });
}

/** One line of the panel. Everything the arrow keys move through is one of these. */
type Row =
    | { kind: "calculation"; id: string; group: string; value: core.Calculation }
    | { kind: "command"; id: string; group: string; scope: SearchScopeDefinition }
    | { kind: "clock"; id: string; group: string; command: core.ClockCommand }
    | { kind: "entry"; id: string; group: string; entry: CommandEntry }
    | { kind: "hit"; id: string; group: string; hit: SearchHit }
    | { kind: "recent"; id: string; group: string; entry: core.RecentSearch }
    | { kind: "host"; id: string; group: string; row: HostRow }
    | { kind: "link"; id: string; group: string; link: core.TypedUrl }
    | { kind: "quicklink"; id: string; group: string; quicklink: core.Quicklink; rest: string }
    | { kind: "snippet"; id: string; group: string; snippet: core.LauncherSnippet }
    | { kind: "emoji"; id: string; group: string };

/** The host's rows that are things found by the text, ranked with Polaris's own. */
const HOST_RESULT_KINDS: ReadonlySet<HostRowKind> = new Set(["system", "app"]);

/** The name a found row is shown under, which is what a search ranks first. */
function rowName(row: Row): string {
    if (row.kind === "entry") return row.entry.label;
    if (row.kind === "host") return row.row.title;
    return "";
}

/** What finds the Emoji & Symbols command whatever the reader's language: the
 *  English and Spanish names, beside the reader's own from the catalog. */
const EMOJI_COMMAND_WORDS =
    "emoji emojis symbols emoticon smiley unicode character símbolos emoticono carácter";

/** What Ctrl+K offers on a row (Raycast's action panel): open it, then the rest. */
export type RowAction =
    | "open"
    | "openNewTab"
    | "copyLink"
    | "copyName"
    | "openInDrive"
    | "download"
    | "share"
    | "favorite"
    | "unfavorite"
    | "moveUp"
    | "moveDown"
    | "alias"
    | "hotkey"
    | "copyDeeplink"
    | "resetRanking";

/** A page, an app or a record has actions; a host's window cannot open a tab, so it is not offered there. */
function rowActionsOf(
    row: Row,
    hosted: boolean,
    items: readonly core.LauncherItem[] = []
): RowAction[] {
    const named =
        row.kind === "entry" ||
        row.kind === "hit" ||
        (row.kind === "recent" && Boolean(row.entry.href));
    if (!named) return [];
    const href =
        row.kind === "entry" ? row.entry.href : row.kind === "hit" ? row.hit.href : row.entry.href!;
    const item = items.find((one) => one.href === href);
    const favorites = core.launcherFavorites(items);
    const at = item?.favorite ? favorites.findIndex((one) => one.href === href) : -1;
    const pin: RowAction[] = item?.favorite
        ? [
              "unfavorite",
              ...(at > 0 ? (["moveUp"] as const) : []),
              ...(at >= 0 && at < favorites.length - 1 ? (["moveDown"] as const) : [])
          ]
        : ["favorite"];
    const own: RowAction[] = [
        ...pin,
        "alias",
        // A key held system-wide is the desktop's to hold.
        ...(hosted ? (["hotkey"] as const) : []),
        "copyDeeplink",
        "resetRanking"
    ];
    if (row.kind === "hit" && row.hit.file) {
        // A folder opens in Drive; a file opens on its own, then everything else.
        if (row.hit.file.kind === "dir") return ["openInDrive", "copyLink", "share", ...own];
        return [
            ...(hosted
                ? (["openInDrive", "copyLink", "share"] as const)
                : (["open", "openInDrive", "copyLink", "download", "share"] as const)),
            ...own
        ];
    }
    return [
        ...(hosted
            ? (["open", "copyLink", "copyName"] as const)
            : (["open", "openNewTab", "copyLink", "copyName"] as const)),
        ...own
    ];
}

/** The row's id in the document, for `aria-activedescendant` to point at. */
function rowElementId(row: Row): string {
    return `polaris-search-${row.id.replace(/[^a-z0-9-]+/gi, "-")}`;
}

/** An entry of a host row's action panel, for `aria-activedescendant`. */
function hostEntryId(position: number): string {
    return `polaris-search-action-${position}`;
}

/** An entry of the calculator answer's action panel, for `aria-activedescendant`. */
function calcEntryId(position: number): string {
    return `polaris-search-answer-action-${position}`;
}

/** A list the palette was handed, back from the joined key its memo is keyed
 *  on. */
function fromKey(key: string): string[] {
    return key ? key.split(",") : [];
}

/** A binding as `aria-keyshortcuts` writes it: Mod is Control on one keyboard
 *  and Meta on another, so it is both. */
function ariaShortcut(binding: string): string {
    const parts = core
        .bindingParts(binding)
        .map((part) => (part.length === 1 ? part.toUpperCase() : part));
    if (!parts.includes("Mod")) return parts.join("+");
    return ["Control", "Meta"]
        .map((modifier) => parts.map((part) => (part === "Mod" ? modifier : part)).join("+"))
        .join(" ");
}

export function CommandPalette({
    isAdmin = false,
    appIds,
    held = [],
    installed = [],
    host
}: {
    isAdmin?: boolean;
    appIds: string[];
    /** The same narrowing the rail is drawn with (see `AppSidebar`), so search
     *  never finds a screen the rail leaves out. */
    held?: string[];
    installed?: string[];
    /** Set where the palette is the whole page (Polaris Desktop's Alt+Space
     *  window, see `/launcher`): no header button, open from the start, the
     *  host's own rows added, and results opened by the host. */
    host?: SearchHost;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const t = useTranslations("components");
    const locale = useLocale();
    const toast = useToast();
    const appUrl = useAppUrl();
    const display = useDisplayFormat();
    const navLabel = useNavLabel();
    const [open, setOpen] = useState(Boolean(host));
    const [hostRows, setHostRows] = useState<HostRow[]>([]);
    /** The number of the host's answer the rows on screen came from, which an action names; null from a host too old to number them. */
    const [hostVersion, setHostVersion] = useState<number | null>(null);
    /** A host row whose actions are listed instead of the results (Raycast's action panel), and the entry the keys are on. */
    const [hostPanel, setHostPanel] = useState<{
        row: HostRow;
        version: number;
        active: number;
    } | null>(null);
    /** The calculator card's action panel (Ctrl+K), and the entry the keys are on. */
    const [calcPanel, setCalcPanel] = useState<number | null>(null);
    /** A page's or a record's actions (Ctrl+K), listed instead of the results: the row and the entry the keys are on. */
    const [rowPanel, setRowPanel] = useState<{ row: Row; active: number } | null>(null);
    /** The row whose alias or hotkey the field is taking, with what the field held before. */
    const [editing, setEditing] = useState<{
        kind: "alias" | "hotkey";
        href: string;
        label: string;
        query: string;
    } | null>(null);
    // A quicklink or a snippet asking for its arguments, one at a time in the field (Raycast's argument fields).
    const [asking, setAsking] = useState<{
        title: string;
        run: (values: Record<string, string>) => void;
        args: core.TemplateArgument[];
        values: Record<string, string>;
        at: number;
        query: string;
    } | null>(null);
    /** Bumped after an action, so the host's rows are asked for again with the change in them. */
    const [hostAsked, setHostAsked] = useState(0);
    /** The host's rows for an empty field, which the next open starts from
     *  instead of growing when they arrive again. */
    const idleHostRowsRef = useRef<HostRow[]>([]);
    /** Each time a host brings the panel back up, which is a fresh open. */
    const [openings, setOpenings] = useState(0);
    /** The scope the panel is to open on, when whatever opened it asked for one. */
    const presetRef = useRef<core.SearchScope | null>(null);
    /** The text the panel is to open with, when whatever opened it asked for some. */
    const presetQueryRef = useRef<string | null>(null);
    const [query, setQuery] = useState("");
    const [scope, setScope] = useState<SearchScopeDefinition | null>(null);
    const [active, setActive] = useState(0);
    const [resources, setResources] = useState<SearchResource[]>(indexCache?.resources ?? []);
    const [loading, setLoading] = useState(false);
    const [hits, setHits] = useState<SearchHit[]>([]);
    /** The Files command's next page, or null when the last one is in. */
    const [fileNext, setFileNext] = useState<number | null>(null);
    const [fileMore, setFileMore] = useState(false);
    const [searching, setSearching] = useState(false);
    /** The chat lock code's length when the reader hid the "Locked chats" entry
     *  (the list then opens by typing the code here); null when they did not,
     *  undefined until asked. */
    const [secretCode, setSecretCode] = useState<number | null | undefined>(undefined);
    const [failure, setFailure] = useState<string | null>(null);
    const [recent, setRecent] = useState<core.RecentSearch[]>([]);
    // The key in force, as this keyboard prints it - corrected after mount, since
    // only the browser knows whether it has a command key.
    const hint = useShortcutHint("general.commandPalette");
    const bindings = core.keysOf(useShortcutBindings(), "general.commandPalette");
    const listRef = useRef<HTMLDivElement>(null);
    const fieldRef = useRef<HTMLInputElement>(null);
    // Set when a result is opened, so closing does not also file the query that
    // found it - the destination is the better memory of the two.
    const openedRef = useRef(false);

    /** Open a Polaris address: here, or in the host's own window. */
    const navigate = useCallback(
        (href: string) => (host ? host.navigate(href) : router.push(href)),
        [host, router]
    );

    /** Polar is one of this person's apps: Quick AI is offered (the route asks again). */
    const polarOn = appIds.includes("polar");
    const launcherItems = useLauncherItems(open);
    const items = launcherItems.items;
    const quicklinks = useQuicklinks(open).quicklinks;
    const snippets = useSnippets(open).snippets;
    // The desktop holds the per-row keys system-wide; a desktop that predates it has no `hotkeys`.
    const hotkeyList = useMemo(
        () =>
            items
                .filter((item) => item.hotkey)
                .map((item) => ({ binding: item.hotkey!, href: item.href })),
        [items]
    );
    const hotkeyKey = JSON.stringify(hotkeyList);
    useEffect(() => {
        if (host?.hotkeys) void host.hotkeys(hotkeyList);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the list's contents
    }, [host, hotkeyKey]);
    const quick = useQuickAi(
        useMemo(
            () => ({
                paste: host?.paste,
                navigate: (href: string) => {
                    openedRef.current = true;
                    navigate(href);
                    setOpen(false);
                },
                notify: (title: string) => toast.show({ key: "search-quick-ai", title })
            }),
            [host, navigate, toast]
        )
    );
    // Comet's Emoji & Symbols command, drawn in this panel in place of the results.
    const emoji = emojiView.useEmojiSymbols(
        query,
        useMemo(
            () => ({
                paste: host?.paste,
                notify: (title: string) => toast.show({ key: "search-emoji", title }),
                locale
            }),
            [host, toast, locale]
        )
    );
    const emojiActive = emoji.active;
    const emojiEscape = emoji.escape;
    const emojiExitRef = useRef(emoji.exit);
    emojiExitRef.current = emoji.exit;
    useEffect(() => {
        if (!open) emojiExitRef.current();
    }, [open]);
    // Escape inside the command closes its actions, then clears the search,
    // then goes back to the root search; it never closes the panel.
    useEffect(() => {
        if (!open || !emojiActive) return;
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            emojiEscape(() => setQuery(""));
            fieldRef.current?.focus();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, emojiActive, emojiEscape]);

    const quickActive = quick.active;
    const quickEscape = quick.escape;
    const quickResetRef = useRef(quick.reset);
    quickResetRef.current = quick.reset;
    // A closed panel ends the conversation, and the answer being written with
    // it. On the change only, so a re-render while closed never resets again.
    useEffect(() => {
        if (!open) quickResetRef.current();
    }, [open]);
    // Escape inside Quick AI stops the answer, then goes back to the search,
    // as Raycast's does; it never closes the panel. Taken before the dialog's
    // own Escape (a capture listener on the document) can see it.
    useEffect(() => {
        if (!open || !quickActive) return;
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            quickEscape();
            fieldRef.current?.focus();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, quickActive, quickEscape]);

    // Escape in a row's actions closes them, not the panel: taken before the
    // dialog's own Escape (a capture listener) can see it, as Quick AI's is.
    const rowPanelOpen = rowPanel !== null;
    useEffect(() => {
        if (!open || !rowPanelOpen) return;
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setRowPanel(null);
            fieldRef.current?.focus();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, rowPanelOpen]);

    /** Ask what was typed, here in the panel. */
    function startQuick(question: string): void {
        if (!question.trim()) return;
        setHostPanel(null);
        quick.ask(question);
        setQuery("");
        fieldRef.current?.focus();
    }

    // The host brings the panel back up; each time is a fresh open.
    useEffect(() => {
        host?.onOpened((typed) => {
            presetRef.current = null;
            presetQueryRef.current = typed ? requestedText(typed) : null;
            setOpen(true);
            setOpenings((count) => count + 1);
        });
        // Put away by the host itself (its window lost focus): closed here too,
        // so the next open is a fresh one. A host too old to say leaves it open,
        // and the open below still hands the field the keys.
        host?.onHidden?.(() => {
            setSecretCode(undefined);
            setOpen(false);
        });
    }, [host]);

    // Each open in a host's window gives the field the keys once it has drawn:
    // the window is shown and focused by the host, and the page cannot rely on
    // a field mounted earlier, or on an autofocus that ran while it was hidden.
    useEffect(() => {
        if (!host || !open) return;
        const focusField = () => {
            const field = fieldRef.current;
            if (field && document.activeElement !== field) field.focus({ preventScroll: true });
        };
        const frame = requestAnimationFrame(focusField);
        // Activated later than it was shown (the foreground lock let go).
        window.addEventListener("focus", focusField);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("focus", focusField);
        };
    }, [host, open, openings]);

    // Closed, by any route - Escape, a result, a clock command: the host
    // puts its window away.
    useEffect(() => {
        if (host && !open) host.close();
    }, [host, open]);

    useEffect(() => {
        // The host holds the key system-wide; the page must not toggle on it too.
        if (host) return;
        function onKeyDown(event: KeyboardEvent) {
            if (!shortcutPressed(event, "general.commandPalette")) return;
            // Option+Space in a Mac's text field is a non-breaking space being typed.
            const pressed = core.bindingOfEvent(event);
            const where = { editable: core.isEditableTarget(event.target), apple: applePlatform() };
            if (pressed && !core.launcherPressAllowed(pressed, where)) return;
            // Browsers put Ctrl+K on the address bar and Windows puts Alt+Space on the
            // window menu; the dashboard claims both here (see core `launcher.ts`).
            event.preventDefault();
            // Inside Chat it is Chat's quick switcher, as it is in every chat app;
            // Backspace on the empty field widens it to everything again.
            const chat = pathname.startsWith("/chat");
            const toggle = () => {
                presetRef.current = chat ? "chat" : null;
                setOpen((value) => {
                    // Closing uses no preset, and must not leave one for the next open.
                    if (value) presetRef.current = null;
                    return !value;
                });
            };
            // In the desktop app it is the app's launcher, the same window as its
            // global key; an open panel is still closed by the key that opened it.
            if (chat || open) toggle();
            else openDesktopLauncher(null, toggle);
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [pathname, host, open]);

    // Opened from a field somewhere else on the page, already narrowed.
    useEffect(() => {
        function onOpenRequest(event: Event) {
            const wanted = requestedScope(event);
            const typed = requestedQuery(event);
            const openHere = () => {
                presetRef.current = wanted;
                presetQueryRef.current = typed;
                // Already open: the reset below does not run again, so narrow here.
                setScope(wanted ? searchScope(wanted) : null);
                if (typed) setQuery(typed);
                setActive(0);
                setOpen(true);
            };
            // A scope (Chat's own field) is this panel's; the launcher has none.
            if (wanted) openHere();
            else openDesktopLauncher(typed, openHere);
        }
        window.addEventListener(OPEN_SEARCH_EVENT, onOpenRequest);
        return () => window.removeEventListener(OPEN_SEARCH_EVENT, onOpenRequest);
    }, []);

    const loadResources = useCallback(() => {
        const cached = indexCache;
        if (cached) {
            // What was loaded before paints now, whatever its age.
            setResources(cached.resources);
            if (Date.now() - cached.at < INDEX_TTL_MS || indexRevalidating) return;
            // Stale: asked again behind the panel, after it has appeared, and
            // drawn only if it changed - no spinner and no jump for a list
            // that is already on screen.
            indexRevalidating = true;
            setTimeout(() => {
                void fetch("/api/search", { cache: "no-store" })
                    .then((response) => (response.ok ? response.json() : null))
                    .then((body: { resources?: SearchResource[] } | null) => {
                        if (!body) return;
                        const list = body.resources ?? [];
                        const known = indexCache?.resources ?? [];
                        indexCache = { at: Date.now(), resources: list };
                        if (!sameResources(known, list)) setResources(list);
                    })
                    .catch(() => undefined)
                    .finally(() => {
                        indexRevalidating = false;
                    });
            }, INDEX_REVALIDATE_DELAY_MS);
            return;
        }
        setLoading(true);
        void fetch("/api/search", { cache: "no-store" })
            .then((response) => (response.ok ? response.json() : { resources: [] }))
            .then((body: { resources?: SearchResource[] }) => {
                const list = body.resources ?? [];
                indexCache = { at: Date.now(), resources: list };
                setResources(list);
            })
            .catch(() => undefined)
            .finally(() => setLoading(false));
    }, []);

    useEffect(() => {
        if (!open) return;
        setQuery(presetQueryRef.current ?? "");
        presetQueryRef.current = null;
        setScope(presetRef.current ? searchScope(presetRef.current) : null);
        presetRef.current = null;
        setActive(0);
        setHits([]);
        setFailure(null);
        openedRef.current = false;
        loadResources();
        // What this browser remembers paints now; what the account remembers is
        // merged into it when it arrives.
        setRecent(recentStore.readRecentSearches());
        void polls
            .recentSearches()
            .then((body) => setRecent(recentStore.mergeIntoStore(body.recent)))
            .catch(() => undefined);
    }, [open, loadResources, openings]);

    const trimmed = query.trim();

    function remember(input: core.RecentSearchInput): void {
        setRecent(recentStore.rememberSearch(input));
        // The account's copy is best-effort: the browser already has it.
        void recordSearchAction(input).catch(() => undefined);
    }

    function forget(entry: core.RecentSearch): void {
        const key = core.recentSearchKey(entry);
        setRecent(recentStore.forgetRecentSearch(key));
        void forgetSearchAction({ key }).catch(() => undefined);
    }

    function forgetAll(): void {
        recentStore.clearRecentSearches();
        setRecent([]);
        void clearSearchHistoryAction().catch(() => undefined);
    }

    /**
     * A scoped search that found something is worth remembering as a search, but
     * only when it was not the way to something better: a result that was opened
     * is remembered instead, and remembering both would say the same thing twice.
     *
     * What counts as "found something" is the rows the panel drew, not the rows
     * that came back from the server - otherwise "/services storefront" would be
     * forgotten and "/tasks storefront" remembered, which is a distinction only the
     * implementation can see.
     */
    function onOpenChange(next: boolean): void {
        if (
            !next &&
            scope &&
            trimmed.length > 1 &&
            !openedRef.current &&
            answers > 0 &&
            !codeShaped
        ) {
            remember({ kind: "query", scope: scope.id, term: trimmed, label: trimmed, href: null });
        }
        // Asked again next time: the reader may change the setting in between.
        if (!next) setSecretCode(undefined);
        if (!next) setHostPanel(null);
        if (!next) setRowPanel(null);
        setOpen(next);
    }

    /** Typing, with the command taken off the front once it is complete. */
    function onFieldChange(value: string): void {
        // A follow-up being typed is a question, never a command.
        if (quick.active) {
            setQuery(value);
            return;
        }
        if (!scope) {
            const command = detectCommand(value);
            if (command && scopeOffered(command.scope, appIds)) {
                setScope(command.scope);
                setQuery(command.term);
                setActive(0);
                return;
            }
        }
        setHostPanel(null);
        setRowPanel(null);
        setQuery(value);
        setActive(0);
    }

    function clearScope(): void {
        setScope(null);
        setHits([]);
        setFailure(null);
        setActive(0);
        fieldRef.current?.focus();
    }

    const chatScope = scope !== null && core.isChatSearchScope(scope.id);
    // Asked once per page, the first time a Chat search is open: whether the
    // reader hid the "Locked chats" entry, so a code typed here opens them.
    useEffect(() => {
        if (!open || !chatScope || secretCode !== undefined) return;
        let live = true;
        searchLockAction()
            .then((length) => live && setSecretCode(typeof length === "number" ? length : null))
            // A server without the setting, or an account without Chat: no code.
            .catch(() => live && setSecretCode(null));
        return () => {
            live = false;
        };
    }, [open, chatScope, secretCode]);

    // A number that could be the code (or the start of it) is never sent as a
    // search, where it would sit in an address and the server's logs; until the
    // answer above is in, every number waits.
    const codeShaped =
        chatScope &&
        /^\d+$/.test(trimmed) &&
        (secretCode === undefined ||
            (typeof secretCode === "number" && maybeLockCode(trimmed, secretCode)));

    // The whole code: tried once against the server, which counts the guess. A
    // wrong one shows nothing, the same as a number nobody searched for.
    useEffect(() => {
        if (!open || !codeShaped || typeof secretCode !== "number") return;
        if (trimmed.length !== secretCode) return;
        let live = true;
        const code = trimmed;
        openLockedChatsAction({ code })
            .then((result) => {
                if (!live || result.error || !result.proofs) return;
                keepUnlockProofs(result.proofs);
                setQuery("");
                setSecretCode(undefined);
                setOpen(false);
                revealLockedChats();
                if (!pathname.startsWith("/chat") || host) navigate("/chat");
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [open, codeShaped, secretCode, trimmed, pathname, navigate, host]);

    // What only the host can find (programs, the clipboard, the web), for the
    // same text, beside the palette's own rows. Never inside a command.
    useEffect(() => {
        if (!host || scope) {
            setHostRows([]);
            setHostVersion(null);
            return;
        }
        if (!open) {
            // The next open starts from the rows it will be answered with.
            setHostRows(idleHostRowsRef.current);
            return;
        }
        let live = true;
        void host
            .query(trimmed)
            .then((raw) => {
                if (!live) return;
                const found = readHostRows(raw);
                if (!trimmed) idleHostRowsRef.current = found;
                setHostRows(found);
                setHostVersion(readHostVersion(raw));
            })
            .catch(() => {
                if (live) setHostRows([]);
            });
        return () => {
            live = false;
        };
    }, [host, open, scope, trimmed, hostAsked]);

    // One scoped search per pause, dropped if the field moves on before it lands.
    useEffect(() => {
        if (!open || !scope || scope.resourceKind) return;
        const term = trimmed;
        if (codeShaped) {
            setHits([]);
            setFailure(null);
            setSearching(false);
            return;
        }
        const files = scope.id === "files";
        if (files && !term) {
            // Every drive walked for nothing typed is a lot of work to list
            // everything; the field asks for a name instead.
            setHits([]);
            setFileNext(null);
            setFailure(null);
            setSearching(false);
            return;
        }
        const key = `${scope.id}:${term.toLowerCase()}`;
        const cached = lookupCache.get(key);
        if (cached && Date.now() - cached.at < LOOKUP_TTL_MS) {
            setHits(cached.hits);
            setFileNext(cached.next ?? null);
            setFailure(null);
            setSearching(false);
            return;
        }

        const controller = new AbortController();
        setSearching(true);
        const timer = setTimeout(
            () => {
                // Sealed messages are matched on this device; the server holds no words
                // for them. Loaded only with sealed chat on, for a scope that lists
                // messages, with words typed.
                const sealed: Promise<SealedLookup | null> =
                    term && (scope.id === "messages" || scope.id === "chat") && sealedChatActive()
                        ? import("@/lib/search/sealed-lookup")
                              .then(async (lookup) => ({
                                  lookup,
                                  hits: await lookup.sealedLookupHits(scope.id, term, t)
                              }))
                              .catch((caught: unknown) => {
                                  console.warn(
                                      "polaris: sealed messages were left out of this search:",
                                      caught
                                  );
                                  return null;
                              })
                        : Promise.resolve(null);
                const address = files
                    ? `/api/search/files?q=${encodeURIComponent(term)}`
                    : `/api/search/lookup?scope=${scope.id}&q=${encodeURIComponent(term)}`;
                void fetch(address, {
                    cache: "no-store",
                    signal: controller.signal
                })
                    .then(async (response) => {
                        const body: {
                            hits?: (SearchHit | FileHit)[];
                            next?: number | null;
                            error?: string;
                        } = await response.json();
                        if (!response.ok)
                            throw new Error(body.error ?? "That search could not be run");
                        const extra = await sealed;
                        const page = files
                            ? ((body.hits as FileHit[] | undefined) ?? []).map(fileToHit)
                            : ((body.hits ?? []) as SearchHit[]);
                        const found = extra
                            ? extra.lookup.withSealedHits(scope.id, page, extra.hits)
                            : page;
                        if (controller.signal.aborted) return;
                        const next = files ? (body.next ?? null) : null;
                        rememberLookup(key, found, next);
                        setHits(found);
                        setFileNext(next);
                        setFailure(null);
                    })
                    .catch((caught: unknown) => {
                        // An aborted request is the next keystroke, not a failure.
                        if (caught instanceof DOMException && caught.name === "AbortError") return;
                        console.error(caught);
                        setHits([]);
                        setFailure(t("search.failed"));
                    })
                    .finally(() => {
                        if (!controller.signal.aborted) setSearching(false);
                    });
            },
            // Opening a command asks straight away: it is one deliberate query,
            // and waiting on it would only make the panel feel slow.
            term ? LOOKUP_DEBOUNCE_MS : 0
        );

        return () => {
            clearTimeout(timer);
            controller.abort();
            // An aborted request never reaches its `finally`, so without this a
            // command dropped mid-debounce - backspaced out of, or closed -
            // leaves the spinner turning over a panel that is waiting for
            // nothing.
            setSearching(false);
        };
    }, [open, scope, trimmed, codeShaped]);

    /** The Files command's next page, appended under what is already listed. */
    const loadMoreFiles = useCallback(() => {
        if (scope?.id !== "files" || fileNext === null || fileMore || searching) return;
        const term = trimmed;
        const key = `files:${term.toLowerCase()}`;
        setFileMore(true);
        fetch(`/api/search/files?q=${encodeURIComponent(term)}&cursor=${fileNext}`, {
            cache: "no-store"
        })
            .then(async (response) => {
                const body: { hits?: FileHit[]; next?: number | null } = await response.json();
                if (!response.ok) throw new Error("page failed");
                setHits((current) => {
                    const seen = new Set(current.map((hit) => hit.id));
                    const merged = [
                        ...current,
                        ...(body.hits ?? []).map(fileToHit).filter((hit) => !seen.has(hit.id))
                    ];
                    rememberLookup(key, merged, body.next ?? null);
                    return merged;
                });
                setFileNext(body.next ?? null);
            })
            .catch((caught: unknown) => {
                console.error(caught);
                setFileNext(null);
            })
            .finally(() => setFileMore(false));
    }, [scope, fileNext, fileMore, searching, trimmed]);

    // Keyed on the joined ids: the array is rebuilt on every render of the layout
    // above, so identity alone would rebuild the index for nothing.
    const appKey = appIds.join(",");
    const heldKey = held.join(",");
    const installedKey = installed.join(",");
    const desktop = useDesktopAppSettings();
    const phone = usePhoneAppSettings();
    const navigation = useMemo(
        () =>
            navigationEntries(isAdmin, fromKey(appKey), {
                held: fromKey(heldKey),
                installed: fromKey(installedKey),
                desktop,
                phone
            }),
        [isAdmin, appKey, heldKey, installedKey, desktop, phone]
    );

    // "Take the tour of Chat": found by typing, never listed in the empty map.
    const reachable = useMemo(() => new Set(navigation.map((entry) => entry.href)), [navigation]);
    const tTours = useTranslations("tours");
    const tourRows = useTourEntries(reachable);
    const tours = useMemo<CommandEntry[]>(
        () =>
            tourRows.map(({ tour, label, href }) => ({
                id: `tour:${tour.id}`,
                label,
                group: tTours("list.title"),
                href,
                icon: Compass,
                keywords: [tTours("menu"), "tour", "guide"]
            })),
        [tourRows, tTours]
    );

    // Device plugins on this computer, from the desktop app; the catalog alone in a browser.
    const pluginRows = usePluginEntries(open, host);
    const plugins = useMemo(
        () => pluginRows.filter((entry) => !reachable.has(entry.href)),
        [pluginRows, reachable]
    );

    /** What fuse matches against: everything, or one scope's slice of the index. */
    const pool = useMemo(() => {
        if (!scope) return [...navigation, ...tours, ...plugins, ...resourceEntries(resources)];
        if (!scope.resourceKind) return [];
        return resourceEntries(
            resources.filter((resource) => resource.kind === scope.resourceKind)
        );
    }, [scope, navigation, tours, plugins, resources]);

    const suggestions = useMemo(
        () =>
            scope
                ? []
                : commandSuggestions(query).filter((command) => scopeOffered(command, appIds)),
        [scope, query, appIds]
    );

    // "timer 10m", "alarm 7:30", "stopwatch": answered by the installed app that
    // declares the clock parser (`polaris.integrations.launcherParsers`), for
    // whoever can open it. Read here to offer the row; its route reads it again.
    // Looked up on every render, not memoized: the registration can land after
    // this first renders (the layout's registrar sits below the chrome).
    const clockParser =
        launcherParsersOf("clock").find((parser) => fromKey(appKey).includes(parser.app)) ?? null;
    const clockPost = clockParser?.post ?? null;
    const clockCommand = useMemo(
        () => (scope || !clockPost ? null : core.parseClockCommand(query)),
        [scope, query, clockPost]
    );

    // "2 * (3 + 4)", "539€ + 21%", "5 km in mi", "time in tokyo": answered as it
    // is typed, and Enter puts the answer in place. Never inside a command, where
    // what is typed is a search of that one thing.
    const readerZone =
        display.preferences.timeZone && display.preferences.timeZone !== core.AUTOMATIC_TIME_ZONE
            ? display.preferences.timeZone
            : undefined;
    const [wantsRates, setWantsRates] = useState(false);
    const rates = useCurrencyRates(wantsRates);
    const calculation = useMemo(
        () =>
            scope
                ? null
                : core.calculation(query, {
                      locale,
                      numberLocale: display.numberLocale,
                      now: Date.now(),
                      timeZone: readerZone,
                      rates
                  }),
        [scope, query, locale, display.numberLocale, readerZone, rates]
    );
    // Rates are asked for once money is typed, never for a search without it.
    useEffect(() => {
        if (calculation !== null && (calculation.currency !== null || calculation.unavailable))
            setWantsRates(true);
    }, [calculation]);
    // The card's two sides, worked out once per answer.
    const calculationView = useMemo(
        () =>
            calculation === null
                ? null
                : calculationCardView(calculation, trimmed, {
                      locale,
                      numberLocale: display.numberLocale,
                      now: Date.now(),
                      readerZone,
                      t
                  }),
        [calculation, trimmed, locale, display.numberLocale, readerZone, t]
    );

    /** Earlier searches, narrowed to the command in hand and to what is typed. */
    const recentRows = useMemo(() => {
        const matching = recent.filter((entry) => {
            if (scope && entry.scope !== scope.id) return false;
            if (!trimmed) return true;
            return entry.label.toLowerCase().includes(trimmed.toLowerCase());
        });
        return trimmed ? matching.slice(0, MAX_RECENT_SUGGESTIONS) : matching;
    }, [recent, scope, trimmed]);

    const emojiCommandWords = `${t("search.emoji.command")} ${t("search.emoji.keywords")} ${EMOJI_COMMAND_WORDS}`;
    const rows = useMemo(() => {
        const commands: Row[] = suggestions.map((definition) => ({
            kind: "command",
            id: `command:${definition.id}`,
            group: t("search.commands"),
            scope: definition
        }));

        // Halfway through writing a command, the commands are the answer: fuzzy
        // matches for the slash and the letters typed so far are only noise.
        const writingCommand = !scope && query.trimStart().startsWith("/");
        const found: Row[] = [];
        if (!writingCommand) {
            if (scope && !scope.resourceKind) {
                // All of Chat at once is four kinds of answer, each under its own
                // heading; one scope is one heading.
                const mixed = scope.id === "chat";
                for (const hit of hits) {
                    found.push({
                        kind: "hit",
                        id: `hit:${hit.scope}:${hit.id}`,
                        group: scopeWords(t, mixed ? hit.scope : scope.id).label,
                        hit
                    });
                }
            } else {
                // With nothing typed and no command, the panel is a map of the
                // dashboard rather than a ranking, so the pages are listed as
                // their apps order them.
                const matches = trimmed
                    ? core.searchItems(pool, trimmed, COMMAND_ENTRY_FIELDS, { limit: MAX_RESULTS })
                    : pool;
                const shown = trimmed || scope ? matches : navigation;
                for (const entry of shown.slice(0, MAX_RESULTS)) {
                    found.push({
                        kind: "entry",
                        id: `entry:${entry.id}`,
                        group: scope ? scopeWords(t, scope.id).label : navLabel(entry.group),
                        entry
                    });
                }
            }
        }

        // A search that already found the thing does not also need to remember
        // it: the live row is the same row, with the state it has now.
        const live = new Set(
            found.map((row) =>
                row.kind === "hit" ? row.hit.href : row.kind === "entry" ? row.entry.href : ""
            )
        );
        const remembered: Row[] = recentRows
            .filter((entry) => !entry.href || !live.has(entry.href))
            .map((entry) => ({
                kind: "recent",
                id: `recent:${core.recentSearchKey(entry)}`,
                group: t("search.recent"),
                entry
            }));

        const clock: Row[] = clockCommand
            ? [
                  {
                      kind: "clock",
                      id: `clock:${clockCommand.kind}`,
                      group: t("search.actions"),
                      command: clockCommand
                  }
              ]
            : [];

        const sum: Row[] =
            calculation === null
                ? []
                : [
                      {
                          kind: "calculation",
                          id: "calculation",
                          group: t("search.calculator"),
                          value: calculation
                      }
                  ];

        // Something that works out as a sum was typed as one: its answer leads,
        // whatever else the search turns up for the same characters.
        // A sum is already the palette's own; the host's copy of it would say it twice.
        const hosted: Row[] = hostRows
            .filter((row) => !(row.kind === "answer" && calculation !== null))
            // Asked here instead (Quick AI): the host's row only opened Polar.
            .filter((row) => !(row.kind === "polar" && polarOn))
            .map((row) => ({
                kind: "host",
                id: `host:${row.id}`,
                group: hostGroup(t, row.kind),
                row
            }));

        // An address typed whole leads: Enter opens it. A host opens it
        // itself (a desktop window cannot open a tab), so its row is used and
        // this page only offers its own where there is no host.
        const typed = core.typedUrl(trimmed);
        const hostLinks = hosted.filter((row) => row.kind === "host" && row.row.kind === "url");
        const links: Row[] = host
            ? hostLinks
            : typed && !scope
              ? [{ kind: "link", id: "link", group: hostGroup(t, "url"), link: typed }]
              : [];
        const others = hosted.filter((row) => !hostLinks.includes(row));

        // "table 4": an app's command that takes a value leads, under the app's name.
        const opened: Row[] = scope
            ? []
            : launcherCommandEntries(trimmed, navigation, CornerDownRight).map((entry) => ({
                  kind: "entry",
                  id: `entry:${entry.id}`,
                  group: entry.group,
                  entry
              }));

        // What the text names comes first - an app, a game, a file, a command -
        // then the web, as in Raycast's root search. Typing "fortnite" means
        // open Fortnite; Tab asks Polar from anywhere in the list (the hint in
        // the field). Under a calculator answer the web searches are Raycast's
        // fallback commands: 'Use "12pm in london" with...'.
        const web = others
            .filter((row) => row.kind === "host" && row.row.kind === "web")
            .map((row) =>
                calculation !== null
                    ? { ...row, group: t("search.card.useWith", { query: trimmed }) }
                    : row
            );
        const named = others.filter((row) => !(row.kind === "host" && row.row.kind === "web"));
        // Comet's own commands, found by name in every language the dashboard has.
        const tools: Row[] =
            !scope &&
            trimmed &&
            !writingCommand &&
            core.searchItems([emojiCommandWords], trimmed, [{ text: (words: string) => words }])
                .length > 0
                ? [{ kind: "emoji", id: "emoji", group: t("search.commands") }]
                : [];
        // Raycast's favorites on top of an empty search, and an alias typed
        // whole (or begun) above any ranking.
        const pinnedItems =
            !scope && !trimmed
                ? core.launcherFavorites(items)
                : !scope && trimmed
                  ? core.launcherAliasMatches(items, trimmed)
                  : [];
        const pinned: Row[] = pinnedItems.map((item) => ({
            kind: "entry",
            id: `pinned:${item.href}`,
            group: trimmed ? t("search.items.aliasGroup") : t("search.items.favorites"),
            entry: {
                id: `pinned:${item.href}`,
                label: item.label,
                group: "",
                href: item.href,
                icon: trimmed ? Tag : Star,
                context: item.alias ?? undefined
            }
        }));
        // A quicklink named or aliased, with what follows the name as its first argument.
        const linked: Row[] =
            !scope && trimmed
                ? core.matchQuicklinks(quicklinks, trimmed).map((match) => ({
                      kind: "quicklink",
                      id: `quicklink:${match.quicklink.id}`,
                      group: t("search.quicklinks.group"),
                      quicklink: match.quicklink,
                      rest: match.rest
                  }))
                : [];
        const written: Row[] =
            !scope && trimmed
                ? core.matchSnippets(snippets, trimmed).map((snippet) => ({
                      kind: "snippet",
                      id: `snippet:${snippet.id}`,
                      group: t("search.snippets.group"),
                      snippet
                  }))
                : [];
        const pinnedHrefs = new Set(pinnedItems.map((item) => item.href));
        const unpinned = (row: Row) =>
            !(row.kind === "recent" && row.entry.href && pinnedHrefs.has(row.entry.href)) &&
            !(row.kind === "entry" && !trimmed && pinnedHrefs.has(row.entry.href));
        // Polaris's own results and the host's (a program on this computer, a
        // system command) are one list, ranked by how their names answer the
        // text: "discord" opens the Discord app before a page that only
        // mentions Discord in its keywords (BUG-0288). An answer the host
        // worked out still leads them; Polar and the clipboard follow. A scoped
        // search keeps the order its own lookup gave.
        const results = named.filter(
            (row) => row.kind === "host" && HOST_RESULT_KINDS.has(row.row.kind)
        );
        const hostAnswers = named.filter((row) => row.kind === "host" && row.row.kind === "answer");
        const afterResults = named.filter(
            (row) => !results.includes(row) && !hostAnswers.includes(row)
        );
        const ranked = scope
            ? [...found.filter(unpinned), ...results]
            : byNameMatch([...found.filter(unpinned), ...results], trimmed, rowName);
        return [
            ...pinned,
            ...linked,
            ...written,
            ...links,
            ...sum,
            ...clock,
            ...opened,
            ...tools,
            ...remembered.filter(unpinned),
            ...commands,
            ...hostAnswers,
            ...ranked,
            ...afterResults,
            ...web
        ];
    }, [
        host,
        hostRows,
        calculation,
        recentRows,
        suggestions,
        scope,
        hits,
        trimmed,
        query,
        pool,
        navigation,
        t,
        navLabel,
        emojiCommandWords,
        clockCommand,
        polarOn,
        items,
        quicklinks,
        snippets
    ]);
    // A new answer, or none, closes the answer's action panel.
    useEffect(() => setCalcPanel(null), [calculation]);
    // Escape closes the answer's actions, not the panel: taken before the
    // dialog's own Escape (a capture listener on the document) can see it.
    const calcPanelOpen = calcPanel !== null;
    useEffect(() => {
        if (!open || !calcPanelOpen) return;
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setCalcPanel(null);
            fieldRef.current?.focus();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, calcPanelOpen]);

    const groups = useMemo(() => groupRows(rows, (row) => row.group), [rows]);
    /** Rows that are an answer rather than a memory or a command. */
    const answers = useMemo(
        () => rows.filter((row) => row.kind === "hit" || row.kind === "entry").length,
        [rows]
    );

    // The highlight belongs to a row, not to a position. Results stream in and
    // re-sort the list under the reader; the row they saw highlighted stays
    // highlighted wherever it lands, so Enter runs what was on screen. A new
    // query or scope starts over at the top instead.
    const pinRef = useRef<{ id: string | null; rows: Row[]; key: string }>({
        id: null,
        rows,
        key: ""
    });
    useLayoutEffect(() => {
        const pin = pinRef.current;
        const key = `${scope?.id ?? ""}:${query}`;
        const at =
            pin.rows !== rows && pin.key === key && pin.id
                ? rows.findIndex((row) => row.id === pin.id)
                : -1;
        if (at >= 0 && at !== active) {
            setActive(at);
            pinRef.current = { ...pin, rows };
            return;
        }
        pinRef.current = { id: rows[active]?.id ?? null, rows, key };
    }, [rows, active, scope, query]);

    // A shorter result list must not leave the highlight past its end.
    useEffect(() => {
        setActive((current) => (current < rows.length ? current : 0));
    }, [rows.length]);

    useEffect(() => {
        listRef.current
            ?.querySelector('[data-active="true"]')
            ?.scrollIntoView({ block: "nearest" });
    }, [active, rows]);

    /** Start what a typed clock command says, and say so - or why it could not. */
    function runClock(command: core.ClockCommand): void {
        if (!clockParser) return;
        openedRef.current = true;
        setOpen(false);
        // The zone this person reads times in: their choice, else this device's.
        const chosen = display.preferences.timeZone;
        const zone =
            chosen && chosen !== core.AUTOMATIC_TIME_ZONE
                ? chosen
                : Intl.DateTimeFormat().resolvedOptions().timeZone;
        void fetch(clockParser.post, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ command: trimmed, zone })
        })
            .then(async (response) => {
                const body = (await response.json().catch(() => ({}))) as { error?: string };
                if (!response.ok) throw new Error(body.error || t("search.clock.failed"));
                // The header's indicator and any open Time screen read again.
                dropSnapshots(core.CLOCK_SNAPSHOT_KEY);
                window.dispatchEvent(new CustomEvent(core.CLOCK_CHANGED_EVENT));
                if (typeof BroadcastChannel !== "undefined") {
                    const channel = new BroadcastChannel(core.CLOCK_CHANNEL);
                    channel.postMessage("changed");
                    channel.close();
                }
                const href = clockParser.opens[command.kind];
                toast.show({
                    key: "search-clock",
                    title: t("search.clock.done"),
                    body: clockCommandText(command, t, locale),
                    onPress: () => navigate(href)
                });
            })
            .catch((caught: unknown) =>
                toast.show({
                    key: "search-clock",
                    title:
                        caught instanceof Error && caught.message
                            ? caught.message
                            : t("search.clock.failed")
                })
            );
    }

    /** The answer takes the place of the sum, caret at the end, to go on working
     *  with it. The field keeps focus, so a phone keeps its keyboard up. */
    function applyCalculation(result: core.Calculation): void {
        // Nothing to go on working with: a missing rate, or a moment, which is copied instead.
        if (result.unavailable || result.time) return;
        // Money stays money, so "652.19 EUR - 10%" goes on in euros; "3.1 mi" stays miles.
        const digits = core.calculationCopy(result, locale);
        const text = result.currency === null ? digits : `${digits} ${result.currency}`;
        setQuery(text);
        setActive(0);
        const field = fieldRef.current;
        field?.focus();
        requestAnimationFrame(() => field?.setSelectionRange(text.length, text.length));
    }

    /** Put the answer on the clipboard, and say so - or that it could not be. The
     *  panel stays open: copying is a side step, not the end of the sum. */
    function copyCalculation(result: core.Calculation, withQuestion = false): void {
        const answerText = core.calculationCopy(result, locale);
        if (!answerText) return;
        // Raycast's "Copy Question and Answer": "5 km in mi = 3.11 mi".
        const text = withQuestion
            ? `${trimmed} = ${core.formatCalculation(result, locale, display.numberLocale)}`
            : answerText;
        // A copied answer joins the recent searches, with its result, so it can
        // be found again and worked out anew (Raycast's calculator history).
        if (trimmed) {
            remember({
                kind: "query",
                scope: null,
                term: trimmed.slice(0, core.SEARCH_TERM_MAX),
                label: `${trimmed} = ${core.formatCalculation(result, locale, display.numberLocale)}`.slice(
                    0,
                    200
                ),
                href: null
            });
        }
        void writeClipboardText(text)
            .then(() =>
                toast.show({
                    key: "search-calculation",
                    title: t("search.calculationCopied", { value: text })
                })
            )
            .catch(() =>
                toast.show({ key: "search-calculation", title: t("search.calculationCopyFailed") })
            );
    }

    function go(row: Row | undefined): void {
        if (!row) return;
        if (row.kind === "calculation") {
            // Enter copies the answer (Raycast's "Copy Answer"); Ctrl+Enter and
            // the action panel put it in the search to go on working with it.
            copyCalculation(row.value);
            return;
        }
        if (row.kind === "clock") {
            runClock(row.command);
            return;
        }
        if (row.kind === "host") {
            openedRef.current = true;
            host?.run(row.row.id);
            setOpen(false);
            return;
        }
        if (row.kind === "quicklink") {
            runQuicklink(row.quicklink, row.rest);
            return;
        }
        if (row.kind === "snippet") {
            askThen(
                row.snippet.name,
                row.snippet.text,
                "",
                (values) => void insertSnippet(row.snippet, values)
            );
            return;
        }
        if (row.kind === "link") {
            // Only http, https or mailto reach here (`core.typedUrl`).
            openedRef.current = true;
            window.open(row.link.url, "_blank", "noopener");
            setOpen(false);
            return;
        }
        if (row.kind === "emoji") {
            setHostPanel(null);
            setCalcPanel(null);
            emoji.open();
            setQuery("");
            fieldRef.current?.focus();
            return;
        }
        if (row.kind === "command") {
            setScope(row.scope);
            setQuery("");
            setActive(0);
            fieldRef.current?.focus();
            return;
        }

        if (row.kind === "hit" && row.hit.file && row.hit.file.kind === "file" && !host) {
            // A file opens on its own, the way the browser shows it; a folder
            // falls through to Drive at that folder.
            openedRef.current = true;
            remember({
                kind: "result",
                scope: "files",
                term: trimmed,
                label: row.hit.label,
                href: row.hit.href
            });
            window.open(fileOpenUrl(row.hit.file), "_blank", "noopener");
            setOpen(false);
            return;
        }

        if (row.kind === "recent" && !row.entry.href) {
            // A remembered query is put back in the field and run again.
            setScope(row.entry.scope ? searchScope(row.entry.scope) : null);
            setQuery(row.entry.term);
            setActive(0);
            fieldRef.current?.focus();
            return;
        }

        const target =
            row.kind === "hit"
                ? {
                      label: row.hit.label,
                      href: row.hit.href,
                      scope: row.hit.scope as core.SearchScope | null
                  }
                : row.kind === "recent"
                  ? { label: row.entry.label, href: row.entry.href!, scope: row.entry.scope }
                  : { label: row.entry.label, href: row.entry.href, scope: scope?.id ?? null };

        openedRef.current = true;
        remember({
            kind: "result",
            scope: target.scope,
            term: trimmed,
            label: target.label,
            href: target.href
        });
        // Navigate before closing. Closing hands focus back to the trigger, and
        // a push issued in the same tick as that hand-off is dropped when the
        // panel was dismissed from the keyboard - the row opens on a click and
        // does nothing on Enter, which is the sort of bug nobody reports.
        navigate(target.href);
        setOpen(false);
    }

    const activeRow = rows[active];
    /** The Drive file the keys are on, for the detail panel beside the list. */
    const activeFile = activeRow?.kind === "hit" ? (activeRow.hit.file ?? null) : null;

    // The next page of files once the keys come near the end of the list, or
    // the list is scrolled there.
    useEffect(() => {
        if (
            scope?.id === "files" &&
            fileNext !== null &&
            rows.length > 0 &&
            active >= rows.length - 4
        )
            loadMoreFiles();
    }, [scope, fileNext, rows.length, active, loadMoreFiles]);
    useEffect(() => {
        const list = listRef.current;
        if (!list || scope?.id !== "files") return;
        const onScroll = () => {
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 48) loadMoreFiles();
        };
        list.addEventListener("scroll", onScroll, { passive: true });
        return () => list.removeEventListener("scroll", onScroll);
    }, [scope, loadMoreFiles]);
    /** The host row the keys are on, when it has actions the host can do. */
    const actionable =
        host?.act &&
        hostVersion !== null &&
        activeRow?.kind === "host" &&
        activeRow.row.actions?.length
            ? activeRow.row
            : null;
    const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
    /** What Ctrl+K offers on the row the keys are on, when it is a page, an app or a record. */
    const activeRowActions = activeRow ? rowActionsOf(activeRow, Boolean(host), items) : [];
    /** The keys are on the calculator's card. */
    const onCalculation = activeRow?.kind === "calculation";
    /** Tab opens Quick AI: something typed, Polar is this person's, and no command is being spelled out. */
    const quickAiOffered =
        polarOn && Boolean(trimmed) && !scope && suggestions.length === 0 && !emoji.active;

    /** Ctrl+K, or Cmd+K on a Mac: the key Raycast opens a row's actions with. */
    function isActionsKey(event: ReactKeyboardEvent<HTMLInputElement>): boolean {
        return (
            event.key.toLowerCase() === "k" &&
            (mac ? event.metaKey : event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey
        );
    }

    function openHostPanel(): void {
        if (actionable && hostVersion !== null)
            setHostPanel({ row: actionable, version: hostVersion, active: 0 });
        fieldRef.current?.focus();
    }

    function closeHostPanel(): void {
        setHostPanel(null);
        fieldRef.current?.focus();
    }

    function runHostEntry(entry: HostActionEntry): void {
        if (!hostPanel) return;
        const panel = hostPanel;
        setHostPanel(null);
        if (entry === "open") {
            go(rows.find((row) => row.kind === "host" && row.row.id === panel.row.id));
            return;
        }
        // The answer the row was drawn from goes with it, so the host acts on
        // that program even if a newer answer has numbered its rows anew.
        void host?.act?.(panel.row.id, entry, panel.version).then(
            () => setHostAsked((asked) => asked + 1),
            () => undefined
        );
        fieldRef.current?.focus();
    }

    function onHostPanelKeyDown(
        event: ReactKeyboardEvent<HTMLInputElement>,
        panel: { row: HostRow; version: number; active: number }
    ) {
        const entries = hostActionEntries(panel.row);
        const next = stepActive(event.key, panel.active, entries.length);
        if (next !== null) {
            event.preventDefault();
            setHostPanel({ ...panel, active: next });
        } else if (event.key === "Enter") {
            event.preventDefault();
            const entry = entries[panel.active];
            if (entry) runHostEntry(entry);
        } else if (event.key === "Escape" || isActionsKey(event)) {
            // The panel closes, not the palette behind it.
            event.preventDefault();
            event.stopPropagation();
            closeHostPanel();
        }
    }

    /** The answer's actions as offered: nothing to copy without a rate, nothing to work on with a moment. */
    const calcActions = CALCULATION_ACTIONS.filter(
        (action) => !(calculation?.unavailable || (action === "use" && calculation?.time))
    );

    /** Run one of the answer's actions, and close its panel. */
    function runCalculationAction(action: CalculationAction): void {
        setCalcPanel(null);
        fieldRef.current?.focus();
        if (calculation === null) return;
        if (action === "copy") copyCalculation(calculation);
        else if (action === "use") applyCalculation(calculation);
        else copyCalculation(calculation, true);
    }

    function onCalcPanelKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, at: number) {
        const next = stepActive(event.key, at, calcActions.length);
        if (next !== null) {
            event.preventDefault();
            setCalcPanel(next);
        } else if (event.key === "Enter") {
            event.preventDefault();
            const action = calcActions[at];
            if (action) runCalculationAction(action);
        } else if (event.key === "Escape" || isActionsKey(event)) {
            // The panel closes, not the palette behind it.
            event.preventDefault();
            event.stopPropagation();
            setCalcPanel(null);
        }
    }

    /** The link of a row's destination, whole, for the clipboard. */
    function rowTarget(row: Row): { label: string; href: string } | null {
        if (row.kind === "entry") return { label: row.entry.label, href: row.entry.href };
        if (row.kind === "hit") return { label: row.hit.label, href: row.hit.href };
        if (row.kind === "recent" && row.entry.href)
            return { label: row.entry.label, href: row.entry.href };
        return null;
    }

    function openRowPanel(): void {
        if (activeRow && activeRowActions.length > 0) setRowPanel({ row: activeRow, active: 0 });
        fieldRef.current?.focus();
    }

    function closeRowPanel(): void {
        setRowPanel(null);
        fieldRef.current?.focus();
    }

    function copyText(text: string): void {
        void writeClipboardText(text).then(
            () => toast.show({ key: "search-row-action", title: t("search.rowActions.copied") }),
            () => toast.show({ key: "search-row-action", title: t("search.rowActions.copyFailed") })
        );
    }

    /** Run one of a row's actions, and close its panel. */
    function runRowAction(action: RowAction): void {
        if (!rowPanel) return;
        const row = rowPanel.row;
        setRowPanel(null);
        fieldRef.current?.focus();
        const target = rowTarget(row);
        if (action === "open") return go(row);
        if (!target) return;
        const file = row.kind === "hit" ? row.hit.file : undefined;
        if (action === "openInDrive") {
            openedRef.current = true;
            navigate(target.href);
            setOpen(false);
            return;
        }
        if (action === "download" && file) {
            const anchor = document.createElement("a");
            anchor.href = fileDownloadUrl(file);
            anchor.download = file.name;
            anchor.rel = "noopener";
            document.body.append(anchor);
            anchor.click();
            anchor.remove();
            return;
        }
        if (action === "share" && file) {
            // Drive's own Share dialog, opened on the item in its folder: one
            // dialog at a time, and the one people already know.
            openedRef.current = true;
            navigate(fileShareHref(file));
            setOpen(false);
            return;
        }
        const report = (error: string | null, done: string) =>
            toast.show({ key: "search-row-action", title: error ?? t(done as never) });
        if (action === "favorite" || action === "unfavorite") {
            void launcherItems
                .save({ href: target.href, label: target.label, favorite: action === "favorite" })
                .then((error) =>
                    report(
                        error,
                        action === "favorite"
                            ? "search.items.favorited"
                            : "search.items.unfavorited"
                    )
                );
            return;
        }
        if (action === "moveUp" || action === "moveDown") {
            const order = core.launcherFavorites(items).map((item) => item.href);
            const at = order.indexOf(target.href);
            const to = action === "moveUp" ? at - 1 : at + 1;
            if (at < 0 || to < 0 || to >= order.length) return;
            [order[at], order[to]] = [order[to]!, order[at]!];
            void launcherItems.order(order).then((error) => error && report(error, ""));
            return;
        }
        if (action === "alias" || action === "hotkey") {
            const item = items.find((one) => one.href === target.href);
            setEditing({ kind: action, href: target.href, label: target.label, query });
            setQuery(action === "alias" ? (item?.alias ?? "") : "");
            return;
        }
        if (action === "copyDeeplink") {
            copyText(
                `polaris://open?server=${encodeURIComponent(window.location.origin)}&path=${encodeURIComponent(target.href)}`
            );
            return;
        }
        if (action === "resetRanking") {
            void launcherItems.resetRanking(target.href).then((ok) => {
                if (ok)
                    setRecent((current) => current.filter((entry) => entry.href !== target.href));
                toast.show({
                    key: "search-row-action",
                    title: t(ok ? "search.items.rankingReset" : "search.items.errors.failed")
                });
            });
            return;
        }
        if (action === "openNewTab") {
            openedRef.current = true;
            window.open(target.href, "_blank", "noopener");
            setOpen(false);
        } else if (action === "copyLink") copyText(new URL(target.href, appUrl).toString());
        else copyText(target.label);
    }

    function onRowPanelKeyDown(
        event: ReactKeyboardEvent<HTMLInputElement>,
        panel: { row: Row; active: number }
    ) {
        const actions = rowActionsOf(panel.row, Boolean(host), items);
        const next = stepActive(event.key, panel.active, actions.length);
        if (next !== null) {
            event.preventDefault();
            setRowPanel({ ...panel, active: next });
        } else if (event.key === "Enter") {
            event.preventDefault();
            const action = actions[panel.active];
            if (action) runRowAction(action);
        } else if (event.key === "Escape" || isActionsKey(event)) {
            // The panel closes, not the palette behind it.
            event.preventDefault();
            event.stopPropagation();
            closeRowPanel();
        }
    }

    /**
     * Open a quicklink, asking in the field for each argument it still needs:
     * what was typed after its name is the first, a default fills one left empty.
     */
    function runQuicklink(quicklink: core.Quicklink, rest: string): void {
        askThen(
            quicklink.name,
            quicklink.link,
            rest,
            (values) => void openQuicklink(quicklink, values)
        );
    }

    /** Run `then` with the template's arguments, asking in the field for the ones still needed. */
    function askThen(
        title: string,
        template: string,
        rest: string,
        then: (values: Record<string, string>) => void
    ): void {
        const args = core.templateArguments(template);
        const values: Record<string, string> = {};
        if (args[0] && rest) values[args[0].name] = rest;
        const needed = args.some(
            (arg) => values[arg.name] === undefined && arg.defaultValue === null
        );
        if (!needed) {
            then(values);
            return;
        }
        const at = args.findIndex((arg) => values[arg.name] === undefined);
        setAsking({ title, run: then, args, values, at, query });
        setQuery("");
        fieldRef.current?.focus();
    }

    /**
     * A snippet, filled in: pasted into the program in front on the desktop
     * (Raycast's "Paste to Active App"), copied here. `{cursor}` only marks a
     * place in the text; the caret is not moved there after a paste.
     */
    async function insertSnippet(
        snippet: core.LauncherSnippet,
        values: Record<string, string>
    ): Promise<void> {
        const clipboard = core.templateReadsClipboard(snippet.text)
            ? [await navigator.clipboard.readText().catch(() => "")]
            : [];
        const { text } = core.expandSnippet(snippet.text, {
            arguments: values,
            clipboard,
            now: new Date(),
            locale: document.documentElement.lang || undefined,
            uuid: () => randomUuid()
        });
        setAsking(null);
        openedRef.current = true;
        if (host?.paste) {
            setOpen(false);
            if (!(await host.paste(text)))
                toast.show({ key: "search-snippet", title: t("search.snippets.copied") });
            return;
        }
        // A refused copy opens the copy-it-by-hand dialog instead of claiming success.
        const copied = await writeClipboardText(text).then(
            () => true,
            () => false
        );
        if (copied) toast.show({ key: "search-snippet", title: t("search.snippets.copied") });
        setOpen(false);
    }

    async function openQuicklink(
        quicklink: core.Quicklink,
        values: Record<string, string>
    ): Promise<void> {
        // The clipboard is read here, in this browser, only for a link that uses it.
        const clipboard = core.templateReadsClipboard(quicklink.link)
            ? [await navigator.clipboard.readText().catch(() => "")]
            : [];
        const url = core.quicklinkUrl(quicklink.link, {
            arguments: values,
            clipboard,
            now: new Date(),
            locale: document.documentElement.lang || undefined,
            uuid: () => randomUuid()
        });
        setAsking(null);
        if (!url) {
            toast.show({
                key: "search-quicklink",
                title: t("search.quicklinks.errors.notOpenable")
            });
            return;
        }
        openedRef.current = true;
        if (host?.openLink) void host.openLink(url, quicklink.openWith);
        else window.open(url, "_blank", "noopener");
        setOpen(false);
    }

    function onAskKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
        if (!asking) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setQuery(asking.query);
            setAsking(null);
            return;
        }
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const arg = asking.args[asking.at];
        if (!arg) return;
        const typed = query.trim();
        if (!typed && arg.defaultValue === null) return;
        const values = { ...asking.values, [arg.name]: typed || arg.defaultValue || "" };
        const next = asking.args.findIndex((one) => values[one.name] === undefined);
        if (next < 0) {
            asking.run(values);
            return;
        }
        setAsking({ ...asking, values, at: next });
        setQuery("");
    }

    /** Leave the alias or hotkey field, putting back what the search held. */
    function stopEditing(): void {
        if (editing) setQuery(editing.query);
        setEditing(null);
        fieldRef.current?.focus();
    }

    function saveEdit(patch: { alias?: string | null; hotkey?: string | null }): void {
        if (!editing) return;
        const target = editing;
        void launcherItems
            .save({ href: target.href, label: target.label, ...patch })
            .then((error) => {
                toast.show({ key: "search-row-action", title: error ?? t("search.items.saved") });
                if (!error) stopEditing();
            });
    }

    function onEditKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
        if (!editing) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            stopEditing();
            return;
        }
        if (editing.kind === "alias") {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const typed = query.trim();
            saveEdit({ alias: typed ? typed : null });
            return;
        }
        // The hotkey is the next combination pressed; Backspace alone clears it.
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Backspace" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            saveEdit({ hotkey: null });
            return;
        }
        const binding = core.bindingOfEvent(event);
        if (binding && (event.ctrlKey || event.metaKey || event.altKey))
            saveEdit({ hotkey: binding });
    }

    function onFieldKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
        if (editing) return onEditKeyDown(event);
        if (asking) return onAskKeyDown(event);
        if (quick.active) {
            quick.onKey(event, query, () => setQuery(""));
            return;
        }
        if (emoji.active) {
            emoji.onKey(event, mac);
            return;
        }
        if (hostPanel) return onHostPanelKeyDown(event, hostPanel);
        if (calcPanel !== null) return onCalcPanelKeyDown(event, calcPanel);
        if (rowPanel) return onRowPanelKeyDown(event, rowPanel);
        if (actionable && isActionsKey(event)) {
            event.preventDefault();
            openHostPanel();
            return;
        }
        if (activeRowActions.length > 0 && isActionsKey(event)) {
            // The row's actions, not the page's Ctrl+K that would close the panel.
            event.preventDefault();
            event.stopPropagation();
            openRowPanel();
            return;
        }
        if (onCalculation && calcActions.length > 0 && isActionsKey(event)) {
            // The answer's actions, not the page's Ctrl+K that would close the panel.
            event.preventDefault();
            event.stopPropagation();
            setCalcPanel(0);
            return;
        }
        const next = stepActive(event.key, active, rows.length);
        if (next !== null) {
            event.preventDefault();
            setActive(next);
        } else if (event.key === "Enter") {
            // Enter that confirms an IME candidate is not a command to run.
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            // Ctrl+Enter (Cmd+Enter) on the answer puts it in the search, to go on with it.
            if (onCalculation && calculation !== null && (mac ? event.metaKey : event.ctrlKey))
                applyCalculation(calculation);
            else go(rows[active]);
        } else if (
            event.key.toLowerCase() === "c" &&
            (event.ctrlKey || event.metaKey) &&
            rows[active]?.kind === "calculation" &&
            event.currentTarget.selectionStart === event.currentTarget.selectionEnd
        ) {
            // Nothing selected to copy, so the copy is the answer's.
            event.preventDefault();
            copyCalculation((rows[active] as { value: core.Calculation }).value);
        } else if (event.key === "Tab" && suggestions.length > 0) {
            // The command being spelled out is one key away from being taken.
            event.preventDefault();
            setScope(suggestions[0]!);
            setQuery("");
            setActive(0);
        } else if (event.key === "Tab" && !event.shiftKey && quickAiOffered) {
            // Tab asks Polar what was typed, as Raycast's Tab opens Quick AI
            // (the "Quick AI" hint at the end of the field says so).
            event.preventDefault();
            startQuick(trimmed);
        } else if (event.key === "Backspace" && scope && !query) {
            // Backing out of a command is backspace, where it was typed.
            event.preventDefault();
            clearScope();
        }
    }

    const ScopeIcon = scope?.icon;
    const Surface = host ? HostPalette : SearchPalette;

    return (
        <>
            {host ? null : (
                <button
                    type="button"
                    data-tour="shell.search"
                    onClick={() =>
                        openDesktopLauncher(null, () => {
                            presetRef.current = null;
                            setOpen(true);
                        })
                    }
                    title={hint ? t("search.buttonTitle", { hint }) : t("search.label")}
                    aria-label={t("search.label")}
                    aria-keyshortcuts={
                        bindings.length > 0 ? bindings.map(ariaShortcut).join(" ") : undefined
                    }
                    // Below lg the header is already carrying the switcher and a page's
                    // own controls, so the field collapses to its icon rather than
                    // squeezing them. Measured on the bar (`tb-*`), so the desktop
                    // app's window buttons count against the room it has.
                    className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground tb-sm:size-9 tb-sm:border tb-sm:border-border tb-sm:bg-surface tb-lg:w-full tb-lg:max-w-sm tb-lg:justify-start tb-lg:gap-2 tb-lg:px-3"
                >
                    <Search className="size-4 shrink-0" aria-hidden="true" />
                    <span className="hidden flex-1 truncate text-start text-sm tb-lg:block">
                        {t("search.button")}
                    </span>
                    {hint ? (
                        <kbd className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[0.625rem] leading-none tb-lg:block">
                            {hint}
                        </kbd>
                    ) : null}
                </button>
            )}

            <Surface
                open={open}
                onOpenChange={onOpenChange}
                title={t("search.label")}
                query={query}
                onQueryChange={onFieldChange}
                onFieldKeyDown={onFieldKeyDown}
                placeholder={
                    editing
                        ? t(
                              editing.kind === "alias"
                                  ? "search.items.aliasFor"
                                  : "search.items.hotkeyFor",
                              { title: editing.label }
                          )
                        : asking
                          ? t("search.quicklinks.argument", {
                                name: asking.args[asking.at]?.name ?? "",
                                title: asking.title
                            })
                          : emoji.active
                            ? t("search.emoji.placeholder")
                            : quick.active
                              ? t("search.quickAi.followUp")
                              : scope
                                ? scopeWords(t, scope.id).placeholder
                                : t("search.placeholder")
                }
                fieldLabel={
                    emoji.active
                        ? t("search.emoji.placeholder")
                        : quick.active
                          ? t("search.quickAi.followUp")
                          : scope
                            ? scopeWords(t, scope.id).placeholder
                            : t("search.label")
                }
                fieldRef={fieldRef}
                fieldProps={{ enterKeyHint: "go" }}
                activeId={
                    emoji.active
                        ? emoji.activeId
                        : quick.active
                          ? undefined
                          : rowPanel
                            ? hostEntryId(rowPanel.active)
                            : hostPanel
                              ? hostEntryId(hostPanel.active)
                              : calcPanel !== null
                                ? calcEntryId(calcPanel)
                                : rows[active]
                                  ? rowElementId(rows[active]!)
                                  : undefined
                }
                listId="polaris-search-results"
                listLabel={
                    emoji.active
                        ? t("search.emoji.title")
                        : quick.active
                          ? t("search.quickAi.label")
                          : t("search.results")
                }
                listRef={listRef}
                aside={
                    // Raycast's list with detail: the selected file beside the list.
                    scope?.id === "files" && !quick.active
                        ? (() => {
                              const shown =
                                  rowPanel?.row.kind === "hit"
                                      ? (rowPanel.row.hit.file ?? null)
                                      : activeFile;
                              return shown ? (
                                  <FileDetailPanel file={shown} />
                              ) : (
                                  <p className="p-3 text-xs text-muted-foreground">
                                      {t("search.files.noSelection")}
                                  </p>
                              );
                          })()
                        : undefined
                }
                lead={
                    emoji.active ? (
                        <button
                            type="button"
                            onClick={() => {
                                emoji.exit();
                                setQuery("");
                                fieldRef.current?.focus();
                            }}
                            title={t("search.emoji.back")}
                            aria-label={t("search.emoji.back")}
                            className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors hover:text-foreground"
                        >
                            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
                        </button>
                    ) : scope && ScopeIcon ? (
                        <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted py-1 ps-2 pe-1 text-xs font-medium">
                            <ScopeIcon className="size-3.5" aria-hidden="true" />
                            {scopeWords(t, scope.id).label}
                            <button
                                type="button"
                                onClick={clearScope}
                                title={t("search.everything")}
                                aria-label={t("search.stop", {
                                    scope: scopeWords(t, scope.id).label
                                })}
                                className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                            >
                                <X className="size-3" aria-hidden="true" />
                            </button>
                        </span>
                    ) : null
                }
                trail={
                    <>
                        {loading || searching ? (
                            <Loader2
                                className="size-4 shrink-0 animate-spin text-muted-foreground"
                                aria-hidden="true"
                            />
                        ) : null}
                        {emoji.active ? (
                            <emojiView.EmojiCategorySelect
                                emoji={emoji}
                                onPicked={() => fieldRef.current?.focus()}
                            />
                        ) : null}
                        {/* Raycast's fixed "Quick AI [Tab]" at the end of the field. */}
                        {quickAiOffered && !quick.active ? (
                            <button
                                type="button"
                                data-testid="search-quick-ai-hint"
                                title={t("search.quickAi.fieldHintLabel")}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => startQuick(trimmed)}
                                className="flex min-w-0 shrink-0 items-center rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                            >
                                <KeyHint
                                    className="flex-row-reverse"
                                    keys={[{ cap: "Tab", name: t("search.keyTab") }]}
                                    label={t("search.quickAi.fieldHint")}
                                />
                            </button>
                        ) : null}
                    </>
                }
                toolbar={
                    // Chat's filters, one kind or all of them, keeping what was                         typed - the way a chat app's quick switcher narrows.
                    scope && core.isChatSearchScope(scope.id) ? (
                        <div className="border-b border-border px-3 py-2">
                            <SegmentedControl
                                size="sm"
                                aria-label={t("search.what")}
                                value={scope.id}
                                onValueChange={(id) => {
                                    setScope(searchScope(id));
                                    setActive(0);
                                    fieldRef.current?.focus();
                                }}
                                options={CHAT_SCOPE_FILTERS.map((filter) => ({
                                    value: filter.id,
                                    label:
                                        filter.id === "chat"
                                            ? t("search.all")
                                            : scopeWords(t, filter.id).label
                                }))}
                            />
                        </div>
                    ) : null
                }
                footer={
                    emoji.active ? (
                        <emojiView.EmojiSymbolsFooter emoji={emoji} mac={mac} />
                    ) : quick.active ? (
                        <QuickAiFooter quick={quick} />
                    ) : (
                        <>
                            <span
                                className={cn(
                                    "flex min-w-0 items-center gap-3",
                                    scope && "hidden sm:flex"
                                )}
                            >
                                <KeyHint
                                    keys={[
                                        { cap: KEY_GLYPHS.up, name: t("search.keyUp") },
                                        { cap: KEY_GLYPHS.down, name: t("search.keyDown") }
                                    ]}
                                    label={t("search.hintMove")}
                                />
                                <KeyHint
                                    keys={[{ cap: KEY_GLYPHS.enter, name: t("search.keyEnter") }]}
                                    label={t("search.hintOpen")}
                                />
                            </span>
                            <span className="flex min-w-0 items-center gap-3">
                                {calcPanel !== null ? (
                                    <button
                                        type="button"
                                        onClick={() => setCalcPanel(null)}
                                        className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <KeyHint
                                            keys={[
                                                {
                                                    cap: "Esc",
                                                    name: t("search.rowActions.keyEscape")
                                                }
                                            ]}
                                            label={t("search.rowActions.back")}
                                        />
                                    </button>
                                ) : onCalculation ? (
                                    <>
                                        {calculation?.unavailable ? null : (
                                            <KeyHint
                                                keys={[
                                                    {
                                                        cap: KEY_GLYPHS.enter,
                                                        name: t("search.keyEnter")
                                                    }
                                                ]}
                                                label={t("search.hintCalculation")}
                                            />
                                        )}
                                        {calcActions.length > 0 ? (
                                            <button
                                                type="button"
                                                onClick={() => setCalcPanel(0)}
                                                className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                            >
                                                <KeyHint
                                                    keys={[
                                                        mac
                                                            ? {
                                                                  cap: "\u2318",
                                                                  name: t(
                                                                      "search.rowActions.keyCommand"
                                                                  )
                                                              }
                                                            : {
                                                                  cap: "Ctrl",
                                                                  name: t(
                                                                      "search.rowActions.keyControl"
                                                                  )
                                                              },
                                                        { cap: "K", name: "K" }
                                                    ]}
                                                    label={t("search.rowActions.label")}
                                                />
                                            </button>
                                        ) : null}
                                    </>
                                ) : rowPanel ? (
                                    <button
                                        type="button"
                                        onClick={closeRowPanel}
                                        className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <KeyHint
                                            keys={[
                                                {
                                                    cap: "Esc",
                                                    name: t("search.rowActions.keyEscape")
                                                }
                                            ]}
                                            label={t("search.rowActions.back")}
                                        />
                                    </button>
                                ) : activeRowActions.length > 0 ? (
                                    <button
                                        type="button"
                                        onClick={openRowPanel}
                                        className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <KeyHint
                                            keys={[
                                                mac
                                                    ? {
                                                          cap: "\u2318",
                                                          name: t("search.rowActions.keyCommand")
                                                      }
                                                    : {
                                                          cap: "Ctrl",
                                                          name: t("search.rowActions.keyControl")
                                                      },
                                                { cap: "K", name: "K" }
                                            ]}
                                            label={t("search.rowActions.label")}
                                        />
                                    </button>
                                ) : hostPanel ? (
                                    <button
                                        type="button"
                                        onClick={closeHostPanel}
                                        className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <KeyHint
                                            keys={[
                                                {
                                                    cap: "Esc",
                                                    name: t("search.rowActions.keyEscape")
                                                }
                                            ]}
                                            label={t("search.rowActions.back")}
                                        />
                                    </button>
                                ) : actionable ? (
                                    <button
                                        type="button"
                                        onClick={openHostPanel}
                                        className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <KeyHint
                                            keys={[
                                                mac
                                                    ? {
                                                          cap: "\u2318",
                                                          name: t("search.rowActions.keyCommand")
                                                      }
                                                    : {
                                                          cap: "Ctrl",
                                                          name: t("search.rowActions.keyControl")
                                                      },
                                                { cap: "K", name: "K" }
                                            ]}
                                            label={t("search.rowActions.label")}
                                        />
                                    </button>
                                ) : scope ? (
                                    <KeyHint
                                        keys={[
                                            {
                                                cap: KEY_GLYPHS.backspace,
                                                name: t("search.keyBackspace")
                                            }
                                        ]}
                                        label={t("search.hintClear")}
                                    />
                                ) : (
                                    <>
                                        <KeyHint
                                            keys={[{ cap: "/", name: t("search.keySlash") }]}
                                            label={t("search.hintCommands")}
                                        />
                                        <KeyHint
                                            keys={[{ cap: "@", name: t("search.keyAt") }]}
                                            label={t("search.hintPeople")}
                                        />
                                    </>
                                )}
                            </span>
                        </>
                    )
                }
            >
                {/* A column read by scanning it for one match, which is
                    the surface `PlainNames` exists for: no ring around a
                    face, no gradient across a name, and accounts under
                    their own names - somebody searching for a person
                    types the name that account is under. */}
                <PlainNames>
                    {editing ? (
                        <SearchMessage>
                            {t(
                                editing.kind === "alias"
                                    ? "search.items.aliasHint"
                                    : "search.items.hotkeyHint"
                            )}
                        </SearchMessage>
                    ) : asking ? (
                        <SearchMessage>
                            {asking.args[asking.at]?.options.length
                                ? t("search.quicklinks.options", {
                                      options: asking.args[asking.at]!.options.join(", ")
                                  })
                                : asking.args[asking.at]?.defaultValue
                                  ? t("search.quicklinks.argumentDefault", {
                                        value: asking.args[asking.at]!.defaultValue!
                                    })
                                  : t("search.quicklinks.argumentHint")}
                        </SearchMessage>
                    ) : emoji.active ? (
                        emoji.panel !== null ? (
                            <emojiView.EmojiActionsList emoji={emoji} />
                        ) : (
                            <emojiView.EmojiSymbolsGrid emoji={emoji} scrollRef={listRef} />
                        )
                    ) : quick.active ? (
                        <QuickAiView quick={quick} onSettings={quick.navigateTo} />
                    ) : calcPanel !== null ? (
                        <SearchGroup label={t("search.card.actions")}>
                            {calcActions.map((action, position) => (
                                <CalculationActionRow
                                    key={action}
                                    id={calcEntryId(position)}
                                    action={action}
                                    selected={position === calcPanel}
                                    onSelect={() => runCalculationAction(action)}
                                    onHover={() => setCalcPanel(position)}
                                />
                            ))}
                        </SearchGroup>
                    ) : rowPanel ? (
                        <SearchGroup
                            label={t("search.rowActions.of", {
                                title: rowTarget(rowPanel.row)?.label ?? ""
                            })}
                        >
                            {rowActionsOf(rowPanel.row, Boolean(host), items).map(
                                (action, position) => (
                                    <RowActionRow
                                        key={action}
                                        id={hostEntryId(position)}
                                        action={action}
                                        selected={position === rowPanel.active}
                                        onSelect={() => runRowAction(action)}
                                        onHover={() =>
                                            setRowPanel({ ...rowPanel, active: position })
                                        }
                                    />
                                )
                            )}
                        </SearchGroup>
                    ) : hostPanel ? (
                        <SearchGroup
                            label={t("search.rowActions.of", { title: hostPanel.row.title })}
                        >
                            {hostActionEntries(hostPanel.row).map((entry, position) => (
                                <HostActionRow
                                    key={entry}
                                    id={hostEntryId(position)}
                                    entry={entry}
                                    selected={position === hostPanel.active}
                                    onSelect={() => runHostEntry(entry)}
                                    onHover={() => setHostPanel({ ...hostPanel, active: position })}
                                />
                            ))}
                        </SearchGroup>
                    ) : failure ? (
                        <SearchMessage tone="danger">{failure}</SearchMessage>
                    ) : rows.length === 0 && searching ? (
                        <SearchSkeleton />
                    ) : rows.length === 0 ? (
                        <SearchMessage>
                            {scope?.id === "files" && !trimmed
                                ? t("search.files.typeName")
                                : scope
                                  ? trimmed
                                      ? t("search.noScopeMatch", {
                                            scope: scopeWords(t, scope.id).label.toLowerCase(),
                                            query: trimmed
                                        })
                                      : t("search.nothingIn", {
                                            scope: scopeWords(t, scope.id).label.toLowerCase()
                                        })
                                  : t("search.noMatch", { query: trimmed })}
                        </SearchMessage>
                    ) : (
                        groups.map((group) => (
                            <SearchGroup
                                key={`${group.label}-${group.rows[0]?.position}`}
                                label={group.label}
                                action={
                                    group.label === t("search.recent") && !trimmed ? (
                                        <button
                                            type="button"
                                            onClick={forgetAll}
                                            className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                                        >
                                            {t("search.clear")}
                                        </button>
                                    ) : null
                                }
                            >
                                {group.rows.map(({ row, position }) => {
                                    const selected = position === active;
                                    const select = () => go(row);
                                    const hover = () => setActive(position);
                                    if (row.kind === "calculation") {
                                        if (!calculationView) return null;
                                        return (
                                            <CalculationCard
                                                key={row.id}
                                                id={rowElementId(row)}
                                                query={trimmed}
                                                view={calculationView}
                                                unavailable={Boolean(row.value.unavailable)}
                                                label={t("search.calculationUse", {
                                                    question: trimmed,
                                                    value: calculationView.answer
                                                })}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "clock") {
                                        return (
                                            <ClockRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                command={row.command}
                                                text={clockCommandText(row.command, t, locale)}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "emoji") {
                                        return (
                                            <EmojiCommandRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "command") {
                                        return (
                                            <CommandRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                scope={row.scope}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "hit") {
                                        return (
                                            <HitRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                hit={row.hit}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "snippet") {
                                        return (
                                            <SnippetRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                snippet={row.snippet}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "quicklink") {
                                        return (
                                            <QuicklinkRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                quicklink={row.quicklink}
                                                rest={row.rest}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "link") {
                                        return (
                                            <HostResultRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                row={{
                                                    id: row.id,
                                                    kind: "url",
                                                    title: row.link.host,
                                                    subtitle: row.link.url
                                                }}
                                                query={trimmed}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "host") {
                                        return (
                                            <HostResultRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                row={row.row}
                                                query={trimmed}
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                            />
                                        );
                                    }
                                    if (row.kind === "recent") {
                                        return (
                                            <RecentRow
                                                key={row.id}
                                                id={rowElementId(row)}
                                                entry={row.entry}
                                                scopeLabel={
                                                    row.entry.scope
                                                        ? scopeWords(t, row.entry.scope).label
                                                        : null
                                                }
                                                selected={selected}
                                                onSelect={select}
                                                onHover={hover}
                                                onForget={() => forget(row.entry)}
                                            />
                                        );
                                    }
                                    return (
                                        <EntryRow
                                            key={row.id}
                                            id={rowElementId(row)}
                                            entry={row.entry}
                                            selected={selected}
                                            onSelect={select}
                                            onHover={hover}
                                        />
                                    );
                                })}
                            </SearchGroup>
                        ))
                    )}
                    {/* Rows already found stay as they are while the rest
                        arrive; the spinner in the field says a search is
                        running, and skeletons under real rows only made the
                        list jump. */}
                </PlainNames>
            </Surface>
        </>
    );
}
