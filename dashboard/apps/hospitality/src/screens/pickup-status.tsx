"use client";

/**
 * A takeaway's number on the guest's receipt page: preparing, ready to
 * collect, or collected. It asks again every few seconds while the page is
 * shown (and at once when the phone shows it again), and when the order
 * turns ready the page rings, vibrates and says so in the tab's title.
 *
 * "Tell me when it is ready" asks the phone for a Web Push alert, so it
 * arrives with the page closed. Where the browser cannot (an iPhone shows
 * push only to an app added to the home screen; a browser with notifications
 * blocked) it says to keep the page open instead. Turning the alert off
 * forgets this order's subscription on the server and leaves the browser's
 * own subscription alone: Polaris may use it for the account signed in here.
 *
 * The words come from the server page in the reader's language.
 */

import { chime } from "./chime";
import { Button, cn } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { BellRing, ChefHat, CircleCheck, PackageCheck } from "lucide-react";
import type { PickupState, PickupStatus as Status } from "../lib/pickup-push";

/** How often an open page asks: a guest standing at the counter wants to know within seconds. */
export const POLL_MS = 15_000;

/** A page left open for hours stops asking: the order was collected long ago. */
const POLL_FOR_MS = 3 * 3_600_000;

export interface PickupWords {
    readonly number: string;
    readonly preparing: string;
    readonly preparingHint: string;
    readonly ready: string;
    readonly readyHint: string;
    readonly collected: string;
    readonly notify: string;
    readonly notifyOn: string;
    readonly notifyOff: string;
    readonly keepOpen: string;
    readonly blocked: string;
    readonly failed: string;
    readonly readyTitle: string;
}

type Alert = "unknown" | "off" | "asking" | "on" | "blocked" | "unsupported" | "failed";

const remembered = (token: string) => `hospitality:pickup:${token}`;

