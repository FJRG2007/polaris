/** The writes of the Actions screens: whose repository, what GitHub is asked, and
 *  what is refused before it is asked. */

import { translatorFor } from "@/lib/i18n/translate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkInputs, parseDispatchInputs } from "@/lib/runners/dispatch-inputs";

const session = vi.hoisted(() => ({ requirePermission: vi.fn() }));
const ci = vi.hoisted(() => ({ listCiRepos: vi.fn(), github: vi.fn() }));
const served = vi.hoisted(() => ({ canWrite: vi.fn(), canWriteActions: vi.fn(), findServedRepo: vi.fn() }));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));
const safety = vi.hoisted(() => ({ machinesRefuseForks: vi.fn() }));
const pins = vi.hoisted(() => ({ setPin: vi.fn() }));

vi.mock("@/lib/session", () => session);
vi.mock("@/lib/runners/ci-repos", () => ci);
vi.mock("@/lib/runners/served-repos", () => served);
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/runners/fork-safety", () => safety);
vi.mock("@/lib/runners/workflow-pins", () => pins);
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => translatorFor("en-US", "runners") }));

const actions = await import("@/app/(app)/apps/runners/manage-actions");
const { holderOf } = await import("@/lib/runners/run-extras");

const forkRun = {
    id: 5,
    run_number: 2,
    head_sha: "a".repeat(40),
    event: "pull_request",
    status: "completed",
    conclusion: "action_required",
    head_repository: { full_name: "stranger/b" },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z"
};
const writes = () => ci.github.mock.calls.filter((call) => (call[2] as RequestInit | undefined)?.method);

beforeEach(() => {
    vi.resetAllMocks();
    session.requirePermission.mockResolvedValue({ id: "me" });
    ci.listCiRepos.mockResolvedValue([{ key: "a/b", owner: "a", repo: "b" }]);
    ci.github.mockImplementation(async (_repo, _path, init?: RequestInit) =>
        init?.method ? new Response(null, { status: 201 }) : Response.json(forkRun)
    );
    served.canWrite.mockResolvedValue(true);
    served.canWriteActions.mockResolvedValue(true);
    safety.machinesRefuseForks.mockResolvedValue(true);
});

describe("ownership", () => {
    it.each([
        ["deleteArtifactAction", { artifact: 1 }],
        ["deleteCachesAction", { caches: [1] }],
        ["rerunJobAction", { job: 1, debug: false }],
        ["setWorkflowEnabledAction", { workflow: 1, enabled: false }],
        ["dispatchWorkflowAction", { workflow: 1, ref: "main", inputs: {} }],
        ["approveForkRunAction", { run: 5 }],
        ["reviewDeploymentAction", { run: 5, environments: [1], approve: true, comment: "" }]
    ] as const)("%s refuses a repository that is not theirs", async (name, rest) => {
        await expect(actions[name]({ repo: "evil/other", ...rest })).resolves.toHaveProperty("error");
        expect(ci.github).not.toHaveBeenCalled();
    });

    it("does not pin in a repository that is not theirs", async () => {
        served.findServedRepo.mockResolvedValue(null);
        await expect(actions.pinWorkflowAction({ repo: "evil/other", workflow: 1, pinned: true })).resolves.toEqual({
            error: true
        });
        expect(pins.setPin).not.toHaveBeenCalled();
    });
});

describe("several runs at once", () => {
    it("answers for each run on its own", async () => {
        ci.github.mockImplementation(async (_repo, path: string) =>
            path.includes("/2") ? new Response(null, { status: 409 }) : new Response(null, { status: 202 })
        );
        const { results } = await actions.bulkRunsAction({
            action: "cancel",
            runs: [
                { repo: "a/b", run: 1 },
                { repo: "a/b", run: 2 },
                { repo: "evil/other", run: 3 }
            ]
        });
        expect(results?.map((entry) => [entry.run, Boolean(entry.error)])).toEqual([
            [1, false],
            [2, true],
            [3, true]
        ]);
        expect(ci.github).toHaveBeenCalledTimes(2);
    });

    it("takes no more than fifty", async () => {
        const runs = Array.from({ length: 51 }, (_, index) => ({ repo: "a/b", run: index + 1 }));
        await expect(actions.bulkRunsAction({ action: "delete", runs })).resolves.toHaveProperty("error");
        expect(ci.github).not.toHaveBeenCalled();
    });
});

describe("approving a fork's run", () => {
    it("asks GitHub when every machine refuses forks", async () => {
        await expect(actions.approveForkRunAction({ repo: "a/b", run: 5 })).resolves.toEqual({});
        expect(writes().map((call) => call[1])).toEqual(["/actions/runs/5/approve"]);
    });

    it("refuses when a machine would accept the fork's jobs", async () => {
        safety.machinesRefuseForks.mockResolvedValue(false);
        const answer = await actions.approveForkRunAction({ repo: "a/b", run: 5 });
        expect(answer.error).toContain("outside code on your machines");
        expect(writes()).toHaveLength(0);
    });
});

describe("a workflow's inputs", () => {
    const file = `
on:
  workflow_dispatch:
    inputs:
      target: { type: choice, options: [staging, live], required: true, default: staging }
      count: { type: number }
      dry: { type: boolean, default: true }
      where: { type: environment }
`;

    it("reads types and defaults", () => {
        expect(parseDispatchInputs(file)?.map((input) => [input.name, input.type, input.fallback])).toEqual([
            ["target", "choice", "staging"],
            ["count", "number", ""],
            ["dry", "boolean", "true"],
            ["where", "environment", ""]
        ]);
        expect(parseDispatchInputs("on: push")).toBeNull();
        expect(parseDispatchInputs("on: [push, workflow_dispatch]")).toEqual([]);
    });

    it("names what is wrong", () => {
        const inputs = parseDispatchInputs(file)!;
        expect(checkInputs(inputs, {}, [])).toEqual({});
        expect(checkInputs(inputs, { target: "other", count: "x", dry: "yes", where: "nope", extra: "1" }, [])).toEqual({
            target: "choice",
            count: "number",
            dry: "boolean",
            where: "choice",
            extra: "unknown"
        });
    });
});

describe("what a pending run waits for", () => {
    const run = (number: number, status: string, branch = "main") =>
        ({ id: number, number, status, branch, pullRequest: null, headRepo: "a/b" }) as never;
    const file = "concurrency:\n  group: ${{ github.workflow }}-${{ github.ref }}\n";

    it("names the one running run of the same group", () => {
        expect(holderOf(file, run(3, "pending"), [run(2, "in_progress"), run(1, "in_progress", "dev")])).toBe(2);
    });

    it("says nothing when it cannot be known", () => {
        const other = "concurrency: ${{ github.event.number }}\n";
        expect(holderOf(other, run(3, "pending"), [run(2, "in_progress")])).toBeNull();
        expect(holderOf("on: push\n", run(3, "pending"), [run(2, "in_progress")])).toBeNull();
    });
});
