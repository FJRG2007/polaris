"use client";

/** A repository's workflows: each one's jobs on the canvas, and its runs. */

import Link from "next/link";
import { useState } from "react";
import { readPoll } from "@/lib/poll-fetch";
import { GraphBoard } from "@/app/(app)/apps/runners/graph-board";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import { Badge, Button, Skeleton, cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { WorkflowGraph } from "@/lib/runners/workflow-graph";
import type { Read, WorkflowView } from "@/lib/runners/actions-api";

export function WorkflowsTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const workflows = useLive<WorkflowView[]>(
        `workflows:${repo}`,
        (signal) => readPoll<Read<WorkflowView[]>>("/api/runners/workflows", { repo }, signal),
        () => null
    );
    const [chosen, setChosen] = useState<number | null>(null);
    const selected = workflows.data?.find((entry) => entry.id === chosen) ?? workflows.data?.[0];

    if (!workflows.data) {
        return workflows.problem ? <ProblemNote problem={workflows.problem} /> : <Skeleton className="h-40 w-full" />;
    }
    if (!selected) return <p className="text-sm text-muted-foreground">{t("view.list.noWorkflows")}</p>;

    return (
        <div className="grid gap-3 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <ul className="flex max-h-[28rem] flex-col gap-1 overflow-y-auto">
                {workflows.data.map((workflow) => (
                    <li key={workflow.id}>
                        <button
                            type="button"
                            aria-current={workflow.id === selected.id}
                            onClick={() => setChosen(workflow.id)}
                            className={cn(
                                "flex w-full min-w-0 flex-col items-start rounded-md px-2 py-1 text-start hover:bg-muted",
                                workflow.id === selected.id && "bg-muted"
                            )}
                        >
                            <span className="w-full truncate text-sm" title={workflow.name}>
                                {workflow.name}
                            </span>
                            <span className="w-full truncate font-mono text-xs text-muted-foreground">{workflow.path}</span>
                            {workflow.active ? null : <Badge variant="neutral">{t("view.list.off")}</Badge>}
                        </button>
                    </li>
                ))}
            </ul>
            <div className="flex min-w-0 flex-col gap-2">
                <Button asChild size="sm" variant="ghost" className="self-start">
                    <Link href={`/apps/runners/repos/${repo}?tab=runs&workflow=${selected.id}`}>
                        {t("view.list.seeRuns")}
                    </Link>
                </Button>
                <FileGraph repo={repo} path={selected.path} />
            </div>
        </div>
    );
}

function FileGraph({ repo, path }: { repo: string; path: string }) {
    const t = useTranslations("runners");
    const graph = useLive<WorkflowGraph>(
        `graph:${repo}:${path}`,
        (signal) => readPoll<Read<WorkflowGraph>>("/api/runners/workflow-graph", { repo, path }, signal),
        () => null
    );
    if (!graph.data) {
        return graph.problem ? <ProblemNote problem={graph.problem} /> : <Skeleton className="h-[28rem] w-full" />;
    }
    if (graph.data.nodes.length === 0) return <p className="text-sm text-muted-foreground">{t("view.run.noJobs")}</p>;
    return (
        <GraphBoard
            graph={graph.data}
            renderNode={(node) => (
                <span className="truncate px-3 py-2 text-sm" title={node.label}>
                    {node.label}
                </span>
            )}
        />
    );
}
