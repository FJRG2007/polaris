"use client";

/**
 * The one terminal surface in the dashboard: xterm.js mounted lazily (it stays
 * out of the server bundle), fitted to its box, themed, with the find bar, the
 * right-click menu, Ask Polar and the phone key row. What it is a terminal OF is
 * the transport's business - a shell over the deploy sidecar, a pane a terminal
 * shared from the desktop, a game server's console - so every one of them looks
 * and behaves the same.
 *
 * A transport is handed a sink once the terminal is on screen: it writes output
 * into it, says where typed input goes (or nothing, for a read-only view), and
 * is told every size change. It returns its own teardown.
 */

import "@xterm/xterm/css/xterm.css";
import type { Terminal } from "@xterm/xterm";
import {
    AppLogo,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    MenuShortcut
} from "@polaris/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
    AArrowDown,
    AArrowUp,
    Columns2,
    GitFork,
    RotateCcw,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ClipboardPaste,
    Command,
    Copy,
    Eraser,
    Keyboard,
    Search,
    Settings2,
    TextSelect,
    Zap,
    Hash
} from "lucide-react";
import { SELECTION_QUOTE_MAX } from "@/lib/polar/shared";
import { useTerminalLayout } from "@/lib/use-terminal-layout";
import { contextMenuNotice } from "@/lib/context-menu/target";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { copyText, readClipboard } from "@/lib/context-menu/editing";
import { usePolarOptional, type PolarServerBinding } from "@/components/polar/polar-state";
import { FIND_HIGHLIGHT_LIMIT, TerminalFindBar, type TerminalSearch } from "./terminal-find-bar";
import { TerminalImages, useTerminalImages } from "./terminal-images";
import * as keys from "@/lib/terminal-keys";
import * as prefsOf from "@/lib/terminal-prefs";
import { pageIsDark, watchPageTheme } from "@/lib/page-theme";
import { isLightTheme, terminalPalette } from "@/lib/terminal-themes";
import { useTerminalPrefs } from "@/lib/use-terminal-prefs";
import { TerminalSettingsDialog } from "./terminal-settings-dialog";
import { fileRefsIn, linksIn, localAddress } from "@/lib/terminal-links";
import { usePhone } from "@/components/use-phone";
import * as phoneTerm from "@/lib/polar/phone/terminal";
import { PhoneTerminalBar } from "@/components/terminal/phone-terminal-bar";

/** What a transport gets from the terminal it feeds. */
export interface TerminalSink {
    /** `drawn` is called once xterm has parsed this chunk: what a transport
     *  paces its far end by. */
    write: (data: string | Uint8Array, drawn?: () => void) => void;
    /** The size now; later ones arrive through `onResize`. */
    size: () => { cols: number; rows: number };
    onResize: (listener: (size: { cols: number; rows: number }) => void) => () => void;
    /** Fit the terminal to its box again (after the far end answered, say). */
    refit: () => void;
    /** Where typed input goes from now on; null drops it. */
    input: (send: ((data: string) => void) | null) => void;
}

/**
 * Draw on the GPU where the browser offers it. The DOM renderer rebuilds the
 * elements of every row that changes, and an agent's screen changes every row
 * several times a second; WebGL draws the same frame from a texture atlas for
 * a fraction of the main thread. As VS Code, ttyd and Wave do it: a browser
 * without WebGL2 keeps the DOM renderer, and a context the GPU takes away
 * later (a driver reset, too many tabs) falls back to it rather than leaving
 * the terminal blank.
 */
function drawOnGpu(term: Terminal, Webgl: typeof import("@xterm/addon-webgl").WebglAddon): void {
    try {
        const gpu = new Webgl();
        gpu.onContextLoss(() => gpu.dispose());
        term.loadAddon(gpu);
    } catch {
        // No WebGL2 here: the DOM renderer it already has is the fallback.
    }
}

/** Connects a terminal to whatever it shows; returns the teardown. */
export type TerminalTransport = (sink: TerminalSink) => () => void;

/** The live terminal, for the parts of the view outside the mount effect. */
interface LiveTerminal {
    term: Terminal;
    send: ((data: string) => void) | null;
    /** Fits it again after the text size or width changed. */
    resize: () => void;
    /** The line being typed, as far as it can be followed. */
    typed: string | null;
}

/** A right-click on the terminal: where, and what was selected at that moment. */
interface MenuAt {
    x: number;
    y: number;
    selection: string;
}

/**
 * The rows of the terminal's buffer as text, newest last, a wrapped row joined
 * to the one it continues. Reads only the tail Polar is ever given.
 */
