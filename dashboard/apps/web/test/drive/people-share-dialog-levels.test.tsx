// @vitest-environment jsdom

/**
 * The share dialog on an organization's Drive.
 *
 * What the organization's external sharing level forbids is shown off with the
 * reason, never offered and then refused; choosing somebody outside the
 * organization says so before the press; a refusal keeps what was filled in; and
 * the three presets are there.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

type Level = "anyone" | "guests" | "existing" | "members";
const reads = {
    itemShares: vi.fn(),
    myShareGroups: vi.fn(async () => [])
};
const findSharePeopleAction = vi.fn();
const shareItemAction = vi.fn();

vi.mock("../../src/app/(app)/drive/drive-reads", () => reads);
vi.mock("../../src/app/(app)/drive/sharing-actions", () => ({
    findSharePeopleAction,
    findShareOrgsAction: vi.fn(async () => []),
    inviteByEmailAction: vi.fn(async () => ({})),
    revokeInviteAction: vi.fn(async () => ({})),
    shareItemAction,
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

const NOTICE = "This goes outside Acme.";

async function pick(name: string) {
    fireEvent.change(screen.getByRole("textbox", { name: "People" }), {
        target: { value: name.toLowerCase() }
    });
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(name) }));
}

beforeEach(() => {
    vi.clearAllMocks();
    shareItemAction.mockResolvedValue({});
    findSharePeopleAction.mockImplementation(async (query: string) => ({
        results: [
            { id: "u-mia", name: "Mia", outside: false },
            { id: "u-sam", name: "Sam", outside: true },
            { id: "u-zoe", name: "Zoe", outside: true, unavailable: "Only its own members." }
        ].filter((person) => person.name.toLowerCase().includes(query))
    }));
});
afterEach(cleanup);

describe("sharing out of an organization's Drive", () => {
    it("offers people, organizations and email, with the three presets", async () => {
        shelf("anyone");
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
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

    it("says it goes outside only once somebody outside is chosen", async () => {
        shelf("anyone");
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        expect(screen.queryByText(NOTICE)).toBeNull();
        await pick("Mia");
        expect(findSharePeopleAction).toHaveBeenCalledWith("mia", "org-1");
        expect(screen.queryByText(NOTICE)).toBeNull();
        await pick("Sam");
        expect(screen.getByText(NOTICE)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Remove Sam" }));
        expect(screen.queryByText(NOTICE)).toBeNull();
    });

    it("says it goes outside for an address", async () => {
        shelf("guests");
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        fireEvent.click(radio("Email"));
        expect(screen.queryByText(NOTICE)).toBeNull();
        fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
            target: { value: "ana@example.com" }
        });
        expect(screen.getByText(NOTICE)).toBeTruthy();
    });

    it("shows somebody the level refuses with the reason, and no way to pick them", async () => {
        shelf("existing");
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        fireEvent.change(screen.getByRole("textbox", { name: "People" }), {
            target: { value: "zoe" }
        });
        expect(await screen.findByText("Only its own members.")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /Zoe/ })).toBeNull();
    });

    it("keeps whoever was refused and the note, and lets the rest go", async () => {
        shelf("anyone");
        shareItemAction.mockImplementation(async ({ principalId }: { principalId: string }) =>
            principalId === "u-sam" ? { error: "Not this one." } : {}
        );
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        await pick("Mia");
        await pick("Sam");
        const note = screen.getByPlaceholderText("What this is") as HTMLInputElement;
        fireEvent.change(note, { target: { value: "The hand-over" } });
        fireEvent.click(screen.getByRole("button", { name: "Share" }));
        expect(await screen.findByText("Not this one.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Remove Sam" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Remove Mia" })).toBeNull();
        expect(note.value).toBe("The hand-over");
    });

    it("gives the controls back, and says so, when sharing got no answer", async () => {
        shelf("anyone");
        shareItemAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        await pick("Mia");
        fireEvent.click(screen.getByRole("button", { name: "Share" }));
        expect(await screen.findByText("Something went wrong. Try again.")).toBeTruthy();
        expect((screen.getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(
            false
        );
    });

    it("never shows what an earlier item's late answer says", async () => {
        const context = { orgId: null, orgName: null, level: "anyone" };
        const invite = (email: string) => ({
            id: email,
            email,
            role: "viewer",
            expiresAt: null,
            lapsesAt: "2027-01-01T00:00:00Z",
            blocked: false
        });
        let late: (value: unknown) => void = () => undefined;
        reads.itemShares.mockImplementation((_connection: string, path: string) =>
            path === "first"
                ? new Promise((resolve) => (late = resolve))
                : Promise.resolve({ people: [], invites: [invite("second@example.com")], context })
        );
        const draw = (path: string) => (
            <MessagesWrapper>
                <PeopleShareDialog
                    target={{ connectionId: "org-1", path, name: path, isDir: true }}
                    onOpenChange={() => undefined}
                />
            </MessagesWrapper>
        );
        const { rerender } = render(draw("first"));
        rerender(draw("second"));
        expect(await screen.findByText("second@example.com")).toBeTruthy();
        await act(async () =>
            late({ people: [], invites: [invite("first@example.com")], context })
        );
        expect(screen.queryByText("first@example.com")).toBeNull();
        expect(screen.getByText("second@example.com")).toBeTruthy();
    });

    it("says nothing about the outside on a personal drive", async () => {
        shelf(null);
        open();
        await waitFor(() => expect(reads.itemShares).toHaveBeenCalled());
        expect(screen.queryByText(/goes outside/)).toBeNull();
        expect((radio("Organization") as HTMLInputElement).disabled).toBe(false);
    });
});
