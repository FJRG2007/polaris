"use client";

/** A pasted list of subscribers, one per line. */

import { useState } from "react";
import { Button, Textarea } from "@polaris/ui";
import { unwrap, useStatusT } from "./i18n";
import { importSubscribersAction } from "../actions/manage";
import { parseSubscriberImport } from "../model/subscriber-import";

export function SubscriberImportForm({ pageId, onDone }: { pageId: string; onDone: () => void }) {
    const t = useStatusT();
    const [open, setOpen] = useState(false);
    const [text, setText] = useState("");
    const [said, setSaid] = useState<{ bad: boolean; words: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const read = parseSubscriberImport(text);

    async function send() {
        setBusy(true);
        setSaid(null);
        try {
            const answer = await unwrap(
                () => importSubscribersAction({ pageId, text }),
                t("errors.generic")
            );
            setSaid({ bad: false, words: t("subscribers.imported", { count: String(answer.added) }) });
            setText("");
            onDone();
        } catch (caught) {
            setSaid({ bad: true, words: (caught as Error).message });
        } finally {
            setBusy(false);
        }
    }

    if (!open) {
        return (
            <Button variant="ghost" className="self-start" onClick={() => setOpen(true)}>
                {t("subscribers.import")}
            </Button>
        );
    }
    return (
        <div className="flex flex-col gap-2">
            <Textarea
                value={text}
                rows={5}
                maxLength={200_000}
                aria-label={t("subscribers.import")}
                placeholder={"name@example.com,customers\nslack,https://hooks.slack.com/..."}
                onChange={(event) => setText(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("subscribers.importHint")}</p>
            {read.refused.length ? (
                <p className="text-xs text-danger">
                    {t("subscribers.refused", { lines: read.refused.slice(0, 10).join(", ") })}
                </p>
            ) : null}
            {said ? (
                <p className={said.bad ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                    {said.words}
                </p>
            ) : null}
            <Button
                variant="outline"
                className="self-start"
                disabled={busy || read.rows.length === 0}
                onClick={() => void send()}
            >
                {t("subscribers.importCount", { count: String(read.rows.length) })}
            </Button>
        </div>
    );
}
