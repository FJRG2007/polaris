// @vitest-environment jsdom

/** What a restore says it put back, and how a restore under way or broken is said. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { JobRow } from "@/app/(app)/apps/backups/types";
import { parseProgress, restoredOf, viewProgress } from "@/lib/backups/progress";
import { BackupRunProgress } from "@/app/(app)/apps/backups/backup-run-progress";

afterEach(cleanup);

const job = (status: string, restored?: unknown, error: string | null = null): JobRow => {
    const stored = parseProgress(JSON.stringify({ doneBytes: 1, totalBytes: null, steps: [], updatedAt: 0, restored }));
    return {
        id: "j",
        type: "restore",
        trigger: "manual",
        status,
        startedAt: "2026-12-31T10:00:00.000Z",
        finishedAt: null,
        error,
        progress: viewProgress(stored!, { status, startedAt: 0 }, 1)
    };
};
const show = (row: JobRow) => render(<BackupRunProgress job={row} />, { wrapper: MessagesWrapper });

describe("a restore's report", () => {
    it("names what came back, the largest first, and adds it up", () => {
        const report = restoredOf("tables", [
            { name: "users", rows: 3 },
            { name: "orders", rows: 1200 }
        ]);
        expect(report.items.map((item) => item.name)).toEqual(["orders", "users"]);
        show(job("succeeded", report));
        expect(screen.getByText("Restored")).toBeTruthy();
        expect(screen.getByText(/2 tables are back/).textContent).toMatch(/1,203 rows/);
        expect(screen.getByText("orders")).toBeTruthy();
    });

    it("gives no total when a table was not counted", () => {
        const report = restoredOf("tables", [
            { name: "a", rows: null },
            { name: "b", rows: 1 }
        ]);
        expect(report.rows).toBeNull();
        show(job("succeeded", report));
        expect(screen.getByText(/2 tables are back/).textContent).not.toMatch(/row/);
        expect(screen.getByText("Not counted")).toBeTruthy();
    });

    it("keeps fifty names of thousands, and the count of all", () => {
        const report = restoredOf("tables", Array.from({ length: 4000 }, (_, at) => ({ name: `t${at}`, rows: at })));
        expect(report).toMatchObject({ count: 4000 });
        expect(report.items).toHaveLength(50);
        show(job("succeeded", report));
        expect(screen.getByText(/3,950 more/)).toBeTruthy();
    });

    it("warns that a copy held nothing", () => {
        show(job("succeeded", { unit: "files", count: 0, rows: null, items: [] }));
        expect(screen.getByText(/held nothing/)).toBeTruthy();
    });

    it("speaks of a restore, not of a backup", () => {
        show(job("running"));
        expect(screen.getByText("Restoring")).toBeTruthy();
        cleanup();
        show(job("failed", undefined, "psql: no"));
        expect(screen.getByText("The restore did not finish")).toBeTruthy();
        expect(screen.getByText(/psql: no/)).toBeTruthy();
    });

    it("ignores a stored report it cannot read", () => {
        expect(parseProgress(JSON.stringify({ restored: { unit: "cats" } }))?.restored).toBeUndefined();
    });
});
