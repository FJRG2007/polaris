"use client";

/**
 * One computer, open over the whole window: `/remote-desktops/connect/<id>`.
 *
 * The bar on top is the only chrome: the computer's name, Ctrl+Alt+Del, full
 * screen and Disconnect. The desktop follows the window's size (RDP asks the
 * computer for the new size through its display control channel; noVNC asks
 * with `resizeSession`), and what is copied on either side can be pasted on
 * the other. When the computer has no saved sign-in the person types their own
 * here; it goes to the computer and is never kept.
 *
 * Every way it can end is said in words that point at the fix: off or out of
 * reach, sign-in refused, remote desktop switched off, connection lost. When
 * the computer was not reached, the reason the gateway recorded (a private
 * network, a jump host that refused its sign-in...) is read back and shown with
 * the button that fixes it (`ReachNote`), and the log keeps the same reason.
 */

import Link from "next/link";
import { ReachNote } from "./reach-note";
import { RouteDialog } from "./route-dialog";
import { ComputerDialog } from "./computer-dialog";
import { REACH_PROBLEMS, type ReachProblem, type ReachState, type SessionReason } from "../model/reach";
import { Button, clearWindowControls, Input } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import type { SessionStart } from "../model/computers";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { gatewayUrl, openRdp, openVnc, type Engine, type Failure } from "./engines";
import { ArrowLeft, Expand, Loader2, MonitorX, Power, Shrink, Keyboard } from "lucide-react";

type Desktop = Extract<SessionStart, { kind: "desktop" }>;

type Phase =
    | { readonly kind: "starting" }
    | { readonly kind: "signIn"; readonly start: Desktop; readonly mintedAt: number }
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
      }
    | { readonly kind: "error"; readonly message: string };

/** A ticket is good for a minute; one older than this is renewed before use. */
const TICKET_FRESH_MS = 45_000;

function reachProblem(reason: SessionReason | null): ReachProblem | null {
    return (REACH_PROBLEMS as readonly string[]).includes(reason ?? "") ? (reason as ReachProblem) : null;
}

/** `host:port` as the session start names the computer, split at the last colon. */
function splitDestination(destination: string): { host: string; port: number } {
    const at = destination.lastIndexOf(":");
    return at < 0 ? { host: destination, port: 0 } : { host: destination.slice(0, at), port: Number(destination.slice(at + 1)) };
}

