// @vitest-environment jsdom
/**
 * The preview beside a Code thread: it comes forward when the session starts a
 * web server, reloads once a burst of the agent's writes settles, and draws the
 * page at a phone's or a tablet's width. Fixture data throughout.
 */

import { withMessages } from "../../setup/i18n";
import type { SessionView } from "@/lib/agents/session-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const ports = { open: [] as number[], command: "" };
const started: string[] = [];

// Sharing a result asks the server, which reads the whole environment.
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("@/components/agents/sessions/sessions-polls", () => ({
    sessionPreview: async () => ({
        answer: { kind: "ports", base: "/api/agents/preview/s-1/sig", open: ports.open, inside: [], command: ports.command }
    }),
    sessionFiles: async () => ({ answer: { kind: "files", files: [], truncated: false } })
}));
vi.mock("@/components/agents/sessions/actions", () => ({
    openAgentInterfaceAction: async () => ({}),
    startSessionPreviewAction: async (id: string) => {
        started.push(id);
        return {};
    }
}));
vi.mock("@/components/agents/sessions/session-changes", () => ({ SessionChanges: () => null }));
vi.mock("@/components/agents/sessions/session-pr-tab", () => ({ SessionPullTab: () => null }));
vi.mock("@/components/agents/sessions/session-artifacts", () => ({ SessionArtifacts: () => null }));
vi.mock("@/app/(app)/apps/deploy/terminal-panel", () => ({ TerminalPanel: () => null }));

const { PolarCodeWorkspace } = await import("@/components/polar/polar-code-workspace");

const SESSION = {
    id: "s-1",
    title: "Fixture task",
    repoId: "r-1",
    repoFullName: "",
    place: "local",
    state: "working"
} as unknown as SessionView;

function draw(
    lastEdit: string | null,
    onPick?: (element: unknown) => void,
    session: SessionView = SESSION,
    live = true
) {
    return withMessages(
        <PolarCodeWorkspace
            open
            onOpenChange={() => undefined}
            session={session}
            branch=""
            live={live}
            lastEdit={lastEdit}
            onPick={onPick}
        />
    );
}

const PICKED = {
    type: "polaris-picker",
    action: "picked",
    element: {
        tag: "h1",
        selector: "main > h1",
        html: "<h1>Hi</h1>",
        url: "/",
        box: { x: 0, y: 0, width: 100, height: 40 },
        source: null
    }
};

