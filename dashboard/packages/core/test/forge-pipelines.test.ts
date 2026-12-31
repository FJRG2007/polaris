import { describe, expect, it } from "vitest";
import { readForgeDelivery } from "../src/forge-events.js";
import * as forges from "../src/forge-pipelines.js";

const SHA = "a".repeat(40);
const sender = { login: "dev", id: 7 };

const hubPull = (action: string, extra: Record<string, unknown> = {}) => ({
    action,
    number: 4,
    sender,
    pull_request: {
        draft: false,
        merged: false,
        labels: [],
        base: { ref: "main", repo: { full_name: "me/app" } },
        head: { ref: "feature", sha: SHA, repo: { full_name: "me/app" } },
        ...extra
    }
});

const read = (kind: forges.ForgeKind, event: string, payload: unknown): forges.ForgeEvent[] =>
    readForgeDelivery(kind, { event, payload });

/** Which triggers each delivery starts, over the whole list. */
const started = (event: forges.ForgeEvent | undefined): forges.ForgeTriggerType[] =>
    event
        ? forges.FORGE_TRIGGERS.filter(
              (type) => forges.matchTrigger([forges.forgeTriggerSchema.parse({ type })], event, "main") !== null
          )
        : [];

const push = (ref: string, after = SHA) => ({ ref, after, sender, commits: [] });

describe("forge triggers", () => {
    it("starts the push triggers for a branch, the default branch and a tag", () => {
        expect(started(read("github", "push", push("refs/heads/x"))[0])).toEqual(["all-pushes"]);
        expect(started(read("github", "push", push("refs/heads/main"))[0])).toEqual([
            "all-pushes",
            "default-branch-pushes",
            "pr-default-tags"
        ]);
        expect(started(read("github", "push", push("refs/tags/v1"))[0])).toEqual([
            "tag-pushes",
            "pr-default-tags"
        ]);
    });

    it("ignores a deleted ref and a ref git would read as an option", () => {
        expect(read("github", "push", push("refs/heads/x", "0".repeat(40)))).toEqual([]);
        expect(read("github", "push", push("refs/heads/--upload-pack=x"))).toEqual([]);
    });

    it.each([
        ["opened", {}, ["pr-default-tags", "pr-opened", "pr-opened-non-draft"]],
        ["opened", { draft: true }, ["pr-default-tags", "pr-opened"]],
        ["synchronize", {}, ["pr-default-tags", "pr-non-draft-pushes"]],
        ["synchronize", { draft: true }, ["pr-default-tags"]],
        ["closed", { merged: true }, ["pr-merged", "pr-closed"]],
        ["closed", {}, ["pr-closed"]],
        ["ready_for_review", {}, ["pr-ready"]]
    ])("maps a pull request %s %o", (action, extra, expected) => {
        expect(started(read("github", "pull_request", hubPull(action, extra))[0])).toEqual(expected);
    });

    it("matches the label and the comment only on the configured words", () => {
        const [labeled] = read("github", "pull_request", {
            ...hubPull("labeled"),
            label: { name: "run-ci" }
        });
        expect(started(labeled)).toEqual(["pr-label"]);
        const comment = (body: string) => ({
            action: "created",
            issue: { number: 4, pull_request: {} },
            comment: { id: 1, body },
            sender
        });
        const [said] = read("github", "issue_comment", comment(" run-ci \n"));
        expect(started(said)).toEqual(["pr-comment"]);
        expect(started(read("github", "issue_comment", comment("please run-ci"))[0])).toEqual([]);
        const custom = forges.forgeTriggerSchema.parse({ type: "pr-comment", phrase: "/go" });
        expect(forges.matchTrigger([custom], said as forges.ForgeEvent, "main")).toBeNull();
    });

    it("reads a merge queue", () => {
        const [queued] = read("github", "merge_group", {
            action: "checks_requested",
            sender,
            merge_group: {
                head_sha: SHA,
                head_ref: "refs/heads/gh-readonly-queue/main/pr-1",
                base_ref: "refs/heads/main"
            }
        });
        expect(started(queued)).toEqual(["merge-queue"]);
    });

    it("applies branch and path filters, running when the files are unknown", () => {
        const trigger = forges.forgeTriggerSchema.parse({
            type: "all-pushes",
            ignoreBranches: ["wip/**"],
            paths: ["src/**"]
        });
        const event = (branch: string, files: string[] | null): forges.ForgeEvent => ({
            kind: "push",
            ref: { type: "branch", name: branch },
            sha: SHA,
            files,
            actor: "dev"
        });
        expect(forges.matchTrigger([trigger], event("main", ["src/a/b.ts"]), "main")).toBe(trigger);
        expect(forges.matchTrigger([trigger], event("main", ["docs/a.md"]), "main")).toBeNull();
        expect(forges.matchTrigger([trigger], event("wip/a/b", ["src/a.ts"]), "main")).toBeNull();
        expect(forges.matchTrigger([trigger], event("main", null), "main")).toBe(trigger);
    });

    it("globs without letting a star cross a slash", () => {
        expect(forges.globMatches("release/*", "release/1.0")).toBe(true);
        expect(forges.globMatches("release/*", "release/1/0")).toBe(false);
        expect(forges.globMatches("**/*.md", "a.md")).toBe(true);
        expect(forges.globMatches("v1.*", "v1x0")).toBe(false);
    });
});

