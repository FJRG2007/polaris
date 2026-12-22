/**
 * The check GitHub is told, with GitHub and the database stood in: a broken
 * rule fails it, an unreadable change fails it, and a second pull request on the
 * same commit cannot turn it green.
 */

import { enforcePullEvent } from "@/lib/rules/enforce";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    rows: [] as Array<{ rules: string }>,
    checks: [] as Array<Record<string, unknown>>
}));

vi.mock("@polaris/db", () => ({ prisma: { agentRepo: { findMany: async () => state.rows } } }));
vi.mock("@/lib/github-service", () => ({
    githubAppInstallationToken: async () => "token",
    githubAppHandle: async () => "polaris-app",
    githubAppId: async () => 1,
    publishCheck: async (input: Record<string, unknown>) => {
        state.checks.push(input);
        return { id: "1", status: 201 };
    }
}));

const RULES = JSON.stringify([
    { id: "a", name: "No secrets", message: "Keep env files out.", action: "block", kind: "path", paths: ["*.env"] }
]);

const pull = (number: number) => ({ number, state: "open", head: { sha: "abc" }, base: { sha: "def" } });
let files: Record<number, string[]> = {};
let failFiles = false;
let comments: string[] = [];

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
    state.rows = [{ rules: RULES }];
    state.checks = [];
    files = { 1: ["prod.env"] };
    failFiles = false;
    comments = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const path = url.split("/repos/o/r")[1]!;
        if (init?.method === "POST") {
            comments.push(String(init.body));
            return answer({}, 201);
        }
        if (path.startsWith("/commits/")) return answer(Object.keys(files).map((number) => pull(Number(number))));
        if (path.startsWith("/issues/")) return answer([]);
        const found = /^\/pulls\/(\d+)(\/files)?/.exec(path)!;
        if (!found[2]) return answer(pull(Number(found[1])));
        if (failFiles) return answer({}, 500);
        return answer(
            files[Number(found[1])]!.map((filename) => ({ filename, status: "added", additions: 0, deletions: 0 }))
        );
    });
});

afterEach(() => vi.unstubAllGlobals());

const opened = (number = 1) =>
    enforcePullEvent({ action: "opened", repository: { full_name: "o/r" }, pull_request: { number } });

const last = () => state.checks.at(-1)!;

describe("the rules check", () => {
    it("opens before reading, then fails and comments on a broken rule", async () => {
        await opened();
        expect(state.checks[0]!.status).toBe("in_progress");
        expect(last().conclusion).toBe("failure");
        expect(comments[0]).toContain("No secrets");
    });

    it("passes a clean change without commenting", async () => {
        files = { 1: ["a.ts"] };
        await opened();
        expect(last().conclusion).toBe("success");
        expect(comments).toEqual([]);
    });

    it("fails when GitHub cannot be read", async () => {
        failFiles = true;
        await opened();
        expect(last().conclusion).toBe("failure");
    });

    it("fails when the stored rules are broken", async () => {
        state.rows = [{ rules: "{" }];
        await opened();
        expect(last().conclusion).toBe("failure");
    });

    it("counts every open pull request on the commit", async () => {
        files = { 1: ["prod.env"], 2: ["a.ts"] };
        await opened(2);
        expect(last().conclusion).toBe("failure");
    });

    it("does nothing for a repository with no rules", async () => {
        state.rows = [];
        await opened();
        expect(state.checks).toEqual([]);
    });
});
