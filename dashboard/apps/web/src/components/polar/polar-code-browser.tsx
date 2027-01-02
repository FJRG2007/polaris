"use client";

/**
 * The session's worker browser, live: the frames its headless Chromium paints
 * (session-browser-protocol.ts) drawn on a canvas, and the person's pointer,
 * wheel and keys sent back while the agent is not driving it.
 */

import * as ui from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as protocol from "@/lib/agents/session-browser-protocol";
import { BrowserTools } from "@/components/polar/browser-tools";
import { runAction } from "@/lib/run-action";
import * as history from "@/lib/polar/browser-history";
import { TOUCH_TARGET } from "@/components/use-phone";
import { interruptSessionAction } from "@/components/agents/sessions/actions";
import { readStored, writeStored } from "@/lib/polar/stored";
import * as bars from "@/components/polar/browser-page-bars";
import * as annotate from "@/components/polar/browser-annotate";
import { BrowserSelect } from "@/components/polar/browser-select";
import * as addresses from "@/lib/polar/browser-address";
import { useAsked } from "@/lib/polar/workbench/ui-requests";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { BrowserLogPanel } from "@/components/polar/browser-log";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { filesForSession, pickForSession } from "@/components/polar/workbench/pane";
import { PICKER_CHANNEL, PICKS_MAX, readPickerMessage } from "@/lib/agents/preview-picker";
import * as icons from "lucide-react";

/** How long to wait before dialing the stream again after it ended. */
const RETRY_MS = 3_000;

type Problem = { message: string; failure: string } | null;

