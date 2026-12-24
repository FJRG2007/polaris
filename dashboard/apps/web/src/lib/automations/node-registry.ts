/**
 * Every node type the engine can run: core's, then each installed app's
 * through `AppExtension.automationNodes`. Core never imports app code; an app
 * that is not installed contributes nothing, and a run that reaches one of its
 * nodes is refused with "appMissing" rather than failing.
 */

import * as core from "@polaris/core";
import type { ServerNode } from "./types";
import { HTTP_SERVER_NODES } from "./nodes/http-node";
import { codeNode } from "./nodes/code-node";
import { redeployNode } from "./nodes/deploy-node";
import { alertNode, alertNotifyNode } from "./nodes/alert-node";
import { agentWorkNode } from "./nodes/agent-node";
import { askAgentNode } from "./nodes/ask-agent-node";
import { CORE_SERVER_NODES } from "./nodes/core-nodes";
import { POLAR_SERVER_NODES } from "./nodes/polar-nodes";
import { appAutomationNodes } from "@/lib/app-extensions/registry";
import { packageNode } from "./packages/package-node";
import { pinnedPackageAction } from "./packages/registry";

const CORE = new Map<string, ServerNode>(
    [
        ...CORE_SERVER_NODES,
        ...HTTP_SERVER_NODES,
        redeployNode as ServerNode,
        alertNode as ServerNode,
        alertNotifyNode as ServerNode,
        agentWorkNode as ServerNode,
        askAgentNode as ServerNode,
        codeNode as ServerNode,
        packageNode as ServerNode,
        ...(POLAR_SERVER_NODES as ServerNode[])
    ].map((node) => [node.type, node])
);

export async function serverNode(type: string): Promise<ServerNode | null> {
    const own = CORE.get(type);
    if (own) return own;
    const contributed = await appAutomationNodes().catch(() => []);
    return contributed.find((node) => node.type === type) ?? null;
}

export function coreServerNodeTypes(): string[] {
    return [...CORE.keys()];
}

/**
 * `core.graphProblems`, with every app node's config checked by its app's own
 * schema as core's are. An app that is not installed checks nothing: its node
 * is refused with "appMissing" when a run reaches it.
 */
export async function graphProblems(
    graph: core.AutomationGraph,
    options: { forPublish?: boolean } = {}
): Promise<core.GraphProblem[]> {
    return [
        ...core.graphProblems(graph, options),
        ...(await appConfigProblems(graph)),
        ...packageProblems(graph)
    ];
}

/**
 * `core.automationIssues` with app nodes' configs checked as `graphProblems`
 * checks them: what the editor shows, graded, for one automation.
 */
export async function automationIssues(
    graph: core.AutomationGraph,
    options: { automationId?: string; forPublish?: boolean } = {}
): Promise<core.AutomationIssue[]> {
    return core.automationIssues(graph, {
        ...options,
        extraProblems: [...(await appConfigProblems(graph)), ...packageProblems(graph)]
    });
}

async function appConfigProblems(graph: core.AutomationGraph): Promise<core.GraphProblem[]> {
    const problems: core.GraphProblem[] = [];
    const apps = graph.nodes.filter((node) => !core.isCoreNodeType(node.type));
    if (apps.length === 0) return problems;
    const contributed = await appAutomationNodes().catch(() => []);
    const byType = new Map(contributed.map((node) => [node.type, node]));
    for (const node of apps) {
        const parsed = byType.get(node.type)?.config.safeParse(node.config);
        if (parsed && !parsed.success)
            problems.push({
                code: "badConfig",
                node: node.id,
                issue: parsed.error.issues[0]?.message ?? "invalid"
            });
    }
    return problems;
}

/**
 * Package steps checked against the action version they name: one whose
 * package or version this server does not have, one whose settings do not
 * match that version's fields, and one that needs a connection and names none.
 */
export function packageProblems(graph: core.AutomationGraph): core.GraphProblem[] {
    const problems: core.GraphProblem[] = [];
    for (const node of graph.nodes) {
        if (node.type !== "core.package") continue;
        const config = core.CORE_NODE_CONFIGS["core.package"].safeParse(node.config);
        if (!config.success) continue;
        const found = pinnedPackageAction(config.data.package, config.data.action, config.data.version);
        if (!found) {
            problems.push({ code: "badConfig", node: node.id, issue: "packageMissing" });
            continue;
        }
        const input = core.packageInputSchema(found.action).safeParse(config.data.input);
        if (!input.success)
            problems.push({ code: "badConfig", node: node.id, issue: String(input.error.issues[0]?.path[0] ?? "invalid") });
        else if (found.manifest.auth.kind !== "none" && !config.data.connectionId)
            problems.push({ code: "badConfig", node: node.id, issue: "connectionRequired" });
    }
    return problems;
}
