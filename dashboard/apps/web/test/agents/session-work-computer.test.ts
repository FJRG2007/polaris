/** Work left on the person's own computer: what its answer becomes, and that a
 *  computer that said nothing is never taken for one with nothing to save. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    push: "enabled",
    runnerId: "r1" as string | null,
    save: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => ({
                place: "computer",
                hostId: null,
                runnerId: world.runnerId,
                containerId: null,
                workdir: "",
                branch: "polaris/fix",
                repo: { repoFullName: "acme/shop", push: world.push }
            })
        }
    }
}));
vi.mock("@/lib/computers/computer-workspace", () => ({ saveComputerWork: world.save }));
vi.mock("@/lib/github-service", () => ({
    cloneAuthHeader: () => "",
    githubAppInstallationToken: async () => "token",
    resolveGithubRepo: async () => ({ defaultBranch: "main" })
}));

const { saveSessionWork } = await import("@/lib/agents/session-work");
const ship = () => saveSessionWork("s1", { message: "Work", neverDefault: true });
const kept = (reason: string, commits = 0) => ({ kind: "kept", commits, branch: "polaris/fix", reason });

describe("work on the person's computer", () => {
    beforeEach(() => {
        world.push = "enabled";
        world.runnerId = "r1";
        world.save.mockReset();
    });

    it("is pushed by the computer, with no credential sent", async () => {
        world.save.mockResolvedValue({ kind: "pushed", commits: 2 });
        expect(await ship()).toEqual({ kind: "pushed", commits: 2, branch: "polaris/fix" });
        expect(world.save).toHaveBeenCalledWith(
            { id: "s1", runnerId: "r1" },
            { branch: "polaris/fix", defaultBranch: "main", message: "Work" }
        );
    });

    it("is kept, with the reason, whenever it did not go up", async () => {
        world.save.mockResolvedValue(null);
        expect(await ship()).toEqual(kept("unreachable"));
        world.save.mockResolvedValue({ kind: "missing" });
        expect(await ship()).toEqual(kept("unreachable"));
        world.save.mockResolvedValue({ kind: "noauth", commits: 1 });
        expect(await ship()).toEqual(kept("computerAuth", 1));
        world.save.mockRejectedValue(new Error("socket"));
        expect(await ship()).toEqual(kept("unreachable"));
    });

    it("is not asked for where agents may not push, nor when a session merely ends", async () => {
        world.push = "disabled";
        expect(await ship()).toEqual(kept("policy"));
        world.push = "enabled";
        expect(await saveSessionWork("s1")).toEqual({ kind: "none" });
        expect(world.save).not.toHaveBeenCalled();
    });
});
