"use client";

/**
 * A connector's own page under the step that called it (MCP Apps,
 * `lib/polar/connectors/app-shared.ts`): a form, a board, a map, whatever its
 * server drew for the answer.
 *
 * The frame has an opaque origin and the policy built from what its server
 * declared. It speaks JSON-RPC over `postMessage`; everything it asks for is
 * answered here, and a tool it wants to run goes through the same answer the
 * person set for that tool, with the same card when that answer is "ask".
 */

import { cn, Skeleton } from "@polaris/ui";
import { Maximize2, Minimize2 } from "lucide-react";
import * as app from "@/lib/polar/connectors/app-shared";
import { appStyle } from "@/lib/polar/connectors/app-style";
import { setAppNote } from "@/components/polar/visuals/app-notes";
import { readTheme } from "@/components/polar/visuals/visual-canvas";
import { Confirmation } from "@/components/polar/elements/confirmation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

/** Tallest a page gets in the chat: past it, it scrolls inside. */
const HEIGHT_MOST = 900;
const HEIGHT_FIRST = 160;
/** Calls waiting on the person at once; a page asking for more is refused. */
const ASKING_MOST = 5;
/** Pages kept read, so a chat with ten answers of one tool reads it once. */
const PAGES_MOST = 20;

const pages = new Map<string, Promise<app.AppPage>>();

/** The tool a page wants to run, as the server names it. */
interface Wanted {
    name: string;
    title: string;
    destructive: boolean;
}

/** What the server said no with, by its code. */
class AppRefusal extends Error {
    constructor(
        code: string,
        readonly wanted: Wanted | null = null
    ) {
        super(code);
    }
}

