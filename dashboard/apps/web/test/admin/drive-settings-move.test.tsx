// @vitest-environment jsdom

/**
 * Where people's own drives and organizations' shelves are kept is set in
 * Polaris apps > Drive > Settings.
 *
 * Drive is always installed, so the shared app settings page draws them with no
 * catalog entry behind it, saving through the same actions the uploads screen
 * used; the uploads screen keeps only a link to them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { refresh, requireAdmin, setPersonalDriveTargetAction, setOrganizationDriveTargetAction } =
    vi.hoisted(() => ({
        refresh: vi.fn(),
        requireAdmin: vi.fn(async () => ({ id: "admin", isAdmin: true })),
        setPersonalDriveTargetAction: vi.fn(
            async (_input: unknown): Promise<{ error?: string }> => ({})
        ),
        setOrganizationDriveTargetAction: vi.fn(async (_input: unknown) => ({}))
    }));

const target = { id: "local", name: "this server", automatic: true };
const nas = { id: "nas-1", name: "Fixture NAS", kind: "smb" };

vi.mock("next/navigation", () => ({
    notFound: (): never => {
        throw new Error("not-found");
    },
    useRouter: () => ({ push: vi.fn(), refresh })
}));
vi.mock("@/lib/session", () => ({ requireAdmin }));
vi.mock("@/lib/app-bundles/serve-page", () => ({ renderAppSettings: async () => null }));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/loader", () => ({
    AppSettingsLoader: () => null
}));
vi.mock("@/components/app-bundles/app-updates-card", () => ({ AppUpdatesCard: () => null }));
vi.mock("@/app/(app)/vpn/vpn-admin-settings", () => ({ VpnAdminSettings: () => null }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_chat/chat-screen", () => ({
    ChatSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_mail/mail-screen", () => ({
    MailSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_polar/polar-settings", () => ({
    PolarAdminSettings: () => null,
    PolarAgentSettings: () => null,
    PolarChatSettings: () => null
}));
vi.mock("@/lib/personal-drive", () => ({
    personalDriveSettings: async () => ({
        choice: "auto",
        resolved: target,
        options: [nas],
        existing: [{ targetId: "local", count: 2 }]
    })
}));
vi.mock("@/lib/organization-drive", () => ({
    organizationDriveSettings: async () => ({
        choice: "auto",
        resolved: target,
        options: [nas],
        existing: []
    })
}));
// The design-system dropdown is a Radix listbox jsdom cannot open; a native
// select stands in for it so a choice can be made.
vi.mock("@/app/(app)/admin/uploads/target-picker", () => ({
    ResolvedTarget: () => null,
    TargetPicker: ({
        label,
        value,
        onChange
    }: {
        label: string;
        value: string;
        onChange: (v: string) => void;
    }) => (
        <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
            <option value="auto">auto</option>
            <option value="nas-1">nas</option>
        </select>
    )
}));
vi.mock("@/app/(app)/admin/uploads/actions", () => ({
    checkStorageAction: async () => ({ ok: true, detail: "", where: "" }),
    setAvatarSettingsAction: async () => ({}),
    setChatStorageTargetAction: async () => ({}),
    setFootageTargetAction: async () => ({}),
    setOrganizationDriveTargetAction,
    setPersonalDriveTargetAction,
    setUploadSettingsAction: async () => ({}),
    tidyChatStorageAction: async () => ({ removed: 0, failed: 0 })
}));

import { MessagesWrapper } from "../setup/i18n";
import { builtInApps } from "@/lib/apps/marketplace-store";
import { builtInSettingsHref } from "@/lib/apps/app-settings";
import { UploadsView } from "@/app/(app)/admin/uploads/uploads-view";
import SettingsPage from "@/app/(app)/admin/apps/[appId]/settings/page";
import { DriveSettingsPage } from "@/app/(app)/admin/apps/[appId]/settings/_drive/drive-screen";

/** Every element in a server-rendered tree, depth first. */
function elements(node: unknown): ReactElement<{ children?: ReactNode }>[] {
    if (Array.isArray(node)) return node.flatMap(elements);
    if (!isValidElement<{ children?: ReactNode }>(node)) return [];
    return [node, ...elements(node.props.children)];
}

/** The settings page for an app, drawn as the server would. */
async function settingsFor(appId: string): Promise<unknown> {
    const page = (await SettingsPage({
        params: Promise.resolve({ appId }),
        searchParams: Promise.resolve({})
    })) as ReactElement<object>;
    const type = page.type as (props: object) => unknown;
    return await type(page.props);
}

