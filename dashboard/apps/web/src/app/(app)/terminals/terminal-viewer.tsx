"use client";

/**
 * One terminal opened from the web, filling its page: its panes listed through
 * the relay (`pane.list`), and the chosen pane's output streamed live into the
 * dashboard's one terminal view (`terminal-view.tsx`). For whoever may control
 * it, while control is on in that terminal and "Type here" is on, every key
 * goes to the pane's PTY (`input.keys`, `key-sender.ts`). Otherwise it is
 * read-only; a terminal too old for keys gets a line to insert
 * (`input.insert`). Each socket spends a one-shot ticket from `open`: the
 * account's own action here, a link's on `/k/<token>` (`inline`).
 *
 * A dropped socket or a terminal that is away is not the end: the viewer asks
 * again with a fresh ticket, backing off to `RETRY_MAX_MS`, until the terminal
 * is back. A link is the exception once a ticket was spent, since every open
 * counts as a use of it: there the person presses "Try again".
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button, cn, Input, SegmentedControl, settingType, Skeleton, Switch } from "@polaris/ui";
import { openTerminalAction } from "./actions";
import { insertOutcome } from "./insert-outcome";
import { createKeySender } from "./key-sender";
import { type ViewerProblem, viewerProblem } from "./viewer-problem";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TerminalView, type TerminalSink, type TerminalTransport } from "@/app/(app)/apps/deploy/terminal-view";

/** The control protocol version the terminal speaks (rook `local_control`). */
const PROTOCOL_VERSION = 1;
const TEXT_MAX = 4096;
/** How often a controller asks whether control is still on, or now on. */
const PROBE_MS = 10_000;
/** Kept under any proxy's idle cut-off; the relay answers `pong`. */
export const PING_MS = 25_000;
export const RETRY_FIRST_MS = 1_000;
export const RETRY_MAX_MS = 15_000;
/** A screen that stayed up this long starts the backoff over; one that drops as
 *  soon as it is ready keeps backing off instead of flashing every second. */
export const STEADY_MS = 10_000;

type Pane = { pane_id: string; tab_index?: number; index?: number; is_active?: boolean };
type State = "connecting" | "ready" | "waiting" | "failed";
/** Whether keys can be typed; `unknown` when the terminal did not say. */
type Keys = "on" | "off" | "unsupported" | "unknown" | null;
type Answer = { envelope?: unknown; code?: string };
type Request = (kind: string, params: unknown, target?: string) => Promise<Answer>;
type Relay = WebSocket & { request?: Request };

function envelope(kind: string, params: unknown, pane?: string) {
    return {
        protocol_version: PROTOCOL_VERSION,
        request_id: crypto.randomUUID(),
        target: pane ? { pane: { type: "id", id: pane } } : {},
        // The terminal decodes an action with no parameters from `{}` and refuses
        // `null`, which turned every pane.list into "Could not reach the terminal".
        action: { kind, params: params ?? {} }
    };
}

