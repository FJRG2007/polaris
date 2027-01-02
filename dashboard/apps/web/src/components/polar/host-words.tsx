"use client";

/**
 * What somebody wrote on a code host - a comment, an issue - with its
 * formatting: headings, lists, code, tables. Sanitized before it is drawn, and
 * without pictures: loading one would tell whoever hosts it who is reading.
 * Until it is ready, and if it cannot be read, the words as written.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { TOUCH_TARGET } from "@/components/use-phone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { renderMarkdown } from "@/app/(app)/drive/viewer/markdown-render";
import { MarkdownContent, MARKDOWN_PROSE } from "@/app/(app)/drive/viewer/markdown-content";

/** Longer than this starts folded: a bot's summary is not the conversation. */
const FOLD_CHARS = 1_200;
const FOLD_LINES = 16;

export function HostWords({ text, fold = false }: { text: string; fold?: boolean }) {
    const t = useTranslations("common");
    const [html, setHtml] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        let gone = false;
        renderMarkdown(text, { images: false })
            .then((next) => {
                if (!gone) setHtml(next);
            })
            .catch(() => undefined);
        return () => {
            gone = true;
        };
    }, [text]);
    const plain = (
        <p className="min-w-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{text}</p>
    );
    const long = fold && (text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES);
    return (
        <div className="min-w-0">
            <div className={ui.cn("min-w-0", long && !open && "max-h-60 overflow-hidden")}>
                {html === null ? (
                    plain
                ) : (
                    <ClientMessages namespaces={["driveViewer"]} fallback={plain}>
                        <MarkdownContent
                            html={html}
                            className={ui.cn(
                                MARKDOWN_PROSE,
                                "min-w-0 p-0 [overflow-wrap:anywhere] [&_h1]:text-base [&_h2]:text-base [&_h3]:text-sm [&_summary]:cursor-pointer"
                            )}
                        />
                    </ClientMessages>
                )}
            </div>
            {long ? (
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className={ui.cn("mt-1", TOUCH_TARGET)}
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                >
                    {t(open ? "actions.showLess" : "actions.showMore")}
                </ui.Button>
            ) : null}
        </div>
    );
}