function bufferLines(term: Terminal): string[] {
    const buffer = term.buffer.active;
    const start = Math.max(0, buffer.length - keys.POLAR_LINES * 3);
    const lines: string[] = [];
    for (let row = start; row < buffer.length; row++) {
        const line = buffer.getLine(row);
        if (!line) continue;
        const text = line.translateToString(true);
        if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
        else lines.push(text);
    }
    return lines;
}

/** Ctrl+Shift+F (Cmd+Shift+F on a Mac): open the find bar. Plain Ctrl+F stays
 *  with the shell, where it is a key readline and editors use. */
export function isFindShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): boolean {
    return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
}

/** Whether this is a touch screen, kept current. */
function useCoarsePointer(): boolean {
    const [coarse, setCoarse] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.("(pointer: coarse)");
        if (!query) return;
        const update = () => setCoarse(query.matches);
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);
    return coarse;
}

/** Where this terminal's output leads, when it is not the reader's browser. */
export interface TerminalLinks {
    /** A server on the terminal's own machine. */
    readonly local?: (port: number, path: string) => void;
    /** A file of the terminal's checkout, at a line. */
    readonly file?: (path: string, line: number) => void;
    /** Takes files dropped or pasted onto the terminal and answers the text to
     *  type for them, empty when they did not arrive. */
    readonly upload?: (files: readonly File[]) => Promise<string>;
    /** Opens a second shell beside this one. */
    readonly split?: () => void;
    /** Offers the saved commands. */
    readonly commands?: () => void;
    /** Forks the session this terminal belongs to, and opens the new one. */
    readonly fork?: () => void;
    /** The id of the session this terminal belongs to, to be copied. */
    readonly id?: string;
}

/** In a tab of its own that cannot reach back into this one. */
function openLink(url: string, links?: TerminalLinks): void {
    for (const link of linksIn(url).slice(0, 1)) {
        const local = links?.local ? localAddress(link.url) : null;
        if (local) links!.local!(local.port, local.path);
        else window.open(link.url, "_blank", "noopener,noreferrer");
    }
}

/** The links touching one row of the screen, an address that wrapped included. */
function linksOn(term: Terminal, row: number, links: { current: TerminalLinks | undefined }) {
    const buffer = term.buffer.active;
    let first = row - 1;
    while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
    let text = "";
    for (let at = first; at < buffer.length; at += 1) {
        const line = buffer.getLine(at);
        if (!line || (at > first && !line.isWrapped)) break;
        text += line.translateToString(false);
    }
    const cell = (offset: number) => ({
        x: (offset % term.cols) + 1,
        y: first + Math.floor(offset / term.cols) + 1
    });
    const addresses = linksIn(text).map(({ start, end, url }) => ({
        text: url,
        range: { start: cell(start), end: cell(end - 1) },
        activate: () => openLink(url, links.current)
    }));
    if (!links.current?.file) return addresses;
    const files = fileRefsIn(text).map(({ start, end, path, line }) => ({
        text: text.slice(start, end),
        range: { start: cell(start), end: cell(end - 1) },
        activate: () => links.current?.file?.(path, line)
    }));
    return [...addresses, ...files];
}

