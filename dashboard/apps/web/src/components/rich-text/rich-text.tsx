/**
 * Written text, read.
 *
 * The same Markdown the editor saves, drawn as React rather than as HTML that
 * has to be sanitized first: nothing here can inject markup, because no string
 * ever reaches `innerHTML`. It walks the document the editor would have built,
 * so what somebody reads is what the writer saw.
 *
 * Deliberately not marked as a client component, so a screen that already has
 * the text can render it on the server and put it in the first paint. It still
 * works inside a client component, and it stays clear of the editor's schema so
 * that reading never drags ProseMirror into the bundle.
 */

import Link from "next/link";
import { cn } from "@polaris/ui";
import { CodeBlock } from "./code-block";
import { outlineOf, renderedFence, type OutlineEntry } from "./outline";
import { Formula, OutlineList, RenderedFenceBlock } from "./document-blocks";
import { RICH_TEXT_PROSE } from "./prose";
import { Chip, TaskBox } from "./rich-text-client";
import { PolarMention } from "@/components/polar/polar-bot";
import { InlineSlashCommand } from "@/components/slash/slash-command-chip";
import { splitInlineCommands } from "@/lib/slash/command-token";
import {
    customEmojiAsText,
    emojiOnlyCount,
    JUMBO_EMOJI_MOST,
    normalizeLink,
    splitSpoilers
} from "@polaris/core";
import { FlaggedAnchor } from "./flagged-link";
import { EmojiRun, type CustomEmojiSet } from "./custom-emoji";
import { Spoiler } from "@/app/(app)/chat/spoiler";
import type { JSONContent } from "@tiptap/core";
import {
    tablesOf,
    REFERENCE,
    markdownToDoc,
    READER_TABLE,
    INLINE_MATH,
    MARKDOWN_BLOCK,
    TABLE_OF_CONTENTS,
    splitChannelMentions,
    splitPolarMentions
} from "./markdown";

/**
 * What a reference turned out to be, for the reader in front of it.
 *
 * A chip normally draws the label frozen into the link when it was written,
 * which is right for a task and wrong for anything whose meaning is a fact about
 * the reader: whether they may see that conversation at all, and what it is
 * called today. Whoever knows that resolves it and hands it in here, keyed by
 * `kind/id`.
 *
 * Deliberately the smallest shape that answers those two questions. This module
 * is read by every app in Polaris and must not learn what a channel is.
 */
export interface ResolvedReference {
    /** False draws the chip as a thing the reader cannot see, and never names
     *  it. The name of a room somebody is not in is the thing being withheld. */
    readonly reachable: boolean;
    /** What it is called now. Ignored when it is out of reach. */
    readonly label: string;
    /**
     * Take it out of the text altogether.
     *
     * For a reference that is drawn in full underneath - a message quoted in a
     * card, say. Leaving the address in the sentence as well would be the same
     * thing twice, once as a link nobody wants to follow and once as the thing
     * itself. A paragraph left empty by the removal goes with it, so a message
     * that was only an address renders as the card alone.
     */
    readonly hidden?: boolean;
}

export function RichText({
    value,
    className,
    origin = null,
    references,
    customEmoji = null,
    jumboEmoji = false,
    flaggedLinks,
    remoteImages = true
}: {
    value: string;
    className?: string;
    /** Where this Polaris answers. Given, a full `https://` address written into
     *  the text reads as the thing it points at rather than as a link - which is
     *  what makes an old message, or one sent through the API, render like one
     *  written in the editor today. */
    origin?: string | null;
    /** Resolutions for the references in this text, by `kind/id`. Anything not
     *  in the map keeps the label it was written with. */
    references?: ReadonlyMap<string, ResolvedReference>;
    /**
     * The space's own emoji this text may draw.
     *
     * Only the conversation a message was written in knows which those are, so
     * it hands them in; everywhere else this is left out, and every
     * `<:name:id>` in the text reads as `:name:` - which is also what one from
     * another space, or one deleted since, reads as here.
     */
    customEmoji?: CustomEmojiSet | null;
    /** Draw a line that is nothing but emoji large, the way a chat does. */
    jumboEmoji?: boolean;
    /**
     * Links in this text that a reputation service flagged, as
     * `normalizeLink` writes them. One of these warns where it is drawn and asks
     * before it opens; every other link opens as it always has - nothing here
     * ever marks a link as safe.
     */
    flaggedLinks?: readonly FlaggedLinkMark[];
    /**
     * Draw a picture from another site inline - always fetched through this
     * Polaris (`/api/media/remote-image`), never by the reader's browser, so the
     * site never learns who read it or from where. False shows it as a link
     * instead, for text nobody here wrote - a model's answer, where fetching an
     * image address at all is a way to send what it read to whoever owns it.
     */
    remoteImages?: boolean;
}) {
    if (!value.trim()) return null;
    const parsed = tablesOf(markdownToDoc(value, origin), origin);
    const doc = references ? resolve(parsed, references) : parsed;
    // Everything it said was an address that is drawn underneath instead. The
    // blank line that would otherwise sit above the card is not worth a div.
    if ((doc.content ?? []).length === 0) return null;
    const jumbo = jumboEmoji && onlyEmoji(doc);
    const flagged = flaggedLinks?.length
        ? new Map(flaggedLinks.map((flag) => [flag.url, flag.provider]))
        : null;
    return (
        <div className={cn(RICH_TEXT_PROSE, className, jumbo && "text-[2.75rem] leading-[1.15]")}>
            {blocks(doc.content, { set: customEmoji, jumbo, flagged, remoteImages, ...outlineScope(doc) })}
        </div>
    );
}

