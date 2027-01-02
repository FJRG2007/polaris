import {
    changeComment,
    changePull,
    editPull,
    jobLog,
    jobOf,
    mergeWhenReady,
    readableLog
} from "@/lib/agents/pull-lifecycle";
import { afterEach, describe, expect, it, vi } from "vitest";

const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("pull request changes", () => {
    it("closes with the person's token", async () => {
        const fetch = vi.fn().mockResolvedValue(answer(200, {}));
        vi.stubGlobal("fetch", fetch);
        expect(await changePull("o", "r", 4, "close", "t")).toEqual({ ok: true });
        const [url, init] = fetch.mock.calls[0]!;
        expect(url).toBe("https://api.github.com/repos/o/r/pulls/4");
        expect(init.method).toBe("PATCH");
        expect(init.headers.Authorization).toBe("Bearer t");
        expect(JSON.parse(init.body)).toEqual({ state: "closed" });
    });

    it("says what the host refused, a GraphQL error included", async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(200, { node_id: "N" }))
            .mockResolvedValueOnce(answer(200, { errors: [{ message: "no" }] }));
        vi.stubGlobal("fetch", fetch);
        expect(await changePull("o", "r", 4, "ready", "t")).toEqual({
            ok: false,
            reason: "failed",
            message: "no"
        });
    });

    it("runs the failed runs of the head commit again", async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(200, { head: { sha: "abc" } }))
            .mockResolvedValueOnce(answer(200, { workflow_runs: [{ id: 7 }] }))
            .mockResolvedValueOnce(answer(201, {}));
        vi.stubGlobal("fetch", fetch);
        expect(await changePull("o", "r", 4, "rerun", "t")).toEqual({ ok: true });
        expect(fetch.mock.calls[2]![0]).toContain("/actions/runs/7/rerun-failed-jobs");
    });

    it("says when there is nothing to run again", async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(200, { head: { sha: "abc" } }))
            .mockResolvedValueOnce(answer(200, { workflow_runs: [] }));
        vi.stubGlobal("fetch", fetch);
        expect(await changePull("o", "r", 4, "rerun", "t")).toMatchObject({ reason: "nothing" });
    });

    it("leaves the merge to the host, on the commit that was read", async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(answer(200, { node_id: "N" }))
            .mockResolvedValueOnce(answer(200, { data: {} }));
        vi.stubGlobal("fetch", fetch);
        const input = { method: "squash" as const, sha: "a".repeat(40) };
        expect(await mergeWhenReady("o", "r", 4, input, "t")).toEqual({ ok: true });
        const sent = JSON.parse(fetch.mock.calls[1]![1].body);
        expect(sent.query).toContain("$input:EnablePullRequestAutoMergeInput!");
        expect(sent.variables.input).toEqual({
            pullRequestId: "N",
            mergeMethod: "SQUASH",
            expectedHeadOid: "a".repeat(40)
        });
    });

    it("changes only what was edited", async () => {
        const fetch = vi.fn().mockResolvedValue(answer(200, {}));
        vi.stubGlobal("fetch", fetch);
        expect(await editPull("o", "r", 4, { base: "next" }, "t")).toEqual({ ok: true });
        expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ base: "next" });
    });
});

describe("something said on a pull request", () => {
    it.each([
        ["comment", "updateIssueComment", { id: "X", body: "new" }],
        ["review", "updatePullRequestReview", { pullRequestReviewId: "X", body: "new" }],
        [
            "threadComment",
            "updatePullRequestReviewComment",
            { pullRequestReviewCommentId: "X", body: "new" }
        ]
    ] as const)("gets new words as what it is: %s", async (kind, name, input) => {
        const fetch = vi.fn().mockResolvedValue(answer(200, { data: {} }));
        vi.stubGlobal("fetch", fetch);
        expect(await changeComment(kind, "X", { action: "edit", body: "new" }, "t")).toEqual({
            ok: true
        });
        const sent = JSON.parse(fetch.mock.calls[0]![1].body);
        expect(sent.query).toContain(`${name}(input:$input)`);
        expect(sent.variables.input).toEqual(input);
    });

    it("keeps a review that was sent, and says when a reaction is refused", async () => {
        const fetch = vi.fn().mockResolvedValue(answer(200, { errors: [{ message: "locked" }] }));
        vi.stubGlobal("fetch", fetch);
        expect((await changeComment("review", "X", { action: "delete" }, "t")).ok).toBe(false);
        expect(fetch.mock.calls.length).toBe(0);
        expect(
            await changeComment("comment", "X", { action: "react", content: "HEART" }, "t")
        ).toEqual({ ok: false, reason: "failed", message: "locked" });
    });
});

describe("what a failed check printed", () => {
    it("knows which links are jobs of the host", () => {
        expect(jobOf("https://github.com/o/r/actions/runs/12/job/345")).toBe(345);
        expect(jobOf("https://github.com/o/r/actions/runs/12/job/345?pr=1")).toBe(345);
        expect(jobOf("https://ci.example.com/build/9")).toBeNull();
        expect(jobOf(null)).toBeNull();
    });

    it("ends at the error, without stamps, colors or marks", () => {
        const at = "2027-01-02T10:00:00.1234567Z ";
        const raw = [
            `\uFEFF${at}##[group]Run npm test`,
            `${at}\u001b[31m1 failed\u001b[0m`,
            `${at}##[endgroup]`,
            `${at}##[error]Process completed with exit code 1.`,
            `${at}Cleaning up orphan processes`
        ].join("\r\n");
        expect(readableLog(raw)).toBe(
            "Run npm test\n1 failed\nerror: Process completed with exit code 1."
        );
    });

    it("keeps the end of a long one, and says when there is none", async () => {
        const long = `${"x".repeat(99)}\n`.repeat(20_000);
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(`${long}the end`))
            .mockResolvedValueOnce(answer(404, {}));
        vi.stubGlobal("fetch", fetch);
        const read = await jobLog("o", "r", 5, "t");
        expect(read.ok && read.log.endsWith("the end")).toBe(true);
        expect(read.ok && read.log.split("\n").length).toBe(300);
        expect(await jobLog("o", "r", 5, "t")).toEqual({ ok: false, reason: "nothing" });
    });
});