export function TerminalView({
    transport,
    transportKey,
    readOnly = false,
    label,
    status,
    polarPlace,
    polarServer = null,
    toolbar,
    fill = false,
    menuContainer,
    height = "h-80",
    links: linkTargets,
    children
}: {
    transport: TerminalTransport;
    /** The connection's identity: a new key is a fresh terminal and a fresh
     *  transport; anything else keeps the one on screen. */
    transportKey: string;
    /** Output only: no cursor, no typing, no key row. */
    readOnly?: boolean;
    /** Who and where, at the start of the header. */
    label?: string;
    /** The connection's state, at the end of the header. */
    status?: string;
    /** Where this terminal is, as Polar is told when asked about it. */
    polarPlace?: string;
    /** A server's shell binds Polar's chat to that server and account. */
    polarServer?: PolarServerBinding | null;
    /** More buttons for the header, after the view's own. */
    toolbar?: ReactNode;
    /** Fill the parent's height instead of the fixed `height`. */
    fill?: boolean;
    /** Where the right-click menu is portalled: the element shown full screen,
     *  when there is one, or nothing would be seen of it. */
    menuContainer?: HTMLElement | null;
    height?: string;
    links?: TerminalLinks;
    /** Shown under the terminal: a failure note, a line to send. */
    children?: ReactNode;
}) {
    const t = useTranslations("common");
    const polar = usePolarOptional();
    const coarse = useCoarsePointer();
    const { layout, change } = useTerminalLayout();
    const font = layout.font ?? keys.TERMINAL_FONT.first;
    const fontRef = useRef(font);
    fontRef.current = font;
    const keysShown = !readOnly && (layout.keys ?? coarse);
    const phone = usePhone();
    const inset = useKeyboardInset();
    const [prefs, setPrefs] = useState<phoneTerm.TerminalPrefs>(phoneTerm.NO_PREFS);
    // What the mount effect reads, without opening the terminal again.
    const prefsRef = useRef(prefs);
    const { prefs: looks, change: changeLooks } = useTerminalPrefs();
    const [dark, setDark] = useState(true);
    useEffect(() => {
        setDark(pageIsDark());
        return watchPageTheme(setDark);
    }, []);
    const themeName = dark ? looks.themeDark : looks.themeLight;
    const paletteRef = useRef(terminalPalette(themeName, looks.ownTheme));
    const lightRef = useRef(isLightTheme(themeName, looks.ownTheme));
    paletteRef.current = terminalPalette(themeName, looks.ownTheme);
    lightRef.current = isLightTheme(themeName, looks.ownTheme);
    const looksRef = useRef(looks);
    looksRef.current = looks;
    const [settings, setSettings] = useState(false);
    // Read as the menu closes, which must not take the keyboard from the dialog.
    const settingsRef = useRef(false);
    settingsRef.current = settings;
    /** What the program running here calls its window. */
    const [title, setTitle] = useState("");
    // A program refused the clipboard is told about once, not on every try.
    const refusedRef = useRef(false);
    const phoneRef = useRef(phone);
    phoneRef.current = phone;
    /** Scrolled up: a button leads back to the newest line. */
    const [above, setAbove] = useState(false);
    const changePrefs = (change: Partial<phoneTerm.TerminalPrefs>): void => {
        prefsRef.current = { ...prefsRef.current, ...change };
        setPrefs(prefsRef.current);
        phoneTerm.writePrefs(prefsRef.current);
        live.current?.resize();
    };
    useEffect(() => {
        prefsRef.current = phoneTerm.readPrefs();
        setPrefs(prefsRef.current);
        if (phone) live.current?.resize();
    }, [phone]);
    const mountRef = useRef<HTMLDivElement>(null);
    const transportRef = useRef(transport);
    transportRef.current = transport;
    const { images, add: addImages, hide: hideImages } = useTerminalImages();
    const linksRef = useRef(linkTargets);
    linksRef.current = linkTargets;
    // The key bar's and the menu's way into the live session, and the bar's
    // Ctrl and Alt held for the next key.
    const live = useRef<LiveTerminal | null>(null);
    const heldRef = useRef({ ctrl: false, alt: false });
    const [held, setHeld] = useState({ ctrl: false, alt: false });
    const [menu, setMenu] = useState<MenuAt | null>(null);
    // Find in the output (terminal-find-bar.tsx); the addon is the terminal's,
    // so it comes and goes with it.
    const [search, setSearch] = useState<TerminalSearch | null>(null);
    const [finding, setFinding] = useState(false);
    // Read by the menu's close, which must leave the keyboard in the find bar
    // it just opened rather than take it back to the terminal.
    const findingRef = useRef(false);
    findingRef.current = finding;

    const shaped = (text: string): string =>
        looksRef.current.trimCopy ? prefsOf.trimSelection(text) : text;

    const release = (): void => {
        heldRef.current = { ctrl: false, alt: false };
        setHeld(heldRef.current);
    };

    useEffect(() => {
        let disposed = false;
        // Everything the terminal set up, undone in reverse when it goes - also
        // while xterm is still loading, so a closed dialog leaves nothing behind.
        const undo: (() => void)[] = [];

        async function start(): Promise<void> {
            const [{ Terminal: XTerm }, { FitAddon }, { SearchAddon }, { WebglAddon }] = await Promise.all([
                import("@xterm/xterm"),
                import("@xterm/addon-fit"),
                import("@xterm/addon-search"),
                import("@xterm/addon-webgl")
            ]);
            const mount = mountRef.current;
            if (disposed || !mount) return;

            if (phoneRef.current) prefsRef.current = phoneTerm.readPrefs();
            const term = new XTerm({
                fontSize: phoneRef.current ? prefsRef.current.font : fontRef.current,
                cursorBlink: !readOnly && looksRef.current.blink,
                cursorStyle: looksRef.current.cursor,
                fontFamily: prefsOf.fontStack(looksRef.current.family),
                lineHeight: looksRef.current.lineHeight,
                macOptionIsMeta: looksRef.current.optionIsMeta,
                disableStdin: readOnly,
                scrollback: looksRef.current.scrollback,
                // A program that asked for the mouse - tmux, in an agent's
                // terminal - takes the drag as well, so text is selected with
                // Shift held; on a Mac that key is Option, as in its terminals.
                macOptionClickForcesSelection: true,
                theme: paletteRef.current,
                minimumContrastRatio: lightRef.current ? 4.5 : 1,
                // The search addon draws its match highlights as decorations,
                // which xterm only offers behind this flag.
                allowProposedApi: true,
                // Links a program marks itself. Without this xterm asks with
                // the browser's own confirm box.
                linkHandler: { activate: (_event, url) => openLink(url, linksRef.current) }
            });
            undo.push(() => term.dispose());
            const provider = term.registerLinkProvider({
                provideLinks: (row, done) => done(linksOn(term, row, linksRef))
            });
            undo.push(() => provider.dispose());
            const fit = new FitAddon();
            term.loadAddon(fit);
            const finder = new SearchAddon({ highlightLimit: FIND_HIGHLIGHT_LIMIT });
            term.loadAddon(finder);
            setSearch(finder);
            undo.push(() => setSearch(null));
            term.open(mount);
            drawOnGpu(term, WebglAddon);
            // A program may put text on the clipboard only where the setting
            // says so, and is never answered with what is on it.
            const clipboard = term.parser?.registerOscHandler(52, (data) => {
                const text = prefsOf.osc52Text(data);
                if (text === null || readOnly) return true;
                if (looksRef.current.programCopy) {
                    void copyText(text).then((done) =>
                        contextMenuNotice(
                            done
                                ? t("terminal.programCopied", { count: text.length })
                                : t("terminal.menu.copyFailed")
                        )
                    );
                } else if (!refusedRef.current) {
                    refusedRef.current = true;
                    contextMenuNotice(t("terminal.programCopyOff"));
                }
                return true;
            });
            if (clipboard) undo.push(() => clipboard.dispose());
            const titled = term.onTitleChange?.((next) => setTitle(prefsOf.programTitle(next)));
            undo.push(() => {
                titled?.dispose();
                setTitle("");
            });
            const selected = term.onSelectionChange?.(() => {
                if (!looksRef.current.copyOnSelect) return;
                const text = term.getSelection();
                if (text) void copyText(shaped(text));
            });
            if (selected) undo.push(() => selected.dispose());
            const refit = (): void => {
                try {
                    const mine = phoneRef.current ? prefsRef.current : null;
                    const size = mine ? mine.font : fontRef.current;
                    if (term.options.fontSize !== size) term.options.fontSize = size;
                    mount.style.width = "";
                    fit.fit();
                    // 80 columns kept: drawn wider than the screen and panned.
                    if (mine?.wide && term.cols < phoneTerm.WIDE_COLS) {
                        const cell = mount.clientWidth / term.cols;
                        mount.style.width = `${Math.ceil(cell * phoneTerm.WIDE_COLS + 16)}px`;
                        fit.fit();
                    }
                } catch {
                    // Not laid out yet (a hidden tab): the next resize fits it.
                }
            };
            refit();

            // Copy and paste the way a desktop terminal does (`keys.clipboardShortcut`).
            // A paste is left to the browser: the key's own paste lands on
            // xterm's focused input, which xterm reads - bracketed where the
            // shell asked for it - with no clipboard permission to ask for.
            const mac = keys.isMacPlatform(navigator.platform ?? "");
            term.attachCustomKeyEventHandler((event) => {
                if (isFindShortcut(event)) {
                    if (event.type === "keydown") {
                        event.preventDefault();
                        setFinding(true);
                    }
                    return false;
                }
                const action = keys.clipboardShortcut(event, term.hasSelection(), mac);
                if (action === "paste") return false;
                if (action !== "copy") return true;
                event.preventDefault();
                const text = term.getSelection();
                // Ctrl+C clears what it copied, so the next one is the interrupt.
                if (!event.shiftKey) term.clearSelection();
                void copyText(shaped(text));
                return false;
            });

            const current: LiveTerminal = { term, send: null, resize: refit, typed: "" };
            // On a phone what is sent is kept for the history, unless the
            // screen never showed it (a password).
            const follow = (data: string): void => {
                if (!phoneRef.current) return;
                const next = phoneTerm.typedLine(current.typed, data);
                current.typed = next.line;
                for (const command of next.sent) {
                    const history = phoneTerm.remember(
                        prefsRef.current.history,
                        command,
                        bufferLines(term).slice(-6).join("\n")
                    );
                    prefsRef.current = { ...prefsRef.current, history };
                    setPrefs(prefsRef.current);
                    phoneTerm.writePrefs(prefsRef.current);
                }
            };
            const scrolled = (): void => {
                const buffer = term.buffer.active;
                setAbove(buffer.viewportY < buffer.baseY);
            };
            const renders = term.onRender?.(scrolled);
            mount.addEventListener("scroll", scrolled, true);
            undo.push(() => {
                renders?.dispose();
                mount.removeEventListener("scroll", scrolled, true);
                setAbove(false);
            });
            live.current = current;
            undo.push(() => {
                live.current = null;
            });
            const onData = term.onData((typed) => {
                const send = current.send;
                if (!send) return;
                follow(typed);
                // The line they went in was sent.
                if (typed === "\r") hideImages();
                const { ctrl, alt } = heldRef.current;
                if (!ctrl && !alt) return send(typed);
                release();
                send(keys.withModifiers(typed, ctrl, alt));
            });
            undo.push(() => onData.dispose());
            // Every size change - the window, the dialog filling it, full screen,
            // a phone's keyboard - refits.
            let frame = 0;
            const observer = new ResizeObserver(() => {
                cancelAnimationFrame(frame);
                frame = requestAnimationFrame(refit);
            });
            observer.observe(mount);
            // A mount held at 80 columns no longer follows its box by itself.
            if (mount.parentElement) observer.observe(mount.parentElement);
            undo.push(() => {
                cancelAnimationFrame(frame);
                observer.disconnect();
            });

            const stop = transportRef.current({
                write: (data, drawn) => term.write(data, drawn),
                size: () => ({ cols: term.cols, rows: term.rows }),
                onResize: (listener) => {
                    const subscription = term.onResize(listener);
                    return () => subscription.dispose();
                },
                refit,
                input: (send) => {
                    current.send = readOnly ? null : send;
                }
            });
            undo.push(stop);
        }

        void start();
        return () => {
            disposed = true;
            for (const step of undo.reverse()) step();
        };
    }, [transportKey, readOnly]);

    const focus = (): void => live.current?.term.focus();

    useEffect(() => live.current?.resize(), [font]);
    // A changed setting is applied to the terminal on screen: it keeps its output.
    useEffect(() => {
        const current = live.current;
        if (!current) return;
        const { options } = current.term;
        options.cursorBlink = !readOnly && looks.blink;
        options.cursorStyle = looks.cursor;
        options.fontFamily = prefsOf.fontStack(looks.family);
        options.lineHeight = looks.lineHeight;
        options.macOptionIsMeta = looks.optionIsMeta;
        options.scrollback = looks.scrollback;
        options.theme = terminalPalette(themeName, looks.ownTheme);
        options.minimumContrastRatio = isLightTheme(themeName, looks.ownTheme) ? 4.5 : 1;
        current.resize();
    }, [looks, readOnly, themeName]);

    /** True when the files were taken, so the browser does nothing with them. */
    const takeFiles = (data: DataTransfer | null): boolean => {
        const upload = linksRef.current?.upload;
        const files = [...(data?.files ?? [])];
        if (readOnly || !upload || files.length === 0) return false;
        void upload(files).then((text) => {
            if (text) {
                live.current?.term.paste(text);
                addImages(files);
            }
            focus();
        });
        return true;
    };

    const closeFind = (): void => {
        setFinding(false);
        focus();
    };

    const copySelection = async (text: string): Promise<void> => {
        if (!text) return;
        contextMenuNotice(
            t((await copyText(shaped(text))) ? "terminal.menu.copied" : "terminal.menu.copyFailed")
        );
    };

    // The menu's Paste has to read the clipboard itself (a key's paste does not):
    // through the one reader the app's menus share, then into xterm's own paste
    // so a shell that asked for bracketed paste gets it.
    const pasteFromMenu = async (): Promise<void> => {
        const read = await readClipboard();
        const current = live.current;
        if (!read.ok) {
            contextMenuNotice(t("terminal.menu.pasteBlocked"));
        } else if (current && read.contents.text) {
            // A shell takes text only: a picture on the clipboard pastes nothing.
            current.term.paste(read.contents.text);
        }
        focus();
    };

    const pressKey = (barKey: keys.BarKey): void => {
        if (barKey === "ctrl" || barKey === "alt") {
            heldRef.current = { ...heldRef.current, [barKey]: !heldRef.current[barKey] };
            setHeld(heldRef.current);
        } else {
            const { ctrl, alt } = heldRef.current;
            const data = keys.barKeySequence(barKey, ctrl, alt);
            const current = live.current;
            if (current) current.typed = phoneTerm.typedLine(current.typed, data).line;
            current?.send?.(data);
            release();
        }
        focus();
    };

    const askPolar = (selection: string): void => {
        if (!polar?.allowed) return;
        const current = live.current;
        const excerpt = keys.terminalExcerpt(current ? bufferLines(current.term) : [], selection, SELECTION_QUOTE_MAX);
        const place = polarPlace ?? label ?? "";
        polar.ask(
            excerpt?.text ?? "",
            excerpt
                ? t(excerpt.source === "selection" ? "terminal.polar.aboutSelection" : "terminal.polar.aboutOutput", {
                      place
                  })
                : t("terminal.polar.aboutNothing", { place }),
            false,
            polarServer
        );
    };

    return (
        <div className={`flex min-w-0 flex-col gap-2 ${fill ? "min-h-0 flex-1" : ""}`}>
            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span
                    className="min-w-0 flex-1 truncate"
                    title={title ? `${label ?? ""} - ${title}` : label}
                >
                    {label}
                    {title ? <span className="opacity-70"> - {title}</span> : null}
                </span>
                {status ? (
                    <span className="min-w-0 max-w-[45%] truncate" title={status} aria-live="polite">
                        {status}
                    </span>
                ) : null}
                <div className="flex shrink-0 items-center gap-0.5">
                    {polar?.allowed ? (
                        <Button
                            size="icon-xs"
                        className={phone ? "size-11" : undefined}
                            variant="ghost"
                            aria-label={t("terminal.toolbar.askPolar")}
                            title={t("terminal.toolbar.askPolar")}
                            onClick={() => askPolar(live.current?.term.getSelection() ?? "")}
                        >
                            <AppLogo appId="polar" size={14} />
                        </Button>
                    ) : null}
                    {coarse && !readOnly ? (
                        <Button
                            size="icon-xs"
                        className={phone ? "size-11" : undefined}
                            variant="ghost"
                            aria-label={t("terminal.toolbar.typeHere")}
                            title={t("terminal.toolbar.typeHere")}
                            onClick={focus}
                        >
                            <Keyboard />
                        </Button>
                    ) : null}
                    <Button
                        size="icon-xs"
                        className={phone ? "size-11" : undefined}
                        variant="ghost"
                        aria-pressed={finding}
                        aria-label={t("terminal.toolbar.find")}
                        title={t("terminal.toolbar.find")}
                        onClick={() => (finding ? closeFind() : setFinding(true))}
                    >
                        <Search />
                    </Button>
                    {readOnly ? null : (
                        <Button
                            size="icon-xs"
                        className={phone ? "size-11" : undefined}
                            variant="ghost"
                            aria-pressed={keysShown}
                            aria-label={t(keysShown ? "terminal.toolbar.hideKeys" : "terminal.toolbar.showKeys")}
                            title={t(keysShown ? "terminal.toolbar.hideKeys" : "terminal.toolbar.showKeys")}
                            onClick={() => change({ keys: !keysShown })}
                        >
                            <Command />
                        </Button>
                    )}
                    {toolbar}
                </div>
            </div>
            {finding ? <TerminalFindBar search={search} onClose={closeFind} /> : null}
            <TerminalImages images={images} onHide={hideImages} />
            {/* The padding is on a box around the mount, never on the mount
                itself: the fit addon sizes the terminal to the mount's computed
                width, which counts padding, so a padded mount got a screen wider
                than its box - drawn over xterm's scrollbar, which then took the
                wheel but could not be dragged. */}
            <div
                className={`${fill ? "min-h-40 flex-1" : height} w-full min-w-0 ${phone && prefs.wide ? "overflow-x-auto overflow-y-hidden overscroll-x-contain" : "overflow-hidden"} rounded-md p-2`}
                style={{ backgroundColor: terminalPalette(themeName, looks.ownTheme).background }}
                onDragOver={(event) => {
                    if (linkTargets?.upload && event.dataTransfer.types.includes("Files"))
                        event.preventDefault();
                }}
                onDrop={(event) => {
                    if (takeFiles(event.dataTransfer)) event.preventDefault();
                }}
                // Ahead of xterm, which would paste nothing for a picture.
                onPasteCapture={(event) => {
                    if (event.clipboardData.getData("text") || !takeFiles(event.clipboardData))
                        return;
                    event.preventDefault();
                    event.stopPropagation();
                }}
                onContextMenu={(event) => {
                    // The terminal's own menu: Polaris's global one would see
                    // only xterm's hidden input, when the click landed on it.
                    event.preventDefault();
                    // Shift keeps the menu within reach when the click pastes.
                    if (looks.rightClickPaste && !readOnly && !event.shiftKey && !coarse) {
                        const text = live.current?.term.getSelection() ?? "";
                        if (text) {
                            void copySelection(text);
                            live.current?.term.clearSelection();
                        } else void pasteFromMenu();
                        return;
                    }
                    setMenu({
                        x: event.clientX,
                        y: event.clientY,
                        selection: live.current?.term.getSelection() ?? ""
                    });
                }}
            >
                <div ref={mountRef} data-terminal-mount className="size-full min-w-0 overflow-hidden" />
            </div>
            <DropdownMenu open={menu !== null} onOpenChange={(open) => (open ? undefined : setMenu(null))}>
                <DropdownMenuTrigger asChild>
                    <span
                        aria-hidden
                        tabIndex={-1}
                        className="pointer-events-none fixed size-0"
                        style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
                    />
                </DropdownMenuTrigger>
                {menu ? (
                    <DropdownMenuContent
                        align="start"
                        sideOffset={2}
                        container={menuContainer}
                        data-terminal-menu
                        onCloseAutoFocus={(event) => {
                            // Back to the terminal, not to the invisible anchor -
                            // unless the menu just opened the find bar.
                            event.preventDefault();
                            if (!findingRef.current && !settingsRef.current) focus();
                        }}
                    >
                        <DropdownMenuItem
                            disabled={!menu.selection}
                            onSelect={() => void copySelection(menu.selection)}
                        >
                            <Copy />
                            {t("terminal.menu.copy")}
                            <MenuShortcut keys="Mod+Shift+C" />
                        </DropdownMenuItem>
                        {readOnly ? null : (
                            <DropdownMenuItem onSelect={() => void pasteFromMenu()}>
                                <ClipboardPaste />
                                {t("terminal.menu.paste")}
                                <MenuShortcut keys="Mod+V" />
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                            onSelect={() => {
                                findingRef.current = true;
                                setFinding(true);
                            }}
                        >
                            <Search />
                            {t("terminal.menu.find")}
                            <MenuShortcut keys="Mod+Shift+F" />
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => live.current?.term.selectAll()}>
                            <TextSelect />
                            {t("terminal.menu.selectAll")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => live.current?.term.clear()}>
                            <Eraser />
                            {t("terminal.menu.clear")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => live.current?.term.reset()}>
                            <RotateCcw />
                            {t("terminal.menu.reset")}
                        </DropdownMenuItem>
                        {phone ? null : (
                            <>
                                <DropdownMenuItem
                                    disabled={font >= keys.TERMINAL_FONT.max}
                                    onSelect={() => change({ font: keys.terminalFont(font + 1) })}
                                >
                                    <AArrowUp />
                                    {t("terminal.menu.larger")}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    disabled={font <= keys.TERMINAL_FONT.min}
                                    onSelect={() => change({ font: keys.terminalFont(font - 1) })}
                                >
                                    <AArrowDown />
                                    {t("terminal.menu.smaller")}
                                </DropdownMenuItem>
                            </>
                        )}
                        {linkTargets?.split ? (
                            <DropdownMenuItem onSelect={() => linksRef.current?.split?.()}>
                                <Columns2 />
                                {t("terminal.menu.split")}
                            </DropdownMenuItem>
                        ) : null}
                        {linkTargets?.commands && !readOnly ? (
                            <DropdownMenuItem onSelect={() => linksRef.current?.commands?.()}>
                                <Zap />
                                {t("terminal.menu.commands")}
                            </DropdownMenuItem>
                        ) : null}
                        {linkTargets?.fork ? (
                            <DropdownMenuItem onSelect={() => linksRef.current?.fork?.()}>
                                <GitFork />
                                {t("terminal.menu.fork")}
                            </DropdownMenuItem>
                        ) : null}
                        {linkTargets?.id ? (
                            <DropdownMenuItem
                                onSelect={() => void copySelection(linksRef.current?.id ?? "")}
                            >
                                <Hash />
                                {t("terminal.menu.copyId")}
                            </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                            onSelect={() => {
                                settingsRef.current = true;
                                setSettings(true);
                            }}
                        >
                            <Settings2 />
                            {t("terminal.menu.settings")}
                        </DropdownMenuItem>
                        {polar?.allowed ? (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => askPolar(menu.selection)}>
                                    <AppLogo appId="polar" size={16} />
                                    {t(menu.selection ? "terminal.menu.askPolarSelection" : "terminal.menu.askPolar")}
                                </DropdownMenuItem>
                            </>
                        ) : null}
                    </DropdownMenuContent>
                ) : null}
            </DropdownMenu>
            <TerminalSettingsDialog
                open={settings}
                onOpenChange={setSettings}
                value={looks}
                onChange={changeLooks}
            />
            {!keysShown ? null : phone ? (
                <PhoneTerminalBar
                    inset={inset}
                    above={above}
                    onBottom={() => {
                        live.current?.term.scrollToBottom();
                        setAbove(false);
                    }}
                    ctrl={held.ctrl}
                    prefs={prefs}
                    onPrefs={changePrefs}
                    onKey={pressKey}
                    onType={(data) => {
                        // Through xterm, so a held Ctrl and the history see it.
                        live.current?.term.input(data);
                        focus();
                    }}
                    onPaste={() => void pasteFromMenu()}
                    screenText={() => {
                        const term = live.current?.term;
                        if (!term) return "";
                        return (
                            keys.terminalExcerpt(bufferLines(term), term.getSelection(), SELECTION_QUOTE_MAX)?.text ?? ""
                        );
                    }}
                    onCopy={(text) => void copySelection(text)}
                />
            ) : (
                <KeyBar held={held} inset={inset} onKey={pressKey} />
            )}
            {children}
        </div>
    );
}

const KEY_ICON = { up: ArrowUp, down: ArrowDown, left: ArrowLeft, right: ArrowRight } as const;

/** How far the on-screen keyboard covers the window, kept current as it opens,
 *  closes and changes height. Zero where the browser cannot say. */
function useKeyboardInset(): number {
    const [inset, setInset] = useState(0);
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const measure = () => setInset(keys.keyboardInset(window.innerHeight, viewport.height, viewport.offsetTop));
        measure();
        viewport.addEventListener("resize", measure);
        viewport.addEventListener("scroll", measure);
        return () => {
            viewport.removeEventListener("resize", measure);
            viewport.removeEventListener("scroll", measure);
        };
    }, []);
    return inset;
}

