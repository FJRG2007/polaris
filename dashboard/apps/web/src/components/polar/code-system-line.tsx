"use client";

/**
 * Polaris's own line in a Code conversation (an account switch, a wait): quiet,
 * not a reply, and in the reader's words. Its times travel as ISO and are
 * written in the reader's zone and format.
 */

import { agentText } from "@/lib/agents/words";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useDisplayFormat } from "@/components/display-format";

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

export function CodeSystemLine({ text }: { text: string }) {
    const t = useTranslations("agents");
    const format = useDisplayFormat();
    return (
        <p role="status" className="min-w-0 break-words text-xs text-muted-foreground">
            {agentText(t, text).replace(ISO_TIME, (iso) => format.dateTime(iso))}
        </p>
    );
}
