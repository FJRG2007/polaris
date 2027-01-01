"use client";

/** The history of a session's checkout with its graph, read only when opened
 *  and again when the branch moves. Pressing a commit shows what it changed. */

import { useDisplayFormat } from "@/components/display-format";
import * as ui from "@polaris/ui";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import * as graph from "@/lib/polar/workbench/history-graph";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as checkout from "@/components/agents/sessions/checkout-client";

const LANE_PX = 10;
/** Lanes past this are drawn on the last one, so subjects keep their room. */
const LANES = 6;
const LINES = 3000;
const COLORS = [
    "text-primary",
    "text-success-ink",
    "text-warning-ink",
    "text-danger-ink",
    "text-muted-foreground"
];

const xOf = (lane: number) => Math.min(lane, LANES - 1) * LANE_PX + LANE_PX / 2;

function Lines({ row, width }: { row: graph.GraphRow; width: number }) {
    const line = (key: string, lane: number, x1: number, y1: number, x2: number, y2: number) => (
        <line
            key={key}
            className={COLORS[lane % COLORS.length]}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke="currentColor"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
        />
    );
    return (
        <span className="relative h-full shrink-0" style={{ width }} aria-hidden>
            <svg
                className="absolute inset-0 h-full w-full"
                viewBox={`0 0 ${width} 24`}
                preserveAspectRatio="none"
            >
                {row.through.map((lane) => line(`t${lane}`, lane, xOf(lane), 0, xOf(lane), 24))}
                {row.into.map((lane) => line(`i${lane}`, lane, xOf(lane), 0, xOf(row.lane), 12))}
                {row.out.map((lane) => line(`o${lane}`, lane, xOf(row.lane), 12, xOf(lane), 24))}
            </svg>
            <span
                className={ui.cn(
                    "absolute top-1/2 size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-current",
                    COLORS[row.lane % COLORS.length]
                )}
                style={{ left: xOf(row.lane) }}
            />
        </span>
    );
}

export function History({ sessionId, head }: { sessionId: string; head: string }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [commits, setCommits] = useState<readonly graph.Commit[] | null>(null);
    const [more, setMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [shown, setShown] = useState<graph.Commit | null>(null);

    const read = async (skip: number, signal?: AbortSignal) => {
        setLoading(true);
        setProblem(null);
        const answer = await checkout
            .history(sessionId, skip, signal)
            .catch(() => ({ ok: false as const, problem: "offline" as const }));
        if (signal?.aborted) return;
        setLoading(false);
        if (!answer.ok) return setProblem(t(`bench.problem.${answer.problem}`));
        setCommits((now) => (skip && now ? [...now, ...answer.commits] : answer.commits));
        setMore(answer.more);
    };
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        void read(0, controller.signal);
        return () => controller.abort();
        // Read again when the branch moves, not on every draw.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, sessionId, head]);

    const rows = useMemo(() => graph.graphRows(commits ?? []), [commits]);
    const width =
        Math.min(
            LANES,
            rows.reduce((most, row) => Math.max(most, row.lane, ...row.out, ...row.through), 0) + 1
        ) * LANE_PX;
    return (
        <section className="pb-1">
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="flex h-7 w-full items-center gap-1 rounded px-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring max-sm:h-11"
            >
                <ChevronRight
                    className={ui.cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
                />
                <span className="min-w-0 truncate">{t("bench.history.title")}</span>
            </button>
            {!open ? null : (
                <>
                    {problem ? (
                        <p role="alert" className="px-2 py-1 text-xs text-danger-ink">
                            {problem}
                        </p>
                    ) : null}
                    {!commits && loading ? (
                        <div className="space-y-1.5 px-2" aria-busy>
                            {[80, 55, 70].map((each) => (
                                <ui.Skeleton
                                    key={each}
                                    className="h-4"
                                    style={{ width: `${each}%` }}
                                />
                            ))}
                        </div>
                    ) : null}
                    {commits && commits.length === 0 ? (
                        <p className="px-2 py-1 text-xs text-muted-foreground">
                            {t("bench.history.empty")}
                        </p>
                    ) : null}
                    <ul>
                        {commits?.map((commit, index) => (
                            <li key={commit.hash}>
                                <button
                                    type="button"
                                    title={`${commit.subject}\n${commit.author}, ${display.dateTime(commit.at * 1000)}`}
                                    onClick={() => setShown(commit)}
                                    className="flex h-6 w-full items-center gap-1.5 rounded-md pe-1 ps-2 text-start text-[0.8125rem] hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-10"
                                >
                                    <Lines row={rows[index]!} width={width} />
                                    {commit.refs.slice(0, 2).map((ref) => (
                                        <span
                                            key={ref}
                                            className="max-w-24 shrink-0 truncate rounded bg-muted px-1 text-[0.625rem] text-muted-foreground"
                                        >
                                            {ref.replace(/^tag: /, "")}
                                        </span>
                                    ))}
                                    <span className="min-w-0 flex-1 truncate">
                                        {commit.subject}
                                    </span>
                                    <span className="shrink-0 font-mono text-[0.6875rem] text-muted-foreground">
                                        {commit.hash}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {more ? (
                        <button
                            type="button"
                            disabled={loading}
                            onClick={() => void read(commits?.length ?? 0)}
                            className="w-full rounded-md py-1 ps-2 text-start text-[0.6875rem] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
                        >
                            {t("bench.history.older")}
                        </button>
                    ) : null}
                </>
            )}
            <CommitDialog sessionId={sessionId} commit={shown} onClose={() => setShown(null)} />
        </section>
    );
}

function CommitDialog({
    sessionId,
    commit,
    onClose
}: {
    sessionId: string;
    commit: graph.Commit | null;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const hash = commit?.hash;
    useEffect(() => {
        setText(null);
        setProblem(null);
        if (!hash) return;
        const controller = new AbortController();
        void checkout
            .showCommit(sessionId, hash, controller.signal)
            .catch(() => ({ ok: false as const, problem: "offline" as const }))
            .then((answer) => {
                if (controller.signal.aborted) return;
                if (answer.ok) setText(answer.text);
                else setProblem(t(`bench.problem.${answer.problem}`));
            });
        return () => controller.abort();
    }, [hash, sessionId, t]);
    const lines = text?.split("\n");
    return (
        <ui.Dialog open={commit !== null} onOpenChange={(next) => (next ? null : onClose())}>
            <ui.DialogContent className="max-w-4xl">
                <ui.DialogHeader>
                    <ui.DialogTitle className="min-w-0 break-words">
                        {commit?.subject}
                    </ui.DialogTitle>
                </ui.DialogHeader>
                {problem ? (
                    <p role="alert" className="text-sm text-danger-ink">
                        {problem}
                    </p>
                ) : !lines ? (
                    <ui.Skeleton className="h-40 w-full" />
                ) : (
                    <pre className="max-h-[70vh] min-w-0 overflow-auto overscroll-contain rounded-md bg-muted p-3 font-mono text-xs">
                        {lines.slice(0, LINES).map((line, index) => (
                            <div
                                key={index}
                                className={
                                    line.startsWith("+")
                                        ? "text-success-ink"
                                        : line.startsWith("-")
                                          ? "text-danger-ink"
                                          : line.startsWith("@@")
                                            ? "text-muted-foreground"
                                            : undefined
                                }
                            >
                                {line || " "}
                            </div>
                        ))}
                        {lines.length > LINES ? <div>...</div> : null}
                    </pre>
                )}
            </ui.DialogContent>
        </ui.Dialog>
    );
}