/**
 * What the text nodes below may draw. Handed down the walk as an argument
 * rather than a context: this module also renders inside server components,
 * where a context cannot be created.
 */
interface EmojiScope {
    readonly set: CustomEmojiSet | null;
    readonly jumbo: boolean;
    /** Flagged links by normalized address, to the provider that flagged them. */
    readonly flagged: ReadonlyMap<string, string> | null;
    /** Pictures from another site load inline; false makes them links. */
    readonly remoteImages: boolean;
    /** The document's headings, for a table of contents. */
    readonly outline?: readonly OutlineEntry[];
    /** Each top-level heading's anchor, by the node itself. */
    readonly anchors?: ReadonlyMap<JSONContent, string>;
}

/** The outline a document's table of contents lists, and the anchors its
 *  headings carry so the list can link to them. */
function outlineScope(doc: JSONContent): Pick<EmojiScope, "outline" | "anchors"> {
    const top = doc.content ?? [];
    if (!top.some((node) => node.type === TABLE_OF_CONTENTS)) return {};
    const outline = outlineOf(top);
    return { outline, anchors: new Map(outline.map((entry) => [top[entry.index]!, entry.id])) };
}

/** A link a reputation service flagged, as far as drawing it goes. */
export interface FlaggedLinkMark {
    readonly url: string;
    readonly provider: string;
}

const NO_EMOJI: EmojiScope = { set: null, jumbo: false, flagged: null, remoteImages: true };

/**
 * Whether the message is one line of nothing but emoji, at most Discord's
 * twenty-seven of them - the message a chat draws large.
 */
function onlyEmoji(doc: JSONContent): boolean {
    const blocks = doc.content ?? [];
    if (blocks.length !== 1 || blocks[0]?.type !== "paragraph") return false;
    let text = "";
    for (const node of blocks[0].content ?? []) {
        if (node.type === "hardBreak") continue;
        if (node.type !== "text" || (node.marks ?? []).length > 0) return false;
        text += node.text ?? "";
    }
    const count = emojiOnlyCount(text);
    return count > 0 && count <= JUMBO_EMOJI_MOST;
}

/**
 * Plain text with a space's emoji in it: drawn from the set when there is one,
 * and said as names when there is not - on the server too, without crossing
 * into a client component for a sentence that has none.
 */
function WithEmoji({ text, scope }: { text: string; scope: EmojiScope }) {
    const { set, jumbo } = scope;
    if (!text.includes("<")) return <>{text}</>;
    if (!set) return <>{customEmojiAsText(text)}</>;
    return <EmojiRun text={text} set={set} jumbo={jumbo} />;
}

/**
 * Lay the resolutions over the document before anything is drawn.
 *
 * One walk here rather than a lookup inside the chip, so the renderer below
 * stays a pure function of the node it is given and nothing has to be threaded
 * through five levels of recursion to reach it.
 */
