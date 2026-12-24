// @vitest-environment jsdom
/** The Containers table keeps a helper in sight when the reader needs to see it. */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ContainerRow, HostSnapshot } from "../../src/app/(app)/apps/containers/types";

let answer: HostSnapshot | null = null;
const containerAction = vi.fn();

function row(id: string, name: string, state: string, networkMode: string): ContainerRow {
    return {
        id,
        name,
        image: networkMode === "bridge" ? "app" : "alpine/socat",
        state,
        status: "",
        cpuPercent: 1,
        memUsage: 1,
        memPercent: 1,
        statsAt: null,
        networkMode
    };
}

/** What the next poll answers with, the helper in this state. */
function poll(helperState: string): void {
    answer = {
        overview: {
            name: "node-0",
            serverVersion: "27.0.0",
            containers: 2,
            running: 2,
            stopped: 0,
            images: 1,
            ncpu: 4,
            memTotal: 1000,
            aggregateCpuPercent: 1,
            aggregateMemUsage: 1
        },
        containers: [
            row("m1", "plan", "running", "bridge"),
            row("h1", "plan-p80", helperState, "container:m1")
        ],
        canAttach: true,
        statsAt: null
    };
}

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/components/use-live-resource", () => ({
    useLiveResource: ({ url }: { url: string }) => ({
        data: url.startsWith("/api/containers?") ? answer : null,
        loading: false,
        error: null,
        stale: null,
        refresh: () => {}
    })
}));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => true, null] }));
vi.mock("@/components/row-menu", () => ({
    RowContextMenu: ({ children }: { children: ReactNode }) => children,
    RowActionsMenu: ({
        title,
        actions
    }: {
        title: string;
        actions: { key: string; onSelect?: () => void }[];
    }) =>
        actions.map((action) => (
            <button key={action.key} onClick={action.onSelect}>{`${action.key} ${title}`}</button>
        ))
}));
vi.mock("../../src/app/(app)/apps/containers/actions", () => ({
    containerAction,
    removeContainerAction: async () => ({}),
    deleteDockerConnectionAction: async () => undefined,
    connectionOptionsAction: async () => ({})
}));
vi.mock("../../src/app/(app)/apps/containers/docker-connection-dialog", () => ({
    DockerConnectionDialog: () => null
}));

const { ContainersView } = await import("../../src/app/(app)/apps/containers/containers-view");

const view = () => (
    <ContainersView
        connections={[{ id: "remote", name: "Remote", transport: "tcp", status: "active" }]}
        connectionId="remote"
        sshEnabled
        canManage
        localDiagnostic={null}
    />
);
const helper = () => screen.queryByRole("link", { name: "plan-p80" });
const toggle = () => screen.getByRole("button", { name: /1 helper/ });

beforeEach(() => {
    containerAction.mockReset();
    poll("running");
});
afterEach(cleanup);

describe("a service's helpers in the table", () => {
    it("adds their load to the closed row, and shows the main one's own when open", () => {
        render(view(), { wrapper: MessagesWrapper });
        const cpu = () =>
            (screen.getByRole("link", { name: "plan" }).closest("tr") as HTMLTableRowElement)
                .cells[2]!.textContent;
        expect(cpu()).toBe("2%");
        fireEvent.click(toggle());
        expect(cpu()).toBe("1%");
    });

    it("opens and closes them, and reopens a closed service when one stops", () => {
        const { rerender } = render(view(), { wrapper: MessagesWrapper });
        expect(helper()).toBeNull();
        fireEvent.click(toggle());
        expect(helper()).not.toBeNull();
        fireEvent.click(toggle());
        expect(helper()).toBeNull();

        poll("exited");
        rerender(view());
        expect(helper()).not.toBeNull();

        fireEvent.click(toggle());
        poll("exited");
        rerender(view());
        expect(helper()).toBeNull();
    });

    it("keeps a stopped helper on screen while it starts and once it runs", async () => {
        let finish: (result: object) => void = () => {};
        containerAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
        poll("exited");
        const { rerender } = render(view(), { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "start plan-p80" }));
        expect(containerAction).toHaveBeenCalledWith("remote", "h1", "start");
        expect(screen.getByRole("button", { name: "stop plan-p80" })).toBeTruthy();

        await act(async () => finish({}));
        poll("running");
        rerender(view());
        expect(helper()).not.toBeNull();
    });
});
