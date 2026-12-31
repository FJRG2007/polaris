// @vitest-environment jsdom
/**
 * The failing-disk banner, dismissed by what it says rather than by a timer.
 *
 * Dismissing it hides the banner across a remount (the localStorage dismissal
 * surviving a "restart"); a reading with the same finding counts stays hidden;
 * one where a count grew - the disk getting worse - brings it back on its own,
 * with no action from the reader.
 */

import { MessagesWrapper } from "../setup/i18n";
import { freshWebStorage } from "../helpers/memory-storage";
import type { DiskFinding } from "@/lib/disk-health/assess";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { DiskHealthAlert } from "@/app/(app)/disk-alert-actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let current: DiskHealthAlert[] = [];
const repairDiskAction = vi.fn();

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: current, refresh: () => undefined })
}));
vi.mock("@/components/use-notice-frames", () => ({ useNoticeFrames: () => undefined }));
vi.mock("@/app/(app)/disk-alert-actions", () => ({
    copyOwnDataAction: async () => ({ started: false, error: "failed" }),
    repairDiskAction
}));

const { DiskHealthBanner } = await import("@/components/disk-health-banner");

const finding = (value: number): DiskFinding => ({
    code: "mediaErrors",
    level: "critical",
    subject: "sda",
    value
});

const alert = (findings: DiskFinding[]): DiskHealthAlert => ({
    machine: "local",
    name: "Vault",
    level: "critical",
    lines: ["sda has read errors"],
    findings,
    action: "Its data is copied off at once.",
    canBackup: true,
    canRepair: false
});

describe("DiskHealthBanner dismissal", () => {
    beforeEach(() => {
        freshWebStorage();
        current = [];
    });
    afterEach(() => cleanup());

    it("hides once dismissed, across a remount, while the finding stays the same", () => {
        current = [alert([finding(1)])];
        const first = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        expect(first.queryByRole("alert")).not.toBeNull();

        fireEvent.click(first.getByRole("button", { name: "Hide for now" }));
        expect(first.queryByRole("alert")).toBeNull();
        first.unmount();

        const again = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        expect(again.queryByRole("alert")).toBeNull();
    });

    it("shows again on its own once the error count grows", () => {
        current = [alert([finding(1)])];
        const first = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        fireEvent.click(first.getByRole("button", { name: "Hide for now" }));
        expect(first.queryByRole("alert")).toBeNull();
        first.unmount();

        current = [alert([finding(50)])];
        const worse = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        expect(worse.queryByRole("alert")).not.toBeNull();
    });

    it("never times out a dismissal on its own: a day later is still hidden", () => {
        current = [alert([finding(1)])];
        const first = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        fireEvent.click(first.getByRole("button", { name: "Hide for now" }));
        first.unmount();

        const stored = JSON.parse(localStorage.getItem("polaris.diskHealth.dismissed.v3") ?? "{}");
        stored.local.at -= 7 * 24 * 60 * 60_000;
        localStorage.setItem("polaris.diskHealth.dismissed.v3", JSON.stringify(stored));

        const again = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        expect(again.queryByRole("alert")).toBeNull();
    });
});

describe("repairing a disk", () => {
    beforeEach(() => {
        freshWebStorage();
        current = [];
        repairDiskAction.mockReset();
    });
    afterEach(() => cleanup());

    it("is not offered for a disk that is failing", () => {
        current = [alert([finding(1)])];
        const page = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        expect(page.queryByRole("button", { name: "Repair" })).toBeNull();
    });

    it("asks first, then says what comes next", async () => {
        repairDiskAction.mockResolvedValue({});
        current = [{ ...alert([finding(1)]), machine: "s1", level: "warning", canRepair: true }];
        const page = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        fireEvent.click(page.getByRole("button", { name: "Repair" }));
        expect(repairDiskAction).not.toHaveBeenCalled();
        fireEvent.click(await page.findByRole("button", { name: "Restart and repair" }));
        await page.findByText(/It restarts in a minute\. This warning/);
        expect(repairDiskAction).toHaveBeenCalledWith("s1");
    });

    it("says why when it could not", async () => {
        repairDiskAction.mockResolvedValue({ error: "The disk no longer takes any changes." });
        current = [{ ...alert([finding(1)]), level: "warning", canRepair: true }];
        const page = render(<DiskHealthBanner />, { wrapper: MessagesWrapper });
        fireEvent.click(page.getByRole("button", { name: "Repair" }));
        fireEvent.click(await page.findByRole("button", { name: "Restart and repair" }));
        await page.findByText("The disk no longer takes any changes.");
    });
});
