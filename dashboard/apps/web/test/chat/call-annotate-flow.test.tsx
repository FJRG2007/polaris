// @vitest-environment jsdom

/**
 * Asking to draw on somebody's screen, from both ends: the viewer's pen asks,
 * the sharer's strip allows, and the sharer's attribute is what says who can.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallState, PeerState } from "@/app/(app)/chat/call-state";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
    AnnotateButton,
    AnnotateLayer,
    AnnotateProvider,
    AnnotateStrip
} from "@/app/(app)/chat/call-annotate";

const desktop = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("@/lib/desktop-bridge", () => ({ desktopBridge: () => desktop.current }));

afterEach(() => {
    cleanup();
    desktop.current = null;
});

function fakeCall(overrides: Partial<CallState>) {
    let heard: ((from: string, raw: unknown) => void) | null = null;
    const call = {
        participantId: "me",
        sharing: false,
        states: new Map<string, PeerState>(),
        meeting: { participants: [{ id: "viewer", name: "Ana" }] },
        setAnnotators: vi.fn(),
        sendAnnotate: vi.fn(),
        listenAnnotate: (listener: (from: string, raw: unknown) => void) => {
            heard = listener;
            return () => {
                heard = null;
            };
        },
        ...overrides
    } as unknown as CallState;
    return { call, hear: (from: string, raw: unknown) => act(() => heard?.(from, raw)) };
}

const wrap = (call: CallState, children: ReactNode) => (
    <MessagesWrapper>
        <AnnotateProvider call={call}>{children}</AnnotateProvider>
    </MessagesWrapper>
);

describe("drawing on a share", () => {
    it("asks the sharer from the pen on their screen", () => {
        const { call } = fakeCall({});
        render(wrap(call, <AnnotateButton owner="presenter" />));
        fireEvent.click(screen.getByRole("button", { name: "Ask to draw on this screen" }));
        expect(call.sendAnnotate).toHaveBeenCalledWith(["presenter"], { kind: "draw-ask" });
        expect(screen.getByRole("button", { name: "Asked to draw" })).toHaveProperty(
            "disabled",
            true
        );
    });

    it("offers the pen once the sharer's attribute names this seat", () => {
        const states = new Map<string, PeerState>([
            ["presenter", { annotators: ["me"] } as unknown as PeerState]
        ]);
        const { call } = fakeCall({ states });
        render(wrap(call, <AnnotateButton owner="presenter" />));
        fireEvent.click(screen.getByRole("button", { name: "Draw on this screen" }));
        expect(screen.getByRole("button", { name: "Put the pen down" })).toBeTruthy();
    });

    it("lets the sharer allow a request, and says so in their attribute", () => {
        const { call, hear } = fakeCall({ sharing: true });
        render(wrap(call, <AnnotateStrip />));
        hear("viewer", { kind: "draw-ask" });
        expect(screen.getByText(/Ana wants to draw on your screen/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Allow" }));
        expect(call.setAnnotators).toHaveBeenLastCalledWith("viewer");
        expect(call.sendAnnotate).toHaveBeenCalledWith(["viewer"], {
            kind: "draw-answer",
            allowed: true
        });
        fireEvent.click(screen.getByRole("button", { name: "Stop drawing" }));
        expect(call.setAnnotators).toHaveBeenLastCalledWith("");
    });

    it("ignores a request while nothing is being shared", () => {
        const { call, hear } = fakeCall({ sharing: false });
        render(wrap(call, <AnnotateStrip />));
        hear("viewer", { kind: "draw-ask" });
        expect(screen.queryByText(/wants to draw/)).toBeNull();
    });

    it("turns drawing off for the share: asking is declined without a prompt", () => {
        const { call, hear } = fakeCall({ sharing: true });
        render(wrap(call, <AnnotateStrip />));
        hear("viewer", { kind: "draw-ask" });
        fireEvent.click(screen.getByRole("button", { name: "Turn off drawing" }));
        expect(call.sendAnnotate).toHaveBeenLastCalledWith(["viewer"], {
            kind: "draw-answer",
            allowed: false
        });
        expect(screen.getByText("Drawing on your screen is off for this share.")).toBeTruthy();
        hear("viewer", { kind: "draw-ask" });
        expect(screen.queryByText(/wants to draw/)).toBeNull();
        expect(call.sendAnnotate).toHaveBeenLastCalledWith(["viewer"], {
            kind: "draw-answer",
            allowed: false
        });
        fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
        hear("viewer", { kind: "draw-ask" });
        expect(screen.getByText(/Ana wants to draw on your screen/)).toBeTruthy();
    });

    it("hands the sharer's desktop app each stroke with who drew it", () => {
        const markOnShare = vi.fn(() => Promise.resolve(true));
        const drawOnShare = vi.fn(() => Promise.resolve(true));
        desktop.current = { markOnShare, drawOnShare };
        const { call, hear } = fakeCall({ sharing: true });
        render(wrap(call, <AnnotateStrip />));
        hear("viewer", { kind: "draw-ask" });
        fireEvent.click(screen.getByRole("button", { name: "Allow" }));
        hear("viewer", stroke);
        expect(markOnShare).toHaveBeenCalledWith({
            key: "viewer/abc",
            color: "#3b82f6",
            points: [[0.5, 0.5]],
            end: false,
            name: "Ana"
        });
        expect(drawOnShare).not.toHaveBeenCalled();
    });

    it("gives an app older than names the stroke alone", () => {
        const drawOnShare = vi.fn(() => Promise.resolve(true));
        desktop.current = { drawOnShare };
        const { call, hear } = fakeCall({ sharing: true });
        render(wrap(call, <AnnotateStrip />));
        hear("viewer", { kind: "draw-ask" });
        fireEvent.click(screen.getByRole("button", { name: "Allow" }));
        hear("viewer", stroke);
        expect(drawOnShare).toHaveBeenCalledWith({
            key: "viewer/abc",
            color: "#3b82f6",
            points: [[0.5, 0.5]],
            end: false
        });
    });
});

const stroke = {
    kind: "stroke",
    on: "me",
    id: "abc",
    color: 3,
    points: [[0.5, 0.5]],
    end: false
};

describe("the strokes over a share on a viewer's screen", () => {
    it("paints a believed stroke in its pen, with the drawer's name beside it", () => {
        const calls: string[] = [];
        const context = new Proxy(
            {},
            {
                get: (_target, key) =>
                    key === "measureText"
                        ? () => ({ width: 20 })
                        : (...args: unknown[]) => calls.push(`${String(key)}(${args.join(",")})`),
                set: (_target, key, value) => {
                    calls.push(`${String(key)}=${String(value)}`);
                    return true;
                }
            }
        );
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length;
        });
        vi.stubGlobal("cancelAnimationFrame", () => undefined);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
            context as unknown as CanvasRenderingContext2D
        );
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            width: 400,
            height: 200
        } as DOMRect);
        const states = new Map<string, PeerState>([
            ["presenter", { annotators: ["viewer"] } as unknown as PeerState]
        ]);
        const { call, hear } = fakeCall({ states });
        render(wrap(call, <AnnotateLayer owner="presenter" aspect={null} />));
        hear("viewer", { ...stroke, on: "presenter", points: [[0.25, 0.5]] });
        act(() => frames.splice(0).forEach((frame) => frame(0)));
        expect(calls).toContain("strokeStyle=#3b82f6");
        expect(calls).toContain("moveTo(100,100)");
        expect(calls.some((entry) => entry.startsWith("fillText(Ana,"))).toBe(true);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("paints nothing from a seat the sharer did not let draw", () => {
        const fillText = vi.fn();
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length;
        });
        vi.stubGlobal("cancelAnimationFrame", () => undefined);
        const context = new Proxy(
            {},
            {
                get: (_t, key) => (key === "fillText" ? fillText : () => ({ width: 1 })),
                set: () => true
            }
        );
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
            context as unknown as CanvasRenderingContext2D
        );
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            width: 400,
            height: 200
        } as DOMRect);
        const { call, hear } = fakeCall({});
        render(wrap(call, <AnnotateLayer owner="presenter" aspect={null} />));
        hear("viewer", { ...stroke, on: "presenter" });
        act(() => frames.splice(0).forEach((frame) => frame(0)));
        expect(fillText).not.toHaveBeenCalled();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });
});
