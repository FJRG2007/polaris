"use client";

/** The replies this device still holds for one session, each saying why. */

import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useState } from "react";
import { Button } from "@polaris/ui";
import { appWrites, type AppWrite } from "@/lib/offline/app-writes";
import { newClientKey } from "@/lib/offline/outbox";
import { keepPrompt, PROMPT_KIND, waitingPrompt } from "@/lib/polar/phone/offline-sends";

export function WaitingPrompts({ sessionId, onSent }: { sessionId: string; onSent: () => void }) {
    const t = useTranslations("polar");
    const [entries, setEntries] = useState<AppWrite[]>([]);

    useEffect(() => {
        let gone = false;
        const read = () =>
            void appWrites
                .readAll()
                .then((all) => {
                    if (gone) return;
                    setEntries(
                        all.filter((one) => one.kind === PROMPT_KIND && one.target === sessionId)
                    );
                })
                .catch(() => undefined);
        read();
        const stop = appWrites.subscribe((event) => {
            if (event && "sent" in event && event.entry.target === sessionId) onSent();
            read();
        });
        return () => {
            gone = true;
            stop();
        };
    }, [sessionId, onSent]);

    if (entries.length === 0) return null;
    return (
        <ul className="flex flex-col items-end gap-2">
            {entries.map((entry) => {
                const failed = entry.state === "failed";
                return (
                    <li key={entry.key} className="flex max-w-[85%] min-w-0 flex-col items-end gap-1">
                        <p className="max-w-full whitespace-pre-wrap break-words rounded-lg border border-dashed border-border bg-muted px-3 py-2 text-sm">
                            {waitingPrompt(entry.payload)?.text}
                        </p>
                        <p role="status" className={failed ? "text-xs text-danger-ink" : "text-xs text-muted-foreground"}>
                            {failed ? entry.reason || t("code.offline.failed") : t("code.offline.waiting")}
                        </p>
                        <div className="flex gap-1">
                            {failed ? (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="min-h-11"
                                    // A new id: the person asks for it again.
                                    onClick={() => {
                                        const prompt = waitingPrompt(entry.payload);
                                        if (prompt)
                                            void appWrites
                                                .discard(entry.key)
                                                .then(() => keepPrompt(newClientKey(), prompt));
                                    }}
                                >
                                    {t("code.offline.retry")}
                                </Button>
                            ) : null}
                            <Button
                                size="sm"
                                variant="ghost"
                                className="min-h-11"
                                onClick={() => void appWrites.discard(entry.key)}
                            >
                                {t("code.offline.discard")}
                            </Button>
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}
