import { describe, expect, it } from "vitest";
import { repoNewsOf } from "@/lib/agents/repo-news";

const run = (head: string) => ({
    action: "completed",
    repository: { full_name: "acme/shop" },
    workflow_run: { name: "CI", conclusion: "failure", head_repository: { full_name: head } }
});

describe("repository news for automations", () => {
    it("reads a push to a branch, not a tag or a deletion", () => {
        const push = { ref: "refs/heads/main", head_commit: { message: "Fix\n\nWhy" } };
        expect(repoNewsOf("push", push)?.title).toBe("Fix");
        expect(repoNewsOf("push", { ref: "refs/tags/v1" })).toBeNull();
        expect(repoNewsOf("push", { ...push, deleted: true })).toBeNull();
    });

    it("takes a failed workflow of the repository itself only", () => {
        expect(repoNewsOf("workflow_run", run("acme/shop"))?.name).toBe("code.workflow-failed");
        expect(repoNewsOf("workflow_run", run("stranger/shop"))).toBeNull();
    });
});
