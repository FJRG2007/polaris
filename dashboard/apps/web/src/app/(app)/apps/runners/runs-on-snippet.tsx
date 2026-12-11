"use client";

/**
 * The line a workflow needs in order to land on this pool.
 *
 * It is the one thing about a runner pool that cannot be worked out by looking at
 * it: everything else on the screen describes what Polaris will do, and this is
 * what the person writing the workflow has to type. Leaving it out means every
 * pool ends with somebody opening the GitHub docs to remember the syntax for a
 * list of labels.
 *
 * Shown wherever a pool is - while it is being created, on its card afterwards,
 * and in the empty state where there is no pool yet - so it is never somewhere
 * else from the thing it describes.
 */

import { Button } from "@polaris/ui";
import { CodeLine } from "@/components/json-view";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How `runs-on` is written for these labels. One label is a plain scalar, which
 *  is what almost every workflow has; several have to be a list, and getting that
 *  wrong is a workflow that silently waits forever. */
export function runsOnLine(labels: readonly string[]): string {
    if (labels.length === 0) return "runs-on: self-hosted";
    if (labels.length === 1) return `runs-on: ${labels[0]}`;
    return `runs-on: [${labels.join(", ")}]`;
}

export function RunsOnSnippet({ labels, label }: { labels: readonly string[]; label?: string }) {
    const t = useTranslations("runners");
    const line = runsOnLine(labels);
    // An empty label means none; a missing one is the usual invitation.
    const shown = label ?? t("snippet.add");
    const [copied, setCopied] = useState(false);

    // The tick is feedback, not state: it goes back on its own so a card left open
    // does not keep claiming something was just copied.
    useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 2000);
        return () => clearTimeout(timer);
    }, [copied]);

    async function copy() {
        try {
            await writeClipboardText(line);
            setCopied(true);
        } catch {
            // A browser that refuses the clipboard (no permission, insecure origin)
            // still shows the line, which is the part that matters.
        }
    }

    return (
        <div className="flex flex-col gap-1">
            {shown ? <span className="text-xs text-muted-foreground">{shown}</span> : null}
            <div className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2">
                <CodeLine value={line} language="yaml" title={line} className="min-w-0 flex-1 truncate text-xs" />
                <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("snippet.copyLine")}
                    title={t("snippet.copy")}
                    onClick={() => void copy()}
                >
                    {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                </Button>
            </div>
        </div>
    );
}