export function SessionScreen({ computerId }: { computerId: string }) {
    const t = useRemoteT();
    const router = useRouter();
    const [phase, setPhase] = useState<Phase>({ kind: "starting" });
    const [fullscreen, setFullscreen] = useState(false);
    const stage = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLDivElement>(null);
    const engine = useRef<Engine | null>(null);
    const [fixing, setFixing] = useState<"route" | "computer" | null>(null);
    const [checked, setChecked] = useState<ReachState | null>(null);

    const start = useCallback(async (): Promise<SessionStart | null> => {
        try {
            const answer = await unwrap(() => actions.connectAction({ id: computerId }), t("errors.generic"));
            return answer.session;
        } catch (caught) {
            setPhase({ kind: "error", message: caught instanceof Error ? caught.message : t("errors.generic") });
            return null;
        }
    }, [computerId, t]);

    const open = useCallback(
        async (session: Desktop) => {
            const container = stage.current;
            if (!container) return;
            container.replaceChildren();
            setPhase({ kind: "connecting", start: session });
            const options = {
                container,
                url: gatewayUrl(session.path, window.location),
                token: session.token,
                destination: session.destination,
                username: session.username,
                password: session.password,
                domain: session.domain,
                width: Math.max(640, Math.round(container.clientWidth)),
                height: Math.max(480, Math.round(container.clientHeight))
            };
            const events = {
                connected: () => setPhase({ kind: "open", start: session }),
                ended: (failure: Failure | null) => {
                    engine.current = null;
                    container.replaceChildren();
                    const ended = {
                        kind: "ended" as const,
                        name: session.name,
                        failure,
                        stored: !session.askSignIn,
                        destination: session.destination,
                        reason: null,
                        ownPathId: null,
                        manager: false
                    };
                    setChecked(null);
                    setPhase(ended);
                    if (!failure) return;
                    // The log is settled and its reason read back, so the screen says why.
                    void actions
                        .sessionFailedAction({ id: computerId, failure })
                        .then((answer) => {
                            if (!answer?.ok) return;
                            const { reason, ownPathId, manager } = answer;
                            setPhase((now) => (now.kind === "ended" ? { ...now, reason, ownPathId, manager } : now));
                        })
                        .catch(() => {});
                }
            };
            try {
                engine.current = session.protocol === "rdp" ? await openRdp(options, events) : await openVnc(options, events);
            } catch (caught) {
                console.error("polaris: the remote desktop client did not start:", caught);
                events.ended("lost");
            }
        },
        [computerId]
    );

    const begin = useCallback(async () => {
        setPhase({ kind: "starting" });
        const session = await start();
        if (!session) return;
        if (session.kind === "terminal") {
            router.replace(session.href);
            return;
        }
        if (session.askSignIn) setPhase({ kind: "signIn", start: session, mintedAt: Date.now() });
        else void open(session);
    }, [open, router, start]);

    useEffect(() => {
        void begin();
        return () => engine.current?.disconnect();
        // Once per computer: a reconnect is the button's, not a re-render's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [computerId]);

    // The desktop follows the window, settled for a moment so a drag is one request.
    useEffect(() => {
        if (phase.kind !== "open") return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onResize = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const box = stage.current;
                if (box) engine.current?.resize(Math.round(box.clientWidth), Math.round(box.clientHeight));
            }, 300);
        };
        window.addEventListener("resize", onResize);
        return () => {
            clearTimeout(timer);
            window.removeEventListener("resize", onResize);
        };
    }, [phase.kind]);

    useEffect(() => {
        const onChange = () => setFullscreen(document.fullscreenElement === frame.current);
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        else void frame.current?.requestFullscreen().catch(() => {});
    };

    const signIn = async (session: Desktop, mintedAt: number, username: string, password: string) => {
        let fresh: SessionStart | null = session;
        if (Date.now() - mintedAt > TICKET_FRESH_MS) fresh = await start();
        if (!fresh || fresh.kind !== "desktop") return;
        void open({ ...fresh, username, password });
    };

    const name = phase.kind === "signIn" || phase.kind === "connecting" || phase.kind === "open" ? phase.start.name : phase.kind === "ended" ? phase.name : "";
    const live = phase.kind === "open";

    return (
        <div ref={frame} className={clearWindowControls("fixed inset-0 z-50 flex flex-col bg-background")}>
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
                <Button variant="ghost" size="sm" disabled={!live} onClick={() => engine.current?.ctrlAltDel()}>
                    <Keyboard className="size-4 shrink-0" aria-hidden />
                    <span className="hidden md:inline">{t("session.ctrlAltDel")}</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={toggleFullscreen} aria-label={fullscreen ? t("session.exitFullscreen") : t("session.fullscreen")}>
                    {fullscreen ? <Shrink className="size-4 shrink-0" aria-hidden /> : <Expand className="size-4 shrink-0" aria-hidden />}
                    <span className="hidden md:inline">{fullscreen ? t("session.exitFullscreen") : t("session.fullscreen")}</span>
                </Button>
                <Button variant="outline" size="sm" disabled={!live && phase.kind !== "connecting"} onClick={() => engine.current?.disconnect()}>
                    <Power className="size-4 shrink-0" aria-hidden />
                    <span className="hidden sm:inline">{t("session.disconnect")}</span>
                </Button>
            </div>
            <div className="relative min-h-0 flex-1 bg-black">
                <div ref={stage} className="absolute inset-0 overflow-hidden" />
                {phase.kind === "starting" || phase.kind === "connecting" ? (
                    <Overlay>
                        <Loader2 className="size-6 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                        <p className="text-sm text-muted-foreground">{t("session.connecting", { name: name || "..." })}</p>
                    </Overlay>
                ) : null}
                {phase.kind === "signIn" ? (
                    <Overlay>
                        <SignInForm
                            session={phase.start}
                            onSubmit={(username, password) => void signIn(phase.start, phase.mintedAt, username, password)}
                        />
                    </Overlay>
                ) : null}
                {phase.kind === "ended" ? (
                    <Overlay>
                        <MonitorX className="size-8 shrink-0 text-muted-foreground" aria-hidden />
                        {reachProblem(phase.reason) ? (
                            <div className="w-full max-w-md text-center">
                                <ReachNote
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
                        <div className="flex flex-wrap justify-center gap-2">
                            <Button onClick={() => void begin()}>{phase.failure ? t("actions.retry") : t("session.reconnect")}</Button>
                            <Button asChild variant="outline">
                                <Link href="/remote-desktops">{t("actions.back")}</Link>
                            </Button>
                        </div>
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
                    <ComputerDialog computerId={computerId} onOpenChange={(open) => !open && setFixing(null)} onSaved={() => setFixing(null)} />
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
        </div>
    );
}

function endedText(t: ReturnType<typeof useRemoteT>, phase: Extract<Phase, { kind: "ended" }>): string {
    const name = phase.name;
    switch (phase.failure) {
        case null:
            return t("session.ended", { name });
        case "refused":
            return phase.stored ? t("failure.refusedStored", { name }) : t("failure.refused", { name });
        case "unreachable":
            return t("failure.unreachable", { name });
        case "tls":
            return t("failure.tls", { name });
        case "expired":
            return t("failure.expired");
        default:
            return t("failure.lost", { name });
    }
}

function Overlay({ children }: { children: React.ReactNode }) {
    return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-4">{children}</div>;
}

function SignInForm({ session, onSubmit }: { session: Desktop; onSubmit: (username: string, password: string) => void }) {
    const t = useRemoteT();
    const [username, setUsername] = useState(session.username);
    const [password, setPassword] = useState("");
    // VNC asks only for a password; RDP needs both.
    const needsUser = session.protocol === "rdp";
    const ready = password.length > 0 && (!needsUser || username.trim().length > 0);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (ready) onSubmit(username.trim(), password);
    };
    return (
        <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-border bg-background p-4">
            <div className="min-w-0">
                <h2 className="truncate text-base font-semibold">{t("session.signInTitle", { name: session.name })}</h2>
                <p className="text-sm text-muted-foreground">{t("session.signInBody")}</p>
            </div>
            {needsUser ? (
                <label className="flex flex-col gap-1 text-sm">
                    <span>
                        {t("form.username")} <span aria-hidden>*</span>
                    </span>
                    <Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoFocus required />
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
            <Button type="submit" aria-disabled={!ready} className={ready ? undefined : "opacity-60"}>
                {t("session.connect")}
            </Button>
        </form>
    );
}
