// @vitest-environment jsdom

/**
 * The lifecycle screens' pure parts, and the tag editor: what a row's badge
 * reads as, a run-once task's clock reading, and a tag added on Enter and
 * removed with its button, each sent to the server and drawn as it answered.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/polar/board/actions", () => ({ boardOptionsAction: vi.fn() }));

const { MessagesWrapper } = await import("../../setup/i18n");
const { TagEditor } = await import("@/components/polar/session-lifecycle/tag-editor");
const { rowTone } = await import("@/components/polar/session-lifecycle/sessions-screen");
const { draftOf, localReading } = await import("@/components/polar/session-lifecycle/scheduled-screen");

const posted: unknown[] = [];

beforeEach(() => {
    posted.length = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: { body: string }) => {
            const body = JSON.parse(init.body) as { action: string; tags: string[] };
            posted.push(body);
            const tags = body.action === "add" ? ["bug", ...body.tags] : [];
            return new Response(JSON.stringify({ value: { tags } }), { status: 200 });
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the lifecycle screens", () => {
    it("draw a failed session in danger and one waiting on its person in warning", () => {
        expect(rowTone({ failed: true, live: true, state: "idle" })).toBe("danger");
        expect(rowTone({ failed: false, live: true, state: "waiting" })).toBe("warning");
        expect(rowTone({ failed: false, live: true, state: "working" })).toBe("primary");
        expect(rowTone({ failed: false, live: false, state: "stopped" })).toBe("neutral");
    });

    it("read a run-once moment back on its own zone's clock for the editor", () => {
        expect(localReading("2026-12-01T08:00:00.000Z", "Europe/Madrid")).toBe("2026-12-01T09:00");
        expect(localReading("2026-12-01T08:00:00.000Z", "Not/AZone")).toBe("");
        const draft = draftOf({
            id: "t",
            name: "n",
            kind: "once",
            schedule: "",
            scheduleText: "",
            runOnceAt: "2026-12-01T08:00:00.000Z",
            timezone: "America/New_York",
            target: "session",
            repoId: null,
            repoFullName: "",
            cli: "claude",
            sessionId: "s",
            sessionTitle: "S",
            prompt: "p",
            enabled: true,
            notify: false,
            endedReason: null,
            events: [],
            extraRepoIds: [],
            archiveEmpty: false,
            nextRunAt: null,
            lastRunAt: null,
            lastRun: null
        });
        expect(draft).toMatchObject({ runAt: "2026-12-01T03:00", target: "session", sessionId: "s", notify: false });
        expect(draft.schedule).toBe("0 9 * * 1-5");
    });
});

describe("the tag editor", () => {
    it("adds what is typed on Enter, normalized, and shows the server's answer", async () => {
        const changed = vi.fn();
        render(
            <MessagesWrapper>
                <TagEditor sessionId="s" tags={["bug"]} onChange={changed} />
            </MessagesWrapper>
        );
        const field = screen.getByRole("textbox");
        fireEvent.change(field, { target: { value: "Release Blocker" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(changed).toHaveBeenCalledWith(["bug", "release-blocker"]));
        expect(posted[0]).toEqual({ action: "add", sessionId: "s", tags: ["release-blocker"] });
    });

    it("removes a tag with its button", async () => {
        const changed = vi.fn();
        render(
            <MessagesWrapper>
                <TagEditor sessionId="s" tags={["bug"]} onChange={changed} />
            </MessagesWrapper>
        );
        fireEvent.click(screen.getByRole("button", { name: /bug/ }));
        await waitFor(() => expect(changed).toHaveBeenCalledWith([]));
        expect(posted[0]).toEqual({ action: "remove", sessionId: "s", tags: ["bug"] });
    });

    it("refuses a tag that cannot be one, without asking the server", async () => {
        render(
            <MessagesWrapper>
                <TagEditor sessionId="s" tags={[]} onChange={vi.fn()} />
            </MessagesWrapper>
        );
        const field = screen.getByRole("textbox");
        fireEvent.change(field, { target: { value: "<script>" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(posted).toHaveLength(0);
    });
});