/** The Drive settings page with its async sections read, as the client gets it. */
async function drawDriveSettings() {
    const tree = await DriveSettingsPage();
    const sections = elements(tree).filter(
        (element) => typeof element.type === "function" && element.type.name.endsWith("Section")
    );
    const names = sections.map((section) => (section.type as () => unknown).name);
    expect(names).toEqual(["DrivesSection", "OrganizationDrivesSection", "DriveLimitsSection"]);
    // Only the two storage cards are under test here; the limits card has its own.
    const storage = sections.filter(
        (section) => (section.type as () => unknown).name !== "DriveLimitsSection"
    );
    const drawn = await Promise.all(
        storage.map((section) => (section.type as () => Promise<ReactNode>)())
    );
    return render(<>{drawn}</>, { wrapper: MessagesWrapper });
}

beforeEach(() => {
    refresh.mockClear();
    requireAdmin.mockClear();
    setPersonalDriveTargetAction.mockClear();
    setOrganizationDriveTargetAction.mockClear();
});

afterEach(cleanup);

describe("Drive settings under Polaris apps", () => {
    it("offers settings on the Drive card", () => {
        expect(builtInApps().map((app) => app.id)).toContain("drive");
        expect(builtInSettingsHref("drive")).toBe("/admin/apps/drive/settings");
    });

    it("draws Drive's settings page for an administrator", async () => {
        const page = (await settingsFor("drive")) as ReactElement;
        expect(page.type).toBe(DriveSettingsPage);
        expect(requireAdmin).toHaveBeenCalledTimes(1);
    });

    it("refuses anybody who is not an administrator before drawing anything", async () => {
        requireAdmin.mockRejectedValueOnce(new Error("forbidden"));
        await expect(settingsFor("drive")).rejects.toThrow("forbidden");
    });

    it("draws both storage cards and saves each through its own action", async () => {
        await drawDriveSettings();
        expect(screen.getByText("People's own drives")).toBeTruthy();
        expect(screen.getByText("Organizations' shelves")).toBeTruthy();
        expect(screen.getByText("2 drives have been made.")).toBeTruthy();

        const saves = screen.getAllByRole("button", { name: "Save" });
        expect(saves).toHaveLength(2);
        // Nothing changed yet: nothing to save.
        for (const save of saves) expect((save as HTMLButtonElement).disabled).toBe(true);

        const pickers = screen.getAllByRole("combobox");
        fireEvent.change(pickers[0], { target: { value: "nas-1" } });
        fireEvent.click(saves[0]);
        await waitFor(() =>
            expect(setPersonalDriveTargetAction).toHaveBeenCalledWith({ target: "nas-1" })
        );
        expect(setOrganizationDriveTargetAction).not.toHaveBeenCalled();

        fireEvent.change(pickers[1], { target: { value: "nas-1" } });
        fireEvent.click(saves[1]);
        await waitFor(() =>
            expect(setOrganizationDriveTargetAction).toHaveBeenCalledWith({ target: "nas-1" })
        );
    });

    it("says it saved and has nothing left to save once the choice is kept", async () => {
        await drawDriveSettings();
        const save = screen.getAllByRole("button", { name: "Save" })[0] as HTMLButtonElement;
        fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "nas-1" } });
        expect(save.disabled).toBe(false);
        fireEvent.click(save);
        await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
        expect(save.disabled).toBe(true);
        expect(refresh).toHaveBeenCalled();
    });

    it("keeps the choice to save again when the save is refused", async () => {
        setPersonalDriveTargetAction.mockResolvedValueOnce({ error: "Refused for the test." });
        await drawDriveSettings();
        const save = screen.getAllByRole("button", { name: "Save" })[0] as HTMLButtonElement;
        fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "nas-1" } });
        fireEvent.click(save);
        await waitFor(() => expect(screen.getByText("Refused for the test.")).toBeTruthy());
        expect(screen.queryByText("Saved.")).toBeNull();
        expect(save.disabled).toBe(false);
    });
});

describe("the uploads screen", () => {
    it("links to Drive's settings instead of drawing the drive cards", () => {
        render(
            <UploadsView
                uploads={{
                    choice: "auto",
                    resolved: target,
                    options: [],
                    maxBytes: 25 * 1024 * 1024,
                    allowPreviews: true
                }}
                avatars={{ choice: "auto", resolved: target, options: [] }}
                chat={{ choice: "auto", resolved: target, options: [] }}
                footage={null}
                network={[]}
            />,
            { wrapper: MessagesWrapper }
        );
        const link = screen.getByRole("link", { name: "Drive’s settings" });
        expect(link.getAttribute("href")).toBe("/admin/apps/drive/settings");
        expect(screen.queryByText("People's own drives")).toBeNull();
        expect(screen.queryByText("Organizations' shelves")).toBeNull();
        // The other cards are still here.
        expect(screen.getByText("Files attached to work")).toBeTruthy();
    });
});
