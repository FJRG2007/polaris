"use client";

/**
 * Taking control of a screen shared in a call, the way Translate sits inside
 * Chat: Remote desktops' own sessions, permissions and audit, offered where the
 * screen already is.
 *
 * Somebody watching a share presses "Request control" on it. That needs the
 * sharer to be in the desktop app on a system that can be controlled, sharing a
 * whole screen (they say so through `CONTROL_OFFER`), and both to hold what
 * Remote desktops asks for remote support: the person asking may give help, the
 * sharer may ask for it, and support is switched on (the app's route answers
 * both). The sharer is asked behind a warning that whoever takes control can
 * do anything they can, and Polaris is not responsible for it. Allowing opens
 * the session (`lib/chat/call-control`, `call-control-session`); from then on
 * the sharer sees who is in control and a Stop - here, and on top of every
 * window in the desktop app with Ctrl+Alt+End - and either end can stop.
 */

import { AlertTriangle, MousePointer2, MousePointerClick, X } from "lucide-react";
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
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    useToast
} from "@polaris/ui";
import type { CallState } from "./call-state";
import * as wire from "@/lib/chat/call-control";
import { toPicture } from "@/lib/chat/call-annotate";
import { desktopBridge } from "@/lib/desktop-bridge";
import { callControlRoute } from "@/lib/apps/app-integrations";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { newSupportSecret, type SupportInputEvent } from "@polaris/core/support-protocol";
import {
    startControlSession,
    type ControlSession,
    type SupportTicket
} from "@/lib/chat/call-control-session";

/** How often a sharer's app is asked again whether its share can be controlled (a share can change screen or turn into a window). */
const OFFER_CHECK_MS = 10_000;
/** How long a seat that was declined waits before its next ask reaches the sharer. */
const DECLINED_REST_MS = 30_000;
const TILE_BUTTON =
    "rounded bg-background/80 p-1 text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-60";

interface Status {
    readonly host: boolean;
    readonly help: boolean;
}

type Answer<T> = ({ ok: true } & T) | { ok: false; error: string };

async function post<T>(body: unknown): Promise<Answer<T>> {
    const route = callControlRoute();
    if (!route) throw new Error("no app answers call control");
    const response = await fetch(route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`call control answered ${response.status}`);
    return (await response.json()) as Answer<T>;
}

type AskState = "none" | "asked" | "declined" | "controlling";

interface Ask {
    readonly seat: string;
    readonly id: string;
    readonly pub: string;
    readonly at: number;
}

interface Control {
    readonly me: string | null;
    readonly status: Status | null;
    /** The seat whose screen this browser controls, or is asking to. */
    askState: (owner: string) => AskState;
    ask: (owner: string) => void;
    stopControlling: () => void;
    readonly controlling: string | null;
    send: (events: readonly SupportInputEvent[]) => void;
    /** The ask the sharer is deciding on now. */
    readonly deciding: Ask | null;
    allow: () => void;
    decline: () => void;
    /** Who controls this browser's computer now. */
    readonly controlledBy: string | null;
    stopBeingControlled: () => void;
    nameOf: (seat: string) => string;
    /** Whether a seat says its shared screen can be controlled now. */
    controllable: (seat: string) => boolean;
}

const ControlContext = createContext<Control | null>(null);

function useControl(): Control | null {
    return useContext(ControlContext);
}