async function askServer<T>(connector: string, body: object): Promise<T> {
    const response = await fetch(`/api/polar/connectors/${connector}/app`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    const read = (await response.json().catch(() => null)) as
        (T & Wanted & { error?: string }) | null;
    if (response.ok && read) return read;
    const code = read?.error ?? "failed";
    throw new AppRefusal(code, code === "needs_approval" ? read : null);
}

function readPage(connector: string, uri: string): Promise<app.AppPage> {
    const key = `${connector} ${uri}`;
    const held = pages.get(key);
    if (held) return held;
    const reading = askServer<{ page: app.AppPage }>(connector, { op: "open", uri }).then(
        ({ page }) => page
    );
    pages.set(key, reading);
    reading.catch(() => pages.delete(key));
    const oldest = pages.keys().next().value;
    if (pages.size > PAGES_MOST && oldest !== undefined) pages.delete(oldest);
    return reading;
}

interface Asking extends Wanted {
    key: string;
    input: unknown;
    answer: (approved: boolean) => void;
}

export function ConnectorApp({
    call,
    callId,
    input,
    onAsk
}: {
    call: app.AppCall;
    callId: string;
    input: unknown;
    /** Sends a line as the person's next message; absent while Polar answers. */
    onAsk?: (text: string) => void;
}) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const box = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLIFrameElement>(null);
    const [seen, setSeen] = useState(false);
    const [page, setPage] = useState<app.AppPage | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [height, setHeight] = useState(HEIGHT_FIRST);
    const [full, setFull] = useState(false);
    const [asking, setAsking] = useState<Asking[]>([]);
    const waiting = useRef(0);
    const serial = useRef(0);
    const started = useRef(false);
    const live = useRef({ onAsk, input, call });
    live.current = { onAsk, input, call };

    // A long chat reopened does not read the pages nobody scrolls back to.
    useEffect(() => {
        const node = box.current;
        if (seen || !node) return;
        if (typeof IntersectionObserver === "undefined") return setSeen(true);
        const observer = new IntersectionObserver(
            (entries) => entries.some((entry) => entry.isIntersecting) && setSeen(true),
            { rootMargin: "400px" }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [seen]);

    useEffect(() => {
        if (!seen) return;
        let current = true;
        setFailed(false);
        readPage(call.connector, call.uri).then(
            (read) => current && setPage(read),
            () => current && setFailed(true)
        );
        return () => {
            current = false;
        };
    }, [seen, attempt, call.connector, call.uri]);

    const post = useCallback((message: object) => {
        // "*" is the only target a sandboxed frame's origin can be named by.
        frame.current?.contentWindow?.postMessage({ jsonrpc: "2.0", ...message }, "*");
    }, []);

    const context = useCallback(() => {
        const wide = document.fullscreenElement === box.current;
        const theme = readTheme();
        return {
            theme: theme.scheme === "dark" ? "dark" : "light",
            styles: { variables: appStyle(theme.vars) },
            displayMode: wide ? "fullscreen" : "inline",
            availableDisplayModes: document.fullscreenEnabled
                ? ["inline", "fullscreen"]
                : ["inline"],
            containerDimensions: {
                width: frame.current?.clientWidth ?? 0,
                ...(wide
                    ? { height: frame.current?.clientHeight ?? 0 }
                    : { maxHeight: HEIGHT_MOST })
            },
            locale,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            userAgent: "Polaris",
            platform: "web",
            deviceCapabilities: {
                touch: matchMedia("(pointer: coarse)").matches,
                hover: matchMedia("(hover: hover)").matches
            }
        };
    }, [locale]);

    const showFull = useCallback(async (wanted: boolean) => {
        try {
            if (wanted) await box.current?.requestFullscreen();
            else if (document.fullscreenElement === box.current) await document.exitFullscreen();
        } catch {
            // The browser said no: the page is told the size it still has.
        }
        return document.fullscreenElement === box.current ? "fullscreen" : "inline";
    }, []);

    /** One of the server's own tools, asking the person first when theirs to say. */
    const callTool = useCallback(async (params: Record<string, unknown>) => {
        const { connector } = live.current.call;
        const tool = typeof params.name === "string" ? params.name : "";
        const given = params.arguments ?? {};
        const body = { op: "call", tool, input: given };
        let wanted: Wanted;
        try {
            return (await askServer<{ result: unknown }>(connector, body)).result;
        } catch (error) {
            if (!(error instanceof AppRefusal) || !error.wanted) throw error;
            wanted = error.wanted;
        }
        if (waiting.current >= ASKING_MOST) throw new AppRefusal("busy");
        waiting.current += 1;
        const key = String((serial.current += 1));
        const approved = await new Promise<boolean>((answer) =>
            setAsking((all) => [...all, { ...wanted, key, input: given, answer }])
        );
        waiting.current -= 1;
        setAsking((all) => all.filter((one) => one.key !== key));
        if (!approved) throw new AppRefusal("denied");
        return (await askServer<{ result: unknown }>(connector, { ...body, approved })).result;
    }, []);

    const answerRequest = useCallback(
        async ({ method, params }: app.AppRequest): Promise<unknown> => {
            // Only as the answer to a press: a page never speaks, opens or
            // leaves the chat for the person on its own.
            const pressed = navigator.userActivation?.isActive ?? false;
            switch (method) {
                case "ui/initialize":
                    // Loaded again, by itself: it is told everything again.
                    started.current = false;
                    return {
                        protocolVersion: app.APP_PROTOCOL,
                        hostInfo: { name: "Polaris", version: "1.0.0" },
                        hostCapabilities: {
                            openLinks: {},
                            serverTools: {},
                            serverResources: {},
                            logging: {}
                        },
                        hostContext: context()
                    };
                case "ping":
                    return {};
                case "tools/call":
                    return callTool(params);
                case "resources/read": {
                    const read = { op: "read", uri: params.uri };
                    const { connector } = live.current.call;
                    return (await askServer<{ result: unknown }>(connector, read)).result;
                }
                case "ui/open-link": {
                    const url = app.appLink(params);
                    if (!url || !pressed) throw new AppRefusal("denied");
                    window.open(url, "_blank", "noopener,noreferrer");
                    return {};
                }
                case "ui/message": {
                    const text = app.appMessageText(params);
                    if (!text || !pressed || !live.current.onAsk) throw new AppRefusal("denied");
                    live.current.onAsk(text);
                    return {};
                }
                case "ui/update-model-context":
                    setAppNote(callId, {
                        connector: live.current.call.name,
                        text: app.appContextText(params)
                    });
                    return {};
                case "ui/request-display-mode":
                    return { mode: await showFull(params.mode === "fullscreen") };
                default:
                    return undefined;
            }
        },
        [callId, callTool, context, showFull]
    );

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const source = frame.current?.contentWindow;
            if (!source || event.source !== source || event.origin !== "null") return;
            const message = app.readAppMessage(event.data);
            if (!message) return;
            if ("request" in message) {
                const { id } = message.request;
                answerRequest(message.request).then(
                    (result) =>
                        post(
                            result === undefined
                                ? { id, error: { code: -32601, message: "Method not found" } }
                                : { id, result }
                        ),
                    (error: unknown) =>
                        post({
                            id,
                            error: {
                                code: -32000,
                                message: error instanceof AppRefusal ? error.message : "failed"
                            }
                        })
                );
                return;
            }
            const { method, params } = message.notice;
            if (method === "ui/notifications/initialized" && !started.current) {
                started.current = true;
                post({
                    method: "ui/notifications/tool-input",
                    params: { arguments: live.current.input ?? {} }
                });
                post({
                    method: "ui/notifications/tool-result",
                    params: live.current.call.result
                });
            } else if (
                method === "ui/notifications/size-changed" &&
                typeof params.height === "number" &&
                Number.isFinite(params.height) &&
                // Its size while it fills the screen is not its size in the chat.
                document.fullscreenElement !== box.current
            ) {
                setHeight(Math.min(HEIGHT_MOST, Math.max(24, Math.ceil(params.height))));
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [answerRequest, post]);

    // The theme, the size and the whole screen, told as they change.
    useEffect(() => {
        if (!page) return;
        const tell = () =>
            started.current &&
            post({ method: "ui/notifications/host-context-changed", params: context() });
        const onFull = () => {
            setFull(document.fullscreenElement === box.current);
            requestAnimationFrame(tell);
        };
        const observer = new MutationObserver(tell);
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"]
        });
        let width = 0;
        const sizes = new ResizeObserver(() => {
            const now = frame.current?.clientWidth ?? 0;
            if (now === width) return;
            width = now;
            tell();
        });
        if (frame.current) sizes.observe(frame.current);
        document.addEventListener("fullscreenchange", onFull);
        return () => {
            observer.disconnect();
            sizes.disconnect();
            document.removeEventListener("fullscreenchange", onFull);
        };
    }, [page, post, context]);

    const html = useMemo(() => (page ? app.appDocument(page) : null), [page]);
    const first = asking[0];
    const label = t("connectorApp.label", { name: call.name });

    return (
        <div
            ref={box}
            role="group"
            aria-label={label}
            className={cn(
                "flex min-w-0 flex-col overflow-hidden bg-card text-foreground",
                !full && "rounded-xl",
                !full && page?.border !== false && "border border-border"
            )}
        >
            <div className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={label}>
                    {label}
                </span>
                {page && typeof document !== "undefined" && document.fullscreenEnabled ? (
                    <button
                        type="button"
                        aria-label={t(full ? "connectorApp.shrink" : "connectorApp.expand")}
                        title={t(full ? "connectorApp.shrink" : "connectorApp.expand")}
                        onClick={() => void showFull(!full)}
                        className="relative shrink-0 rounded-md p-1 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-2.5"
                    >
                        {full ? (
                            <Minimize2 className="h-3.5 w-3.5" aria-hidden />
                        ) : (
                            <Maximize2 className="h-3.5 w-3.5" aria-hidden />
                        )}
                    </button>
                ) : null}
            </div>
            {html ? (
                <iframe
                    ref={frame}
                    title={label}
                    sandbox="allow-scripts allow-forms"
                    allow={page?.clipboard ? "clipboard-write" : ""}
                    referrerPolicy="no-referrer"
                    srcDoc={html}
                    style={full ? undefined : { height }}
                    className={cn(
                        "block w-full border-0 bg-transparent",
                        full && "min-h-0 flex-1"
                    )}
                />
            ) : failed ? (
                <p role="status" className="px-3 pb-3 text-sm text-muted-foreground">
                    {t("connectorApp.failed")}{" "}
                    <button
                        type="button"
                        onClick={() => setAttempt((count) => count + 1)}
                        className="text-foreground underline underline-offset-2"
                    >
                        {t("actions.tryAgain")}
                    </button>
                </p>
            ) : (
                <Skeleton className="mx-3 mb-3 h-32 rounded-lg" />
            )}
            {first ? (
                <div className="p-3 pt-2">
                    <Confirmation
                        key={first.key}
                        state="approval-requested"
                        approval={{ id: first.key }}
                        action={first.title}
                        affects={[]}
                        destructive={first.destructive}
                        input={first.input}
                        tool={first.name}
                        onApprove={() => first.answer(true)}
                        onReject={() => first.answer(false)}
                    />
                </div>
            ) : null}
        </div>
    );
}
