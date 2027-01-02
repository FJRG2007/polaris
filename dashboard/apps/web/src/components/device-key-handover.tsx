"use client";

/**
 * New devices of an account reaching its end-to-end keys (docs/chat-e2ee-mls.md,
 * "New devices of an account"), on every page of a signed-in session.
 *
 * - A browser without the account key asks the account's other devices for it
 *   and keeps it once one answers: in convenient mode with nothing to do, in
 *   strict mode once a person approves it elsewhere after comparing the code
 *   this browser shows (`useKeyRequest`, read by the chat's unlock dialog).
 * - A browser holding the key answers: on its own in convenient mode; in
 *   strict mode it asks first. The new device's sign-in alert is the one
 *   notice the account gets about it; no browser adds one of its own (BUG-0318).
 *
 * Looked at on load, when the tab comes back or the network returns, on the
 * chat stream's `device-key` frame and whenever that stream reopens - followed
 * from here, so every page answers at once and not only Chat - every `POLL_MS`
 * while visible and every `HIDDEN_POLL_MS` while not: a tab left in the background is often the
 * only device of the account that is open, and in convenient mode it answers
 * with nobody looking (BUG-0307).
 */

import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChatStream } from "@/app/(app)/chat/use-chat-stream";
import type * as handover from "@/lib/chat/e2ee/device-handover-client";

/** The key exchange and its post-quantum crypto load after the page, not with the shell. */
const loadHandover = () => import("@/lib/chat/e2ee/device-handover-client");
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, settingType } from "@polaris/ui";

/** How long another device has to answer before the chat says anything about it. */
export const ANSWER_GRACE_MS = 15_000;
const POLL_MS = 20_000;
/** How often a tab out of sight looks: slower, since every hidden tab of every account pays for it. */
const HIDDEN_POLL_MS = 60_000;
/** Where "It's mine" used to be kept, on this browser only, before that notice was retired (BUG-0313, BUG-0318). */
const RETIRED_ACKNOWLEDGED = "polaris:e2ee-added-seen:";

function forgetRetiredAcknowledged(userId: string): void {
    try {
        localStorage.removeItem(RETIRED_ACKNOWLEDGED + userId);
    } catch {
        // Storage refused: nothing to clean either.
    }
}

type RequestState =
    | { readonly kind: "none" }
    /** This page's first ask is on its way: the chat says it is looking rather than that the history is locked. */
    | { readonly kind: "asking" }
    | { readonly kind: "waiting"; readonly mode: handover.DeviceTrustMode; readonly code: string; readonly otherSessions: number }
    | { readonly kind: "denied" }
    /**
     * The key was handed over and kept here, and the chat is opening what waited on it: the line keeps
     * saying it is on its way until the rows open, never "locked" for the moment in between (BUG-0307).
     */
    | { readonly kind: "kept" };

let requestState: RequestState = { kind: "none" };
/** Whether this page asked once already: only the first ask shows as `asking`, so a retry never flickers the line. */
let askedOnce = false;
const requestListeners = new Set<() => void>();

function setRequestState(next: RequestState): void {
    requestState = next;
    for (const listener of requestListeners) listener();
}

/** Whether this page's ask has gone `ANSWER_GRACE_MS` without the key arriving. */
let overdue = false;
let grace: number | null = null;

function setOverdue(next: boolean): void {
    if (overdue === next) return;
    overdue = next;
    for (const listener of requestListeners) listener();
}

function startGrace(): void {
    grace ??= window.setTimeout(() => setOverdue(true), ANSWER_GRACE_MS);
}

function endGrace(): void {
    if (grace !== null) window.clearTimeout(grace);
    grace = null;
    setOverdue(false);
}

function subscribeRequest(listener: () => void): () => void {
    requestListeners.add(listener);
    return () => void requestListeners.delete(listener);
}

/** Whether no device has answered this browser within a reasonable wait. */
export function useKeyRequestOverdue(): boolean {
    return useSyncExternalStore(
        subscribeRequest,
        () => overdue,
        () => false
    );
}

/** This browser's own request for the account key, for the chat's unlock dialog. */
export function useKeyRequest(): RequestState {
    return useSyncExternalStore(
        subscribeRequest,
        () => requestState,
        () => requestState
    );
}

/** This browser's sealed-chat device id, the one an approval names. */
async function approverDeviceId(userId: string): Promise<string | null> {
    try {
        return (await import("@/lib/chat/e2ee/mls-browser")).browserDeviceId(userId);
    } catch {
        return null;
    }
}

