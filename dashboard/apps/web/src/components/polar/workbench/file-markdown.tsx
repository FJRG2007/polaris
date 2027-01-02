"use client";

/** A piece of Markdown from a file of the checkout, drawn as Drive draws one. */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { renderMarkdown } from "@/app/(app)/drive/viewer/markdown-render";
import { MarkdownContent, MARKDOWN_PROSE } from "@/app/(app)/drive/viewer/markdown-content";

export function FileMarkdown({ text, bare = false }: { text: string; bare?: boolean }) {
    const [html, setHtml] = useState<string | null>(null);
    useEffect(() => {
        let alive = true;
        void renderMarkdown(text)
            .then((next) => {
                if (alive) setHtml(next);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [text]);
    if (html === null) return <ui.Skeleton className="m-3 h-16" />;
    return <MarkdownContent html={html} className={ui.cn(MARKDOWN_PROSE, bare && "p-0")} />;
}
