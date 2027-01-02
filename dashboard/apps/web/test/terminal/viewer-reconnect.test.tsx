// @vitest-environment jsdom
/**
 * The terminal viewer gets itself back: a terminal that reconnects after the
 * page opened, and a socket that drops, both end on a live screen with a fresh
 * ticket and no click.
 */

import { MessagesWrapper } from "../setup/i18n";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/terminals/actions", () => ({ openTerminalAction: vi.fn() }));
vi.mock("@/app/(app)/apps/deploy/terminal-view", () => ({
    TerminalView: () => <div data-testid="pane" />
}));

const { TerminalViewer, PANES_MS } = await import("../../src/app/(app)/terminals/terminal-viewer");

class FakeSocket {
    static OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 1;
    sent: {
        type: string;
        envelope?: { request_id: string; target?: unknown; action?: { kind: string } };
    }[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    constructor(
        readonly url: string,
        readonly ticket: string
    ) {
        FakeSocket.all.push(this);
    }
    send(data: string) {
        this.sent.push(JSON.parse(data));
    }
    close() {
        this.readyState = 3;
    }
    /** Answer the newest pane.list this socket sent. */
    panes(panes: object[] = [{ pane_id: "p1" }]) {
        const request_id = this.asked("pane.list").at(-1)!.request_id;
        this.answer({
            type: "response",
            request_id,
            envelope: { response: { status: "ok", data: { panes } } }
        });
    }
    asked(kind: string) {
        return this.sent.flatMap((frame) => (frame.envelope?.action?.kind === kind ? [frame.envelope] : []));
    }
    answer(frame: object) {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }
}

/** Real time: the first retries are a second or two apart. */
const wait = { timeout: 15_000 };
const sockets = (count: number) => waitFor(() => expect(FakeSocket.all).toHaveLength(count), wait);
const later = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 2_500)));

beforeEach(() => {
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function show(open: (id: string) => Promise<any>, inline = false, access: "view" | "control" = "view") {
    render(<TerminalViewer terminalId="t1" name="DRAGON" access={access} open={open} inline={inline} />, {
        wrapper: MessagesWrapper
    });
}

const tickets = () => {
    let n = 0;
    return vi.fn(async () => ({ ticket: `ticket-${++n}`, access: "view" as const }));
};

describe("the terminal viewer", { timeout: 60_000 }, () => {
    it("shows the terminal once it reconnects, without anybody asking", async () => {
        let online = false;
        const open = vi.fn(async () =>
            online ? { ticket: "k", access: "view" as const } : { error: "That terminal is offline right now." }
        );
        show(open);
        await waitFor(() => expect(screen.getByRole("status").textContent).toContain("offline"), wait);
        online = true;
        await sockets(1);
        const socket = FakeSocket.all.at(-1)!;
        await act(async () => void socket.onopen?.());
        await act(async () => socket.panes());
        expect(screen.getByTestId("pane")).toBeTruthy();
    });

    it("waits for a terminal that answers offline and asks again with a new ticket", async () => {
        const open = tickets();
        show(open);
        await sockets(1);
        const first = FakeSocket.all[0]!;
        await act(async () => void first.onopen?.());
        await act(async () =>
            first.answer({ type: "error", code: "offline", request_id: first.sent[0]!.envelope!.request_id })
        );
        await sockets(2);
        expect(FakeSocket.all.map((one) => one.ticket)).toEqual(["ticket-1", "ticket-2"]);
    });

    it("reconnects a dropped socket with a fresh ticket", async () => {
        const open = tickets();
        show(open);
        await sockets(1);
        const first = FakeSocket.all[0]!;
        await act(async () => void first.onopen?.());
        await act(async () => first.panes());
        await act(async () => first.onclose?.());
        await sockets(2);
        const second = FakeSocket.all[1]!;
        expect(second.ticket).toBe("ticket-2");
        await act(async () => void second.onopen?.());
        await act(async () => second.panes());
        expect(screen.getByTestId("pane")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });

    it("waits longer each time when the screen drops as soon as it is ready, instead of looping every second", async () => {
        show(tickets());
        for (const count of [1, 2, 3]) {
            await sockets(count);
            const socket = FakeSocket.all[count - 1]!;
            await act(async () => void socket.onopen?.());
            await act(async () => socket.panes());
            await act(async () => socket.onclose?.());
        }
        // The third wait is 4 s: 2.5 s later nobody has dialed again.
        await later();
        expect(FakeSocket.all).toHaveLength(3);
        await sockets(4);
    });

    it("names tabs as the terminal does, and shows one opened or closed there by itself", async () => {
        const one = { pane_id: "p1", tab_id: "1", tab_index: 0, index: 0, is_active: true, title: "npm run dev" };
        const two = { pane_id: "p2", tab_id: "2", tab_index: 1, index: 0, title: "pwsh", tab_title: "Server" };
        const settings = { pane_id: "p3", tab_id: "3", tab_index: 2, index: 0, has_terminal_session: false };
        show(tickets());
        await sockets(1);
        const socket = FakeSocket.all[0]!;
        await act(async () => void socket.onopen?.());
        await act(async () => socket.panes([one, settings]));
        const names = () => screen.getAllByRole("radio").map((tab) => tab.textContent);
        expect(names()).toEqual(["npm run dev"]);

        const again = (count: number) =>
            waitFor(() => expect(socket.asked("pane.list")).toHaveLength(count), { timeout: PANES_MS * 3 });
        await again(2);
        await act(async () => socket.panes([one, two]));
        expect(names()).toEqual(["npm run dev", "Server"]);
        await again(3);
        await act(async () => socket.panes([two]));
        expect(names()).toEqual(["Server"]);
        expect(screen.getByRole("radio").getAttribute("aria-checked")).toBe("true");
    });

    it("says which window and tab a pane is in, so a tab in the background there takes keys too", async () => {
        const open = vi.fn(async () => ({ ticket: "k", access: "control" as const }));
        show(open, false, "control");
        await sockets(1);
        const socket = FakeSocket.all[0]!;
        await act(async () => void socket.onopen?.());
        await act(async () => socket.panes([{ pane_id: "p2", tab_id: "9", window_id: "w1", tab_index: 1, index: 0 }]));
        await waitFor(() => expect(socket.asked("input.keys")).not.toHaveLength(0), wait);
        expect(socket.asked("input.keys")[0]!.target).toEqual({
            window: { type: "id", id: "w1" },
            tab: { type: "id", id: "9" },
            pane: { type: "id", id: "p2" }
        });
    });

    it("stops for a terminal that is gone", async () => {
        const open = vi.fn(async () => ({ error: "That terminal is no longer here.", final: true }));
        show(open);
        await later();
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("does not spend another use of a link on its own", async () => {
        const open = tickets();
        show(open, true);
        await sockets(1);
        await act(async () => FakeSocket.all[0]!.onclose?.());
        await later();
        expect(open).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });
});
