"use client";

/**
 * Whether this device can reach Polaris, said wherever the reader is.
 *
 * A page that stops loading, a message that never sends, a call that freezes:
 * without this they all look the same, and the reader cannot tell their own
 * connection from Polaris being down. So the two are said apart. Mounted once, in
 * the root layout, so every screen has it: the app, the public pages and a
 * guest's call alike.
 *
 * - No connection: the browser's own state (`navigator.onLine` and its events),
 *   through `useNetworkState`. Instant, because it is an event, not a poll.
 * - Can't reach Polaris: the device is online but Polaris does not answer - a
 *   server that is down or restarting, or a network holding requests for its own
 *   sign-in page. From `lib/reachability`, which asks only after something the
 *   app was already doing failed, and never while everything works.
 *   When the same Polaris can be found on another address, that is offered here.
 * - Updating: the same silence while this device has an update rolling over,
 *   which is expected and says so instead of sounding like a failure.
 * - No internet: Polaris answers, but the server it runs on cannot reach the
 *   internet (`lib/host-internet`). Everything on the local network keeps
 *   working, so it is the quietest of these and gives way to any other.
 *
 * "Back" is said only after a real drop, and goes away by itself. When Polaris
 * comes back on a new build, the new-build card is what speaks - it has the
 * reload to offer - so this says nothing rather than saying it twice.
 */

import { Button, cn } from "@polaris/ui";
import { safeToReload } from "@/lib/reload-safety";
import { Wifi, WifiOff, CloudOff, RefreshCw, Globe } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useNetworkState } from "@enigmax/primitives/react/network";
import { checkForNewBuild } from "@/lib/new-build";
import {
    answerMoveCheck,
    findLocalAddress,
    heldTicket,
    isLocalOrigin,
    moveTo,
    offerHref,
    receiveCarry,
    refreshHandoff,
    rememberInstance,
    type LocalOffer
} from "@/lib/local-address";
import { updateInProgress } from "@/lib/update-in-progress";
import { callsWaiting, subscribeCallsWaiting } from "@/lib/run-action";
import { hostOffline, subscribeHostOffline } from "@/lib/host-internet";
import {
    noteRequestFailure,
    probeNow,
    reachability,
    subscribeReachability,
    type Reachability
} from "@/lib/reachability";

/** How long "back" stays up. Long enough to be read, short enough not to sit
 *  over the page once it is no longer news. */
const RECOVERED_MS = 4000;

const SERVER_SNAPSHOT: Reachability = { reachable: true, recoveries: 0 };

type Back = "none" | "online" | "polaris";