function pushSupported(): boolean {
    return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** The VAPID key as the browser takes it (RFC 8292 applicationServerKey). */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
    const padded = `${base64url}${"=".repeat((4 - (base64url.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

function readRemembered(token: string): string | null {
    try {
        return localStorage.getItem(remembered(token));
    } catch {
        return null;
    }
}

function writeRemembered(token: string, endpoint: string | null): void {
    try {
        if (endpoint) localStorage.setItem(remembered(token), endpoint);
        else localStorage.removeItem(remembered(token));
    } catch {
        // Storage blocked: the switch shows off on the next visit; the alert still arrives.
    }
}

export function PickupStatus(props: { token: string; initial: Status; vapidKey: string | null; words: PickupWords }) {
    const { words } = props;
    const [status, setStatus] = useState<Status>(props.initial);
    const [alert, setAlert] = useState<Alert>("unknown");
    const last = useRef<PickupState>(props.initial.state);
    const title = useRef<string | null>(null);

    // Whether the alert can be offered here, and whether this phone already asked for it.
    useEffect(() => {
        if (!pushSupported() || !props.vapidKey) return setAlert("unsupported");
        if (Notification.permission === "denied") return setAlert("blocked");
        setAlert(readRemembered(props.token) ? "on" : "off");
    }, [props.token, props.vapidKey]);

    useEffect(() => {
        if (status.state === "collected") return;
        const started = Date.now();
        let stopped = false;
        const ask = () => {
            if (stopped || document.visibilityState !== "visible" || Date.now() - started > POLL_FOR_MS) return;
            fetch(`/api/hospitality/pickup?t=${encodeURIComponent(props.token)}`, { cache: "no-store" })
                .then((answer) => (answer.ok ? (answer.json() as Promise<Status>) : null))
                .then((next) => next && !stopped && setStatus(next))
                .catch(() => undefined);
        };
        const timer = setInterval(ask, POLL_MS);
        document.addEventListener("visibilitychange", ask);
        return () => {
            stopped = true;
            clearInterval(timer);
            document.removeEventListener("visibilitychange", ask);
        };
    }, [props.token, status.state]);

    // Ready while the page is open: ring, buzz and say it in the tab, once.
    useEffect(() => {
        const before = last.current;
        last.current = status.state;
        if (status.state === "ready" && before === "preparing") {
            chime([880, 1320, 1760]);
            try {
                navigator.vibrate?.([300, 150, 300, 150, 300]);
            } catch {
                // No vibration here: the page still shows it.
            }
            title.current ??= document.title;
            document.title = words.readyTitle;
        } else if (status.state !== "ready" && title.current !== null) {
            document.title = title.current;
            title.current = null;
        }
    }, [status.state, words.readyTitle]);

    const turnOn = async () => {
        setAlert("asking");
        try {
            const permission = await Notification.requestPermission();
            if (permission !== "granted") return setAlert(permission === "denied" ? "blocked" : "off");
            await navigator.serviceWorker.register("/sw.js", { scope: "/" });
            const worker = await navigator.serviceWorker.ready;
            const subscription = (await worker.pushManager.getSubscription()) ?? (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(props.vapidKey!) }));
            const answer = await fetch("/api/hospitality/pickup", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ token: props.token, subscription: subscription.toJSON() })
            });
            if (!answer.ok) throw new Error(String(answer.status));
            writeRemembered(props.token, subscription.endpoint);
            setAlert("on");
        } catch {
            setAlert("failed");
        }
    };

    const turnOff = () => {
        const endpoint = readRemembered(props.token);
        writeRemembered(props.token, null);
        setAlert("off");
        if (endpoint) {
            void fetch("/api/hospitality/pickup", {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ token: props.token, endpoint })
            }).catch(() => undefined);
        }
    };

    const ready = status.state === "ready";
    const collected = status.state === "collected";
    const Icon = ready ? PackageCheck : collected ? CircleCheck : ChefHat;

    return (
        <section
            data-pickup-state={status.state}
            aria-live="polite"
            className={cn(
                "flex min-w-0 flex-col items-center gap-3 rounded-lg border p-4 text-center shadow-sm print:hidden",
                ready ? "border-green-600 bg-green-600 text-white" : "bg-background"
            )}
        >
            <p className={cn("text-sm", ready ? "text-white/90" : "text-muted-foreground")}>{words.number}</p>
            <p className="text-6xl font-bold tabular-nums leading-none">#{status.no}</p>
            <p className="flex min-w-0 items-center gap-2 text-lg font-semibold">
                <Icon className="size-6 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{ready ? words.ready : collected ? words.collected : words.preparing}</span>
            </p>
            {!collected ? <p className={cn("text-sm", ready ? "text-white/90" : "text-muted-foreground")}>{ready ? words.readyHint : words.preparingHint}</p> : null}
            {!collected && !ready ? (
                alert === "off" || alert === "asking" || alert === "failed" ? (
                    <div className="flex min-w-0 flex-col items-center gap-2">
                        <Button className="min-h-11" data-primary-action disabled={alert === "asking"} onClick={() => void turnOn()}>
                            <BellRing aria-hidden /> {words.notify}
                        </Button>
                        {alert === "failed" ? <p className="text-sm text-destructive">{words.failed}</p> : null}
                    </div>
                ) : alert === "on" ? (
                    <div className="flex min-w-0 flex-col items-center gap-2">
                        <p className="text-sm text-green-700 dark:text-green-400">{words.notifyOn}</p>
                        <Button variant="ghost" className="min-h-11" onClick={turnOff}>
                            {words.notifyOff}
                        </Button>
                    </div>
                ) : alert === "blocked" ? (
                    <p className="text-sm text-muted-foreground">{words.blocked}</p>
                ) : alert === "unsupported" ? (
                    <p className="text-sm text-muted-foreground">{words.keepOpen}</p>
                ) : null
            ) : null}
        </section>
    );
}
