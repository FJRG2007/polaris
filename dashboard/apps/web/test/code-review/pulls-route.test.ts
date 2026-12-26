/**
 * The Pull requests page's timed read and the runs page's address: what each
 * accepts, and the run a notification's link opens on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    background: vi.fn(),
    states: vi.fn(),
    latest: vi.fn(),
    one: vi.fn()
}));
vi.mock("@/lib/session", () => ({
    backgroundUser: mocks.background,
    requirePermission: async () => ({ id: "owner" }),
    sessionCan: async () => true
}));
vi.mock("@/app/(app)/polar/code-review/pulls/actions", () => ({
    reviewStatesAction: mocks.states
}));
vi.mock("@/lib/agents/agent-run-service", () => ({
    listAgentRuns: mocks.latest,
    getAgentRun: mocks.one
}));
vi.mock("@/lib/agents/agent-pause", () => ({ readAgentPause: async () => null }));
vi.mock("@/lib/agents/agent-repo-service", () => ({ listAgentRepos: async () => [] }));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => null, polarScope: () => ({}) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/app/(app)/polar/code-review/runs/runs-view", () => ({ RunsView: () => null }));

import { GET } from "@/app/api/code-review/pulls/route";
import AgentRunsPage from "@/app/(app)/polar/code-review/runs/page";
import { RunsView } from "@/app/(app)/polar/code-review/runs/runs-view";

const ID = "4f0c1c6e-6f0e-4d2a-9a51-2a3f1f6c9d10";
const ask = (pulls: string) =>
    GET(new Request(`http://polaris.test/api/code-review/pulls?pulls=${pulls}`));

beforeEach(() => {
    vi.clearAllMocks();
    mocks.background.mockResolvedValue({ id: "owner" });
    mocks.states.mockResolvedValue({ states: [] });
    mocks.latest.mockResolvedValue([{ id: "latest" }]);
});

describe("GET /api/code-review/pulls", () => {
    it("reads a full hundred pull requests", async () => {
        const all = Array.from({ length: 100 }, (_, index) => `${ID}.${99_900 + index}`);
        expect((await ask(all.join(","))).status).toBe(200);
        const { pulls } = mocks.states.mock.calls[0]![0];
        expect(pulls).toHaveLength(100);
        expect(pulls[0]).toEqual({ repoId: ID, number: 99_900 });
        expect((await ask([...all, `${ID}.1`].join(","))).status).toBe(400);
    });

    it.each(["", "nope.1", ID, `${ID}.x`, `${ID}.0`])("refuses %j", async (pulls) => {
        expect((await ask(pulls)).status).toBe(400);
        expect(mocks.states).not.toHaveBeenCalled();
    });

    it("reads nothing for a locked session", async () => {
        mocks.background.mockResolvedValue(null);
        expect((await ask(`${ID}.1`)).status).toBe(401);
        expect(mocks.states).not.toHaveBeenCalled();
    });
});

describe("the runs page's address", () => {
    const open = async (run?: string) => {
        const page = await AgentRunsPage({ searchParams: Promise.resolve(run ? { run } : {}) });
        const children = page.props.children as Array<{ type: unknown; props: unknown }>;
        return children.find((child) => child.type === RunsView)!.props;
    };

    // The list reads the run itself, whether or not it is among the latest.
    it("opens on the run a link names", async () => {
        expect(await open(ID)).toMatchObject({ runId: ID });
    });

    it("ignores an address that names no run", async () => {
        expect(await open("not-a-run")).toMatchObject({ runId: null });
    });
});
