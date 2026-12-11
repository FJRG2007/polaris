"use client";

/**
 * A layout Polar drew with `render_ui` (`lib/polar/ui-tree.ts`), drawn with
 * Polaris's own components. The tree is read again here, so a stored or
 * half-streamed one draws whatever of it is complete and valid, and nothing
 * else. Text is always text. A button or a form sends its action back into the
 * chat through `onAction`; with none (a shared transcript, a turn still
 * running) they are shown disabled.
 */

import { useMemo, useState } from "react";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MessageAction } from "@/components/polar/elements/message";
import { VisualChart } from "@/components/polar/visuals/visual-chart";
import { VisualViewBody } from "@/components/polar/visuals/visual-view";
import { actionMessage, readUiTree, uiTreeMarkdown, type UiAction, type UiNode } from "@/lib/polar/ui-tree";
import { Badge, Button, CopyIcon, Input, ProgressBar, Select, SERIES_COLORS, cn, useCopied } from "@polaris/ui";

type Send = ((text: string) => void) | undefined;

const BADGE_TONES = { ok: "success", warn: "warning", bad: "danger", info: "primary" } as const;

export function UiTreeView({ input, onAction }: { input: unknown; onAction?: (text: string) => void }) {
    const t = useTranslations("polar");
    const tree = useMemo(() => readUiTree(input), [input]);
    const { copied, copy } = useCopied();
    if (!tree) return null;
    return (
        <div className="group/ui relative flex w-full min-w-0 max-w-full flex-col gap-2">
            <div className="flex min-w-0 flex-col gap-2">
                {tree.n.map((node, index) => (
                    <Node key={index} node={node} send={onAction} />
                ))}
            </div>
            <div className="flex justify-end">
                <MessageAction
                    label={copied ? t("visual.copied") : t("visual.copy")}
                    onClick={() => void copy(uiTreeMarkdown(tree))}
                >
                    <CopyIcon copied={copied} />
                </MessageAction>
            </div>
        </div>
    );
}

function Children({ nodes, send }: { nodes: readonly UiNode[]; send: Send }) {
    return (
        <>
            {nodes.map((node, index) => (
                <Node key={index} node={node} send={send} />
            ))}
        </>
    );
}

