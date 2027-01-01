"use client";

/**
 * Markdown viewer: sanitized rendered ("pretty") or raw source, plus inline
 * editing that writes back through the shared save actions. The rendering rules
 * live in ./markdown-render, the copy affordances in ./markdown-content.
 */

import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodeSurface } from "@/components/code-surface";
import { Pencil } from "lucide-react";
import { Button, cn } from "@polaris/ui";
import { EditorActions } from "./editor-actions";
import { MarkdownContent, MARKDOWN_PROSE } from "./markdown-content";
import { renderMarkdown } from "./markdown-render";
import { Loading, ViewerError } from "./status";
import { pageIsDark } from "@/lib/page-theme";
import { keepLineEndings, readOnlyReason, useTextFile } from "./text-file";
import { RichMarkdownEditor } from "./rich-markdown";
import type { ViewerTarget } from "./types";

export function MarkdownView({
    src,
    target,
    readOnly = false,
    onSaved
}: {
    src: string;
    target: ViewerTarget;
    readOnly?: boolean;
    onSaved?: (name: string) => void;
}) {
    const t = useTranslations("driveViewer");
    const { file, error, setText } = useTextFile(src);
    const [mode, setMode] = useState<"pretty" | "raw">("pretty");
    /** Whether the editing pane is the plain textarea or the full editor. The
     *  textarea stays the default: most Markdown in a Drive is a README. */
    const [rich, setRich] = useState(false);
    /** The theme the editor is told, so it does not paint a white page under a
     *  dark one. Read from the document rather than from a preference: what
     *  matters is what is on screen. */
    // Asked of the page rather than read off an attribute. Polaris keeps the
    // theme as a class on the root - dark carries none at all - so looking for
    // `data-theme` found nothing on every page and settled on light, which on
    // the default theme is exactly backwards. `pageIsDark` is the one place
    // that question is answered.
    const theme = pageIsDark() ? ("dark" as const) : ("light" as const);
    const [html, setHtml] = useState("");
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState("");

    const text = file?.text ?? null;

    useEffect(() => {
        if (text === null || editing || mode !== "pretty") return;
        let alive = true;
        void renderMarkdown(text).then((rendered) => {
            if (alive) setHtml(rendered);
        });
        return () => {
            alive = false;
        };
    }, [text, editing, mode]);

    if (error) return <ViewerError>{t("markdown.thisFileCouldNotBe")}</ViewerError>;
    if (!file) return <Loading />;

    // Same guard as the plain-text editor: a truncated read, a lossy/non-UTF-8
    // decode, or binary content stays read-only so a save can never corrupt or
    // truncate the file. Viewing (pretty/raw) still works either way.
    const blocked = readOnlyReason(file);
    const editable = !readOnly && !blocked;

    /** A copy keeps the draft open; overwriting the original makes it the baseline. */
    function afterSave(name: string) {
        if (name === target.name) {
            setText(draft);
            setEditing(false);
        }
        onSaved?.(name);
    }

    return (
        <div className="flex max-h-[80vh] flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                {editing ? (
                    <>
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("markdown.editing")}
                        </span>
                        <div className="ms-auto flex items-center gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                                {t("markdown.cancel")}
                            </Button>
                            <button
                                type="button"
                                onClick={() => setRich((held) => !held)}
                                className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted"
                            >
                                {rich ? t("markdown.plainText") : t("markdown.fullEditor")}
                            </button>
                            <EditorActions
                                target={target}
                                dirty={draft !== file.text}
                                exportAs={async () => new Blob([keepLineEndings(file.text, draft)], { type: "text/markdown" })}
                                onSaved={afterSave}
                            />
                        </div>
                    </>
                ) : (
                    <>
                        <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
                            <button
                                type="button"
                                onClick={() => setMode("pretty")}
                                className={cn(
                                    "rounded px-2 py-1 text-xs transition-colors hover:bg-muted",
                                    mode === "pretty"
                                        ? "bg-muted font-medium"
                                        : "text-muted-foreground"
                                )}
                            >
                                {t("markdown.pretty")}
                            </button>
                            <button
                                type="button"
                                onClick={() => setMode("raw")}
                                className={cn(
                                    "rounded px-2 py-1 text-xs transition-colors hover:bg-muted",
                                    mode === "raw"
                                        ? "bg-muted font-medium"
                                        : "text-muted-foreground"
                                )}
                            >
                                {t("markdown.raw")}
                            </button>
                        </div>
                        {editable ? (
                            <Button
                                size="sm"
                                variant="ghost"
                                className="ms-auto"
                                onClick={() => {
                                    setDraft(file.text);
                                    setEditing(true);
                                }}
                            >
                                <Pencil className="size-4" />
                                {t("markdown.edit")}
                            </Button>
                        ) : readOnly ? null : (
                            <span className="ms-auto text-xs text-muted-foreground">{blocked}</span>
                        )}
                    </>
                )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                {editing && rich ? (
                    // GenOffice's own editor, over the same draft the textarea
                    // holds and saved by the same toolbar - see `rich-markdown`.
                    <RichMarkdownEditor
                        text={file.text}
                        name={target.name}
                        theme={theme}
                        onChange={setDraft}
                    />
                ) : editing ? (
                    <textarea
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        spellCheck={false}
                        className="h-full min-h-[50vh] w-full resize-none border-0 bg-transparent p-4 font-mono text-xs leading-relaxed outline-none"
                    />
                ) : mode === "raw" ? (
                    // Sideways only, like the plain-text view: the box around
                    // it scrolls down - see `PlainTextEditor`.
                    <CodeSurface code={file.text} language="markdown" ariaLabel={target.name} />
                ) : (
                    <MarkdownContent html={html} className={MARKDOWN_PROSE} />
                )}
            </div>
        </div>
    );
}