function resolve(
    doc: JSONContent,
    references: ReadonlyMap<string, ResolvedReference>
): JSONContent {
    /** A node the resolution removed, rather than one it rewrote. */
    const GONE = null;

    const walk = (node: JSONContent): JSONContent | typeof GONE => {
        if (node.type === REFERENCE && node.attrs?.kind && node.attrs?.id) {
            const found = references.get(`${String(node.attrs.kind)}/${String(node.attrs.id)}`);
            if (found?.hidden) return GONE;
            if (found) {
                return {
                    ...node,
                    attrs: {
                        ...node.attrs,
                        label: found.reachable ? found.label : "",
                        unavailable: !found.reachable
                    }
                };
            }
        }
        if (!node.content) return node;
        const content = node.content
            .map(walk)
            .filter((child): child is JSONContent => child !== GONE);
        // A paragraph whose only content was a removed address is a blank line
        // where the card is about to be. The document itself is never dropped:
        // an empty one renders as nothing, which is the answer.
        // A table cell stays, empty, so the columns after it do not shift left.
        const kept = node.type === "doc" || node.type === "tableCell";
        if (content.length === 0 && node.content.length > 0 && !kept) return GONE;
        return { ...node, content };
    };
    return walk(doc) ?? { type: "doc", content: [] };
}

function blocks(
    nodes: readonly JSONContent[] | undefined,
    scope: EmojiScope = NO_EMOJI
): React.ReactNode {
    return (nodes ?? []).map((node, index) => <Block key={index} node={node} scope={scope} />);
}

function Block({ node, scope }: { node: JSONContent; scope: EmojiScope }) {
    switch (node.type) {
        case "heading": {
            const level = Number(node.attrs?.level ?? 1);
            const Tag = (level === 1 ? "h1" : level === 2 ? "h2" : "h3") as "h1" | "h2" | "h3";
            return <Tag id={scope.anchors?.get(node)}>{inline(node.content, scope)}</Tag>;
        }
        case "paragraph":
            return <p>{inline(node.content, scope)}</p>;
        case "blockquote":
            return <blockquote>{blocks(node.content, scope)}</blockquote>;
        case "bulletList":
            return <ul>{listItems(node.content, scope)}</ul>;
        case "orderedList":
            return (
                <ol start={Number(node.attrs?.start ?? 1) || 1}>
                    {listItems(node.content, scope)}
                </ol>
            );
        case "taskList":
            // The same attribute the editor's own list carries, so one rule in
            // the shared type styles reaches both.
            return <ul data-type="taskList">{taskItems(node.content, scope)}</ul>;
        case TABLE_OF_CONTENTS:
            return <OutlineList outline={scope.outline ?? []} />;
        case "codeBlock": {
            const fence = renderedFence(
                typeof node.attrs?.language === "string" ? node.attrs.language : null
            );
            if (fence) return <RenderedFenceBlock code={text(node)} fence={fence} />;
            return (
                <CodeBlock
                    code={text(node)}
                    language={typeof node.attrs?.language === "string" ? node.attrs.language : null}
                />
            );
        }
        case MARKDOWN_BLOCK:
            // Markdown the schema has no node for - a table, a piece of raw HTML
            // - shown as the source it is. No language to declare and nothing to
            // highlight, so it keeps the plain frame.
            return (
                <pre>
                    <code>{text(node)}</code>
                </pre>
            );
        case READER_TABLE:
            return <Table node={node} scope={scope} />;
        case "horizontalRule":
            return <hr />;
        case "image":
            return <Media node={node} scope={scope} />;
        default:
            return <>{blocks(node.content, scope)}</>;
    }
}

const ALIGN: Record<string, string> = {
    left: "text-start",
    center: "text-center",
    right: "text-end"
};

/**
 * A GFM table, bounded to the column it is read in: wider than that, it
 * scrolls sideways inside its own frame rather than pushing the page. Cells
 * keep their words whole - the prose's `break-words` would otherwise break a
 * narrow column a letter at a time instead of letting the frame scroll.
 */
