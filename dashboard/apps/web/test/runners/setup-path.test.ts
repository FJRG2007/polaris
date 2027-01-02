/** The first-use steps say where each one is done. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/github-service", () => ({}));
vi.mock("@/lib/runners/served-repos", () => ({}));
vi.mock("@/lib/runners/ci-repos", () => ({}));

const { setupSteps } = await import("@/lib/runners/setup");

describe("setup steps", () => {
    it("points at pools until there is a repository, then at that repository", () => {
        const none = setupSteps({ github: false, repository: null, machine: false, workflow: false, job: false });
        expect(none.map((step) => step.done)).toEqual([false, false, false, false, false]);
        expect(none.find((step) => step.id === "workflow")?.href).toBe("/apps/runners/pools");

        const some = setupSteps({ github: true, repository: "acme/site", machine: true, workflow: false, job: false });
        expect(some.filter((step) => step.done).map((step) => step.id)).toEqual(["github", "repository", "machine"]);
        expect(some.find((step) => step.id === "workflow")?.href).toBe("/apps/runners/repos/acme/site?tab=settings");
    });
});