function decode(data: string): Uint8Array {
    const raw = atob(data);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

type Opened =
    | { ticket: string; access: "owner" | "view" | "control" }
    | { error: string; final?: boolean };

export function TerminalViewer({
    terminalId,
    name,
    open = openTerminalAction,
    inline = false,
    access = "view"
}: {
    terminalId: string;
    name: string;
    /** What the caller expects to be allowed, until the ticket says. */
    access?: "owner" | "view" | "control";
    open?: (id: string) => Promise<Opened>;
    inline?: boolean;
}) {
    const t = useTranslations("account");
    const [state, setState] = useState<State>("connecting");
    const [problem, setProblem] = useState<string | null>(null);
    const [panes, setPanes] = useState<Pane[] | null>(null);
    const [pane, setPane] = useState<string | null>(null);
    const [control, setControl] = useState(access !== "view");
    const [attempt, setAttempt] = useState(0);
    const [keys, setKeys] = useState<Keys>(null);
    const [text, setText] = useState("");
    const [sent, setSent] = useState<string | null>(null);
    const [typeHere, setTypeHere] = useState(true);
    // Failed attempts in a row, for the backoff; what ends this socket for good
    // and asks for another, set by the effect that owns it.
    const tries = useRef(0);
    const drop = useRef<((why: string) => void) | null>(null);
    const socket = useRef<WebSocket | null>(null);
    const sink = useRef<TerminalSink | null>(null);
    const watched = useRef<string | null>(null);

    const say = (problem: ViewerProblem) => {
        switch (problem.key) {
            case "refused":
                return t("terminals.viewer.refused", { reason: problem.reason });
            case "offline":
                return t("terminals.viewer.offline");
            case "busy":
                return t("terminals.viewer.busy");
            case "notFound":
                return t("terminals.viewer.notFound");
            case "timeout":
                return t("terminals.viewer.timeout");
            case "controlOff":
                return t("terminals.viewer.controlOff");
            case "notReady":
                return t("terminals.viewer.notReady");
            default:
                return t("terminals.viewer.failed");
        }
    };
    const words = (code: string) => say(viewerProblem({ code }));

    useEffect(() => {
        let closed = false;
        /** Set once this attempt is over, so it is ended only once. */
        let over = false;
        /** A ticket was spent: for a link, that was a use of it. */
        let spent = false;
        let retry: ReturnType<typeof setTimeout> | null = null;
        let ping: ReturnType<typeof setInterval> | null = null;
        let steady: ReturnType<typeof setTimeout> | null = null;
        let onVisible: (() => void) | null = null;
        const pending = new Map<string, (frame: { envelope?: unknown; code?: string }) => void>();

        const end = () => {
            over = true;
            if (ping) clearInterval(ping);
            if (steady) clearTimeout(steady);
            for (const resolve of pending.values()) resolve({ code: "offline" });
            pending.clear();
            socket.current?.close(1000, "closed");
            socket.current = null;
        };
        const again = () => {
            if (!document.hidden) return setAttempt((n) => n + 1);
            onVisible = () => {
                if (document.hidden || !onVisible) return;
                document.removeEventListener("visibilitychange", onVisible);
                setAttempt((n) => n + 1);
            };
            document.addEventListener("visibilitychange", onVisible);
        };
        /** Nothing retrying can change. */
        const stop = (why: string) => {
            if (closed || over) return;
            end();
            setProblem(why);
            setState("failed");
        };
        const lost = (why: string) => {
            if (closed || over) return;
            if (inline && spent) return stop(why);
            end();
            setProblem(why);
            setSent(null);
            setKeys(null);
            setState("waiting");
            retry = setTimeout(again, Math.min(RETRY_FIRST_MS * 2 ** tries.current++, RETRY_MAX_MS));
        };
        drop.current = lost;

        void (async () => {
            const opened = await open(terminalId).catch(() => ({ error: t("terminals.viewer.failed") }) as Opened);
            if (closed) return;
            if ("error" in opened) return opened.final ? stop(opened.error) : lost(opened.error);
            spent = true;
            setControl(opened.access !== "view");
            const scheme = window.location.protocol === "https:" ? "wss" : "ws";
            const ws = new WebSocket(`${scheme}://${window.location.host}/api/deploy/ws/terminal?role=viewer`, opened.ticket);
            socket.current = ws;
            const request: Request = (kind, params, target) =>
                new Promise((resolve) => {
                    if (ws.readyState !== WebSocket.OPEN) return resolve({ code: "offline" });
                    const body = envelope(kind, params, target);
                    pending.set(body.request_id, resolve);
                    ws.send(JSON.stringify({ type: "request", instance: terminalId, envelope: body }));
                });
            (ws as Relay).request = request;
            ws.onopen = async () => {
                ping = setInterval(() => {
                    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
                }, PING_MS);
                const answer = await request("pane.list", null);
                const data = (answer.envelope as { response?: { status?: string; data?: { panes?: Pane[] } } } | undefined)
                    ?.response;
                if (answer.code || data?.status !== "ok") {
                    const why = say(viewerProblem(answer));
                    return answer.code === "not_found" ? stop(why) : lost(why);
                }
                if (closed || over) return;
                const list = (data.data?.panes ?? []).filter((one) => typeof one?.pane_id === "string");
                steady = setTimeout(() => {
                    tries.current = 0;
                }, STEADY_MS);
                setPanes(list);
                // The pane that was on screen before a reconnect stays on it.
                setPane(
                    (shown) =>
                        (list.find((one) => one.pane_id === shown) ?? list.find((one) => one.is_active) ?? list[0])
                            ?.pane_id ?? null
                );
                setProblem(null);
                setState("ready");
            };
            ws.onmessage = (event) => {
                let frame: { type?: string; request_id?: string; envelope?: unknown; code?: string; pane?: string; data?: string; gap?: boolean };
                try {
                    frame = JSON.parse(String(event.data));
                } catch {
                    return;
                }
                if ((frame.type === "response" || frame.type === "error") && frame.request_id) {
                    pending.get(frame.request_id)?.(frame);
                    pending.delete(frame.request_id);
                    return;
                }
                if (frame.type === "output" && frame.pane === watched.current && typeof frame.data === "string") {
                    if (frame.gap) sink.current?.write(`\r\n[${t("terminals.viewer.gap")}]\r\n`);
                    sink.current?.write(decode(frame.data));
                    return;
                }
                if (frame.type === "watch_end" && frame.pane === watched.current) {
                    watched.current = null;
                    const code = frame.code ?? "failed";
                    // `invalid`: the server does not take this pane's id, now or later.
                    if (code === "not_found" || code === "invalid") stop(words(code));
                    else if (code === "busy") setProblem(words(code));
                    else lost(words(code));
                }
            };
            ws.onclose = () => lost(t("terminals.viewer.closed"));
        })();
        return () => {
            closed = true;
            if (retry) clearTimeout(retry);
            if (onVisible) document.removeEventListener("visibilitychange", onVisible);
            drop.current = null;
            end();
        };
        // The socket belongs to this one terminal and attempt; `t` is stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terminalId, attempt]);

    const ask = async (kind: string, params: unknown, target: string): Promise<Answer> => {
        const answer = (await (socket.current as Relay | null)?.request?.(kind, params, target)) ?? { code: "offline" };
        // The terminal left while the screen was up: wait for it to come back.
        if (answer.code === "offline") drop.current?.(words("offline"));
        return answer;
    };

    const took = (outcome: string) => {
        setKeys((current) =>
            outcome === "inserted"
                ? "on"
                : outcome === "controlOff"
                  ? "off"
                  : outcome === "unsupported"
                    ? "unsupported"
                    : (current ?? "unknown")
        );
    };

    // An empty `input.keys` types nothing and says whether typing is allowed,
    // so the screen follows the switch in that terminal both ways.
    useEffect(() => {
        if (!control || state !== "ready" || !pane) return;
        let stale = false;
        const probe = async () => {
            if (document.hidden) return;
            const outcome = insertOutcome(await ask("input.keys", { data: "" }, pane));
            if (!stale) took(outcome);
        };
        void probe();
        const timer = setInterval(() => void probe(), PROBE_MS);
        return () => {
            stale = true;
            clearInterval(timer);
        };
        // `ask` and `took` read only refs and state setters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [control, state, pane, attempt]);

    const typing = control && typeHere && keys === "on";

    // The pane's output: the dashboard's terminal view, watched while it shows.
    const watch: TerminalTransport = (into) => {
        const shown = pane;
        sink.current = into;
        watched.current = shown;
        setProblem(null);
        socket.current?.send(JSON.stringify({ type: "watch", instance: terminalId, pane: shown }));
        // One sender per pane on screen, so queued keys never reach another.
        const sender =
            typing && shown
                ? createKeySender(
                      async (data) => insertOutcome(await ask("input.keys", { data }, shown)),
                      (outcome) => {
                          took(outcome);
                          if (outcome === "tooLarge") setSent(t("terminals.viewer.keysTooLarge"));
                          else if (outcome === "notTaking") setSent(t("terminals.viewer.keysBusy"));
                          else if (outcome !== "controlOff") setSent(words(outcome));
                      }
                  )
                : null;
        into.input(
            sender
                ? (data) => {
                      setSent(null);
                      sender.push(data);
                  }
                : null
        );
        return () => {
            sender?.stop();
            if (socket.current?.readyState === WebSocket.OPEN)
                socket.current.send(JSON.stringify({ type: "unwatch", instance: terminalId, pane: shown }));
            watched.current = null;
            sink.current = null;
        };
    };

    const insert = async () => {
        const value = text.slice(0, TEXT_MAX);
        if (!pane || !value) return;
        const answer = await ask("input.insert", { text: value }, pane);
        const outcome = insertOutcome(answer);
        if (outcome !== "inserted") {
            setSent(outcome === "controlOff" ? t("terminals.viewer.controlOff") : words(outcome));
            return;
        }
        setText("");
        setSent(t("terminals.viewer.inserted"));
    };

    const intro = control
        ? t("terminals.viewer.controlIntro")
        : inline
          ? t("terminals.viewer.linkIntro")
          : t("terminals.viewer.viewIntro");
    const retryNow = () => {
        tries.current = 0;
        setProblem(null);
        setKeys(null);
        setState("connecting");
        setAttempt((n) => n + 1);
    };
    const paneName = (one: Pane) =>
        t("terminals.viewer.paneName", { tab: (one.tab_index ?? 0) + 1, pane: (one.index ?? 0) + 1 });

    return (
        <section
            className={cn(
                "flex min-w-0 flex-col gap-3",
                "h-[calc(100dvh-var(--header-height,4rem)-var(--notice-height,0px)-3rem)] min-h-96"
            )}
        >
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                {inline ? null : (
                    <Button asChild variant="ghost" size="icon">
                        <Link href="/terminals" aria-label={t("terminals.viewer.back")} title={t("terminals.viewer.back")}>
                            <ArrowLeft className="size-4" aria-hidden />
                        </Link>
                    </Button>
                )}
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h1 className="truncate text-[1.0625rem] font-semibold tracking-tight" title={name}>
                        {name}
                    </h1>
                    <p className={cn(settingType.body, "text-muted-foreground")}>{intro}</p>
                </div>
                {control ? (
                    <label className="flex shrink-0 items-center gap-2 text-sm">
                        {t("terminals.viewer.typeHere")}
                        <Switch
                            checked={typeHere && keys !== "off" && keys !== "unsupported"}
                            disabled={state !== "ready" || keys === "off" || keys === "unsupported"}
                            onChange={setTypeHere}
                            aria-label={t("terminals.viewer.typeHere")}
                        />
                    </label>
                ) : null}
            </div>
            {state === "ready" && panes && panes.length > 1 && pane ? (
                <SegmentedControl
                    size="sm"
                    className="self-start"
                    aria-label={t("terminals.viewer.pane")}
                    value={pane}
                    onValueChange={setPane}
                    options={panes.map((one) => ({ value: one.pane_id, label: paneName(one) }))}
                />
            ) : null}
            {state === "connecting" ? <Skeleton className="min-h-0 w-full flex-1" /> : null}
            {state === "waiting" || state === "failed" ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                    <p
                        role={state === "failed" ? "alert" : "status"}
                        className={cn(settingType.body, "min-w-0 text-muted-foreground")}
                    >
                        {problem ?? t("terminals.viewer.failed")}
                        {state === "waiting" ? ` ${t("terminals.viewer.waiting")}` : null}
                    </p>
                    <Button type="button" variant="outline" size="sm" onClick={retryNow}>
                        {t("terminals.viewer.retry")}
                    </Button>
                </div>
            ) : null}
            {state === "ready" ? (
                <>
                    {panes && panes.length === 0 ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("terminals.viewer.noPanes")}</p>
                    ) : (
                        pane && (!control || keys !== null) ? (
                            <TerminalView
                                fill
                                transport={watch}
                                transportKey={`${terminalId}:${attempt}:${pane}`}
                                readOnly={!typing}
                                polarPlace={name}
                            />
                        ) : null
                    )}
                    {problem ? (
                        <p role="status" className={cn(settingType.body, "text-muted-foreground")}>
                            {problem}
                        </p>
                    ) : null}
                    {control && pane && (keys === "on" || keys === "off" || keys === "unsupported") ? (
                        <p role="status" className={cn(settingType.body, "text-muted-foreground")}>
                            {keys === "on"
                                ? t("terminals.viewer.controlOn")
                                : keys === "off"
                                  ? t("terminals.viewer.controlOff")
                                  : t("terminals.viewer.insertOnly")}
                        </p>
                    ) : null}
                    {control && pane && keys === "unsupported" ? (
                        <form
                            className="flex min-w-0 gap-2"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void insert();
                            }}
                        >
                            <Input
                                className="min-w-0 flex-1 font-mono"
                                value={text}
                                maxLength={TEXT_MAX}
                                placeholder={t("terminals.viewer.inputPlaceholder")}
                                aria-label={t("terminals.viewer.inputLabel")}
                                onChange={(event) => {
                                    setText(event.target.value);
                                    setSent(null);
                                }}
                            />
                            <Button type="submit" aria-disabled={!text}>
                                {t("terminals.viewer.insert")}
                            </Button>
                        </form>
                    ) : null}
                    {sent ? <p className={settingType.hint}>{sent}</p> : null}
                </>
            ) : null}
        </section>
    );
}
