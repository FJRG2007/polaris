"use client";

/**
 * One computer, open over the whole window: `/remote-desktops/connect/<id>`.
 *
 * The bar on top is the only chrome: the computer's name, the keys this
 * keyboard keeps for itself (Ctrl+Alt+Del, the Windows key...), whether the
 * system shortcuts go to the remote computer, the session options, full
 * screen and Disconnect. Like Remote Desktop Connection, while the session has
 * the keyboard every key goes to the remote computer (the desktop app's hook,
 * or the browser's keyboard lock in full screen) until Ctrl+Alt+Home gives it
 * back. The options this person keeps for the computer (sound, volume,
 * keyboard layout, clipboard) are read before it connects, the defaults when
 * they cannot be. The desktop follows the window's size (RDP asks the
 * computer for the new size through its display control channel; noVNC asks
 * with `resizeSession`), and what is copied on either side can be pasted on
 * the other. When the computer has no saved sign-in the person types their own
 * here, and may ask Polaris to remember it for this computer: it is saved,
 * sealed, only once the computer accepted it, and only this person's sessions
 * use it. "Saved login" on the end screen changes or forgets it.
 *
 * Every way it can end is said in words that point at the fix: off or out of
 * reach, sign-in refused, remote desktop switched off, connection lost. When
 * the computer was not reached, the reason the gateway recorded (a private
 * network, a jump host that refused its sign-in...) is read back and shown with
 * the button that fixes it (`ReachNote`), and the log keeps the same reason.
 */

import Link from "next/link";
import { hostUi } from "@polaris/app-host/client";
import { ReachNote } from "./reach-note";
import { RouteDialog } from "./route-dialog";
import { remoteSize, resizeTarget, settle, type RemoteSize } from "./viewport-fit";
import { ComputerDialog } from "./computer-dialog";
import { VirtualKeyboard } from "./virtual-keyboard";
import { PhoneToolbar, TrackpadCursor, useCoarsePointer, useTouchControls } from "./phone-session";
import { SessionOptionsDialog } from "./session-options-dialog";
import { useKeyboardCapture, type CapturedKey, type CaptureStatus } from "./keyboard-capture";
import { usePolarisKeysOverSession } from "./polaris-keys";
import { useOutsidePressRelay } from "./outside-press";
import { loadSessionOptionsAction } from "../actions/session-options";
import {
    DEFAULT_SESSION_OPTIONS,
    rdpSettings,
    type SessionOptions
} from "../model/session-options";
import {
    REACH_PROBLEMS,
    type ReachProblem,
    type ReachState,
    type SessionReason
} from "../model/reach";
import { Button, Checkbox, clearWindowControls, Input, useToast } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import type { SessionStart } from "../model/computers";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
    gatewayUrl,
    openRdp,
    openVnc,
    OUT_OF_REACH,
    type Engine,
    type Failure,
    type Unavailable
} from "./engines";
import * as direct from "../model/direct";
import {
    ArrowLeft,
    Expand,
    Loader2,
    MonitorX,
    Power,
    Settings2,
    Shrink,
    Command
} from "lucide-react";

type Desktop = Extract<SessionStart, { kind: "desktop" }>;

type Phase =
    | { readonly kind: "starting" }
    | {
          readonly kind: "signIn";
          readonly start: Desktop;
          readonly mintedAt: number;
          /** This person's saved sign-in, which they chose to replace or which was refused. */
          readonly saved: string | null;
          readonly refusedSaved: boolean;
      }
    | { readonly kind: "connecting"; readonly start: Desktop }
    | { readonly kind: "open"; readonly start: Desktop }
    | {
          readonly kind: "ended";
          readonly name: string;
          readonly failure: Failure | null;
          readonly stored: boolean;
          readonly destination: string;
          /** What the log recorded, once the server answered; null until then or when it went as it should. */
          readonly reason: SessionReason | null;
          readonly ownPathId: string | null;
          readonly manager: boolean;
          /** The user name of this person's saved sign-in, for Change and Forget. */
          readonly saved: string | null;
          /** What the remote desktop client said went wrong, shown under the sentence. */
          readonly detail?: string | null;
      }
    /** A session that was open dropped (Polaris restarting for an update, a network blip): dialing again on its own. */
    | { readonly kind: "reconnecting"; readonly name: string; readonly attempt: number }
    | { readonly kind: "error"; readonly message: string };

