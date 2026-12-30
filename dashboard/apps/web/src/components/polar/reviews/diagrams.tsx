"use client";

/**
 * The diagrams whose parts are pressed to read their code: sequence, flow, call
 * stack, software map and database lens. Drawn here rather than by Mermaid,
 * which cannot hand a press back with its strict security on.
 */

import { useState } from "react";
import { SourceExcerpt } from "./excerpt";
import { useBoard } from "./board-context";
import { Badge, Button, cn } from "@polaris/ui";
import { ArrowDown, ArrowRight } from "lucide-react";
import { CodeBlock } from "@/components/rich-text/code-block";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { flowLayout, moduleCounts } from "@/lib/review-boards/present";
import type { BlockOf, DatabaseField } from "@/lib/review-boards/blocks";

const PRESS =
    "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-card-hover";

export function Sequence({ block }: { block: BlockOf<"sequence"> }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState<string | null>(null);
    const actors = Object.keys(block.actors);
    const column = (key: string) => actors.indexOf(key);
    const step = block.steps.find((item) => item.id === open);
    return (
        <div className="space-y-2">
            <div className="overflow-x-auto">
                <div style={{ minWidth: `${actors.length * 8}rem` }}>
                    <div className="grid" style={{ gridTemplateColumns: `repeat(${actors.length}, minmax(0, 1fr))` }}>
                        {actors.map((key) => (
                            <div
                                key={key}
                                className="mx-1 truncate rounded-md border border-border bg-surface px-2 py-1 text-center text-xs font-medium"
                                title={block.actors[key]}
                            >
                                {block.actors[key]}
                            </div>
                        ))}
                    </div>
                    {block.steps.map((item, index) => {
                        const from = column(item.from);
                        const to = column(item.to);
                        const left = ((Math.min(from, to) + 0.5) / actors.length) * 100;
                        const width = (Math.max(Math.abs(to - from), 0.35) / actors.length) * 100;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-expanded={open === item.id}
                                aria-label={t("reviews.diagram.step", { n: index + 1, label: item.label })}
                                onClick={() => setOpen(open === item.id ? null : item.id!)}
                                className={cn("block w-full py-1 text-start", PRESS, open === item.id && "bg-muted")}
                            >
                                <span className="block" style={{ marginInlineStart: `${left}%`, width: `${width}%` }}>
                                    <span className="block whitespace-nowrap text-center text-[0.6875rem]">
                                        {index + 1}. {item.label}
                                    </span>
                                    <span className="relative block">
                                        <span
                                            className={cn(
                                                "block border-t border-foreground-subtle",
                                                item.style !== "call" && "border-dashed"
                                            )}
                                        />
                                        <ArrowRight
                                            aria-hidden
                                            className={cn(
                                                "absolute -top-1.5 size-3 text-foreground-subtle",
                                                to < from ? "-start-1 rotate-180 rtl:rotate-0" : "-end-1 rtl:rotate-180"
                                            )}
                                        />
                                    </span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>
            {step ? (
                <div className="space-y-2">
                    {step.explanation ? <p className="text-sm">{step.explanation}</p> : null}
                    {step.code ? <CodeBlock code={step.code.text} language={step.code.language} /> : null}
                    {(step.source ? [step.source].flat() : []).map((source) => (
                        <SourceExcerpt key={source} anchor={source} />
                    ))}
                </div>
            ) : null}
        </div>
    );
}

const NODE_W = 160;
const NODE_H = 44;
const GAP_X = 56;
const GAP_Y = 44;

export function FlowDiagram({ block }: { block: BlockOf<"flow_diagram"> }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState<string | null>(null);
    const down = block.direction !== "right";
    const positions = new Map(
        flowLayout(
            block.nodes.map((node) => node.key),
            block.edges
        ).map((item) => [
            item.key,
            down
                ? { x: item.order * (NODE_W + GAP_X), y: item.layer * (NODE_H + GAP_Y) }
                : { x: item.layer * (NODE_W + GAP_X), y: item.order * (NODE_H + GAP_Y) }
        ])
    );
    const width = Math.max(...[...positions.values()].map((p) => p.x)) + NODE_W + 8;
    const height = Math.max(...[...positions.values()].map((p) => p.y)) + NODE_H + 8;
    const node = block.nodes.find((item) => item.key === open);
    return (
        <div className="space-y-2">
            {block.description ? <p className="text-sm text-muted-foreground">{block.description}</p> : null}
            <div className="overflow-auto overscroll-contain">
                <div className="relative" style={{ width, height }}>
                    <svg className="absolute inset-0 text-foreground-subtle" width={width} height={height} aria-hidden>
                        {block.edges.map((edge) => {
                            const a = positions.get(edge.from)!;
                            const b = positions.get(edge.to)!;
                            const start = down
                                ? [a.x + NODE_W / 2, a.y + NODE_H]
                                : [a.x + NODE_W, a.y + NODE_H / 2];
                            const end = down ? [b.x + NODE_W / 2, b.y] : [b.x, b.y + NODE_H / 2];
                            const angle = Math.atan2(end[1]! - start[1]!, end[0]! - start[0]!);
                            const tip = (turn: number) =>
                                `${end[0]! - 8 * Math.cos(angle + turn)},${end[1]! - 8 * Math.sin(angle + turn)}`;
                            return (
                                <g key={edge.id} stroke="currentColor" fill="none">
                                    <line
                                        x1={start[0]}
                                        y1={start[1]}
                                        x2={end[0]}
                                        y2={end[1]}
                                        strokeDasharray={edge.style === "dashed" ? "4 4" : undefined}
                                    />
                                    <polyline points={`${tip(0.4)} ${end[0]},${end[1]} ${tip(-0.4)}`} />
                                    {edge.label ? (
                                        <text
                                            x={(start[0]! + end[0]!) / 2 + 4}
                                            y={(start[1]! + end[1]!) / 2 - 4}
                                            fill="currentColor"
                                            stroke="none"
                                            fontSize={11}
                                        >
                                            {edge.label}
                                        </text>
                                    ) : null}
                                </g>
                            );
                        })}
                    </svg>
                    {block.nodes.map((item) => {
                        const at = positions.get(item.key)!;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                title={item.description ?? item.label ?? item.key}
                                aria-expanded={open === item.key}
                                onClick={() => setOpen(open === item.key ? null : item.key)}
                                className={cn(
                                    "absolute truncate border border-border bg-surface px-2 text-xs",
                                    PRESS,
                                    item.kind === "terminal" ? "rounded-full" : "rounded-md",
                                    item.kind === "decision" && "border-dashed border-warning",
                                    open === item.key && "ring-2 ring-ring"
                                )}
                                style={{ left: at.x, top: at.y, width: NODE_W, height: NODE_H }}
                            >
                                {item.label ?? item.key}
                            </button>
                        );
                    })}
                </div>
            </div>
            {node ? (
                <div className="space-y-2">
                    {node.description ? <p className="text-sm">{node.description}</p> : null}
                    {node.attachments.length === 0 ? (
                        <p className="text-xs text-muted-foreground">{t("reviews.diagram.noCode")}</p>
                    ) : (
                        node.attachments.map((attachment) => (
                            <div key={attachment.label} className="space-y-1">
                                <p className="text-xs font-medium">{attachment.label}</p>
                                {attachment.sources.map((source) => (
                                    <SourceExcerpt key={source} anchor={source} />
                                ))}
                            </div>
                        ))
                    )}
                </div>
            ) : null}
        </div>
    );
}

export function CallStackDiff({ block }: { block: BlockOf<"call_stack_diff"> }) {
    const t = useTranslations("polar");
    const { openSource } = useBoard();
    const keys = (side: typeof block.base) => new Set(side.flatMap((frame) => (frame.key ? [frame.key] : [])));
    const inBase = keys(block.base);
    const inHead = keys(block.head);
    const column = (title: string, frames: typeof block.base, other: Set<string>, tone: string) => {
        const depth = new Map<string, number>();
        return (
            <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">{title}</p>
                {frames.map((frame) => {
                    const level = frame.parentKey ? (depth.get(frame.parentKey) ?? 0) + 1 : 0;
                    if (frame.key) depth.set(frame.key, level);
                    const only = !frame.key || !other.has(frame.key);
                    return (
                        <div key={frame.id} style={{ paddingLeft: `${level}rem` }}>
                            {frame.via ? (
                                <p className="text-[0.6875rem] text-foreground-subtle">
                                    {t(`reviews.diagram.via.${frame.via.kind}`)}: {frame.via.reason}
                                </p>
                            ) : null}
                            <button
                                type="button"
                                title={frame.source}
                                onClick={() => openSource(frame.source)}
                                className={cn("block w-full truncate border border-border px-2 py-1 text-start font-mono text-xs", PRESS, only && tone)}
                            >
                                {frame.label ?? frame.key ?? frame.source}
                            </button>
                        </div>
                    );
                })}
            </div>
        );
    };
    return (
        <div className="grid gap-3 sm:grid-cols-2">
            {column(t("reviews.diagram.before"), block.base, inHead, "border-danger bg-danger-soft")}
            {column(t("reviews.diagram.after"), block.head, inBase, "border-success bg-success-soft")}
        </div>
    );
}

export function SoftwareMap({ block }: { block: BlockOf<"software_map"> }) {
    const { board } = useBoard();
    const [open, setOpen] = useState<string | null>(block.focus ?? null);
    const totals = moduleCounts(block.modules, board.files);
    const label = (key: string) => block.modules.find((module) => module.key === key)?.label ?? key;
    const known = new Set(block.modules.map((module) => module.key));
    const render = (parent: string | undefined, seen: Set<string>): React.ReactNode =>
        block.modules
            .filter((module) => (module.parent && known.has(module.parent) ? module.parent : undefined) === parent)
            .filter((module) => !seen.has(module.key))
            .map((module) => {
                const total = totals.get(module.key)!;
                const links = block.links.filter((link) => link.from === module.key);
                return (
                    <div key={module.key} className="min-w-40 flex-1 rounded-md border border-border p-2">
                        <button
                            type="button"
                            aria-expanded={open === module.key}
                            onClick={() => setOpen(open === module.key ? null : module.key)}
                            className={cn("flex w-full items-center justify-between gap-2 text-start text-sm font-medium", PRESS)}
                        >
                            <span className="min-w-0 truncate" title={module.label}>{module.label}</span>
                            <span className="shrink-0 font-mono text-xs">
                                <span className="text-success-ink">+{total.additions}</span>{" "}
                                <span className="text-danger-ink">-{total.deletions}</span>
                            </span>
                        </button>
                        {links.map((link) => (
                            <p key={link.to} className="truncate text-xs text-muted-foreground">
                                <ArrowRight className="me-1 inline size-3 rtl:rotate-180" aria-hidden />
                                {label(link.to)}
                                {link.label ? ` (${link.label})` : ""}
                            </p>
                        ))}
                        {open === module.key ? (
                            <ul className="mt-1 space-y-0.5">
                                {total.files.map((file) => (
                                    <li key={file} className="truncate font-mono text-[0.6875rem]" title={file}>
                                        {file}
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                        <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                            {render(module.key, new Set([...seen, module.key]))}
                        </div>
                    </div>
                );
            });
    return <div className="flex flex-wrap items-start gap-2">{render(undefined, new Set())}</div>;
}

function Fields({ fields, mark }: { fields: Record<string, DatabaseField>; mark: (path: string) => string | undefined }) {
    const walk = (list: Record<string, DatabaseField>, prefix: string): React.ReactNode =>
        Object.entries(list).map(([key, field]) => (
            <li key={key}>
                <div className={cn("flex justify-between gap-2 rounded px-1 font-mono text-xs", mark(prefix + key))}>
                    <span className="min-w-0 truncate">
                        {field.label}
                        {field.primaryKey ? " (PK)" : ""}
                        {field.references ? ` -> ${field.references.collection}.${field.references.field}` : ""}
                    </span>
                    <span className="shrink-0 text-foreground-subtle">
                        {field.dataType}
                        {field.nullable ? "?" : ""}
                        {field.example !== undefined ? ` = ${JSON.stringify(field.example)}` : ""}
                    </span>
                </div>
                {field.fields ? <ul className="ps-3">{walk(field.fields, `${prefix}${key}.`)}</ul> : null}
            </li>
        ));
    return <ul>{walk(fields, "")}</ul>;
}

export function DatabaseLens({ block }: { block: BlockOf<"database_lens"> }) {
    const t = useTranslations("polar");
    const [chosen, setChosen] = useState(0);
    const [operation, setOperation] = useState<string | null>(null);
    const useCase = block.useCases[Math.min(chosen, block.useCases.length - 1)]!;
    const active = useCase.operations.find((item) => item.id === operation) ?? useCase.operations[0]!;
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap gap-1" role="group" aria-label={t("reviews.diagram.useCase")}>
                {block.useCases.map((item, index) => (
                    <Button
                        key={item.id}
                        size="xs"
                        variant={index === chosen ? "secondary" : "ghost"}
                        aria-pressed={index === chosen}
                        onClick={() => setChosen(index)}
                    >
                        {item.label}
                    </Button>
                ))}
            </div>
            {useCase.summary ? <p className="text-sm text-muted-foreground">{useCase.summary}</p> : null}
            <div className="flex flex-wrap items-start gap-3">
                {Object.entries(block.stores).map(([storeKey, store]) => (
                    <div key={storeKey} className="min-w-56 flex-1 space-y-2 rounded-md border border-border p-2">
                        <p className="text-sm font-medium">{store.label}</p>
                        {Object.entries(store.collections).map(([key, collection]) => {
                            const touching = useCase.operations.filter((o) => o.store === storeKey && o.collection === key);
                            return (
                                <div key={key} className={cn("rounded border border-border p-1.5", !touching.length && "opacity-50")}>
                                    <p className="px-1 text-xs font-medium">{collection.label}</p>
                                    <Fields
                                        fields={collection.fields}
                                        mark={(path) => {
                                            const hit = touching.find((o) => o.field === path);
                                            if (!hit) return undefined;
                                            return hit.kind === "write" ? "bg-warning-soft" : "bg-primary/20";
                                        }}
                                    />
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
            <ol className="space-y-1">
                {useCase.operations.map((item) => (
                    <li key={item.id}>
                        <button
                            type="button"
                            aria-pressed={item.id === active.id}
                            onClick={() => setOperation(item.id!)}
                            className={cn("flex w-full items-center gap-2 px-1 py-0.5 text-start text-xs", PRESS, item.id === active.id && "bg-muted")}
                        >
                            <Badge>{t(`reviews.diagram.${item.kind}`)}</Badge>
                            <span className="min-w-0 truncate">
                                {block.actors[item.actor]?.label} <ArrowDown className="inline size-3 -rotate-90" aria-hidden />{" "}
                                {item.label ?? `${item.collection}${item.field ? `.${item.field}` : ""}`}
                                {item.detail ? ` - ${item.detail}` : ""}
                            </span>
                        </button>
                    </li>
                ))}
            </ol>
            <SourceExcerpt anchor={active.source} />
        </div>
    );
}
