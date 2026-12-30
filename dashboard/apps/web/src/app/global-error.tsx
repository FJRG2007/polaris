"use client";

/**
 * Last-resort boundary, for a failure in the root layout itself. It replaces the
 * root layout when it renders, so it brings its own document and stylesheets.
 * Only reached when the per-segment boundaries cannot be mounted; everything else
 * is caught closer to where it happened.
 */

import "./globals.css";
import "@polaris/ui/styles.css";
import esES from "../../messages/es-ES/common.json";
import enUS from "../../messages/en-US/common.json";
import { useEffect, useMemo, useState } from "react";
import { FONT_CLASSES } from "./fonts";
import { readLocaleCookie } from "@/lib/i18n/cookie";
import { Button, Card, CardBody } from "@polaris/ui";
import { reloadNow } from "@/lib/reload-safety";
import { useStaleRecovery } from "@/lib/use-stale-recovery";
import { resetNetworkStreak, useNetworkRetry } from "@/lib/network-retry";
import { useRestartRecovery } from "@/lib/use-restart-recovery";
import { RestartNotice } from "@/components/restart-notice";
import { reportClientError } from "@/lib/client-error";
import {
    createTranslator,
    DEFAULT_LOCALE,
    mergeCatalog,
    negotiateLocale,
    type Locale,
    type PartialCatalogShape
} from "@polaris/core";

/**
 * This boundary replaces the root layout, and with it the provider every other
 * screen reads its words from. So it carries its own: the `common` catalog of
 * each language, which is small, and the language this browser was last shown
 * Polaris in. Chosen after mount - the server drew this in English, and
 * drawing something else before hydration would not match it.
 */
const COMMON: Readonly<Partial<Record<Locale, PartialCatalogShape<typeof enUS>>>> = {
    "en-US": enUS,
    "es-ES": esES
};

function useReaderLocale(): Locale {
    const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
    useEffect(() => {
        const chosen =
            readLocaleCookie(document.cookie) ??
            negotiateLocale(navigator.languages) ??
            DEFAULT_LOCALE;
        setLocale(chosen);
        document.documentElement.lang = chosen;
    }, []);
    return locale;
}

/**
 * What was thrown, as an Error. Anything can be thrown - a string, or nothing
 * at all - and this screen reads `.message` off it; a screen that throws while
 * reporting a failure is how the framework's own bare "Application error" page
 * ends up shown in its place.
 */
function asError(thrown: unknown): Error & { digest?: string } {
    if (thrown instanceof Error) return thrown;
    if (thrown && typeof thrown === "object" && typeof (thrown as { message?: unknown }).message === "string")
        return thrown as Error;
    return new Error(thrown === undefined || thrown === null ? "Unknown error" : String(thrown));
}

export default function GlobalError({
    error: thrown,
    reset
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const error = useMemo(() => asError(thrown), [thrown]);
    // A new build that cannot be reloaded into yet without losing something.
    const recovery = useStaleRecovery(error);
    const staleBuild = recovery === "held";
    const ordinary = recovery === "none" || recovery === "transient";
    // A request that never reached the server is retried by itself first; the
    // card below speaks only once that ran out, and then about the connection.
    const retried = useNetworkRetry(error, reset);
    const network = ordinary ? retried : "other";
    // Polaris restarting under the page (an update): wait for it and reload.
    const restart = useRestartRecovery(error);
    const offline = network === "offline";
    const locale = useReaderLocale();
    // A language with only some of `common` reads English for the rest.
    const t = createTranslator(locale, mergeCatalog(enUS, COMMON[locale]) as typeof enUS, {
        namespace: "common"
    });

    // Logged here and told to the server, so the next one of these has a
    // stack somebody can read without the reader's devtools.
    useEffect(() => {
        console.error(error);
    }, [error]);

    // An old tab moving to the new build is not a fault worth reporting.
    useEffect(() => {
        if (ordinary && restart.state === "none") reportClientError(error, "global");
    }, [error, ordinary, restart.state]);

    // Still checking, reloading, or retrying a blip: nothing to say yet.
    const quiet = recovery === "checking" || recovery === "reloading" || network === "retrying";

    return (
        <html data-polaris-crash lang="en" dir="ltr" className={FONT_CLASSES} suppressHydrationWarning>
            <body>
                <div className="flex min-h-dvh items-center justify-center safe-p-6">
                    {restart.state !== "none" ? (
                        <RestartNotice
                            className="w-full max-w-md"
                            title={restart.updating ? t("pages.restart.updatingTitle") : t("pages.restart.reconnectingTitle")}
                            body={t("pages.restart.body")}
                        />
                    ) : quiet ? null : (
                        <Card className="w-full max-w-md">
                            <CardBody className="flex flex-col gap-4">
                                <div className="flex flex-col gap-1">
                                    <h1 className="text-sm font-medium">
                                        {staleBuild
                                            ? t("pages.globalError.updatedTitle")
                                            : offline
                                              ? t("pages.globalError.offlineTitle")
                                              : t("pages.globalError.brokeTitle")}
                                    </h1>
                                    <p className="text-sm text-muted-foreground">
                                        {staleBuild
                                            ? t("pages.globalError.updatedBody")
                                            : offline
                                              ? t("pages.globalError.offlineBody")
                                              : t("pages.globalError.brokeBody")}
                                    </p>
                                </div>
                                {error.message && !staleBuild && !offline ? (
                                    <p className="max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs text-muted-foreground">
                                        {error.message}
                                    </p>
                                ) : null}
                                {error.digest && !staleBuild && !offline ? (
                                    <p className="font-mono text-xs text-muted-foreground">
                                        {t("pages.globalError.reference", { digest: error.digest })}
                                    </p>
                                ) : null}
                                <div className="flex flex-wrap justify-end gap-2">
                                    {/* Retrying an old build only reproduces the failure. */}
                                    {!staleBuild && (
                                        <Button
                                            variant="ghost"
                                            onClick={() => {
                                                resetNetworkStreak();
                                                reset();
                                            }}
                                        >
                                            {t("pages.globalError.tryAgain")}
                                        </Button>
                                    )}
                                    <Button onClick={reloadNow}>{t("pages.globalError.reload")}</Button>
                                </div>
                            </CardBody>
                        </Card>
                    )}
                </div>
            </body>
        </html>
    );
}
