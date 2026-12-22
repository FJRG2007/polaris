// @vitest-environment jsdom

/**
 * The full-screen remote as it is used: by a visitor who was lent the TV, from
 * a computer keyboard with a key held down, and when a press does not land.
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import * as kinds from "@polaris-app/places/src/lib/device-kinds";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LentActionsProvider } from "@polaris-app/places/src/screens/devices/lent-actions";

vi.mock("@polaris-app/places/src/screens/actions", () => ({}));

const { TvRemoteScreen } = await import("@polaris-app/places/src/screens/devices/tv-remote-screen");

const tv = {
    id: "tv-1",
    vendor: "tv",
    kind: "tv",
    name: "Living room",
    zone: "",
    placeId: "place-1",
    model: "",
    firmware: "",
    state: "on",
    doorState: "none",
    batteryPercent: null,
    batteryCritical: false,
    online: true,
    controllable: true,
    reading: null,
    stateAt: null,
    profile: kinds.tvProfile({
        on: true,
        volume: null,
        muted: null,
        apps: [],
        app: null,
        playing: null,
        keys: ["up", "down", "mute", "ok"],
        text: true
    })
} as unknown as kinds.DeviceView;

/** The command of each press sent, and the answers still owed. */
let sent: unknown[] = [];
let answers: ((response: Response) => void)[] = [];
const unhandled = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    answers = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.on("unhandledRejection", unhandled);
    vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
        if (!path.endsWith("/remote") || init.method !== "POST")
            return Promise.resolve(Response.json({ device: tv }));
        sent.push((JSON.parse(String(init.body)) as { command: unknown }).command);
        return new Promise<Response>((resolve) => answers.push(resolve));
    });
});
afterEach(async () => {
    while (answers.length > 0) await answer(Response.json({ device: tv }));
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.off("unhandledRejection", unhandled);
    unhandled.mockReset();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function answer(response: Response) {
    answers.shift()!(response);
    await wait(0);
}
const show = (canControl = true, lent: Record<string, readonly string[]> = {}) =>
    render(
        withMessages(
            <LentActionsProvider lent={lent}>
                <TvRemoteScreen initial={tv} canControl={canControl} />
            </LentActionsProvider>
        )
    );
const enabled = (name: string) =>
    !(screen.getByRole("button", { name }) as HTMLButtonElement).disabled;

describe("who may press", () => {
    it("is a visitor lent the TV to operate, and not one who was not", () => {
        show(false, { "tv-1": ["operate"] });
        expect(enabled("Mute sound")).toBe(true);
        cleanup();
        show(false);
        expect(enabled("Mute sound")).toBe(false);
    });
});

describe("a key held on the computer keyboard", () => {
    const up = { key: "ArrowUp", code: "ArrowUp" };

    it("waits for the TV between presses and stops when let go", async () => {
        show();
        fireEvent.keyDown(document.body, up);
        for (let n = 0; n < 30; n += 1) fireEvent.keyDown(document.body, { ...up, repeat: true });
        await wait(2000);
        expect(sent).toHaveLength(1);
        await answer(Response.json({ device: tv }));
        expect(sent).toHaveLength(2);
        await answer(Response.json({ device: tv }));
        fireEvent.keyUp(document.body, up);
        await wait(2000);
        expect(sent).toHaveLength(2);
    });

    it("stops when the window loses the keyboard", async () => {
        show();
        fireEvent.keyDown(document.body, up);
        await wait(0);
        await answer(Response.json({ device: tv }));
        fireEvent.blur(window);
        await wait(2000);
        expect(sent).toHaveLength(1);
    });

    it("presses mute once, however long it is held", async () => {
        show();
        const mute = { key: "m", code: "KeyM" };
        fireEvent.keyDown(document.body, mute);
        await wait(0);
        await answer(Response.json({ device: tv }));
        fireEvent.keyDown(document.body, { ...mute, repeat: true });
        await wait(2000);
        expect(sent).toHaveLength(1);
    });
});

describe("a press that does not land", () => {
    it.each([
        ["refused", () => Response.json({ error: "The TV did not answer." })],
        ["lost", () => new Response(null, { status: 500 })]
    ])("ends the hold when %s, with nothing left unhandled", async (_case, response) => {
        show();
        fireEvent.keyDown(document.body, { key: "ArrowUp", code: "ArrowUp" });
        await wait(0);
        await answer(response());
        await wait(2000);
        expect(sent).toHaveLength(1);
        expect(screen.getByRole("alert").textContent).not.toBe("");
        expect(unhandled).not.toHaveBeenCalled();
    });

    it.each([
        ["refused", () => Response.json({ error: "The TV did not answer." })],
        ["lost", () => new Response(null, { status: 500 })]
    ])("puts typed text back when %s", async (_case, response) => {
        show();
        fireEvent.click(screen.getByRole("button", { name: "Keyboard" }));
        const field = screen.getByRole("textbox") as HTMLInputElement;
        fireEvent.change(field, { target: { value: "hola" } });
        fireEvent.submit(field.closest("form")!);
        await wait(0);
        expect(sent).toEqual([{ action: "press", text: "hola" }]);
        expect(field.value).toBe("");
        await answer(response());
        expect(field.value).toBe("hola");
    });
});