export function DeviceKeyHandover({ userId }: { userId: string }) {
    const t = useTranslations("accountSecurity");
    const [asks, setAsks] = useState<handover.PendingRequest[]>([]);
    const asking = asks[0] ?? null;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const open = useRef<handover.OpenRequest | null>(null);
    const running = useRef(false);
    // Poked while a look was running: one more look once it ends, so no frame is lost.
    const again = useRef(false);
    const seen = useRef(new Set<string>());
    // Requests asked again once because their answer did not open here.
    const reasked = useRef(new Set<string>());

    const once = useCallback(async () => {
        // A browser without the key: ask once per page, then collect.
        if (!open.current) {
            startGrace();
            const first = !askedOnce;
            askedOnce = true;
            if (first) setRequestState({ kind: "asking" });
            const asked = await loadHandover().then((client) => client.requestKey()).catch(() => null);
            if (asked) {
                open.current = asked;
                setRequestState({ kind: "waiting", mode: asked.mode, code: asked.code, otherSessions: asked.otherSessions });
            } else if (first) setRequestState({ kind: "none" });
        }
        if (open.current) {
            const result = await (await loadHandover()).collectKey(open.current);
            if (result === "kept" || result === "gone") {
                open.current = null;
                if (result === "kept") endGrace();
                setRequestState({ kind: result === "kept" ? "kept" : "none" });
            } else if (result === "unusable" && !reasked.current.has(open.current.requestId)) {
                // Sealed before the key was rotated: asking again has the server drop that answer.
                reasked.current.add(open.current.requestId);
                open.current = null;
                again.current = true;
            } else if (result === "denied") setRequestState({ kind: "denied" });
            return;
        }
        // A browser holding the key: answer the others.
        const pending = await (await loadHandover()).pendingRequests();
        if (!pending) return;
        // A request answered or refused on another device stops asking here.
        const stillOpen = new Set(pending.requests.map((request) => request.requestId));
        setAsks((current) => (current.every((request) => stillOpen.has(request.requestId)) ? current : current.filter((request) => stillOpen.has(request.requestId))));
        const device = await approverDeviceId(userId);
        if (!device) return;
        for (const request of pending.requests) {
            if (pending.mode === "strict") {
                if (seen.current.has(request.requestId)) continue;
                seen.current.add(request.requestId);
                setAsks((current) => [...current, request]);
                continue;
            }
            // Listed means unanswered, so it is answered each time it is listed: a failed send is
            // tried again, and one whose answer the server dropped is answered anew.
            await (await loadHandover()).approve(request, device);
        }
    }, [userId]);

    const lookedAt = useRef(0);
    const look = useCallback(async () => {
        lookedAt.current = Date.now();
        // Poked while a look was running: that look goes round once more, so no frame is lost.
        if (running.current) {
            again.current = true;
            return;
        }
        running.current = true;
        try {
            do {
                again.current = false;
                // The client's code not arriving (offline) is the next look's to retry.
                await once().catch(() => undefined);
            } while (again.current);
        } finally {
            running.current = false;
        }
    }, [once]);

    useEffect(() => forgetRetiredAcknowledged(userId), [userId]);

    useChatStream(
        (frame) => {
            if (frame.kind === "device-key") void look();
        },
        // Whatever was said while the stream was down is only on the server.
        () => void look()
    );

    useEffect(() => {
        void look();
        const poke = () => void look();
        const tick = () => {
            if (document.visibilityState === "hidden" && Date.now() - lookedAt.current < HIDDEN_POLL_MS) return;
            void look();
        };
        const timer = window.setInterval(tick, POLL_MS);
        window.addEventListener("online", poke);
        document.addEventListener("visibilitychange", poke);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("online", poke);
            document.removeEventListener("visibilitychange", poke);
        };
    }, [look]);

    const answer = async (approved: boolean) => {
        if (!asking) return;
        setBusy(true);
        setError(null);
        const device = await approverDeviceId(userId);
        const ok = approved ? device !== null && (await (await loadHandover()).approve(asking, device, asking.code)) === "approved" : await (await loadHandover()).deny(asking.requestId);
        setBusy(false);
        if (!ok) return setError(t("deviceTrust.failed"));
        setAsks((current) => current.slice(1));
        void look();
    };

    return (
        <>
            <Dialog open={asking !== null} onOpenChange={(next) => !next && !busy && setAsks((current) => current.slice(1))}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("deviceTrust.approveTitle")}</DialogTitle>
                        <DialogDescription>{t("deviceTrust.approveBody", { origin: asking?.origin ?? "" })}</DialogDescription>
                    </DialogHeader>
                    <div className="flex flex-col gap-2">
                        <p className={settingType.body}>{t("deviceTrust.approveCompare")}</p>
                        <p className="font-mono text-2xl tracking-widest" data-testid="handover-code">
                            {asking?.code}
                        </p>
                        {error ? <p className={settingType.error}>{error}</p> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" disabled={busy} onClick={() => void answer(false)}>
                            {t("deviceTrust.deny")}
                        </Button>
                        <Button disabled={busy} onClick={() => void answer(true)}>
                            {t("deviceTrust.approve")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}

/**
 * Where this browser's own request to the account's other devices stands:
 * nothing to do in convenient mode, the code to compare in strict mode, or why
 * no device will answer. Shown in the chat's unlock dialog and on Security.
 */
export function KeyRequestLine() {
    const t = useTranslations("accountSecurity");
    const request = useKeyRequest();
    if (request.kind === "none" || request.kind === "asking" || request.kind === "kept") return null;
    if (request.kind === "denied") return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.denied")}</p>;
    if (request.otherSessions === 0) return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.noOtherDevice")}</p>;
    if (request.mode === "convenient") return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.waitingConvenient")}</p>;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.waitingStrict")}</p>
            <p className="font-mono text-2xl tracking-widest" data-testid="handover-code">
                {request.code}
            </p>
        </div>
    );
}