beforeEach(() => {
    ports.open = [];
    ports.command = "";
    started.length = 0;
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("PolarCodeWorkspace preview", () => {
    it("brings the preview forward when the session serves a page", async () => {
        ports.open = [5173];
        render(draw(null));
        const frame = await screen.findByTitle("Preview of port 5173");
        expect(frame.getAttribute("src")).toBe("/api/agents/preview/s-1/sig/5173/");
        // Never the parent's origin.
        expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    });

    it("reloads once the agent's writes settle, not on the edit already shown", async () => {
        ports.open = [3000];
        const view = render(draw("2026-11-16T10:00:00.000Z"));
        const first = await screen.findByTitle("Preview of port 3000");
        vi.useFakeTimers();
        await act(async () => {
            vi.advanceTimersByTime(5_000);
        });
        expect(screen.getByTitle("Preview of port 3000")).toBe(first);

        view.rerender(draw("2026-11-16T10:00:01.000Z"));
        view.rerender(draw("2026-11-16T10:00:02.000Z"));
        await act(async () => {
            vi.advanceTimersByTime(500);
        });
        expect(screen.getByTitle("Preview of port 3000")).toBe(first);
        await act(async () => {
            vi.advanceTimersByTime(1_500);
        });
        expect(screen.getByTitle("Preview of port 3000")).not.toBe(first);
    });

    it("leaves the page alone when following the agent's writes is off", async () => {
        ports.open = [3000];
        const view = render(draw(null));
        const first = await screen.findByTitle("Preview of port 3000");
        fireEvent.click(screen.getByRole("switch", { name: "Reload when the agent changes a file" }));
        vi.useFakeTimers();
        view.rerender(draw("2026-11-16T10:00:01.000Z"));
        await act(async () => {
            vi.advanceTimersByTime(5_000);
        });
        expect(screen.getByTitle("Preview of port 3000")).toBe(first);
    });

    it("draws the page at a phone's width", async () => {
        ports.open = [3000];
        render(draw(null));
        const frame = await screen.findByTitle("Preview of port 3000");
        expect(frame.style.width).toBe("");
        fireEvent.click(screen.getByRole("radio", { name: "Phone" }));
        expect(screen.getByTitle("Preview of port 3000").style.width).toBe("375px");
    });

    it("takes a picked element from the preview's frame only, cleaned", async () => {
        ports.open = [3000];
        const picked: unknown[] = [];
        render(draw(null, (element) => picked.push(element)));
        const frame = (await screen.findByTitle("Preview of port 3000")) as HTMLIFrameElement;
        const told: unknown[] = [];
        frame.contentWindow!.postMessage = ((message: unknown) => told.push(message)) as never;
        fireEvent.click(screen.getByRole("button", { name: "Pick an element for your message" }));
        expect(told).toContainEqual({ type: "polaris-picker", action: "start" });
        expect(screen.getByRole("status").textContent).toContain("Click an element");

        // Not the frame, or not its opaque origin: ignored.
        window.dispatchEvent(new MessageEvent("message", { data: PICKED, origin: "null", source: window }));
        window.dispatchEvent(
            new MessageEvent("message", { data: PICKED, origin: "https://elsewhere.test", source: frame.contentWindow })
        );
        expect(picked).toEqual([]);

        await act(async () => {
            window.dispatchEvent(new MessageEvent("message", { data: PICKED, origin: "null", source: frame.contentWindow }));
        });
        expect(picked).toEqual([{ ...PICKED.element, html: "<h1>Hi</h1>" }]);
        expect(screen.queryByRole("status")).toBeNull();
    });

    it("offers no picker without somewhere to send what it picks", async () => {
        ports.open = [3000];
        render(draw(null));
        await screen.findByTitle("Preview of port 3000");
        expect(screen.queryByRole("button", { name: "Pick an element for your message" })).toBeNull();
    });

    describe("the dev-server start", () => {
        const openPreview = () => fireEvent.click(screen.getByRole("radio", { name: "Live preview" }));

        it("is offered on a running container session whose repository has a command", async () => {
            ports.command = "npm run dev";
            render(draw(null));
            openPreview();
            fireEvent.click(await screen.findByRole("button", { name: "Start the dev server" }));
            expect(await screen.findByText("Starting. The preview opens once it listens.")).toBeTruthy();
            expect(started).toEqual(["s-1"]);
        });

        it("is not offered on a session that has ended, and says why", async () => {
            ports.command = "npm run dev";
            render(draw(null, undefined, SESSION, false));
            openPreview();
            expect(await screen.findByText("This session is not running, so there is nothing to preview.")).toBeTruthy();
            expect(screen.queryByRole("button", { name: "Start the dev server" })).toBeNull();
        });

        it("is not offered on a session outside a container Polaris manages, and says why", async () => {
            ports.command = "npm run dev";
            render(draw(null, undefined, { ...SESSION, place: "host" } as SessionView));
            openPreview();
            expect(
                await screen.findByText("Previews are only here while the session runs on a machine Polaris manages.")
            ).toBeTruthy();
            expect(screen.queryByRole("button", { name: "Start the dev server" })).toBeNull();
        });

        it("is not offered without a repository or a command", async () => {
            ports.command = "npm run dev";
            const view = render(draw(null, undefined, { ...SESSION, repoId: null } as SessionView));
            openPreview();
            expect(await screen.findByText("No web server is running in this session yet.")).toBeTruthy();
            expect(screen.queryByRole("button", { name: "Start the dev server" })).toBeNull();
            view.unmount();

            ports.command = "";
            render(draw(null));
            openPreview();
            expect(await screen.findByText("No web server is running in this session yet.")).toBeTruthy();
            expect(screen.queryByRole("button", { name: "Start the dev server" })).toBeNull();
        });
    });
});
