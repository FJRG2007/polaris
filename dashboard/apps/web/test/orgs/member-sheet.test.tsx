// @vitest-environment jsdom
/**
 * A member's sheet as somebody running the roster sees it, and as anybody else
 * does: the permissions grouped by app with a three-way switch each, drawn at
 * once and put back when the server refuses; what is shared with them; their
 * teams; suspend and remove. Somebody without `people.manage` gets every
 * control held still, with the reason.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
    overrideResult: {} as { error?: string },
    overrideCalls: [] as unknown[]
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: () => undefined, push: () => undefined })
}));
vi.mock("@/components/presence-store", () => ({ usePresence: () => null }));
vi.mock("@/components/photo-access", () => ({ usePhotoOpenable: () => false }));
vi.mock("@/app/(app)/access-actions", () => ({
    revokeShareAction: async () => ({}),
    shareManyAction: async () => ({ added: 1 })
}));
vi.mock("@/app/(app)/account/organizations/actions", () => ({
    orgMemberDetailAction: async () => ({
        detail: {
            role: "member",
            suspendedAt: null,
            rolePermissions: ["org.read", "teams.manage"],
            overrides: [{ permission: "deploy.manage", effect: "allow" }],
            teams: [{ id: "t1", name: "Night shift", role: "member" }],
            canReadHistory: false
        }
    }),
    orgMemberAccessAction: async () => ({
        rows: [
            {
                grantId: "g1",
                subject: "task.space",
                subjectId: "s1",
                name: "Launch plan",
                kind: "Space",
                href: null,
                capability: "Edit",
                via: "person",
                viaName: null
            }
        ]
    }),
    orgMemberHistoryAction: async () => ({ rows: [] }),
    findOrgThingsAction: async () => ({ things: [] }),
    setOrgMemberOverrideAction: async (...args: unknown[]) => {
        state.overrideCalls.push(args);
        return state.overrideResult;
    },
    setOrgMemberRoleAction: async () => ({}),
    setOrgMemberSuspendedAction: async () => ({}),
    removeOrgMemberAction: async () => ({}),
    removeTeamMemberAction: async () => ({})
}));

const { MemberSheet } =
    await import("@/app/(app)/account/organizations/[slug]/people/member-sheet");

const MEMBER = {
    userId: "0190f7a0-0000-7000-8000-000000000002",
    name: "Fixture Person",
    contact: "",
    role: "member",
    roleName: "Member",
    joinedAt: "2026-01-02T00:00:00.000Z",
    teams: ["Night shift"]
};

function draw(canManage: boolean) {
    render(
        <MemberSheet
            orgId="0190f7a0-0000-7000-8000-000000000001"
            orgSlug="fixture-org"
            member={MEMBER}
            roles={[
                { slug: "admin", name: "Admin" },
                { slug: "member", name: "Member" }
            ]}
            canManage={canManage}
            currentUserId="0190f7a0-0000-7000-8000-0000000000aa"
            listed={[
                "org.read",
                "people.manage",
                "teams.manage",
                "deploy.manage",
                "vault.manage",
                "crm.companies.edit"
            ]}
            appPermissions={[
                {
                    key: "crm.companies.edit",
                    label: "Add and change companies",
                    area: "CRM",
                    app: "crm"
                }
            ]}
            onClose={() => undefined}
        />,
        { wrapper: MessagesWrapper }
    );
}

beforeEach(() => {
    state.overrideResult = {};
    state.overrideCalls = [];
});
afterEach(cleanup);

describe("a member's sheet", () => {
    it("groups their permissions by app, the organization's own first", async () => {
        draw(true);
        const dialog = await screen.findByRole("dialog");
        await within(dialog).findByText("Apps");
        const headings = within(dialog)
            .getAllByRole("button", { expanded: false })
            .concat(within(dialog).queryAllByRole("button", { expanded: true }))
            .map((button) => button.textContent ?? "");
        expect(headings.some((text) => text.includes("Organization"))).toBe(true);
        expect(headings.some((text) => text.includes("Vault"))).toBe(true);
        expect(headings.some((text) => text.includes("CRM"))).toBe(true);
        expect(headings.some((text) => text.includes("Work"))).toBe(false);
        // Deploy, Domains and Code are sections of Apps, not apps of their own.
        for (const section of ["Deploy", "Domains", "Code"]) {
            expect(headings.some((text) => text.trim().startsWith(section))).toBe(false);
        }
    });

    it("shows what is shared with them and their teams", async () => {
        draw(true);
        expect(await screen.findByText("Launch plan")).toBeTruthy();
        expect(await screen.findByText("Night shift")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Suspend" })).toBeTruthy();
    });

    it("draws an override at once and puts it back when the server refuses", async () => {
        state.overrideResult = { error: "Refused for the test" };
        draw(true);
        const user = userEvent.setup();
        const group = await screen.findByRole("radiogroup", { name: /Deploy and configure/ });
        const on = within(group).getByRole("radio", { name: "On" });
        expect(on.getAttribute("aria-checked")).toBe("true");
        await user.click(within(group).getByRole("radio", { name: "Off" }));
        await waitFor(() => expect(state.overrideCalls).toHaveLength(1));
        await waitFor(() =>
            expect(
                within(group).getByRole("radio", { name: "On" }).getAttribute("aria-checked")
            ).toBe("true")
        );
    });

    it("holds every control still for somebody who does not run the roster, and says why", async () => {
        draw(false);
        expect(
            await screen.findByText("Only people who can manage people here can change this.")
        ).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Suspend" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Share something" })).toBeNull();
        const group = await screen.findByRole("radiogroup", { name: /Deploy and configure/ });
        for (const radio of within(group).getAllByRole("radio"))
            expect((radio as HTMLButtonElement).disabled).toBe(true);
    });
});