function Node({ node, send }: { node: UiNode; send: Send }) {
    switch (node.t) {
        case "card":
            return (
                <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
                    {node.title ? (
                        <h4 className="min-w-0 break-words text-sm font-medium text-foreground">{node.title}</h4>
                    ) : null}
                    <Children nodes={node.c} send={send} />
                </section>
            );
        case "row":
            return (
                <div className="flex min-w-0 flex-wrap items-start gap-2 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:basis-48">
                    <Children nodes={node.c} send={send} />
                </div>
            );
        case "col":
            return (
                <div className="flex min-w-0 flex-col gap-2">
                    <Children nodes={node.c} send={send} />
                </div>
            );
        case "title":
            return <h4 className="min-w-0 break-words text-base font-semibold text-foreground">{node.v}</h4>;
        case "text":
            return <p className="min-w-0 whitespace-pre-wrap break-words text-sm text-foreground">{node.v}</p>;
        case "caption":
            return <p className="min-w-0 break-words text-xs text-muted-foreground">{node.v}</p>;
        case "badge":
            return (
                <span className="flex min-w-0">
                    <Badge variant={node.tone ? BADGE_TONES[node.tone] : "neutral"} className="max-w-full truncate" title={node.v}>
                        {node.v}
                    </Badge>
                </span>
            );
        case "divider":
            return <hr className="border-border" />;
        case "image":
            return (
                // An address the model gave: no referrer leaves with it.
                <img
                    src={node.src}
                    alt={node.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="max-h-80 max-w-full rounded-md border border-border object-contain"
                />
            );
        case "li":
        case "list":
            return <List items={node.t === "list" ? node.c : [node]} />;
        case "table":
            return (
                <VisualViewBody
                    label={node.cols.join(", ")}
                    view={{ kind: "table", columns: node.cols.map((label) => ({ label })), rows: node.rows }}
                />
            );
        case "chart":
            return node.k === "pie" ? (
                <Pie labels={node.x} values={node.s[0]?.v ?? []} unit={node.u} />
            ) : (
                <VisualChart
                    label={node.s.map((series) => series.n).join(", ")}
                    view={{
                        kind: "chart",
                        type: node.k,
                        categories: node.x,
                        series: node.s.map((series) => ({
                            label: series.n,
                            values: node.x.map((_, index) => series.v[index] ?? null)
                        })),
                        ...(node.u ? { unit: node.u } : {})
                    }}
                />
            );
        case "kv":
            return (
                <dl className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                    {node.items.map(([label, value], index) => (
                        <div key={index} className="contents">
                            <dt className="min-w-0 truncate text-muted-foreground" title={label}>
                                {label}
                            </dt>
                            <dd className="min-w-0 break-words text-foreground">{String(value)}</dd>
                        </div>
                    ))}
                </dl>
            );
        case "progress":
            return (
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate" title={node.l}>
                            {node.l ?? ""}
                        </span>
                        <span className="shrink-0 tabular-nums">{Math.round(node.v)}%</span>
                    </div>
                    <ProgressBar value={node.v} />
                </div>
            );
        case "button":
            return (
                <span className="flex min-w-0">
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="max-w-full"
                        disabled={!send}
                        onClick={() => send?.(actionMessage(node.a))}
                    >
                        <span className="min-w-0 truncate" title={node.l}>{node.l}</span>
                    </Button>
                </span>
            );
        case "form":
            return <Form fields={node.c} submit={node.submit} action={node.a} send={send} />;
        case "select":
        case "input":
            return <Form fields={[node]} send={undefined} />;
        case "code":
            return (
                <div
                    className="min-w-0 overflow-x-auto overscroll-contain whitespace-pre rounded-md border border-border bg-muted/50 p-2 font-mono text-xs text-foreground"
                    translate="no"
                >
                    {node.v}
                </div>
            );
        default:
            return null;
    }
}

function List({ items }: { items: readonly Extract<UiNode, { t: "li" }>[] }) {
    return (
        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
            {items.map((item, index) => (
                <li key={index} className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 px-3 py-2">
                    <div className="flex min-w-0 flex-1 basis-48 flex-col">
                        <span className="min-w-0 break-words text-sm text-foreground">{item.v}</span>
                        {item.d ? <span className="min-w-0 break-words text-xs text-muted-foreground">{item.d}</span> : null}
                    </div>
                    {item.b ? (
                        <Badge
                            variant={item.tone ? BADGE_TONES[item.tone] : "neutral"}
                            className="max-w-full shrink-0 truncate"
                            title={item.b}
                        >
                            {item.b}
                        </Badge>
                    ) : null}
                </li>
            ))}
        </ul>
    );
}

function Form({
    fields,
    submit,
    action,
    send
}: {
    fields: readonly Extract<UiNode, { t: "select" | "input" }>[];
    submit?: string;
    action?: UiAction;
    send: Send;
}) {
    const [values, setValues] = useState<Record<string, string>>(() =>
        Object.fromEntries(fields.map((field) => [field.id, field.v ?? (field.t === "select" ? (field.o[0] ?? "") : "")]))
    );
    const set = (id: string, value: string) => setValues((current) => ({ ...current, [id]: value }));
    return (
        <form
            className="flex min-w-0 flex-col gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (send && action) send(actionMessage(action, values, fields));
            }}
        >
            {fields.map((field) => (
                <label key={field.id} className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate" title={field.l}>
                        {field.l}
                    </span>
                    {field.t === "select" ? (
                        <Select
                            aria-label={field.l}
                            value={values[field.id] ?? ""}
                            onValueChange={(value) => set(field.id, value)}
                            options={field.o.map((option) => ({ value: option, label: option }))}
                        />
                    ) : (
                        <Input
                            value={values[field.id] ?? ""}
                            placeholder={field.ph}
                            maxLength={500}
                            onChange={(event) => set(field.id, event.target.value)}
                        />
                    )}
                </label>
            ))}
            {submit && action ? (
                <span className="flex min-w-0">
                    <Button type="submit" size="sm" className="max-w-full" disabled={!send}>
                        <span className="min-w-0 truncate" title={submit}>{submit}</span>
                    </Button>
                </span>
            ) : null}
        </form>
    );
}

/** A share of a whole: a ring with a legend beside it. */
function Pie({ labels, values, unit }: { labels: readonly string[]; values: readonly (number | null)[]; unit?: string }) {
    const { numberLocale } = useDisplayFormat();
    const shares = labels.map((label, index) => ({ label, value: Math.max(0, values[index] ?? 0) }));
    const total = shares.reduce((sum, share) => sum + share.value, 0);
    const radius = 15.915;
    let offset = 0;
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-4">
            <svg viewBox="0 0 42 42" className="size-32 shrink-0 -rotate-90" role="img" aria-label={labels.join(", ")}>
                {total > 0
                    ? shares.map((share, index) => {
                          const length = (share.value / total) * 100;
                          const ring = (
                              <circle
                                  key={index}
                                  cx="21"
                                  cy="21"
                                  r={radius}
                                  fill="none"
                                  strokeWidth="6"
                                  stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                                  strokeDasharray={`${length} ${100 - length}`}
                                  strokeDashoffset={-offset}
                              />
                          );
                          offset += length;
                          return ring;
                      })
                    : null}
            </svg>
            <ul className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                {shares.map((share, index) => (
                    <li key={index} className="flex min-w-0 items-center gap-2">
                        <span
                            className="size-2.5 shrink-0 rounded-full"
                            style={{ background: SERIES_COLORS[index % SERIES_COLORS.length] }}
                            aria-hidden
                        />
                        <span className={cn("min-w-0 flex-1 truncate text-foreground")} title={share.label}>
                            {share.label}
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                            {new Intl.NumberFormat(numberLocale).format(share.value)}
                            {unit ? ` ${unit}` : ""}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