/**
 * The keys a keyboard may lack - Escape, Tab, Ctrl and Alt for the next key,
 * the arrows, the shell's symbols, ^C ^D ^L - shown by default on a touch
 * screen and switched on or off from the header anywhere. Under the terminal
 * while the on-screen keyboard is down; pinned just above it while it is up,
 * the way Termius and Blink do it. A press never takes the focus, so the
 * keyboard stays where it is.
 */
function KeyBar({
    held,
    inset,
    onKey
}: {
    held: { ctrl: boolean; alt: boolean };
    inset: number;
    onKey: (key: keys.BarKey) => void;
}) {
    const t = useTranslations("common");
    return (
        <div
            role="toolbar"
            aria-label={t("terminal.keys.bar")}
            style={inset > 0 ? { bottom: inset } : undefined}
            className={`flex min-w-0 gap-1 overflow-x-auto ${
                inset > 0 ? "fixed inset-x-0 z-50 border-t border-border bg-elevated px-2 py-1" : ""
            }`}
        >
            {keys.BAR_KEYS.map((key) => {
                const Icon = key === "up" || key === "down" || key === "left" || key === "right" ? KEY_ICON[key] : null;
                const named = key === "esc" || key === "tab" || key === "ctrl" || key === "alt";
                const name = named ? t(`terminal.keys.${key}Name`) : t(`terminal.keys.${key}`);
                const face = keys.barKeyFace(key) ?? (named ? t(`terminal.keys.${key}`) : null);
                const modifier = key === "ctrl" || key === "alt";
                const on = modifier && held[key];
                return (
                    <button
                        key={key}
                        type="button"
                        aria-label={name}
                        title={name}
                        aria-pressed={modifier ? on : undefined}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onKey(key)}
                        className={`grid min-h-11 min-w-11 shrink-0 place-items-center rounded-md px-2 font-mono text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-8 ${
                            on ? "bg-primary text-primary-foreground" : "bg-muted text-foreground active:bg-card-hover"
                        }`}
                    >
                        {Icon ? <Icon className="size-4" aria-hidden /> : face}
                    </button>
                );
            })}
        </div>
    );
}