/**
 * Waits between tries to reopen a dropped session: quick at first, then every
 * 15 s, about three minutes in all - longer than an update keeps Polaris away.
 * Windows keeps the desktop signed in meanwhile, so the person lands back where
 * they were.
 */
const RECONNECT_DELAYS = [
    1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000,
    15_000, 15_000
];

/** A ticket is good for a minute; one older than this is renewed before use. */
const TICKET_FRESH_MS = 45_000;

function reachProblem(reason: SessionReason | null): ReachProblem | null {
    return (REACH_PROBLEMS as readonly string[]).includes(reason ?? "")
        ? (reason as ReachProblem)
        : null;
}

/** `host:port` as the session start names the computer, split at the last colon. */
function splitDestination(destination: string): { host: string; port: number } {
    const at = destination.lastIndexOf(":");
    return at < 0
        ? { host: destination, port: 0 }
        : { host: destination.slice(0, at), port: Number(destination.slice(at + 1)) };
}

export function SessionScreen({ computerId }: { computerId: string }) {
    const t = useRemoteT();
    const router = useRouter();
    const toast = useToast();
    const [phase, setPhase] = useState<Phase>({ kind: "starting" });
    const [fullscreen, setFullscreen] = useState(false);
    const stage = useRef<HTMLDivElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    // The size the remote desktop was last asked for, so a resize that changes nothing sends nothing.
    const asked = useRef<RemoteSize | null>(null);
    const frame = useRef<HTMLDivElement>(null);
    const engine = useRef<Engine | null>(null);
    const lastSession = useRef<Desktop | null>(null);
    const [fixing, setFixing] = useState<"route" | "computer" | null>(null);
    const [checked, setChecked] = useState<ReachState | null>(null);
    const [options, setOptions] = useState<SessionOptions>(DEFAULT_SESSION_OPTIONS);
    const [source, setSource] = useState<"computer" | "default" | "none">("none");
    const [unavailable, setUnavailable] = useState<readonly Unavailable[]>([]);
    const [showOptions, setShowOptions] = useState(false);
    // What the next connection opens with; a ref so `open` never re-creates for it.
    const optionsRef = useRef<SessionOptions>(DEFAULT_SESSION_OPTIONS);
    // Reopening a dropped session on its own: tries made, the pending one, and `begin` (declared below).
    const retries = useRef(0);
    const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const beginRef = useRef<(retrying?: boolean) => Promise<void>>(async () => {});
    const stopRetrying = useCallback(() => {
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = null;
        retries.current = RECONNECT_DELAYS.length;
    }, []);
    /** Schedules the next try; false once they are used up. */
    const retryLater = useCallback((name: string): boolean => {
        const delay = RECONNECT_DELAYS[retries.current];
        if (delay === undefined) return false;
        retries.current += 1;
        setPhase({ kind: "reconnecting", name, attempt: retries.current });
        retryTimer.current = setTimeout(() => {
            retryTimer.current = null;
            void beginRef.current(true);
        }, delay);
        return true;
    }, []);

    /** This person's options for the computer; the defaults when they cannot be read. */
    const loadOptions = useCallback(async () => {
        try {
            const answer = await unwrap(
                () => loadSessionOptionsAction({ computerId }),
                t("errors.generic")
            );
            optionsRef.current = answer.options;
            setOptions(answer.options);
            setSource(answer.source);
        } catch (caught) {
            console.error(
                "polaris: the session options were not read, the defaults are used:",
                caught
            );
        }
    }, [computerId, t]);

    const start = useCallback(
        async (ask = false): Promise<SessionStart | null> => {
            try {
                const answer = await unwrap(
                    () => actions.connectAction({ id: computerId, ask }),
                    t("errors.generic")
                );
                return answer.session;
            } catch (caught) {
                setPhase({
                    kind: "error",
                    message: caught instanceof Error ? caught.message : t("errors.generic")
                });
                return null;
            }
        },
        [computerId, t]
    );

    /** Ask for a sign-in, with a fresh ticket that leaves the saved one closed. */
    const askAgain = useCallback(
        async (saved: string | null, refusedSaved: boolean) => {
            setPhase({ kind: "starting" });
            const session = await start(true);
            if (!session || session.kind !== "desktop") return;
            setPhase({
                kind: "signIn",
                start: { ...session, username: saved ?? session.username },
                mintedAt: Date.now(),
                saved,
                refusedSaved
            });
        },
        [start]
    );

    const open = useCallback(
        async (
            session: Desktop,
            remember: { username: string; password: string } | null = null,
            local = direct.readRoute(computerId) === "local" && direct.directBridge() !== null
        ) => {
            const container = stage.current;
            if (!container) return;
            container.replaceChildren();
            setPhase({ kind: "connecting", start: session });
            asked.current = remoteSize(container.clientWidth, container.clientHeight);
            lastSession.current = session;
            // "Direct from this computer": the Polaris app dials it from here instead of the server.
            const bridge = local ? direct.directBridge() : null;
            const target = direct.directTarget(session.protocol, session.destination);
            const loopback = bridge && target ? await direct.openDirect(bridge, target) : null;
            const options = {
                container,
                url: loopback?.url ?? gatewayUrl(session.path, window.location),
                token: loopback?.token ?? session.token,
                destination: session.destination,
                username: session.username,
                password: session.password,
                domain: session.domain,
                ...remoteSize(container.clientWidth, container.clientHeight),
                session: rdpSettings(optionsRef.current)
            };
            // What is shown as saved once this session ends: what it signed in with,
            // or what it was just asked to remember.
            let saved = session.savedLogin;
            // One try from here per open, so a desktop neither side reaches ends instead of looping.
            let triedDirect = local;
            // Set once the computer accepted the session: only a session that was open is reopened on its own.
            let openedAt: number | null = null;
            const events = {
                connected: () => {
                    retries.current = 0;
                    openedAt = Date.now();
                    setPhase({ kind: "open", start: session });
                    if (!remember) return;
                    // Remembered only now that the computer accepted it.
                    void unwrap(
                        () => actions.saveLoginAction({ id: computerId, ...remember }),
                        t("errors.generic")
                    ).then(
                        (answer) => {
                            saved = answer.username;
                            setPhase((current) =>
                                current.kind === "ended"
                                    ? { ...current, saved: answer.username }
                                    : current
                            );
                            toast.show({ title: t("session.loginSaved") });
                        },
                        (caught: unknown) =>
                            toast.show({
                                title:
                                    caught instanceof Error ? caught.message : t("errors.generic")
                            })
                    );
                },
                ended: (failure: Failure | null, detail: string | null = null) => {
                    // A session that drops within seconds of opening is being turned away (a logon or license refusal), not cut: say why instead of dialing again.
                    const wasOpen = openedAt !== null && Date.now() - openedAt > 10_000;
                    engine.current = null;
                    container.replaceChildren();
                    // A session that was open and dropped, with a sign-in that needs nobody to type it, dials again on its own.
                    if (
                        failure === "lost" &&
                        wasOpen &&
                        !session.askSignIn &&
                        retryLater(session.name)
                    )
                        return;
                    if (
                        direct.shouldTryDirect({
                            failure,
                            hasBridge: direct.directBridge() !== null,
                            local: triedDirect
                        }) &&
                        target
                    ) {
                        void tryDirect(session, remember, target, failure);
                        return;
                    }
                    if (loopback && failure) direct.saveRoute(computerId, "server");
                    // A saved sign-in the computer refused is asked for again at once.
                    if (failure === "refused" && session.savedLogin !== null) {
                        void actions
                            .sessionFailedAction({ id: computerId, failure })
                            .catch(() => {});
                        void askAgain(session.savedLogin, true);
                        return;
                    }
                    const ended = {
                        kind: "ended" as const,
                        name: session.name,
                        failure,
                        stored: !session.askSignIn && session.savedLogin === null,
                        saved,
                        destination: session.destination,
                        reason: null,
                        ownPathId: null,
                        manager: false,
                        detail
                    };
                    setChecked(null);
                    setPhase(ended);
                    // The server's log says nothing about a route it did not take.
                    if (!failure || local) return;
                    // The log is settled and its reason read back, so the screen says why.
                    void actions
                        .sessionFailedAction({ id: computerId, failure })
                        .then((answer) => {
                            if (!answer?.ok) return;
                            const { reason, ownPathId, manager } = answer;
                            setPhase((now) =>
                                now.kind === "ended" ? { ...now, reason, ownPathId, manager } : now
                            );
                        })
                        .catch(() => {});
                }
            };
            // The server cannot reach it; if this computer can, open it from here.
            const tryDirect = async (
                again: Desktop,
                login: typeof remember,
                to: direct.DirectTarget,
                failure: Failure
            ) => {
                triedDirect = true;
                const app = direct.directBridge();
                if (app && (await direct.reachableDirect(app, to))) {
                    direct.saveRoute(computerId, "local");
                    return void open(again, login, true);
                }
                events.ended(failure);
            };
            if (local && !loopback) {
                // Asked for, but the app is gone or could not open it: say so, and go back to the server next time.
                direct.saveRoute(computerId, "server");
                events.ended("unreachable");
                return;
            }
            try {
                engine.current =
                    session.protocol === "rdp"
                        ? await openRdp(options, events)
                        : await openVnc(options, events);
                setUnavailable(engine.current.unavailable);
            } catch (caught) {
                console.error("polaris: the remote desktop client did not start:", caught);
                events.ended("lost");
            }
        },
        [askAgain, computerId, retryLater, t, toast]
    );

    const begin = useCallback(
        async (retrying = false) => {
            if (!retrying) {
                stopRetrying();
                retries.current = 0;
            }
            setPhase((current) =>
                retrying && current.kind === "reconnecting" ? current : { kind: "starting" }
            );
            const [session] = await Promise.all([start(), loadOptions()]);
            // Polaris itself may still be coming back from an update: keep trying while tries remain.
            if (!session) {
                if (retrying && lastSession.current) retryLater(lastSession.current.name);
                return;
            }
            if (session.kind === "terminal") {
                router.replace(session.href);
                return;
            }
            if (session.askSignIn)
                setPhase({
                    kind: "signIn",
                    start: session,
                    mintedAt: Date.now(),
                    saved: null,
                    refusedSaved: false
                });
            else void open(session);
        },
        [loadOptions, open, retryLater, router, start, stopRetrying]
    );
    beginRef.current = begin;

    useEffect(() => {
        void begin();
        return () => {
            stopRetrying();
            engine.current?.disconnect();
        };
        // Once per computer: a reconnect is the button's, not a re-render's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [computerId]);

    // The desktop follows its box - a window resize, a phone turned, the toolbar appearing -
    // settled for a moment so a drag or a rotation is one request.
    useEffect(() => {
        const box = viewport.current;
        if (phase.kind !== "open" || !box || typeof ResizeObserver === "undefined") return;
        const pending = settle((size) => engine.current?.resize(size.width, size.height));
        const observer = new ResizeObserver(() => {
            const next = resizeTarget(box.clientWidth, box.clientHeight, asked.current);
            if (!next) return;
            asked.current = next;
            pending.push(next);
        });
        observer.observe(box);
        return () => {
            observer.disconnect();
            pending.cancel();
        };
    }, [phase.kind]);

    // An open menu closes on a press on the remote screen or its bar, which
    // the remote screen would otherwise keep from the page (`outside-press.ts`).
    useOutsidePressRelay(frame);

    useEffect(() => {
        const onChange = () => setFullscreen(document.fullscreenElement === frame.current);
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        else void frame.current?.requestFullscreen().catch(() => {});
    };

    const signIn = async (
        session: Desktop,
        mintedAt: number,
        username: string,
        password: string,
        remember: boolean
    ) => {
        let fresh: SessionStart | null = session;
        if (Date.now() - mintedAt > TICKET_FRESH_MS) fresh = await start(true);
        if (!fresh || fresh.kind !== "desktop") return;
        void open(
            { ...fresh, username, password, savedLogin: null },
            remember ? { username, password } : null
        );
    };

    const forget = async (name: string) => {
        try {
            await unwrap(() => actions.forgetLoginAction({ id: computerId }), t("errors.generic"));
            setPhase((current) =>
                current.kind === "ended" || current.kind === "signIn"
                    ? { ...current, saved: null }
                    : current
            );
            toast.show({ title: t("session.loginForgotten", { name }) });
        } catch (caught) {
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    const name =
        phase.kind === "signIn" || phase.kind === "connecting" || phase.kind === "open"
            ? phase.start.name
            : phase.kind === "ended" || phase.kind === "reconnecting"
              ? phase.name
              : "";
    const live = phase.kind === "open";
    const send = useCallback((key: CapturedKey) => engine.current?.sendKey(key), []);
    const capture = useKeyboardCapture({ wanted: options.keyboardCapture, live, fullscreen, send });
    const polar = hostUi.polar.usePolarAllowed();
    usePolarisKeysOverSession(frame, { polar, release: send });
    const coarse = useCoarsePointer();
    const touch = useTouchControls(viewport, engine, live && coarse);

    return (
        <div
            ref={frame}
            className={clearWindowControls("fixed inset-0 z-50 flex flex-col bg-background")}
        >
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-2">
                <Button asChild variant="ghost" size="sm">
                    <Link href="/remote-desktops" onClick={() => engine.current?.disconnect()}>
                        <ArrowLeft className="size-4 shrink-0" aria-hidden />
                        <span className="sr-only sm:not-sr-only">{t("actions.back")}</span>
                    </Link>
                </Button>
                <p className="min-w-0 flex-1 truncate text-sm font-medium" title={name}>
                    {name}
                </p>
                <CaptureButton status={capture.status} onResume={capture.resume} />
                <VirtualKeyboard
                    disabled={!live}
                    onKey={send}
                    onCtrlAltDel={() => engine.current?.ctrlAltDel()}
                />
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowOptions(true)}
                    aria-label={t("session.options.open")}
                >
                    <Settings2 className="size-4 shrink-0" aria-hidden />
                    <span className="hidden md:inline">{t("session.options.open")}</span>
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={toggleFullscreen}
                    aria-label={fullscreen ? t("session.exitFullscreen") : t("session.fullscreen")}
                    title={
                        capture.status === "needsFullscreen"
                            ? t("session.capture.needsFullscreenHint")
                            : undefined
                    }
                >
                    {fullscreen ? (
                        <Shrink className="size-4 shrink-0" aria-hidden />
                    ) : (
                        <Expand className="size-4 shrink-0" aria-hidden />
                    )}
                    <span className="hidden md:inline">
                        {fullscreen ? t("session.exitFullscreen") : t("session.fullscreen")}
                    </span>
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={!live && phase.kind !== "connecting"}
                    onClick={() => engine.current?.disconnect()}
                >
                    <Power className="size-4 shrink-0" aria-hidden />
                    <span className="hidden sm:inline">{t("session.disconnect")}</span>
                </Button>
            </div>
            <div className="relative min-h-0 flex-1 bg-black">
                <div
                    ref={viewport}
                    className={
                        live && coarse
                            ? "absolute inset-0 touch-none overflow-hidden"
                            : "absolute inset-0 overflow-hidden"
                    }
                >
                    <div
                        ref={stage}
                        className="absolute inset-0 origin-top-left overflow-hidden"
                        style={
                            touch.view.zoom === 1 && touch.view.x === 0 && touch.view.y === 0
                                ? undefined
                                : {
                                      transform: `translate(${touch.view.x}px, ${touch.view.y}px) scale(${touch.view.zoom})`
                                  }
                        }
                    />
                    {live && coarse ? <TrackpadCursor at={touch.cursor} /> : null}
                </div>
                {phase.kind === "starting" || phase.kind === "connecting" ? (
                    <Overlay>
                        <Loader2
                            className="size-6 shrink-0 animate-spin text-muted-foreground"
                            aria-hidden
                        />
                        <p className="text-sm text-muted-foreground">
                            {t("session.connecting", { name: name || "..." })}
                        </p>
                    </Overlay>
                ) : null}
                {phase.kind === "reconnecting" ? (
                    <Overlay>
                        <Loader2
                            className="size-6 shrink-0 animate-spin text-muted-foreground"
                            aria-hidden
                        />
                        <p role="status" className="max-w-md text-center text-sm">
                            {t("session.reconnecting", { name: phase.name })}
                        </p>
                        <Button
                            variant="outline"
                            onClick={() => {
                                stopRetrying();
                                setPhase({
                                    kind: "ended",
                                    name: phase.name,
                                    failure: "lost",
                                    stored: true,
                                    saved: lastSession.current?.savedLogin ?? null,
                                    destination: lastSession.current?.destination ?? "",
                                    reason: null,
                                    ownPathId: null,
                                    manager: false
                                });
                            }}
                        >
                            {t("session.stopReconnecting")}
                        </Button>
                    </Overlay>
                ) : null}
                {phase.kind === "signIn" ? (
                    <Overlay>
                        <SignInForm
                            session={phase.start}
                            saved={phase.saved}
                            refusedSaved={phase.refusedSaved}
                            onForget={() => forget(phase.start.name)}
                            onSubmit={(username, password, remember) =>
                                void signIn(
                                    phase.start,
                                    phase.mintedAt,
                                    username,
                                    password,
                                    remember
                                )
                            }
                        />
                    </Overlay>
                ) : null}
                {phase.kind === "ended" ? (
                    <Overlay>
                        <MonitorX className="size-8 shrink-0 text-muted-foreground" aria-hidden />
                        {reachProblem(phase.reason) ? (
                            <div className="w-full max-w-md">
                                <ReachNote
                                    centered
                                    reach={checked ?? reachProblem(phase.reason)!}
                                    {...splitDestination(phase.destination)}
                                    canEditComputer={phase.manager}
                                    onChoosePath={() => setFixing("route")}
                                    onEditComputer={() => setFixing("computer")}
                                />
                            </div>
                        ) : (
                            <p className="max-w-md text-center text-sm">{endedText(t, phase)}</p>
                        )}
                        {phase.failure && phase.detail ? (
                            <p className="max-w-md select-text break-words text-center font-mono text-xs text-muted-foreground">
                                {t("session.clientSaid", { detail: phase.detail })}
                            </p>
                        ) : null}
                        <div className="flex flex-wrap justify-center gap-2">
                            <Button onClick={() => void begin()}>
                                {phase.failure ? t("actions.retry") : t("session.reconnect")}
                            </Button>
                            {direct.directBridge() && lastSession.current ? (
                                <Button
                                    variant="outline"
                                    title={t("session.directHint")}
                                    onClick={() =>
                                        lastSession.current &&
                                        void open(lastSession.current, null, true)
                                    }
                                >
                                    {t("session.direct")}
                                </Button>
                            ) : null}
                            <Button asChild variant="outline">
                                <Link href="/remote-desktops">{t("actions.back")}</Link>
                            </Button>
                        </div>
                        {phase.failure !== null &&
                        OUT_OF_REACH.includes(phase.failure) &&
                        !direct.directBridge() ? (
                            <p className="max-w-md text-center text-xs text-muted-foreground">
                                {t("session.directNoApp")}
                            </p>
                        ) : null}
                        {phase.saved !== null ? (
                            <SavedLogin
                                username={phase.saved}
                                onChange={() => void askAgain(phase.saved, false)}
                                onForget={() => forget(phase.name)}
                            />
                        ) : null}
                    </Overlay>
                ) : null}
                {phase.kind === "ended" && fixing === "route" ? (
                    <RouteDialog
                        computerId={computerId}
                        name={phase.name}
                        current={phase.ownPathId}
                        onOpenChange={(open) => !open && setFixing(null)}
                        onSaved={(answer) => {
                            setFixing(null);
                            setChecked(answer.reach);
                        }}
                    />
                ) : null}
                {phase.kind === "ended" && fixing === "computer" ? (
                    <ComputerDialog
                        computerId={computerId}
                        onOpenChange={(open) => !open && setFixing(null)}
                        onSaved={() => setFixing(null)}
                    />
                ) : null}
                {showOptions ? (
                    <SessionOptionsDialog
                        computerId={computerId}
                        name={name}
                        options={options}
                        source={source}
                        unavailable={live ? unavailable : []}
                        protocol={
                            phase.kind === "signIn" ||
                            phase.kind === "connecting" ||
                            phase.kind === "open"
                                ? phase.start.protocol
                                : null
                        }
                        onOpenChange={(next) => !next && setShowOptions(false)}
                        onSaved={(answer) => {
                            setShowOptions(false);
                            optionsRef.current = answer.options;
                            setOptions(answer.options);
                            setSource(answer.source);
                            toast.show({
                                title:
                                    live || phase.kind === "connecting"
                                        ? t("session.options.savedNext")
                                        : t("session.options.saved")
                            });
                        }}
                    />
                ) : null}
                {phase.kind === "error" ? (
                    <Overlay>
                        <MonitorX className="size-8 shrink-0 text-muted-foreground" aria-hidden />
                        <p className="max-w-md text-center text-sm">{phase.message}</p>
                        <Button asChild variant="outline">
                            <Link href="/remote-desktops">{t("actions.back")}</Link>
                        </Button>
                    </Overlay>
                ) : null}
            </div>
            {live && coarse ? <PhoneToolbar engine={engine} controls={touch} /> : null}
        </div>
    );
}

function endedText(
    t: ReturnType<typeof useRemoteT>,
    phase: Extract<Phase, { kind: "ended" }>
): string {
    const name = phase.name;
    switch (phase.failure) {
        case null:
            return t("session.ended", { name });
        case "refused":
            return phase.stored
                ? t("failure.refusedStored", { name })
                : t("failure.refused", { name });
        case "unreachable":
            return t("failure.unreachable", { name });
        case "closed":
            return t("failure.closed", { name });
        case "notFound":
            return t("failure.notFound", { name });
        case "tls":
            return t("failure.tls", { name });
        case "securityLayer":
            return t("failure.securityLayer", { name });
        case "stalled":
            return t("failure.stalled", { name });
        case "expired":
            return t("failure.expired");
        default:
            return t("failure.lost", { name });
    }
}

function Overlay({ children }: { children: React.ReactNode }) {
    return (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-4">
            {children}
        </div>
    );
}

/** "Saved login: <user>" with Change and Forget; the password itself is never shown. */
function SavedLogin({
    username,
    onChange,
    onForget
}: {
    username: string;
    onChange?: () => void;
    onForget: () => void | Promise<void>;
}) {
    const t = useRemoteT();
    // A stored password: nothing pretends it is gone before the server says so.
    const [forgetting, setForgetting] = useState(false);
    const forget = async () => {
        setForgetting(true);
        await onForget();
        setForgetting(false);
    };
    return (
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span className="min-w-0 truncate" title={username}>
                {username
                    ? t("session.savedLogin", { user: username })
                    : t("session.savedPassword")}
            </span>
            {onChange ? (
                <Button type="button" variant="ghost" size="xs" onClick={onChange}>
                    {t("session.changeLogin")}
                </Button>
            ) : null}
            <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={forgetting}
                onClick={() => void forget()}
            >
                {forgetting ? t("session.forgettingLogin") : t("session.forgetLogin")}
            </Button>
        </div>
    );
}

function SignInForm({
    session,
    saved,
    refusedSaved,
    onForget,
    onSubmit
}: {
    session: Desktop;
    saved: string | null;
    refusedSaved: boolean;
    onForget: () => void | Promise<void>;
    onSubmit: (username: string, password: string, remember: boolean) => void;
}) {
    const t = useRemoteT();
    const [username, setUsername] = useState(session.username);
    const [password, setPassword] = useState("");
    // Replacing a saved sign-in keeps the new one saved unless unticked.
    const [remember, setRemember] = useState(saved !== null);
    // VNC asks only for a password; RDP needs both.
    const needsUser = session.protocol === "rdp";
    const ready = password.length > 0 && (!needsUser || username.trim().length > 0);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (ready) onSubmit(username.trim(), password, remember);
    };
    return (
        <form
            onSubmit={submit}
            className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-border bg-background p-4"
        >
            <div className="min-w-0">
                <h2 className="truncate text-base font-semibold">
                    {t("session.signInTitle", { name: session.name })}
                </h2>
                <p className="text-sm text-muted-foreground">
                    {refusedSaved
                        ? t("session.savedRefused", { name: session.name })
                        : t("session.signInBody")}
                </p>
            </div>
            {needsUser ? (
                <label className="flex flex-col gap-1 text-sm">
                    <span>
                        {t("form.username")} <span aria-hidden>*</span>
                    </span>
                    <Input
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                        autoComplete="username"
                        autoFocus
                        required
                    />
                </label>
            ) : null}
            <label className="flex flex-col gap-1 text-sm">
                <span>
                    {t("form.password")} <span aria-hidden>*</span>
                </span>
                <Input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    autoFocus={!needsUser}
                    required
                />
            </label>
            <label className="flex items-start gap-2 text-sm">
                <Checkbox
                    checked={remember}
                    onChange={(event) => setRemember(event.target.checked)}
                />
                <span className="min-w-0">
                    {t("session.remember")}
                    <span className="block text-xs text-muted-foreground">
                        {t("session.rememberHint")}
                    </span>
                </span>
            </label>
            <Button
                type="submit"
                aria-disabled={!ready}
                className={ready ? undefined : "opacity-60"}
            >
                {t("session.connect")}
            </Button>
            {saved !== null ? <SavedLogin username={saved} onForget={onForget} /> : null}
        </form>
    );
}

/**
 * Whether the system shortcuts go to the remote computer: said when they do,
 * a button when one click takes the keyboard back (after Ctrl+Alt+Home),
 * nothing while there is no session. Needing full screen is not a second
 * button: the toolbar's own Full screen button carries that hint.
 */
function CaptureButton({ status, onResume }: { status: CaptureStatus; onResume: () => void }) {
    const t = useRemoteT();
    if (status === "off" || status === "needsFullscreen") return null;
    if (status === "released") {
        return (
            <Button
                variant="ghost"
                size="sm"
                onClick={onResume}
                title={t(`session.capture.${status}Hint`)}
                aria-label={t(`session.capture.${status}`)}
            >
                <Command className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="hidden lg:inline">{t(`session.capture.${status}`)}</span>
            </Button>
        );
    }
    return (
        <span
            role="status"
            className="flex min-w-0 shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground"
            title={t(`session.capture.${status}Hint`)}
        >
            <Command
                className={status === "active" ? "size-4 shrink-0 text-primary" : "size-4 shrink-0"}
                aria-hidden
            />
            <span className="sr-only lg:not-sr-only lg:truncate">
                {t(`session.capture.${status}`)}
            </span>
        </span>
    );
}
