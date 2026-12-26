/**
 * What an old review rule said to look at, for the one review the repository's
 * switch starts.
 *
 * Some of those rules live on as automations, where their words can be edited.
 * Their agent step starts no second review, so the words are read from the
 * published automation and given to the switch's review instead. The step asks
 * the same question here before standing aside: words this cannot see, behind a
 * step only a run can answer, are still worked on by the automation itself.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { isReviewRule } from "./review-rule";
import { AGENT_RULE_PREFIX } from "@/lib/agents/rule-prefix";

/** The most moved rules read for one repository. */
const MOVED_MAX = 50;

/** A repository event as an automation's trigger holds it. */
export interface RepoEvent {
    readonly name: core.CodeEventName;
    readonly payload: Readonly<Record<string, unknown>> & { readonly repoId: string };
}

/** The words of every review step the event reaches through conditions alone. */
export function reviewWordsIn(graph: core.AutomationGraph, event: RepoEvent): string[] {
    const trigger = core.CODE_EVENT_TRIGGERS[event.name];
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    const words = new Set<string>();
    for (const start of graph.nodes) {
        if (start.type !== "core.onEvent") continue;
        const listens = core.CORE_NODE_CONFIGS["core.onEvent"].safeParse(start.config);
        if (!listens.success || listens.data.name !== event.name) continue;
        const context = { trigger: { ...event, id: start.id } };
        const seen = new Set<string>();
        const queue = core.successors(graph, start.id, "next");
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            const node = nodes.get(id);
            if (!node || seen.has(id)) continue;
            seen.add(id);
            if (node.type === "core.if") {
                const config = core.CORE_NODE_CONFIGS["core.if"].safeParse(node.config);
                if (!config.success) continue;
                const held = core.checkCondition(config.data.condition, context);
                queue.push(...core.successors(graph, id, held ? "then" : "else"));
            } else if (node.type === "core.agentWork") {
                const config = core.CORE_NODE_CONFIGS["core.agentWork"].safeParse(node.config);
                if (!config.success) continue;
                const here = !config.data.repoId || config.data.repoId === event.payload.repoId;
                const said = config.data.instructions.trim();
                if (here && said && isReviewRule({ ...config.data, trigger })) words.add(said);
                queue.push(...core.successors(graph, id, "next"));
            }
        }
    }
    return [...words];
}

/** The words of the repository's review rules that became automations, as published now. */
export async function movedReviewWords(
    repo: { readonly id: string; readonly ownerId: string },
    event: RepoEvent
): Promise<string[]> {
    const moved = await prisma.agentAutomation.findMany({
        where: { repoId: repo.id, movedToId: { not: null } },
        orderBy: { id: "asc" },
        take: MOVED_MAX,
        select: { movedToId: true }
    });
    if (moved.length === 0) return [];
    const automations = await prisma.automation.findMany({
        where: {
            id: { in: moved.flatMap((row) => row.movedToId ?? []) },
            userId: repo.ownerId,
            enabled: true,
            legacyRef: { startsWith: AGENT_RULE_PREFIX }
        },
        orderBy: { id: "asc" },
        select: { publishedVersionId: true }
    });
    const { loadGraphs } = await import("@/lib/automations/engine");
    const graphs = await loadGraphs(automations.flatMap((row) => row.publishedVersionId ?? []));
    return [...new Set([...graphs.values()].flatMap((graph) => reviewWordsIn(graph, event)))];
}