export function BrowserPane({
    sessionId,
    live,
    active
}: {
    sessionId: string;
    live: boolean;
    /** On screen: the stream runs only while somebody can see it. */
    active: boolean;
}) {
    const t = useTranslations("polar");
    const canvas = useRef<HTMLCanvasElement>(null);
    const [stopping, setStopping] = useState(false);
    const [stopError, setStopError] = useState<string | null>(null);

    /** Interrupts the agent's turn, which hands the page back to the person. */
    const stopAgent = async () => {
        setStopping(true);
        setStopError(null);
        const result = await runAction(() => interruptSessionAction(sessionId), setStopError);
        setStopping(false);
        if (result?.error) setStopError(result.error);
    };
    const [state, setState] = useState<protocol.BrowserState | null>(null);
    const [painted, setPainted] = useState(false);
    const [problem, setProblem] = useState<Problem>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [address, setAddress] = useState("");
    const editing = useRef(false);
    const [actual, setActual] = useState(false);
    const [visits, setVisits] = useState<readonly history.Visit[]>([]);
    useEffect(() => {
        setVisits(history.parseVisits(readStored(history.visitsKey(sessionId))));
    }, [sessionId]);
    const seen = state?.status === "ready" ? state.url : "";
    const seenTitle = state?.title ?? "";
    useEffect(() => {
        if (!seen) return;
        setVisits((list) => {
            const next = history.visited(list, seen, seenTitle);
            if (next !== list)
                writeStored(history.visitsKey(sessionId), JSON.stringify(next));
            return next;
        });
    }, [seen, seenTitle, sessionId]);
    const endpoint = `/api/agents/sessions/${encodeURIComponent(sessionId)}/browser`;
    const toast = ui.useToast();
    const [choose, chooser] = useChooseFiles();
    const [engine, setEngine] = useState<addresses.SearchEngine>("duckduckgo");
    useEffect(() => {
        setEngine(addresses.engineOf(readStored(addresses.ENGINE_KEY)));
    }, []);
    const [phoneAgent, setPhoneAgent] = useState(false);
    const [scheme, setScheme] = useState<"" | "light" | "dark">("");
    const [finding, setFinding] = useState(false);
    const [found, setFound] = useState<number | null>(null);
    const [logging, setLogging] = useState(false);
    const [picking, setPicking] = useState(false);
    const [drawing, setDrawing] = useState(false);
    const [picks, setPicks] = useState<readonly annotate.Annotated[]>([]);
    const picked = useRef(0);
    const addressBox = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!live || !active) return;
        const controller = new AbortController();
        let retry: number | undefined;
        const connect = async () => {
            try {
                const response = await fetch(endpoint, {
                    signal: controller.signal,
                    cache: "no-store"
                });
                if (!response.ok || !response.body) {
                    const body = (await response.json().catch(() => ({}))) as {
                        error?: string;
                        failure?: string;
                    };
                    setProblem({
                        message: body.error ?? t("code.browser.failed"),
                        failure: body.failure ?? ""
                    });
                    if (response.status === 401 || body.failure === "gone") return;
                } else {
                    setProblem(null);
                    const reader = response.body.getReader();
                    const packets = new protocol.PacketReader();
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        for (const packet of packets.push(value)) {
                            if (packet.kind === protocol.KIND_STATE) {
                                setState(packet.state);
                                if (!editing.current) setAddress(packet.state.url);
                                continue;
                            }
                            const bitmap = await createImageBitmap(
                                new Blob([packet.jpeg as BlobPart], { type: "image/jpeg" })
                            );
                            const target = canvas.current;
                            const context = target?.getContext("2d");
                            if (target && context) {
                                if (target.width !== packet.width) target.width = packet.width;
                                if (target.height !== packet.height) target.height = packet.height;
                                context.drawImage(bitmap, 0, 0, packet.width, packet.height);
                                setPainted(true);
                            }
                            bitmap.close();
                        }
                    }
                }
            } catch {
                if (controller.signal.aborted) return;
                setProblem({ message: t("code.browser.failed"), failure: "" });
            }
            if (!controller.signal.aborted) retry = window.setTimeout(connect, RETRY_MS);
        };
        void connect();
        return () => {
            controller.abort();
            window.clearTimeout(retry);
        };
    }, [endpoint, live, active, t]);

    const send = useCallback(
        async (input: protocol.BrowserInput) => {
            const response = await fetch(endpoint, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(input)
            }).catch(() => null);
            if (!response) return setNotice(t("code.browser.failed"));
            const body = (await response.json().catch(() => ({}))) as {
                error?: string;
                result?: unknown;
            };
            if (!response.ok) return setNotice(body.error ?? t("code.browser.failed"));
            setNotice(null);
            return body.result;
        },
        [endpoint, t]
    );

    const point = (event: { clientX: number; clientY: number }) => {
        const box = canvas.current?.getBoundingClientRect();
        if (!box || box.width === 0 || box.height === 0) return null;
        const clamp = (value: number) => Math.min(1, Math.max(0, value));
        return {
            x: clamp((event.clientX - box.left) / box.width),
            y: clamp((event.clientY - box.top) / box.height)
        };
    };
    const buttonOf = (button: number) =>
        button === 1 ? "middle" : button === 2 ? "right" : "left";
    // What was typed in "Go to" waits for the browser to start.
    useAsked(
        `browse:${sessionId}`,
        active && state?.status === "ready" && !state.agentDriving,
        (url) => void send({ kind: "navigate", action: "open", url })
    );
    const lastMove = useRef(0);
    const driving = state?.agentDriving ?? false;
    const usable = state?.status === "ready" && !driving;
    // A session booted before these keeps what it had.
    const extended = (state?.revision ?? 1) >= 2;
    const full = (state?.revision ?? 1) >= 4;
    const keepPage = async (what: "page" | "pdf") => {
        const kept = (await send({ kind: "keep", what })) as { id?: unknown } | null | undefined;
        if (typeof kept?.id !== "string") return;
        const link = document.createElement("a");
        link.href = `${endpoint}?download=${encodeURIComponent(kept.id)}`;
        link.download = "";
        link.click();
    };
    const copySelected = async () => {
        const found = (await send({ kind: "copy" })) as { text?: unknown } | null | undefined;
        if (typeof found?.text !== "string" || !found.text) return;
        await writeClipboardText(found.text).then(
            () => toast.show({ title: t("bench.copied") }),
            () => toast.show({ title: t("bench.editor.copyFailed") })
        );
    };
    const blank = extended && state?.status === "ready" && state.url === "about:blank";

    const pickAt = async (at: { x: number; y: number }) => {
        const element = await send({ kind: "pick", ...at });
        // The page wrote it: read and cut exactly as a preview's pick is.
        const message = readPickerMessage({ type: PICKER_CHANNEL, action: "picked", element });
        if (message?.action !== "picked") return;
        picked.current += 1;
        const one: annotate.Annotated = {
            key: picked.current,
            element: message.element,
            intent: "change",
            note: "",
            picture: await annotate.cutOut(canvas.current, message.element.box, picked.current)
        };
        setPicks((list) => [...list, one].slice(-PICKS_MAX));
    };
    const addPicks = () => {
        const taken = picks.map(({ element, intent, note }) =>
            pickForSession(
                sessionId,
                note.trim() ? { ...element, note: { intent, text: note.trim() } } : element
            )
        );
        if (!taken.every(Boolean)) return void toast.show({ title: t("code.browser.openChat") });
        const pictures = picks.flatMap((pick) => pick.picture ?? []);
        if (pictures.length > 0) filesForSession(sessionId, pictures);
        setPicks([]);
        setPicking(false);
    };
    const upload = async (multiple: boolean) => {
        const files = await choose({ multiple });
        if (files.length > 0) await give(files);
    };
    /** Hands files to the page's file field, or drops them on a point of it. */
    const give = async (files: readonly File[], at?: { x: number; y: number }) => {
        const size = files.reduce((sum, file) => sum + file.size, 0);
        if (files.length > protocol.UPLOAD_MAX_FILES || size > protocol.UPLOAD_MAX_BYTES)
            return setNotice(t("code.browser.uploadTooLarge"));
        const read = (file: File) =>
            new Promise<{ name: string; data: string }>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () =>
                    resolve({ name: file.name, data: String(reader.result).split(",")[1] ?? "" });
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(file);
            });
        try {
            const response = await fetch(endpoint, {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ files: await Promise.all(files.map(read)), at })
            });
            const body = (await response.json().catch(() => ({}))) as { error?: string };
            setNotice(response.ok ? null : (body.error ?? t("code.browser.failed")));
        } catch {
            setNotice(t("code.browser.failed"));
        }
    };

    if (!live)
        return (
            <ui.EmptyState
                icon={<icons.MousePointer2 className="size-5" />}
                title={t("code.browser.ended")}
            />
        );
    if (problem && !state) {
        return (
            <ui.EmptyState
                icon={<icons.MousePointer2 className="size-5" />}
                title={problem.message}
                description={
                    problem.failure === "closed" ? t("code.browser.closedHint") : undefined
                }
            />
        );
    }
    if (!state) {
        return (
            <div className="flex h-full flex-col gap-2" aria-busy>
                <ui.Skeleton className="h-8 w-full" />
                <ui.Skeleton className="aspect-[16/10] w-full" />
            </div>
        );
    }

    return (
        <div
            className="flex h-full min-w-0 flex-col gap-2"
            onKeyDown={(event) => {
                const mod = event.ctrlKey || event.metaKey;
                const key = event.key.toLowerCase();
                if (!mod || !extended) return;
                if (key === "f") {
                    event.preventDefault();
                    setFinding(true);
                } else if (key === "c" && event.shiftKey) {
                    event.preventDefault();
                    setPicking((now) => !now);
                }
            }}
        >
            {chooser}
            {extended && state.status === "ready" ? (
                <bars.BrowserTabs
                    tabs={state.tabs ?? []}
                    disabled={!usable}
                    full={(state.tabs?.length ?? 0) >= protocol.TABS_MAX}
                    onNew={() => {
                        void send({ kind: "tab", action: "new" });
                        setAddress("");
                        window.setTimeout(() => addressBox.current?.focus(), 0);
                    }}
                    onSelect={(id) => void send({ kind: "tab", action: "select", id })}
                    onClose={(id) => void send({ kind: "tab", action: "close", id })}
                />
            ) : null}
            <form
                className="flex min-w-0 items-center gap-1"
                onSubmit={(event) => {
                    event.preventDefault();
                    editing.current = false;
                    void send({
                        kind: "navigate",
                        action: "open",
                        url: addresses.addressToOpen(address, engine)
                    });
                }}
            >
                <ui.Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={!usable}
                    aria-label={t("code.browser.back")}
                    onClick={() => void send({ kind: "navigate", action: "back" })}
                >
                    <icons.ArrowLeft className="size-4 shrink-0" />
                </ui.Button>
                <ui.Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={!usable}
                    aria-label={t("code.browser.forward")}
                    onClick={() => void send({ kind: "navigate", action: "forward" })}
                >
                    <icons.ArrowRight className="size-4 shrink-0" />
                </ui.Button>
                <ui.Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={!usable}
                    aria-label={t("code.browser.reload")}
                    onClick={() => void send({ kind: "navigate", action: "reload" })}
                >
                    <icons.RotateCw className="size-4 shrink-0" />
                </ui.Button>
                <ui.Input
                    ref={addressBox}
                    className="min-w-0 flex-1"
                    value={address}
                    disabled={!usable}
                    aria-label={t("code.browser.address")}
                    placeholder={t("code.browser.addressHint")}
                    onFocus={() => (editing.current = true)}
                    onBlur={() => (editing.current = false)}
                    onChange={(event) => setAddress(event.target.value)}
                />
            </form>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {driving ? (
                    <ui.Badge variant="primary" className="shrink-0 gap-1">
                        <icons.Bot className="size-3 shrink-0" />
                        {t("code.browser.agentDriving")}
                    </ui.Badge>
                ) : null}
                {driving && live ? (
                    <ui.Button
                        size="sm"
                        variant="outline"
                        className={`shrink-0 ${TOUCH_TARGET}`}
                        disabled={stopping}
                        onClick={() => void stopAgent()}
                    >
                        <icons.Square className="size-3 shrink-0" />
                        {t("code.browser.stopAgent")}
                    </ui.Button>
                ) : null}
                {stopError ? (
                    <span role="alert" className="min-w-0 text-danger">
                        {stopError}
                    </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate" title={state.title || state.url}>
                    {state.status === "installing"
                        ? t("code.browser.installing")
                        : state.status === "failed"
                          ? t("code.browser.startFailed")
                          : state.status === "idle"
                            ? t("code.browser.idle")
                            : state.title || state.url}
                </span>
                <BrowserTools
                    canvas={canvas}
                    sessionId={sessionId}
                    keeps={
                        full
                            ? {
                                  onKeep: (what) => void keepPage(what),
                                  scheme,
                                  onScheme: (next) => {
                                      setScheme(next);
                                      void send({ kind: "scheme", scheme: next });
                                  }
                              }
                            : null
                    }
                    actual={actual}
                    onActual={setActual}
                    visited={visits}
                    onForget={() => {
                        setVisits([]);
                        writeStored(history.visitsKey(sessionId), "[]");
                    }}
                    usable={usable}
                    onOpen={(url) => void send({ kind: "navigate", action: "open", url })}
                    onType={(text) => void send({ kind: "text", value: text })}
                    engine={engine}
                    onEngine={(next) => {
                        setEngine(next);
                        writeStored(addresses.ENGINE_KEY, next);
                    }}
                    page={
                        extended
                            ? {
                                  picking,
                                  onPicking: () => setPicking((now) => !now),
                                  drawing,
                                  onDrawing: () => setDrawing((now) => !now),
                                  onFind: () => setFinding(true),
                                  logging,
                                  onLogging: () => setLogging((now) => !now),
                                  phoneAgent,
                                  onPhoneAgent: () => {
                                      const next = !phoneAgent;
                                      setPhoneAgent(next);
                                      void send({ kind: "agent", device: next ? "phone" : "desktop" });
                                  }
                              }
                            : null
                    }
                />
            </div>
            {finding ? (
                <bars.BrowserFindBar
                    found={found}
                    disabled={!usable}
                    onFind={(text, back) =>
                        void send({ kind: "find", text, back }).then((result) => {
                            const count = (result as { count?: unknown } | null | undefined)?.count;
                            setFound(typeof count === "number" ? count : null);
                        })
                    }
                    onClose={() => {
                        setFinding(false);
                        setFound(null);
                    }}
                />
            ) : null}
            {state.dialog ? (
                <bars.BrowserDialogBar
                    key={`${state.dialog.type}:${state.dialog.message}`}
                    dialog={state.dialog}
                    onAnswer={(accept, text, user) =>
                        void send({ kind: "dialog", accept, text, user })
                    }
                />
            ) : null}
            {state.chooser ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-card p-2 text-sm">
                    <span className="min-w-0 flex-1 basis-40">{t("code.browser.wantsFile")}</span>
                    <ui.Button
                        type="button"
                        size="sm"
                        disabled={!usable}
                        onClick={() => void upload(state.chooser?.multiple === true)}
                    >
                        {t("code.browser.chooseFile")}
                    </ui.Button>
                </div>
            ) : null}
            <bars.BrowserDownloads
                downloads={state.downloads ?? []}
                href={(id) => `${endpoint}?download=${encodeURIComponent(id)}`}
            />
            {notice ? (
                <p role="alert" className="text-xs text-muted-foreground">
                    {notice}
                </p>
            ) : null}
            {drawing ? (
                <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                    <annotate.DrawBoard
                        source={canvas}
                        onDiscard={() => setDrawing(false)}
                        onDone={(file) => {
                            if (!filesForSession(sessionId, [file]))
                                return void toast.show({ title: t("code.browser.openChat") });
                            setDrawing(false);
                        }}
                    />
                </div>
            ) : null}
            {/* Kept mounted while drawing: the stream goes on painting it. */}
            <div
                className={`relative min-h-0 flex-1 overflow-auto overscroll-contain rounded-md border bg-muted/30 ${drawing ? "hidden" : ""} ${driving ? "border-primary" : ""}`}
            >
                {driving ? (
                    // The agent is the one using this page.
                    <div
                        aria-hidden
                        className="pointer-events-none sticky top-0 z-10 h-0 w-full"
                    >
                        <div className="absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-primary/30 to-transparent" />
                    </div>
                ) : null}
                <div className={`relative ${actual ? "w-max" : "w-full"}`}>
                    <canvas
                        ref={canvas}
                        width={protocol.BROWSER_VIEWPORT.width}
                        height={protocol.BROWSER_VIEWPORT.height}
                        tabIndex={0}
                        aria-label={t("code.browser.view")}
                        className={`block h-auto ${actual ? "w-auto max-w-none" : "w-full"} outline-none focus-visible:ring-2 focus-visible:ring-ring ${usable ? (picking ? "cursor-crosshair" : "cursor-default") : "cursor-not-allowed"} ${painted ? "" : "invisible"}`}
                        onContextMenu={(event) => event.preventDefault()}
                        onPointerDown={(event) => {
                            event.currentTarget.focus();
                            const at = point(event);
                            if (picking) {
                                if (usable && at) void pickAt(at);
                                return;
                            }
                            if (usable && at)
                                void send({
                                    kind: "pointer",
                                    phase: "down",
                                    button: buttonOf(event.button),
                                    ...at
                                });
                        }}
                        onPointerUp={(event) => {
                            const at = point(event);
                            if (usable && at && !picking)
                                void send({
                                    kind: "pointer",
                                    phase: "up",
                                    button: buttonOf(event.button),
                                    ...at
                                });
                        }}
                        onPointerMove={(event) => {
                            // Hover only matters a few times a second; each one is a request.
                            const now = performance.now();
                            if (!usable || now - lastMove.current < 100) return;
                            lastMove.current = now;
                            const at = point(event);
                            if (at)
                                void send({ kind: "pointer", phase: "move", button: "left", ...at });
                        }}
                        onWheel={(event) => {
                            const at = point(event);
                            if (usable && at)
                                void send({
                                    kind: "wheel",
                                    deltaX: event.deltaX,
                                    deltaY: event.deltaY,
                                    ...at
                                });
                        }}
                        onDragOver={(event) => {
                            if (full && usable && event.dataTransfer.types.includes("Files")) event.preventDefault();
                        }}
                        onDrop={(event) => {
                            const files = [...event.dataTransfer.files];
                            const at = point(event);
                            if (!full || !usable || !at || files.length === 0) return;
                            event.preventDefault();
                            event.stopPropagation();
                            void give(files, at);
                        }}
                        onPaste={(event) => {
                            const text = event.clipboardData.getData("text").slice(0, 2000);
                            if (!usable || !text) return;
                            event.preventDefault();
                            void send({ kind: "text", value: text });
                        }}
                        onKeyDown={(event) => {
                            if (!usable) return;
                            // The paste chord is left to this browser: its paste
                            // event carries the text into the page.
                            const paste =
                                (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
                            if (paste) return;
                            // What is selected there is copied here; the page hears the keys too.
                            if (
                                full &&
                                (event.ctrlKey || event.metaKey) &&
                                !event.shiftKey &&
                                event.key.toLowerCase() === "c"
                            )
                                void copySelected();
                            // The pane's own chords stay with it.
                            const key = event.key.toLowerCase();
                            const mod = event.ctrlKey || event.metaKey;
                            if (extended && mod && (key === "f" || (key === "c" && event.shiftKey)))
                                return;
                            if (picking && event.key === "Escape") return setPicking(false);
                            event.preventDefault();
                            const modifiers = [
                                ...(event.shiftKey ? ["shift" as const] : []),
                                ...(event.ctrlKey ? ["control" as const] : []),
                                ...(event.altKey ? ["alt" as const] : []),
                                ...(event.metaKey ? ["meta" as const] : [])
                            ];
                            void send({
                                kind: "key",
                                phase: "down",
                                key: event.key,
                                code: event.code,
                                modifiers
                            });
                        }}
                        onKeyUp={(event) => {
                            if (!usable) return;
                            event.preventDefault();
                            void send({
                                kind: "key",
                                phase: "up",
                                key: event.key,
                                code: event.code,
                                modifiers: []
                            });
                        }}
                    />
                    <annotate.PickOutlines picks={picks} />
                    {driving && state.cursor ? <annotate.AgentCursor at={state.cursor} /> : null}
                    {state.select && !picking ? (
                        <BrowserSelect
                            key={`${state.select.box.x}:${state.select.box.y}`}
                            select={state.select}
                            disabled={!usable}
                            onChoose={(index) => {
                                void send({ kind: "choose", index });
                                canvas.current?.focus();
                            }}
                        />
                    ) : null}
                </div>
                {blank && visits.length > 0 ? (
                    <ul
                        aria-label={t("code.browser.history")}
                        className="absolute inset-0 grid auto-rows-min grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2 overflow-y-auto overscroll-contain bg-card p-3"
                    >
                        {visits.slice(0, 12).map((visit) => (
                            <li key={visit.url} className="min-w-0">
                                <button
                                    type="button"
                                    disabled={!usable}
                                    title={visit.url}
                                    className="w-full min-w-0 rounded-md border p-3 text-start text-xs hover:bg-muted"
                                    onClick={() =>
                                        void send({ kind: "navigate", action: "open", url: visit.url })
                                    }
                                >
                                    <span className="block truncate">{visit.title || visit.url}</span>
                                    <span className="block truncate text-muted-foreground">
                                        {visit.url}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                {!painted ? (
                    <div className="absolute inset-0 flex items-center justify-center p-4">
                        <ui.EmptyState
                            icon={<icons.MousePointer2 className="size-5" />}
                            title={
                                state.status === "installing"
                                    ? t("code.browser.installing")
                                    : t("code.browser.idle")
                            }
                            description={t("code.browser.idleHint")}
                        />
                    </div>
                ) : null}
            </div>
            <annotate.AnnotationTray
                picks={picks}
                onChange={setPicks}
                onSend={addPicks}
                onClear={() => setPicks([])}
            />
            {logging && active ? <BrowserLogPanel endpoint={endpoint} /> : null}
        </div>
    );
}
