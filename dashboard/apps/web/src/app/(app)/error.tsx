"use client";

/**
 * Error boundary for the authenticated dashboard. It sits inside the app layout,
 * so a page that throws loses its own panel and keeps the shell, the nav, and
 * every other app reachable. Without it the error reaches Next's global handler,
 * which replaces the entire document with "a client-side exception has occurred"
 * and leaves nothing to click but the back button.
 *
 * Two things this screen has to get right, because the failure it stands in for is
 * already invisible. `reset()` alone re-renders the same subtree against the RSC
 * payload that threw, so a failure on the server side is answered instantly with
 * the identical failure and the button reads as broken - the retry has to ask the
 * server again. And whatever was thrown is shown rather than only logged: nobody
 * reports a crash they were never told the shape of, and the digest alone is a
 * reference to a line in a log the person looking at the screen may not have.
 *
 * One failure never reaches any of that. A tab left open across a deploy holds
 * ids from a build that is gone, and the server answers the next click with
 * `Server Action "..." was not found on the server` - which is not a fault in the
 * page, cannot be retried away, and is cured by fetching the new build. So it is
 * recognized, confirmed against the build the server answers with, and reloaded
 * from by itself as soon as nothing typed or open would be lost
 * (`useStaleRecovery`). A chunk that failed while the same build is still served
 * is a blip, and is shown as the ordinary failure.
 *
 * Nor does a request that never reached the server - the desktop app opening a
 * second before the network settled. That is retried by itself, with the page's
 * skeleton up meanwhile (`useNetworkRetry`), and only once the retries ran out
 * does a card say so, in words about the connection rather than the exception.
 */

import { useRouter } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody } from "@polaris/ui";
import { RotateCcw, TriangleAlert, WifiOff } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { checkForNewBuild } from "@/lib/new-build";
import { reloadNow } from "@/lib/reload-safety";
import { useStaleRecovery } from "@/lib/use-stale-recovery";
import { reportClientError } from "@/lib/client-error";
import { RouteSkeleton } from "@/components/route-skeleton";
import { resetNetworkStreak, useNetworkRetry } from "@/lib/network-retry";
import { useRestartRecovery } from "@/lib/use-restart-recovery";
import { RestartNotice } from "@/components/restart-notice";

export default function AppError({
    error,
    reset
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const router = useRouter();
    const t = useTranslations("common");
    const [retrying, startRetry] = useTransition();
    const [attempts, setAttempts] = useState(1);
    const recovery = useStaleRecovery(error);
    // A new build is live and the reload is waiting for a moment that loses nothing.
    const staleBuild = recovery === "held";
    // Settled as an ordinary failure: not stale-looking, or a blip on the same build.
    const ordinary = recovery === "none" || recovery === "transient";
    const network = useNetworkRetry(error, retry);
    // Polaris restarting under the page (an update): wait for it and reload.
    const restart = useRestartRecovery(error);

    useEffect(() => {
        console.error(error);
        setAttempts(countFailure(error));
        // Not every stale build says so in words the patterns recognize. Ask
        // outright, so the banner can name the cause even when this screen cannot.
        void checkForNewBuild();
    }, [error]);

    useEffect(() => {
        if (ordinary && restart.state === "none") reportClientError(error, "app");
    }, [error, ordinary, restart.state]);

    /** Ask the server for this route again, then re-render the subtree against the
     *  answer. Only `reset()` and the same payload comes back. */
    function retry() {
        startRetry(() => {
            router.refresh();
            reset();
        });
    }

    /** The reader's own Try again on the connection card starts the retries afresh. */
    function retryNow() {
        resetNetworkStreak();
        retry();
    }

    // Still finding out, or already reloading: the page keeps its shape. So does
    // a blip, which the retries answer rather than a card.
    if (recovery === "checking" || recovery === "reloading") return <RouteSkeleton />;
    if (restart.state !== "none") {
        return (
            <div className="mx-auto flex max-w-lg flex-col gap-4 py-10">
                <RestartNotice
                    title={restart.updating ? t("pages.restart.updatingTitle") : t("pages.restart.reconnectingTitle")}
                    body={t("pages.restart.body")}
                />
            </div>
        );
    }
    if (network === "retrying" && ordinary) return <RouteSkeleton />;

    if (network === "offline" && ordinary) {
        return (
            <div className="mx-auto flex max-w-lg flex-col gap-4 py-10">
                <Card>
                    <CardBody className="flex flex-col gap-4">
                        <div className="flex items-start gap-3">
                            <WifiOff className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                            <div className="flex min-w-0 flex-col gap-1">
                                <h1 className="text-sm font-medium">
                                    {t("pages.error.offlineTitle")}
                                </h1>
                                <p className="text-sm text-muted-foreground">
                                    {t("pages.error.offlineBody")}
                                </p>
                            </div>
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button variant="ghost" onClick={() => window.location.reload()}>
                                {t("pages.error.reload")}
                            </Button>
                            <Button onClick={retryNow} disabled={retrying}>
                                <RotateCcw className="size-4" />
                                {retrying ? t("pages.error.trying") : t("pages.error.tryAgain")}
                            </Button>
                        </div>
                    </CardBody>
                </Card>
            </div>
        );
    }

    return (
        <div className="mx-auto flex max-w-lg flex-col gap-4 py-10">
            <Card>
                <CardBody className="flex flex-col gap-4">
                    <div className="flex items-start gap-3">
                        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-danger" />
                        <div className="flex flex-col gap-1">
                            <h1 className="text-sm font-medium">
                                {staleBuild
                                    ? t("pages.error.updatedTitle")
                                    : t("pages.error.brokeTitle")}
                            </h1>
                            <p className="text-sm text-muted-foreground">
                                {staleBuild
                                    ? t("pages.error.updatedBody")
                                    : attempts > 1
                                      ? t("pages.error.againBody")
                                      : t("pages.error.brokeBody")}
                            </p>
                        </div>
                    </div>
                    {/* Not for the stale build: its message is an id nobody can do
                        anything with, under a heading that already says what
                        happened. */}
                    {error.message && !staleBuild ? (
                        <p className="max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs text-muted-foreground">
                            {error.message}
                        </p>
                    ) : null}
                    {error.digest && !staleBuild ? (
                        <p className="font-mono text-xs text-muted-foreground">
                            {t("pages.error.reference", { digest: error.digest })}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        {staleBuild ? (
                            <Button onClick={reloadNow}>
                                <RotateCcw className="size-4" /> {t("pages.error.reload")}
                            </Button>
                        ) : (
                            <>
                                <Button variant="ghost" onClick={() => window.location.reload()}>
                                    {t("pages.error.reload")}
                                </Button>
                                <Button onClick={retry} disabled={retrying}>
                                    <RotateCcw className="size-4" />
                                    {retrying ? t("pages.error.trying") : t("pages.error.tryAgain")}
                                </Button>
                            </>
                        )}
                    </div>
                </CardBody>
            </Card>
        </div>
    );
}

/**
 * How many times in a row this same failure has reached the boundary. A retry that
 * fails mounts a fresh boundary, so the count cannot live in state or a ref; it is
 * module scope, which is per tab and dies with the page. Counting is keyed to the
 * error object so a double-invoked effect in development does not count it twice.
 */
let counted: unknown = null;
let streak = { signature: "", count: 0 };

function countFailure(error: Error & { digest?: string }): number {
    if (counted === error) return streak.count;
    counted = error;
    const signature = error.digest ?? error.message;
    streak =
        signature === streak.signature
            ? { signature, count: streak.count + 1 }
            : { signature, count: 1 };
    return streak.count;
}
