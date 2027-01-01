"use client";

/**
 * A Markdown file written with the editor Notes has. What it writes goes into
 * the same draft as the source editor, so it is saved by the same versioned
 * write.
 */

import { useEffect, useRef, useState } from "react";
import * as md from "@/components/rich-text/markdown";
import { RichTextEditor } from "@/components/rich-text/rich-text-editor";

/** Whether the editor gives the file back as it found it. One it would rewrite
 *  elsewhere is edited as source instead. */
export function keepsAsWritten(text: string): boolean {
    return md.docToMarkdown(md.markdownToDoc(text)).trimEnd() === text.trimEnd();
}

export default function RichMarkdown({
    text,
    label,
    onChange
}: {
    text: string;
    label: string;
    onChange: (text: string) => void;
}) {
    // Starts over only when the text changed from somewhere else: the agent.
    const written = useRef(text);
    const [reset, setReset] = useState(0);
    useEffect(() => {
        if (text === written.current) return;
        written.current = text;
        setReset((now) => now + 1);
    }, [text]);
    return (
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-3">
            <RichTextEditor
                value={text}
                resetAt={reset}
                ariaLabel={label}
                onChange={(next) => {
                    const ended = text.endsWith("\n") && !next.endsWith("\n") ? `${next}\n` : next;
                    written.current = ended;
                    onChange(ended);
                }}
            />
        </div>
    );
}
