// @vitest-environment jsdom
/** A machine's Ports tab with the dashboard's own cards and dialog in it: a port is put on
 *  an address, sent on, and taken off it again, and a refusal puts back what was there. */

import type { ReactNode } from "react";
import tunnels from "../../messages/en-US/tunnels.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const actions = vi.hoisted(() => ({ portsAction: vi.fn(), openPortAction: vi.fn(), closePortAction: vi.fn() }));
vi.mock("../../../virtual-machines/src/actions/machines", () => actions);
vi.mock("../../../virtual-machines/src/screens/i18n", () => ({ useVmT: () => (key: string) => key }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/apps/tunnels/actions", () => ({ openServerShareAction: vi.fn(), stopShareAction: vi.fn() }));
vi.mock("@/components/deploy-target-picker", () => ({ DeployTargetPicker: () => <p>server picker</p> }));
vi.mock("@/components/send-link-button", () => ({ SendLinkButton: ({ text }: { text: string }) => <button type="button">{`send ${text}`}</button> }));
vi.mock("@/components/relative-time", () => ({ RelativeTime: () => null }));
vi.mock("@/components/i18n/client-namespaces", () => ({ ClientMessages: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string, values: Record<string, string> = {}) =>
        String(key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], tunnels)).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "")
}));
vi.mock("@polaris/app-host/client", async () => {
    const { MachinePorts } = await import("@/components/machine-ports");
    return { hostUi: { machinePorts: { MachinePorts } } };
});

const { PortsTab } = await import("../../../virtual-machines/src/screens/ports-tab");

const target = { connectionId: "c1", name: "web-1" };
const share = {
    id: "s1",
    name: "shop",
    protocol: "http",
    address: "https://shop.apps.example.com",
    localPort: 3000,
    access: "public",
    origin: "server",
    originLabel: "web-1",
    ofMachine: true,
    publicServer: { id: "t1", name: "home" },
    temporary: false,
    expiresAt: null,
    lastSeenAt: "2026-12-30T10:00:00Z",
    createdAt: "2026-12-30T10:00:00Z"
};
const ports = (shares: object[]) => ({ ok: true, ports: { shares, statuses: {}, orgs: [] } });
const onError = vi.fn();

beforeEach(() => {
    onError.mockReset();
    actions.portsAction.mockReset().mockResolvedValue(ports([]));
    actions.openPortAction.mockReset().mockResolvedValue({ ok: true, refused: null });
    actions.closePortAction.mockReset().mockResolvedValue({ ok: true, refused: null });
});
afterEach(cleanup);

const show = () => render(<PortsTab target={target} running onError={onError} />);

async function fill() {
    fireEvent.click(await screen.findByRole("button", { name: "Share port" }));
    fireEvent.change(await screen.findByPlaceholderText("3000"), { target: { value: "3000" } });
    fireEvent.click(screen.getByText("Public"));
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.submit(screen.getByPlaceholderText("3000").closest("form")!);
}

it("puts a port on an address, without asking which server it is on", async () => {
    show();
    await screen.findByRole("button", { name: "Share port" });
    actions.portsAction.mockResolvedValue(ports([share]));
    await fill();
    await screen.findByText("https://shop.apps.example.com");
    expect(screen.queryByText("server picker")).toBeNull();
    expect(actions.openPortAction).toHaveBeenCalledWith({ ...target, share: expect.objectContaining({ port: 3000, protocol: "http", access: "public", confirmPublic: true }) });
    expect(actions.openPortAction.mock.calls[0]![0].share).not.toHaveProperty("originServerId");
    screen.getByText("Port 3000 on web-1, through home");
    screen.getByText("send https://shop.apps.example.com");
});

it("says in the dialog why it was refused, and keeps what was typed", async () => {
    actions.openPortAction.mockResolvedValue({ ok: true, refused: "That name is already in use." });
    show();
    await fill();
    await screen.findByText("That name is already in use.");
    expect((screen.getByPlaceholderText("3000") as HTMLInputElement).value).toBe("3000");
});

it("takes one off at once, and puts it back when it could not be", async () => {
    actions.portsAction.mockResolvedValue(ports([share]));
    let answer: (value: object) => void = () => {};
    actions.closePortAction.mockReturnValue(new Promise((done) => (answer = done)));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(screen.queryByText("https://shop.apps.example.com")).toBeNull());
    expect(actions.closePortAction).toHaveBeenCalledWith({ ...target, shareId: "s1" });
    answer({ ok: true, refused: "Stop it again." });
    await screen.findByText("https://shop.apps.example.com");
    expect(onError).toHaveBeenLastCalledWith("Stop it again.");
});
