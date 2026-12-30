"use client";

/** Lines of a diff, one row each, with the changed words marked inside them. */

import { cn } from "@polaris/ui";
import { useHighlighter } from "@/lib/code-highlight";
import { languageForToken } from "@/lib/code-language";
import type { DiffRow, Span } from "@/lib/review-boards/diff/structural";

const TONE: Record<DiffRow["kind"], string> = {
    same: "",
    changed: "bg-warning-soft",
    added: "bg-success-soft",
    removed: "bg-danger-soft"
};

/** A highlighter for a file by its extension, or none for one it does not know. */
export function useLineHighlighter(path: string) {
    const token = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const known = languageForToken(token);
    const highlighter = useHighlighter(known ? token : null);
    return highlighter ? (line: string) => highlighter(line, token) : null;
}

function marked(line: string, spans: readonly Span[], tone: string) {
    const parts: React.ReactNode[] = [];
    let at = 0;
    spans.forEach((span, index) => {
        if (span.start > at) parts.push(line.slice(at, span.start));
        parts.push(
            <mark key={index} className={cn("rounded-sm text-inherit", tone)}>
                {line.slice(span.start, span.end)}
            </mark>
        );
        at = span.end;
    });
    parts.push(line.slice(at));
    return parts;
}

export function CodeRows({
    rows,
    base,
    head,
    highlight,
    focus,
    onName
}: {
    rows: readonly DiffRow[];
    base: readonly string[];
    head: readonly string[];
    highlight: ((line: string) => string | null) | null;
    /** Indexes of the rows pointed at. */
    focus?: readonly [number, number];
    /** A name double-clicked, to look up where it is declared. */
    onName?: (name: string) => void;
}) {
    return (
        <div
            data-code=""
            className="min-w-0 overflow-x-auto font-mono text-xs leading-5"
            onDoubleClick={() => {
                const name = window.getSelection()?.toString().trim() ?? "";
                if (/^[A-Za-z_$][\w$]*$/.test(name)) onName?.(name);
            }}
        >
            <table className="w-full border-collapse">
                <tbody>
                    {rows.flatMap((row, index) => {
                        const focused = focus && index >= focus[0] && index <= focus[1];
                        // A changed line is shown as it was and as it is.
                        const sides =
                            row.kind === "changed" && row.base !== undefined && row.head !== undefined
                                ? (["base", "head"] as const)
                                : row.head !== undefined
                                  ? (["head"] as const)
                                  : (["base"] as const);
                        return sides.map((side) => {
                            const number = row[side]!;
                            const line = (side === "base" ? base : head)[number - 1] ?? "";
                            const spans = side === "base" ? row.baseSpans : row.headSpans;
                            const tone =
                                row.kind === "changed"
                                    ? side === "base"
                                        ? TONE.removed
                                        : TONE.added
                                    : TONE[row.kind];
                            const html = !spans?.length && highlight ? highlight(line) : null;
                            return (
                                <tr
                                    key={`${index}-${side}`}
                                    data-row={index}
                                    className={cn(tone, focused && "outline outline-1 -outline-offset-1 outline-ring/60")}
                                >
                                    <td className="w-10 select-none px-1 text-end text-foreground-subtle">
                                        {side === "base" || row.kind === "same" ? (row.base ?? "") : ""}
                                    </td>
                                    <td className="w-10 select-none px-1 text-end text-foreground-subtle">
                                        {side === "head" ? (row.head ?? "") : ""}
                                    </td>
                                    <td className="select-none px-1 text-foreground-subtle">
                                        {row.kind === "same" ? " " : side === "base" ? "-" : "+"}
                                    </td>
                                    <td className="whitespace-pre pe-3">
                                        {html !== null ? (
                                            // Highlight.js escaped the line; only its spans are markup.
                                            <span className="hljs bg-transparent" dangerouslySetInnerHTML={{ __html: html }} />
                                        ) : spans?.length ? (
                                            marked(line, spans, side === "base" ? "bg-danger/30" : "bg-success/30")
                                        ) : (
                                            line
                                        )}
                                    </td>
                                </tr>
                            );
                        });
                    })}
                </tbody>
            </table>
        </div>
    );
}
