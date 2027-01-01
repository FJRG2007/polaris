// @vitest-environment jsdom
/** A repository that holds several apps: the chosen ones become a service each. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

interface Sent {
    name: string;
    rootDirectory?: string;
}
let answers: Record<string, { error?: string; applicationId?: string }> = {};
const create = vi.fn(async (input: Sent) => answers[input.name] ?? { applicationId: "x" });
const app = (directory: string, name: string, builder = "nixpacks") => ({
    directory,
    name,
    builder,
    framework: "Node.js"
});

vi.mock("@/app/(app)/apps/deploy/actions", () => ({ createApplicationAction: create }));
vi.mock("@/app/(app)/apps/deploy/repository-actions", () => ({
    repositoriesAction: vi.fn(),
    searchRepositoriesAction: vi.fn(),
    inspectRepositoryAction: async () => ({
        repo: null,
        inspection: {
            dockerfile: null,
            framework: null,
            builder: "nixpacks",
            imported: null,
            stackFiles: [],
            apps: [app("apps/api", "api"), app("apps/web", "web"), app("apps/job", "job", "dockerfile")]
        }
    })
}));
vi.mock("@/app/(app)/apps/deploy/stack-form", () => ({}));
vi.mock("@/app/(app)/apps/deploy/service-login", () => ({ LoginOnCreate: () => null }));
vi.mock("@/app/(app)/apps/deploy/service-form", () => ({
    ServerField: () => null,
    useDeployServers: () => ({ servers: {}, serverId: "local", setServerId: () => undefined })
}));
vi.mock("@/components/use-connections-href", () => ({ useConnectionsHref: () => "/" }));
vi.mock("@/components/repo-picker", () => ({
    RepoHostMark: () => null,
    RepoPicker: ({ onPick }: { onPick: (repo: object) => void }) => (
        <button onClick={() => onPick({ fullName: "acme/shop", defaultBranch: "main", private: false })}>
            pick
        </button>
    )
}));

const { NewGithubForm } = await import("@/app/(app)/apps/deploy/repository-form");
const done = vi.fn();
const check = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));

async function open() {
    render(
        <MessagesWrapper>
            <NewGithubForm environmentId="env" onDone={done} onStack={() => undefined} />
        </MessagesWrapper>
    );
    fireEvent.click(screen.getByText("pick"));
    await screen.findByRole("checkbox", { name: "apps/web" });
}

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    answers = {};
});

describe("several apps in one repository", () => {
    it("deploys the whole repository when none is chosen", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Deploy repository" }));
        await waitFor(() => expect(done).toHaveBeenCalled());
        expect(create.mock.calls.map(([sent]) => [sent.name, sent.rootDirectory])).toEqual([
            ["shop", undefined]
        ]);
    });

    it("makes one service each, with the names typed", async () => {
        await open();
        check("apps/web");
        check("apps/job");
        fireEvent.change(screen.getByLabelText("Name for apps/web"), { target: { value: "site" } });
        fireEvent.click(screen.getByRole("button", { name: "Deploy 2 apps" }));
        await waitFor(() => expect(done).toHaveBeenCalled());
        expect(create.mock.calls.map(([sent]) => sent)).toMatchObject([
            { name: "site", rootDirectory: "apps/web", sourceType: "nixpacks", branch: "main" },
            { name: "job", rootDirectory: "apps/job", sourceType: "dockerfile" }
        ]);
    });

    it("leaves only what failed to try again, never one that was made", async () => {
        answers = {
            api: { error: "api is already the name of a service in this environment." },
            web: { error: "Its login was not saved.", applicationId: "made" }
        };
        await open();
        for (const name of ["apps/api", "apps/web", "apps/job"]) check(name);
        fireEvent.click(screen.getByRole("button", { name: "Deploy 3 apps" }));
        expect(await screen.findByText(/^Not created: apps\/api\. api is already/)).toBeTruthy();
        expect(done).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText("Name for apps/api"), { target: { value: "api-2" } });
        fireEvent.click(screen.getByRole("button", { name: "Deploy 1 app" }));
        await waitFor(() => expect(done).toHaveBeenCalled());
        expect(create.mock.calls.at(-1)?.[0]).toMatchObject({ name: "api-2" });
        expect(create).toHaveBeenCalledTimes(4);
    });
});
