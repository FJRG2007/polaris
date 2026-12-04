"use client";

/**
 * New devices of an account reaching its end-to-end keys (docs/chat-e2ee-mls.md,
 * "New devices of an account"), on every page of a signed-in session.
 *
 * - A browser without the account key asks the account's other devices for it
 *   and keeps it once one answers: in convenient mode with nothing to do, in
 *   strict mode once a person approves it elsewhere after comparing the code
 *   this browser shows (`useKeyRequest`, read by the chat's unlock dialog).
 * - A browser holding the key answers: on its own in convenient mode, then
 *   says "New device added" with Remove; in strict mode it asks first.
 *
 * Looked at on load, when the tab comes back, on the chat stream's
 * `device-key` frame (`DEVICE_KEY_EVENT`) and every `POLL_MS` while visible.
 */

import { useTranslations } from "@/components/i18n/i18n-provider";
import * as handover from "@/lib/chat/e2ee/device-handover-client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, settingType } from "@polaris/ui";

/** Raised by the chat stream when a request of this account moved. */
export const DEVICE_KEY_EVENT = "polaris:device-key";
const POLL_MS = 20_000;

type RequestState =
    | { readonly kind: "none" }
    | { readonly kind: "waiting"; readonly mode: handover.DeviceTrustMode; readonly code: string; readonly otherSessions: number }
    | { readonly kind: "denied" };

let requestState: RequestState = { kind: "none" };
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
    const [added, setAdded] = useState<handover.PendingRequest[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const open = useRef<handover.OpenRequest | null>(null);
    const running = useRef(false);
    // Poked while a look was running: one more look once it ends, so no frame is lost.
    const again = useRef(false);
    const seen = useRef(new Set<string>());

    const look = useCallback(async () => {
        if (document.visibilityState === "hidden") return;
        if (running.current) {
            again.current = true;
            return;
        }
        running.current = true;
        try {
            // A browser without the key: ask once per page, then collect.
            if (!open.current) {
                const asked = await handover.requestKey();
                if (asked) {
                    open.current = asked;
                    setRequestState({ kind: "waiting", mode: asked.mode, code: asked.code, otherSessions: asked.otherSessions });
                }
            }
            if (open.current) {
                const result = await handover.collectKey(open.current);
                if (result === "kept" || result === "gone") {
                    open.current = null;
                    setRequestState({ kind: "none" });
                } else if (result === "denied") setRequestState({ kind: "denied" });
                return;
            }
            // A browser holding the key: answer the others.
            const pending = await handover.pendingRequests();
            if (!pending) return;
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
                if (result === "approved") {
                    seen.current.add(request.requestId);
                    setAdded((current) => [...current, request]);
                } else if (result === "answered") seen.current.add(request.requestId);
            }
        } finally {
            running.current = false;
            if (again.current) {
                again.current = false;
                void look();
            }
        }
    }, [userId]);

    useEffect(() => {
        void look();
        const poke = () => void look();
        const timer = window.setInterval(poke, POLL_MS);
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

    const removeAdded = async (request: handover.PendingRequest) => {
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
                        <Button size="sm" variant="ghost" onClick={() => setAdded((current) => current.slice(1))}>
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
