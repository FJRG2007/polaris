"use client";

/** The page's console and requests, read again while the panel is open. */

import * as ui from "@polaris/ui";
import { readPoll } from "@/lib/poll-fetch";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { BrowserLog } from "@/lib/agents/session-browser-protocol";

const EVERY_MS = 2_000;

export function BrowserLogPanel({ endpoint }: { endpoint: string }) {
    const t = useTranslations("polar");
    const [view, setView] = useState<"console" | "network">("console");
    const [log, setLog] = useState<BrowserLog | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const gone = new AbortController();
        let next: number | undefined;
        const read = async () => {
            if (!document.hidden) {
                try {
                    const answer = await readPoll<BrowserLog>(endpoint, { log: "1" }, gone.signal);
                    setLog(answer);
                    setFailed(false);
                } catch {
                    if (gone.signal.aborted) return;
                    setFailed(true);
                }
            }
            if (!gone.signal.aborted) next = window.setTimeout(read, EVERY_MS);
        };
        void read();
        return () => {
            gone.abort();
            window.clearTimeout(next);
        };
    }, [endpoint]);

    const lines =
        view === "console"
            ? (log?.console.map((entry) => ({
                  bad: entry.level === "error",
                  head: entry.level,
                  text: entry.text
              })) ?? [])
            : (log?.network.map((entry) => ({
                  bad: Boolean(entry.failed) || entry.status >= 400,
                  head: `${entry.method} ${entry.failed || entry.status || "..."}`,
                  text: entry.url
              })) ?? []);

    return (
        <section className="flex h-48 min-w-0 shrink-0 flex-col gap-1 rounded-md border bg-card p-2">
            <div role="tablist" aria-label={t("code.browser.devtools")} className="flex flex-wrap gap-1">
                {(["console", "network"] as const).map((one) => (
                    <ui.Button
                        key={one}
                        type="button"
                        role="tab"
                        size="sm"
                        className="shrink-0"
                        variant={view === one ? "outline" : "ghost"}
                        aria-selected={view === one}
                        onClick={() => setView(one)}
                    >
                        {t(`code.browser.${one}`)}
                    </ui.Button>
                ))}
            </div>
            {failed ? (
                <p role="alert" className="text-xs text-muted-foreground">
                    {t("code.browser.logFailed")}
                </p>
            ) : null}
            {!log && !failed ? <ui.Skeleton className="h-full w-full" /> : null}
            {log ? (
                <ul className="min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-xs">
                    {lines.length === 0 ? (
                        <li className="text-muted-foreground">{t("code.browser.logEmpty")}</li>
                    ) : null}
                    {lines.map((line, index) => (
                        <li key={index} className={`flex gap-2 ${line.bad ? "text-danger-ink" : ""}`}>
                            <span className="shrink-0 text-muted-foreground">{line.head}</span>
                            <span className="min-w-0 break-all">{line.text}</span>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}