describe("other forges", () => {
    const merge = (attributes: Record<string, unknown>, changes = {}) => ({
        user: { id: 3, username: "dev" },
        object_attributes: {
            iid: 9,
            source_project_id: 1,
            target_project_id: 1,
            source_branch: "feature",
            target_branch: "main",
            last_commit: { id: SHA },
            ...attributes
        },
        changes
    });

    it("reads a GitLab update that pushes, leaves draft and adds a label", () => {
        const events = read(
            "gitlab",
            "Merge Request Hook",
            merge(
                { action: "update", oldrev: SHA, draft: false },
                {
                    draft: { previous: true, current: false },
                    labels: { previous: [], current: [{ title: "run-ci" }] }
                }
            )
        );
        expect(events.flatMap(started)).toEqual([
            "pr-default-tags",
            "pr-non-draft-pushes",
            "pr-ready",
            "pr-label"
        ]);
    });

    it("marks a merge request from another project as a fork", () => {
        const forked = merge({ action: "open", source_project_id: 2 });
        expect(read("gitlab", "Merge Request Hook", forked)[0]).toMatchObject({ fork: true });
    });

    it("reads a Gitea tag, synchronize and label update", () => {
        const tag = { ref: "v2", ref_type: "tag", sha: SHA, sender };
        expect(read("gitea", "create", tag).flatMap(started)).toContain("tag-pushes");
        expect(read("forgejo", "pull_request", hubPull("synchronized"))[0]).toMatchObject({
            action: "pushed"
        });
        const update = hubPull("label_updated", { labels: [{ name: "run-ci" }] });
        expect(started(read("gitea", "pull_request", update)[0])).toEqual(["pr-label"]);
    });

    it("reads Bitbucket pushes and fork pull requests", () => {
        const actor = { uuid: "{u}", display_name: "Dev" };
        const next = { type: "branch", name: "main", target: { hash: SHA } };
        const changes = [{ new: next }, { new: null }];
        expect(read("bitbucket", "repo:push", { actor, push: { changes } })).toHaveLength(1);
        const side = (full: string) => ({
            branch: { name: "main" },
            commit: { hash: SHA.slice(0, 12) },
            repository: { full_name: full }
        });
        const pullrequest = { id: 1, source: side("other/app"), destination: side("me/app") };
        expect(read("bitbucket", "pullrequest:created", { actor, pullrequest })[0]).toMatchObject({
            fork: true,
            action: "opened"
        });
    });

    it("offers no trigger a forge cannot deliver", () => {
        expect(forges.forgeTriggers("github")).toHaveLength(forges.FORGE_TRIGGERS.length);
        expect(forges.forgeTriggers("bitbucket")).not.toContain("pr-label");
        expect(forges.forgeTriggers("gitea")).not.toContain("merge-queue");
    });
});

describe("fork trust and addresses", () => {
    it("never gives fork code a secret", () => {
        const trust = (fork: boolean, allowForks: boolean, approvedByMaintainer: boolean) =>
            forges.forgeTrust({ fork, allowForks, approvedByMaintainer });
        expect(trust(true, false, false)).toEqual({ run: false, secrets: false });
        expect(trust(true, false, true)).toEqual({ run: true, secrets: false });
        expect(trust(true, true, true).secrets).toBe(false);
        expect(trust(false, false, false).secrets).toBe(true);
    });

    it("stores one form of a forge address and refuses the unsafe ones", () => {
        expect(forges.normalizeForgeUrl(" git.example.com/ ")).toBe("https://git.example.com");
        expect(forges.normalizeForgeUrl("http://192.168.0.4:3000/forge/")).toBe(
            "http://192.168.0.4:3000/forge"
        );
        expect(forges.normalizeForgeUrl("https://user:pw@example.com")).toBeNull();
        expect(forges.normalizeForgeUrl("file:///etc/passwd")).toBeNull();
        expect(forges.normalizeForgeUrl("http://169.254.169.254/")).toBeNull();
    });
});

describe("workflow inspection", () => {
    it("names what will not run and collects the labels", () => {
        const jobs = {
            a: { "runs-on": "ubuntu-latest", services: {}, steps: [{ uses: "docker://alpine" }] },
            b: { "runs-on": ["self-hosted", "windows-latest"], steps: [] }
        };
        expect(forges.inspectWorkflow({ permissions: { "id-token": "write" }, jobs })).toEqual({
            gaps: ["services", "container-action", "non-linux", "permissions", "oidc"],
            labels: ["ubuntu-latest", "self-hosted"]
        });
        expect(forges.inspectWorkflow("nonsense").gaps).toEqual(["unreadable"]);
    });
});
