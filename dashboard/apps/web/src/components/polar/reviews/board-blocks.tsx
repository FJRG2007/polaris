"use client";

/** A board's blocks as they are read, each with its anchor and viewed mark. */

import { writeClipboardText } from "@polaris/ui/clipboard";
import Link from "next/link";
import { useState } from "react";
import { SourceExcerpt } from "./excerpt";
import { useBoard } from "./board-context";
import { StagePlayer } from "./stage-player";
import { Badge, Button, cn } from "@polaris/ui";
import type { Block } from "@/lib/review-boards/blocks";
import { RichText } from "@/components/rich-text/rich-text";
import { CodeBlock } from "@/components/rich-text/code-block";
import type { OutlineItem } from "@/lib/review-boards/document";
import { Diagram } from "@/components/rich-text/document-blocks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronDown, ChevronRight, Eye, EyeOff, Link2 } from "lucide-react";
import { CallStackDiff, DatabaseLens, FlowDiagram, Sequence, SoftwareMap } from "./diagrams";

const CALLOUT = {
    info: "border-primary/50 bg-primary/10",
    warning: "border-warning-edge bg-warning-soft",
    danger: "border-danger-edge bg-danger-soft",
    success: "border-success-edge bg-success-soft"
} as const;

const VERDICT = { verified: "text-success-ink", unverified: "text-warning-ink", failed: "text-danger-ink" } as const;

/** `whiteboard:` links as addresses this page follows. */
function localLinks(markdown: string, boardHref: (id: string) => string): string {
    return markdown
        .replace(/\]\(whiteboard:source\/([^)\s]+)\)/g, "](?source=$1)")
        .replace(
            /\]\(whiteboard:board\/([0-9a-f-]{36})(#[\w.-]+)?\)/g,
            (_, id: string, hash: string | undefined) => `](${boardHref(id)}${hash ?? ""})`
        )
        .replace(/\]\(whiteboard:trace\/([^)\s/]+)[^)\s]*\)/g, "](/polar?session=$1)");
}

/** Markdown whose source links open beside the board. */
function Prose({ markdown }: { markdown: string }) {
    const { openSource, boardHref } = useBoard();
    return (
        <div
            onClickCapture={(event) => {
                const link = (event.target as Element).closest("a");
                const href = link?.getAttribute("href") ?? "";
                const at = href.indexOf("?source=");
                if (at < 0) return;
                event.preventDefault();
                event.stopPropagation();
                openSource(decodeURIComponent(href.slice(at + 8)));
            }}
        >
            <RichText value={localLinks(markdown, boardHref)} remoteImages={false} />
        </div>
    );
}

function Body({ block }: { block: Exclude<Block, { type: "section" | "callout" }> }) {
    const t = useTranslations("polar");
    const { openSource, board, guest } = useBoard();
    switch (block.type) {
        case "markdown":
            return <Prose markdown={block.markdown} />;
        case "divider":
            return <hr className="border-border" />;
        case "code":
            return (
                <figure>
                    <CodeBlock code={block.text} language={block.language} />
                    {block.caption ? <figcaption className="text-xs text-muted-foreground">{block.caption}</figcaption> : null}
                </figure>
            );
        case "code_peek":
            return (
                <figure>
                    <SourceExcerpt anchor={block.source} />
                    {block.caption ? <figcaption className="text-xs text-muted-foreground">{block.caption}</figcaption> : null}
                </figure>
            );
        case "definition":
            return (
                <dl className="rounded-md border border-border p-3">
                    <dt className="text-sm font-semibold">{block.term}</dt>
                    <dd className="text-sm">{block.meaning}</dd>
                    {block.source ? (
                        <dd>
                            <Button size="xs" variant="outline" className="mt-1 max-w-full font-mono" onClick={() => openSource(block.source!)}>
                                {block.source}
                            </Button>
                        </dd>
                    ) : null}
                </dl>
            );
        case "evidence":
            return (
                <div className="rounded-md border border-border p-3">
                    <p className="text-sm">{block.claim}</p>
                    <p className={cn("text-xs font-medium", VERDICT[block.verdict])}>{t(`reviews.evidence.${block.verdict}`)}</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                        {block.links.map((link, index) =>
                            link.source ? (
                                <Button key={index} size="xs" variant="outline" onClick={() => openSource(link.source!)}>
                                    {link.label}
                                </Button>
                            ) : link.url ? (
                                <a key={index} href={link.url} target="_blank" rel="noreferrer noopener" className="text-xs underline">
                                    {link.label}
                                </a>
                            ) : (
                                <Badge key={index}>{link.label}</Badge>
                            )
                        )}
                    </div>
                </div>
            );
        case "image":
            return (
                <figure>
                    {/* A delivered file behind the reader's own session. */}
                    <img
                        src={`/api/review-boards/${board.id}/image/${block.id}${guest ? `?k=${encodeURIComponent(guest)}` : ""}`}
                        alt={block.alt}
                        className="max-w-full rounded-md"
                    />
                    {block.caption ? <figcaption className="text-xs text-muted-foreground">{block.caption}</figcaption> : null}
                </figure>
            );
        case "trace_quote":
            return (
                <blockquote className="border-s-2 border-border ps-3 text-sm">
                    <p className="whitespace-pre-wrap">{block.text}</p>
                    {guest ? null : (
                    <Link href={`/polar?session=${encodeURIComponent(block.traceId)}`} prefetch={false} className="text-xs text-muted-foreground underline">
                        {t("reviews.quote.open")}
                    </Link>
                    )}
                </blockquote>
            );
        case "diagram":
            return (
                <figure>
                    <figcaption className="text-sm font-medium">{block.title}</figcaption>
                    <Diagram code={block.mermaid} />
                    {block.caption ? <p className="text-xs text-muted-foreground">{block.caption}</p> : null}
                </figure>
            );
        case "sequence":
        case "flow_diagram":
        case "call_stack_diff":
        case "database_lens":
        case "software_map":
        case "animation":
        case "clip":
            return (
                <div className="space-y-2">
                    <p className="text-sm font-medium">{block.title}</p>
                    {block.type === "sequence" ? (
                        <Sequence block={block} />
                    ) : block.type === "flow_diagram" ? (
                        <FlowDiagram block={block} />
                    ) : block.type === "call_stack_diff" ? (
                        <CallStackDiff block={block} />
                    ) : block.type === "database_lens" ? (
                        <DatabaseLens block={block} />
                    ) : block.type === "software_map" ? (
                        <SoftwareMap block={block} />
                    ) : (
                        <StagePlayer block={block} />
                    )}
                </div>
            );
    }
}

