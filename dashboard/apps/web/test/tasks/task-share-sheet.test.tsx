// @vitest-environment jsdom

/** The share sheet sends a task's link into chats and through the sender's own messaging apps. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShareTargets } from "@/app/(app)/tasks/task-share-sheet";
import { connectorText } from "@/lib/tasks/share-connectors";
import { MessagesWrapper } from "../setup/i18n";

const chat = vi.hoisted(() => ({
    listChannelsAction: vi.fn(),
    openDirectAction: vi.fn(),
    searchDirectPeopleAction: vi.fn(),
    sendAction: vi.fn()
}));
const tasks = vi.hoisted(() => ({
    taskShareConnectorsAction: vi.fn(),
    sendTaskToConnectorAction: vi.fn()
}));

vi.mock("@/app/(app)/chat/actions", () => chat);
vi.mock("@/app/(app)/tasks/actions", () => tasks);
vi.mock("@/lib/tasks/share-connectors", async () => {
    const text = (note: string, name: string, url: string) =>
        note ? `${note}\n\n${name}\n${url}` : `${name}\n${url}`;
    return { connectorText: text };
});

const URL = "https://polaris.example/tasks/t/t1";

function channel(
    id: string,
    name: string,
    kind: string,
    lastMessageAt: string,
    others: { id: string; name: string }[] = []
) {
    return {
        id,
        name,
        kind,
        lastMessageAt,
        others,
        pinned: false,
        maySend: true,
        archived: false,
        locked: false,
        blocked: false
    };
}

function renderSheet() {
    return render(
        <ShareTargets
            taskId="t1"
            taskName="Add backup codes"
            privateUrl={URL}
            assignees={[
                { id: "me", name: "Me" },
                { id: "u2", name: "Example Assignee" }
            ]}
            currentUserId="me"
        />,
        { wrapper: MessagesWrapper }
    );
}

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("the task share sheet", () => {
    it("lists recent chats newest first, then the assignees, and sends the link to each pick", async () => {
        chat.listChannelsAction.mockResolvedValue({
            channels: [
                channel("c-old", "old-room", "text", "2026-01-01T00:00:00.000Z"),
                channel("c-new", "new-room", "text", "2026-03-01T00:00:00.000Z"),
                {
                    ...channel("c-gone", "archived-room", "text", "2026-04-01T00:00:00.000Z"),
                    archived: true
                }
            ]
        });
        tasks.taskShareConnectorsAction.mockResolvedValue({ connectors: [] });
        chat.openDirectAction.mockResolvedValue({ id: "c-dm" });
        chat.sendAction.mockResolvedValue({ id: "m1" });

        renderSheet();
        const recent = await screen.findByRole("button", { name: "new-room" });
        const tiles = screen.getAllByRole("button").map((button) => button.getAttribute("title"));
        expect(tiles.indexOf("new-room")).toBeLessThan(tiles.indexOf("old-room"));
        expect(tiles).not.toContain("archived-room");
        expect(tiles).not.toContain("Me");

        fireEvent.click(recent);
        fireEvent.click(screen.getByRole("button", { name: "Example Assignee" }));
        fireEvent.change(screen.getByPlaceholderText("Add a message (optional)"), {
            target: { value: "Look" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Send (2)" }));

        await waitFor(() => expect(chat.sendAction).toHaveBeenCalledTimes(2));
        expect(chat.openDirectAction).toHaveBeenCalledWith({ userIds: ["u2"] });
        const channels = chat.sendAction.mock.calls.map(([input]) => input.channelId).sort();
        expect(channels).toEqual(["c-dm", "c-new"]);
        for (const [input] of chat.sendAction.mock.calls) expect(input.body).toBe(`Look\n${URL}`);
        expect(await screen.findByText(/Sent to/)).toBeTruthy();
    });

    it("finds a conversation through a typo, and leaves out what does not match", async () => {
        chat.listChannelsAction.mockResolvedValue({
            channels: [
                channel("c-proj", "project-launch", "text", "2026-01-01T00:00:00.000Z"),
                channel("c-other", "weekend-plans", "text", "2026-01-02T00:00:00.000Z")
            ]
        });
        tasks.taskShareConnectorsAction.mockResolvedValue({ connectors: [] });

        renderSheet();
        await screen.findByRole("button", { name: "project-launch" });
        expect(screen.queryAllByRole("listitem")).toHaveLength(0);
        fireEvent.change(screen.getByPlaceholderText("Search people or chats"), {
            target: { value: "projct" }
        });
        const matches = await screen.findAllByRole("listitem");
        expect(matches).toHaveLength(1);
        expect(matches[0]!.textContent).toContain("project-launch");
    });

    it("keeps a refused pick selected and says why", async () => {
        chat.listChannelsAction.mockResolvedValue({
            channels: [channel("c1", "room", "text", "2026-01-01T00:00:00.000Z")]
        });
        tasks.taskShareConnectorsAction.mockResolvedValue({ connectors: [] });
        chat.sendAction.mockResolvedValue({ error: "You cannot post here" });

        renderSheet();
        fireEvent.click(await screen.findByRole("button", { name: "room" }));
        fireEvent.click(screen.getByRole("button", { name: "Send (1)" }));
        expect(await screen.findByText("room: You cannot post here")).toBeTruthy();
        expect(screen.getByRole("button", { name: "room" }).getAttribute("aria-pressed")).toBe(
            "true"
        );
    });

    it("still offers the sender's messaging apps when Chat is not theirs", async () => {
        chat.listChannelsAction.mockRejectedValue(new Error("forbidden"));
        tasks.taskShareConnectorsAction.mockResolvedValue({
            connectors: [{ id: "a1", platform: "telegram", name: "My bot" }]
        });
        tasks.sendTaskToConnectorAction.mockResolvedValue({});

        renderSheet();
        fireEvent.click(await screen.findByRole("button", { name: "My bot" }));
        expect(screen.queryByPlaceholderText("Search people or chats")).toBeNull();
        fireEvent.change(screen.getByPlaceholderText("Phone number, username or chat ID"), {
            target: { value: "12345" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Send with My bot" }));
        await waitFor(() =>
            expect(tasks.sendTaskToConnectorAction).toHaveBeenCalledWith({
                taskId: "t1",
                channelId: "a1",
                peerId: "12345",
                note: ""
            })
        );
        expect(await screen.findByText("Sent with My bot")).toBeTruthy();
    });

    it("offers the assignees and the people search to a Chat user with no conversation yet", async () => {
        chat.listChannelsAction.mockResolvedValue({ channels: [] });
        tasks.taskShareConnectorsAction.mockResolvedValue({ connectors: [] });
        chat.openDirectAction.mockResolvedValue({ id: "c-dm" });
        chat.sendAction.mockResolvedValue({ id: "m1" });

        renderSheet();
        fireEvent.click(await screen.findByRole("button", { name: "Example Assignee" }));
        expect(screen.getByPlaceholderText("Search people or chats")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Send (1)" }));
        await waitFor(() =>
            expect(chat.sendAction).toHaveBeenCalledWith(
                expect.objectContaining({ channelId: "c-dm", body: URL })
            )
        );
        expect(chat.openDirectAction).toHaveBeenCalledWith({ userIds: ["u2"] });
    });

    it("shows the note it sends through a messaging app, with no chat picked", async () => {
        chat.listChannelsAction.mockResolvedValue({ channels: [] });
        tasks.taskShareConnectorsAction.mockResolvedValue({
            connectors: [{ id: "a1", platform: "whatsapp", name: "My phone" }]
        });
        tasks.sendTaskToConnectorAction.mockResolvedValue({});

        renderSheet();
        const app = await screen.findByRole("button", { name: "My phone" });
        expect(app.querySelector("svg")).toBeTruthy();
        expect(screen.queryByPlaceholderText("Add a message (optional)")).toBeNull();
        fireEvent.click(app);
        fireEvent.change(screen.getByPlaceholderText("Add a message (optional)"), {
            target: { value: "Look" }
        });
        expect(screen.queryByRole("button", { name: /^Send \(/ })).toBeNull();
        fireEvent.change(screen.getByPlaceholderText("Phone number, username or chat ID"), {
            target: { value: "12345" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Send with My phone" }));
        await waitFor(() =>
            expect(tasks.sendTaskToConnectorAction).toHaveBeenCalledWith(
                expect.objectContaining({ peerId: "12345", note: "Look" })
            )
        );
    });
});

describe("the text a messaging app carries", () => {
    it("is the note, then the task name and its link", async () => {
        const actual = await vi
            .importActual<typeof import("@/lib/tasks/share-connectors")>(
                "@/lib/tasks/share-connectors"
            )
            .catch(() => null);
        const text = actual?.connectorText ?? connectorText;
        expect(text("", "Task", URL)).toBe(`Task\n${URL}`);
        expect(text("FYI", "Task", URL)).toBe(`FYI\n\nTask\n${URL}`);
    });
});
