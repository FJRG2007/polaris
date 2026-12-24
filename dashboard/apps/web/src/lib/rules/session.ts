/**
 * Rules held to a session: whether one tool call is refused, decided before it
 * runs. Fail-closed: a call that cannot be read, or rules that cannot be, is
 * refused.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { repoRules } from "@/lib/rules/enforce";
import { matching, within } from "@/lib/rules/evaluate";
import { ruleDenial } from "@/lib/agents/session-hooks";
import { branchMatches, type Rule } from "@polaris/core";

const callSchema = z.object({
    tool_name: z.string(),
    tool_input: z.record(z.unknown()).default({})
});

/** The tools that write a file, and where each names it. */
const WRITES: Readonly<Record<string, string>> = {
    Write: "file_path",
    Edit: "file_path",
    MultiEdit: "file_path",
    NotebookEdit: "notebook_path"
};

/** Every tail of a path, so a rule written against the repository holds for the
 *  absolute path a tool names, wherever the checkout is. */
function tails(path: string): string[] {
    const parts: string[] = [];
    for (const part of path.replace(/\\/g, "/").split("/")) {
        if (part === "..") parts.pop();
        else if (part && part !== ".") parts.push(part);
    }
    return parts.map((_, index) => parts.slice(index).join("/"));
}

/** The first rule this call breaks, or null. */
export function brokenBy(rules: readonly Rule[], tool: string, input: Record<string, unknown>): Rule | null {
    for (const rule of rules) {
        if (rule.kind === "tool" && rule.names.some((name) => branchMatches(name, tool))) return rule;
        if (rule.kind === "command" && typeof input.command === "string") {
            if (matching(rule.pattern, [input.command], Date.now() + 2_000).length) return rule;
        }
        if (rule.kind === "path" && rule.action === "block" && Object.hasOwn(WRITES, tool)) {
            const target = input[WRITES[tool]!];
            // A write that names no file cannot be checked.
            if (typeof target !== "string" || tails(target).some(within(rule.paths))) return rule;
        }
    }
    return null;
}

/** The hook's answer: `{}` lets the call through, anything else refuses it. */
export async function guardToolCall(sessionId: string, body: string): Promise<Record<string, unknown>> {
    try {
        const call = callSchema.parse(JSON.parse(body));
        const session = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { repo: { select: { repoFullName: true } } }
        });
        if (!session) throw new Error("no such session");
        const rules = session.repo ? ((await repoRules(session.repo.repoFullName)) ?? []) : [];
        const broken = brokenBy(rules, call.tool_name, call.tool_input);
        return broken ? ruleDenial(`Rule "${broken.name}": ${broken.message}`) : {};
    } catch (error) {
        console.error(`[rules] session ${sessionId}: could not check a call:`, error);
        return ruleDenial("Polaris could not check this call against the rules of the repository.");
    }
}
