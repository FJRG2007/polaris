// @vitest-environment jsdom
/** Settings, Pools and the runs history, drawn from what they read. */

import { translatorFor } from "@/lib/i18n/translate";
import { MessagesWrapper, withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => translatorFor("en-US", "runners") }));
vi.mock("@/lib/runners/ci-repos", () => ({ listCiRepos: async () => [], listWorkflows: vi.fn(), readCiChoice: vi.fn() }));
vi.mock("@/lib/runners/runner-repo-config", () => ({
    listRunnerRepos: async () => [
        {
            poolId: "p1",
            poolName: "one",
            hostName: null,
            repos: [
                {
                    key: "acme/site",
                    kind: "repo",
                    owner: "acme",
                    repo: "site",
                    policy: { events: ["push"], allowForks: false, allowPublic: false, secrets: false },
                    visibility: "private",
                    forkApproval: null,
                    refusal: null,
                    warning: null,
                    perRepo: true
                }
            ]
        }
    ]
}));
vi.mock("@/lib/runners/runner-secrets", () => ({ listRunnerSecrets: async () => [] }));
vi.mock("@/app/(app)/apps/runners/repos/actions", () => ({
    setRepoPolicyAction: vi.fn(),
    setForkApprovalAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/runners/secrets/actions", () => ({
    setRunnerSecretAction: vi.fn(),
    deleteRunnerSecretAction: vi.fn(),
    revealRunnerSecretAction: vi.fn()
}));
vi.mock("@/lib/runners/runner-service", () => ({ listRunnerPools: async () => [] }));
vi.mock("@/lib/local-machine", () => ({ localMachineIdentity: async () => null }));
vi.mock("@/lib/server-options", () => ({ findLocalHost: async () => null, hasOtherServer: async () => false }));
vi.mock("@/lib/local-server", () => ({ getLocalServerName: async () => "home", LOCAL_SERVER_FALLBACK_NAME: "server" }));
vi.mock("@/lib/github-runners", () => ({ runnerAccessForScreen: async () => ({ ready: true }) }));
vi.mock("@/app/(app)/apps/runners/auto-refresh", () => ({ AutoRefresh: () => null }));
vi.mock("@/app/(app)/apps/runners/runners-view", () => ({
    RunnersView: ({ local }: { local: { name: string } }) => <p>pools on {local.name}</p>
}));

const { RepoSettings } = await import("@/app/(app)/apps/runners/repo-settings");
const { default: PoolsPage } = await import("@/app/(app)/apps/runners/pools/page");
const { RunsView } = await import("@/app/(app)/apps/runners/runs/runs-view");

afterEach(cleanup);

describe("the other runner screens", () => {
    it("draws one repository's settings", async () => {
        render(await RepoSettings({ ownerId: "me", repoKey: "acme/site" }), { wrapper: MessagesWrapper });
        expect(screen.getAllByRole("heading", { name: "Secrets" }).length).toBeGreaterThan(0);
        expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
    });

    it("draws the pools page for this server", async () => {
        render(withMessages(await PoolsPage()));
        expect(screen.getByText("pools on home")).toBeTruthy();
    });

    it("lists a past run with its repository and workflow", () => {
        render(
            <RunsView
                pools={[{ id: "p1", name: "one" }]}
                targets={["acme/site"]}
                runs={[
                    {
                        id: "r1",
                        poolId: "p1",
                        poolName: "one",
                        hostName: "home",
                        target: "acme/site",
                        workflow: "CI",
                        jobName: "build",
                        runId: "7",
                        event: "push",
                        actor: "someone",
                        ref: "refs/heads/main",
                        sha: "abcdef0123456789",
                        state: "finished",
                        refusedReason: null,
                        error: null,
                        startedAt: "2026-01-01T10:00:00Z",
                        finishedAt: "2026-01-01T10:01:00Z",
                        seconds: 60
                    }
                ]}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getAllByText("acme/site").length).toBeGreaterThan(0);
        expect(screen.getAllByText("build").length).toBeGreaterThan(0);
    });
});