function HeadingLink({ item }: { item: OutlineItem }) {
    const t = useTranslations("polar");
    return (
        <a
            href={`#${item.anchor}`}
            aria-label={t("reviews.linkHeading", { title: item.title })}
            onClick={() => {
                const url = new URL(window.location.href);
                url.hash = item.anchor;
                void writeClipboardText(url.toString()).catch(() => undefined);
            }}
            className="text-foreground-subtle opacity-0 focus-visible:opacity-100 group-hover/block:opacity-100 [@media(pointer:coarse)]:opacity-100"
        >
            <Link2 className="size-3.5" />
        </a>
    );
}

export function BoardBlock({ block, outline }: { block: Block; outline: readonly OutlineItem[] }) {
    const t = useTranslations("polar");
    const { viewed, setViewed, guest } = useBoard();
    const [open, setOpen] = useState(block.type === "section" ? !block.defaultCollapsed : true);
    const headings = outline.filter((item) => item.blockId === block.id);
    const key = `block:${block.id}`;
    const seen = viewed.has(key);
    const children = (list: readonly Block[]) => list.map((child) => <BoardBlock key={child.id} block={child} outline={outline} />);
    return (
        <div id={`block-${block.id}`} className="group/block relative scroll-mt-20 space-y-1">
            {headings.map((item) => (
                <span key={item.anchor} id={item.anchor} className="block scroll-mt-20" />
            ))}
            {block.type === "section" ? (
                <section className="space-y-3">
                    <h2 className="flex items-center gap-2 text-base font-semibold">
                        <button
                            type="button"
                            aria-expanded={open}
                            onClick={() => setOpen(!open)}
                            className="flex min-w-0 items-center gap-1 rounded text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
                            <span className="min-w-0 break-words">{block.title}</span>
                        </button>
                        {headings[0] ? <HeadingLink item={headings[0]} /> : null}
                    </h2>
                    {open ? <div className="space-y-4">{children(block.children)}</div> : null}
                </section>
            ) : block.type === "callout" ? (
                <div className={cn("space-y-2 rounded-md border p-3", CALLOUT[block.tone])}>
                    {block.title ? <p className="text-sm font-semibold">{block.title}</p> : null}
                    {children(block.children)}
                </div>
            ) : (
                <>
                    <Body block={block} />
                    {block.type === "divider" || guest ? null : (
                        <div className="flex flex-wrap justify-end gap-2">
                            {headings[0] ? <HeadingLink item={headings[0]} /> : null}
                            <button
                                type="button"
                                aria-pressed={seen}
                                title={seen ? t("reviews.viewed") : t("reviews.markViewed")}
                                aria-label={seen ? t("reviews.viewed") : t("reviews.markViewed")}
                                onClick={() => setViewed(key, !seen)}
                                className={cn(
                                    "rounded p-0.5 text-foreground-subtle focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    seen ? "text-success-ink" : "opacity-0 group-hover/block:opacity-100 [@media(pointer:coarse)]:opacity-100"
                                )}
                            >
                                {seen ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                            </button>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