export function CallControlProvider({ call, children }: { call: CallState; children: ReactNode }) {
    const t = useTranslations("chat");
    const toast = useToast();
    const { setControlOffer, sendControl, listenControl, sharing, roomName } = call;
    const me = call.participantId;
    const [status, setStatus] = useState<Status | null>(null);
    const route = callControlRoute();
    const nameOf = useCallback(
        (seat: string) =>
            call.meeting?.participants.find((person) => person.id === seat)?.name ??
            t("callRoom.somebody"),
        [call.meeting, t]
    );

    // What Remote desktops lets this person do here, asked once per call: the server decides, the screen follows.
    useEffect(() => {
        if (!sendControl || !route) {
            setStatus(null);
            return;
        }
        let live = true;
        fetch(route, { cache: "no-store" })
            .then((response) => (response.ok ? response.json() : null))
            .then(
                (answer: Status | null) =>
                    live &&
                    setStatus(answer && { host: answer.host === true, help: answer.help === true })
            )
            .catch(() => live && setStatus(null));
        return () => {
            live = false;
        };
    }, [route, sendControl]);

    // --- The sharer's side ------------------------------------------------------------

    const [deciding, setDeciding] = useState<Ask | null>(null);
    const queue = useRef<Ask[]>([]);
    const [controlledBy, setControlledBy] = useState<string | null>(null);
    const hosting = useRef<{
        seat: string;
        id: string;
        sessionId: string;
        session: ControlSession;
    } | null>(null);
    const offering = useRef(false);
    const granting = useRef(false);
    const left = useRef(false);
    const declinedAt = useRef(new Map<string, number>());

    useEffect(() => {
        const desktop = desktopBridge()?.remoteControl;
        if (!setControlOffer) return;
        if (!sharing || !status?.host || !desktop) {
            offering.current = false;
            setControlOffer(false);
            return;
        }
        let live = true;
        const check = () =>
            desktop.available().then(
                (can) => {
                    if (!live) return;
                    offering.current = can;
                    setControlOffer(can);
                },
                () => live && setControlOffer(false)
            );
        void check();
        const timer = window.setInterval(check, OFFER_CHECK_MS);
        return () => {
            live = false;
            window.clearInterval(timer);
        };
    }, [setControlOffer, sharing, status?.host]);

    const seats = call.meeting?.participants;
    const present = useRef<(seat: string) => boolean>(() => true);
    present.current = (seat) => !seats || seats.some((person) => person.id === seat);
    const live = useCallback(
        (ask: Ask) => Date.now() - ask.at < wire.CONTROL_ASK_MS && present.current(ask.seat),
        []
    );

    const nextAsk = useCallback(() => {
        if (granting.current) return setDeciding(null);
        queue.current = queue.current.filter(live);
        setDeciding(queue.current.shift() ?? null);
    }, [live]);

    useEffect(() => {
        if (!deciding) return;
        if (!live(deciding)) return nextAsk();
        const timer = window.setTimeout(nextAsk, deciding.at + wire.CONTROL_ASK_MS - Date.now());
        return () => window.clearTimeout(timer);
    }, [deciding, live, nextAsk, seats]);

    const stopBeingControlled = useCallback(
        (notice?: string) => {
            const held = hosting.current;
            if (!held) return;
            hosting.current = null;
            setControlledBy(null);
            held.session.close();
            void desktopBridge()
                ?.remoteControl?.stop()
                .catch(() => undefined);
            void post({ op: "end", id: held.sessionId }).catch(() => undefined);
            sendControl?.(held.seat, { kind: "control-end", id: held.id });
            if (notice) toast.show({ key: "call-control", title: notice });
        },
        [sendControl, toast]
    );

    // The share ended, or this person may no longer be controlled: control ends with it.
    useEffect(() => {
        if (!sharing) stopBeingControlled(hosting.current ? t("control.endedShare") : undefined);
    }, [sharing, stopBeingControlled, t]);

    useEffect(() => {
        const desktop = desktopBridge()?.remoteControl;
        if (!desktop) return;
        return desktop.onStopped((reason) => {
            if (!hosting.current) return;
            stopBeingControlled(
                reason === "share-ended"
                    ? t("control.endedShare")
                    : reason === "helper-failed"
                      ? t("control.helperFailed")
                      : t("control.youStopped")
            );
        });
    }, [stopBeingControlled, t]);

    const decline = useCallback(() => {
        const ask = deciding;
        if (ask) {
            declinedAt.current.set(ask.seat, Date.now());
            sendControl?.(ask.seat, { kind: "control-deny", id: ask.id });
        }
        nextAsk();
    }, [deciding, nextAsk, sendControl]);

    const allow = useCallback(() => {
        const ask = deciding;
        const desktop = desktopBridge()?.remoteControl;
        if (granting.current) return;
        if (!ask || !live(ask) || !me || !roomName || !sendControl || !desktop) return nextAsk();
        granting.current = true;
        setDeciding(null);
        const grant = async () => {
            const refuse = (title: string) => {
                sendControl(ask.seat, { kind: "control-deny", id: ask.id });
                toast.show({ key: "call-control", title });
            };
            stopBeingControlled();
            const granted = await post<{
                code: { sessionId: string; rendezvous: string; ticket: SupportTicket; binding?: string };
            }>({ op: "grant" }).catch(() => null);
            if (!granted) return refuse(t("control.failed"));
            if (!granted.ok) return refuse(granted.error);
            const name = nameOf(ask.seat);
            const started = await desktop
                .start({
                    title: t("control.indicator", { name }),
                    stop: t("control.stop"),
                    hotkey: t("control.hotkey", { keys: "{keys}" })
                })
                .catch(() => false);
            if (started && left.current) {
                void desktop.stop().catch(() => undefined);
                void post({ op: "end", id: granted.code.sessionId }).catch(() => undefined);
                return;
            }
            if (!started) {
                void post({ op: "end", id: granted.code.sessionId }).catch(() => undefined);
                const shareable = await desktop.available().catch(() => false);
                return refuse(
                    shareable
                        ? t("control.stopKeyTaken", { keys: wire.STOP_KEYS })
                        : t("control.cannotHere")
                );
            }
            const code = { rendezvous: granted.code.rendezvous, secret: newSupportSecret() };
            const session = startControlSession({
                role: "host",
                ticket: granted.code.ticket,
                code,
                origin: window.location.origin,
                binding: granted.code.binding,
                onInput: (events) => void desktop.input(events).catch(() => undefined),
                onEnd: () => {
                    if (hosting.current?.session === session)
                        stopBeingControlled(t("control.ended", { name }));
                }
            });
            hosting.current = {
                seat: ask.seat,
                id: ask.id,
                sessionId: granted.code.sessionId,
                session
            };
            setControlledBy(ask.seat);
            const own = await wire.controlKeyPair();
            sendControl(
                ask.seat,
                await wire.sealControlCode(code, own, ask.pub, {
                    room: roomName,
                    sharer: me,
                    asker: ask.seat,
                    id: ask.id
                })
            );
        };
        void grant()
            .catch(() => undefined)
            .finally(() => {
                granting.current = false;
                if (!left.current) nextAsk();
            });
    }, [deciding, live, me, nameOf, nextAsk, roomName, sendControl, stopBeingControlled, t, toast]);

    // --- The asking side ------------------------------------------------------------

    const [asks, setAsks] = useState<ReadonlyMap<string, AskState>>(new Map());
    const pending = useRef(new Map<string, { id: string; pair: CryptoKeyPair; timer: number }>());
    const [controlling, setControlling] = useState<string | null>(null);
    const viewing = useRef<{
        owner: string;
        id: string;
        sessionId: string;
        session: ControlSession;
    } | null>(null);

    const mark = useCallback((owner: string, state: AskState) => {
        setAsks((before) => new Map(before).set(owner, state));
    }, []);

    const stopControlling = useCallback(
        (tell = true) => {
            const held = viewing.current;
            if (!held) return;
            viewing.current = null;
            setControlling(null);
            mark(held.owner, "none");
            held.session.close();
            void post({ op: "end", id: held.sessionId }).catch(() => undefined);
            if (tell) sendControl?.(held.owner, { kind: "control-end", id: held.id });
        },
        [mark, sendControl]
    );

    const ask = useCallback(
        (owner: string) => {
            if (!sendControl) return;
            void (async () => {
                const { pair, pub } = await wire.controlKeyPair();
                const id = wire.controlRequestId();
                const before = pending.current.get(owner);
                if (before) window.clearTimeout(before.timer);
                const timer = window.setTimeout(() => {
                    if (pending.current.get(owner)?.id !== id) return;
                    pending.current.delete(owner);
                    mark(owner, "none");
                    toast.show({
                        key: "call-control",
                        title: t("control.noAnswer", { name: nameOf(owner) })
                    });
                }, wire.CONTROL_ASK_MS);
                pending.current.set(owner, { id, pair, timer });
                mark(owner, "asked");
                sendControl(owner, { kind: "control-ask", id, pub });
            })();
        },
        [mark, nameOf, sendControl, t, toast]
    );

    const send = useCallback(
        (events: readonly SupportInputEvent[]) => viewing.current?.session.send(events),
        []
    );

    // Asks, answers and endings from the other seats.
    useEffect(() => {
        if (!listenControl) return;
        return listenControl((from, raw) => {
            const message = wire.readControlMessage(raw);
            if (!message) return;
            if (message.kind === "control-ask") {
                queue.current = queue.current.filter(live);
                const declined = declinedAt.current.get(from);
                const resting = declined !== undefined && Date.now() - declined < DECLINED_REST_MS;
                if (
                    !offering.current ||
                    resting ||
                    queue.current.length >= 8 ||
                    queue.current.some((each) => each.seat === from)
                ) {
                    sendControl?.(from, { kind: "control-deny", id: message.id });
                    return;
                }
                const next = { seat: from, id: message.id, pub: message.pub, at: Date.now() };
                setDeciding((now) => {
                    if (now || granting.current) {
                        queue.current.push(next);
                        return now;
                    }
                    return next;
                });
                return;
            }
            if (message.kind === "control-end") {
                if (hosting.current?.seat === from && hosting.current.id === message.id)
                    stopBeingControlled(t("control.ended", { name: nameOf(from) }));
                if (viewing.current?.owner === from && viewing.current.id === message.id) {
                    stopControlling(false);
                    toast.show({
                        key: "call-control",
                        title: t("control.theyStopped", { name: nameOf(from) })
                    });
                }
                return;
            }
            const unused = () => sendControl?.(from, { kind: "control-end", id: message.id });
            const asked = pending.current.get(from);
            if (!asked || asked.id !== message.id) {
                if (message.kind !== "control-deny") unused();
                return;
            }
            window.clearTimeout(asked.timer);
            pending.current.delete(from);
            if (message.kind === "control-deny") {
                mark(from, "declined");
                return;
            }
            void (async () => {
                if (!me || !roomName) return unused();
                const code = await wire.openControlCode(message, asked.pair, {
                    room: roomName,
                    sharer: from,
                    asker: me,
                    id: message.id
                });
                if (!code) {
                    unused();
                    return mark(from, "none");
                }
                const redeemed = await post<{
                    session: { sessionId: string; ticket: SupportTicket; binding?: string };
                }>({ op: "redeem", rendezvous: code.rendezvous }).catch(() => null);
                if (!redeemed?.ok) {
                    unused();
                    mark(from, "none");
                    toast.show({
                        key: "call-control",
                        title: redeemed && !redeemed.ok ? redeemed.error : t("control.failed")
                    });
                    return;
                }
                stopControlling();
                const session = startControlSession({
                    role: "viewer",
                    ticket: redeemed.session.ticket,
                    code,
                    origin: window.location.origin,
                    binding: redeemed.session.binding,
                    onReady: () => {
                        setControlling(from);
                        mark(from, "controlling");
                    },
                    onEnd: () => {
                        if (viewing.current?.session === session) stopControlling(false);
                    }
                });
                viewing.current = {
                    owner: from,
                    id: message.id,
                    sessionId: redeemed.session.sessionId,
                    session
                };
            })();
        });
    }, [
        listenControl,
        live,
        mark,
        me,
        nameOf,
        roomName,
        sendControl,
        stopBeingControlled,
        stopControlling,
        t,
        toast
    ]);

    // Leaving the call ends whatever control there was.
    useEffect(() => {
        left.current = false;
        return () => {
            left.current = true;
            stopControlling();
            stopBeingControlled();
            for (const { timer } of pending.current.values()) window.clearTimeout(timer);
        };
    }, [stopBeingControlled, stopControlling]);

    const value = useMemo<Control>(
        () => ({
            me,
            status,
            askState: (owner) => asks.get(owner) ?? "none",
            ask,
            stopControlling: () => stopControlling(),
            controlling,
            send,
            deciding,
            allow,
            decline,
            controlledBy,
            stopBeingControlled: () => stopBeingControlled(),
            nameOf,
            controllable: (seat) => call.states.get(seat)?.controllable === true
        }),
        [
            allow,
            ask,
            asks,
            call.states,
            controlledBy,
            controlling,
            deciding,
            decline,
            me,
            nameOf,
            send,
            status,
            stopBeingControlled,
            stopControlling
        ]
    );

    return (
        <ControlContext.Provider value={value}>
            {children}
            <ControlConsentDialog />
        </ControlContext.Provider>
    );
}