function Table({ node, scope }: { node: JSONContent; scope: EmojiScope }) {
    const align = Array.isArray(node.attrs?.align) ? (node.attrs.align as unknown[]) : [];
    const [head, ...body] = node.content ?? [];
    const cells = (row: JSONContent | undefined, Tag: "th" | "td") =>
        (row?.content ?? []).map((cell, index) => (
            <Tag
                key={index}
                className={cn(
                    "border-b border-border px-3 py-1.5 align-top [overflow-wrap:normal]",
                    Tag === "th" && "whitespace-nowrap bg-muted font-semibold",
                    ALIGN[String(align[index] ?? "")] ?? "text-start"
                )}
            >
                {inline(cell.content, scope)}
            </Tag>
        ));
    return (
        <div data-table className="max-w-full overflow-x-auto rounded-md border border-border">
            <table className="min-w-full border-collapse text-sm [&_tr:last-child>td]:border-b-0">
                <thead>
                    <tr>{cells(head, "th")}</tr>
                </thead>
                <tbody>
                    {body.map((row, index) => (
                        <tr key={index}>{cells(row, "td")}</tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function listItems(nodes: readonly JSONContent[] | undefined, scope: EmojiScope): React.ReactNode {
    return (nodes ?? []).map((item, index) => <li key={index}>{blocks(item.content, scope)}</li>);
}

/** A checklist is read, not ticked: the box says what the state is, and the
 *  place to change it is the editor. */
function taskItems(nodes: readonly JSONContent[] | undefined, scope: EmojiScope): React.ReactNode {
    return (nodes ?? []).map((item, index) => (
        <li key={index} className="flex items-start gap-2">
            <TaskBox checked={item.attrs?.checked === true} />
            <span
                className={cn(
                    "min-w-0",
                    item.attrs?.checked === true && "text-muted-foreground line-through"
                )}
            >
                {blocks(item.content, scope)}
            </span>
        </li>
    ));
}

/** Where a picture from another site is drawn from: through this Polaris. */
export function remoteImageSrc(src: string): string {
    return `/api/media/remote-image?url=${encodeURIComponent(src)}`;
}

function Media({ node, scope }: { node: JSONContent; scope: EmojiScope }) {
    const src = typeof node.attrs?.src === "string" ? node.attrs.src.trim() : "";
    if (!src) return null;
    // Same rule as a link, for the same reason: the address was written by
    // somebody else. A `data:` image is how a payload gets inlined into a page,
    // and an unparseable one is not an image.
    const local = src.startsWith("/") && !src.startsWith("//");
    if (!local && !isSafeHref(src)) return null;
    const alt = String(node.attrs?.alt ?? "");
    if (!local && !scope.remoteImages) {
        return (
            <Anchor href={src} flagged={scope.flagged}>
                {alt || src}
            </Anchor>
        );
    }
    // Not next/image: these point at whatever somebody wrote, which is usually
    // an attachment on this Polaris but can be any address at all - and one on
    // another site is fetched by Polaris, so the reader's address stays theirs.
    return <img src={local ? src : remoteImageSrc(src)} alt={alt} />;
}

function text(node: JSONContent): string {
    return (node.content ?? []).map((child) => child.text ?? "").join("");
}

function inline(nodes: readonly JSONContent[] | undefined, scope: EmojiScope): React.ReactNode {
    return (nodes ?? []).map((node, index) => <Inline key={index} node={node} scope={scope} />);
}

function Inline({ node, scope }: { node: JSONContent; scope: EmojiScope }) {
    if (node.type === "hardBreak") return <br />;
    if (node.type === "image") return <Media node={node} scope={scope} />;
    if (node.type === REFERENCE) return <Chip node={node} />;
    if (node.type === INLINE_MATH) return <Formula latex={String(node.attrs?.latex ?? "")} />;
    if (node.type !== "text") return <>{inline(node.content, scope)}</>;

    // `@everyone` and `@here` are stored as the text somebody typed - there is
    // nothing to point at, since they mean "this conversation" - so they are
    // picked out here rather than being their own node. Never inside code,
    // which is where somebody puts one to show it without waking the room.
    const marks = node.marks ?? [];
    let content: React.ReactNode = node.text ?? "";
    if (!marks.some((mark) => mark.type === "code")) {
        // `||like this||`, which is the syntax people arrive already knowing.
        // Handled here rather than as a mark in the schema: a mark would have to
        // be added to the editor, the serializer and the renderer together, and
        // it would leave every message where somebody already typed the bars
        // reading as bars. Never inside code, where somebody has put the
        // characters in order to show them.
        const covers = splitSpoilers(node.text ?? "");
        if (covers.some((part) => part.covered)) {
            content = covers.map((part, index) =>
                part.covered ? (
                    <Spoiler key={index} kind="text">
                        <WithEmoji text={part.text} scope={scope} />
                    </Spoiler>
                ) : (
                    <WithEmoji key={index} text={part.text} scope={scope} />
                )
            );
            for (const mark of marks) {
                if (mark.type === "bold") content = <strong>{content}</strong>;
                else if (mark.type === "italic") content = <em>{content}</em>;
                else if (mark.type === "strike") content = <s>{content}</s>;
            }
            return <>{content}</>;
        }
        type Run = { text: string; mention: string | null; command?: string };
        const parts = splitChannelMentions(node.text ?? "").flatMap((part): Run[] =>
            part.mention
                ? [{ text: part.text, mention: part.mention as string }]
                : splitPolarMentions(part.text).flatMap((run): Run[] =>
                      run.polar
                          ? [{ text: run.text, mention: "polar" }]
                          : // A command named in the sentence, tappable where
                            // the conversation answers it (`InlineSlashCommand`).
                            splitInlineCommands(run.text).map((piece) => ({
                                text: piece.text,
                                mention: null,
                                command: piece.command
                            }))
                  )
        );
        // Only when there is one to draw. Wrapping every run of text in an
        // element to find out would put a span around every word of every
        // message in Polaris for the sake of the handful that name a room.
        if (parts.some((part) => part.mention || part.command)) {
            content = parts.map((part, index) =>
                part.command ? (
                    <InlineSlashCommand key={index} name={part.command}>
                        <WithEmoji text={part.text} scope={scope} />
                    </InlineSlashCommand>
                ) : part.mention === "polar" ? (
                    <PolarMention key={index} text={part.text} />
                ) : part.mention ? (
                    <span
                        key={index}
                        className="rounded bg-primary/15 px-1 py-0.5 font-medium text-primary"
                    >
                        {part.text}
                    </span>
                ) : (
                    <WithEmoji key={index} text={part.text} scope={scope} />
                )
            );
        } else {
            content = <WithEmoji text={node.text ?? ""} scope={scope} />;
        }
    }
    for (const mark of marks) {
        if (mark.type === "bold") content = <strong>{content}</strong>;
        else if (mark.type === "italic") content = <em>{content}</em>;
        else if (mark.type === "strike") content = <s>{content}</s>;
        else if (mark.type === "code") {
            content = <code>{content}</code>;
            // `/compact` written as code, as an answer names a command: still
            // one to tap where the conversation answers it.
            const named = /^\/([a-z](?:[a-z0-9_:.-]{0,62}[a-z0-9_])?)$/i.exec(node.text ?? "")?.[1];
            if (named && !marks.some((other) => other.type === "link")) {
                content = <InlineSlashCommand name={named}>{content}</InlineSlashCommand>;
            }
        }
        else if (mark.type === "link")
            content = (
                <Anchor href={String(mark.attrs?.href ?? "")} flagged={scope.flagged}>
                    {content}
                </Anchor>
            );
    }
    return <>{content}</>;
}

/**
 * An outside link opens away from Polaris and cannot reach back into it - and
 * only if it is a link at all.
 *
 * The text being rendered was written by somebody else, and Markdown lets a link
 * carry any scheme: `[click me](javascript:...)` is a script that runs as the
 * reader, in the reader's session, the moment they click something that looks
 * like an ordinary link. React escapes text but does not check an href, so this
 * has to. `data:` goes with it - a data URL is a page the attacker wrote, opened
 * from a name you trusted.
 *
 * A refused scheme is drawn as plain text rather than dropped. The reader still
 * sees what was written, which is the honest outcome: something was there and it
 * was not something to click.
 */
function Anchor({
    href,
    flagged = null,
    children
}: {
    href: string;
    flagged?: ReadonlyMap<string, string> | null;
    children: React.ReactNode;
}) {
    // A path inside Polaris. Never protocol-relative - `//evil.example` is a
    // different site wearing a leading slash.
    if (href.startsWith("/") && !href.startsWith("//")) return <Link href={href}>{children}</Link>;
    if (!isSafeHref(href)) return <>{children}</>;
    const normalized = flagged ? normalizeLink(href) : null;
    const provider = normalized ? flagged?.get(normalized) : undefined;
    if (provider) {
        return (
            <FlaggedAnchor href={href} provider={provider}>
                {children}
            </FlaggedAnchor>
        );
    }
    return (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow">
            {children}
        </a>
    );
}

/** The schemes a written link may use. Everything else is text. */
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);

export function isSafeHref(href: string): boolean {
    const trimmed = href.trim();
    if (!trimmed) return false;
    try {
        // A base is needed for the relative case, which has already been handled
        // above; anything that parses relative here has no scheme of its own and
        // is not something to link to from rendered text.
        const parsed = new URL(trimmed, "https://polaris.invalid");
        if (
            trimmed.startsWith("http://") ||
            trimmed.startsWith("https://") ||
            trimmed.startsWith("mailto:")
        ) {
            return SAFE_SCHEMES.has(parsed.protocol);
        }
        return false;
    } catch {
        return false;
    }
}
