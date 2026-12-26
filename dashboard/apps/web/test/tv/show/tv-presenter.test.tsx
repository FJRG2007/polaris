// @vitest-environment jsdom
/**
 * The presenter view on the sender's device: the notes of the slide on the TV, a
 * press that moves them at once and reaches the TV, and the TV's own remote
 * followed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));
vi.mock("@/components/i18n/client-namespaces", () => ({
    ClientMessages: ({ children }: { children: React.ReactNode }) => children
}));

const { TvPresenter } = await import("@/components/cast/tv-presenter");

const session = {
    id: "show-1",
    deviceId: "polaris:tv",
    deviceName: "Den",
    title: "Talk",
    live: false,
    state: { phase: "playing", position: null, duration: null, volume: null, muted: false, error: null },
    allowed: ["previous", "next", "goto", "stop"],
    media: "slides",
    page: 1,
    pages: 2,
    step: 0,
    pending: 0,
    elapsedMs: 0
} as never;

const deck = {
    type: "office",
    slides: [{ id: "s1" }, { id: "s2" }],
    boxes: [],
    transitions: [],
    animations: [],
    theme: [],
    backgrounds: [],
    notes: ["Open with the numbers", "Say thank you"]
};

let onTv = 1;
const sent: unknown[] = [];

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        disconnect() {}
    }
);
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/deck")) return Response.json(deck);
    if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        sent.push(body);
        if (body.command === "next") onTv = 2;
        return Response.json({ session });
    }
    return Response.json({ sessions: [{ ...(session as object), page: onTv }] });
});

afterEach(cleanup);

describe("the presenter view of a presentation on a TV", () => {
    it("shows the notes, moves on a press and follows the TV's remote", async () => {
        const closed = vi.fn();
        render(<TvPresenter session={session} onClose={closed} />);
        await screen.findByText("Open with the numbers");

        fireEvent.click(screen.getAllByRole("button", { name: "slides.next" })[0]!);
        expect(screen.getByText("Say thank you")).toBeTruthy();
        await waitFor(() => expect(sent).toEqual([{ command: "next" }]));

        onTv = 1;
        await screen.findByText("Open with the numbers", undefined, { timeout: 3_000 });

        fireEvent.click(screen.getByText("tv.presenter.stop").closest("button")!);
        await waitFor(() => expect(closed).toHaveBeenCalled());
        expect(sent.at(-1)).toEqual({ command: "stop" });
    });
});
