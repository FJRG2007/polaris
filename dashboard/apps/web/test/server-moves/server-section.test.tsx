// @vitest-environment jsdom
/** Moving a service from its settings: what is said at each step, and each refusal. */

import { MessagesWrapper } from "../setup/i18n";
import type { MoveForecast } from "@/lib/server-moves/plan";
import type { ServerMoveView } from "@/lib/server-moves/service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { MoveReply } from "@/app/(app)/apps/deploy/server-move-actions";

let move: ServerMoveView | null;
const start = vi.fn(async (): Promise<MoveReply> => ({}));
const startEmpty = vi.fn(async (): Promise<MoveReply> => ({}));
const finish = vi.fn(async (): Promise<MoveReply> => ({}));
const ahead = vi.fn(async (): Promise<MoveForecast | null> => null);

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { move }, refresh: () => undefined })
}));
vi.mock("@/app/(app)/apps/deploy/server-move-actions", () => ({
    startServerMoveAction: start,
    startOnServerAction: startEmpty,
    finishServerMoveAction: finish,
    moveForecastAction: ahead
}));
vi.mock("@/components/server-picker", () => ({
    ServerPicker: ({
        onValueChange
    }: {
        onValueChange: (id: string, server: { name: string }) => void;
    }) => <button onClick={() => onValueChange("srv-2", { name: "Madrid" })}>pick</button>
}));

const { ServerSection } = await import("@/app/(app)/apps/deploy/server-section");

const APP = { id: "app", serverId: "local", serverName: "", environmentId: "env" } as never;
const BASE: ServerMoveView = {
    state: "copying",
    from: "",
    to: "Madrid",
    copiedBytes: 1024 ** 3,
    totalBytes: 4 * 1024 ** 3,
    stopped: false,
    holds: true,
    manual: [],
    replaced: [],
    problem: null,
    finishedAt: null
};

const draw = () => render(<ServerSection app={APP} onChanged={() => undefined} />, { wrapper: MessagesWrapper });

beforeEach(() => {
    move = null;
});

it("says whether visitors wait for the last files or find it down", () => {
    move = { ...BASE, state: "releasing", stopped: true };
    expect(draw().container.textContent).toContain("Visitors wait and none is turned away.");
    cleanup();
    move = { ...BASE, holds: false };
    expect(draw().container.textContent).toContain("It will be down for a moment at the end");
    cleanup();
    move = BASE;
    expect(draw().container.textContent).not.toContain("down for a moment");
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("a move under way", () => {
    it("says how far the copy is, and that the service still runs", () => {
        move = BASE;
        const page = draw();
        const text = page.container.textContent ?? "";
        expect(text).toContain("Copying its files to Madrid. It keeps running on this server.");
        expect(text).toMatch(/1(\.0+)? Gi?B of 4(\.0+)? Gi?B/);
        expect(page.getByRole("progressbar").firstElementChild).toHaveProperty("style.width", "25%");
    });

    it("says it when the service is stopped for the last files", () => {
        move = { ...BASE, state: "releasing", stopped: true, holds: false };
        expect(draw().container.textContent).toContain("Stopped on this server to copy the last");
    });

    it("gives the record to change, and asks before cutting the old address off", async () => {
        move = {
            ...BASE,
            state: "settling",
            manual: [{ hostname: "shop.example.com", to: "192.0.2.7" }]
        };
        const page = draw();
        expect(page.container.textContent).toContain("shop.example.com");
        expect(page.container.textContent).toContain("192.0.2.7");
        fireEvent.click(page.getByRole("button", { name: "Remove the old copy now" }));
        expect(finish).not.toHaveBeenCalled();
        const dialog = await page.findByRole("dialog");
        expect(dialog.textContent).toContain("shop.example.com");
        const sure = [...dialog.querySelectorAll("button")].find(
            (one) => one.textContent === "Remove the old copy now"
        );
        fireEvent.click(sure!);
        await waitFor(() => expect(finish).toHaveBeenCalledWith("app"));
    });

    it("says why it failed and where the service is", () => {
        move = {
            ...BASE,
            state: "failed",
            problem: { code: "no-space", neededBytes: 3 * 1024 ** 3, freeBytes: 1024 ** 3 }
        };
        const text = draw().container.textContent ?? "";
        expect(text).toMatch(/needs 3(\.0+)? Gi?B and 1(\.0+)? Gi?B are free/);
        expect(text).toContain("It is running on this server, as before.");
    });
});

it("says what it will be like before anybody presses", async () => {
    ahead.mockResolvedValueOnce({
        cut: "none",
        manual: [{ hostname: "shop.example.com", to: "192.0.2.7" }],
        replaced: []
    });
    const page = draw();
    expect(ahead).not.toHaveBeenCalled();
    fireEvent.click(page.getByRole("button", { name: "pick" }));
    await page.findByText("It starts on Madrid first and then takes over. Nobody notices.");
    expect(page.container.textContent).toContain("change the DNS record of shop.example.com");
    expect(ahead).toHaveBeenCalledWith("service", "app", "srv-2");
    cleanup();

    ahead.mockResolvedValueOnce({ refused: "neighbors", detail: "cache" });
    const other = draw();
    fireEvent.click(other.getByRole("button", { name: "pick" }));
    await other.findByText(/It talks to cache/);
    expect(start).not.toHaveBeenCalled();
});

it("comes into view when its menu asked for it", () => {
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    window.history.replaceState(null, "", "/?service=app&tab=settings&at=server");
    draw();
    expect(seen).toHaveBeenCalledOnce();
    expect(window.location.search).toBe("?service=app&tab=settings");
    cleanup();
    draw();
    expect(seen).toHaveBeenCalledOnce();
});

describe("pressing Move", () => {
    async function press() {
        const page = draw();
        fireEvent.click(page.getByRole("button", { name: "pick" }));
        fireEvent.click(await page.findByRole("button", { name: /Move to Madrid/ }));
        await waitFor(() => expect(start).toHaveBeenCalledWith("app", "srv-2"));
        return page;
    }

    it("words a refusal", async () => {
        start.mockResolvedValueOnce({ refused: "deploying" });
        const page = await press();
        await page.findByText(/It is being deployed/);
        expect(startEmpty).not.toHaveBeenCalled();
    });

    it("offers to go on without the files only when the old server is gone, and asks", async () => {
        start.mockResolvedValueOnce({ refused: "old-server-away" });
        const page = await press();
        const dialog = await page.findByRole("dialog");
        expect(dialog.textContent).toContain("Start it on Madrid without its files?");
        expect(startEmpty).not.toHaveBeenCalled();
        const sure = [...dialog.querySelectorAll("button")].find(
            (one) => one.textContent === "Start without files"
        );
        fireEvent.click(sure!);
        await waitFor(() => expect(startEmpty).toHaveBeenCalledWith("app", "srv-2"));
    });
});
