/**
 * A message written in Markdown, drawn as elements. The tokens come from
 * `marked`'s lexer and no HTML is ever handed to the page: raw HTML in a
 * message is shown as the text it is, and only web and mail links are followed.
 *
 * No hooks, so the public page draws it on the server.
 */

import type { ReactNode } from "react";
import { marked, type Token, type Tokens } from "marked";

/** The link to follow, or null for anything that is not a web or mail address. */
export function safeHref(href: string): string | null {
    return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

/** The lexer escapes the text of some tokens for HTML; React escapes again. */
function unescape(text: string): string {
    return text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
}

function draw(tokens: readonly Token[] | undefined): ReactNode {
    return tokens?.map((token, index) => <Piece key={index} token={token} />);
}

function Piece({ token }: { token: Token }): ReactNode {
    switch (token.type) {
        case "space":
            return null;
        case "paragraph":
            return <p className="break-words">{draw(token.tokens)}</p>;
        case "heading":
            return <p className="break-words font-semibold">{draw(token.tokens)}</p>;
        case "strong":
            return <strong>{draw(token.tokens)}</strong>;
        case "em":
            return <em>{draw(token.tokens)}</em>;
        case "del":
            return <del>{draw(token.tokens)}</del>;
        case "br":
            return <br />;
        case "codespan":
            return (
                <code className="rounded bg-muted px-1 text-[0.85em]">{unescape(token.text)}</code>
            );
        case "code":
            return (
                <pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs">
                    <code>{token.text}</code>
                </pre>
            );
        case "blockquote":
            return (
                <blockquote className="border-s-2 border-border ps-3 text-muted-foreground">
                    {draw(token.tokens)}
                </blockquote>
            );
        case "list": {
            const List = token.ordered ? "ol" : "ul";
            return (
                <List className={token.ordered ? "list-decimal ps-5" : "list-disc ps-5"}>
                    {(token as Tokens.List).items.map((item, index) => (
                        <li key={index} className="break-words">
                            {draw(item.tokens)}
                        </li>
                    ))}
                </List>
            );
        }
        case "link": {
            const href = safeHref(token.href);
            if (!href) return <>{draw(token.tokens)}</>;
            return (
                <a href={href} target="_blank" rel="noreferrer nofollow" className="underline">
                    {draw(token.tokens)}
                </a>
            );
        }
        case "text":
            return "tokens" in token && token.tokens ? (
                <>{draw(token.tokens)}</>
            ) : (
                unescape(token.text)
            );
        case "escape":
            return unescape(token.text);
        default:
            // HTML, images, tables and anything newer: the source, as text.
            return token.raw;
    }
}

export function Markdown({ text }: { text: string }) {
    return <div className="space-y-2 text-sm">{draw(marked.lexer(text, { breaks: true }))}</div>;
}
