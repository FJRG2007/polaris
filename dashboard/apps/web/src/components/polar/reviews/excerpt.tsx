"use client";

/** An anchor's lines, with their diff, read from the files the board stores. */

import { cn, Skeleton } from "@polaris/ui";
import { useBoard } from "./board-context";
import { useEffect, useState } from "react";
import { parseAnchor } from "@/lib/review-boards/anchors";
import { excerptRows } from "@/lib/review-boards/present";
import { CodeRows, useLineHighlighter } from "./code-rows";
import { splitLines } from "@/lib/review-boards/diff/structural";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function SourceExcerpt({
    anchor,
    around = 2,
    onName,
    className
}: {
    anchor: string;
    around?: number;
    onName?: (name: string) => void;
    className?: string;
}) {
    const t = useTranslations("polar");
    const { loadFile, openSource, board } = useBoard();
    const selection = parseAnchor(anchor);
    const path = selection?.file ?? "";
    const highlight = useLineHighlighter(path);
    const [file, setFile] = useState<{ base: string | null; head: string | null } | null | undefined>(undefined);

    useEffect(() => {
        let alive = true;
        void loadFile(path).then((loaded) => {
            if (alive) setFile(loaded);
        });
        return () => {
            alive = false;
        };
    }, [path, board.version, loadFile]);

    const shown = file && selection ? excerptRows(file.base, file.head, selection, around) : null;
    return (
        <div className={cn("overflow-hidden rounded-md border border-border bg-surface", className)}>
            <button
                type="button"
                onClick={() => openSource(anchor)}
                title={t("reviews.code.open", { file: path })}
                className="block w-full truncate border-b border-border px-2.5 py-1 text-start font-mono text-[0.6875rem] text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {anchor}
            </button>
            {file === undefined ? (
                <Skeleton className="m-2 h-16" />
            ) : !shown || !file ? (
                <p className="px-2.5 py-2 text-xs text-muted-foreground">{t("reviews.code.missing", { file: path })}</p>
            ) : (
                <CodeRows
                    rows={shown.rows}
                    base={splitLines(file.base ?? "")}
                    head={splitLines(file.head ?? "")}
                    highlight={highlight}
                    focus={shown.focus}
                    onName={onName}
                />
            )}
        </div>
    );
}
