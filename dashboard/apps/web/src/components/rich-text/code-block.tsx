"use client";

/**
 * A fenced block of code, as it is read.
 *
 * Three backticks and a language is how people already write code in a chat, and
 * until now Polaris drew what came back as grey monospace. This gives it the
 * chrome the rest of the world has taught everybody to expect: the language it
 * declared, a button to take the whole thing, and colour.
 *
 * **The colour arrives late on purpose.** The grammar is a separate chunk, so
 * the block is on screen as plain text on the first paint and repaints once the
 * grammar lands. A message list that waited for a Python grammar before drawing
 * a message would be a message list that waits.
 *
 * **Nothing here trusts the author of the code.** The highlighter escapes the
 * source it is given and only ever adds `span` elements of its own, which is
 * what makes it safe to set as markup - so `<script>` inside a fence is five
 * characters on the screen, the same as it would be anywhere else in Polaris.
 * Unhighlighted code never goes near `innerHTML` at all: it is a text node.
 */

import { Download } from "lucide-react";
import { cn, CopyIcon, useCopied } from "@polaris/ui";
import { downloadBytes } from "@/lib/download";
import { useHighlighter } from "@/lib/code-highlight";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { runKindFor } from "@/lib/code-run";
import { RunButton, RunOutput, useCodeRun } from "@/components/rich-text/code-run";
import { fileNameForFence, languageForToken } from "@/lib/code-language";
import { trustedHtml } from "@/lib/integrity/trusted-html";

export function CodeBlock({ code, language }: { code: string; language: string | null }) {
    // Resolved before asking for a grammar, so an unknown fence tag ("output",
    // "text", something misspelled) is never a request for a chunk that does not
    // exist - and the label still shows what was written.
    const known = language ? languageForToken(language) : null;
    const highlighter = useHighlighter(known ? language : null);
    const marked = highlighter && language ? highlighter(code, language) : null;
    // Only languages a browser can run on its own get a Run button; see lib/code-run.
    const runKind = runKindFor(language);
    const run = useCodeRun(code, runKind);

    return (
        <div
            data-code=""
            className="group/code my-1 overflow-hidden rounded-md border border-border bg-surface"
        >
            <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1">
                <span className="truncate font-mono text-[0.625rem] uppercase tracking-[0.06em] text-foreground-subtle">
                    {known?.label ?? language ?? "code"}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                    {runKind ? <RunButton run={run} kind={runKind} /> : null}
                    <DownloadButton code={code} language={language} />
                    <CopyButton code={code} />
                </div>
            </div>
            <pre data-code="" className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
                {marked ? (
                    // Highlight.js' own markup: it escaped the source, and the
                    // only elements in it are the spans it added.
                    <code className="hljs" dangerouslySetInnerHTML={{ __html: trustedHtml(marked) }} />
                ) : (
                    <code>{code}</code>
                )}
            </pre>
            <RunOutput run={run} />
        </div>
    );
}

function CopyButton({ code }: { code: string }) {
    const t = useTranslations("components");
    const { copied, copy } = useCopied();

    return (
        <button
            type="button"
            title={t("editor.copyCode")}
            aria-label={t("editor.copyCode")}
            onClick={() => void copy(code)}
            className={cn(
                "shrink-0 rounded p-1 transition-colors",
                copied
                    ? "text-success"
                    : "text-muted-foreground hover:bg-card-hover hover:text-foreground"
            )}
        >
            <CopyIcon copied={copied} />
        </button>
    );
}

/** Saves the block as a file, named after its language, without a round trip. */
function DownloadButton({ code, language }: { code: string; language: string | null }) {
    const t = useTranslations("components");
    const name = fileNameForFence(language);

    return (
        <button
            type="button"
            title={t("editor.downloadCode", { name })}
            aria-label={t("editor.downloadCode", { name })}
            onClick={() => downloadBytes(new Blob([code], { type: "text/plain;charset=utf-8" }), name)}
            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
        >
            <Download className="size-3.5" />
        </button>
    );
}
