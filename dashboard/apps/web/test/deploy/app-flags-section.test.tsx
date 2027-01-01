// @vitest-environment jsdom

/**
 * The feature flags of a project, as somebody works with them: the list for the
 * environment being looked at, the switch, and the form.
 */

import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import type { AppFlagView } from "@/lib/deploy/app-flags";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import * as drafts from "@/app/(app)/apps/deploy/settings/app-flag-draft";
import { contextOf } from "@/app/(app)/apps/deploy/settings/app-flag-tools";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppFlagsSection } from "@/app/(app)/apps/deploy/settings/app-flags-section";

const actions = vi.hoisted(() => ({
    listAppFlagsAction: vi.fn(),
    saveAppFlagAction: vi.fn(),
    switchAppFlagAction: vi.fn(),
    deleteAppFlagAction: vi.fn(async () => ({})),
    appFlagConnectionAction: vi.fn(),
    renewAppFlagKeysAction: vi.fn(),
    tryAppFlagsAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/deploy/app-flag-actions", () => actions);
vi.mock("@/app/(app)/apps/deploy/project-settings", () => ({
    SettingsCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>
}));

const PROJECT = "00000000-0000-4000-8000-000000000001";
const STAGING = "00000000-0000-4000-8000-000000000002";
const settings = {
    id: PROJECT,
    environments: [{ id: STAGING, name: "Staging" }]
} as unknown as ProjectSettingsView;

const flag: AppFlagView = {
    id: "00000000-0000-4000-8000-0000000000f1",
    key: "new-checkout",
    description: "The new payment page",
    clientVisible: false,
    revision: 3,
    lastReadAt: null,
    updatedAt: "2026-09-10T12:00:00Z",
    definition: core.flagDefinitionSchema.parse({
        type: "boolean",
        variants: core.BOOLEAN_VARIANTS,
        everywhere: {
            enabled: true,
            off: "off",
            rules: [
                {
                    conditions: [{ attribute: "plan", operator: "is", values: ["pro", "team"] }],
                    serve: [{ variant: "on", percent: 100 }]
                }
            ],
            serve: [
                { variant: "on", percent: 10 },
                { variant: "off", percent: 90 }
            ]
        }
    })
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
});

async function openSection(flags: AppFlagView[], canEdit = true) {
    actions.listAppFlagsAction.mockResolvedValue({ data: { flags, canEdit } });
    render(<AppFlagsSection settings={settings} />, { wrapper: MessagesWrapper });
    await waitFor(() => expect(actions.listAppFlagsAction).toHaveBeenCalled());
}

describe("the feature flags of a project", () => {
    it("says what each one does, and turns it off at once", async () => {
        await openSection([flag]);
        expect(await screen.findByText(/On: Yes 10%, No 90%, with 1 rule/)).toBeTruthy();
        let answer: (value: unknown) => void = () => {};
        actions.switchAppFlagAction.mockReturnValue(new Promise((done) => (answer = done)));
        fireEvent.click(screen.getByRole("switch", { name: "Turn new-checkout on or off" }));
        // Before the server has said anything.
        expect(await screen.findByText(/Off: No/)).toBeTruthy();
        expect(actions.switchAppFlagAction).toHaveBeenCalledWith({
            projectId: PROJECT,
            id: flag.id,
            environmentId: null,
            enabled: false
        });
        actions.listAppFlagsAction.mockResolvedValue({ data: { flags: [flag], canEdit: true } });
        answer({ error: "Could not save it" });
        expect(await screen.findByText("Could not save it")).toBeTruthy();
        expect(await screen.findByText(/On: Yes 10%/)).toBeTruthy();
    });

    it("offers nothing to change to somebody who may only look", async () => {
        await openSection([flag], false);
        await screen.findByText("new-checkout");
        expect(screen.queryByRole("button", { name: "Add a flag" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Edit new-checkout" })).toBeNull();
        expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    });

    it("adds one with only a name, off until it is turned on", async () => {
        await openSection([]);
        fireEvent.click(await screen.findByRole("button", { name: "Add a flag" }));
        const save = await screen.findByRole("button", { name: "Save" });
        expect(save.hasAttribute("disabled")).toBe(true);
        const name = screen.getByPlaceholderText("new-checkout");
        fireEvent.change(name, { target: { value: "has spaces" } });
        expect(screen.getByText(/Letters, numbers, dots/)).toBeTruthy();
        fireEvent.change(name, { target: { value: "dark-mode" } });
        actions.saveAppFlagAction.mockResolvedValue({ flag });
        fireEvent.click(save);
        await waitFor(() => expect(actions.saveAppFlagAction).toHaveBeenCalled());
        expect(actions.saveAppFlagAction.mock.calls[0]![0]).toMatchObject({
            key: "dark-mode",
            definition: {
                type: "boolean",
                everywhere: {
                    enabled: false,
                    off: "off",
                    serve: [{ variant: "on", percent: 100 }]
                }
            }
        });
    });
});

describe("connecting an app", () => {
    const connection = {
        endpoint: "https://polaris.test/api/flags",
        serverKey: "pfs_server",
        clientKey: "pfc_client"
    };

    it("shows the address and the key, and the page's own key for a browser", async () => {
        actions.appFlagConnectionAction.mockResolvedValue({ connection });
        await openSection([flag]);
        fireEvent.click(await screen.findByRole("button", { name: "Connect an app" }));
        expect(await screen.findByText(connection.endpoint)).toBeTruthy();
        expect(screen.getByText("pfs_server")).toBeTruthy();
        fireEvent.click(screen.getByRole("radio", { name: "Browser" }));
        expect(screen.queryByText("pfs_server")).toBeNull();
        expect(screen.getByText("pfc_client")).toBeTruthy();
    });

    it("asks before replacing the keys, and shows the new ones", async () => {
        actions.appFlagConnectionAction.mockResolvedValue({ connection });
        actions.renewAppFlagKeysAction.mockResolvedValue({
            connection: { ...connection, serverKey: "pfs_new" }
        });
        await openSection([flag]);
        fireEvent.click(await screen.findByRole("button", { name: "Connect an app" }));
        fireEvent.click(await screen.findByRole("button", { name: "Replace the keys" }));
        expect(actions.renewAppFlagKeysAction).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByRole("button", { name: "Replace the keys" }));
        expect(await screen.findByText("pfs_new")).toBeTruthy();
        expect(screen.getByText(/Keys replaced/)).toBeTruthy();
    });
});

describe("a flag while it is edited", () => {
    const target = { projectId: PROJECT, id: flag.id, revision: flag.revision };

    it("goes back to what it was when nothing is touched", () => {
        const parsed = core.appFlagInputSchema.parse(drafts.inputOf(drafts.draftOf(flag), target));
        expect(parsed.definition).toEqual(flag.definition);
    });

    it("carries a renamed value to every rule, and drops a removed one from them", () => {
        const draft = drafts.draftOf({
            ...flag,
            definition: {
                ...flag.definition,
                type: "string",
                variants: [
                    { name: "on", value: "blue" },
                    { name: "off", value: "red" }
                ]
            }
        });
        const [first, second] = draft.variants;
        const renamed = {
            ...draft,
            variants: [{ ...first!, name: "blue" }, second!]
        };
        const sent = core.appFlagInputSchema.parse(drafts.inputOf(renamed, target)).definition;
        expect(sent.everywhere.rules[0]!.serve).toEqual([{ variant: "blue", percent: 100 }]);

        const without = drafts.withoutVariant(draft, first!.id);
        const left = drafts.inputOf(without, target).definition;
        expect(left.everywhere.rules[0]!.serve).toEqual([{ variant: "off", percent: 100 }]);
        // The split no longer adds up, so it cannot be saved until somebody says.
        expect(core.flagDefinitionSchema.safeParse(left).success).toBe(false);
    });

    it("does not take text for a number, or a broken JSON", () => {
        expect(drafts.valueOf("number", "12.5")).toBe(12.5);
        expect(drafts.valueOf("number", " ")).toBeUndefined();
        expect(drafts.valueOf("json", "{")).toBeUndefined();
        expect(drafts.valueOf("json", '{"a":1}')).toEqual({ a: 1 });
    });
});

it("reads what is typed about somebody the way an app would send it", () => {
    expect(contextOf(" user-1 ", "plan=pro\nseats = 5\nbeta=true\nnonsense\nurl=a=b")).toEqual({
        targetingKey: "user-1",
        plan: "pro",
        seats: 5,
        beta: true,
        url: "a=b"
    });
});
