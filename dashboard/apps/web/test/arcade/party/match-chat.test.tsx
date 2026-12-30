// @vitest-environment jsdom

/** The match chat on screen: the chat's own components, with the game's on top. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Bubbles, ChatDock, type Room } from "../../../../arcade/src/screens/party/chat";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        chatThread: {
            ChatThread: (props: { channelId: string; onSent: (body: string) => void }) => (
                <button type="button" onClick={() => props.onSent("good move")}>
                    thread {props.channelId}
                </button>
            ),
            SeatChat: ({ lines }: { lines: { body: string }[] }) => (
                <div>seats {lines.map((line) => line.body).join()}</div>
            )
        }
    }
}));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => key
}));

afterEach(cleanup);

const say = vi.fn(async () => null);

function dock(room: Room) {
    render(
        <ChatDock
            code="ABC123"
            room={room}
            lines={[{ id: 1, playerId: "p1", name: "Ana", text: "hi" }]}
            fresh={[]}
            playerId="p2"
            say={say}
        />
    );
    fireEvent.click(screen.getByRole("button", { name: "party.chatOpen" }));
}

describe("the match chat", () => {
    it("draws the match's conversation and floats what is said in it", async () => {
        dock({ guests: false, channelId: "room-1" });
        await act(async () => void fireEvent.click(screen.getByText("thread room-1")));
        expect(say).toHaveBeenCalledWith({ type: "chat", text: "good move" });
        expect(screen.getByRole("link", { name: "party.chatFull" }).getAttribute("href")).toBe(
            "/chat/c/room-1"
        );
    });

    it("waits for a second account before there is a conversation", () => {
        dock({ guests: false, channelId: null });
        expect(screen.getByText("party.chatWaiting")).toBeTruthy();
    });

    it("talks between seats where a guest may sit, keeping quick reactions", async () => {
        dock({ guests: true, channelId: null });
        expect(screen.getByText("seats hi")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "party.reactions.fire" }));
        });
        expect(say).toHaveBeenCalledWith({ type: "react", reaction: "fire" });
    });

    it("floats a reaction over the table", () => {
        render(<Bubbles messages={[{ id: 2, playerId: "p1", name: "Ana", reaction: "fire" }]} />);
        expect(document.querySelector("[data-bubble]")?.textContent).toContain("Ana");
    });
});
