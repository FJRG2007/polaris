"use client";

/**
 * The details of one audit entry: what happened, as a sentence the server wrote
 * in the reader's language, and - for an instance administrator only - the
 * document behind it, folded away under "Technical details".
 *
 * The document arrives already redacted; whether it arrives at all is decided by
 * the screen, which passes it only where the reader is the deployment's
 * administrator.
 */

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@polaris/ui";
import { isValidJson, JsonView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ActivityDetails({ summary, metadata }: { summary: string; metadata?: string }) {
    const t = useTranslations("components");
    const [open, setOpen] = useState(false);
    const technical = metadata && metadata.trim() !== "" && isValidJson(metadata) ? metadata : null;

    return (
        <div className="max-w-md">
            <span className="block truncate" title={summary}>
                {summary}
            </span>
            {technical ? (
                <>
                    <button
                        type="button"
                        onClick={() => setOpen((value) => !value)}
                        aria-expanded={open}
                        className="mt-0.5 flex items-center gap-1 text-start hover:text-foreground"
                    >
                        <ChevronDown
                            className={cn(
                                "size-3 shrink-0 transition-transform",
                                open && "rotate-180"
                            )}
                        />
                        <span>{t("activityTable.technical")}</span>
                    </button>
                    {open ? (
                        <JsonView
                            value={technical}
                            label={t("activityTable.technical")}
                            className="mt-1 max-h-72"
                        />
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
