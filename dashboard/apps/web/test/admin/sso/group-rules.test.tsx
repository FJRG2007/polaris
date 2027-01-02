// @vitest-environment jsdom

/**
 * The rules of an identity provider's groups: the groups of the last sign-in are
 * offered, a rule cannot be saved half filled in, and a refusal lands on its row.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ORG = "0190a000-0000-7000-8000-000000000001";
const ROLE = "0190a000-0000-7000-8000-000000000002";
const VIEW = {
    rules: [
        {
            rule: { kind: "org", group: "Sales", orgId: ORG, role: "member", teamId: null },
            orgName: "Acme"
        }
    ],
    last: { at: "2026-01-02T03:04:05.000Z", groups: ["sales", "Support"] },
    roles: [{ id: ROLE, name: "Operator" }]
};
const ssoGroupsAction = vi.fn(async (): Promise<unknown> => VIEW);
const saveSsoGroupsAction = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true }));
vi.mock("@/app/(app)/admin/sso/group-actions", () => ({
    ssoGroupsAction,
    saveSsoGroupsAction,
    searchSsoOrgsAction: vi.fn(async () => ({ items: [], next: null })),
    ssoOrgOptionsAction: vi.fn(async () => ({
        roles: [{ slug: "member", name: "Member" }],
        teams: []
    }))
}));

const { GroupRules } = await import("@/app/(app)/admin/sso/group-rules");

const onEdit = vi.fn();
const show = (attribute: string | null = "groups") =>
    render(<GroupRules providerId="saml-abcdef123456" attribute={attribute} onEdit={onEdit} />, {
        wrapper: MessagesWrapper
    });
const groupFields = () =>
    screen.getAllByRole("textbox", { name: "Group at the provider" }) as HTMLInputElement[];
const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

beforeEach(() => void vi.clearAllMocks());
afterEach(cleanup);

describe("group rules", () => {
    it("asks for the attribute first", () => {
        show(null);
        fireEvent.click(screen.getByRole("button", { name: "Set the attribute" }));
        expect(onEdit).toHaveBeenCalledOnce();
    });

    it("offers the groups of the last sign-in no rule names, and needs the rest filled in", async () => {
        show();
        const offered = await screen.findByRole("button", { name: "Support" });
        expect(screen.queryByRole("button", { name: "sales" })).toBeNull();
        expect(save().disabled).toBe(true);
        fireEvent.click(offered);
        expect(groupFields().map((field) => field.value)).toEqual(["Sales", "Support"]);
        expect(save().disabled).toBe(true);
    });

    it("saves the whole list, and puts a refusal on the row it is about", async () => {
        saveSsoGroupsAction.mockResolvedValueOnce({ ok: false, at: 0 });
        show();
        await screen.findByRole("button", { name: "Support" });
        fireEvent.change(groupFields()[0]!, { target: { value: "Sales team" } });
        fireEvent.click(save());
        expect(await screen.findByText(/no longer exists/)).toBeTruthy();
        fireEvent.click(save());
        await waitFor(() => expect(saveSsoGroupsAction).toHaveBeenCalledTimes(2));
        expect(saveSsoGroupsAction).toHaveBeenLastCalledWith("saml-abcdef123456", [
            { kind: "org", group: "Sales team", orgId: ORG, role: "member", teamId: null }
        ]);
        await waitFor(() => expect(save().disabled).toBe(true));
    });

    it("saves an empty list once the last rule is removed", async () => {
        show();
        await screen.findByRole("button", { name: "Support" });
        fireEvent.click(screen.getByRole("button", { name: "Remove Sales" }));
        fireEvent.click(save());
        await waitFor(() =>
            expect(saveSsoGroupsAction).toHaveBeenCalledWith("saml-abcdef123456", [])
        );
    });
});
