// @vitest-environment jsdom
/**
 * Bringing another platform's projects from its form: nothing is read until the
 * address and key can be right, and only what stays ticked is sent.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const service = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    name: id,
    from: "nginx:1",
    port: 80,
    domains: [],
    variables: 0,
    volumes: 0,
    notes: [],
    problem: null,
    ...more
});
let needs: { key: string; secret: boolean }[] = [];
const read = vi.fn(async (_input: unknown): Promise<Record<string, unknown>> => ({
    platform: {
        needs,
        valuesHidden: false,
        projects: [
            {
                id: "p",
                name: "Shop",
                environments: [
                    {
                        name: "production",
                        databases: [{ id: "db", name: "main", kind: "PostgreSQL 16", engine: "postgres", data: "ask", others: [] }],
                        services: [service("web"), service("worker"), service("broken", { problem: "noSource" })],
                        left: []
                    }
                ]
            }
        ]
    }
}));
const start = vi.fn(async (_input: unknown): Promise<Record<string, unknown>> => ({ id: "import" }));
vi.mock("@/app/(app)/apps/deploy/platform-actions", () => ({
    readPlatformAction: read,
    importPlatformAction: start
}));
vi.mock("@/app/(app)/apps/deploy/service-form", () => ({
    ServerField: () => null,
    useDeployServers: () => ({ servers: {}, serverId: "local", setServerId: () => undefined })
}));
vi.mock("@/components/file-picker/use-choose-files", () => ({ useChooseFiles: () => [vi.fn(), null] }));

const { PlatformImport } = await import("@/app/(app)/apps/deploy/platform-import");
const started = vi.fn();
const open = (platform: "coolify" | "kamal" | "containers") =>
    render(
        <MessagesWrapper>
            <PlatformImport platform={platform} onStarted={started} onCancel={() => undefined} />
        </MessagesWrapper>
    );
const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
const seeIt = () => screen.getByRole<HTMLButtonElement>("button", { name: "See what there is" });

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    needs = [];
});

describe("importing from another platform", () => {
    it("asks only for the server when the containers are already on one", async () => {
        open("containers");
        expect(screen.queryByLabelText(/Its address/)).toBeNull();
        fireEvent.click(seeIt());
        expect(await screen.findByText(/Your containers keep running/)).toBeTruthy();
        expect(read).toHaveBeenCalledWith({ access: { kind: "containers", serverId: "local" }, values: {} });
    });

    it("asks for a usable address before reading anything", () => {
        open("coolify");
        expect(seeIt().disabled).toBe(true);
        type(/Its address/, "not an address");
        fireEvent.blur(screen.getByLabelText(/Its address/));
        expect(screen.getByText("Enter the address you open it at.")).toBeTruthy();
        type(/Its address/, "http://203.0.113.9:8000");
        expect(screen.getByText(/This address is not encrypted/)).toBeTruthy();
        type(/API key/, "key");
        expect(seeIt().disabled).toBe(false);
    });

    it("sends only what stays ticked, with where to copy a database from", async () => {
        open("coolify");
        type(/Its address/, "https://panel.example.com");
        type(/API key/, "key");
        fireEvent.click(seeIt());
        fireEvent.click(await screen.findByRole("checkbox", { name: "worker" }));
        expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "broken" }).disabled).toBe(true);
        type(/Copy its data from/, "mysql://a:b@c/d");
        const importIt = () => screen.getByRole<HTMLButtonElement>("button", { name: "Import 2 items" });
        expect(importIt().disabled).toBe(true);
        type(/Copy its data from/, "postgres://a:b@db.example.com/d");
        fireEvent.click(importIt());
        await waitFor(() => expect(started).toHaveBeenCalledWith("import"));
        expect(start.mock.calls[0]?.[0]).toMatchObject({
            access: { kind: "coolify", address: "https://panel.example.com", key: "key" },
            services: ["web"],
            databases: [{ id: "db", copyFrom: "postgres://a:b@db.example.com/d" }],
            serverId: "local"
        });
    });

    it("forgets what it read when the address changes", async () => {
        open("coolify");
        type(/Its address/, "https://panel.example.com");
        type(/API key/, "key");
        fireEvent.click(seeIt());
        await screen.findByText("Shop");
        type(/Its address/, "https://other.example.com");
        expect(screen.queryByText("Shop")).toBeNull();
    });

    it("waits for values that are kept elsewhere, and shows a refusal", async () => {
        needs = [{ key: "MASTER_KEY", secret: true }];
        start.mockResolvedValueOnce({ error: "Another import is still running." });
        open("kamal");
        type(/Repository/, "https://github.com/acme/shop");
        fireEvent.click(seeIt());
        await screen.findByText("Shop");
        const importIt = screen.getByRole<HTMLButtonElement>("button", { name: "Import 3 items" });
        expect(importIt.disabled).toBe(true);
        type(/MASTER_KEY/, "abc");
        fireEvent.click(importIt);
        expect((await screen.findByRole("alert")).textContent).toBe("Another import is still running.");
        expect(start.mock.calls[0]?.[0]).toMatchObject({ values: { MASTER_KEY: "abc" } });
        expect(started).not.toHaveBeenCalled();
    });
});
