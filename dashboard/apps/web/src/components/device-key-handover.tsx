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
 *   strict mode it asks first. A device the account was not told of by an
 *   alert on the bell - normally its sign-in alert, rewritten to say it reads
 *   the encrypted chats - is announced by every browser of the account holding
 *   the key with "New device added" and Remove, for a day (`added` of
 *   `handover-pending`). "It's mine" is kept on the server, for the account and
 *   that session, so no browser shows it again and no later request of the
 *   same device brings it back (BUG-0313).
 *
 * Looked at on load, when the tab comes back, on the chat stream's
 * `device-key` frame (`DEVICE_KEY_EVENT`), every `POLL_MS` while visible and
 * every `HIDDEN_POLL_MS` while not: a tab left in the background is often the
 * only device of the account that is open, and in convenient mode it answers
 * with nobody looking (BUG-0307).
 */

import { useTranslations } from "@/components/i18n/i18n-provider";
import * as handover from "@/lib/chat/e2ee/device-handover-client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, settingType } from "@polaris/ui";

/** Raised by the chat stream when a request of this account moved. */
export const DEVICE_KEY_EVENT = "polaris:device-key";
const POLL_MS = 20_000;
/** How often a tab out of sight looks: slower, since every hidden tab of every account pays for it. */
const HIDDEN_POLL_MS = 60_000;
/** Where "It's mine" used to be kept, on this browser only; the server keeps it now (BUG-0313). */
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

/** This browser's own request for the account key, for the chat's unlock dialog. */
export function useKeyRequest(): RequestState {
    return useSyncExternalStore(
        (listener) => {
            requestListeners.add(listener);
            return () => void requestListeners.delete(listener);
        },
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
    const [added, setAdded] = useState<{ readonly requestId: string; readonly origin: string }[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const open = useRef<handover.OpenRequest | null>(null);
    const running = useRef(false);
    // Poked while a look was running: one more look once it ends, so no frame is lost.
    const again = useRef(false);
    const seen = useRef(new Set<string>());
    // "It's mine" pressed and on its way: hidden meanwhile, back if the server refused it.
    const keeping = useRef(new Set<string>());

    const once = useCallback(async () => {
        // A browser without the key: ask once per page, then collect.
        if (!open.current) {
            const first = !askedOnce;
            askedOnce = true;
            if (first) setRequestState({ kind: "asking" });
            const asked = await handover.requestKey().catch(() => null);
            if (asked) {
                open.current = asked;
                setRequestState({ kind: "waiting", mode: asked.mode, code: asked.code, otherSessions: asked.otherSessions });
            } else if (first) setRequestState({ kind: "none" });
        }
        if (open.current) {
            const result = await handover.collectKey(open.current);
            if (result === "kept" || result === "gone") {
                open.current = null;
                setRequestState({ kind: result === "kept" ? "kept" : "none" });
            } else if (result === "denied") setRequestState({ kind: "denied" });
            return;
        }
        // A browser holding the key: announce the devices added lately, and answer the others.
        const pending = await handover.pendingRequests();
        if (!pending) return;
        // The server's list is the truth: a device removed, or kept, from anywhere leaves it.
        const fresh = pending.added.filter((entry) => !keeping.current.has(entry.requestId));
        setAdded((current) => (current.map((entry) => entry.requestId).join() === fresh.map((entry) => entry.requestId).join() ? current : fresh));
        // A request answered or refused on another device stops asking here.
        const stillOpen = new Set(pending.requests.map((request) => request.requestId));
        setAsks((current) => (current.every((request) => stillOpen.has(request.requestId)) ? current : current.filter((request) => stillOpen.has(request.requestId))));
        const device = await approverDeviceId(userId);
        if (!device) return;
        for (const request of pending.requests) {
            if (seen.current.has(request.requestId)) continue;
            if (pending.mode === "strict") {
                seen.current.add(request.requestId);
                setAsks((current) => [...current, request]);
                continue;
            }
            const result = await handover.approve(request, device);
            if (result === "approved" || result === "answered") seen.current.add(request.requestId);
            // Whether this device is announced here is the server's to say (`added`): one more look reads it.
            if (result === "approved") again.current = true;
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
                await once();
            } while (again.current);
        } finally {
            running.current = false;
        }
    }, [once]);

    useEffect(() => forgetRetiredAcknowledged(userId), [userId]);

    useEffect(() => {
        void look();
        const poke = () => void look();
        const tick = () => {
            if (document.visibilityState === "hidden" && Date.now() - lookedAt.current < HIDDEN_POLL_MS) return;
            void look();
        };
        const timer = window.setInterval(tick, POLL_MS);
        window.addEventListener(DEVICE_KEY_EVENT, poke);
        document.addEventListener("visibilitychange", poke);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener(DEVICE_KEY_EVENT, poke);
            document.removeEventListener("visibilitychange", poke);
        };
    }, [look]);

    const answer = async (approved: boolean) => {
        if (!asking) return;
        setBusy(true);
        setError(null);
        const device = await approverDeviceId(userId);
        const ok = approved ? device !== null && (await handover.approve(asking, device, asking.code)) === "approved" : await handover.deny(asking.requestId);
        setBusy(false);
        if (!ok) return setError(t("deviceTrust.failed"));
        setAsks((current) => current.slice(1));
        void look();
    };

    const keepAdded = async (entry: { readonly requestId: string; readonly origin: string }) => {
        setError(null);
        keeping.current.add(entry.requestId);
        setAdded((current) => current.filter((item) => item.requestId !== entry.requestId));
        const ok = await handover.keep(entry.requestId);
        keeping.current.delete(entry.requestId);
        if (ok) return;
        setAdded((current) => (current.some((item) => item.requestId === entry.requestId) ? current : [entry, ...current]));
        setError(t("deviceTrust.failed"));
    };

    const removeAdded = async (request: { readonly requestId: string }) => {
        setBusy(true);
        const ok = await handover.remove(request.requestId);
        setBusy(false);
        if (ok) setAdded((current) => current.filter((entry) => entry.requestId !== request.requestId));
        else setError(t("deviceTrust.failed"));
    };

    const shown = added[0];
    return (
        <>
            {shown ? (
                <div
                    role="status"
                    aria-label={t("deviceTrust.addedTitle")}
                    className="fixed bottom-4 end-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 rounded-lg border border-border bg-background p-4 shadow-lg"
                >
                    <p className={`${settingType.title} min-w-0 break-words`}>{t("deviceTrust.addedTitle")}</p>
                    <p className={`${settingType.body} min-w-0 break-words text-muted-foreground`}>{t("deviceTrust.addedBody", { origin: shown.origin })}</p>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => void keepAdded(shown)}>
                            {t("deviceTrust.addedKeep")}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void removeAdded(shown)}>
                            {t("deviceTrust.addedRemove")}
                        </Button>
                    </div>
                </div>
            ) : null}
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
