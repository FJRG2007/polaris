// @vitest-environment jsdom
/**
 * Creating services from a Compose file: the values it leaves open are asked for
 * before anything can be created, and only what was chosen is sent.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { StackServiceView } from "../../src/app/(app)/apps/deploy/stack-actions";

const service = (key: string, change: Partial<StackServiceView> = {}): StackServiceView => ({
    key,
    name: key,
    problem: null,
    image: `${key}:1`,
    folder: null,
    port: 3000,
    web: false,
    after: [],
    optional: false,
    notes: [],
    taken: false,
    variables: 0,
    volumes: [],
    files: [],
    ...change
});

let services: StackServiceView[] = [];
let needs: { key: string; secret: boolean }[] = [];
const read = vi.fn(async (input: { values: Record<string, string> }) => ({
    stack: {
        path: "compose.yaml",
        candidates: ["compose.yaml"],
        services,
        needs: needs.filter((need) => !input.values[need.key])
    }
}));
let answer: { error?: string; created?: number } = { created: 1 };
const create = vi.fn(async (_input: unknown) => answer);
let refusal: { error?: string } = {};
const save = vi.fn(async (_input: unknown) => refusal);

vi.mock("../../src/app/(app)/apps/deploy/stack-actions", () => ({
    readStackAction: read,
    createStackAction: create
}));
vi.mock("../../src/app/(app)/apps/deploy/repository-actions", () => ({}));
vi.mock("../../src/app/(app)/apps/deploy/own-template-actions", () => ({
    saveOwnTemplateAction: save
}));
vi.mock("../../src/app/(app)/apps/deploy/service-login", () => ({ LoginOnCreate: () => null }));
vi.mock("../../src/app/(app)/apps/deploy/service-form", () => ({
    ServerField: () => null,
    useDeployServers: () => ({ servers: {}, serverId: "local", setServerId: () => undefined })
}));
vi.mock("@/components/repo-picker", () => ({ RepoHostMark: () => null, RepoPicker: () => null }));

const { NewStackForm } = await import("../../src/app/(app)/apps/deploy/stack-form");
const done = vi.fn();

function open(): void {
    render(
        <MessagesWrapper>
            <NewStackForm
                environmentId="env"
                initial={{
                    url: "https://github.com/acme/shop",
                    fullName: "acme/shop",
                    branch: "main"
                }}
                onDone={done}
            />
        </MessagesWrapper>
    );
}
const submit = (count: number) =>
    screen.findByRole("button", { name: `Create ${count} service${count === 1 ? "" : "s"}` });

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    needs = [];
    answer = { created: 1 };
    refusal = {};
});

describe("the Compose form", () => {
    it("creates what is ticked, with the addresses chosen", async () => {
        services = [service("web", { web: true }), service("api"), service("tools", { optional: true })];
        open();
        fireEvent.click(await screen.findByRole("switch", { name: "Give api a public address" }));
        fireEvent.click(screen.getByRole("switch", { name: "Give web a public address" }));
        fireEvent.click(await submit(2));
        await waitFor(() => expect(done).toHaveBeenCalled());
        expect(create.mock.calls[0]?.[0]).toMatchObject({
            environmentId: "env",
            source: {
                kind: "repository",
                url: "https://github.com/acme/shop",
                branch: "main",
                path: "compose.yaml"
            },
            services: [
                { key: "web", web: false },
                { key: "api", web: true }
            ]
        });
    });

    it("waits for the values the file expects, and keeps their fields", async () => {
        services = [service("db")];
        needs = [{ key: "DB_PASSWORD", secret: true }];
        open();
        const field = await screen.findByLabelText("DB_PASSWORD");
        expect(field.getAttribute("type")).toBe("password");
        expect((await submit(1)).hasAttribute("disabled")).toBe(true);
        expect(screen.getByText("1 value left")).toBeTruthy();
        fireEvent.change(field, { target: { value: "x" } });
        await waitFor(() => expect(screen.queryByText("1 value left")).toBeNull());
        expect(screen.getByLabelText("DB_PASSWORD")).toBe(field);
        expect((await submit(1)).hasAttribute("disabled")).toBe(false);
    });

    it("says why one cannot be created, and what is lost with one left out", async () => {
        services = [
            service("web", { after: ["api"] }),
            service("api"),
            service("db", { taken: true }),
            service("gpu", { problem: "context", image: null }),
            service("old", { notes: [{ code: "hostPath", path: "/srv" }] })
        ];
        open();
        expect(await screen.findByText(/already has something with this name/)).toBeTruthy();
        expect(screen.getByText("It builds from outside the repository.")).toBeTruthy();
        expect(screen.getByText("/srv on the server is not mounted.")).toBeTruthy();
        expect(screen.getByRole("checkbox", { name: "db" }).hasAttribute("disabled")).toBe(true);
        fireEvent.click(screen.getByRole("checkbox", { name: "api" }));
        expect(screen.getByText("Left out, but another service starts after it: api")).toBeTruthy();
    });

    it("stays open with the reason when it is refused", async () => {
        services = [service("web")];
        answer = { error: "web already exists in this environment." };
        open();
        fireEvent.click(await submit(1));
        expect(await screen.findByText("web already exists in this environment.")).toBeTruthy();
        expect(done).not.toHaveBeenCalled();
    });

    it("is kept as a template with the file it shows", async () => {
        services = [service("web")];
        open();
        refusal = { error: "Somebody else's template already has that name." };
        fireEvent.click(await screen.findByRole("button", { name: "Save as template" }));
        const dialog = within(await screen.findByRole("dialog"));
        fireEvent.change(dialog.getByLabelText(/^Name/), { target: { value: "Shop" } });
        fireEvent.click(dialog.getByRole("button", { name: "Save template" }));
        expect(await dialog.findByText(refusal.error!)).toBeTruthy();
        refusal = {};
        const again = dialog.getByRole("button", { name: "Save template" }) as HTMLButtonElement;
        await waitFor(() => expect(again.disabled).toBe(false));
        fireEvent.click(again);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(screen.getByRole("button", { name: "Saved" }).hasAttribute("disabled")).toBe(true);
        expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
            environmentId: "env",
            name: "Shop",
            source: { kind: "repository", branch: "main", path: "compose.yaml" }
        });
        expect(done).not.toHaveBeenCalled();
    });

    it("opens on a saved file", async () => {
        services = [service("web")];
        render(
            <MessagesWrapper>
                <NewStackForm environmentId="env" initial={null} initialText="services: {}" onDone={done} />
            </MessagesWrapper>
        );
        await submit(1);
        expect(read.mock.calls[0]?.[0]).toMatchObject({
            source: { kind: "text", text: "services: {}" }
        });
    });
});
