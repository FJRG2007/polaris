"use client";

/**
 * The QR code beside the password form. Scanning it from a device that is
 * already signed in - and confirming there with the quick-unlock PIN - signs this
 * browser in without a password ever being typed on it.
 *
 * The code lives for a couple of minutes and is on display in whatever room the
 * screen is in, so it is deliberately short-lived. When one runs out while the
 * tab is in front of somebody the panel opens the next by itself; a tab left in
 * the background parks on "expired" and renews the moment it is looked at again,
 * so a forgotten tab does not write a row every two minutes for nobody.
 *
 * Every request here can fail - a phone on a weak signal, a laptop waking from
 * sleep, a tab open across an update - and none of those may leave the panel
 * stuck on a skeleton or a dead code. A failed open or poll is retried with a
 * growing pause (`qr-schedule.ts`), at once when the connection comes back, and
 * polls run one after another, never on a fixed interval that piles requests up
 * behind a slow link. A tab running a replaced build reloads to the new one, but
 * only while nothing has been typed into the page.
 *
 * Only opened on a screen wide enough to sit beside the form: a phone cannot
 * scan its own display, and opening a code nobody can use would be a row written
 * on every visit for nothing.
 */

import { QRCodeSVG } from "qrcode.react";
import { useRouter } from "next/navigation";
import { SendToDevices } from "./send-to-devices";
import { Button, Skeleton } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { landAfterSignIn } from "./post-login-target";
import { renewDelayMs, retryDelayMs } from "./qr-schedule";
import type { QrOffer } from "@polaris/chat-crypto/qr-approval";
import { isStaleBuildError, reloadForNewBuild } from "@/lib/stale-build";
import { pollQrSignIn, pollQrSignInWithKeys, startQrSignIn } from "./actions";
import type { QrSignInCode } from "@/lib/qr-sign-in-service";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Where the two-column sign-in layout starts, matching the `sm:` breakpoint. */
const WIDE_ENOUGH = "(min-width: 640px)";

type PanelState = "loading" | "waiting" | "renewing" | "expired" | "denied" | "error";

/** How the code reads under the QR: one group of four, then the rest. */
function grouped(userCode: string): string {
    return userCode.length > 4 ? `${userCode.slice(0, 4)}-${userCode.slice(4)}` : userCode;
}

/** True once the viewport is wide enough for the panel to be worth opening. */
function useWideScreen(): boolean {
    const [wide, setWide] = useState(false);
    useEffect(() => {
        const query = window.matchMedia(WIDE_ENOUGH);
        setWide(query.matches);
        const onChange = (event: MediaQueryListEvent) => setWide(event.matches);
        query.addEventListener("change", onChange);
        return () => query.removeEventListener("change", onChange);
    }, []);
    return wide;
}

function visible(): boolean {
    return document.visibilityState === "visible";
}

/** Whether anything has been typed into the page, which a reload would throw away. */
function pageHasTypedText(): boolean {
    const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input:not([type=hidden]), textarea"
    );
    return Array.from(fields).some((field) => field.value.length > 0);
}

/** A tab running a replaced build can never reach its actions again; fetch the
 *  new build when that costs nobody anything they typed. */
function recoverFromOldBuild(cause: unknown): void {
    if (isStaleBuildError(cause as Error) && !pageHasTypedText()) reloadForNewBuild();
}

/**
 * The waiting side's poll. Behind the internal flag (`carryKeys`), an approval
 * also brings the chat account key the approving device sealed for this
 * browser's offer, which is opened, verified and kept before the page moves on;
 * any failure there only means this browser gets the key from another lock.
 */
async function poll(deviceCode: string, offer: QrOffer | null): Promise<string> {
    if (!offer) return pollQrSignIn(deviceCode);
    const { status, keys } = await pollQrSignInWithKeys(deviceCode);
    if (status === "approved" && keys) {
        const client = await import("@/lib/chat/e2ee/account-key-client");
        await client.acceptKeyDelivery(offer, keys);
    }
    return status;
}

