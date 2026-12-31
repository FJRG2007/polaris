// @vitest-environment jsdom

/**
 * The places a project's logs are also sent, as its reader sees them: the list,
 * a form that opens on what is stored, and why a place did not take the test line.
 *
 * Mounts the real component against stand-ins for its server actions.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { LogDrainView } from "@/lib/deploy/log-drains";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LogDrainsSection } from "@/app/(app)/apps/deploy/settings/log-drains-section";

const { listLogDrainsAction, saveLogDrainAction } = vi.hoisted(() => ({
    listLogDrainsAction: vi.fn(),
    saveLogDrainAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/deploy/log-drain-actions", () => ({
    listLogDrainsAction,
    saveLogDrainAction,
    setLogDrainEnabledAction: vi.fn(async () => ({})),
    deleteLogDrainAction: vi.fn(async () => ({}))
}));
// The real card lives beside the whole settings screen, whose imports reach the
// session; the section only needs the frame.
vi.mock("@/app/(app)/apps/deploy/project-settings", () => ({
    SettingsCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>
}));

const PROJECT = "00000000-0000-4000-8000-000000000001";
const settings = { id: PROJECT, environments: [] } as unknown as ProjectSettingsView;
const drain: LogDrainView = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Company Datadog",
    config: { kind: "datadog", site: "datadoghq.eu" },
    tokenSet: true,
    environmentIds: [],
    enabled: true,
    sentLines: 3,
    lastSentAt: "2026-09-10T12:00:00Z",
    error: null
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.sessionStorage.clear();
});

async function openSection(drains: LogDrainView[]) {
    listLogDrainsAction.mockResolvedValue({ data: { drains, canEdit: true } });
    render(<LogDrainsSection settings={settings} />, { wrapper: MessagesWrapper });
}

describe("the log places of a project", () => {
    it("opens a stored one on its own values, and says why it was not accepted", async () => {
        await openSection([drain]);
        fireEvent.click(await screen.findByRole("button", { name: "Change Company Datadog" }));
        expect(await screen.findByDisplayValue("Company Datadog")).toBeTruthy();
        expect(screen.getByText("Leave it empty to keep the one saved")).toBeTruthy();

        saveLogDrainAction.mockResolvedValue({ failure: { code: "auth", status: 403 } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect((await screen.findByRole("alert")).textContent).toBe("It did not accept the key");
        expect(saveLogDrainAction).toHaveBeenCalledWith({
            projectId: PROJECT,
            id: drain.id,
            name: "Company Datadog",
            environmentIds: [],
            config: { kind: "datadog", site: "datadoghq.eu" }
        });
    });

    it("opens a new one empty, and does not save it unfinished", async () => {
        await openSection([]);
        fireEvent.click(await screen.findByRole("button", { name: "Add a place" }));
        const save = await screen.findByRole("button", { name: "Save" });
        expect((save as HTMLButtonElement).disabled).toBe(true);
    });
});
