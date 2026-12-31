"use client";

/**
 * One terminal opened from the web: its panes listed through the relay
 * (`pane.list`), and the chosen pane's output streamed live into the
 * dashboard's one terminal view (`terminal-view.tsx`). For whoever may control
 * it, while control is on in that terminal the view types: every key goes to
 * the pane's PTY (`input.keys`, `key-sender.ts`). Otherwise it is read-only; a
 * terminal too old for keys gets a line to insert (`input.insert`). The socket uses a one-shot ticket for this terminal,
 * from `open`: the account's own action here, a link's on `/k/<token>`, where
 * the viewer is drawn on the page instead of in a dialog.
 */

import { useEffect, useRef, useState } from "react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType,
    Skeleton
} from "@polaris/ui";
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

type Pane = { pane_id: string; tab_index?: number; index?: number; is_active?: boolean };
type State = "connecting" | "ready" | "failed";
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

type Opened = { ticket: string; access: "owner" | "view" | "control" } | { error: string };

export function TerminalViewer({
    terminalId,
    name,
    onClose,
    open = openTerminalAction,
    inline = false,
    access = "view"
}: {
    terminalId: string;
    name: string;
    /** What the caller expects to be allowed, until the ticket says. */
    access?: "owner" | "view" | "control";
    onClose?: () => void;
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
        const pending = new Map<string, (frame: { envelope?: unknown; code?: string }) => void>();
        void (async () => {
            const opened = await open(terminalId).catch(() => ({ error: t("terminals.viewer.failed") }));
            if (closed) return;
            if ("error" in opened) {
                setState("failed");
                setProblem(opened.error);
                return;
            }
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
                const answer = await request("pane.list", null);
                const data = (answer.envelope as { response?: { status?: string; data?: { panes?: Pane[] } } } | undefined)
                    ?.response;
                if (answer.code || data?.status !== "ok") {
                    setState("failed");
                    setProblem(say(viewerProblem(answer)));
                    return;
                }
                const list = (data.data?.panes ?? []).filter((one) => typeof one?.pane_id === "string");
                setPanes(list);
                setPane((list.find((one) => one.is_active) ?? list[0])?.pane_id ?? null);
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
                    setProblem(words(frame.code ?? "failed"));
                }
            };
            ws.onclose = () => {
                if (closed) return;
                for (const resolve of pending.values()) resolve({ code: "offline" });
                pending.clear();
                setState((current) => (current === "ready" ? current : "failed"));
                setProblem((current) => current ?? t("terminals.viewer.closed"));
            };
        })();
        return () => {
            closed = true;
            socket.current?.close(1000, "closed");
            socket.current = null;
        };
        // The socket belongs to this one terminal and attempt; `t` is stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terminalId, attempt]);

    const ask = (kind: string, params: unknown, target: string): Promise<Answer> =>
        (socket.current as Relay | null)?.request?.(kind, params, target) ?? Promise.resolve({ code: "offline" });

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

    const typing = control && keys === "on";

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
    const body = (
        <div className="flex min-w-0 flex-col gap-3">
            {state === "connecting" ? <Skeleton className="h-80 w-full" /> : null}
            {state === "failed" ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                    <p role="alert" className={cn(settingType.body, "min-w-0 text-muted-foreground")}>
                        {problem ?? t("terminals.viewer.failed")}
                    </p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            setProblem(null);
                            setPanes(null);
                            setKeys(null);
                            setState("connecting");
                            setAttempt((n) => n + 1);
                        }}
                    >
                        {t("terminals.viewer.retry")}
                    </Button>
                </div>
            ) : null}
            {state === "ready" ? (
                <>
                    {panes && panes.length > 1 ? (
                        <Select
                            className="w-full sm:w-64"
                            aria-label={t("terminals.viewer.pane")}
                            value={pane ?? ""}
                            onValueChange={setPane}
                            options={panes.map((one) => ({
                                value: one.pane_id,
                                label: t("terminals.viewer.paneName", {
                                    tab: (one.tab_index ?? 0) + 1,
                                    pane: (one.index ?? 0) + 1
                                })
                            }))}
                        />
                    ) : null}
                    {panes && panes.length === 0 ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("terminals.viewer.noPanes")}</p>
                    ) : (
                        pane && (!control || keys !== null) ? (
                            <TerminalView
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
        </div>
    );

    if (inline) {
        return (
            <section className="flex min-w-0 flex-col gap-3">
                <div className="min-w-0">
                    <h1 className="truncate text-[1.0625rem] font-semibold tracking-tight" title={name}>
                        {name}
                    </h1>
                    <p className={cn(settingType.body, "text-muted-foreground")}>{intro}</p>
                </div>
                {body}
            </section>
        );
    }
    return (
        <Dialog open onOpenChange={(next) => !next && onClose?.()}>
            <DialogContent className="max-w-4xl">
                <DialogHeader>
                    <DialogTitle className="truncate pe-6" title={name}>
                        {name}
                    </DialogTitle>
                    <DialogDescription>{intro}</DialogDescription>
                </DialogHeader>
                {body}
            </DialogContent>
        </Dialog>
    );
}
