/** What may be typed for a trusted repository, and the pipeline file made from it. */

import { parse } from "yaml";
import { expect, it } from "vitest";
import { workflowFor } from "@/lib/deploy/ci/workflow";
import { ciIssuer, ciRepository, ciRuleSchema } from "@/lib/deploy/ci/rule";

const PROJECT = "0190a1b2-0000-7000-8000-000000000001";
const GITHUB = "https://github.com";

it.each([
    ["github", "Acme/Shop", "", { base: GITHUB, repository: "acme/shop" }],
    ["github", "https://github.com/acme/shop/tree/main/src", "", { base: GITHUB, repository: "acme/shop" }],
    ["github", "www.github.com/acme/shop.git", "", { base: GITHUB, repository: "acme/shop" }],
    ["github", "git@github.com:acme/shop.git", "", { base: GITHUB, repository: "acme/shop" }],
    ["github", "acme/shop", "ghe.example.com", { base: "https://ghe.example.com", repository: "acme/shop" }],
    ["gitlab", "group/sub/app", "", { base: "https://gitlab.com", repository: "group/sub/app" }],
    [
        "gitlab",
        "https://git.example.com/group/app/-/tree/main",
        "",
        { base: "https://git.example.com", repository: "group/app" }
    ],
    [
        "gitlab",
        "https://example.com/gitlab/group/app",
        "https://example.com/gitlab/",
        { base: "https://example.com/gitlab", repository: "group/app" }
    ],
    // Whose keys decide who may deploy are never read over plain HTTP.
    ["gitlab", "http://git.home/group/app", "", null],
    ["gitlab", "group/app", "http://192.168.1.4", null],
    ["github", "shop", "", null],
    ["github", "acme/..", "", null],
    ["github", "acme/sh op", "", null]
] as const)("reads %s %s", (provider, typed, address, found) => {
    expect(ciRepository(provider, typed, address)).toEqual(found);
});

it("knows who signs for each server", () => {
    expect(ciIssuer("github", GITHUB)).toBe("https://token.actions.githubusercontent.com");
    expect(ciIssuer("github", "https://acme.ghe.com")).toBe("https://token.actions.acme.ghe.com");
    expect(ciIssuer("github", "https://ghe.example.com")).toBe("https://ghe.example.com/_services/token");
    expect(ciIssuer("gitlab", "https://gitlab.com")).toBe("https://gitlab.com");
});

it("refuses one server's repository as the other's", () => {
    const rule = { projectId: PROJECT, provider: "github", repository: "https://gitlab.com/a/b" };
    expect(ciRuleSchema.safeParse(rule).success).toBe(false);
    expect(ciRuleSchema.parse({ ...rule, provider: "gitlab", branch: "refs/heads/main" })).toEqual({
        projectId: PROJECT,
        provider: "gitlab",
        base: "https://gitlab.com",
        repository: "a/b",
        branch: "main",
        environment: ""
    });
});

const on = (uploaded: boolean) => ({
    projectId: PROJECT,
    url: "https://polaris.example.com",
    service: { ref: "shop/production/web", uploaded }
});

it("writes a GitHub workflow that asks for an identity and deploys the branch", () => {
    const { file, code } = workflowFor({ provider: "github", branch: "it's", environment: "live" }, on(true));
    const read = parse(code);
    expect(file).toBe(".github/workflows/deploy.yml");
    expect(read.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(read.on.push.branches).toEqual(["it's"]);
    expect(read.jobs.deploy.environment).toBe("live");
    expect(read.jobs.deploy.env).toEqual({ POLARIS_URL: "https://polaris.example.com", POLARIS_PROJECT: PROJECT });
    expect(read.jobs.deploy.steps.at(-1).run).toBe(
        "node /tmp/plr.mjs service up shop/production/web --follow"
    );
});

it("writes a GitLab job addressed to this project only", () => {
    const { code } = workflowFor({ provider: "gitlab", branch: "it's", environment: "" }, on(false));
    const { deploy } = parse(code);
    expect(deploy.id_tokens.POLARIS_ID_TOKEN.aud).toBe(`polaris-deploy:${PROJECT}`);
    expect(deploy.rules).toEqual([{ if: '$CI_COMMIT_BRANCH == "it\'s"' }]);
    expect(deploy.environment).toBeUndefined();
    expect(deploy.script.at(-1)).toBe("node /tmp/plr.mjs service deploy shop/production/web --follow");
});