export function ConnectionBanner() {
    const t = useTranslations("components");
    const { online, recovered } = useNetworkState();
    const reach = useSyncExternalStore(subscribeReachability, reachability, () => SERVER_SNAPSHOT);
    // The server's own line, said only when nothing more urgent is: Polaris
    // itself still answers, so this is a quiet note rather than an alarm.
    const noInternet = useSyncExternalStore(subscribeHostOffline, hostOffline, () => false);
    // Saves made while Polaris is away, waiting to be sent again (`runAction`).
    const saving = useSyncExternalStore(subscribeCallsWaiting, callsWaiting, () => 0) > 0;
    const [back, setBack] = useState<Back>("none");
    const [retrying, setRetrying] = useState(false);
    const [local, setLocal] = useState<LocalOffer | null>(null);
    const seenRecoveries = useRef(reach.recoveries);

    useEffect(() => {
        receiveCarry();
        answerMoveCheck(safeToReload);
        void rememberInstance().then(refreshHandoff);
    }, []);

    // Tickets for the other addresses stay fresh while this one answers.
    useEffect(() => {
        if (!reach.reachable) return;
        const timer = setInterval(() => void refreshHandoff(), 5 * 60_000);
        return () => clearInterval(timer);
    }, [reach.reachable]);

    // A proven address with a ticket is used by itself, signed in, on the same page -
    // as soon as nothing on the page would be lost by leaving it.
    useEffect(() => {
        if (reach.reachable || !local?.proven || !heldTicket(local.origin)) return;
        const tryMove = () => {
            if (!safeToReload()) return false;
            void moveTo(local);
            return true;
        };
        if (tryMove()) return;
        const timer = setInterval(() => {
            if (tryMove()) clearInterval(timer);
        }, 2_000);
        return () => clearInterval(timer);
    }, [reach.reachable, local]);

    // Asked only once Polaris stopped answering, and forgotten when it is back.
    useEffect(() => {
        if (reach.reachable) return setLocal(null);
        let cancelled = false;
        void findLocalAddress().then((offer) => {
            if (!cancelled) setLocal(offer);
        });
        return () => {
            cancelled = true;
        };
    }, [reach.reachable]);

    // A request nothing caught is still a signal: an action awaited with no
    // handler of its own, refused because nothing answered.
    useEffect(() => {
        const onRejection = (event: PromiseRejectionEvent) => noteRequestFailure(event.reason);
        window.addEventListener("unhandledrejection", onRejection);
        return () => window.removeEventListener("unhandledrejection", onRejection);
    }, []);

    useEffect(() => {
        if (!online) {
            setBack("none");
            return;
        }
        if (!recovered) return;
        setBack("online");
    }, [online, recovered]);

    useEffect(() => {
        if (reach.recoveries === seenRecoveries.current) return;
        seenRecoveries.current = reach.recoveries;
        let cancelled = false;
        // Came back on a new build: the new-build card says so, with its reload.
        void checkForNewBuild().then((moved) => {
            if (!cancelled && !moved) setBack("polaris");
        });
        return () => {
            cancelled = true;
        };
    }, [reach.recoveries]);

    useEffect(() => {
        if (back === "none") return;
        const timer = setTimeout(() => setBack("none"), RECOVERED_MS);
        return () => clearTimeout(timer);
    }, [back]);

    const state = !online
        ? "offline"
        : !reach.reachable
          ? updateInProgress()
              ? "updating"
              : "unreachable"
          : back === "none"
            ? noInternet
                ? "noInternet"
                : null
            : back === "polaris"
              ? "polarisBack"
              : "back";
    if (state === null) return null;

    const good = state === "back" || state === "polarisBack";
    const Icon =
        state === "offline"
            ? WifiOff
            : state === "unreachable"
              ? CloudOff
              : state === "updating"
                ? RefreshCw
                : state === "noInternet"
                  ? Globe
                  : Wifi;

    async function retry() {
        setRetrying(true);
        await probeNow();
        setRetrying(false);
    }

    return (
        <BannerStrip>
            <p
                className={cn(
                    "relative flex min-w-0 max-w-full flex-wrap items-center justify-center gap-x-2 overflow-hidden border-b pb-1 pe-[calc(1rem+var(--safe-end))] ps-[calc(1rem+var(--safe-start))] pt-[calc(0.25rem+var(--safe-top))] text-sm",
                    good
                        ? "border-success-edge bg-success-soft text-success-ink"
                        : state === "offline"
                          ? "border-danger-edge bg-danger-soft text-danger-ink"
                          : state === "updating"
                            ? "border-border bg-surface text-foreground"
                            : "border-warning-edge bg-warning-soft text-warning-ink"
                )}
            >
                <span className="flex min-w-0 items-center gap-2">
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="min-w-0">{t(`network.${state}`)}</span>
                </span>
                {saving && (state === "unreachable" || state === "updating") ? (
                    <span className="min-w-0">{t("network.savingWhenBack")}</span>
                ) : null}
                {state === "updating" ? <span className="update-line" aria-hidden /> : null}
                {state === "unreachable" ? (
                    <span className="flex shrink-0 items-center gap-2">
                        <Button
                            size="sm"
                            variant="ghost"
                            className="h-11 shrink-0 px-2 sm:h-6"
                            onClick={() => void retry()}
                            disabled={retrying}
                        >
                            {t("network.retry")}
                        </Button>
                        {local ? (
                            <a
                                href={offerHref(local)}
                                onClick={(event) => {
                                    event.preventDefault();
                                    void moveTo(local);
                                }}
                                className="inline-flex h-11 shrink-0 items-center whitespace-nowrap px-2 font-medium underline sm:h-6"
                            >
                                {isLocalOrigin(local.origin)
                                    ? t("network.useLocal")
                                    : t("network.useOther")}
                            </a>
                        ) : null}
                    </span>
                ) : null}
            </p>
        </BannerStrip>
    );
}

/** The CSS variable the app shell subtracts from the viewport while the strip
 *  is up, so the shell stays exactly one screen tall with the strip above it. */
export const BANNER_HEIGHT_VAR = "--connection-banner-height";

/**
 * The strip itself, in the page's flow rather than floating over it.
 *
 * Floating, it sat on top of whatever was at the top of the screen - the search
 * box and the header's own text - for as long as it was up, and the offline one
 * stays up for as long as the line is down. In the flow it pushes the page down
 * instead, and says its height to the shell so the shell shrinks by the same
 * amount and nothing is pushed off the bottom either.
 */
function BannerStrip({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const node = ref.current;
        const root = document.documentElement;
        if (!node) return;
        const say = () => root.style.setProperty(BANNER_HEIGHT_VAR, `${node.offsetHeight}px`);
        say();
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(say);
        observer?.observe(node);
        return () => {
            observer?.disconnect();
            root.style.removeProperty(BANNER_HEIGHT_VAR);
        };
    }, []);
    return (
        <div ref={ref} role="status" aria-live="polite" className="relative z-[100] print:hidden">
            {children}
        </div>
    );
}

/**
 * The same, inside a call, for a connection that is there but thin: a call is
 * the one place a slow line is felt at once, as frozen video and clipped voices.
 * Nothing is said anywhere else - a slow line that only loads pages a little
 * later is not worth a banner.
 */
export function SlowConnectionNotice() {
    const t = useTranslations("components");
    const { online, slow } = useNetworkState();
    if (!online || !slow) return null;
    return (
        <p
            role="status"
            className="flex shrink-0 items-center gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs text-warning-ink"
        >
            <Wifi className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{t("network.slowCall")}</span>
        </p>
    );
}
