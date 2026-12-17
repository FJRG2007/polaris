// @vitest-environment jsdom

/**
 * The share dialog on an organization's Drive.
 *
 * What the organization's external sharing level forbids is shown off with the
 * reason, never offered and then refused; what it allows says so once, as an
 * "outside your organization" notice; and the three presets are there.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

type Level = "anyone" | "guests" | "existing" | "members";
const reads = {
    itemShares: vi.fn(),
    myShareGroups: vi.fn(async () => [])
};

vi.mock("../../src/app/(app)/drive/drive-reads", () => reads);
vi.mock("../../src/app/(app)/drive/sharing-actions", () => ({
    findSharePeopleAction: vi.fn(async () => []),
    findShareOrgsAction: vi.fn(async () => []),
    inviteByEmailAction: vi.fn(async () => ({})),
    revokeInviteAction: vi.fn(async () => ({})),
    shareItemAction: vi.fn(async () => ({})),
    stopSharingAction: vi.fn(async () => ({}))
}));
vi.mock("@/components/display-format", () => ({
    useDisplayFormat: () => ({ date: (value: string) => value })
}));

const { PeopleShareDialog } = await import("@/app/(app)/drive/people-share-dialog");

function shelf(level: Level | null) {
    reads.itemShares.mockResolvedValue({
        people: [],
        invites: [],
        context:
            level === null
                ? { orgId: null, orgName: null, level: "anyone" }
                : { orgId: "org-1", orgName: "Acme", level }
    });
}

function open() {
    return render(
        <MessagesWrapper>
            <PeopleShareDialog
                target={{ connectionId: "org-1", path: "demos", name: "demos", isDir: true }}
                onOpenChange={() => undefined}
            />
        </MessagesWrapper>
    );
}

const radio = (name: string) => screen.getByRole("radio", { name });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("sharing out of an organization's Drive", () => {
    it("offers people, organizations and email, with the three presets", async () => {
        shelf("anyone");
        open();
        await waitFor(() => expect(screen.getByText("This goes outside Acme.")).toBeTruthy());
        expect((radio("Organization") as HTMLInputElement).disabled).toBe(false);
        expect((radio("Email") as HTMLInputElement).disabled).toBe(false);
        expect(screen.getByText("View only")).toBeTruthy();
        expect(screen.getByText("They can add files")).toBeTruthy();
        expect(screen.getByText("Work together")).toBeTruthy();
    });

    it("turns organizations and email off, with the reason, at members only", async () => {
        shelf("members");
        open();
        await waitFor(() => expect(screen.getByText("Acme does not allow this.")).toBeTruthy());
        expect((radio("Organization") as HTMLInputElement).disabled).toBe(true);
        expect((radio("Email") as HTMLInputElement).disabled).toBe(true);
        expect(screen.queryByText("This goes outside Acme.")).toBeNull();
    });

    it("turns organizations and email off at 'existing' too", async () => {
        shelf("existing");
        open();
        await waitFor(() => expect(screen.getByText("Acme does not allow this.")).toBeTruthy());
        expect((radio("Organization") as HTMLInputElement).disabled).toBe(true);
        expect((radio("Email") as HTMLInputElement).disabled).toBe(true);
    });

    it("says nothing about the outside on a personal drive", async () => {
        shelf(null);
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        expect(screen.queryByText(/goes outside/)).toBeNull();
        expect((radio("Organization") as HTMLInputElement).disabled).toBe(false);
    });
});
