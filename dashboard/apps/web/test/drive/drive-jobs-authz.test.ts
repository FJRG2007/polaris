/**
 * The paths a job still has pending are told only for a folder the reader may
 * read: the connection and the folder are both named by the browser.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    class DriveAccessError extends Error {}
    class DriveLockedError extends Error {}
    return {
        DriveAccessError,
        DriveLockedError,
        authorizeDrive: vi.fn(),
        pathsInFlight: vi.fn(async () => new Set(["private/payroll.xlsx"]))
    };
});

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "u1", isAdmin: false }),
    requirePermission: async () => ({ id: "u1", isAdmin: false })
}));
vi.mock("@/lib/drive-authz", () => ({
    authorizeDrive: mocks.authorizeDrive,
    authorizeDrivePaths: async () => undefined,
    requireDriveDriver: async () => undefined,
    DriveAccessError: mocks.DriveAccessError,
    DriveLockedError: mocks.DriveLockedError
}));
vi.mock("@/lib/drive-jobs", () => ({
    listDriveJobs: async () => [],
    pathsInFlight: mocks.pathsInFlight
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { driveJobsAction } = await import("@/app/(app)/drive/actions");

beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorizeDrive.mockResolvedValue(undefined);
});

describe("driveJobsAction", () => {
    it("says nothing about a folder the reader may not read", async () => {
        for (const refusal of [mocks.DriveAccessError, mocks.DriveLockedError]) {
            mocks.authorizeDrive.mockRejectedValueOnce(new refusal());
            await expect(driveJobsAction("theirs", "private")).resolves.toEqual({
                jobs: [],
                going: []
            });
        }
        expect(mocks.authorizeDrive).toHaveBeenCalledWith("u1", "theirs", "private", "read");
        expect(mocks.pathsInFlight).not.toHaveBeenCalled();
    });

    it("tells a reader of the folder what is on its way out of it", async () => {
        await expect(driveJobsAction("mine", "private")).resolves.toEqual({
            jobs: [],
            going: ["private/payroll.xlsx"]
        });
    });
});