export function QrSignInPanel({
    carryKeys = false,
    stacked = false,
    title,
    hint,
    signedIn = false
}: {
    carryKeys?: boolean;
    /** Shown on its own, at any width, instead of beside the sign-in form: the
     *  code can be typed on another device, so a narrow screen still has a use
     *  for it. Mounted only once the person asked for it. */
    stacked?: boolean;
    title?: string;
    hint?: string;
    /** The screen already has a session for the account the code is for. */
    signedIn?: boolean;
}) {
    const router = useRouter();
    const t = useTranslations("auth");
    const wideScreen = useWideScreen();
    const wide = stacked || wideScreen;
    const [code, setCode] = useState<QrSignInCode | null>(null);
    const [state, setState] = useState<PanelState>("loading");
    const [error, setError] = useState<string | null>(null);
    const [reconnecting, setReconnecting] = useState(false);
    const [email, setEmail] = useState("");
    // Opening a code writes a row, so a re-render must never open a second one.
    const opening = useRef(false);
    const offer = useRef<QrOffer | null>(null);
    const failures = useRef(0);
    const retry = useRef<number | undefined>(undefined);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            window.clearTimeout(retry.current);
        };
    }, []);

    /** Try again after a failure: soon, later each time, and only for a tab in view. */
    function retryOpen() {
        window.clearTimeout(retry.current);
        if (!mounted.current) return;
        if (!visible()) {
            setState((current) => (current === "error" ? current : "expired"));
            return;
        }
        retry.current = window.setTimeout(() => void open(), retryDelayMs(failures.current));
    }

    async function open() {
        if (opening.current || !mounted.current) return;
        opening.current = true;
        window.clearTimeout(retry.current);
        // The code on screen stays, dimmed, until the next one is here: the panel
        // never goes blank between two codes.
        setState((current) => (current === "loading" ? current : "renewing"));
        setError(null);
        try {
            const keys = carryKeys ? await import("@/lib/chat/e2ee/account-key-client") : null;
            const made = keys ? await keys.createKeyOffer().catch(() => null) : null;
            offer.current = made?.offer ?? null;
            const result = made ? await startQrSignIn(made.text) : await startQrSignIn();
            if (!mounted.current) return;
            if (!result.code) {
                failures.current += 1;
                setCode(null);
                setError(result.error ?? t("qr.openFailed"));
                setState("error");
                retryOpen();
                return;
            }
            // The offer's commitment rides in the link's fragment, which the
            // scanning browser reads and no server ever receives.
            const url =
                keys && made
                    ? await keys.offerLink(result.code.url, result.code.userCode, made.offer)
                    : result.code.url;
            failures.current = 0;
            setReconnecting(false);
            setCode({ ...result.code, url });
            setState("waiting");
        } catch (cause) {
            recoverFromOldBuild(cause);
            if (!mounted.current) return;
            failures.current += 1;
            setReconnecting(true);
            setState((current) => (current === "loading" ? current : "renewing"));
            retryOpen();
        } finally {
            opening.current = false;
        }
    }

    useEffect(() => {
        if (wide) void open();
        // Opening depends on nothing but the screen being wide enough; a code
        // already on screen is left alone.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wide]);

    // A tab brought back into view, or a connection that came back, renews a code
    // that ran out meanwhile and cuts short any pause before the next attempt.
    useEffect(() => {
        if (!wide) return;
        const resume = () => {
            if (!visible() || opening.current) return;
            const stalled = state === "expired" || state === "error" || state === "renewing";
            if (stalled || (state === "loading" && failures.current > 0)) void open();
        };
        document.addEventListener("visibilitychange", resume);
        window.addEventListener("online", resume);
        return () => {
            document.removeEventListener("visibilitychange", resume);
            window.removeEventListener("online", resume);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wide, state]);

    // Ask whether the code has been answered until it is, or until it runs out.
    // The poll is what signs this browser in: the server sets the session cookies
    // on the reply that reports back approved, so all that is left is to navigate.
    // One poll at a time: the next is scheduled once the last one has answered.
    useEffect(() => {
        if (state !== "waiting" || !code) return;
        let live = true;
        let timer: number | undefined;
        let pollFailures = 0;
        const expire = () => {
            if (!live) return;
            live = false;
            window.clearTimeout(timer);
            if (visible()) void open();
            else setState("expired");
        };
        const tick = async () => {
            let status: string | null = null;
            try {
                status = await poll(code.deviceCode, offer.current);
            } catch (cause) {
                recoverFromOldBuild(cause);
            }
            if (!live) return;
            if (status === null) {
                pollFailures += 1;
                setReconnecting(true);
                timer = window.setTimeout(
                    tick,
                    Math.max(code.pollMs + 500, retryDelayMs(pollFailures))
                );
                return;
            }
            pollFailures = 0;
            setReconnecting(false);
            if (status === "approved") {
                live = false;
                landAfterSignIn(router);
                return;
            }
            if (status === "denied") {
                live = false;
                setState("denied");
                return;
            }
            if (status === "expired") return expire();
            timer = window.setTimeout(tick, code.pollMs + 500);
        };
        const reconnect = () => {
            if (!live || pollFailures === 0) return;
            window.clearTimeout(timer);
            timer = window.setTimeout(tick, code.pollMs + 500);
        };
        timer = window.setTimeout(tick, code.pollMs + 500);
        // The server says when a code is spent; this is the fallback for polls
        // that cannot get through, so the code on screen is never one long gone.
        const renew = window.setTimeout(expire, renewDelayMs(code.lifetimeMs));
        window.addEventListener("online", reconnect);
        return () => {
            live = false;
            window.clearTimeout(timer);
            window.clearTimeout(renew);
            window.removeEventListener("online", reconnect);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [code, state, router]);

    // Hidden by CSS rather than left unrendered, so the two-column layout is the
    // same on the first frame as it is once the media query has been read.
    return (
        <div
            className={
                stacked
                    ? "flex flex-col items-center justify-center gap-3 text-center"
                    : "hidden flex-col items-center justify-center gap-3 border-s border-border ps-6 text-center sm:flex"
            }
        >
            <h2 className="text-sm font-medium">{title ?? t("qr.title")}</h2>
            <div className="relative rounded-lg bg-white p-3">
                {code ? (
                    <QRCodeSVG
                        value={code.url}
                        size={148}
                        bgColor="#ffffff"
                        fgColor="#000000"
                        className={
                            state === "renewing"
                                ? "opacity-30 transition-opacity"
                                : "transition-opacity"
                        }
                    />
                ) : (
                    <Skeleton className="size-[148px]" />
                )}
                {state === "expired" || state === "denied" ? (
                    <div className="absolute inset-0 grid place-items-center rounded-lg bg-background/90 p-2">
                        <div className="flex flex-col items-center gap-2">
                            <p className="text-xs text-muted-foreground">
                                {state === "denied" ? t("qr.denied") : t("qr.expired")}
                            </p>
                            <Button size="sm" variant="outline" onClick={() => void open()}>
                                {t("qr.newCode")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </div>
            {state === "error" ? (
                <div className="flex flex-col items-center gap-2">
                    <p role="alert" className="max-w-[15rem] text-xs text-danger">{error}</p>
                    <Button size="sm" variant="outline" onClick={() => void open()}>
                        {t("qr.newCode")}
                    </Button>
                </div>
            ) : (
                <>
                    <p className="max-w-[15rem] text-xs text-muted-foreground">
                        {hint ?? t("qr.hint")}
                    </p>
                    {code ? (
                        <p className="font-mono text-sm tracking-widest">
                            {grouped(code.userCode)}
                        </p>
                    ) : null}
                    {code && state === "waiting" ? (
                        <SendToDevices
                            key={code.deviceCode}
                            deviceCode={code.deviceCode}
                            signedIn={signedIn}
                            email={email}
                            onEmailChange={setEmail}
                        />
                    ) : null}
                    {reconnecting ? (
                        <p role="status" className="text-xs text-muted-foreground">
                            {t("qr.retrying")}
                        </p>
                    ) : null}
                </>
            )}
        </div>
    );
}
