// @vitest-environment jsdom

/**
 * A resource's page on screen: a finished backup shows up without a reload, a
 * refused last copy turns into the typed confirmation instead of a dead end, a
 * failed attempt is not described as "all 0" copies, and a copy being deleted is
 * watched until it is gone.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { PointRow } from "@/app/(app)/apps/backups/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    backUpNowAction: vi.fn(),
    restoreAction: vi.fn(),
    listPointsAction: vi.fn(),
    pointCountsAction: vi.fn(),
    deletePointsAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/backups/actions", () => actions);
vi.mock("@/lib/read-json", () => ({
    readReasonText: () => "unreadable",
    readJson: async () => ({
        ok: true,
        value: {
            resource: { id: "one", name: "World", kind: "deploy-volume", kindLabel: "Volume" },
            jobs: []
        }
    })
}));

const { ResourceDetailView } =
    await import("@/app/(app)/apps/backups/[resourceId]/resource-detail");

const copy = {
    id: "copy",
    destinationId: "nas",
    destinationName: "Office NAS",
    destinationKind: "connection",
    status: "available",
    error: null,
    sizeBytes: 1,
    sealed: true,
    downloadable: true
};

const point = (id: string, extra: Partial<PointRow> = {}): PointRow => ({
    id,
    takenAt: "2026-12-01T10:00:00.000Z",
    expiresAt: null,
    status: "available",
    sizeBytes: 1,
    error: null,
    restorable: true,
    busy: false,
    copies: [copy],
    ...extra
});

let rows: PointRow[] = [];
let resource = 0;

/** Each test reads a resource of its own: the table remembers rows per resource. */
const draw = () =>
    render(<ResourceDetailView resourceId={`resource-${++resource}`} />, {
        wrapper: MessagesWrapper
    });

const trash = () => screen.findAllByRole("button", { name: "Delete this backup" });

beforeEach(() => {
    rows = [point("a")];
    actions.listPointsAction.mockImplementation(async () => ({ items: rows, next: null }));
    actions.pointCountsAction.mockResolvedValue({ total: 2, restorable: 2 });
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("the copies of one resource", () => {
    it("shows the copy a manual backup just made, and keeps why it failed", async () => {
        actions.backUpNowAction.mockImplementation(async () => {
            rows = [point("b", { status: "failed", copies: [], error: "Disk full" }), ...rows];
            return { error: "The dump failed" };
        });
        draw();
        expect(await trash()).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
        await waitFor(() => expect(screen.getByText("Disk full")).toBeTruthy());
        expect(await trash()).toHaveLength(2);
        expect(actions.pointCountsAction).toHaveBeenCalledTimes(2);
        expect(await screen.findByText("The dump failed")).toBeTruthy();
    });

    it("asks for the name when the server says it is the last one", async () => {
        actions.deletePointsAction.mockResolvedValueOnce({ error: "refused", last: true });
        actions.deletePointsAction.mockResolvedValueOnce({ skipped: 0 });
        draw();
        fireEvent.click((await trash())[0]!);
        const dialog = within(await screen.findByRole("dialog"));
        fireEvent.click(dialog.getByRole("button", { name: "Delete everywhere" }));
        fireEvent.change(await dialog.findByRole("textbox"), { target: { value: "World" } });
        await waitFor(() =>
            expect(
                dialog.getByRole("button", { name: "Delete everywhere" }).hasAttribute("disabled")
            ).toBe(false)
        );
        fireEvent.click(dialog.getByRole("button", { name: "Delete everywhere" }));
        await waitFor(() => expect(actions.deletePointsAction).toHaveBeenCalledTimes(2));
        const sent = actions.deletePointsAction.mock.calls.map(([input]) => input.acknowledgeLast);
        expect(sent).toEqual([false, true]);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("chooses a run of copies with Shift and deletes them in one request", async () => {
        rows = ["a", "b", "c", "d"].map((id) => point(id));
        actions.pointCountsAction.mockResolvedValue({ total: 4, restorable: 4 });
        actions.deletePointsAction.mockImplementation(async () => {
            rows = [point("d")];
            return { skipped: 0 };
        });
        draw();
        const boxes = () => screen.getAllByRole("checkbox", { name: /^Select the copy from/ });
        expect(await trash()).toHaveLength(4);
        fireEvent.click(boxes()[0]!);
        fireEvent.click(boxes()[2]!, { shiftKey: true });
        await waitFor(() =>
            expect(boxes().map((box) => (box as HTMLInputElement).checked)).toEqual([true, true, true, false])
        );

        fireEvent.click(screen.getByRole("button", { name: "Delete 3" }));
        const dialog = within(await screen.findByRole("dialog"));
        expect(dialog.getByText("Delete 3 copies?")).toBeTruthy();
        fireEvent.click(dialog.getByRole("button", { name: "Delete everywhere" }));

        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(actions.deletePointsAction).toHaveBeenCalledTimes(1);
        expect(actions.deletePointsAction.mock.calls[0]![0]).toMatchObject({
            pointIds: ["a", "b", "c"],
            acknowledgeLast: false
        });
        await waitFor(() => expect(boxes()).toHaveLength(1));
        expect((boxes()[0] as HTMLInputElement).checked).toBe(false);
    });

    it("says a failed attempt left no copy", async () => {
        rows = [point("a", { status: "failed", restorable: false, copies: [] })];
        draw();
        fireEvent.click((await trash())[0]!);
        expect((await screen.findByRole("dialog")).textContent).toContain(
            "This attempt left no copy."
        );
    });

    it("watches a copy being deleted until it is gone", async () => {
        rows = [point("a", { status: "deleting", busy: true, restorable: false }), point("b")];
        draw();
        expect(await screen.findByText("Being deleted")).toBeTruthy();
        rows = [point("b")];
        await waitFor(() => expect(screen.queryByText("Being deleted")).toBeNull(), {
            timeout: 5000
        });
        expect(await trash()).toHaveLength(1);
    }, 10_000);
});
