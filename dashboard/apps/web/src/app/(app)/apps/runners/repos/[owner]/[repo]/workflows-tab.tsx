"use client";

/** A repository's workflows: each one's jobs on the canvas, and its runs. */

import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import Link from "next/link";
import { useState } from "react";
import { readPoll } from "@/lib/poll-fetch";
import { WorkflowTools } from "@/app/(app)/apps/runners/workflow-tools";
import { GraphBoard } from "@/app/(app)/apps/runners/graph-board";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import { List, Pin, PinOff } from "lucide-react";
import { Badge, Button, cn } from "@polaris/ui";
import { pinWorkflowAction } from "@/app/(app)/apps/runners/manage-actions";
import type { PinnableWorkflow } from "@/app/(app)/apps/runners/reads";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { WorkflowGraph } from "@/lib/runners/workflow-graph";
import type { Read } from "@/lib/runners/actions-api";

export function WorkflowsTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const workflows = useLive<PinnableWorkflow[]>(
        `workflows:${repo}`,
        (signal) => readPoll<Read<PinnableWorkflow[]>>("/api/runners/workflows", { repo }, signal),
        () => null
    );
    const [chosen, setChosen] = useState<number | null>(null);
    const selected = workflows.data?.find((entry) => entry.id === chosen) ?? workflows.data?.[0];

    const pin = async (workflow: PinnableWorkflow) => {
        await pinWorkflowAction({ repo, workflow: workflow.id, pinned: !workflow.pinned });
        workflows.refresh();
    };

    if (!workflows.data) {
        return workflows.problem ? <ProblemNote problem={workflows.problem} /> : <RowsWaiting />;
    }
    if (!selected) return <p className="text-sm text-muted-foreground">{t("view.list.noWorkflows")}</p>;

    return (
        <div className="grid gap-3 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <ul className="flex max-h-[28rem] flex-col gap-1 overflow-y-auto overscroll-contain">
                {workflows.data.map((workflow) => (
                    <li key={workflow.id} className="flex items-center gap-1">
                        <button
                            type="button"
                            aria-current={workflow.id === selected.id}
                            onClick={() => setChosen(workflow.id)}
                            className={cn(
                                "flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1 text-start hover:bg-muted",
                                workflow.id === selected.id && "bg-muted"
                            )}
                        >
                            <span className="w-full truncate text-sm" title={workflow.name}>
                                {workflow.name}
                            </span>
                            <span className="w-full truncate font-mono text-xs text-muted-foreground">{workflow.path}</span>
                            <Badge variant="neutral">{t(workflow.active ? "view.list.on" : "view.list.off")}</Badge>
                        </button>
                        <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-pressed={workflow.pinned}
                            aria-label={t(workflow.pinned ? "view.list.unpin" : "view.list.pin")}
                            title={t(workflow.pinned ? "view.list.unpin" : "view.list.pin")}
                            onClick={() => void pin(workflow)}
                        >
                            {workflow.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                        </Button>
                        <Button asChild size="icon-sm" variant="ghost">
                            <Link
                                href={`/apps/runners/repos/${repo}?tab=runs&workflow=${workflow.id}`}
                                aria-label={t("view.list.seeRuns")}
                                title={t("view.list.seeRuns")}
                            >
                                <List className="size-4" />
                            </Link>
                        </Button>
                    </li>
                ))}
            </ul>
            <div className="flex min-w-0 flex-col gap-2">
                <WorkflowTools key={selected.id} repo={repo} workflow={selected} changed={workflows.refresh} />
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
        return graph.problem ? <ProblemNote problem={graph.problem} /> : <RowsWaiting rows={2} />;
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
