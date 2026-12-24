"use client";

/**
 * "Update Polaris Desktop", for a Windows copy that is several releases behind
 * and so could not update itself (`lib/desktop-stale.ts`). One button fetches the
 * newest installer; running it over the installed app keeps every setting and
 * server, so nobody is sent to a terminal or a release page to pick a file.
 *
 * Drawn only in that one case, after the first paint, from the page's own
 * User-Agent; the newest version and installer come from this Polaris
 * (`/api/polaris/desktop`), cached for the tab. Never in a browser, never on a
 * current app, never when the lookup fails. "Not now" hides it for a day.
 */

import { Button } from "@polaris/ui";
import { useEffect, useState } from "react";
import { staleDesktop, type StaleDesktop } from "@/lib/desktop-stale";
import { useTranslations } from "@/components/i18n/i18n-provider";

const SNOOZED_KEY = "polaris:desktop-stale-snoozed";
const SNOOZE_MS = 24 * 60 * 60_000;

interface Release {
    readonly version: string | null;
    readonly page: string | null;
    readonly windows: string | null;
}

/** The answer held for this tab, so every page of it asks once. */
let asked: Promise<Release | null> | null = null;
function newestRelease(): Promise<Release | null> {
    asked ??= fetch("/api/polaris/desktop", { credentials: "omit" })
        .then((response) => (response.ok ? (response.json() as Promise<Release>) : null))
        .catch(() => null);
    return asked;
}

function snoozed(): boolean {
    try {
        return Date.now() - Number(localStorage.getItem(SNOOZED_KEY) ?? 0) < SNOOZE_MS;
    } catch {
        return false;
    }
}

export function DesktopStaleBanner() {
    const t = useTranslations("appSettings");
    const [stale, setStale] = useState<(StaleDesktop & { readonly url: string }) | null>(null);

    useEffect(() => {
        // Cheap and local first: nothing is asked of the server by a browser or a current app.
        if (!/Polaris\/\d/.test(navigator.userAgent) || !/Electron\//.test(navigator.userAgent) || snoozed()) return;
        let cancelled = false;
        void newestRelease().then((release) => {
            const found = staleDesktop(navigator.userAgent, release?.version);
            const url = release?.windows ?? release?.page;
            if (!cancelled && found && url) setStale({ ...found, url });
        });
        return () => {
            cancelled = true;
        };
    }, []);

    if (!stale) return null;
    const dismiss = () => {
        try {
            localStorage.setItem(SNOOZED_KEY, String(Date.now()));
        } catch {
            // Hidden for this page only.
        }
        setStale(null);
    };
    return (
        <div
            role="status"
            className="fixed bottom-4 start-4 z-50 flex max-w-sm flex-col gap-3 rounded-lg border border-border bg-background p-4 shadow-lg"
        >
            <p className="min-w-0 text-sm">{t("updates.stale", { current: stale.current, latest: stale.latest })}</p>
            <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm">
                    <a href={stale.url} target="_blank" rel="noreferrer">
                        {t("updates.staleAction")}
                    </a>
                </Button>
                <Button size="sm" variant="ghost" onClick={dismiss}>
                    {t("updates.staleDismiss")}
                </Button>
            </div>
        </div>
    );
}
