/**
 * What happened on a repository that automations can listen for and no agent
 * rule is about: a push to a branch, and one of the repository's own workflows
 * failing. Read from the webhook's body, which is untrusted. Pure.
 */

import { z } from "zod";

export interface RepoNews {
    readonly name: "code.pushed" | "code.workflow-failed";
    readonly title: string;
    readonly actor: string;
    readonly branch: string | null;
    readonly body: string;
}

const login = z.object({ login: z.string().nullish() }).nullish();
const push = z.object({
    ref: z.string(),
    deleted: z.boolean().nullish(),
    sender: login,
    head_commit: z.object({ message: z.string().nullish() }).nullish()
});
const workflow = z.object({
    action: z.string(),
    sender: login,
    repository: z.object({ full_name: z.string() }),
    workflow_run: z.object({
        name: z.string().nullish(),
        conclusion: z.string().nullish(),
        head_branch: z.string().nullish(),
        display_title: z.string().nullish(),
        head_repository: z.object({ full_name: z.string().nullish() }).nullish()
    })
});

export function repoNewsOf(event: string, payload: unknown): RepoNews | null {
    if (event === "push") {
        const read = push.safeParse(payload);
        if (!read.success || read.data.deleted || !read.data.ref.startsWith("refs/heads/"))
            return null;
        const message = read.data.head_commit?.message ?? "";
        const branch = read.data.ref.slice("refs/heads/".length);
        return {
            name: "code.pushed",
            title: message.split("\n")[0] || branch,
            actor: read.data.sender?.login ?? "",
            branch,
            body: message
        };
    }
    if (event === "workflow_run") {
        const read = workflow.safeParse(payload);
        if (!read.success || read.data.action !== "completed") return null;
        const run = read.data.workflow_run;
        if (run.conclusion !== "failure") return null;
        // A fork's run is somebody else's code and words.
        const head = run.head_repository?.full_name?.toLowerCase();
        if (head !== read.data.repository.full_name.toLowerCase()) return null;
        return {
            name: "code.workflow-failed",
            title: run.name || "workflow",
            actor: read.data.sender?.login ?? "",
            branch: run.head_branch ?? null,
            body: run.display_title ?? ""
        };
    }
    return null;
}
