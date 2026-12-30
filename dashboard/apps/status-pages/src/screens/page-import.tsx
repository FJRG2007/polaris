"use client";

/** Bringing components and incident history from another status page. */

import { useState } from "react";
import { unwrap, useStatusT } from "./i18n";
import { Button, Textarea } from "@polaris/ui";
import { importPageAction } from "../actions/manage";
import { parsePageImport } from "../model/page-import";

export function PageImportSection({
    pageId,
    onChanged
}: {
    pageId: string;
    onChanged: () => void;
}) {
    const t = useStatusT();
    const [text, setText] = useState("");
    const [said, setSaid] = useState<{ bad: boolean; words: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const found = text ? parsePageImport(text) : null;

    async function send() {
        setBusy(true);
        setSaid(null);
        try {
            const answer = await unwrap(
                () => importPageAction({ pageId, text }),
                t("errors.generic")
            );
            setSaid({
                bad: false,
                words: t("import.done", {
                    components: String(answer.components),
                    incidents: String(answer.incidents)
                })
            });
            setText("");
            onChanged();
        } catch (caught) {
            setSaid({ bad: true, words: (caught as Error).message });
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="mt-10 flex flex-col gap-3">
            <div>
                <p className="text-sm font-medium">{t("import.heading")}</p>
                <p className="text-xs text-muted-foreground">{t("import.hint")}</p>
            </div>
            <Textarea
                value={text}
                rows={6}
                spellCheck={false}
                className="font-mono text-xs"
                aria-label={t("import.heading")}
                placeholder={'{ "components": [ ... ] }'}
                onChange={(event) => setText(event.target.value)}
            />
            {text && !found ? <p className="text-xs text-danger">{t("import.unread")}</p> : null}
            {said ? (
                <p className={said.bad ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                    {said.words}
                </p>
            ) : null}
            <Button
                variant="outline"
                className="self-start"
                disabled={busy || !found}
                onClick={() => void send()}
            >
                {found
                    ? t("import.action", {
                          components: String(found.components.length),
                          incidents: String(found.incidents.length)
                      })
                    : t("import.heading")}
            </Button>
        </section>
    );
}
