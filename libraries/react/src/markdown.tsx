/**
 * The Markdown a model usually writes, drawn as React elements. No HTML is ever
 * read from the text, and a link goes only to a web or mail address.
 */

import type { ReactNode } from "react";

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\][\n]*\]\([^()\s]+\))/g;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

function inline(text: string): ReactNode[] {
    const out: ReactNode[] = [];
    let at = 0;
    for (const match of text.matchAll(INLINE)) {
        const [found, code, strong, emphasis] = match;
        if (match.index > at) out.push(text.slice(at, match.index));
        at = match.index + found.length;
        const key = match.index;
        if (code) out.push(<code key={key}>{code.slice(1, -1)}</code>);
        else if (strong) out.push(<strong key={key}>{inline(strong.slice(2, -2))}</strong>);
        else if (emphasis) out.push(<em key={key}>{inline(emphasis.slice(1, -1))}</em>);
        else {
            const split = found.indexOf("](");
            const label = found.slice(1, split);
            const href = found.slice(split + 2, -1);
            out.push(
                SAFE_LINK.test(href) ? (
                    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
                        {label || href}
                    </a>
                ) : (
                    found
                )
            );
        }
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
}

const ITEM = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

export function Markdown({ text }: { text: string; }): ReactNode {
    const lines = text.split("\n");
    const blocks: ReactNode[] = [];
    let at = 0;
    while (at < lines.length) {
        const line = lines[at]!;
        const key = at;
        if (line.trimStart().startsWith("```")) {
            const code: string[] = [];
            for (at += 1; at < lines.length && !lines[at]!.trimStart().startsWith("```"); at += 1) code.push(lines[at]!);
            at += 1;
            blocks.push(
                <pre key={key} dir="ltr">
                    <code>{code.join("\n")}</code>
                </pre>
            );
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            blocks.push(
                <p key={key} className="polar-heading" dir="auto">
                    {inline(heading[2]!)}
                </p>
            );
            at += 1;
            continue;
        }
        const first = ITEM.exec(line);
        if (first) {
            const items: ReactNode[] = [];
            for (let item = ITEM.exec(line); item; item = ITEM.exec(lines[at] ?? "")) {
                items.push(
                    <li key={at} dir="auto">
                        {inline(item[2]!)}
                    </li>
                );
                at += 1;
            }
            blocks.push(/\d/.test(first[1]!) ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
            continue;
        }
        if (line.startsWith(">")) {
            const quoted: string[] = [];
            for (; at < lines.length && lines[at]!.startsWith(">"); at += 1) quoted.push(lines[at]!.replace(/^>\s?/, ""));
            blocks.push(
                <blockquote key={key} dir="auto">
                    {inline(quoted.join("\n"))}
                </blockquote>
            );
            continue;
        }
        if (!line.trim()) {
            at += 1;
            continue;
        }
        const paragraph: string[] = [];
        for (; at < lines.length; at += 1) {
            const next = lines[at]!;
            if (!next.trim() || next.trimStart().startsWith("```") || HEADING.test(next) || ITEM.test(next)) break;
            if (next.startsWith(">")) break;
            paragraph.push(next);
        }
        blocks.push(
            <p key={key} dir="auto">
                {inline(paragraph.join("\n"))}
            </p>
        );
    }
    return <>{blocks}</>;
}