/** The sharer's decision, behind the warning it needs. */
function ControlConsentDialog() {
    const t = useTranslations("chat");
    const control = useControl();
    const ask = control?.deciding ?? null;
    return (
        <Dialog open={ask !== null} onOpenChange={(open) => !open && control?.decline()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>
                        {t("control.consentTitle", { name: ask ? control!.nameOf(ask.seat) : "" })}
                    </DialogTitle>
                    <DialogDescription>
                        {t("control.consentBody", { name: ask ? control!.nameOf(ask.seat) : "" })}
                    </DialogDescription>
                </DialogHeader>
                <p className="flex gap-2 rounded-md border border-danger-edge bg-danger-soft p-3 text-sm text-danger">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span className="min-w-0">{t("control.consentWarning")}</span>
                </p>
                <p className="text-sm text-muted-foreground">
                    {t("control.consentStop", { keys: wire.STOP_KEYS })}
                </p>
                <DialogFooter className="flex-wrap gap-2">
                    <Button variant="ghost" onClick={() => control?.decline()}>
                        {t("control.decline")}
                    </Button>
                    <Button variant="danger" onClick={() => control?.allow()}>
                        {t("control.allow")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** On somebody else's shared screen: ask for control, wait, or stop. */
export function ControlButton({ owner }: { owner: string }) {
    const t = useTranslations("chat");
    const control = useControl();
    if (!control || !control.me || owner === control.me || !control.status?.help) return null;
    const state = control.askState(owner);
    if (state === "controlling")
        return (
            <button
                type="button"
                onClick={control.stopControlling}
                aria-pressed
                aria-label={t("control.stopControlling")}
                title={t("control.stopControlling")}
                className={cn(TILE_BUTTON, "text-primary")}
            >
                <MousePointerClick className="size-3.5" />
            </button>
        );
    if (!control.controllable(owner) && state !== "asked") return null;
    const label =
        state === "asked"
            ? t("control.asked")
            : state === "declined"
              ? t("control.declined")
              : t("control.request");
    return (
        <button
            type="button"
            onClick={() => control.ask(owner)}
            disabled={state === "asked"}
            aria-label={label}
            title={label}
            className={TILE_BUTTON}
        >
            <MousePointer2 className="size-3.5" />
        </button>
    );
}

/** Over the share this browser controls: the pointer and keys go to that computer. */
export function ControlLayer({
    owner,
    aspect,
    zoomRef
}: {
    owner: string;
    aspect: number | null;
    /** The zoom's `targetRef`, so the layer covers the picture where it is shown. */
    zoomRef?: (node: HTMLElement | null) => () => void;
}) {
    const t = useTranslations("chat");
    const control = useControl();
    const layer = useRef<HTMLDivElement | null>(null);
    const layerRef = useCallback(
        (node: HTMLDivElement | null) => {
            layer.current = node;
            return zoomRef?.(node);
        },
        [zoomRef]
    );
    const batch = useRef<SupportInputEvent[]>([]);
    const frame = useRef(0);
    const active = control?.controlling === owner;
    const send = control?.send;
    const sending = useRef(send);
    sending.current = send;
    const keys = useRef(new Set<string>());
    const buttons = useRef(new Set<0 | 1 | 2>());

    const queue = useCallback(
        (event: SupportInputEvent) => {
            const events = batch.current;
            // Only the latest position of a burst matters.
            if (event.t === "move" && events.at(-1)?.t === "move")
                events[events.length - 1] = event;
            else events.push(event);
            if (events.length >= 32) {
                send?.(events.splice(0));
                return;
            }
            if (frame.current) return;
            frame.current = requestAnimationFrame(() => {
                frame.current = 0;
                if (batch.current.length) send?.(batch.current.splice(0));
            });
        },
        [send]
    );
    const queuing = useRef(queue);
    queuing.current = queue;

    const release = useCallback(() => {
        const events: SupportInputEvent[] = batch.current.splice(0);
        for (const b of buttons.current) events.push({ t: "button", b, down: false });
        for (const code of keys.current) events.push({ t: "key", code, down: false });
        buttons.current.clear();
        keys.current.clear();
        for (let at = 0; at < events.length; at += 32) sending.current?.(events.slice(at, at + 32));
    }, []);

    useEffect(() => {
        if (!active) return;
        const node = layer.current;
        node?.focus({ preventScroll: true });
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            const dx = wire.wheelNotches(event.deltaX, event.deltaMode);
            const dy = wire.wheelNotches(event.deltaY, event.deltaMode);
            if (dx || dy) queuing.current({ t: "wheel", dx, dy });
        };
        node?.addEventListener("wheel", wheel, { passive: false });
        const hidden = () => {
            if (document.visibilityState === "hidden") release();
        };
        document.addEventListener("visibilitychange", hidden);
        window.addEventListener("blur", release);
        return () => {
            node?.removeEventListener("wheel", wheel);
            document.removeEventListener("visibilitychange", hidden);
            window.removeEventListener("blur", release);
            cancelAnimationFrame(frame.current);
            frame.current = 0;
            release();
        };
    }, [active, release]);

    if (!active) return null;
    const at = (event: { clientX: number; clientY: number }) => {
        const box = layer.current?.getBoundingClientRect();
        return box ? toPicture(event.clientX, event.clientY, box, aspect) : null;
    };
    const button = (value: number) => (value === 0 ? 0 : value === 1 ? 1 : value === 2 ? 2 : null);

    return (
        <div
            ref={layerRef}
            tabIndex={0}
            role="application"
            aria-label={t("control.layer", { name: control!.nameOf(owner) })}
            className="absolute inset-0 z-10 origin-center cursor-default touch-none outline-none ring-2 ring-inset ring-primary"
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onPointerCancel={(event) => event.stopPropagation()}
            onBlur={release}
            onLostPointerCapture={() => {
                for (const b of buttons.current) queue({ t: "button", b, down: false });
                buttons.current.clear();
            }}
            onPointerMove={(event) => {
                const point = at(event);
                if (point) queue({ t: "move", x: point[0], y: point[1] });
            }}
            onPointerDown={(event) => {
                event.stopPropagation();
                const point = at(event);
                const b = button(event.button);
                if (!point || b === null) return;
                event.preventDefault();
                layer.current?.focus({ preventScroll: true });
                // enigma:allow-pointer-capture
                layer.current?.setPointerCapture(event.pointerId);
                buttons.current.add(b);
                queue({ t: "move", x: point[0], y: point[1] });
                queue({ t: "button", b, down: true });
            }}
            onPointerUp={(event) => {
                event.stopPropagation();
                const b = button(event.button);
                if (b === null || !buttons.current.delete(b)) return;
                queue({ t: "button", b, down: false });
            }}
            onKeyDown={(event) => {
                const code = wire.controlKey(event.code);
                if (!code) return;
                event.preventDefault();
                event.stopPropagation();
                if (
                    !event.repeat ||
                    code.startsWith("Arrow") ||
                    code === "Backspace" ||
                    code === "Delete"
                ) {
                    keys.current.add(code);
                    queue({ t: "key", code, down: true });
                }
            }}
            onKeyUp={(event) => {
                const code = wire.controlKey(event.code);
                if (!code) return;
                event.preventDefault();
                event.stopPropagation();
                if (keys.current.delete(code)) queue({ t: "key", code, down: false });
            }}
        />
    );
}

/** Who is in control, said where nobody can miss it, with the Stop. */
export function ControlStrip() {
    const t = useTranslations("chat");
    const control = useControl();
    if (!control) return null;
    return (
        <>
            {control.controlledBy && (
                <div
                    role="status"
                    className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-xs"
                >
                    <MousePointerClick className="size-4 shrink-0 text-danger" aria-hidden />
                    <span className="min-w-0 flex-[1_1_16rem]">
                        {t("control.beingControlled", {
                            name: control.nameOf(control.controlledBy)
                        })}
                        <span className="block text-muted-foreground">
                            {t("control.hotkey", { keys: wire.STOP_KEYS })}
                        </span>
                    </span>
                    <Button
                        className="ms-auto"
                        size="sm"
                        variant="danger"
                        onClick={control.stopBeingControlled}
                    >
                        <X className="size-3.5" />
                        {t("control.stop")}
                    </Button>
                </div>
            )}
            {control.controlling && (
                <div
                    role="status"
                    className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
                >
                    <MousePointerClick className="size-4 shrink-0 text-primary" aria-hidden />
                    <span className="min-w-0 flex-[1_1_16rem]">
                        {t("control.controlling", { name: control.nameOf(control.controlling) })}
                    </span>
                    <Button
                        className="ms-auto"
                        size="sm"
                        variant="ghost"
                        onClick={control.stopControlling}
                    >
                        <X className="size-3.5" />
                        {t("control.stopControlling")}
                    </Button>
                </div>
            )}
        </>
    );
}
