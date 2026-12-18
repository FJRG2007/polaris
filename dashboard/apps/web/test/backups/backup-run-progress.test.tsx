// @vitest-environment jsdom

/**
 * The progress view of a backup run: bar, time left, steps, and a failure said
 * in plain words with what was reported kept underneath.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { JobRow } from "@/app/(app)/apps/backups/types";
import { MessagesWrapper, withMessages } from "../setup/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { BackupRunProgress } from "@/app/(app)/apps/backups/backup-run-progress";

afterEach(cleanup);

const steps = [
    { at: Date.parse("2026-12-18T12:00:00Z"), code: "started" as const },
    {
        at: Date.parse("2026-12-18T12:00:02Z"),
        code: "reading" as const,
        params: { name: "Polaris database" }
    }
];

const running = {
    doneBytes: 100_000_000,
    totalBytes: 400_000_000,
    steps,
    updatedAt: 0,
    fraction: 0.25,
    remainingMs: 180_000,
    overdue: false
};

const job = (extra: Partial<JobRow>): JobRow => ({
    id: "job",
    type: "backup",
    trigger: "manual",
    status: "running",
    startedAt: "2026-12-18T12:00:00.000Z",
    finishedAt: null,
    error: null,
    progress: running,
    ...extra
});

describe("BackupRunProgress", () => {
    it("shows the bar, what moved, the time left and the steps of a running backup", () => {
        render(<BackupRunProgress job={job({})} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
        expect(screen.getByText("About 3 minutes left")).toBeTruthy();
        expect(screen.getByText(/ of /)).toBeTruthy();
        expect(screen.getByText(/Reading Polaris database/)).toBeTruthy();
        expect(screen.getByText(/Backup started/)).toBeTruthy();
    });

    it("says it is working it out, rather than a time, when it has no total", () => {
        const progress = { ...running, totalBytes: null, fraction: null, remainingMs: null };
        render(<BackupRunProgress job={job({ progress })} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("Working out how long this will take")).toBeTruthy();
        expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBeNull();
    });

    it("says taking longer than usual once it passes the expected size", () => {
        const progress = { ...running, fraction: 0.99, remainingMs: null, overdue: true };
        render(<BackupRunProgress job={job({ progress })} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("Taking longer than usual")).toBeTruthy();
    });

    it("shows a finished backup full", () => {
        const finished = job({ status: "succeeded", finishedAt: "2026-12-18T12:05:00.000Z" });
        render(<BackupRunProgress job={finished} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("Backup finished")).toBeTruthy();
        expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    });

    it("explains a failure in plain words and keeps what was reported", () => {
        const failed = job({
            status: "failed",
            finishedAt: "2026-12-18T12:05:00.000Z",
            error: "NAS: connect ECONNREFUSED 10.0.0.2:445"
        });
        const atNas = {
            ...running,
            steps: [
                ...steps,
                {
                    at: Date.parse("2026-12-18T12:01:00Z"),
                    code: "copyFailed" as const,
                    params: { destination: "NAS" }
                }
            ]
        };
        render(<BackupRunProgress job={{ ...failed, progress: atNas }} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByText("Backup failed")).toBeTruthy();
        expect(screen.getByText(/could not reach the place the copy was going to/)).toBeTruthy();
        expect(screen.getByText(/ECONNREFUSED/)).toBeTruthy();
    });

    it("does not send the reader to Destinations when the source was the one out of reach", () => {
        const failed = job({
            status: "failed",
            finishedAt: "2026-12-18T12:05:00.000Z",
            error: "connect ECONNREFUSED 10.0.0.2:5432"
        });
        render(<BackupRunProgress job={failed} />, { wrapper: MessagesWrapper });
        expect(screen.getByText(/could not reach what it was backing up/)).toBeTruthy();
        expect(screen.queryByText(/Destinations tab/)).toBeNull();
    });

    it("says it in Spanish", () => {
        render(withMessages(<BackupRunProgress job={job({})} />, "es-ES"));
        expect(screen.getByText("Faltan unos 3 minutos")).toBeTruthy();
        expect(screen.getByText(/Leyendo Polaris database/)).toBeTruthy();
    });

    it("draws the compact form for a row of the activity list", () => {
        render(<BackupRunProgress job={job({})} compact />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
        expect(screen.queryByText(/Backup started/)).toBeNull();
    });
});
